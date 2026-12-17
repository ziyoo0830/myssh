import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import { fileURLToPath, pathToFileURL } from 'node:url';
import ssh2 from 'ssh2';
import Zmodem from 'zmodem.js';

const { Server } = ssh2;
const { STATUS_CODE, OPEN_MODE } = ssh2.utils.sftp;

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(__dirname, '..');
const DATA_DIR = path.join(ROOT_DIR, 'data');
const KEY_PATH = path.join(DATA_DIR, 'demo_host_key.pem');

const RESET = '\x1b[0m';
const BOLD = '\x1b[1m';
const DIM = '\x1b[2m';
const GREEN = '\x1b[32m';
const BLUE = '\x1b[34m';
const CYAN = '\x1b[36m';
const YELLOW = '\x1b[33m';
const RED = '\x1b[31m';

const DEMO_FILES = {
  'README.md': [
    '# MySSH Demo Shell',
    '',
    '这是 MySSH 客户端自带的演示服务器。',
    '它并不是真正的 Linux，而是一个用 Node.js 实现的交互式 shell。',
    '用来在没有可连接主机时体验客户端界面。',
    '',
    '可用命令: help, ls, cd, pwd, cat, echo, uname, whoami, date,',
    '          clear, history, top, ps, crt, sudo, exit',
  ].join('\n'),
  'notes.txt': 'remember: type "help" to see the available commands.',
  'projects/app.js': 'console.log("hello from demo shell");',
  'projects/README.md': 'A tiny demo project folder.',
};

/* ------------------------- demo SFTP virtual FS ------------------------- */

const VFS = new Map();
let vfsHandleSeq = 1;

function vfsInit() {
  if (VFS.size) return;
  const now = Date.now();
  const mkdir = (p) => VFS.set(p, { type: 'dir', mtime: now, uid: 1000, gid: 1000 });
  const mkfile = (p, text) =>
    VFS.set(p, { type: 'file', data: Buffer.from(String(text), 'utf8'), mtime: now, uid: 1000, gid: 1000 });
  mkdir('/');
  mkdir('/home');
  mkdir('/home/demo');
  mkdir('/home/demo/projects');
  mkdir('/tmp');
  mkdir('/etc');
  mkfile('/home/demo/README.md', DEMO_FILES['README.md']);
  mkfile('/home/demo/notes.txt', DEMO_FILES['notes.txt']);
  mkfile('/home/demo/projects/app.js', DEMO_FILES['projects/app.js']);
  mkfile('/home/demo/projects/README.md', DEMO_FILES['projects/README.md']);
}

function vfsResolve(input, cwd = '/home/demo') {
  let p = String(input || '.');
  if (!p.startsWith('/')) p = cwd.replace(/\/+$/, '') + '/' + p;
  const parts = [];
  for (const part of p.split('/')) {
    if (!part || part === '.') continue;
    if (part === '..') parts.pop();
    else parts.push(part);
  }
  return '/' + parts.join('/');
}

function vfsAttrs(entry) {
  const isDir = entry.type === 'dir';
  return {
    mode: isDir ? 0o040755 : 0o100644,
    uid: entry.uid || 1000,
    gid: entry.gid || 1000,
    size: isDir ? 4096 : entry.data.length,
    atime: Math.floor((entry.mtime || Date.now()) / 1000),
    mtime: Math.floor((entry.mtime || Date.now()) / 1000),
  };
}

function vfsParent(p) {
  if (p === '/') return null;
  const idx = p.lastIndexOf('/');
  return idx <= 0 ? '/' : p.slice(0, idx);
}

function vfsChildren(dir) {
  const out = [];
  for (const [p, entry] of VFS) {
    if (vfsParent(p) !== dir) continue;
    out.push({ path: p, name: dir === '/' ? p.slice(1) : p.slice(dir.length + 1), entry });
  }
  return out;
}

function attachDemoSftp(session) {
  session.on('sftp', (acceptSftp) => {
    const sftp = acceptSftp();
    const handles = new Map();
    const handleKey = (h) => (Buffer.isBuffer(h) ? h.toString('utf8') : String(h));
    const status = (reqid, code) => sftp.status(reqid, code);

    sftp.on('REALPATH', (reqid, path) => {
      const resolved = vfsResolve(path);
      const entry = VFS.get(resolved);
      const attrs = entry
        ? vfsAttrs(entry)
        : { mode: 0o040755, uid: 1000, gid: 1000, size: 4096, atime: 0, mtime: 0 };
      sftp.name(reqid, [{ filename: resolved, longname: resolved, attrs }]);
    });

    sftp.on('OPEN', (reqid, filename, flags) => {
      const p = vfsResolve(filename);
      let entry = VFS.get(p);
      const flagsNum = Number(flags) || 0;
      if (!entry) {
        if (!(flagsNum & OPEN_MODE.CREAT)) return status(reqid, STATUS_CODE.NO_SUCH_FILE);
        entry = { type: 'file', data: Buffer.alloc(0), mtime: Date.now(), uid: 1000, gid: 1000 };
        VFS.set(p, entry);
      } else if (entry.type !== 'file') {
        return status(reqid, STATUS_CODE.PERMISSION_DENIED);
      } else if (flagsNum & OPEN_MODE.TRUNC) {
        entry.data = Buffer.alloc(0);
      }
      const key = String(vfsHandleSeq++);
      handles.set(key, { path: p, dir: false });
      sftp.handle(reqid, Buffer.from(key));
    });

    sftp.on('READ', (reqid, handle, offset, length) => {
      const h = handles.get(handleKey(handle));
      const entry = h && VFS.get(h.path);
      if (!h || !entry || entry.type !== 'file') return status(reqid, STATUS_CODE.FAILURE);
      if (offset >= entry.data.length) return status(reqid, STATUS_CODE.EOF);
      sftp.data(reqid, entry.data.subarray(offset, Math.min(entry.data.length, offset + length)));
    });

    sftp.on('WRITE', (reqid, handle, offset, data) => {
      const h = handles.get(handleKey(handle));
      const entry = h && VFS.get(h.path);
      if (!h || !entry || entry.type !== 'file') return status(reqid, STATUS_CODE.FAILURE);
      const chunk = Buffer.from(data);
      const end = offset + chunk.length;
      if (end > entry.data.length) {
        const next = Buffer.alloc(end);
        entry.data.copy(next);
        entry.data = next;
      }
      chunk.copy(entry.data, offset);
      entry.mtime = Date.now();
      status(reqid, STATUS_CODE.OK);
    });

    sftp.on('CLOSE', (reqid, handle) => {
      handles.delete(handleKey(handle));
      status(reqid, STATUS_CODE.OK);
    });

    sftp.on('OPENDIR', (reqid, path) => {
      const p = vfsResolve(path);
      const entry = VFS.get(p);
      if (!entry || entry.type !== 'dir') return status(reqid, STATUS_CODE.NO_SUCH_FILE);
      const key = String(vfsHandleSeq++);
      handles.set(key, { path: p, dir: true, sent: false });
      sftp.handle(reqid, Buffer.from(key));
    });

    sftp.on('READDIR', (reqid, handle) => {
      const h = handles.get(handleKey(handle));
      const entry = h && VFS.get(h.path);
      if (!h || !entry || entry.type !== 'dir') return status(reqid, STATUS_CODE.FAILURE);
      if (h.sent) return status(reqid, STATUS_CODE.EOF);
      h.sent = true;
      const names = vfsChildren(h.path).map(({ name, entry: child }) => {
        const isDir = child.type === 'dir';
        const size = isDir ? 4096 : child.data.length;
        return {
          filename: name,
          longname: `${isDir ? 'drwxr-xr-x' : '-rw-r--r--'} 1 demo demo ${String(size).padStart(6)} ${name}`,
          attrs: vfsAttrs(child),
        };
      });
      if (names.length) sftp.name(reqid, names);
      status(reqid, STATUS_CODE.EOF);
    });

    const statHandler = (reqid, path) => {
      const entry = VFS.get(vfsResolve(path));
      if (!entry) return status(reqid, STATUS_CODE.NO_SUCH_FILE);
      sftp.attrs(reqid, vfsAttrs(entry));
    };
    sftp.on('STAT', statHandler);
    sftp.on('LSTAT', statHandler);

    sftp.on('MKDIR', (reqid, path) => {
      const p = vfsResolve(path);
      if (VFS.has(p)) return status(reqid, STATUS_CODE.FAILURE);
      VFS.set(p, { type: 'dir', mtime: Date.now(), uid: 1000, gid: 1000 });
      status(reqid, STATUS_CODE.OK);
    });

    sftp.on('RMDIR', (reqid, path) => {
      const p = vfsResolve(path);
      const entry = VFS.get(p);
      if (!entry || entry.type !== 'dir') return status(reqid, STATUS_CODE.NO_SUCH_FILE);
      if (vfsChildren(p).length) return status(reqid, STATUS_CODE.FAILURE);
      VFS.delete(p);
      status(reqid, STATUS_CODE.OK);
    });

    sftp.on('REMOVE', (reqid, path) => {
      const p = vfsResolve(path);
      if (!VFS.has(p)) return status(reqid, STATUS_CODE.NO_SUCH_FILE);
      VFS.delete(p);
      status(reqid, STATUS_CODE.OK);
    });

    sftp.on('RENAME', (reqid, oldPath, newPath) => {
      const from = vfsResolve(oldPath);
      const to = vfsResolve(newPath);
      const entry = VFS.get(from);
      if (!entry) return status(reqid, STATUS_CODE.NO_SUCH_FILE);
      VFS.delete(from);
      VFS.set(to, entry);
      status(reqid, STATUS_CODE.OK);
    });

    sftp.on('SETSTAT', (reqid) => status(reqid, STATUS_CODE.OK));
    sftp.on('FSETSTAT', (reqid) => status(reqid, STATUS_CODE.OK));
    sftp.on('READLINK', (reqid) => status(reqid, STATUS_CODE.FAILURE));
    sftp.on('SYMLINK', (reqid) => status(reqid, STATUS_CODE.FAILURE));
  });
}

class DemoShell {
  constructor(stream, opts = {}) {
    this.stream = stream;
    this.cwd = '/home/demo';
    this.user = opts.user || 'demo';
    this.host = 'demo';
    this.cols = opts.cols || 80;
    this.rows = opts.rows || 24;
    this.buffer = '';
    this.history = [];
    this.historyIndex = 0;
    this.esc = '';
    this.closed = false;
    this.startedAt = Date.now();
  }

  start() {
    const line = '─'.repeat(Math.min(66, Math.max(30, this.cols - 2)));
    this.stream.write(
      `${CYAN}${line}${RESET}\r\n` +
        `${BOLD}MySSH 演示服务器${RESET}  ${DIM}(Node.js demo shell)${RESET}\r\n` +
        `${DIM}输入 help 查看可用命令；这是一个模拟环境，不会执行系统命令。${RESET}\r\n` +
        `${CYAN}${line}${RESET}\r\n\r\n`
    );
    this.prompt();
  }

  prompt() {
    const home = '/home/demo';
    const display = this.cwd === home ? '~' : this.cwd.startsWith(home + '/') ? '~' + this.cwd.slice(home.length) : this.cwd;
    this.stream.write(`${BOLD}${GREEN}${this.user}@${this.host}${RESET}:${BOLD}${BLUE}${display}${RESET}$ `);
  }

  onData(data) {
    if (this.closed) return;
    for (const ch of String(data)) {
      if (this.esc) {
        this.esc += ch;
        if (ch === 'A' || ch === 'B' || ch === 'C' || ch === 'D' || ch === 'H' || ch === 'F') {
          this.handleEscape(this.esc);
          this.esc = '';
        } else if (this.esc.length > 8) {
          this.esc = '';
        }
        continue;
      }
      if (ch === '\x1b') {
        this.esc = ch;
        continue;
      }
      this.handleChar(ch);
    }
  }

  handleEscape(seq) {
    if (seq.endsWith('A')) {
      if (this.historyIndex > 0) {
        this.historyIndex -= 1;
        this.replaceBuffer(this.history[this.historyIndex] || '');
      }
    } else if (seq.endsWith('B')) {
      if (this.historyIndex < this.history.length) {
        this.historyIndex += 1;
        this.replaceBuffer(this.historyIndex === this.history.length ? '' : this.history[this.historyIndex] || '');
      }
    } else if (seq.endsWith('C')) {
      this.stream.write('\x1b[C');
    } else if (seq.endsWith('D')) {
      this.stream.write('\x1b[D');
    }
  }

  replaceBuffer(value) {
    const back = '\b \b'.repeat(this.buffer.length);
    this.stream.write(back + value);
    this.buffer = value;
  }

  handleChar(ch) {
    if (ch === '\r' || ch === '\n') {
      const command = this.buffer;
      this.stream.write('\r\n');
      this.buffer = '';
      this.historyIndex = this.history.length;
      this.execute(command);
      return;
    }
    if (ch === '\x7f' || ch === '\b') {
      if (this.buffer.length) {
        this.buffer = this.buffer.slice(0, -1);
        this.stream.write('\b \b');
      }
      return;
    }
    if (ch === '\x03') {
      this.stream.write('^C\r\n');
      this.buffer = '';
      this.prompt();
      return;
    }
    if (ch === '\x04') {
      this.exit();
      return;
    }
    if (ch === '\t') {
      const candidates = ['help', 'ls', 'cd', 'pwd', 'cat', 'echo', 'uname', 'whoami', 'date', 'clear', 'history', 'top', 'ps', 'crt', 'hc', 'sz', 'rz', 'sudo', 'exit'];
      const match = candidates.find((c) => c.startsWith(this.buffer.trim()));
      if (match && !this.buffer.includes(' ')) {
        this.replaceBuffer(match + ' ');
      }
      return;
    }
    if (ch >= ' ') {
      this.buffer += ch;
      this.stream.write(ch);
    }
  }

  write(text) {
    this.stream.write(String(text).replace(/\n/g, '\r\n'));
  }

  resolve(arg) {
    if (!arg || arg === '.') return this.cwd;
    let p = arg;
    if (p === '~') return '/home/demo';
    if (p.startsWith('~/')) p = '/home/demo/' + p.slice(2);
    if (!p.startsWith('/')) p = this.cwd === '/' ? '/' + p : this.cwd + '/' + p;
    const parts = [];
    for (const part of p.split('/')) {
      if (!part || part === '.') continue;
      if (part === '..') parts.pop();
      else parts.push(part);
    }
    return '/' + parts.join('/');
  }

  listDir(dir) {
    if (dir === '/home/demo') return ['README.md', 'notes.txt', 'projects/'];
    if (dir === '/home/demo/projects') return ['app.js', 'README.md'];
    if (dir === '/home') return ['demo/'];
    if (dir === '/') return ['home/', 'etc/', 'tmp/', 'usr/', 'var/'];
    return [];
  }

  execute(raw) {
    const line = raw.trim();
    if (line) {
      this.history.push(line);
      this.historyIndex = this.history.length;
    }
    if (!line) {
      this.prompt();
      return;
    }
    // 和 bash 一样：以 # 开头的整行是注释，什么也不做
    if (line.startsWith('#')) {
      this.prompt();
      return;
    }
    const [cmd, ...args] = line.split(/\s+/);
    const arg = args.join(' ');
    switch (cmd) {
      case 'help':
        this.write(
          `${BOLD}可用命令${RESET}\n` +
            `  help              显示帮助\n` +
            `  ls [dir]          列出目录\n` +
            `  cd <dir>          切换目录（支持 ~ ..）\n` +
            `  pwd               显示当前路径\n` +
            `  cat <file>        查看文件\n` +
            `  echo <text>       回显文本\n` +
            `  whoami            当前用户\n` +
            `  uname [-a]        系统信息\n` +
            `  date              当前时间\n` +
            `  history           命令历史\n` +
            `  top / ps          进程列表\n` +
            `  clear             清屏（Ctrl+L）\n` +
            `  crt               显示 ASCII 徽标\n` +
            `  hc <state>        通过 OSC 7501 报告代理状态\n` +
            `  fakeclaude <state> 模拟 Claude Code 屏幕（working / blocked / idle）\n` +
            `  sz / rz           模拟 ZMODEM 下载 / 上传\n` +
            `  sudo <cmd>        试试看会发生什么\n` +
            `  exit / logout     断开连接`
        );
        break;
      case 'ls':
      case 'll': {
        const dir = this.resolve(arg);
        const entries = this.listDir(dir);
        if (!entries.length) {
          this.write(`${RED}ls: cannot access '${arg || dir}': No such file or directory${RESET}`);
        } else {
          this.write(`${DIM}total ${entries.length * 4}K${RESET}`);
          for (const name of entries) {
            const isDir = name.endsWith('/');
            const size = isDir ? '4096' : String(120 + name.length * 37);
            this.write(
              `${isDir ? 'drwxr-xr-x' : '-rw-r--r--'}  ${BOLD}${this.user.padEnd(6)}${RESET} ${this.user.padEnd(6)} ${size.padStart(6)}  ${isDir ? BLUE + name + RESET : name}`
            );
          }
        }
        break;
      }
      case 'cd': {
        const target = arg || '/home/demo';
        const dir = this.resolve(target);
        if (this.listDir(dir).length || dir === '/home/demo' || dir === '/home/demo/projects') {
          this.cwd = dir;
        } else {
          this.write(`${RED}cd: ${target}: No such file or directory${RESET}`);
        }
        break;
      }
      case 'pwd':
        this.write(this.cwd);
        break;
      case 'cat': {
        const target = arg ? path.posix.basename(this.resolve(arg)) : '';
        const dir = path.posix.dirname(this.resolve(arg || ''));
        const key = dir === '/home/demo' ? target : `${dir.slice('/home/demo/'.length)}/${target}`;
        if (DEMO_FILES[key]) this.write(DEMO_FILES[key]);
        else if (key === 'README.md' && this.cwd === '/home/demo') this.write(DEMO_FILES['README.md']);
        else this.write(`${RED}cat: ${arg || '(missing operand)'}: No such file or directory${RESET}`);
        break;
      }
      case 'echo':
        this.write(arg);
        break;
      case 'whoami':
        this.write(this.user);
        break;
      case 'uname':
        this.write(
          arg === '-a'
            ? 'Linux demo 6.8.0-myssh #1 SMP PREEMPT_DYNAMIC x86_64 GNU/Linux (模拟环境)'
            : 'Linux'
        );
        break;
      case 'date':
        this.write(new Date().toString());
        break;
      case 'history':
        this.history.forEach((h, i) => this.write(`  ${String(i + 1).padStart(3)}  ${h}`));
        break;
      case 'top':
      case 'ps':
        this.write(
          `${DIM}  PID USER      PR  NI    VIRT    RES  %CPU  %MEM     TIME+ COMMAND${RESET}\n` +
            `    1 root      20   0  167812  11204   0.0   0.3   0:01.20 systemd\n` +
            `  120 demo      20   0   98712   8420   0.0   0.2   0:00.08 demo-shell\n` +
            `  121 demo      20   0   15520   4120   0.1   0.1   0:00.02 top`
        );
        break;
      case 'clear':
        this.stream.write('\x1b[2J\x1b[H');
        break;
      case 'crt':
        this.write(
          `${CYAN} __  __       ____  ____  _   _ ${RESET}\n` +
            `${CYAN}|  \\/  |_   _/ ___||  _ \\| | | |${RESET}\n` +
            `${CYAN}| |\\/| | | | \\___ \\| |_) | |_| |${RESET}\n` +
            `${CYAN}| |  | | |_| |___) |  __/|  _  |${RESET}\n` +
            `${CYAN}|_|  |_|\\__, |____/|_|   |_| |_|${RESET}\n` +
            `${CYAN}        |___/                  ${RESET}`
        );
        break;
      case 'hc':
        this.stream.write(`\x1b]7501;state=${args[0] || 'working'}:app=demo-agent\x07`);
        this.write(`${DIM}已通过 OSC 7501 报告状态：${args[0] || 'working'}（查看标签页上的代理徽标）${RESET}`);
        break;
      case 'fakeclaude':
      case 'fake-agent':
        this.printFakeClaude(args[0] || 'working');
        return;
      case 'zmodem':
      case 'sz':
        this.startZmodem(args[0] || 'demo.txt');
        return;
      case 'rz':
        this.startZmodemReceive();
        return;
      case 'sudo':
        this.write(`${YELLOW}[sudo] password for ${this.user}: ${RESET}${RED}演示服务器不允许提权，请连接真实主机。${RESET}`);
        break;
      case 'exit':
      case 'logout':
        this.exit();
        return;
      case 'ssh':
        this.write(`${RED}ssh: 这是演示服务器，无法嵌套 SSH 会话。${RESET}`);
        break;
      default:
        this.write(`${RED}${cmd}: command not found${RESET}${DIM}（输入 help 查看可用命令）${RESET}`);
    }
    this.prompt();
  }

  exit() {
    if (this.closed) return;
    this.closed = true;
    this.write(`\n${DIM}Connection to demo closed.${RESET}`);
    try {
      this.stream.exit(0);
      this.stream.end();
    } catch {
      /* ignore */
    }
  }

  printFakeClaude(state) {
    const width = Math.min(46, Math.max(24, this.cols - 4));
    const pad = (text) => {
      const visible = text.replace(/\x1b\[[0-9;]*m/g, '');
      const fill = Math.max(0, width - visible.length);
      return `│ ${text}${' '.repeat(fill)}│`;
    };
    const lines = [`${BOLD}${CYAN}Claude Code${RESET}  ${DIM}(演示)${RESET}`, `╭${'─'.repeat(width)}╮`];
    if (state === 'blocked') {
      lines.push(pad('Do you want to proceed?'));
      lines.push(pad('❯ 1. Yes'));
      lines.push(pad('  2. No, and tell Claude what to do'));
    } else if (state === 'idle') {
      lines.push(pad('>'));
    } else {
      lines.push(pad('> 写一个 hello world'));
    }
    lines.push(`╰${'─'.repeat(width)}╯`);
    if (state === 'working') lines.push(`${YELLOW}✻ Thinking… (esc to interrupt · 12s · ↓ 1.2k tokens)${RESET}`);
    this.stream.write(`\x1b[2J\x1b[H${lines.join('\r\n')}\r\n`);
  }

  startZmodem(name) {
    const content = `Hello from ZMODEM demo\nfile: ${name}\ntime: ${new Date().toISOString()}\n`;
    const buf = Buffer.from(content, 'utf8');
    this.zmodem = true;
    const sentry = new Zmodem.Sentry({
      to_terminal: () => {},
      sender: (octets) => this.stream.write(Buffer.from(octets)),
      on_detect: (detection) => {
        let session;
        try {
          session = detection.confirm();
        } catch {
          return;
        }
        if (session.type !== 'send') return;
        session.on('session_end', () => {
          this.zmodem = false;
          this.zmodemSentry = null;
          this.write(`\r\n${DIM}ZMODEM 传输结束${RESET}\n`);
          this.prompt();
        });
        session
          .send_offer({
            name,
            size: buf.length,
            mtime: new Date(),
            mode: 0o644,
            files_remaining: 1,
            bytes_remaining: buf.length,
          })
          .then((xfer) => {
            if (xfer) xfer.end(buf).then(() => session.close()).catch(() => {});
          })
          .catch(() => {});
      },
      on_retract: () => {},
    });
    this.zmodemSentry = sentry;
    this.stream.write(Buffer.from(Zmodem.Header.build('ZRQINIT').to_hex()));
  }

  startZmodemReceive() {
    this.zmodem = true;
    const session = new Zmodem.Session.Receive();
    this.zmodemSentry = session;
    session.set_sender((octets) => this.stream.write(Buffer.from(octets)));
    session.on('offer', (offer) => {
      const details = offer.get_details();
      offer
        .accept()
        .then((payloads) => {
          const dir = path.join(DATA_DIR, 'uploads');
          fs.mkdirSync(dir, { recursive: true });
          const file = path.join(dir, path.basename(details.name || 'upload.bin'));
          fs.writeFileSync(file, Buffer.concat(payloads.map((p) => Buffer.from(p))));
          this.write(`\r\n${DIM}已接收 ${details.name}（${details.size} 字节）${RESET}`);
        })
        .catch(() => {});
    });
    session.on('session_end', () => {
      this.zmodem = false;
      this.write(`\r\n${DIM}ZMODEM 接收结束${RESET}\n`);
      this.prompt();
    });
    session.start();
  }
}

function ensureHostKey() {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  if (fs.existsSync(KEY_PATH)) return fs.readFileSync(KEY_PATH);
  const { privateKey } = crypto.generateKeyPairSync('rsa', {
    modulusLength: 2048,
    privateKeyEncoding: { type: 'pkcs1', format: 'pem' },
    publicKeyEncoding: { type: 'spki', format: 'pem' },
  });
  fs.writeFileSync(KEY_PATH, privateKey, { mode: 0o600 });
  return privateKey;
}

/* ------------------- demo agent probe / activity feed ------------------- */

function demoBase64(value) {
  return Buffer.from(String(value), 'utf8').toString('base64');
}

function demoProbeOutput() {
  const now = Math.floor(Date.now() / 1000);
  const lines = [
    'AGENT_PROBE_V1',
    '##PS',
    '  4242       02:13:45 claude --dangerously-skip-permissions',
    '  4301       00:12:03 codex',
    '  4402       00:01:22 opencode',
    '  4501       00:00:14 dsh',
    '##CWD',
    `CWD\t4242\t${demoBase64('/home/demo/projects/web')}`,
    `CWD\t4301\t${demoBase64('/home/demo/projects/api')}`,
    `CWD\t4402\t${demoBase64('/home/demo/projects/cli')}`,
    `CWD\t4501\t${demoBase64('/home/demo/projects/api')}`,
    '##FILES',
    `FILE\t${now}\t18432\t${demoBase64('/home/demo/.claude/projects/-home-demo-projects-web/1234.jsonl')}`,
    `FILE\t${now - 45}\t9210\t${demoBase64('/home/demo/.codex/sessions/2026/12/15/rollout-2026-12-15T08-00-00-abc.jsonl')}`,
    `FILE\t${now - 150}\t51200\t${demoBase64('/home/demo/.dsh/sessions/--home-demo-projects-api--/session-abc/session.v4.jsonl.zstd')}`,
    `FILE\t${now - 600}\t7310\t${demoBase64('/home/demo/.claude/projects/-home-demo-projects-cli/999.jsonl')}`,
    'AGENT_PROBE_END',
  ];
  return lines.join('\r\n') + '\r\n';
}

function demoCommandPath(command) {
  const match = String(command).match(/'([^']+)'/);
  return match ? match[1] : '';
}

function demoFeedOutput(filePath) {
  const ts = new Date().toISOString();
  if (filePath.includes('/.claude/')) {
    return [
      { type: 'user', message: { role: 'user', content: '请帮我检查登录模块的错误处理' }, timestamp: ts },
      {
        type: 'assistant',
        message: {
          role: 'assistant',
          content: [
            { type: 'text', text: '我先看一下 auth.js 的实现。' },
            { type: 'tool_use', name: 'Read', input: { file_path: 'src/auth.js' } },
          ],
        },
        timestamp: ts,
      },
      {
        type: 'user',
        message: { role: 'user', content: [{ type: 'tool_result', content: 'export async function login() { ... }' }] },
        timestamp: ts,
      },
      {
        type: 'assistant',
        message: {
          role: 'assistant',
          content: [{ type: 'tool_use', name: 'Edit', input: { file_path: 'src/auth.js' } }],
        },
        timestamp: ts,
      },
    ]
      .map((line) => JSON.stringify(line))
      .join('\n') + '\n';
  }
  if (filePath.includes('/.codex/')) {
    return [
      { type: 'event_msg', payload: { type: 'user_message', message: '修复 CI 里失败的测试' }, timestamp: ts },
      {
        type: 'response_item',
        payload: { type: 'message', role: 'assistant', content: '我先运行 npm test 看看失败原因。' },
        timestamp: ts,
      },
      {
        type: 'response_item',
        payload: { type: 'function_call', name: 'shell', arguments: '{"command":"npm test"}' },
        timestamp: ts,
      },
    ]
      .map((line) => JSON.stringify(line))
      .join('\n') + '\n';
  }
  return `[${ts}] demo agent output for ${filePath}\n`;
}

export function startDemoServer({ port = 2222, host = '127.0.0.1', quiet = false } = {}) {
  vfsInit();
  const hostKey = ensureHostKey();
  const server = new Server({ hostKeys: [hostKey] }, (client) => {
    client.on('authentication', (ctx) => {
      if (ctx.method === 'password' && ctx.password === 'demo') return ctx.accept();
      if (ctx.method === 'keyboard-interactive') {
        return ctx.prompt([{ prompt: 'Password: ', echo: false }], (answers) => {
          if (answers && answers[0] === 'demo') ctx.accept();
          else ctx.reject();
        });
      }
      if (ctx.method === 'none') return ctx.reject(['password', 'keyboard-interactive']);
      return ctx.reject();
    });
    client.on('ready', () => {
      client.on('session', (accept) => {
        const session = accept();
        session.on('pty', (acceptPty) => {
          if (acceptPty) acceptPty();
        });
        session.on('window-change', (acceptChange) => {
          if (acceptChange) acceptChange();
        });
        attachDemoSftp(session);
        session.on('shell', (acceptShell) => {
          const stream = acceptShell();
          const shell = new DemoShell(stream);
          stream.on('data', (data) => {
            if (shell.zmodem && shell.zmodemSentry) {
              try {
                shell.zmodemSentry.consume(Array.from(data));
              } catch (err) {
              }
            } else shell.onData(data);
          });
          stream.on('close', () => {
            shell.closed = true;
          });
          shell.start();
        });
        session.on('exec', (acceptExec, rejectExec, info) => {
          const stream = acceptExec();
          const command = info && info.command ? info.command : '';
          const quotedPath = demoCommandPath(command);
          let output;
          if (command.includes('AGENT_PROBE')) output = demoProbeOutput();
          else if (command.includes('AGENT_FEED') || (quotedPath.startsWith('/home/demo/') && command.includes('tail -n'))) {
            output = demoFeedOutput(quotedPath);
          }
          else output = `demo exec: ${command}\r\n`;
          stream.write(output);
          stream.exit(0);
          stream.end();
        });
      });
    });
    client.on('error', () => {
      /* client errors are expected during disconnects */
    });
  });

  server.on('error', (err) => {
    if (!quiet) console.error('[demo]', err.message);
  });
  server.listen(port, host, () => {
    if (!quiet) {
      console.log(`[demo] demo SSH server listening on ${host}:${port} (user: demo, password: demo)`);
    }
  });
  return server;
}

const isMain =
  process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url;
if (isMain) {
  startDemoServer({ port: Number(process.env.DEMO_PORT || 2222), host: process.env.DEMO_HOST || '127.0.0.1' });
}

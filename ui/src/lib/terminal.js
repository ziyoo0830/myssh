import { Terminal } from '@xterm/xterm';
import { FitAddon } from '@xterm/addon-fit';
import { SearchAddon } from '@xterm/addon-search';
import { WebLinksAddon } from '@xterm/addon-web-links';
import { themeOf } from './themes.js';
import { detectScreen, applyTransition, labelFor, STATE_LABEL } from './agent-detect.js';
import { clearSessionTimers } from './terminal-timers.js';
import { getState, updateTab, toast, confirm as confirmDialog } from '../store.js';
import { wsBase } from './remote.js';

const MAX_FONT = 40;
const MIN_FONT = 8;
const OSC_AUTHORITY_MS = 30000;
const SFTP_TIMEOUT_MS = 30000;

/* Ctrl+V 智能粘贴：超过这个规模就写到服务器 /tmp，而不是往终端里刷 */
const LARGE_PASTE_CHARS = 3000;
const LARGE_PASTE_LINES = 40;
const CLIP_CHUNK = 4 * 1024 * 1024;

/**
 * P2-3 用量追踪：从终端最近行里解析 token 计数（"1.2k tokens"、"1,234 tokens"、
 * "· 8.4k tokens"），取最后一次出现的最大值。返回 { tokens, raw } 或 null。
 */
function extractTokenUsage(lines) {
  let tokens = null;
  let raw = '';
  for (const line of lines) {
    const m = line.match(/[·•|]?\s*([\d.,]+)\s*k?\s*tokens?\b/i);
    if (!m) continue;
    const num = parseFloat(String(m[1]).replace(/,/g, ''));
    if (!Number.isFinite(num)) continue;
    const isK = /k\s*tokens?\b/i.test(line.slice(m.index));
    const value = isK ? num * 1000 : num;
    if (tokens === null || value > tokens) {
      tokens = value;
      raw = m[0].trim();
    }
  }
  return tokens === null ? null : { tokens: Math.round(tokens), raw };
}

function base64FromBytes(bytes) {
  let binary = '';
  for (let i = 0; i < bytes.length; i += 0x8000) {
    binary += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
  }
  return btoa(binary);
}

function wsUrl() {
  return `${wsBase()}/ws/pane`;
}

function escapeHtml(value) {
  return String(value == null ? '' : value)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

/**
 * One xterm terminal bound to one server-side SSH pane.
 *
 * The component owns only the mount point and a little chrome (find bar,
 * ZMODEM bar); everything terminal-related is imperative and lives here.
 */
export class TerminalSession {
  constructor(tab, container, callbacks = {}) {
    const initial = tab || {};
    this.tab = initial;
    this.id = initial.id;
    this.session = { ...(initial.session || {}) };
    this.container = container;
    this.hostEl = container;
    this.callbacks = callbacks || {};

    this._updateTab = typeof callbacks.updateTab === 'function' ? callbacks.updateTab : updateTab;
    this._notify = typeof callbacks.toast === 'function' ? callbacks.toast : toast;
    this._confirmFn = typeof callbacks.confirm === 'function' ? callbacks.confirm : confirmDialog;

    this.status = 'idle';
    this.paneId = initial.paneId || null;
    this.ws = null;
    this.term = null;
    this.fitAddon = null;
    this.searchAddon = null;
    this.sentry = null;
    this.zsession = null;
    this.zmodemActive = false;
    this.zmodem = initial.zmodem || null;
    this.Zmodem = null;
    /*
     * Bytes held back because they look like the start of a ZMODEM hex header
     * ("**" + ZDLE). zmodem.js forwards a header that arrives split across two
     * packets to the terminal before it can recognise it, which paints garbage
     * like "**B0100000063f694" on screen; we buffer those bytes and drop them
     * once the header is confirmed.
     */
    this._zhold = null;
    this._zholdTimer = null;
    /* 会话结束后短暂静默：远端 pty 会回显我们发过去的中止序列（CAN/BS），
       这段时间里只滤掉协议字节，正常输出照常显示。 */
    this._zmodemQuietUntil = 0;
    /* 进度走本地订阅，不经过全局 store —— 传输时不会让其它窗格跟着重渲染 */
    this._progressListeners = new Set();
    /* 同上：命令是否在跑也用本地订阅 */
    this._busyListeners = new Set();
    this._busy = false;
    this._busyTimer = null;

    this.decoder = new TextDecoder('utf-8');
    this.manualClose = false;
    this.disposed = false;
    this.lastSize = {
      cols: Number(initial.size && initial.size.cols) || 100,
      rows: Number(initial.size && initial.size.rows) || 30,
    };
    this.connectedAt = initial.connectedAt || 0;
    this.info = initial.info || null;
    this.logPath = initial.logPath || null;
    this.replayPending = false;
    /* 断线自动重连（只对带 startCommand 的保活会话生效） */
    this._reconnectAttempts = 0;
    this._reconnectTimer = null;
    this.findVisible = false;
    this.findQuery = '';

    this.detectTimer = null;
    this.fitTimer = null;
    this.ro = null;

    this.agent = initial.agent || null;
    this.agentLabelOverride = '';
    this.agentReportAt = 0;
    this.agentViewed = Boolean(getState().activeTabId === this.id);
    this.lastAgentKey = '';
    this.dynamicTitle = '';

    this.sftpPending = new Map();
    this.sftpSeq = 0;
    this.portPending = new Map();
    this.portSeq = 0;

    this.build();
  }

  /* ------------------------------------------------------------------ */
  /* setup                                                               */
  /* ------------------------------------------------------------------ */

  build() {
    if (!this.hostEl) throw new Error('终端容器不存在');
    this.hostEl.replaceChildren();

    this.createTerminal();
    this.installKeyHandlers();
    this.installFontZoom();
    this.installAddons();
    this.installStreamHandlers();
    this.installResizeObserver();
  }

  /** 按会话配置创建 xterm 实例 */
  createTerminal() {
    const session = this.session;
    this.term = new Terminal({
      cursorBlink: true,
      cursorStyle: 'block',
      // 统一用 JetBrains Mono，缺字体时回退到等宽字体
      fontFamily: '"JetBrains Mono", "Cascadia Mono", Consolas, "Courier New", monospace',
      fontSize: Number(session.fontSize) || 14,
      scrollback: Number(session.scrollback) || 5000,
      // TUI 皮肤下用绿字黑底，其它皮肤用会话自己的配色（默认 Traditional）
      theme: themeOf(this.schemeName()),
      allowProposedApi: true,
      macOptionIsMeta: true,
      rightClickSelectsWord: false,
      tabStopWidth: 8,
      smoothScrollDuration: 0,
      rescaleOverlappingGlyphs: true,
    });
  }

  /** Alt+数字 切窗格；Ctrl+滚轮 调字号 */
  installKeyHandlers() {
    const { term } = this;
    /*
     * Alt+数字 在终端里等价于 ESC 前缀（readline 会显示 (arg: n)），
     * 必须在 xterm 层拦掉：返回 false 表示不把这次按键发给远端。
     */
    term.attachCustomKeyEventHandler((event) => {
      if (event.type !== 'keydown') return true;
      // P2-5 kitty 键盘协议：Enter 带修饰键时发 CSI u 序列，让远端程序
      // 能区分 Shift+Enter / Ctrl+Enter / Alt+Enter（readline、tmux、vim）。
      if (event.code === 'Enter' && (event.shiftKey || event.ctrlKey || event.altKey) && !event.metaKey) {
        const mod = event.shiftKey ? 2 : event.altKey ? 3 : 5;
        if (this.ws && this.ws.readyState === 1) {
          this.send({ type: 'input', data: `\x1b[13;${mod}u` });
        }
        return false;
      }
      if (!event.altKey || event.ctrlKey || event.metaKey) return true;
      if (!/^Digit[1-9]$/.test(event.code)) return true;
      const index = Number(event.code.slice(5));
      if (typeof this.onAltDigit === 'function') this.onAltDigit(index);
      return false;
    });
  }

  /** Ctrl + 滚轮：调整当前终端字号并自动重排 */
  installFontZoom() {
    const { term } = this;
    // Ctrl + 滚轮：调整当前终端字号并自动重排
    const wheelTarget = this.hostEl || term.element;
    if (wheelTarget) {
      wheelTarget.addEventListener(
        'wheel',
        (event) => {
          if (!event.ctrlKey) return;
          event.preventDefault();
          event.stopPropagation();
          const next = (Number(this.session.fontSize) || 14) + (event.deltaY < 0 ? 1 : -1);
          this.setFontSize(next);
          if (this._notify) this._notify(`字号 ${this.session.fontSize}px`);
        },
        { capture: true, passive: false }
      );
    }
  }

  /** fit / search / 链接点击三个 addon */
  installAddons() {
    const { term } = this;
    this.fitAddon = new FitAddon();
    this.searchAddon = new SearchAddon();
    term.loadAddon(this.fitAddon);
    term.loadAddon(this.searchAddon);
    term.loadAddon(
      new WebLinksAddon((event, uri) => {
        try {
          window.open(uri, '_blank', 'noopener');
        } catch {
          /* ignore popup failures */
        }
      })
    );
  }

  /** 打开终端、接管输入 / 尺寸 / 标题，并挂上 ZMODEM 哨兵 */
  installStreamHandlers() {
    const { term } = this;
    term.open(this.hostEl);
    term.parser.registerOscHandler(7501, (data) => {
      this.setAgentStatus(data);
      return true;
    });

    // OSC 52：远程程序（如 tmux set-clipboard / vim）把文本推到剪贴板。
    // 格式：c;p;base64（p 可以是 0/1/2，c 是字符集标识）。
    term.parser.registerOscHandler(52, (data) => {
      this.handleOsc52(data);
      return true;
    });

    this.installZmodem();

    term.onData((data) => {
      if (this.zsession) return;
      // Typing means the user is interacting: stop trusting a stale OSC
      // report and let the live screen take over again.
      if (this.agent && this.agent.source === 'osc') this.agentReportAt = 0;
      if (this.ws && this.ws.readyState === 1) this.send({ type: 'input', data });
    });

    term.onResize(({ cols, rows }) => {
      this.lastSize = { cols, rows };
      this._update({ size: this.lastSize });
      if (this.ws && this.ws.readyState === 1) this.send({ type: 'resize', cols, rows });
    });

    term.onTitleChange((title) => {
      if (title) this.dynamicTitle = title;
    });
  }

  /** 容器尺寸变化时重排（xterm 自己不会跟着 flex 容器变） */
  installResizeObserver() {
    if (typeof ResizeObserver !== 'undefined') {
      this.ro = new ResizeObserver(() => this.scheduleFit());
      try {
        this.ro.observe(this.hostEl);
      } catch {
        this.ro = null;
      }
    }
  }

  installZmodem() {
    const Z = typeof window !== 'undefined' ? window.Zmodem : null;
    this.Zmodem = Z;
    if (!Z || typeof Z.Sentry !== 'function') return;
    try {
      this.sentry = new Z.Sentry({
        // zmodem.js deliberately forwards the first ZRQINIT/ZRINIT header to
        // the terminal; suppress all ZMODEM traffic (including that header and
        // any "garbage" the session reports) so the screen stays clean.
        to_terminal: (octets) => this.zmodemToTerminal(octets),
        sender: (octets) => this.sendRaw(octets),
        on_detect: (detection) => this.onZmodemDetect(detection),
        on_retract: () => {
          this.zmodemActive = false;
          if (!this.zsession) this.setZmodem(false);
        },
      });
    } catch {
      this.sentry = null;
    }
  }

  /**
   * Terminal sink for the ZMODEM sentry.
   *
   * Inside an active session everything is protocol traffic and stays off the
   * screen. Outside one we still have to swallow the ZRINIT/ZRQINIT header,
   * because zmodem.js hands it to us before it has parsed it — the signature
   * is "**" followed by ZDLE (0x18), so any chunk carrying it is held back and
   * discarded when detection confirms. A short timer releases the buffer when
   * it turns out to be ordinary output.
   */
  zmodemToTerminal(octets) {
    if (this.zmodemActive) return;
    let bytes = octets instanceof Uint8Array ? Array.from(octets) : Array.from(octets || []);
    if (Date.now() < this._zmodemQuietUntil) {
      bytes = this.stripZmodemNoise(bytes);
      if (!bytes.length) return;
    }
    const pending = this._zhold ? this._zhold.concat(bytes) : bytes;
    const looksLikeHeader = (list) => {
      for (let i = 0; i + 2 < list.length; i += 1) {
        if (list[i] === 42 && list[i + 1] === 42 && list[i + 2] === 24) return true;
      }
      // "**" may be split across packets; hold while the tail could still grow
      // into a signature.
      const last = list[list.length - 1];
      const prev = list[list.length - 2];
      return last === 42 || (last === 24 && prev === 42);
    };
    if (looksLikeHeader(pending)) {
      this._zhold = pending;
      if (this._zholdTimer) clearTimeout(this._zholdTimer);
      this._zholdTimer = setTimeout(() => this.releaseZmodemHold(), 150);
      return;
    }
    this.releaseZmodemHold();
    if (bytes.length) this.writeBytes(bytes);
  }

  /**
   * 去掉 ZMODEM 噪音：CAN(0x18)、BS(0x08) 以及 "**" 开头的十六进制头。
   * 中止时这些字节会被远端 pty 原样回显，留在屏幕上就是一堆 ^^ 和方块。
   */
  stripZmodemNoise(bytes) {
    const out = [];
    for (let i = 0; i < bytes.length; i += 1) {
      const b = bytes[i];
      if (b === 24 || b === 8) continue;
      if (b === 42 && bytes[i + 1] === 42) {
        // 跳到行尾，整段头都不要
        while (i < bytes.length && bytes[i] !== 10 && bytes[i] !== 13) i += 1;
        continue;
      }
      out.push(b);
    }
    return out;
  }

  /** Flush bytes that were held back but turned out not to be ZMODEM traffic. */
  releaseZmodemHold() {
    if (this._zholdTimer) {
      clearTimeout(this._zholdTimer);
      this._zholdTimer = null;
    }
    const held = this._zhold;
    this._zhold = null;
    if (held && held.length && !this.zmodemActive && !this.disposed) this.writeBytes(held);
  }

  /** Drop held bytes for good (they were a real ZMODEM header). */
  discardZmodemHold() {
    if (this._zholdTimer) {
      clearTimeout(this._zholdTimer);
      this._zholdTimer = null;
    }
    this._zhold = null;
  }

  /* ------------------------------------------------------------------ */
  /* connection                                                          */
  /* ------------------------------------------------------------------ */

  configPayload() {
    const s = this.session;
    return {
      host: s.host,
      port: Number(s.port) || 22,
      username: s.username,
      auth: {
        method: (s.auth && s.auth.method) || 'password',
        password: (s.auth && s.auth.password) || '',
        keyPath: (s.auth && s.auth.keyPath) || '',
        passphrase: (s.auth && s.auth.passphrase) || '',
      },
      term: s.term || 'xterm-256color',
      cols: this.lastSize.cols,
      rows: this.lastSize.rows,
      logging: { enabled: Boolean(s.logging && s.logging.enabled) },
      acceptNewHostKey: Boolean(s.acceptNewHostKey),
    };
  }

  connect() {
    if (this.disposed || !this.term) return;
    if (this.status === 'connecting' || this.status === 'connected') return;

    if (this.ws && this.ws.readyState === 1) this.send({ type: 'close' });
    this.closeWs();
    this._rejectPending('连接已重置');
    this.cancelZmodem();
    this.manualClose = false;
    this.decoder = new TextDecoder('utf-8');
    this.replayPending = false;
    /* 每次重连都重新决定要不要注入 TUI 提示符 */
    this._tuiPromptArmed = false;
    this._tuiPromptDone = false;
    this.term.reset();
    this.writeLine(
      `\x1b[1;33m正在${this.paneId ? '附加到' : '连接'} ${this.session.username}@${this.session.host}:${this.session.port} …\x1b[0m`
    );
    this.setStatus('connecting');
    this.fit();

    let ws;
    try {
      ws = new WebSocket(wsUrl());
    } catch (err) {
      this.reportError(err);
      return;
    }
    this.ws = ws;

    ws.onopen = () => {
      if (this.disposed || this.ws !== ws) {
        try {
          ws.close();
        } catch {
          /* ignore */
        }
        return;
      }
      if (this.paneId) {
        this.send({ type: 'attach', paneId: this.paneId });
      } else {
        this.send({
          type: 'create',
          config: this.configPayload(),
          cols: this.lastSize.cols,
          rows: this.lastSize.rows,
        });
      }
    };

    ws.onmessage = (event) => {
      if (this.ws !== ws) return;
      try {
        this.onMessage(event.data);
      } catch (err) {
        this.reportError(err);
      }
    };

    ws.onerror = () => {};

    ws.onclose = () => {
      if (this.ws !== ws) return;
      this.ws = null;
      this._rejectPending('与服务器的连接已关闭');
      if (this.disposed || this.manualClose) return;
      if (this.status !== 'disconnected' && this.status !== 'error') {
        this.writeLine('\x1b[2m[与服务器的连接已关闭]\x1b[0m');
        this.setStatus('disconnected');
      }
      this.scheduleReconnect();
    };
  }

  reconnect() {
    if (this.status === 'connecting' || this.status === 'connected') return;
    this.restart();
  }

  /**
   * 只有「保活型」会话（带 startCommand，比如 tmux attach hermes）才自动重连：
   * 普通 shell 断开后交给用户手动重连，避免后台反复建会话。
   */
  scheduleReconnect() {
    if (!this.session.startCommand || this.disposed || this.manualClose) return;
    if (this._reconnectAttempts >= 5) {
      this.writeLine('\x1b[33m[自动重连失败，请手动重连]\x1b[0m');
      return;
    }
    const delay = Math.min(1000 * 2 ** this._reconnectAttempts, 15000);
    this._reconnectAttempts += 1;
    this.writeLine(`\x1b[2m[连接断开，${Math.round(delay / 1000)} 秒后自动重连（第 ${this._reconnectAttempts} 次）]\x1b[0m`);
    this._reconnectTimer = setTimeout(() => {
      if (this.disposed || this.manualClose) return;
      this.restart();
    }, delay);
  }

  restart() {
    if (this.disposed) return;
    this.manualClose = false;
    this.cancelZmodem();
    if (this.ws && this.ws.readyState === 1) this.send({ type: 'close' });
    this.closeWs();
    this._rejectPending('连接已重置');
    this.paneId = null;
    this._update({ paneId: null, canRestart: false });
    this.status = 'idle';
    this.connect();
  }

  disconnect() {
    if (this.disposed) return;
    this.manualClose = true;
    this.cancelZmodem();
    this._rejectPending('连接已断开');
    if (this.ws && this.ws.readyState === 1) this.send({ type: 'close' });
    this.paneId = null;
    this._update({ paneId: null });
    this.setStatus('disconnected');
    const ws = this.ws;
    setTimeout(() => {
      if (!this.ws || this.ws === ws) this.closeWs();
    }, 80);
  }

  closeWs() {
    const ws = this.ws;
    this.ws = null;
    if (ws) {
      try {
        ws.close();
      } catch {
        /* ignore */
      }
    }
  }

  disposeWs() {
    this.closeWs();
  }

  send(obj) {
    if (!this.ws || this.ws.readyState !== 1) return false;
    try {
      this.ws.send(JSON.stringify(obj));
      return true;
    } catch {
      return false;
    }
  }

  /* ------------------------------------------------------------------ */
  /* server messages                                                     */
  /* ------------------------------------------------------------------ */

  onMessage(raw) {
    if (this.disposed) return;
    let msg;
    try {
      msg = JSON.parse(typeof raw === 'string' ? raw : String(raw));
    } catch {
      return;
    }
    if (!msg || typeof msg.type !== 'string') return;

    switch (msg.type) {
      case 'pane':
        this.handlePane(msg);
        break;
      case 'status':
        this.handleStatus(msg);
        break;
      case 'data':
        this.handleData(msg);
        break;
      case 'agent':
        this.applyServerAgent(msg);
        break;
      case 'hostkey':
        this.handleHostKey(msg).catch(() => {});
        break;
      case 'error':
        if (msg.code === 'pane_not_found') {
          // 服务端窗格已不存在（例如应用重启）：退化为新建会话，不打扰用户
          this.paneId = null;
          this._update({ paneId: null });
          this.setStatus('connecting');
          setTimeout(() => {
            if (this.disposed) return;
            this.restart();
          }, 80);
          break;
        }
        this.writeLine(`\x1b[1;31m${msg.message || '连接失败'}\x1b[0m`);
        this.setStatus('error');
        break;
      case 'closed':
        this._rejectPending(msg.reason || '连接已关闭');
        if (this.status !== 'error') {
          this.writeLine(`\x1b[2m[${msg.reason || '连接已关闭'}]\x1b[0m`);
          this.setStatus('disconnected');
        }
        this.paneId = null;
        this._update({
          paneId: null,
          /* 带 startCommand 的保活会话（tmux attach hermes）退出后允许一键重启 */
          ...(msg.canRestart ? { canRestart: true } : { canRestart: false }),
        });
        this.closeWs();
        break;
      case 'log':
        this.logPath = msg.enabled ? msg.path || null : null;
        this._update({ logPath: this.logPath });
        this._notify(
          msg.enabled ? `会话日志已开启：${msg.path || this.logPath}` : '会话日志已停止'
        );
        break;
      case 'sftp':
        this.handleSftp(msg);
        break;
      case 'port-forward':
        this.handlePortForward(msg);
        break;
      case 'shell-open':
        this.focus();
        break;
      default:
        break;
    }
  }

  handlePane(msg) {
    this.paneId = msg.paneId || this.paneId;
    if (msg.title) this.session.name = msg.title;
    this.session.host = msg.host || this.session.host;
    this.session.port = msg.port || this.session.port;
    this.session.username = msg.username || this.session.username;
    this.connectedAt = msg.createdAt || this.connectedAt;

    if (msg.replay) {
      this.replayPending = true;
      this.decoder = new TextDecoder('utf-8');
      try {
        this.term.reset();
      } catch {
        /* ignore */
      }
    }

    if (msg.agent) this.applyServerAgent(msg.agent);

    if (msg.status === 'connected') {
      if (!this.connectedAt) this.connectedAt = Date.now();
      this.info = this.connectionInfo();
      this.setStatus('connected');
      this._reconnectAttempts = 0;
      this.sendStartCommand();
      this.sendTuiPrompt();
    } else if (msg.status === 'connecting') {
      this.setStatus('connecting');
    } else if (msg.status === 'closed') {
      this.setStatus('disconnected');
    }

    this._update({
      paneId: this.paneId,
      name: this.session.name,
      connectedAt: this.connectedAt,
      info: this.info,
    });
  }

  /** 连上后执行会话自带的启动命令（例如 tmux attach hermes-x）。 */
  sendStartCommand() {
    this._startCommandSent = false;
    if (!this.session.startCommand) return;
    this._startCommandSent = true;
    setTimeout(() => {
      if (this.disposed) return;
      this.send({ type: 'input', data: `${this.session.startCommand}\r` });
    }, 600);
  }

  /**
   * 可选：连接后把本次会话的提示符换成 TUI 风格。
   * 只 export PS1，不动服务器上的任何文件；默认关闭，且带 startCommand
   * 的会话（tmux attach 等）不注入，免得命令打进 tmux 里。
   */
  sendTuiPrompt() {
    const settings = getState().settings || {};
    if (!settings.tuiPrompt || this.session.startCommand) return;
    /*
     * 连接状态到达时 shell 可能还没就绪，太早的输入会被丢掉。
     * 正常时机由第一段真实输出触发（见 handleData），这里只做兜底。
     */
    clearTimeout(this._tuiPromptTimer);
    this._tuiPromptArmed = false;
    this._tuiPromptDone = false;
    this._tuiPromptTimer = setTimeout(() => this.injectTuiPrompt(), 8000);
  }

  /** 真正投递一次，投完就结束（避免重复回显） */
  injectTuiPrompt() {
    if (this.disposed || this._tuiPromptDone) return;
    this._tuiPromptDone = true;
    clearTimeout(this._tuiPromptTimer);
    this.send({ type: 'input', data: "export PS1='[\\u@\\h \\W]\\$ '\r" });
  }

  /** 当前终端配色：TUI 皮肤固定绿字黑底，其它皮肤用会话自己的配色 */
  schemeName() {
    const settings = getState().settings || {};
    if (settings.theme === 'tui') return 'tui';
    return this.session.colorScheme || 'traditional';
  }

  /** 切皮肤时立即刷新配色（xterm 支持运行时改 theme） */
  applyScheme() {
    if (!this.term) return;
    this.term.options.theme = themeOf(this.schemeName());
  }

  handleStatus(msg) {
    if (msg.state === 'connecting') {
      this.setStatus('connecting');
    } else if (msg.state === 'connected') {
      if (!this.connectedAt) this.connectedAt = Date.now();
      this.info = msg.info || this.connectionInfo(msg.auth);
      this.setStatus('connected');
      this._reconnectAttempts = 0;
      this.sendStartCommand();
      this.sendTuiPrompt();
      this._update({ info: this.info, connectedAt: this.connectedAt });
    } else if (msg.state === 'error') {
      this.setStatus('error');
    } else if (msg.state === 'sleeping') {
      this.setStatus('sleeping');
      this._update({ sleeping: true, sleepingReason: msg.message || '空闲休眠' });
      this._notify(`会话已休眠（${msg.message || '空闲' }）。输入任意字符自动唤醒。`);
    } else if (msg.state === 'closed' || msg.state === 'disconnected') {
      this.setStatus('disconnected');
    }
  }

  connectionInfo(auth) {
    return {
      host: this.session.host,
      port: this.session.port,
      username: this.session.username,
      auth: auth || (this.session.auth && this.session.auth.method) || 'ssh',
    };
  }

  handleData(msg) {
    const bytes = this.base64ToBytes(msg.b64);
    // 非回放的输出说明对端正在干活（比如跑 find），用来点亮「工作中」图标
    if (!msg.replay) {
      this.markBusy();
      /*
       * 第一段真实输出说明 shell 已经起来了，等提示符画完再注入 TUI PS1；
       * 每个连接只注入一次，避免命令在终端里回显两遍。
       */
      if (this._tuiPromptTimer && !this._tuiPromptDone && !this._tuiPromptArmed) {
        this._tuiPromptArmed = true;
        setTimeout(() => this.injectTuiPrompt(), 1200);
      }
    }
    if (msg.replay) {
      this.write(this.decoder.decode(bytes, { stream: true }));
    } else if (this.sentry) {
      try {
        this.sentry.consume(bytes);
      } catch {
        // A malformed ZMODEM detection must not take the whole terminal
        // down; fall back to rendering the bytes as ordinary output.
        this.write(this.decoder.decode(bytes, { stream: true }));
      }
      this.replayPending = false;
    } else {
      this.write(this.decoder.decode(bytes, { stream: true }));
    }
    this.scheduleDetect();
  }

  async handleHostKey(msg) {
    if (msg.action === 'added') {
      this._notify(
        `首次连接 ${msg.id}，已记录 ${msg.keyType || 'SSH'} 主机密钥 ${String(msg.fingerprint || '').slice(0, 22)}…`
      );
      return;
    }
    if (msg.action === 'changed') {
      this._notify(`主机密钥已更新：${msg.id}`);
      return;
    }
    if (msg.action !== 'mismatch') return;

    // 恢复指引：让用户删掉旧的 known_hosts 记录（或手动核对）
    const [host, port] = String(msg.id || '').split(':');
    const recover = port
      ? `ssh-keygen -R "${host}" -p ${port}`
      : `ssh-keygen -R "${host}"`;
    let ok = false;
    try {
      ok = await this._confirmFn({
        title: '主机密钥不匹配',
        message:
          `服务器 <b>${escapeHtml(msg.id)}</b> 的主机密钥与记录不一致！<br>` +
          '可能存在中间人攻击。<br><br>' +
          `记录：<span class="mono">${escapeHtml(msg.known)}</span><br>` +
          `当前：<span class="mono">${escapeHtml(msg.fingerprint)}</span><br><br>` +
          '确认这是目标服务器并信任新密钥吗？<br><br>' +
          `如需彻底清除旧记录（下次连接重新提示）：<span class="mono">${escapeHtml(recover)}</span>`,
        danger: true,
        okLabel: '信任并重连',
        cancelLabel: '取消',
      });
    } catch (err) {
      this._notify('主机密钥确认失败：' + (err && err.message ? err.message : err));
      return;
    }
    if (!ok || this.disposed) return;
    this.session.acceptNewHostKey = true;
    this._update({ session: { ...this.session } });
    this.restart();
  }

  /* ------------------------------------------------------------------ */
  /* SFTP                                                               */
  /* ------------------------------------------------------------------ */

  sftpRequest(op, params = {}) {
    return new Promise((resolve, reject) => {
      if (!this.ws || this.ws.readyState !== 1) {
        reject(new Error('当前标签页未连接'));
        return;
      }
      const id = `sftp_${++this.sftpSeq}_${Date.now().toString(36)}`;
      const timer = setTimeout(() => {
        this.sftpPending.delete(id);
        reject(new Error('SFTP 请求超时'));
      }, SFTP_TIMEOUT_MS);
      this.sftpPending.set(id, { resolve, reject, timer });
      const sent = this.send({ type: 'sftp', ...params, op, id });
      if (!sent) {
        clearTimeout(timer);
        this.sftpPending.delete(id);
        reject(new Error('当前标签页未连接'));
      }
    });
  }

  handleSftp(msg) {
    const pending = this.sftpPending.get(msg.id);
    if (!pending) return;
    this.sftpPending.delete(msg.id);
    clearTimeout(pending.timer);
    if (msg.ok) pending.resolve(msg);
    else pending.reject(new Error(msg.error || 'SFTP 操作失败'));
  }

  /* ------------------------------------------------------------------ */
  /* 端口转发（P1-1）                                                    */
  /* ------------------------------------------------------------------ */

  portForwardRequest(op, params = {}) {
    return new Promise((resolve, reject) => {
      if (!this.ws || this.ws.readyState !== 1) {
        reject(new Error('当前标签页未连接'));
        return;
      }
      const id = `pf_${++this.portSeq}_${Date.now().toString(36)}`;
      const timer = setTimeout(() => {
        this.portPending.delete(id);
        reject(new Error('端口转发请求超时'));
      }, SFTP_TIMEOUT_MS);
      this.portPending.set(id, { resolve, reject, timer });
      const sent = this.send({ type: 'port-forward', op, ...params, id });
      if (!sent) {
        clearTimeout(timer);
        this.portPending.delete(id);
        reject(new Error('当前标签页未连接'));
      }
    });
  }

  handlePortForward(msg) {
    const pending = this.portPending.get(msg.id);
    if (!pending) return;
    this.portPending.delete(msg.id);
    clearTimeout(pending.timer);
    if (msg.ok) pending.resolve(msg);
    else pending.reject(new Error(msg.error || '端口转发操作失败'));
  }

  /** 扫描远程常见端口。 */
  async portScan(ports) {
    return this.portForwardRequest('list', { ports });
  }

  /** 本地端口 -> 远程目标。 */
  async portForwardLocal(localPort, remoteHost, remotePort) {
    return this.portForwardRequest('forward-local', { localPort, remoteHost, remotePort });
  }

  /** 远程端口 -> 本地目标。 */
  async portForwardRemote(remotePort, localHost, localPort) {
    return this.portForwardRequest('forward-remote', { remotePort, localHost, localPort });
  }

  _rejectPending(reason) {
    const message = reason || '连接已关闭';
    for (const pending of this.sftpPending.values()) {
      clearTimeout(pending.timer);
      try {
        pending.reject(new Error(message));
      } catch {
        /* ignore */
      }
    }
    this.sftpPending.clear();
    for (const pending of this.portPending.values()) {
      clearTimeout(pending.timer);
      try {
        pending.reject(new Error(message));
      } catch {
        /* ignore */
      }
    }
    this.portPending.clear();
  }

  sftpRealpath(path = '.') {
    return this.sftpRequest('realpath', { path });
  }

  sftpList(path = '.') {
    return this.sftpRequest('list', { path });
  }

  sftpDownload(path) {
    return this.sftpRequest('download', { path });
  }

  sftpUpload(path, data) {
    let payload = data;
    if (typeof Blob !== 'undefined' && data instanceof Blob) {
      return data
        .arrayBuffer()
        .then((buffer) =>
          this.sftpRequest('upload', {
            path,
            data: this.bytesToBase64(new Uint8Array(buffer)),
          })
        );
    }
    if (data instanceof ArrayBuffer) {
      payload = this.bytesToBase64(new Uint8Array(data));
    } else if (ArrayBuffer.isView(data)) {
      payload = this.bytesToBase64(
        new Uint8Array(data.buffer, data.byteOffset, data.byteLength)
      );
    } else if (typeof data !== 'string') {
      return Promise.reject(new Error('上传数据必须是 base64、ArrayBuffer、Uint8Array 或 Blob'));
    }
    return this.sftpRequest('upload', { path, data: payload });
  }

  sftpMkdir(path) {
    return this.sftpRequest('mkdir', { path });
  }

  sftpRemove(path) {
    return this.sftpRequest('remove', { path });
  }

  sftpRename(from, to) {
    return this.sftpRequest('rename', { from, to });
  }

  /* ------------------------------------------------------------------ */
  /* agent detection                                                     */
  /* ------------------------------------------------------------------ */

  _isActive() {
    try {
      if (typeof this.callbacks.isActive === 'function') return Boolean(this.callbacks.isActive());
    } catch {
      /* fall through to the store */
    }
    return getState().activeTabId === this.id;
  }

  setAgentStatus(payload) {
    const info = {};
    for (const part of String(payload || '').split(':')) {
      const idx = part.indexOf('=');
      if (idx > 0) info[part.slice(0, idx)] = part.slice(idx + 1);
    }
    const state = info.state || 'working';
    const kind = info.app || 'agent';
    this.agentReportAt = Date.now();
    this.applyAgent({
      kind,
      label: info.label || labelFor(kind) || kind,
      state,
      source: 'osc',
      message: info.msg || '',
      evidence: null,
    });
  }

  setAgentState(state, app, source = 'osc', msg = '') {
    this.applyAgent({
      kind: app,
      label: labelFor(app) || app,
      state,
      source,
      message: msg,
      evidence: null,
    });
  }

  applyServerAgent(agent) {
    if (!agent) return;
    const kind = agent.kind || agent.app || 'agent';
    this.applyAgent({
      kind,
      label: agent.label || labelFor(kind) || 'Agent',
      state: agent.state || 'unknown',
      source: agent.source || 'server',
      message: agent.message || agent.msg || '',
      evidence: agent.evidence || null,
    });
  }

  applyAgent(agent) {
    const state = agent.state || 'unknown';
    const hadAgent = Boolean(this.agent);
    if (agent.kind && this.agent && this.agent.kind !== agent.kind) this.agentLabelOverride = '';

    if (!agent.kind || state === 'unknown') {
      this.agent = null;
      this.agentViewed = this._isActive();
      this._update({ agent: null, agentViewed: this.agentViewed });
      if (hadAgent && this.lastAgentKey !== 'unknown') {
        this.lastAgentKey = 'unknown';
        this.send({ type: 'agent-status', state: 'unknown', kind: '', source: 'screen' });
      }
      return;
    }

    this.agentViewed = this._isActive();
    this.agent = {
      kind: agent.kind,
      label: this.agentLabelOverride || agent.label || labelFor(agent.kind) || agent.kind,
      state,
      stateLabel: STATE_LABEL[state] || state,
      source: agent.source || 'screen',
      message: agent.message || '',
      evidence: agent.evidence || null,
      usage: agent.usage || (this.agent && this.agent.usage) || null,
      at: Date.now(),
    };
    this._update({ agent: this.agent, agentViewed: this.agentViewed });

    const key = `${state}:${this.agent.kind}:${this.agent.source}:${
      this.agent.evidence && this.agent.evidence.ruleId ? this.agent.evidence.ruleId : ''
    }`;
    if (key !== this.lastAgentKey) {
      this.lastAgentKey = key;
      this.sendAgentStatus();
    }
  }

  sendAgentStatus() {
    if (!this.agent) return;
    this.send({
      type: 'agent-status',
      state: this.agent.state,
      kind: this.agent.kind,
      label: this.agent.label,
      source: this.agent.source,
      message: this.agent.message,
      usage: this.agent.usage || null,
      evidence: this.agent.evidence
        ? {
            ruleId: this.agent.evidence.ruleId,
            lines: (this.agent.evidence.lines || []).slice(-4),
          }
        : null,
    });
  }

  setAgentLabel(label) {
    const next = String(label || '').trim();
    if (!this.agent || !next) return false;
    this.agentLabelOverride = next;
    this.agent = { ...this.agent, label: next };
    this._update({ agent: this.agent });
    this.sendAgentStatus();
    return true;
  }

  markViewed() {
    this.agentViewed = true;
    this._update({ agentViewed: true });
    if (this.agent && this.agent.state === 'done') {
      this.applyAgent({
        ...this.agent,
        state: 'idle',
        source: 'view',
        evidence: { ruleId: 'viewed', lines: [] },
      });
    }
  }

  scheduleDetect() {
    if (this.detectTimer || this.disposed) return;
    this.detectTimer = setTimeout(() => {
      this.detectTimer = null;
      this.detectAgent();
    }, 700);
  }

  detectAgent() {
    if (!this.term || this.disposed) return;
    const now = Date.now();
    // An OSC 7501 report from the agent (Herdr integration style) wins over
    // screen reading for a while, mirroring Herdr's behaviour.
    if (this.agent && this.agent.source === 'osc' && now - this.agentReportAt < OSC_AUTHORITY_MS) {
      return;
    }

    const viewed = this._isActive();
    this.agentViewed = viewed;
    const screenLines = this.readBottomLines();
    const res = detectScreen({
      lines: screenLines,
      title: this.dynamicTitle || '',
      prevKind: this.agent ? this.agent.kind : '',
      now,
    });
    if (!res) {
      if (this.agent && this.agent.source === 'screen') {
        this.applyAgent({ kind: '', state: 'unknown' });
      }
      return;
    }
    const next = applyTransition(this.agent ? this.agent.state : '', res, { viewed });
    const usage = extractTokenUsage(screenLines);
    this.applyAgent({ ...next, source: 'screen', usage });
  }

  readBottomLines(count = 60) {
    if (!this.term) return [];
    const buffer = this.term.buffer.active;
    const rows = this.term.rows || 30;
    // Read the live visible screen (baseY..baseY+rows), not the scrollback:
    // this is the equivalent of Herdr's "live bottom" snapshot.
    const end = buffer.baseY + rows;
    const visibleRows = Math.max(1, Math.min(count, rows));
    const start = Math.max(0, end - visibleRows);
    const lines = [];
    for (let i = start; i < end; i += 1) {
      const line = buffer.getLine(i);
      if (line) lines.push(line.translateToString(true));
    }
    return lines;
  }

  /* ------------------------------------------------------------------ */
  /* ZMODEM                                                              */
  /* ------------------------------------------------------------------ */

  setZmodem(active, text, upload = false, progress = null) {
    if (active) {
      this.zmodem = {
        active: true,
        text: text || 'ZMODEM 传输中…',
        upload: Boolean(upload),
        // { name, done, total, percent } —— 传输进度，没开始传时为 null
        progress: progress || null,
      };
      this._update({ zmodem: this.zmodem });
    } else {
      this.zmodem = null;
      this._update({ zmodem: null });
    }
  }

  /** 更新 ZMODEM 进度条（节流到 ~10fps，避免每个数据块都重渲染）。 */
  updateZmodemProgress(name, done, total, upload) {
    if (!this.zmodem || !this.zmodem.active) return;
    const now = Date.now();
    if (this._zmodemProgressAt && now - this._zmodemProgressAt < 120 && done < total) return;
    this._zmodemProgressAt = now;
    const percent = total > 0 ? Math.min(100, Math.round((done / total) * 100)) : 0;
    const progress = { name, done, total, percent, upload: Boolean(upload) };
    if (this.zmodem) this.zmodem.progress = progress;
    this.emitZmodemProgress(progress);
  }

  /**
   * 订阅传输进度。只通知当前窗格里的进度条，不触发全局 store 更新，
   * 所以一个窗格在传文件时，其它窗格照常输入、滚动、切标签。
   */
  onZmodemProgress(handler) {
    if (typeof handler !== 'function') return () => {};
    this._progressListeners.add(handler);
    return () => this._progressListeners.delete(handler);
  }

  emitZmodemProgress(progress) {
    for (const handler of this._progressListeners) {
      try {
        handler(progress);
      } catch {
        /* ignore */
      }
    }
  }

  onZmodemDetect(detection) {
    let zsession;
    try {
      zsession = detection.confirm();
    } catch {
      return;
    }
    if (!zsession) return;

    this.prepareZmodemSession(zsession);

    const isUpload = zsession.type === 'send';
    this.setZmodem(
      true,
      isUpload ? 'ZMODEM 上传：选择要发送的文件' : 'ZMODEM 下载中…',
      isUpload
    );
    this.watchZmodemEnd(zsession);
    this.disableZmodemKeepalive(zsession);

    if (isUpload) this.startZmodemUpload(zsession);
    else this.startZmodemDownload(zsession);
  }

  /**
   * 识别到 ZMODEM 头之后、真正开始传输之前的收尾：
   * 丢掉刚认出的头（不能显示到屏幕上），并停掉会干扰传输的定时器。
   */
  prepareZmodemSession(zsession) {
    this.zmodemActive = true;
    // The header that just got recognised must never reach the screen.
    this.discardZmodemHold();
    if (this._reconnectTimer) {
      clearTimeout(this._reconnectTimer);
      this._reconnectTimer = null;
    }
    if (this._busyTimer) {
      clearTimeout(this._busyTimer);
      this._busyTimer = null;
    }
    this.stopScript();
    this.zsession = zsession;
  }

  /** 传输结束时恢复界面；只有仍是这次会话时才处理，避免串台 */
  watchZmodemEnd(zsession) {
    const done = () => {
      if (this.zsession !== zsession) return;
      this.zsession = null;
      this.zmodemActive = false;
      this._zmodemQuietUntil = Date.now() + 1500;
      this.setZmodem(false);
      this.focus();
      this._notify('ZMODEM 传输结束');
    };
    try {
      zsession.on('session_end', done);
    } catch {
      /* ignore */
    }
  }

  /** lrzsz 的 rz 遇到空闲 ZSINIT 会 double free，直接关掉保活 */
  disableZmodemKeepalive(zsession) {
    /*
     * zmodem.js 会在 5 秒没有文件时发一个保活的 ZSINIT。lrzsz 的 rz 对这个
     * 组合（ZSINIT + 随后的中止）会内存出错，报 "free(): double free"。
     * 用户在文件选择框前多停一会儿很正常，所以直接把空闲保活关掉。
     */
    try {
      if (typeof zsession._stop_keepalive === 'function') zsession._stop_keepalive();
      zsession._start_keepalive = () => {};
    } catch {
      /* ignore */
    }
  }

  /** 下载（sz）：自己收数据以便实时更新进度，结束后交给浏览器存盘 */
  startZmodemDownload(zsession) {
    try {
      zsession.on('offer', (offer) => this.acceptZmodemOffer(offer));
      zsession.start();
    } catch (err) {
      this._notify('ZMODEM 启动失败：' + (err && err.message ? err.message : err));
      this.cancelZmodem();
    }
  }

  /** 接一个下载 offer：边收边报进度，收完再存盘 */
  acceptZmodemOffer(offer) {
    const details = offer.get_details();
    const total = Number(details.size) || 0;
    const chunks = [];
    let received = 0;
    this.setZmodem(true, `下载：${details.name}`, false, {
      name: details.name,
      done: 0,
      total,
      percent: 0,
    });
    offer
      .accept({
        on_input: (data) => {
          const chunk = data instanceof Uint8Array ? data : Uint8Array.from(data || []);
          chunks.push(chunk);
          received += chunk.length;
          this.updateZmodemProgress(details.name, received, total, false);
        },
      })
      .then((payloads) => {
        if (this.disposed) return;
        const Z = this.Zmodem || window.Zmodem;
        const body = chunks.length ? chunks : payloads;
        if (Z && Z.Browser && typeof Z.Browser.save_to_disk === 'function') {
          Z.Browser.save_to_disk(body, details.name);
          this._notify(`ZMODEM 已接收 ${details.name}（${details.size} 字节）`);
        } else {
          this._notify('ZMODEM 接收失败：浏览器端 ZMODEM 不可用');
        }
      })
      .catch((err) => {
        if (this.disposed) return;
        this._notify('ZMODEM 接收失败：' + err);
      });
  }

  /**
   * 上传（rz）：桌面版弹主进程的原生「选择文件」对话框
   * （ZMODEM 检测不是用户手势，网页 file input 打不开）；
   * 拿不到原生对话框时退回底部工具条的「选择文件…」按钮。
   */
  startZmodemUpload(zsession) {
    /*
     * 桌面版（Electron）里直接弹原生「选择文件」对话框：ZMODEM 检测不是用户
     * 手势，网页 file input 打不开，只有主进程的原生对话框可靠。
     * 浏览器里退回到下方工具条的「选择文件…」按钮。
     */
    const picker = typeof window !== 'undefined' ? window.__mysshFiles : null;
    if (!picker || !picker.active || typeof picker.pick !== 'function') return;

    this.setZmodem(true, 'ZMODEM 上传：正在选择文件…', true);
    Promise.resolve(picker.pick())
      .then((result) => {
        if (this.disposed || this.zsession !== zsession) return;
        if (!result || !result.ok || !result.files || !result.files.length) {
          this.cancelZmodem();
          return;
        }
        const files = result.files.map(
          (file) => new File([file.data], file.name, { lastModified: file.mtime || Date.now() })
        );
        this.sendZmodemFiles(files);
      })
      .catch(() => this.cancelZmodem());
  }

  sendZmodemFiles(files) {
    const list = Array.from(files || []);
    if (!list.length) {
      this.cancelZmodem();
      return;
    }
    const Z = this.Zmodem || (typeof window !== 'undefined' ? window.Zmodem : null);
    if (!this.zsession || !Z || !Z.Browser || typeof Z.Browser.send_files !== 'function') {
      this._notify('ZMODEM 上传不可用：没有进行中的会话');
      this.cancelZmodem();
      return;
    }
    const total = list.reduce((sum, file) => sum + (Number(file.size) || 0), 0);
    let sent = 0;
    this.setZmodem(true, `上传：${list[0].name}`, false, {
      name: list[0].name,
      done: 0,
      total,
      percent: 0,
    });
    try {
      const zsession = this.zsession;
      /*
       * FileReader 的 progress 事件对小文件几乎不触发（整个文件一次读完），
       * 所以不能靠 on_progress 算进度。改成轮询当前传输对象的 offset：
       * 已完成文件累加到 sent，正在传的那个用 get_offset()。
       */
      let currentXfer = null;
      let currentName = list[0].name;
      let completed = 0;
      const tick = setInterval(() => {
        if (!this.zmodem || !this.zmodem.active) return;
        const offset = currentXfer && typeof currentXfer.get_offset === 'function' ? currentXfer.get_offset() : 0;
        this.updateZmodemProgress(currentName, completed + offset, total, true);
      }, 150);
      const stopTick = () => clearInterval(tick);
      const result = Z.Browser.send_files(zsession, list, {
        on_offer_response: (file, xfer) => {
          if (!xfer) return;
          currentXfer = xfer;
          currentName = (file && file.name) || currentName;
        },
        on_file_complete: (file) => {
          completed += (file && Number(file.size)) || 0;
          currentXfer = null;
          this.updateZmodemProgress(currentName, completed, total, true);
        },
        on_progress: (file, xfer, bytes) => {
          if (bytes && bytes.length) sent += bytes.length;
        },
      });
      if (result && typeof result.then === 'function') result.then(stopTick, stopTick);
      else stopTick();
      if (result && typeof result.catch === 'function') {
        result.catch((err) => {
          if (this.disposed) return;
          this._notify('ZMODEM 上传失败：' + (err && err.message ? err.message : err));
          this.cancelZmodem();
        });
      }
      if (result && typeof result.then === 'function') {
        result.then(() => {
          if (this.disposed || this.zsession !== zsession) return;
          /*
           * 文件发完要主动发 ZFIN 收尾，否则 rz 会一直等着下一个文件，
           * 会话挂着不走，保活和后续的中止序列就会把终端搞乱。
           */
          try {
            const closing = zsession.close();
            if (closing && typeof closing.catch === 'function') closing.catch(() => {});
          } catch {
            this.cancelZmodem();
          }
        });
      }
    } catch (err) {
      this._notify('ZMODEM 上传失败：' + (err && err.message ? err.message : err));
      this.cancelZmodem();
    }
  }

 cancelZmodem() {
    const zsession = this.zsession;
    this.zsession = null;
    this.zmodemActive = false;
    this.discardZmodemHold();
    this._zmodemQuietUntil = Date.now() + 1500;
    if (zsession) {
      /*
       * Cancel means "tell the peer to give up": CAN×5 + BS×5 makes rz/sz
       * return to the shell right away. session.close() is NOT a cancel — it
       * throws unless the peer sits exactly between files, and when it throws
       * the Sentry keeps its session, silently swallowing every byte of
       * terminal output, so the prompt after `rz` never shows up.
       */
      try {
        zsession.abort();
      } catch {
        try {
          zsession.close();
        } catch {
          /* ignore */
        }
      }
    }
    /*
     * Last resort: a session still registered on the Sentry keeps eating the
     * terminal stream, so detach it explicitly. Normally abort() already
     * fired session_end and cleared it.
     */
    try {
      if (this.sentry && typeof this.sentry.get_confirmed_session === 'function') {
        if (this.sentry.get_confirmed_session() && typeof this.sentry._after_session_end === 'function') {
          this.sentry._after_session_end();
        }
      }
    } catch {
      /* ignore */
    }
    this.setZmodem(false);
    this.focus();
  }

  /* ------------------------------------------------------------------ */
  /* terminal helpers                                                    */
  /* ------------------------------------------------------------------ */

  scheduleFit() {
    if (this.fitTimer) cancelAnimationFrame(this.fitTimer);
    this.fitTimer = requestAnimationFrame(() => {
      this.fitTimer = null;
      this.fit();
    });
  }

  fit() {
    if (this.disposed || !this.term || !this.hostEl) return;
    try {
      if (this.hostEl.offsetWidth > 0 && this.hostEl.offsetHeight > 0) {
        this.fitAddon.fit();
      }
    } catch {
      /* ignore */
    }
  }

  focus() {
    if (this.disposed || !this.term) return;
    try {
      this.term.focus();
    } catch {
      /* ignore */
    }
  }

  write(text) {
    if (!text || this.disposed || !this.term) return;
    // 兜底：xterm 只接受字符串，传对象进去会抛解析错误
    const chunk = typeof text === 'string' ? text : String(text);
    try {
      this.term.write(chunk);
    } catch {
      /* terminal disposed */
    }
  }

  /**
   * 「有输出 = 正在执行命令」的粗略判断：每收到一段输出就点亮，
   * 安静 900ms 后自动熄灭。用来在没有代理时也能显示工作中 / 空闲。
   */
  markBusy() {
    if (!this._busy) {
      this._busy = true;
      this.emitBusy(true);
    }
    if (this._busyTimer) clearTimeout(this._busyTimer);
    this._busyTimer = setTimeout(() => {
      this._busy = false;
      this._busyTimer = null;
      this.emitBusy(false);
    }, 900);
  }

  onBusy(handler) {
    if (typeof handler !== 'function') return () => {};
    this._busyListeners.add(handler);
    return () => this._busyListeners.delete(handler);
  }

  emitBusy(value) {
    for (const handler of this._busyListeners) {
      try {
        handler(value);
      } catch {
        /* ignore */
      }
    }
  }

  writeLine(text) {
    this.write(text + '\r\n');
  }

  writeBytes(octets) {
    const bytes = octets instanceof Uint8Array ? octets : Uint8Array.from(octets || []);
    this.write(this.decoder.decode(bytes, { stream: true }));
  }

  base64ToBytes(b64) {
    const raw = atob(b64 || '');
    const bytes = new Uint8Array(raw.length);
    for (let i = 0; i < raw.length; i += 1) bytes[i] = raw.charCodeAt(i);
    return bytes;
  }

  bytesToBase64(octets) {
    const bytes = octets instanceof Uint8Array ? octets : Uint8Array.from(octets || []);
    let binary = '';
    const chunk = 0x8000;
    for (let i = 0; i < bytes.length; i += chunk) {
      binary += String.fromCharCode.apply(null, bytes.subarray(i, i + chunk));
    }
    return btoa(binary);
  }

  sendRaw(octets) {
    this.send({ type: 'input-b64', b64: this.bytesToBase64(octets) });
  }

  /**
   * 运行脚本：把一个文本文件的每一行依次发送到当前会话（SecureCRT 的
   * "Run Script / Send File" 等价物）。行间留 350ms，等远端处理完。
   */
  runScript(text) {
    this.stopScript();
    const lines = String(text || '').split(/\r?\n/);
    while (lines.length && !lines[lines.length - 1].trim()) lines.pop();
    if (!lines.length) {
      this._notify('脚本是空的');
      return;
    }
    this._scriptRunning = true;
    this._scriptSent = 0;
    const step = () => {
      if (!this._scriptRunning || this.disposed) return;
      if (this._scriptSent >= lines.length) {
        this.stopScript();
        this._notify(`脚本执行完毕（${lines.length} 行）`);
        return;
      }
      const line = lines[this._scriptSent];
      this._scriptSent += 1;
      if (line.trim() && !line.trim().startsWith('#')) {
        this.send({ type: 'input', data: line + '\r' });
      }
      this._scriptTimer = setTimeout(step, 350);
    };
    step();
  }

  /**
   * 快速命令（P1-4）：把一条命令文本作为终端输入发送（带回车）。
   * 与 runScript 不同：单条命令，立即发送，不逐行。
   */
  sendCommand(cmd) {
    const text = String(cmd || '').trim();
    if (!text) return false;
    if (!this.ws || this.ws.readyState !== 1 || this.status !== 'connected') {
      this._notify('请先连接会话');
      return false;
    }
    this.send({ type: 'input', data: `${text}\r` });
    this._notify(`已发送：${text.length > 40 ? text.slice(0, 40) + '…' : text}`);
    return true;
  }

  stopScript() {
    this._scriptRunning = false;
    if (this._scriptTimer) {
      clearTimeout(this._scriptTimer);
      this._scriptTimer = null;
    }
  }

  reportError(err) {
    const message = err && err.message ? err.message : String(err || '终端错误');
    this.writeLine(`\x1b[1;31m${message}\x1b[0m`);
    this.setStatus('error');
  }

  /* ------------------------------------------------------------------ */
  /* UI actions                                                          */
  /* ------------------------------------------------------------------ */

  setFindQuery(query) {
    this.findQuery = String(query || '');
  }

  toggleFind(show) {
    if (this.disposed) return false;
    const visible = typeof show === 'boolean' ? show : !this.findVisible;
    this.findVisible = visible;
    try {
      if (typeof this.callbacks.onFindChange === 'function') this.callbacks.onFindChange(visible);
    } catch {
      /* ignore UI callback failures */
    }
    if (!visible) this.focus();
    return visible;
  }

  findNext(query) {
    const q = typeof query === 'string' ? query : this.findQuery;
    if (q) this.findQuery = q;
    if (!q || !this.searchAddon || this.disposed) return false;
    try {
      this.searchAddon.findNext(q, { incremental: true });
      return true;
    } catch {
      return false;
    }
  }

  findPrevious(query) {
    const q = typeof query === 'string' ? query : this.findQuery;
    if (q) this.findQuery = q;
    if (!q || !this.searchAddon || this.disposed) return false;
    try {
      this.searchAddon.findPrevious(q, { incremental: true });
      return true;
    } catch {
      return false;
    }
  }

  setFontSize(size) {
    const next = Math.min(MAX_FONT, Math.max(MIN_FONT, Math.round(Number(size) || 14)));
    this.session.fontSize = next;
    try {
      if (this.term) this.term.options.fontSize = next;
    } catch {
      /* ignore */
    }
    this._update({ session: { ...this.session } });
    this.fit();
    return next;
  }

  setScheme(id) {
    this.session.colorScheme = id;
    try {
      if (this.term) this.term.options.theme = themeOf(id);
    } catch {
      /* ignore */
    }
    this._update({ session: { ...this.session } });
    return id;
  }

  copySelection() {
    const text = this.term ? this.term.getSelection() : '';
    if (!text) {
      this._notify('没有选中内容');
      return;
    }
    try {
      const result = navigator.clipboard && navigator.clipboard.writeText(text);
      if (!result || typeof result.then !== 'function') {
        this._notify('复制失败：浏览器拒绝访问剪贴板');
        return;
      }
      result
        .then(() => this._notify('已复制到剪贴板'))
        .catch(() => this._notify('复制失败：浏览器拒绝访问剪贴板'));
    } catch {
      this._notify('复制失败：浏览器拒绝访问剪贴板');
    }
  }

  /**
   * 复制终端上下文（P1-7）：把屏幕缓冲里最近 N 行非空文本复制到剪贴板，
   * 便于在 Issue / 聊天里贴当前终端状态。有界输出（最多 ~4KB）。
   */
  copyContext(lines = 40) {
    if (!this.term || this.disposed) return;
    try {
      const buffer = this.term.buffer.active;
      const rows = Math.min(Math.max(1, lines), 200);
      const out = [];
      const start = Math.max(0, buffer.length - rows);
      for (let i = start; i < buffer.length; i += 1) {
        const line = buffer.getLine(i);
        if (!line) continue;
        const text = line.translateToString(true).replace(/\s+$/, '');
        if (text.trim()) out.push(text);
      }
      const text = out.join('\n').slice(0, 4096);
      if (!text) {
        this._notify('终端没有可复制的输出');
        return;
      }
      const result = navigator.clipboard && navigator.clipboard.writeText(text);
      if (result && typeof result.then === 'function') {
        result.then(() => this._notify(`已复制最近 ${out.length} 行`)).catch(() => {});
      }
    } catch {
      /* ignore */
    }
  }

  /**
   * OSC 52 剪贴板（P1-6）：远程 tmux/vim 把内容推到本地剪贴板。
   * data 形如 "c;p;base64"；只处理 p=0/2（请求剪贴板写）。
   */
  handleOsc52(data) {
    try {
      const parts = String(data || '').split(';');
      // parts[0]=字符集, parts[1]=selection(0/1/2), parts[2..]=base64
      const payload = parts.slice(2).join(';');
      if (!payload) return;
      const text = atob(payload);
      const result = navigator.clipboard && navigator.clipboard.writeText(text);
      if (result && typeof result.then === 'function') {
        result.catch(() => {});
      }
    } catch {
      /* ignore malformed OSC 52 */
    }
  }

  async pasteClipboard() {
    try {
      const text = await navigator.clipboard.readText();
      if (text && this.term && !this.disposed) this.term.paste(text);
    } catch {
      this._notify('粘贴失败：请允许浏览器访问剪贴板，或使用 Ctrl+Shift+V 授权');
    }
  }

  /*
   * Ctrl+V 智能粘贴：
   *   - 剪贴板是文件 → 上传到服务器 /tmp，并把远端路径打进终端
   *   - 剪贴板是普通文字 → 直接粘贴
   *   - 剪贴板是很长的文字 → 存成服务器 /tmp 下的 .txt，并提示路径（避免刷屏）
   */
  async smartPaste() {
    const clip = typeof window !== 'undefined' ? window.__mysshClip : null;
    if (!clip || !clip.active) {
      await this.pasteClipboard();
      return;
    }
    let data;
    try {
      data = await clip.read();
    } catch {
      await this.pasteClipboard();
      return;
    }
    const files = (data && data.files) || [];
    if (files.length) {
      await this.uploadClipboardFiles(files);
      return;
    }
    const text = (data && data.text) || '';
    if (!text.trim()) return;
    const lines = text.split('\n').length;
    if (text.length > LARGE_PASTE_CHARS || lines > LARGE_PASTE_LINES) {
      await this.saveClipboardText(text, lines);
      return;
    }
    if (this.term && !this.disposed) this.term.paste(text);
  }

  async uploadClipboardFiles(files) {
    const uploaded = [];
    for (const file of files) {
      try {
        const target = await this.uploadLocalFileToTmp(file);
        uploaded.push(target);
        this._notify(`已上传 ${file.name} → ${target}`);
      } catch (err) {
        this._notify(`上传 ${file.name} 失败：${err.message}`);
      }
    }
    if (!uploaded.length) return;
    this.writeLine(`\x1b[36m[已上传到服务器] ${uploaded.join('  ')}\x1b[0m`);
    /*
     * 贴在输入行前面加 # 当注释，然后自动回车把它执行掉：
     * 注释不会运行任何东西，回显出来当记录，用户拿到一个干净的提示符。
     */
    this.pasteAsComment(`# ${uploaded.join(' ')}`);
  }

  /** 把本地文件分块传到服务器 /tmp，返回远端路径 */
  async uploadLocalFileToTmp(file) {
    const clip = window.__mysshClip;
    const listing = await this.sftpRequest('list', { path: '/tmp' }).catch(() => null);
    const taken = new Set(((listing && listing.entries) || []).map((e) => e.name));
    let target = `/tmp/${file.name}`;
    let n = 1;
    while (taken.has(target.slice(5))) target = `/tmp/${n++}-${file.name}`;

    const uploadId = `clip_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
    await this.sftpRequest('write-open', { path: target, uploadId });
    try {
      let offset = 0;
      for (;;) {
        const chunk = await clip.readChunk(file.path, offset, CLIP_CHUNK);
        if (!chunk || !chunk.ok) throw new Error((chunk && chunk.error) || '读取本地文件失败');
        if (chunk.read > 0) await this.sftpRequest('write-chunk', { uploadId, data: chunk.data });
        offset += chunk.read;
        if (chunk.eof || chunk.read === 0) break;
      }
      await this.sftpRequest('write-close', { uploadId });
      return target;
    } catch (err) {
      await this.sftpRequest('write-close', { uploadId }).catch(() => {});
      throw err;
    }
  }

  /**
   * 拖放文件（P1-5）：把浏览器 File 对象通过 SFTP 上传到 /tmp，
   * 然后把远端路径写进终端，便于后续命令使用。
   * 与剪贴板上传（uploadLocalFileToTmp）不同，这里直接用 File 对象分片读。
   */
  async uploadDroppedFile(file) {
    if (!file) return null;
    const listing = await this.sftpRequest('list', { path: '/tmp' }).catch(() => null);
    const taken = new Set(((listing && listing.entries) || []).map((e) => e.name));
    let target = `/tmp/${file.name}`;
    let n = 1;
    while (taken.has(target.slice(5))) target = `/tmp/${n++}-${file.name}`;

    const uploadId = `drop_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
    await this.sftpRequest('write-open', { path: target, uploadId });
    try {
      let offset = 0;
      while (offset < file.size) {
        const buf = await file.slice(offset, offset + CLIP_CHUNK).arrayBuffer();
        if (!buf || !buf.byteLength) break;
        await this.sftpRequest('write-chunk', { uploadId, data: base64FromBytes(new Uint8Array(buf)) });
        offset += buf.byteLength;
      }
      await this.sftpRequest('write-close', { uploadId });
      return target;
    } catch (err) {
      await this.sftpRequest('write-close', { uploadId }).catch(() => {});
      throw err;
    }
  }

  /** 拖放文件到终端：上传到 /tmp 并把路径打进输入。 */
  async handleDroppedFiles(files) {
    const list = Array.from(files || []);
    if (!list.length) return;
    const targets = [];
    for (const file of list) {
      try {
        const target = await this.uploadDroppedFile(file);
        if (target) targets.push(target);
      } catch (err) {
        this._notify(`上传 ${file.name} 失败：${(err && err.message) || err}`);
      }
    }
    if (!targets.length) return;
    this.writeLine(`\x1b[36m[拖放上传] ${targets.join('  ')}\x1b[0m`);
    // 把路径打进输入缓冲区（不直接回车，让用户自己确认目标命令）
    const text = targets.map((t) => `'${t}'`).join(' ');
    if (this.term && !this.disposed) this.term.paste(text);
  }

  /** 大段文字写成服务器 /tmp 下的 txt，只在终端里给出说明和路径 */
  async saveClipboardText(text, lines) {
    const name = `paste-${Date.now().toString(36)}.txt`;
    const target = `/tmp/${name}`;
    const uploadId = `paste_${Date.now().toString(36)}`;
    const bytes = new TextEncoder().encode(text);
    await this.sftpRequest('write-open', { path: target, uploadId });
    try {
      for (let i = 0; i < bytes.length; i += CLIP_CHUNK) {
        const slice = bytes.subarray(i, i + CLIP_CHUNK);
        await this.sftpRequest('write-chunk', { uploadId, data: base64FromBytes(slice) });
      }
      await this.sftpRequest('write-close', { uploadId });
    } catch (err) {
      await this.sftpRequest('write-close', { uploadId }).catch(() => {});
      this._notify(`保存大段文字失败：${err.message}`);
      return;
    }
    const note = `[已把 ${lines} 行文字保存到服务器 ${target}]`;
    this.writeLine(`\x1b[36m${note}\x1b[0m`);
    this._notify(`大段文字已保存到 ${target}`);
    // 同样加注释前缀，并自动回车，把提示符还给用户
    this.pasteAsComment(`# ${target}`);
  }

  /**
   * 把一行注释贴到输入行并自动回车：
   * shell 把 # 开头的整行当注释，不会有任何副作用，
   * 回显留在屏幕当记录，用户直接得到一个新的提示符。
   */
  pasteAsComment(line) {
    if (!this.term || this.disposed) return;
    /*
     * agent 的 TUI 输入框不认 # 注释：自动回车会把整行当成消息发过去，
     * 所以这类窗格只在屏幕上留一行说明，不往远端发任何东西。
     */
    const name = String((this.session && this.session.name) || '');
    if (/^hermes-/.test(name)) {
      // 不写进终端画面：TUI 会重绘，写进去只会把画面搞乱
      this._notify(`文件在服务器 ${line.replace(/^#\s*/, '')}（agent 窗格不自动发送）`);
      return;
    }
    this.term.paste(line);
    setTimeout(() => {
      if (this.disposed) return;
      this.send({ type: 'input', data: '\r' });
    }, 120);
  }

  selectAll() {
    if (this.term && !this.disposed) this.term.selectAll();
  }

  clear() {
    if (this.term && !this.disposed) this.term.clear();
  }

  /**
   * 重置终端（P1-9）：崩溃程序卡在应用模式 / 交替屏 / 高亮等状态时，
   * 清空滚动缓冲并重置所有终端模式，但不重连、不丢会话。
   */
  resetTerminal() {
    if (this.disposed || !this.term) return;
    try {
      this.term.reset();
      this.term.clear();
    } catch {
      /* ignore */
    }
    this.writeLine('\x1b[2m[终端已重置]\x1b[0m');
  }

  toggleLog() {
    if (!this.ws || this.ws.readyState !== 1 || this.status !== 'connected') {
      this._notify('请先连接会话，再开启日志');
      return;
    }
    this.send({ type: 'log', enabled: !this.logPath });
  }

  /* ------------------------------------------------------------------ */
  /* lifecycle                                                           */
  /* ------------------------------------------------------------------ */

  _update(patch) {
    if (this.disposed || !this.id) return;
    try {
      this._updateTab(this.id, patch);
    } catch {
      /* never let a store failure take the terminal down */
    }
  }

  setStatus(status) {
    this.status = status;
    this._update({ status });
  }

  dispose(options = {}) {
    if (this.disposed) return;
    const closePane = options.closePane !== false;
    this.disposed = true;
    this.manualClose = true;

    this.clearTimers();
    if (this.ro) {
      try {
        this.ro.disconnect();
      } catch {
        /* ignore */
      }
      this.ro = null;
    }
    if (this.zsession) {
      try {
        this.zsession.close();
      } catch {
        /* ignore */
      }
      this.zsession = null;
    }
    this.zmodemActive = false;
    if (closePane && this.ws && this.ws.readyState === 1) {
      try {
        this.ws.send(JSON.stringify({ type: 'close' }));
      } catch {
        /* ignore */
      }
    }
    this.closeWs();
    this._rejectPending('终端已关闭');

    try {
      if (this.term) this.term.dispose();
    } catch {
      /* ignore */
    }
    this.term = null;
    this.fitAddon = null;
    this.searchAddon = null;
    this.sentry = null;
    try {
      if (this.hostEl) this.hostEl.replaceChildren();
    } catch {
      /* ignore */
    }
  }

  /**
   * 释放所有挂在本会话上的定时器。
   * dispose() 必须走到这里：窗格关掉后仍有 timer 在跑会空转，
   * 而且重连 / 提示符注入 / 忙碌状态的回调还可能碰已经销毁的终端。
   */
  clearTimers() {
    clearSessionTimers(this);
    this._tuiPromptArmed = false;
    this._tuiPromptDone = true;
    this.stopScript();
    this.discardZmodemHold();
  }
}

export default TerminalSession;

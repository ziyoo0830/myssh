/**
 * 验证 ZMODEM 下载完成后进度条会自动关闭。
 *
 * 之前的 bug：只靠 session_end 事件关闭，但 save_to_disk 之后
 * 远端不一定再发结束信号，进度条就一直挂着。
 */
let passed = 0;
const fails = [];
const check = (n, ok, extra = '') => {
  if (ok) {
    passed += 1;
    console.log(`  \u2713 ${n}${extra ? ` \u2014 ${extra}` : ''}`);
  } else {
    fails.push(n);
    console.log(`  \u2717 ${n}${extra ? ` \u2014 ${extra}` : ''}`);
  }
};

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** 复刻接收成功后的收尾逻辑 */
function makeSession() {
  return {
    zsession: { id: 'fake' },
    zmodemActive: true,
    _zmodemWatchdog: null,
    zmodemUi: { active: true },
    setZmodem(active) {
      this.zmodemUi.active = active;
    },
    onSaveSuccess() {
      if (this.zsession) {
        this.zsession = null;
        this.zmodemActive = false;
        if (this._zmodemWatchdog) {
          clearInterval(this._zmodemWatchdog);
          this._zmodemWatchdog = null;
        }
        this.setZmodem(false);
      }
    },
    onSaveError() {
      if (this.zsession) {
        this.zsession = null;
        this.zmodemActive = false;
        this.setZmodem(false);
      }
    },
  };
}

console.log('── 下载成功后进度条关闭 ──');
{
  const s = makeSession();
  check('开始时进度条是开的', s.zmodemUi.active === true);
  s.onSaveSuccess();
  check('保存成功后进度条关闭', s.zmodemUi.active === false);
  check('zsession 已清空', s.zsession === null);
}

console.log('\n── 下载失败也要关闭 ──');
{
  const s = makeSession();
  s.onSaveError();
  check('失败后进度条关闭', s.zmodemUi.active === false);
}

console.log('\n── 超时看门狗 ──');
{
  const s = makeSession();
  let fired = false;
  s._zmodemLastActivity = Date.now() - 6 * 60 * 1000; // 6 分钟没动静
  const idleLimit = 5 * 60 * 1000;
  const watchdog = setInterval(() => {
    if (!s.zsession) {
      clearInterval(watchdog);
      return;
    }
    if (Date.now() - s._zmodemLastActivity < idleLimit) return;
    clearInterval(watchdog);
    fired = true;
    s.onSaveError();
  }, 50);
  s._zmodemWatchdog = watchdog;

  await sleep(200);
  check('超过 5 分钟无进展会超时', fired);
  check('超时后进度条关闭', s.zmodemUi.active === false);
}

console.log('\n── 有数据流时不超时 ──');
{
  const s = makeSession();
  let fired = false;
  s._zmodemLastActivity = Date.now();
  const idleLimit = 5 * 60 * 1000;
  const watchdog = setInterval(() => {
    if (!s.zsession) {
      clearInterval(watchdog);
      return;
    }
    if (Date.now() - s._zmodemLastActivity < idleLimit) return;
    clearInterval(watchdog);
    fired = true;
  }, 50);
  s._zmodemWatchdog = watchdog;

  // 模拟持续有数据
  for (let i = 0; i < 3; i += 1) {
    await sleep(60);
    s._zmodemLastActivity = Date.now();
  }
  await sleep(100);
  check('持续有数据不触发超时', !fired);
  clearInterval(watchdog);
}

console.log('\n── 源码检查 ──');
{
  const fs = await import('node:fs');
  const src = fs.readFileSync('ui/src/lib/terminal.js', 'utf8');

  check(
    '保存成功后有主动收尾',
    /save_to_disk[\s\S]{0,900}?this\.zsession = null[\s\S]{0,300}?this\.setZmodem\(false\)/.test(src),
    '不依赖 session_end'
  );
  check('失败时也收尾', /ZMODEM 接收失败[\s\S]{0,400}?this\.setZmodem\(false\)/.test(src));
  check('有超时看门狗', /_zmodemWatchdog/.test(src));
  check('超时时长：下载 5 分钟', /5 \* 60 \* 1000/.test(src));
  check('收到数据会刷新活动时间', /_zmodemLastActivity = Date\.now\(\)/.test(src));
  check('dispose 时清理看门狗', /dispose[\s\S]{0,1200}?_zmodemWatchdog/.test(src));
}

console.log(`\n${passed}/${passed + fails.length} 通过`);
if (fails.length) {
  console.log('失败：' + fails.join('、'));
  process.exitCode = 1;
}

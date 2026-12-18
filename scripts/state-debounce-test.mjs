/**
 * 验证状态防抖：working ↔ done 快速切换时不应该真的来回跳。
 */
import { createRequire } from 'node:module';
const require = createRequire(import.meta.url);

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

/*
 * 这里直接测逻辑：模拟 OSC 7501 上报序列，
 * 看 applyAgent 被调用了多少次、状态怎么变。
 */
function makeHarness() {
  const applied = [];
  const h = {
    agent: null,
    disposed: false,
    _doneSettle: null,
    _doneTimer: null,
    applied,
    applyAgent(a) {
      if (!a.kind || a.state === 'unknown') {
        h.agent = null;
        return;
      }
      applied.push(a.state);
      h.agent = { ...a, at: Date.now() };
    },
    /* 复刻 setAgentStatus 里的防抖逻辑 */
    report(state, opts = {}) {
      const prev = h.agent ? h.agent.state : '';
      if (prev === state) {
        // 和正式实现一致：working 的重复上报要取消挂起的 done
        if (state === 'working') clearTimeout(h._doneSettle);
        return;
      }
      if (state === 'done' && prev === 'working' && !opts.noDebounce) {
        clearTimeout(h._doneSettle);
        h._doneSettle = setTimeout(() => {
          if (h.disposed || !h.agent || h.agent.state !== 'working') return;
          h.applyAgent({ kind: 'hermes', state: 'done' });
        }, opts.settleMs ?? 1200);
        return;
      }
      clearTimeout(h._doneSettle);
      h.applyAgent({ kind: 'hermes', state });
    },
  };
  return h;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

console.log('── 基本防抖 ──');
{
  const h = makeHarness();
  h.report('working');
  check('working 立即生效', h.agent && h.agent.state === 'working');

  // working → done：应该挂起，不立即变
  h.report('done');
  check('working→done 被挂起（不立即切换）', h.agent.state === 'working', h.agent.state);
}

console.log('\n── 抖动场景：working → done → working ──');
{
  const h = makeHarness();
  h.report('working');
  h.report('done'); // 挂起
  h.report('working'); // 又干活了，取消挂起
  await sleep(1400);
  check('快速抖动后状态仍是 working', h.agent.state === 'working', h.agent.state);
  check('applyAgent 没被反复调用', h.applied.length === 1, `调用 ${h.applied.length} 次: ${h.applied.join(',')}`);
}

console.log('\n── 真的完成了：working → done（不再变回）──');
{
  const h = makeHarness();
  h.report('working');
  h.report('done');
  await sleep(1400);
  check('确认后变成 done', h.agent.state === 'done', h.agent.state);
}

console.log('\n── 重复上报同一状态不触发重渲染 ──');
{
  const h = makeHarness();
  h.report('working');
  h.report('working');
  h.report('working');
  check('重复 working 只应用一次', h.applied.length === 1, `${h.applied.length} 次`);
}

console.log('\n── 其它状态立即生效 ──');
{
  const h = makeHarness();
  h.report('working');
  h.report('blocked');
  check('blocked 立即生效', h.agent.state === 'blocked', h.agent.state);

  const h2 = makeHarness();
  h2.report('working');
  h2.report('errored');
  check('errored 立即生效', h2.agent.state === 'errored', h2.agent.state);
}

console.log('\n── idle → working（新任务开始）──');
{
  const h = makeHarness();
  h.report('idle');
  h.report('working');
  check('idle→working 立即生效', h.agent.state === 'working');
}

console.log(`\n${passed}/${passed + fails.length} 通过`);
if (fails.length) {
  console.log('失败：' + fails.join('、'));
  process.exitCode = 1;
}

/**
 * 验证 Ctrl+K 面板不会因为内容没变而重渲染。
 *
 * 关键点：面板跟着 store 每次 emit 重读（OSC 上报很频繁），
 * 如果每次无条件 setRows，整张表就会不停重渲染 —— 那就是闪动。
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

/* 复刻 load() 里的签名比对逻辑 */
function makePanel(remote = [], remoteHost = '') {
  const p = {
    rows: [],
    setRowsCount: 0,
    rowsSig: '',
    remoteRef: remote,
    remoteHostRef: remoteHost,
    getLiveAgents() {
      return p.live || [];
    },
    load() {
      const live = p.getLiveAgents();
      const local = live.map((a) => ({
        key: a.paneId,
        profile: a.profile || 'hermes',
        state: a.state || 'idle',
        stateLabel: a.stateLabel || '空闲',
      }));
      const localNames = new Set(local.map((r) => r.profile));
      const merged = [...local];
      for (const r of p.remoteRef) {
        if (localNames.has(r.name)) continue;
        merged.push({
          key: `remote:${r.name}`,
          profile: r.name,
          state: r.running ? 'external' : 'offline',
          stateLabel: r.running ? '运行中 (外部)' : '未启动',
        });
      }
      const sig = merged.map((r) => `${r.key}|${r.profile}|${r.state}|${r.stateLabel}`).join(';');
      if (sig !== p.rowsSig) {
        p.rowsSig = sig;
        p.rows = merged;
        p.setRowsCount += 1;
      }
    },
    live: [],
  };
  return p;
}

console.log('── 内容没变：不该重渲染 ──');
{
  const p = makePanel([{ name: 'agent3', running: false }]);
  p.live = [{ paneId: 'p1', profile: 'agent2', state: 'working', stateLabel: '工作中' }];

  p.load(); // 首次
  check('首次加载渲染一次', p.setRowsCount === 1, `${p.setRowsCount} 次`);

  // 模拟 store 连续 emit 20 次，但 agent 状态没变
  for (let i = 0; i < 20; i += 1) p.load();
  check('重复 20 次不重渲染', p.setRowsCount === 1, `${p.setRowsCount} 次`);
}

console.log('\n── 状态真的变了：要重渲染 ──');
{
  const p = makePanel();
  p.live = [{ paneId: 'p1', profile: 'agent2', state: 'working', stateLabel: '工作中' }];
  p.load();
  const before = p.setRowsCount;

  p.live = [{ paneId: 'p1', profile: 'agent2', state: 'done', stateLabel: '已完成' }];
  p.load();
  check('状态变化后重渲染', p.setRowsCount === before + 1, `${before} → ${p.setRowsCount}`);
  check('表格内容是新的状态', p.rows[0].state === 'done', p.rows[0].state);
}

console.log('\n── 远程轮询：内容不变不重渲染 ──');
{
  const p = makePanel();
  p.live = [];
  // 模拟 tick 里的签名比对
  let remoteSig = '';
  let setRemoteCount = 0;
  const tick = (agents) => {
    const sig = agents.map((a) => `${a.name}|${a.running}|${a.pid || ''}`).join(';');
    if (sig !== remoteSig) {
      remoteSig = sig;
      p.remoteRef = agents;
      setRemoteCount += 1;
    }
  };

  const agents = [
    { name: 'agent2', running: true, pid: 2883 },
    { name: 'agent3', running: false },
  ];
  tick(agents);
  check('首次轮询渲染一次', setRemoteCount === 1, `${setRemoteCount} 次`);

  // 轮询 5 次，内容一样
  for (let i = 0; i < 5; i += 1) tick(agents);
  check('重复轮询不重渲染', setRemoteCount === 1, `${setRemoteCount} 次`);

  // agent2 停了
  tick([
    { name: 'agent2', running: false },
    { name: 'agent3', running: false },
  ]);
  check('agent 停止后重渲染', setRemoteCount === 2, `${setRemoteCount} 次`);
}

console.log('\n── 面板不再订阅整个 store ──');
{
  // 静态检查：源码里不应该有 useApp() 的调用
  const fs = await import('node:fs');
  const src = fs.readFileSync('ui/src/components/dialogs/AgentStatus.jsx', 'utf8');
  // 去掉注释再检查
  const noComments = src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/\/\/.*$/gm, '');
  check('没有调用 useApp()', !/useApp\s*\(\s*\)/.test(noComments), '避免每次 emit 整面板重渲染');
  check('没有从 store 导入 useApp', !/import[^;]*\buseApp\b[^;]*from/.test(noComments));
  check('load 依赖数组为空', /const load = useCallback\([\s\S]*?\}, \[\]\);/.test(src));
}

console.log(`\n${passed}/${passed + fails.length} 通过`);
if (fails.length) {
  console.log('失败：' + fails.join('、'));
  process.exitCode = 1;
}

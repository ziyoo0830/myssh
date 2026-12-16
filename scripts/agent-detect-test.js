import { detectScreen, applyTransition, labelFor } from '../web/src/lib/agent-detect.js';

let failures = 0;
function check(name, actual, expected) {
  const ok = actual === expected;
  if (!ok) failures += 1;
  console.log(`${ok ? '✓' : '✗'} ${name}${ok ? '' : ` — got ${JSON.stringify(actual)}, want ${JSON.stringify(expected)}`}`);
}

/* ------------------------------------------------------------------ */
/* fixtures                                                            */
/* ------------------------------------------------------------------ */

const boxed = (banner, lastLine) => [
  banner,
  '╭──────────────────────────────────────────╮',
  '│ > refactor the auth module               │',
  '╰──────────────────────────────────────────╯',
  ...(lastLine ? [lastLine] : []),
];

const claudeWorking = [
  'Claude Code v2.0',
  '╭──────────────────────────────────────────╮',
  '│ > refactor the auth module               │',
  '╰──────────────────────────────────────────╯',
  '✻ Thinking… (esc to interrupt · 1m 2s · ↓ 1.2k tokens)',
];
const claudeBlocked = [
  'Claude Code',
  '╭──────────────────────────────────────────╮',
  '│ Do you want to proceed?                  │',
  '│ ❯ 1. Yes                                 │',
  '│   2. No, and tell Claude what to do      │',
  '╰──────────────────────────────────────────╯',
];
const claudeIdle = [
  'Claude Code',
  '╭──────────────────────────────────────────╮',
  '│ >                                        │',
  '╰──────────────────────────────────────────╯',
];
const codexWorking = ['OpenAI Codex', 'Thinking… (esc to interrupt)'];
const codexBlocked = ['OpenAI Codex', 'Approve command?', '> 1. Yes', '  2. No'];
const geminiIdle = ['Gemini CLI', '>'];
const dshWorking = ['DeepSeek Harness', '✻ Working… (esc to interrupt)'];
const shellOnly = ['demo@demo:~$ ls', 'README.md', 'demo@demo:~$'];

/* ------------------------------------------------------------------ */
/* baseline agents                                                     */
/* ------------------------------------------------------------------ */

const r1 = detectScreen({ lines: claudeWorking });
check('claude working kind', r1.kind, 'claude');
check('claude working state', r1.state, 'working');
check('claude working label', labelFor(r1.kind), 'Claude Code');

const r2 = detectScreen({ lines: claudeBlocked });
check('claude blocked kind', r2.kind, 'claude');
check('claude blocked state', r2.state, 'blocked');
check('claude blocked rule', r2.ruleId, 'claude_proceed');

const r3 = detectScreen({ lines: claudeIdle });
check('claude idle state', r3.state, 'idle');

const r4 = detectScreen({ lines: codexWorking });
check('codex working kind', r4.kind, 'codex');
check('codex working state', r4.state, 'working');

const r5 = detectScreen({ lines: codexBlocked });
check('codex blocked state', r5.state, 'blocked');
check('codex blocked rule', r5.ruleId, 'approve_command');

const r6 = detectScreen({ lines: geminiIdle });
check('gemini idle kind', r6.kind, 'gemini');
check('gemini idle state', r6.state, 'idle');

const r7 = detectScreen({ lines: dshWorking });
check('dsh working kind', r7.kind, 'dsh');
check('dsh working state', r7.state, 'working');

/* ------------------------------------------------------------------ */
/* every newly supported agent kind (Herdr parity)                     */
/* ------------------------------------------------------------------ */

const NEW_KINDS = [
  ['copilot', 'GitHub Copilot CLI'],
  ['cursor', 'Cursor Agent CLI'],
  ['opencode', 'OpenCode'],
  ['pi', 'Pi coding agent'],
  ['droid', 'Droid CLI'],
  ['devin', 'Devin CLI'],
  ['kimi', 'Kimi Code CLI'],
  ['kilo', 'Kilo Code CLI'],
  ['hermes', 'Hermes Agent'],
  ['qoder', 'Qoder CLI'],
  ['qwen', 'Qwen Code'],
  ['letta', 'Letta Code'],
  ['grok', 'Grok CLI'],
  ['antigravity', 'Antigravity CLI'],
  ['amp', 'Amp CLI'],
  ['kiro', 'Kiro CLI'],
  ['maki', 'Maki'],
  ['cline', 'Cline'],
  ['aider', 'Aider'],
];

for (const [kind, banner] of NEW_KINDS) {
  const res = detectScreen({ lines: boxed(banner, '✻ Working… (esc to interrupt)') });
  check(`${banner}: kind`, res && res.kind, kind);
  check(`${banner}: working`, res && res.state, 'working');
  const idle = detectScreen({ lines: boxed(banner) });
  check(`${banner}: idle`, idle && idle.state, 'idle');
}

check('copilot label', labelFor('copilot'), 'GitHub Copilot CLI');
check('cursor label', labelFor('cursor'), 'Cursor Agent CLI');
check('server cursor-agent alias label', labelFor('cursor-agent'), 'Cursor Agent CLI');
check('kimi label', labelFor('kimi'), 'Kimi Code CLI');
check('goose label (server probe parity)', labelFor('goose'), 'Goose');

// A kind can also come from the terminal title alone (Herdr reads OSC 0/2).
const titled = detectScreen({ lines: ['╭──────────╮', '│ >        │', '╰──────────╯'], title: 'Kiro CLI' });
check('kind from title only', titled && titled.kind, 'kiro');
check('title-only screen is idle', titled && titled.state, 'idle');

const piTitled = detectScreen({ lines: ['╭──────────╮', '│ >        │', '╰──────────╯'], title: 'Pi' });
check('pi detected from title', piTitled && piTitled.kind, 'pi');

const ampTitled = detectScreen({ lines: ['╭──────────╮', '│ >        │', '╰──────────╯'], title: 'Amp v0.5.2' });
check('amp detected from title', ampTitled && ampTitled.kind, 'amp');

// Short names are title-only: an output line that merely says "amp" (or "pi")
// must not turn a plain shell into an agent.
check(
  'bare "amp" output line is not an agent',
  detectScreen({ lines: ['demo@demo:~$ echo amp', 'amp', 'demo@demo:~$'] }),
  null,
);
check(
  'bare "pi" output line is not an agent',
  detectScreen({ lines: ['demo@demo:~$ echo pi', 'pi', 'demo@demo:~$'] }),
  null,
);

/* ------------------------------------------------------------------ */
/* blocked: strict approval / question / permission UI                 */
/* ------------------------------------------------------------------ */

const claudeEdit = ['Claude Code', '╭────╮', '│ Do you want to make this edit to auth.js? │', '│ ❯ 1. Yes │', '│   2. No  │', '╰────╯'];
const ce = detectScreen({ lines: claudeEdit });
check('claude edit approval blocked', ce.state, 'blocked');
check('claude edit approval rule', ce.ruleId, 'claude_make_edit');

const allowOnce = detectScreen({ lines: ['Claude Code', 'Allow once', 'Allow always'] });
check('claude allow once/always blocked', allowOnce.state, 'blocked');

const codexEnter = detectScreen({ lines: ['OpenAI Codex', 'Press Enter to confirm'] });
check('codex press-enter blocked', codexEnter.state, 'blocked');
check('codex press-enter rule', codexEnter.ruleId, 'press_enter_confirm');

const copilotBlocked = detectScreen({ lines: ['GitHub Copilot CLI', 'Allow tool?', '1. Yes', '2. No'] });
check('copilot blocked kind', copilotBlocked.kind, 'copilot');
check('copilot blocked state', copilotBlocked.state, 'blocked');

const cursorBlocked = detectScreen({ lines: ['Cursor Agent', 'Run command?', 'Allow this time'] });
check('cursor blocked kind', cursorBlocked.kind, 'cursor');
check('cursor blocked state', cursorBlocked.state, 'blocked');

const opencodeBlocked = detectScreen({ lines: ['OpenCode', 'Allow tool?', '❯ 1. Yes', '  2. No'] });
check('opencode blocked state', opencodeBlocked.state, 'blocked');

const trustFolder = detectScreen({ lines: ['Claude Code', 'Do you trust the files in this folder?', '❯ 1. Yes', '  2. No'] });
check('trust folder blocked', trustFolder.state, 'blocked');

const yN = detectScreen({ lines: ['Gemini CLI', 'Apply these changes? [y/N]'] });
check('[y/N] blocked', yN.state, 'blocked');

const numbered = detectScreen({ lines: ['Kimi Code CLI', '1. Yes', '2. No'] });
check('numbered 1. Yes blocked', numbered.state, 'blocked');

const unknownApproval = detectScreen({ lines: ['Allow tool?', '1. Yes'] });
check('generic approval has generic kind', unknownApproval.kind, 'generic');
check('generic approval blocked', unknownApproval.state, 'blocked');

const both = detectScreen({ lines: ['Claude Code', '✻ Thinking… (esc to interrupt)', 'Do you want to proceed?'] });
check('blocked wins over working', both.state, 'blocked');

/* ------------------------------------------------------------------ */
/* working: busy hints only, never ordinary prose                      */
/* ------------------------------------------------------------------ */

check('esc to cancel', detectScreen({ lines: ['OpenAI Codex', 'esc to cancel'] }).state, 'working');
check('ctrl+c to stop', detectScreen({ lines: ['OpenAI Codex', 'ctrl+c to stop'] }).state, 'working');
check('Thinking… verb', detectScreen({ lines: ['Claude Code', 'Thinking… 12s'] }).state, 'working');
check('Working… verb', detectScreen({ lines: ['Claude Code', 'Working… 12s'] }).state, 'working');
check('Running… verb', detectScreen({ lines: ['Claude Code', 'Running… 3s'] }).state, 'working');
check('Applying… verb', detectScreen({ lines: ['Claude Code', 'Applying…'] }).state, 'working');
check('Reading… verb', detectScreen({ lines: ['Claude Code', 'Reading…'] }).state, 'working');
check('Searching… verb', detectScreen({ lines: ['Claude Code', 'Searching…'] }).state, 'working');
check('Generating… verb', detectScreen({ lines: ['Claude Code', 'Generating…'] }).state, 'working');

const spinner = detectScreen({ lines: ['Claude Code', '⠋ Reading files'] });
check('braille spinner working', spinner.state, 'working');
check('braille spinner rule', spinner.ruleId, 'braille_spinner');

const tokens = detectScreen({ lines: ['Claude Code', '↓ 1.2k tokens · 12s'] });
check('token counter working', tokens.state, 'working');
check('token counter rule', tokens.ruleId, 'tokens');

const tokenCounter = detectScreen({ lines: ['Claude Code', '· 1.2k tokens'] });
check('bare token counter working', tokenCounter.state, 'working');
check('bare token counter rule', tokenCounter.ruleId, 'token_counter');

/* ------------------------------------------------------------------ */
/* done: explicit, safe completion markers                             */
/* ------------------------------------------------------------------ */

const checkDone = detectScreen({ lines: ['Claude Code', '✓ Done'] });
check('✓ Done state', checkDone.state, 'done');
check('✓ Done rule', checkDone.ruleId, 'check_done');

check('Task complete', detectScreen({ lines: ['OpenAI Codex', 'Task complete'] }).state, 'done');
check('All tasks complete', detectScreen({ lines: ['Gemini CLI', 'All tasks complete'] }).state, 'done');

/* ------------------------------------------------------------------ */
/* false-positive guards                                               */
/* ------------------------------------------------------------------ */

// Ordinary shell prose that happens to contain allow / approve / done /
// running must stay a plain shell, not blocked or working.
const shellProse = [
  'demo@demo:~$ cat notes.md',
  'We allow read-only access, and approved users may run it.',
  'allow all traffic in the firewall rule',
  'The build is running fine while reading config...',
  'done with step 1',
  'demo@demo:~$',
];
const fp = detectScreen({ lines: shellProse });
check('shell prose is not an agent', fp, null);

const fpSticky = detectScreen({ lines: shellProse, prevKind: 'claude' });
check('shell prose clears sticky kind', fpSticky && fpSticky.kind, null);
check('shell prose sticky state', fpSticky && fpSticky.state, 'unknown');

const plainDone = detectScreen({ lines: ['Claude Code', 'done with step 1'] });
check('"done with step 1" is not done', plainDone.state, 'idle');

/* ------------------------------------------------------------------ */
/* layout / fallback behaviour                                         */
/* ------------------------------------------------------------------ */

// An agent box at the top of the visible screen, with empty rows below it,
// still identifies the agent (empty lines are filtered before matching).
const topBox = [
  '╭──────────────────────────────╮',
  '│ OpenAI Codex                 │',
  '╰──────────────────────────────╯',
  '',
  '   ',
  '',
];
const tb = detectScreen({ lines: topBox });
check('agent box at top: kind', tb && tb.kind, 'codex');
check('agent box at top: idle', tb && tb.state, 'idle');

check('empty lines only => null', detectScreen({ lines: ['', '   ', ''] }), null);
check('unknown prompt => null', detectScreen({ lines: ['>'] }), null);
check('shell-only with prevKind clears', detectScreen({ lines: shellOnly, prevKind: 'claude' }).kind, null);
check('shell-only state', detectScreen({ lines: shellOnly, prevKind: 'claude' }).state, 'unknown');
check('plain shell is not an agent', detectScreen({ lines: shellOnly }), null);

/* ------------------------------------------------------------------ */
/* transitions                                                         */
/* ------------------------------------------------------------------ */

const done = applyTransition('working', { kind: 'claude', state: 'idle' }, { viewed: false });
check('working -> idle becomes done', done.state, 'done');
check('working -> idle rule', done.ruleId, 'transition_working_to_idle');

const viewed = applyTransition('working', { kind: 'claude', state: 'idle' }, { viewed: true });
check('working -> idle while viewed stays idle', viewed.state, 'idle');

const viewedDone = applyTransition('working', { kind: 'claude', state: 'done' }, { viewed: true });
check('viewed done becomes idle', viewedDone.state, 'idle');
check('viewed done rule', viewedDone.ruleId, 'viewed');

const blockedStays = applyTransition('working', { kind: 'claude', state: 'blocked' }, { viewed: false });
check('blocked is not rewritten', blockedStays.state, 'blocked');
check('null next passes through', applyTransition('working', null), null);

if (failures) {
  console.error(`\n${failures} 项失败 ❌`);
  process.exit(1);
}
console.log('\n全部通过 ✅');

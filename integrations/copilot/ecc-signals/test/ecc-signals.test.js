const { test, expect, describe } = require('bun:test');
const fs = require('fs');
const os = require('os');
const path = require('path');

const SCRIPT = path.join(__dirname, '..', 'ecc-signals.js');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'es-entry-'));
const fixture = name => fs.readFileSync(path.join(__dirname, 'fixtures', `${name}.txt`), 'utf8');

function run(mode, input, env = {}) {
  const stateDir = env.ECC_SIGNALS_STATE_DIR || fs.mkdtempSync(path.join(tmp, 'state-'));
  const r = Bun.spawnSync([process.execPath, SCRIPT, mode], {
    stdin: Buffer.from(typeof input === 'string' ? input : JSON.stringify(input)),
    env: { ...process.env, ECC_SIGNALS_STATE_DIR: stateDir, ...env },
  });
  return { exitCode: r.exitCode, out: JSON.parse(r.stdout.toString() || 'null') };
}

// A scratch project R\Fx and transcripts shaped like the runtime's events.jsonl.
const R = path.join(tmp, 'R');
fs.mkdirSync(path.join(R, 'Fx'), { recursive: true });
fs.writeFileSync(path.join(R, 'Fx', 'Fx.csproj'), '');
fs.writeFileSync(path.join(R, 'Fx', 'Program.cs'), '');
const PROGRAM = path.join(R, 'Fx', 'Program.cs');

let n = 0;
const ev = (type, data, agentId) => JSON.stringify({ type, data, ...(agentId ? { agentId } : {}), id: `e${++n}` });
const tool = (name, args, output, agentId) => {
  const id = `c${++n}`;
  return [ev('tool.execution_start', { toolCallId: id, toolName: name, arguments: args }, agentId),
    ev('tool.execution_complete', { toolCallId: id, success: true, result: { content: output } }, agentId)];
};
const marker = (hookType, sessionId, timestamp, transcriptPath) =>
  JSON.stringify({ type: 'hook.start', data: { hookInvocationId: `h${++n}`, hookType, input: { sessionId, transcriptPath, timestamp } } });
function transcript(name, lines, hook) {
  const file = path.join(tmp, `${name}.jsonl`);
  const all = lines.flat();
  if (hook) all.push(marker(hook.type, hook.sessionId, hook.timestamp, file));
  fs.writeFileSync(file, all.join('\n') + '\n');
  return file;
}
const buildOutput = `${fixture('dotnet-build-ok')}\n<shellId: 3 completed with exit code 0>`;

describe('annotate', () => {
  const payload = (command, text) => ({ sessionId: 'S', timestamp: 1, cwd: R, toolCallId: 't', toolName: 'powershell', toolArgs: { command }, toolResult: { resultType: 'success', textResultForLlm: text } });
  test('a build result gets an [ECC signals] line', () => {
    const { out } = run('annotate', payload('dotnet build Fx', buildOutput));
    expect(out.additionalContext.startsWith('[ECC signals] build ✔')).toBe(true);
  });
  test('toolArgs as a JSON string works too', () => {
    const p = payload('', buildOutput);
    p.toolArgs = JSON.stringify({ command: 'dotnet build Fx' });
    expect(run('annotate', p).out.additionalContext).toContain('build ✔');
  });
  test('an ordinary command gets nothing', () => {
    expect(run('annotate', payload('Get-ChildItem', 'x\n<shellId: 4 completed with exit code 0>')).out).toEqual({});
  });
  test('a large output saved to a file is parsed in full', () => {
    const saved = path.join(tmp, 'saved-output.txt');
    fs.writeFileSync(saved, fixture('cargo-test-ok'));
    const text = `Output too large to read at once (23.3 KB). Saved to: ${saved}\n\nPreview (first 500 chars):\n   Compiling fxl\n<shellId: 8 completed with exit code 0>`;
    expect(run('annotate', payload('cargo test', text)).out.additionalContext).toContain('tests ✔ 2 passed');
  });
  test('invalid stdin fails open', () => {
    const r = run('annotate', 'not json');
    expect(r.out).toEqual({});
    expect(r.exitCode).toBe(0);
  });
});

describe('stop', () => {
  const unbuilt = transcript('unbuilt', [ev('user.message', { content: 'go', messageId: 'm1' }), tool('edit', { path: PROGRAM }, ''), ev('assistant.message', { content: 'done' })],
    { type: 'agentStop', sessionId: 'S1', timestamp: 123 });
  const payload = { sessionId: 'S1', timestamp: 123, cwd: R, transcriptPath: unbuilt, stopReason: 'end_turn', stop_hook_active: false };

  test('blocks twice, then lets the turn end', () => {
    const env = { ECC_SIGNALS_STATE_DIR: fs.mkdtempSync(path.join(tmp, 'state-')) };
    const first = run('stop', payload, env).out;
    expect(first.decision).toBe('block');
    expect(first.reason).toContain('ECC-GATE');
    const second = run('stop', payload, env).out;
    expect(second.decision).toBe('block');
    expect(second.reason).toContain('🔴');
    expect(run('stop', payload, env).out).toEqual({});
  });
  test('a green build with a green declaration passes', () => {
    const file = transcript('green', [ev('user.message', { content: 'go', messageId: 'm2' }), tool('edit', { path: PROGRAM }, ''),
      tool('powershell', { command: 'dotnet build' }, buildOutput), ev('assistant.message', { content: 'Built.\nECC-GATE🟢: build ok' })],
      { type: 'agentStop', sessionId: 'S2', timestamp: 7 });
    expect(run('stop', { ...payload, sessionId: 'S2', timestamp: 7, transcriptPath: file }).out).toEqual({});
  });
  test('a missing transcript fails open', () => {
    expect(run('stop', { ...payload, transcriptPath: path.join(tmp, 'nope.jsonl') }).out).toEqual({});
  });
  test('a repeated false green after a block is still refused', () => {
    const file = transcript('reblock', [ev('user.message', { content: 'go', messageId: 'm6', source: 'agent-ahp-chat:/x' }), tool('edit', { path: PROGRAM }, ''),
      ev('assistant.message', { content: 'ECC-GATE🟢: done' }),
      ev('user.message', { content: 'ECC gate: you declared ECC-GATE🟢, but not every changed project is green.', messageId: 'inj', delivery: 'queued' }),
      ev('assistant.message', { content: 'ECC-GATE🟢: really done' })],
      { type: 'agentStop', sessionId: 'S6', timestamp: 11 });
    const env = { ECC_SIGNALS_STATE_DIR: fs.mkdtempSync(path.join(tmp, 'state-')) };
    const p = { ...payload, sessionId: 'S6', timestamp: 11, transcriptPath: file };
    expect(run('stop', p, env).out.decision).toBe('block');
    expect(run('stop', p, env).out.reason).toContain('🔴');
  });
  test('a subagent\'s own agentStop is ignored', () => {
    expect(run('stop', { ...payload, agentId: 'sub', agentType: 'explore', parentAgentId: 'S1' }).out).toEqual({});
  });
  test('if the transcript never flushes our hook.start, it fails open', () => {
    const file = transcript('noflush', [ev('user.message', { content: 'go', messageId: 'm3' }), tool('edit', { path: PROGRAM }, '')]);
    expect(run('stop', { ...payload, transcriptPath: file }, { ECC_SIGNALS_FLUSH_WAIT_MS: '100' }).out).toEqual({});
  });
  test('a 5 MB transcript is handled in under a second', () => {
    const padding = Array.from({ length: 20000 }, (_, i) => ev('assistant.message', { content: `old ${i} ${'x'.repeat(220)}` }));
    const file = transcript('big', [padding, ev('user.message', { content: 'go', messageId: 'm4' }), tool('edit', { path: PROGRAM }, '')],
      { type: 'agentStop', sessionId: 'S4', timestamp: 9 });
    expect(fs.statSync(file).size).toBeGreaterThan(5 * 1024 * 1024);
    const t0 = performance.now();
    const { out } = run('stop', { ...payload, sessionId: 'S4', timestamp: 9, transcriptPath: file });
    expect(performance.now() - t0).toBeLessThan(1000);
    expect(out.decision).toBe('block');
  });
});

test('subagent-stop appends verified signals to a green report', () => {
  const agentId = 'agent-a1';
  const file = transcript('sub', [ev('user.message', { content: 'go', messageId: 'm5' }),
    ev('subagent.started', { agentName: 'ecc:tdd-guide', agentType: 'ecc:tdd-guide' }, agentId),
    tool('edit', { path: PROGRAM }, '', agentId), tool('powershell', { command: 'dotnet build' }, buildOutput, agentId)],
    { type: 'subagentStop', sessionId: 'S5', timestamp: 456 });
  const response = 'done\nECC-GATE🟢: built';
  const { out } = run('subagent-stop', { sessionId: 'S5', timestamp: 456, cwd: R, transcriptPath: file, agentId, agentType: 'ecc:tdd-guide', agentName: 'ecc:tdd-guide', response, stopReason: 'end_turn' });
  expect(out.modifiedResponse.startsWith(response)).toBe(true);
  expect(out.modifiedResponse).toContain('Verified signals (ECC):');
  expect(out.modifiedResponse).toContain('build ✔');
});

test('session-start injects the agent context', () => {
  expect(run('session-start', { sessionId: 'S', timestamp: 1, cwd: R, source: 'new' }).out.additionalContext).toContain('ECC-GATE');
});

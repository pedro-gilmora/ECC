const { test, expect } = require('bun:test');
const fs = require('fs');
const path = require('path');
const { parseExitCode, parseSignals, formatSignals, readToolOutput } = require('../signals');

const fixture = name => fs.readFileSync(path.join(__dirname, 'fixtures', `${name}.txt`), 'utf8');

// Real captures from capture.ps1 unless marked synthetic.
const table = [
  ['dotnet-build-ok', 'dotnet build Fx', 0, { kind: 'build', tool: 'dotnet', status: 'success', project: 'Fx', counts: { warnings: 0, errors: 0 } }],
  ['dotnet-build-warn', 'dotnet build Fx', 0, { kind: 'build', status: 'success', counts: { warnings: 1 } }],
  ['dotnet-build-error', 'dotnet build Fx', 1, { kind: 'build', status: 'failure', counts: { errors: 1 } }],
  ['dotnet-test-pass', 'dotnet test FxTests', 0, { kind: 'test', tool: 'dotnet', status: 'success', counts: { passed: 1, failed: 0 } }],
  ['dotnet-test-fail', 'dotnet test FxTests', 1, { kind: 'test', status: 'failure', counts: { passed: 1, failed: 1 } }],
  ['dotnet-test-fail', 'dotnet test FxTests', 0, { kind: 'test', status: 'failure' }], // exit 0 but failures: failure wins
  ['cargo-build-error', 'cargo build', 101, { kind: 'build', tool: 'cargo', status: 'failure', project: 'fxr' }],
  ['cargo-test-ok', 'cargo test', 0, { kind: 'test', tool: 'cargo', status: 'success', counts: { passed: 2 } }],
  ['cargo-test-fail', 'cargo test', 101, { kind: 'test', status: 'failure', counts: { passed: 1, failed: 1 } }],
  ['bun-test-fail', 'bun test', 1, { kind: 'test', tool: 'bun', status: 'failure', counts: { passed: 1, failed: 1 } }],
  ['criterion-improved', 'cargo bench', 0, { kind: 'bench', status: 'success', trend: 'gain' }], // synthetic
  ['criterion-regressed', 'cargo bench', 0, { kind: 'bench', status: 'warning', trend: 'regression' }], // synthetic
  ['tsc-error', 'bunx tsc --noEmit', 2, { kind: 'build', tool: 'tsc', status: 'failure', counts: { errors: 1 } }], // synthetic
  ['git-push-ok', 'git push origin main', 0, { kind: 'cli', tool: 'git', status: 'success' }], // synthetic
  ['git-push-rejected', 'git push origin main', 1, { kind: 'cli', tool: 'git', status: 'failure' }], // synthetic
];

for (const [name, command, exitCode, expected] of table) {
  test(`${name} (exit ${exitCode}) -> ${expected.kind} ${expected.status}`, () => {
    const signal = parseSignals(command, fixture(name), exitCode).find(s => s.kind === expected.kind);
    expect(signal).toMatchObject(expected);
  });
}

test('ordinary successful command produces no signal', () => {
  expect(parseSignals('Get-ChildItem', 'x', 0)).toEqual([]);
});

test('unrecognised non-zero exit is an exit failure', () => {
  const signals = parseSignals('rg foo', '', 1);
  expect(signals).toHaveLength(1);
  expect(signals[0]).toMatchObject({ kind: 'exit', status: 'failure' });
});

test('no exit code (background command) produces no signal', () => {
  expect(parseSignals('dotnet build Fx', fixture('dotnet-build-ok'), null)).toEqual([]);
});

test('ANSI colour codes do not change the result', () => {
  const plain = fixture('dotnet-build-error');
  const coloured = plain.split('\n').map(l => `\x1b[31m${l}\x1b[0m`).join('\n');
  expect(parseSignals('dotnet build Fx', coloured, 1)).toEqual(parseSignals('dotnet build Fx', plain, 1));
});

test('formatSignals renders the standard line', () => {
  const line = formatSignals([
    { kind: 'build', tool: 'dotnet', status: 'success', project: 'Fx', counts: { warnings: 1, errors: 0 } },
    { kind: 'test', tool: 'dotnet', status: 'failure', counts: { passed: 1, failed: 1 } },
  ]);
  expect(line).toBe('[ECC signals] build ✔ Fx (dotnet, 1 warning ⚠) · tests ✘ 1 failed, 1 passed (dotnet)');
});

test('formatSignals of nothing is empty', () => {
  expect(formatSignals([])).toBe('');
});

test('formatSignals caps the line at 1000 characters', () => {
  const line = formatSignals([{ kind: 'cli', tool: 'git', status: 'success', counts: {}, detail: 'x'.repeat(5000) }]);
  expect(line.length).toBeLessThanOrEqual(1000);
});

test('parseExitCode reads both trailer forms', () => {
  expect(parseExitCode('hello\n<shellId: 14538 completed with exit code 0>')).toBe(0);
  expect(parseExitCode('oops\n<exited with exit code 101>\n')).toBe(101);
  expect(parseExitCode('still running')).toBeNull();
  expect(parseExitCode(null)).toBeNull();
});

test('parseExitCode finds the trailer when hook guidance is appended after it', () => {
  const content = 'ERROR al compilar.\n<shellId: 14576 completed with exit code 1>\n\nTool "powershell" succeeded. Additional guidance from postToolUse hooks:\n[ECC signals] build ✘ dotnet (1 error)';
  expect(parseExitCode(content)).toBe(1);
});

test('parseSignals on 1 MB of output takes under 100 ms', () => {
  const big = 'x'.repeat(1024 * 1024) + '\n' + fixture('dotnet-build-ok');
  const t0 = performance.now();
  parseSignals('dotnet build Fx', big, 0);
  expect(performance.now() - t0).toBeLessThan(100);
});

// Review finding: tool names merely mentioned in a command must not produce build/test signals.
const gateKinds = signals => signals.filter(s => s.kind === 'build' || s.kind === 'test');
for (const command of [
  'git commit -m "fix dotnet build warnings"',
  'git commit -m "make bun test pass"',
  'npm i -D vitest',
  'pip install pytest',
  'dotnet build-server shutdown',
  'rg "cargo build" docs',
  'Get-Content tsc-error.txt',
  "Add-Content ledger.md 'tests: bun test -> 66 pass'",
]) {
  test(`no build/test signal when a tool is only mentioned: ${command}`, () => {
    expect(gateKinds(parseSignals(command, 'ok', 0))).toEqual([]);
  });
}

for (const command of ['Set-Location C:\\x; dotnet build', 'cd C:\\x && dotnet build', '& dotnet build', 'bunx tsc --noEmit', 'try { dotnet build } finally { Pop-Location }']) {
  test(`a tool at a command position is still recognised: ${command}`, () => {
    expect(parseSignals(command, fixture('dotnet-build-ok'), 0).length).toBeGreaterThan(0);
  });
}

test('a test runner with exit 0 but no summary line gives no signal', () => {
  expect(parseSignals('bun test', 'nothing useful here', 0)).toEqual([]);
  expect(parseSignals('pytest', 'nothing useful here', 0)).toEqual([]);
});

test('readToolOutput reads the full text when the runtime saved a large output to a file', () => {
  const file = path.join(fs.mkdtempSync(path.join(require('os').tmpdir(), 'es-big-')), 'out.txt');
  fs.writeFileSync(file, fixture('cargo-test-ok'));
  const content = `Output too large to read at once (23.3 KB). Saved to: ${file}\nConsider using tools like grep.\n\nPreview (first 500 chars):\n   Compiling fxl v0.1.0\n<shellId: 9 completed with exit code 0>`;
  const { output, exitCode } = readToolOutput(content);
  expect(exitCode).toBe(0);
  expect(output).toContain('test result: ok. 2 passed');
});

test('readToolOutput falls back to the preview when the saved file is gone', () => {
  const content = 'Output too large to read at once (23.3 KB). Saved to: C:\\no\\such\\file.txt\n\nPreview (first 500 chars):\nabc\n<shellId: 9 completed with exit code 1>';
  expect(readToolOutput(content)).toMatchObject({ exitCode: 1 });
  expect(readToolOutput(content).output).toContain('Preview');
});

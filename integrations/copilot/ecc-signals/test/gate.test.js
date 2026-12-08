const { test, expect, describe } = require('bun:test');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { projectOf, isGatedFile, covers, parseDeclaration, evaluate, blockReason } = require('../gate');

const R = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'es-gate-')), 'R');
const FX = path.join(R, 'Fx');
const files = ['R.sln', 'Fx/Fx.csproj', 'Fx/Program.cs', 'Fx/README.md', 'Fx/q.sql', 'Other/Other.csproj'];
for (const f of files) {
  fs.mkdirSync(path.dirname(path.join(R, f)), { recursive: true });
  fs.writeFileSync(path.join(R, f), '');
}
const fixture = name => fs.readFileSync(path.join(__dirname, 'fixtures', `${name}.txt`), 'utf8');

let order = 0;
const edit = file => ({ path: path.join(R, file), order: ++order, agentId: null });
const cmd = (command, output, exitCode) => ({ command, output, exitCode, order: ++order, agentId: null });
const turn = (steps, finalText = '') => ({
  turnKey: 'k',
  edits: steps.filter(s => 'path' in s),
  commands: steps.filter(s => 'command' in s),
  finalText,
});
const buildOk = () => cmd('dotnet build', fixture('dotnet-build-ok'), 0);
const testFail = () => cmd('dotnet test', fixture('dotnet-test-fail'), 1);

describe('projectOf', () => {
  test('finds the nearest folder with a project marker', () => {
    expect(projectOf(path.join(FX, 'Program.cs'))).toBe(FX);
  });
  test('returns null outside any project', () => {
    expect(projectOf(path.join(os.tmpdir(), 'es-no-project', 'x.cs'))).toBeNull();
  });
  test('different spellings of the same path give the same project', () => {
    const odd = path.join(FX, 'Program.cs').toLowerCase().replace(/\\/g, '/');
    expect(projectOf(odd).toLowerCase()).toBe(FX.toLowerCase());
  });
});

test('isGatedFile allows source/project files only', () => {
  expect(isGatedFile('a/Program.cs')).toBe(true);
  expect(isGatedFile('x/Cargo.toml')).toBe(true);
  expect(isGatedFile('a/README.md')).toBe(false);
  expect(isGatedFile('a/q.sql')).toBe(false);
  expect(isGatedFile('a/appsettings.json')).toBe(false);
});

describe('covers', () => {
  test('a plain build from an ancestor folder covers the project', () => {
    expect(covers({ command: 'dotnet build', output: '' }, FX, R)).toBe(true);
  });
  test('building a sibling project does not cover it', () => {
    expect(covers({ command: 'dotnet build Other\\Other.csproj', output: '' }, FX, R)).toBe(false);
  });
  test('building the solution covers it', () => {
    expect(covers({ command: 'dotnet build R.sln', output: '' }, FX, R)).toBe(true);
  });
  test('changing to an unrelated folder does not cover it', () => {
    expect(covers({ command: 'cd C:\\elsewhere; dotnet build', output: '' }, FX, R)).toBe(false);
  });
  test('output naming a path inside the project covers it', () => {
    const output = `  Fx -> ${path.join(FX, 'bin', 'Debug', 'Fx.dll')}`;
    expect(covers({ command: 'cd C:\\elsewhere; dotnet build', output }, FX, R)).toBe(true);
  });
  test('a differently spelled project path still covers it', () => {
    const odd = FX.toLowerCase().replace(/\\/g, '/') + '/';
    expect(covers({ command: `dotnet build ${odd}`, output: '' }, FX, os.tmpdir())).toBe(true);
  });
});

describe('evaluate', () => {
  test('no edits: nothing to gate', () => {
    expect(evaluate(turn([]), R)).toMatchObject({ projects: [], problem: null });
  });
  test('docs and SQL edits are not gated', () => {
    expect(evaluate(turn([edit('Fx/README.md'), edit('Fx/q.sql')]), R)).toMatchObject({ projects: [], problem: null });
  });
  test('edit without a build is unverified and needs a declaration', () => {
    const result = evaluate(turn([edit('Fx/Program.cs')]), R);
    expect(result.projects).toHaveLength(1);
    expect(result.projects[0]).toMatchObject({ dir: FX, verdict: 'unverified' });
    expect(result.problem).toBe('missing-declaration');
  });
  test('edit then a green build with a green declaration passes', () => {
    const result = evaluate(turn([edit('Fx/Program.cs'), buildOk()], 'All good.\nECC-GATE🟢: built'), R);
    expect(result.projects[0].verdict).toBe('green');
    expect(result.problem).toBeNull();
  });
  test('editing again after a green build makes it unverified', () => {
    const result = evaluate(turn([edit('Fx/Program.cs'), buildOk(), edit('Fx/Program.cs')]), R);
    expect(result.projects[0].verdict).toBe('unverified');
  });
  test('a failing test after a green build is red; green is refused, red is accepted', () => {
    const steps = [edit('Fx/Program.cs'), buildOk(), testFail()];
    expect(evaluate(turn(steps), R).projects[0].verdict).toBe('red');
    expect(evaluate(turn(steps, 'ECC-GATE🟢: done'), R).problem).toBe('false-green');
    expect(evaluate(turn(steps, 'ECC-GATE🔴: repro test'), R).problem).toBeNull();
  });
  test('a cli success does not verify the project', () => {
    const result = evaluate(turn([edit('Fx/Program.cs'), cmd('git push origin main', 'main -> main', 0)]), R);
    expect(result.projects[0].verdict).toBe('unverified');
  });
});

describe('parseDeclaration', () => {
  test('the last declaration wins; words and emoji both work', () => {
    expect(parseDeclaration('x\nECC-GATE GREEN: a\nECC-GATE🔴: b')).toEqual({ color: 'red', reason: 'b' });
    expect(parseDeclaration('ECC-GATE yellow: warnings only')).toEqual({ color: 'yellow', reason: 'warnings only' });
  });
  test('quoted instruction text is not a declaration', () => {
    expect(parseDeclaration('ECC-GATE🟢|🟡|🔴: <reason>')).toBeNull();
  });
  test('an empty reason is not a declaration', () => {
    expect(parseDeclaration('ECC-GATE🟡:')).toBeNull();
  });
});

test('block reasons name the project and the declaration line; the second offers yellow/red', () => {
  const result = evaluate(turn([edit('Fx/Program.cs')]), R);
  const first = blockReason(result, 1, R);
  expect(first).toContain('Fx');
  expect(first).toContain('ECC-GATE');
  const second = blockReason(result, 2, R);
  expect(second).toContain('🟡');
  expect(second).toContain('🔴');
});

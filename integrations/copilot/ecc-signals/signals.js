'use strict';
// Turns a shell command's output + exit code into standard build/test/bench/cli signals.
const fs = require('fs');

const ANSI = /\x1b\[[0-9;?]*[ -\/]*[@-~]/g;
const MAX_LINE = 1000;
const SYMBOL = { success: '✔', failure: '✘', warning: '⚠' };
const TREND = { gain: '▲', regression: '▼', same: '●' };

// The runtime ends shell output with an exit-code trailer; hook guidance may be appended after it.
const TRAILER = /<(?:shellId: \S+ completed|exited) with exit code (-?\d+)>/g;

function splitTrailer(text) {
  if (typeof text !== 'string') return { output: '', exitCode: null };
  const last = [...text.matchAll(TRAILER)].pop();
  if (!last) return { output: text, exitCode: null };
  return { output: text.slice(0, last.index + last[0].length), exitCode: Number(last[1]) };
}

const parseExitCode = text => splitTrailer(text).exitCode;

// Outputs over ~20 KB are saved to a file and only a preview is kept; read the full text when it still exists.
function readToolOutput(content) {
  const { output, exitCode } = splitTrailer(content);
  const saved = /^Output too large[^\n]*?Saved to: (.+?)\s*$/m.exec(output);
  if (saved) {
    try { return { output: fs.readFileSync(saved[1], 'utf8'), exitCode }; } catch {}
  }
  return { output, exitCode };
}

const num = (re, text) => { const m = re.exec(text); return m ? Number(m[1]) : undefined; };
const sumAll = (re, text, group) => {
  let total, m;
  re.lastIndex = 0;
  while ((m = re.exec(text))) total = (total || 0) + Number(m[group]);
  return total;
};
const uniqueCount = (re, text) => new Set(text.match(re) || []).size;
const outcome = (failed, exitCode) => (failed || exitCode !== 0 ? 'failure' : 'success');

function dotnetBuild(out, exitCode) {
  const warnings = num(/^\s*(\d+)\s+(?:Warning\(s\)|Advertencia\(s\))/m, out) ?? uniqueCount(/: warning [A-Z]{2,}\d+:.*$/gm, out);
  const errors = num(/^\s*(\d+)\s+(?:Error\(s\)|Errores)\s*$/m, out) ?? uniqueCount(/: error [A-Z]{2,}\d+:.*$/gm, out);
  const failed = errors > 0 || /Build FAILED|ERROR al compilar/.test(out);
  return { status: outcome(failed, exitCode), project: dotnetProject(out), counts: { warnings, errors } };
}
const dotnetProject = out => (/^\s*([\w.\-]+) -> [A-Za-z]:[\\/]/m.exec(out) || [])[1];

function dotnetTest(out, exitCode) {
  const re = /(?:Failed|Con error):\s*(\d+),\s*(?:Passed|Superado):\s*(\d+),\s*(?:Skipped|Omitido):\s*(\d+)/g;
  const failed = sumAll(re, out, 1);
  if (failed === undefined) return exitCode === 0 ? null : { status: 'failure', project: dotnetProject(out), counts: {} };
  const counts = { passed: sumAll(re, out, 2), failed, skipped: sumAll(re, out, 3) };
  return { status: outcome(failed > 0, exitCode), project: dotnetProject(out), counts };
}

function cargoBuild(out, exitCode) {
  const errors = sumAll(/could not compile `[^`]+`.*?due to (\d+) previous errors?/g, out, 1) ?? uniqueCount(/^error(?:\[E\d+\])?: (?!could not compile).*$/gm, out);
  const warnings = sumAll(/generated (\d+) warnings?/g, out, 1) ?? 0;
  const project = (/could not compile `([^`]+)`/.exec(out) || [])[1] || [...out.matchAll(/^\s*Compiling ([\w\-]+) v/gm)].pop()?.[1];
  return { status: outcome(errors > 0, exitCode), project, counts: { warnings, errors } };
}

function cargoTest(out, exitCode) {
  const re = /test result: (?:ok|FAILED)\. (\d+) passed; (\d+) failed; (\d+) ignored/g;
  const passed = sumAll(re, out, 1);
  if (passed === undefined) return exitCode === 0 ? null : { status: 'failure', counts: {} };
  const counts = { passed, failed: sumAll(re, out, 2), skipped: sumAll(re, out, 3) };
  return { status: outcome(counts.failed > 0, exitCode), counts };
}

function criterion(out, exitCode) {
  if (exitCode !== 0) return { status: 'failure', counts: {} };
  const signals = [];
  const re = /^(\S[^\n]*?)\s+time:[^\n]*\n\s*change: \[\S+ (\S+) \S+\][^\n]*\n\s*(Performance has improved|Performance has regressed|No change in performance detected|Change within noise threshold)/gm;
  for (const m of out.matchAll(re)) {
    const trend = m[3].includes('improved') ? 'gain' : m[3].includes('regressed') ? 'regression' : 'same';
    signals.push({ status: trend === 'regression' ? 'warning' : 'success', trend, counts: {}, detail: `${m[1].trim()} ${m[2]} time` });
  }
  return signals;
}

function tsc(out, exitCode) {
  const errors = num(/Found (\d+) errors?/, out) ?? uniqueCount(/error TS\d+:.*$/gm, out);
  return { status: outcome(errors > 0, exitCode), counts: { errors } };
}

// Test parsers need a summary line: exit 0 alone is not evidence that tests ran.
const noSummary = exitCode => (exitCode === 0 ? null : { status: 'failure', counts: {} });

function jsTests(out, exitCode) {
  const passed = num(/^\s*(\d+) pass\s*$/m, out) ?? num(/Tests:.*?(\d+) passed/, out) ?? num(/Tests\s+.*?(\d+) passed/, out);
  const failed = num(/^\s*(\d+) fail\s*$/m, out) ?? num(/Tests:.*?(\d+) failed/, out) ?? num(/Tests\s+.*?(\d+) failed/, out);
  const skipped = num(/^\s*(\d+) skip\s*$/m, out) ?? num(/Tests:.*?(\d+) skipped/, out);
  if (passed === undefined && failed === undefined) return noSummary(exitCode);
  return { status: outcome(failed > 0, exitCode), counts: { passed, failed: failed || 0, skipped } };
}

function pytest(out, exitCode) {
  const summary = [...out.matchAll(/^=+ (.*\b(?:passed|failed|error)\b.*) =+\s*$/gm)].pop()?.[1];
  if (!summary) return noSummary(exitCode);
  const failed = (num(/(\d+) failed/, summary) || 0) + (num(/(\d+) errors?/, summary) || 0);
  return { status: outcome(failed > 0, exitCode), counts: { passed: num(/(\d+) passed/, summary), failed, skipped: num(/(\d+) skipped/, summary) } };
}

function goTest(out, exitCode) {
  if (!/^(?:ok|PASS|FAIL|--- FAIL)\b/m.test(out)) return noSummary(exitCode);
  const failed = uniqueCount(/^--- FAIL: .*$/gm, out);
  return { status: outcome(failed > 0 || /^FAIL\b/m.test(out), exitCode), counts: { failed } };
}

function ctest(out, exitCode) {
  const m = /(\d+)% tests passed, (\d+) tests failed out of (\d+)/.exec(out);
  if (!m) return noSummary(exitCode);
  const failed = Number(m[2]);
  return { status: outcome(failed > 0, exitCode), counts: { passed: Number(m[3]) - failed, failed } };
}

function zigTest(out, exitCode) {
  const passed = num(/All (\d+) tests passed/, out) ?? num(/(\d+) passed/, out);
  const failed = num(/(\d+) failed/, out);
  if (passed === undefined && failed === undefined) return noSummary(exitCode);
  return { status: outcome(failed > 0, exitCode), counts: { passed, failed: failed || 0 } };
}

const byExit = (failRe) => (out, exitCode) => ({ status: outcome(failRe ? failRe.test(out) : false, exitCode), counts: {} });

// A tool counts only where a command starts (start, after ; & | ( { or a newline, optionally via npx/bunx),
// matched against the command with quoted text removed, so mentions inside strings don't count.
// ponytail: a quoted executable path (& "C:\...\dotnet.exe" build) isn't recognised; match the unquoted
// remainder if that ever matters.
const AT_COMMAND = String.raw`(?:^|[;&|({\n])\s*(?:&\s*)?(?:(?:npx|bunx|pnpm\s+(?:exec|dlx))\s+)?`;
const at = (body, flags = '') => new RegExp(AT_COMMAND + body, flags + 'm');
const END = String.raw`(?![\w-])`;

// One row per tool: [kind, tool, command regex, parser(output, exitCode) -> partial | partial[] | null, detail?]
const TOOLS = [
  ['build', 'dotnet', at(String.raw`dotnet\s+(?:build|publish|pack)` + END, 'i'), dotnetBuild],
  ['build', 'msbuild', at('msbuild' + END, 'i'), dotnetBuild],
  ['test', 'dotnet', at(String.raw`dotnet\s+test` + END, 'i'), dotnetTest],
  ['build', 'cargo', at(String.raw`cargo\s+(?:build|check|clippy)` + END), cargoBuild],
  ['test', 'cargo', at(String.raw`cargo\s+(?:test|nextest)` + END), cargoTest],
  ['bench', 'cargo', at(String.raw`cargo\s+bench` + END), criterion],
  ['build', 'tsc', at('tsc' + END), tsc],
  ['build', 'npm', at(String.raw`(?:(?:npm|pnpm|yarn)\s+(?:run\s+)?|bun\s+run\s+)build` + END), byExit()],
  ['test', 'npm', at(String.raw`(?:(?:npm|pnpm|yarn)\s+(?:run\s+)?|bun\s+run\s+)test` + END), jsTests],
  ['test', 'bun', at(String.raw`bun\s+test` + END), jsTests],
  ['test', 'jest', at('(?:jest|vitest)' + END), jsTests],
  ['test', 'pytest', at(String.raw`(?:python\s+-m\s+)?pytest` + END), pytest],
  ['build', 'go', at(String.raw`go\s+build` + END), byExit()],
  ['test', 'go', at(String.raw`go\s+test` + END), goTest],
  ['build', 'cmake', at(String.raw`cmake\s+--build` + END), byExit(/\berror\b/i)],
  ['test', 'ctest', at('ctest' + END), ctest],
  ['build', 'zig', at(String.raw`zig\s+build(?!\s+test)` + END), byExit(/\berror:/)],
  ['test', 'zig', at(String.raw`zig\s+(?:test|build\s+test)` + END), zigTest],
  ['cli', 'git', at(String.raw`git\s+push` + END), byExit(/!\s+\[(?:rejected|remote rejected)\]|error: failed to push/), 'push'],
  ['cli', 'git', at(String.raw`git\s+commit` + END), byExit(), 'commit'],
  ['cli', 'gh', at(String.raw`gh\s+pr\s+create` + END), byExit(), 'pr create'],
  ['cli', 'docker', at(String.raw`docker\s+(?:build|push)` + END), byExit(/\bERROR\b|denied/), null],
];

const stripQuoted = cmd => cmd.replace(/'[^']*'|"[^"]*"/g, ' ');

function parseSignals(command, output, exitCode) {
  if (exitCode === null || exitCode === undefined) return [];
  const cmd = String(command || '');
  const bare = stripQuoted(cmd);
  const out = String(output || '').replace(ANSI, '');
  const signals = [];
  for (const [kind, tool, re, parse, detail] of TOOLS) {
    if (!re.test(bare)) continue;
    const result = parse(out, exitCode);
    for (const partial of [].concat(result || [])) {
      signals.push({ kind, tool, counts: {}, ...(detail ? { detail } : {}), ...partial });
    }
  }
  if (signals.length === 0 && exitCode !== 0) {
    signals.push({ kind: 'exit', tool: cmd.trim().split(/\s+/)[0] || 'command', status: 'failure', counts: {}, detail: `exit ${exitCode}` });
  }
  return signals;
}

const plural = (n, word) => `${n} ${word}${n === 1 ? '' : 's'}`;

function segment(s) {
  const sym = SYMBOL[s.status] || '?';
  const c = s.counts || {};
  switch (s.kind) {
    case 'build': {
      const parts = s.project ? [s.tool] : [];
      if (c.warnings > 0) parts.push(`${plural(c.warnings, 'warning')} ⚠`);
      if (c.errors > 0) parts.push(plural(c.errors, 'error'));
      return `build ${sym} ${s.project || s.tool}${parts.length ? ` (${parts.join(', ')})` : ''}`;
    }
    case 'test': {
      const parts = [];
      if (c.failed > 0) parts.push(`${c.failed} failed`);
      if (c.passed !== undefined) parts.push(`${c.passed} passed`);
      if (c.skipped > 0) parts.push(`${c.skipped} skipped ⚠`);
      const where = [s.project, s.tool].filter(Boolean).join(', ');
      return `tests ${sym}${parts.length ? ` ${parts.join(', ')}` : ''} (${where})`;
    }
    case 'bench':
      return `bench ${s.status === 'failure' ? sym : TREND[s.trend] || sym}${s.detail ? ` ${s.detail}` : ''}`;
    default:
      return `${s.tool} ${sym}${s.detail ? ` ${s.detail}` : ''}`;
  }
}

function formatSignals(signals) {
  if (!signals || signals.length === 0) return '';
  const line = `[ECC signals] ${signals.map(segment).join(' · ')}`;
  return line.length <= MAX_LINE ? line : `${line.slice(0, MAX_LINE - 1)}…`;
}

module.exports = { parseExitCode, splitTrailer, readToolOutput, parseSignals, formatSignals };

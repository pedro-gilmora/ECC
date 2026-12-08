'use strict';
// Maps edited files to projects, decides each project's verdict from build/test signals,
// and checks the final message's ECC-GATE declaration.
const fs = require('fs');
const path = require('path');
const { parseSignals, formatSignals } = require('./signals');

const MARKER_NAMES = new Set(['cargo.toml', 'package.json', 'cmakelists.txt', 'go.mod', 'pyproject.toml', 'setup.py', 'build.zig']);
const MARKER_EXTS = new Set(['.sln', '.slnx', '.csproj', '.fsproj', '.vcxproj']);
const GATED_EXTS = new Set(['.cs', '.fs', '.vb', '.razor', '.xaml', '.csproj', '.fsproj', '.props', '.targets', '.sln', '.slnx', '.rs',
  '.ts', '.tsx', '.js', '.jsx', '.mjs', '.cjs', '.vue', '.svelte', '.py', '.go', '.c', '.cc', '.cpp', '.h', '.hpp', '.zig']);
const GATED_NAMES = new Set(['cargo.toml', 'package.json', 'go.mod', 'cmakelists.txt']);
const COLORS = { '🟢': 'green', '🟡': 'yellow', '🔴': 'red', green: 'green', yellow: 'yellow', red: 'red' };
const MAX_FILES = 5;

const norm = p => path.resolve(String(p)).toLowerCase().replace(/\//g, '\\').replace(/\\+$/, '');
const within = (child, parent) => child === parent || child.startsWith(parent + '\\');
const related = (dir, project) => within(dir, project) || within(project, dir);

const markerCache = new Map();
function hasMarker(dir) {
  if (!markerCache.has(dir)) {
    let names = [];
    try { names = fs.readdirSync(dir); } catch {}
    markerCache.set(dir, names.some(n => MARKER_NAMES.has(n.toLowerCase()) || MARKER_EXTS.has(path.extname(n).toLowerCase())));
  }
  return markerCache.get(dir);
}

function projectOf(filePath) {
  let dir = path.dirname(path.resolve(String(filePath)));
  for (;;) {
    if (hasMarker(dir)) return dir;
    const parent = path.dirname(dir);
    if (parent === dir) return null;
    dir = parent;
  }
}

function isGatedFile(filePath) {
  const base = path.basename(String(filePath)).toLowerCase();
  return GATED_NAMES.has(base) || GATED_EXTS.has(path.extname(base));
}

const TOKEN = /"([^"]+)"|'([^']+)'|([^\s;|&,()]+)/g;
const CD = /(?:^|[;&|]\s*)(?:cd|chdir|sl|set-location|push-location|pushd)\s+(?:-(?:literal)?path\s+)?("[^"]+"|'[^']+'|[^\s;&|]+)/gi;
const unquote = s => s.replace(/^["']|["']$/g, '');

function covers(cmd, projectDir, sessionCwd) {
  const project = norm(projectDir);
  if (String(cmd.output || '').replace(/\//g, '\\').toLowerCase().includes(project + '\\')) return true;

  const command = String(cmd.command || '');
  let base = path.resolve(String(sessionCwd || '.'));
  for (const m of command.matchAll(CD)) base = path.resolve(base, unquote(m[1]));

  const referenced = [];
  for (const m of command.matchAll(TOKEN)) {
    const token = m[1] || m[2] || m[3];
    if (!token || token.startsWith('-') || token.startsWith('$')) continue;
    const full = path.resolve(base, token);
    let stat;
    try { stat = fs.statSync(full); } catch { continue; }
    referenced.push(norm(stat.isDirectory() ? full : path.dirname(full)));
  }
  if (referenced.length) return referenced.some(dir => related(dir, project));
  return related(norm(base), project);
}

function parseDeclaration(text) {
  const matches = [...String(text || '').matchAll(/ECC-GATE\s*(🟢|🟡|🔴|GREEN|YELLOW|RED)\s*:[ \t]*(\S[^\r\n]*)/gi)];
  const last = matches.pop();
  return last ? { color: COLORS[last[1].toLowerCase()], reason: last[2].trim() } : null;
}

function evaluate(turn, sessionCwd) {
  const byProject = new Map();
  for (const edit of turn.edits || []) {
    const file = path.resolve(String(sessionCwd || '.'), edit.path);
    if (!isGatedFile(file)) continue;
    const dir = projectOf(file);
    if (!dir) continue;
    const key = norm(dir);
    const entry = byProject.get(key) || { dir, lastEdit: -1, files: [] };
    entry.lastEdit = Math.max(entry.lastEdit, edit.order);
    if (!entry.files.includes(file)) entry.files.push(file);
    byProject.set(key, entry);
  }

  const projects = [...byProject.values()].map(({ dir, lastEdit, files }) => {
    const latest = {};
    for (const cmd of turn.commands || []) {
      if (cmd.order <= lastEdit || !covers(cmd, dir, sessionCwd)) continue;
      for (const s of parseSignals(cmd.command, cmd.output, cmd.exitCode)) {
        if (s.kind === 'build' || s.kind === 'test') latest[s.kind] = s;
      }
    }
    const signals = [latest.build, latest.test].filter(Boolean);
    const verdict = signals.some(s => s.status === 'failure') ? 'red' : signals.length ? 'green' : 'unverified';
    return { dir, verdict, files, signals };
  });

  const declaration = parseDeclaration(turn.finalText);
  let problem = null;
  if (projects.length && !declaration) problem = 'missing-declaration';
  else if (projects.length && declaration.color === 'green' && projects.some(p => p.verdict !== 'green')) problem = 'false-green';
  return { projects, declaration, problem };
}

const VERDICT = { green: '✔ green', red: '✘ red', unverified: 'not verified' };

function blockReason(result, attempt, sessionCwd) {
  const cwd = path.resolve(String(sessionCwd || '.'));
  const show = p => { const rel = path.relative(cwd, p); return rel && !rel.startsWith('..') && !path.isAbsolute(rel) ? rel : p; };
  const lines = [result.problem === 'false-green'
    ? 'ECC gate: you declared ECC-GATE🟢, but not every changed project is green.'
    : 'ECC gate: this turn changed project code, and your final message has no ECC-GATE line.'];
  for (const p of result.projects) {
    const names = p.files.slice(0, MAX_FILES).map(f => path.relative(p.dir, f));
    const more = p.files.length > MAX_FILES ? ` (+${p.files.length - MAX_FILES} more)` : '';
    lines.push(`- ${show(p.dir)}: ${VERDICT[p.verdict]}. Changed: ${names.join(', ')}${more}.`);
    lines.push(`  ${p.signals.length ? formatSignals(p.signals) : 'No build/test output after the last edit.'}`);
  }
  lines.push('Build or test each changed project, keep the success output visible, and end your final message with one line: ECC-GATE🟢: <reason>.');
  if (attempt >= 2) lines.push('This is the last reminder: fix it, or end with ECC-GATE🟡: <reason> or ECC-GATE🔴: <reason> naming what is still failing (✘/⚠).');
  return lines.join('\n');
}

module.exports = { projectOf, isGatedFile, covers, parseDeclaration, evaluate, blockReason };

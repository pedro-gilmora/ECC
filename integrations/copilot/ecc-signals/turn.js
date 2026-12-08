'use strict';
// Reads the current turn (main agent) or one subagent's run from the Copilot transcript (events.jsonl).
const fs = require('fs');
const { readToolOutput } = require('./signals');

const EDIT_TOOLS = new Set(['edit', 'create', 'str_replace_editor', 'apply_patch']);
const SHELL_TOOLS = new Set(['powershell', 'bash']);
const READ_TOOLS = new Set(['read_powershell', 'read_bash']);
// The gate's own block reason comes back as a main-agent user.message; it must not start a new turn.
const GATE_PREFIX = 'ECC gate:';
const EMPTY = () => ({ turnKey: '', edits: [], commands: [], finalText: '' });

const parse = line => { try { return JSON.parse(line); } catch { return null; } };

function editedPaths(args) {
  if (!args || typeof args !== 'object') return [];
  if (typeof args.path === 'string') return [args.path];
  const paths = [];
  for (const value of Object.values(args)) {
    if (typeof value !== 'string') continue;
    for (const m of value.matchAll(/^\*\*\* (?:Update|Add|Delete) File: (.+?)\s*$/gm)) paths.push(m[1]);
  }
  return paths;
}

// Main mode: the lines after the last main-agent user.message. Subagent mode: that agent's lines.
function selectLines(lines, agentId) {
  if (agentId) {
    const own = [];
    lines.forEach((line, order) => {
      if (!line.includes(agentId)) return;
      const e = parse(line);
      if (e && e.agentId === agentId) own.push({ e, order });
    });
    return { turnKey: agentId, events: own };
  }
  for (let i = lines.length - 1; i >= 0; i--) {
    if (!lines[i].startsWith('{"type":"user.message"')) continue;
    const e = parse(lines[i]);
    if (!e || e.agentId) continue;
    if (String((e.data && e.data.content) || '').startsWith(GATE_PREFIX)) continue;
    const events = [];
    for (let j = i + 1; j < lines.length; j++) {
      const ev = lines[j] ? parse(lines[j]) : null;
      if (ev) events.push({ e: ev, order: j });
    }
    return { turnKey: (e.data && e.data.messageId) || String(i), events };
  }
  return { turnKey: '', events: [] };
}

function readTurn(transcriptPath, opts = {}) {
  let text;
  try { text = fs.readFileSync(transcriptPath, 'utf8'); } catch { return EMPTY(); }
  const { turnKey, events } = selectLines(text.split('\n'), opts.agentId);

  const agentType = new Map();
  const completedAgents = new Set();
  const starts = new Map();
  const backgroundByShell = new Map();
  const edits = [];
  const commands = [];
  let finalText = '';

  for (const { e, order } of events) {
    const agentId = e.agentId || null;
    const data = e.data || {};
    if (e.type === 'subagent.started') agentType.set(agentId, data.agentType || data.agentName);
    else if (e.type === 'subagent.completed') completedAgents.add(agentId);
    else if (e.type === 'tool.execution_start') starts.set(data.toolCallId, data);
    else if (e.type === 'assistant.message' && !agentId && !opts.agentId && data.content) finalText = data.content;
    else if (e.type === 'tool.execution_complete') {
      const start = starts.get(data.toolCallId);
      if (!start) continue;
      const args = start.arguments || {};
      const content = String((data.result && data.result.content) || '');
      if (EDIT_TOOLS.has(start.toolName) && data.success === true) {
        for (const p of editedPaths(args)) edits.push({ path: p, order, agentId });
      } else if (SHELL_TOOLS.has(start.toolName)) {
        const { output, exitCode } = readToolOutput(content);
        const command = String(args.command || '');
        commands.push({ command, output, exitCode, order, agentId });
        // Still running: remember it so its read_powershell result can complete it.
        const shellId = args.shellId || (/shellId:\s*([\w.-]+)/.exec(content) || [])[1];
        if (exitCode === null && shellId) backgroundByShell.set(String(shellId), command);
      } else if (READ_TOOLS.has(start.toolName) && backgroundByShell.has(String(args.shellId))) {
        const { output, exitCode } = readToolOutput(content);
        if (exitCode !== null) commands.push({ command: backgroundByShell.get(String(args.shellId)), output, exitCode, order, agentId });
      }
    }
  }

  // Main gate: the main agent's edits plus completed general-purpose subagents (they have no subagentStop).
  const keep = opts.agentId
    ? () => true
    : edit => edit.agentId === null || (agentType.get(edit.agentId) === 'general-purpose' && completedAgents.has(edit.agentId));
  return { turnKey, edits: edits.filter(keep), commands, finalText };
}

module.exports = { readTurn };

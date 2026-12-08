'use strict';
// Copilot hook entry point: bun ecc-signals.js <annotate|stop|subagent-stop|session-start|subagent-start>
// Reads one JSON payload on stdin, prints one JSON object, always exits 0 (fails open).
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { readToolOutput, parseSignals, formatSignals } = require('./signals');
const { readTurn } = require('./turn');
const { evaluate, blockReason } = require('./gate');

const MAX_BLOCKS = 2;
const FLUSH_POLL_MS = 25;

// ponytail: one tiny counter file per blocked turn, never pruned; fine for temp, add pruning if it ever matters.
function budgetFile(key) {
  const dir = process.env.ECC_SIGNALS_STATE_DIR || path.join(os.tmpdir(), 'ecc-signals');
  fs.mkdirSync(dir, { recursive: true });
  return path.join(dir, crypto.createHash('sha1').update(key).digest('hex'));
}
const blocksSoFar = file => { try { return Number(fs.readFileSync(file, 'utf8')) || 0; } catch { return 0; } };

// The runtime writes the transcript asynchronously: wait until it has flushed our own hook.start line.
function waitForFlush(transcriptPath, hookType, sessionId, timestamp) {
  const marker = `"hookType":"${hookType}","input":{"sessionId":"${sessionId}"`;
  const stamp = `"timestamp":${timestamp}`;
  const deadline = Date.now() + (Number(process.env.ECC_SIGNALS_FLUSH_WAIT_MS) || 2000);
  for (;;) {
    let text = '';
    try { text = fs.readFileSync(transcriptPath, 'utf8'); } catch { return false; }
    let i = text.lastIndexOf(marker);
    while (i !== -1) {
      const end = text.indexOf('\n', i);
      if (text.slice(i, end === -1 ? undefined : end).includes(stamp)) return true;
      i = text.lastIndexOf(marker, i - 1);
    }
    if (Date.now() >= deadline) return false;
    Bun.sleepSync(FLUSH_POLL_MS);
  }
}

function gate(turn, data, key) {
  const result = evaluate(turn, data.cwd);
  if (!result.problem) return { result, block: null };
  const file = budgetFile(key);
  const used = blocksSoFar(file);
  if (used >= MAX_BLOCKS) return { result, block: null };
  fs.writeFileSync(file, String(used + 1));
  return { result, block: { decision: 'block', reason: blockReason(result, used + 1, data.cwd) } };
}

const modes = {
  annotate(data) {
    let args = data.toolArgs;
    if (typeof args === 'string') args = JSON.parse(args);
    const { output, exitCode } = readToolOutput(String((data.toolResult && data.toolResult.textResultForLlm) || ''));
    const signals = parseSignals((args && args.command) || '', output, exitCode);
    return signals.length ? { additionalContext: formatSignals(signals) } : {};
  },

  stop(data) {
    if (data.agentId || !data.transcriptPath) return {}; // subagents are gated by subagent-stop
    if (!waitForFlush(data.transcriptPath, 'agentStop', data.sessionId, data.timestamp)) return {};
    const turn = readTurn(data.transcriptPath);
    return gate(turn, data, `${data.sessionId}:${turn.turnKey}`).block || {};
  },

  'subagent-stop'(data) {
    if (!data.agentId || !data.transcriptPath) return {};
    if (!waitForFlush(data.transcriptPath, 'subagentStop', data.sessionId, data.timestamp)) return {};
    const response = String(data.response || '');
    const turn = { ...readTurn(data.transcriptPath, { agentId: data.agentId }), finalText: response };
    const { result, block } = gate(turn, data, `${data.sessionId}:${data.agentId}`);
    if (block) return block;
    const signals = turn.commands.flatMap(c => parseSignals(c.command, c.output, c.exitCode));
    if (!signals.length) return {};
    const lines = ['Verified signals (ECC):'];
    for (const p of result.projects) lines.push(`- ${p.dir}: ${p.verdict}`);
    lines.push(formatSignals(signals.slice(-10)));
    return { modifiedResponse: `${response}\n\n${lines.join('\n')}` };
  },

  'session-start': () => ({ additionalContext: fs.readFileSync(path.join(__dirname, 'context.md'), 'utf8') }),
  'subagent-start': () => modes['session-start'](),
};

function main() {
  let out = {};
  try {
    const mode = modes[process.argv[2]];
    if (mode) out = mode(JSON.parse(fs.readFileSync(0, 'utf8'))) || {};
  } catch {
    out = {};
  }
  process.stdout.write(JSON.stringify(out));
  process.exit(0);
}

main();

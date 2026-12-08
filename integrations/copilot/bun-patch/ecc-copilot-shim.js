'use strict';
// Copilot runtime -> Claude Code hook-input translator for ECC. Installed into ECC's
// scripts/hooks/ by ecc-bun-patch.ps1; every ECC hook entry runs through it:
//   bun copilot-shim.js <ecc-entry-script> [args...]
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');

const ROOT = path.resolve(__dirname, '..', '..');
// Copilot's view/create/edit args -> the Claude Read/Write/Edit names ECC reads.
const RENAMES = { path: 'file_path', old_str: 'old_string', new_str: 'new_string', file_text: 'content' };
const FILE_TOOLS = new Set(['Read', 'Write', 'Edit']);

function normalize(raw, platform = process.platform) {
  let data;
  try { data = JSON.parse(raw); } catch { return raw; }
  if (!data || typeof data !== 'object') return raw;

  const input = data.tool_input;
  if (FILE_TOOLS.has(data.tool_name) && input && typeof input === 'object') {
    for (const [from, to] of Object.entries(RENAMES)) {
      if (input[from] !== undefined && input[to] === undefined) input[to] = input[from];
    }
  }
  const result = data.tool_result;
  if (result && typeof result.text_result_for_llm === 'string' && data.tool_response === undefined && data.tool_output === undefined) {
    data.tool_output = result.text_result_for_llm;
  }
  // The runtime reports its Windows powershell tool as "Bash"; ECC only applies its
  // PowerShell destructive rules (which include the Bash ones) to "PowerShell".
  // Post-tool hooks keep "Bash": ECC's command log and PR/build notices match only that.
  if (platform === 'win32' && data.hook_event_name === 'PreToolUse' && data.tool_name === 'Bash') {
    data.tool_name = 'PowerShell';
  }
  return JSON.stringify(data);
}

function main() {
  const [target, ...args] = process.argv.slice(2);
  let raw = '';
  try { raw = fs.readFileSync(0, 'utf8'); } catch { /* no stdin */ }
  process.env.CLAUDE_PLUGIN_ROOT = process.env.CLAUDE_PLUGIN_ROOT || ROOT;
  const r = spawnSync(process.execPath, [path.resolve(ROOT, target || ''), ...args], {
    input: normalize(raw),
    stdio: ['pipe', 'inherit', 'inherit'],
  });
  if (r.error || r.status === null) {
    // Fail open like ECC's own bootstrap: a broken shim must not deny every tool call.
    process.stderr.write(`[copilot-shim] ${target}: ${r.error || r.signal || 'no exit status'}\n`);
    process.exit(0);
  }
  process.exit(r.status);
}

if (require.main === module) main();
module.exports = { normalize };

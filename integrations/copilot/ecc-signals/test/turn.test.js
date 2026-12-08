const { test, expect } = require('bun:test');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { readTurn } = require('../turn');

let n = 0;
const ev = (type, data, agentId) => JSON.stringify({ type, data, ...(agentId ? { agentId } : {}), id: `e${++n}` });
const tool = (name, args, { agentId, success = true, output = '' } = {}) => {
  const id = `call${++n}`;
  return [
    ev('tool.execution_start', { toolCallId: id, toolName: name, arguments: args }, agentId),
    ev('tool.execution_complete', { toolCallId: id, success, result: { content: output } }, agentId),
  ];
};
const edit = (p, opts) => tool('edit', { path: p, old_str: 'a', new_str: 'b' }, opts);

function writeTranscript(lines) {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'es-turn-')), 'events.jsonl');
  fs.writeFileSync(file, lines.flat().join('\n') + '\n');
  return file;
}

const transcript = writeTranscript([
  ev('user.message', { content: 'old', messageId: 'm1' }),
  edit('A.cs'),
  ev('user.message', { content: 'new', messageId: 'm2' }),
  ev('subagent.started', { agentName: 'general-purpose', agentType: 'general-purpose' }, 'G'),
  edit('B.cs', { agentId: 'G' }),
  ev('subagent.started', { agentName: 'task', agentType: 'task' }, 'T'),
  edit('C.cs', { agentId: 'T' }),
  tool('powershell', { command: 'dotnet build' }, { agentId: 'T', output: 'Compilación correcta.\n<shellId: 7 completed with exit code 0>' }),
  edit('D.cs', { success: false }),
  edit('E.cs'),
  tool('powershell', { command: 'dotnet watch' }, { output: 'watching...' }),
  ev('assistant.message', { content: '' }),
  ev('assistant.message', { content: 'Done. ECC-GATE🟢: ok' }),
  ev('assistant.message', { content: 'sub text' }, 'G'),
  tool('apply_patch', { input: '*** Begin Patch\n*** Update File: F.cs\n@@\n-a\n+b\n*** End Patch' }),
  ev('subagent.completed', { agentName: 'general-purpose' }, 'G'),
  ev('subagent.started', { agentName: 'general-purpose', agentType: 'general-purpose' }, 'H'),
  edit('H.cs', { agentId: 'H' }),
]);

test('main turn starts at the last main-agent user message', () => {
  expect(readTurn(transcript).turnKey).toBe('m2');
});

test('main turn edits: main agent plus completed general-purpose subagents, successful only', () => {
  expect(readTurn(transcript).edits.map(e => e.path)).toEqual(['B.cs', 'E.cs', 'F.cs']);
});

test('main turn commands come from every agent in the turn', () => {
  const { commands } = readTurn(transcript);
  expect(commands).toHaveLength(2);
  expect(commands[0]).toMatchObject({ command: 'dotnet build', exitCode: 0, agentId: 'T' });
  expect(commands[1]).toMatchObject({ command: 'dotnet watch', exitCode: null, agentId: null });
});

test('edits and commands are ordered by their completion line', () => {
  const { edits, commands } = readTurn(transcript);
  expect(commands[0].order).toBeLessThan(edits[1].order);
  expect(edits[1].order).toBeLessThan(edits[2].order);
});

test('main turn final text is the last non-empty main-agent message', () => {
  expect(readTurn(transcript).finalText).toBe('Done. ECC-GATE🟢: ok');
});

test('subagent mode reads only that agent', () => {
  const turn = readTurn(transcript, { agentId: 'T' });
  expect(turn.edits.map(e => e.path)).toEqual(['C.cs']);
  expect(turn.commands).toHaveLength(1);
  expect(turn.finalText).toBe('');
});

test('a missing transcript gives an empty turn', () => {
  expect(readTurn(path.join(os.tmpdir(), 'no-such-dir', 'events.jsonl'))).toEqual({ turnKey: '', edits: [], commands: [], finalText: '' });
});

test('hook guidance appended after the exit-code trailer is cut from the output', () => {
  const file = writeTranscript([
    ev('user.message', { content: 'go', messageId: 'm9' }),
    tool('powershell', { command: 'dotnet build' }, { output: 'ERROR al compilar.\n<shellId: 5 completed with exit code 1>\n\nTool "powershell" succeeded. Additional guidance from postToolUse hooks:\n[ECC signals] build ✘ dotnet (1 error)' }),
  ]);
  const [command] = readTurn(file).commands;
  expect(command.exitCode).toBe(1);
  expect(command.output).not.toContain('Additional guidance');
});

// Review finding: the gate's own block reason comes back as a main-agent user.message.
test('an injected "ECC gate:" message does not start a new turn', () => {
  const file = writeTranscript([
    ev('user.message', { content: 'go', messageId: 'm10', source: 'agent-ahp-chat:/x' }),
    edit('P.cs'),
    ev('assistant.message', { content: 'done' }),
    ev('user.message', { content: 'ECC gate: this turn changed project code, and your final message has no ECC-GATE line.', messageId: 'inj', delivery: 'queued' }),
    ev('assistant.message', { content: 'ECC-GATE🟢: trust me' }),
  ]);
  const turn = readTurn(file);
  expect(turn.turnKey).toBe('m10');
  expect(turn.edits.map(e => e.path)).toEqual(['P.cs']);
  expect(turn.finalText).toBe('ECC-GATE🟢: trust me');
});

// Review finding: long commands finish through read_powershell.
test('a background command is completed by its read_powershell result', () => {
  const file = writeTranscript([
    ev('user.message', { content: 'go', messageId: 'm11' }),
    tool('powershell', { command: 'dotnet build App' }, { output: '<command with shellId: 42 moved to background by the user. You will be automatically notified when it completes.>' }),
    tool('powershell', { command: 'dotnet test App', mode: 'async', shellId: 'tests1' }, { output: '<command started in background with shellId: tests1>' }),
    tool('read_powershell', { shellId: '42', delay: 0 }, { output: 'Compilación correcta.\n<shellId: 42 completed with exit code 0>' }),
    tool('read_powershell', { shellId: 'tests1', delay: 5 }, { output: 'Correctas! - Con error:     0, Superado:     3, Omitido:     0\n<shellId: tests1 completed with exit code 0>' }),
  ]);
  const finished = readTurn(file).commands.filter(c => c.exitCode !== null);
  expect(finished.map(c => c.command)).toEqual(['dotnet build App', 'dotnet test App']);
  expect(finished[0].output).toContain('Compilación correcta.');
});

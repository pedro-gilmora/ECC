# Runtime contract findings (Task 1 probe, 2026-12-07)

Runtime: VS Code bundled Copilot runtime 1.0.116. Hook file: `%USERPROFILE%\.copilot\hooks\*.json`, native camelCase, `exec` + `args`.

(a) **User-level hook files load.** `sessionStart`, `postToolUse`, `agentStop`, `subagentStop` all fired from a new chat.

(b) **`postToolUse` `additionalContext` is shown to the model** right after the tool output. The chat quoted `[ECC signals] probe-ok`.

(c) **Payload keys (camelCase):**
- `sessionStart`: `sessionId, timestamp, cwd, source ("new"), initialPrompt`
- `postToolUse`: `sessionId, timestamp, cwd, toolCallId, toolName ("powershell"), toolArgs, toolResult{resultType, textResultForLlm}`. `toolArgs` is an **object** (`{command, description}`).
- `agentStop` (main): `sessionId, timestamp (number), cwd, transcriptPath, stopReason, stop_hook_active`
- `agentStop` **also fires inside subagents**, with extra `agentId, agentType, parentAgentId` and `sessionId` = the agentId. The `transcriptPath` is still the parent session's file.
- `subagentStop`: `sessionId (parent), timestamp, cwd, transcriptPath (parent session events.jsonl), agentId, agentType ("explore"), agentName ("explore"), response ("pong"), stopReason, stop_hook_active, parentAgentId`

(d) **Exit-code trailer** in `textResultForLlm` and in the transcript: `<shellId: 14538 completed with exit code 0>` (last line of the text).

(e) **Final message vs `agentStop`:** the transcript is written asynchronously.
- When `agentStop` started, the final `assistant.message` was not on disk yet, so the first probe read the previous message.
- The runtime writes `assistant.message` → `assistant.turn_end` → `hook.start` (hookType agentStop) in that order. Polling every 25 ms until a line containing `"hookType":"agentStop","input":{"sessionId":"<sessionId>"` **and** `"timestamp":<payload timestamp>` appears made it readable. That took 95 ms in the second probe, and the final text read was `probe-final-2`.
- The key order in the `hook.start` input is `sessionId, transcriptPath, …, timestamp`, so match both substrings on the same line.

**Other transcript facts:**
- Subagent events, including the subagent's own `user.message`, carry a top-level `agentId`.
- Main-agent events have no `agentId`.
- Lines start with `{"type":"<type>"`.

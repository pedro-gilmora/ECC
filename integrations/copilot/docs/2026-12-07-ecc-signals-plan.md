# ECC Signals Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** A global translator that turns build/test/bench/CLI output into `[ECC signals]` lines for every agent, gates turn ends and subagent reports on those signals, and requires an `ECC-GATE<COLOR>: <reason>` line.

**Architecture:** One Bun script (`ecc-signals.js`) with five modes, run by user-level Copilot hooks (`exec` + `args`, no shell). Three focused modules: `signals.js` parses command output, `turn.js` reads the session transcript, `gate.js` maps edits to projects and decides. Hooks live in `%USERPROFILE%\.copilot\hooks\ecc-signals.json`, independent of ECC's files.

**Tech Stack:** Bun 1.4.4 (CommonJS, `bun test`), PowerShell 7 for the installer, Copilot runtime 1.0.116 hook contract.

**Spec:** `C:\Users\<user>\.copilot\local-marketplaces\docs\2026-12-07-ecc-signals-design.md`

## Global Constraints

- Code lives in `C:\Users\<user>\.copilot\local-marketplaces\ecc-signals\` (call it `ES\`). It is a fresh git repo (Task 2 inits it); commit at the end of each task, with messages ending in `Co-authored-by: Copilot <223556219+Copilot@users.noreply.github.com>`. The docs folder is not versioned.
- Runtime: VS Code's bundled Copilot runtime 1.0.116 on Windows; the shell tool is `powershell`.
- Bun 1.4.4 only. No Node, no npm packages. CommonJS modules. Tests: `bun test` run in `ES\`.
- Hooks: Copilot native camelCase format, `type: "command"` with `exec` (absolute bun.exe path) + `args`, forward-slash absolute paths, in `%USERPROFILE%\.copilot\hooks\ecc-signals.json`.
- Fail open: on any internal error every mode prints `{}` and exits 0. Never block or deny because of its own bug.
- Signal line prefix `[ECC signals]`; symbols ✔ ✘ ⚠ ▲ ▼; segments joined by ` · `; line ≤ 1000 characters.
- Declaration regex `ECC-GATE\s*(🟢|🟡|🔴|GREEN|YELLOW|RED)\s*:\s*(\S.*)`, words case-insensitive, last match in the text wins.
- Block budget: at most 2 blocks per main-agent turn and per subagent run.
- Only build and test signals decide the gate; cli, bench and plain non-zero exits are annotation-only.
- Gated files (allowlist): extensions `.cs .fs .vb .razor .xaml .csproj .fsproj .props .targets .sln .slnx .rs .ts .tsx .js .jsx .mjs .cjs .vue .svelte .py .go .c .cc .cpp .h .hpp .zig`, plus file names `Cargo.toml package.json go.mod CMakeLists.txt`.
- Project markers: `*.sln *.slnx *.csproj *.fsproj *.vcxproj Cargo.toml package.json CMakeLists.txt go.mod pyproject.toml setup.py build.zig`.
- Edits counted: tools `edit`, `create`, `str_replace_editor`, `apply_patch` (successful completions only).
- `dotnet` prints Spanish here (`Compilación correcta.`, `0 Advertencia(s)`, `0 Errores`): match structure and counts, keep English and Spanish markers.
- `annotate` finishes in < 100 ms for a 1 MB output.

## Review Focus

- Multi-MB transcripts (this chat's is 3.4 MB): `stop` must answer within 1 s on a 5 MB transcript → test in Task 5.
- Commands still running in the background (no exit-code trailer): no signal, never counted as success → tests in Tasks 2 and 3.
- Same path spelled differently (`c:/users/...` vs `C:\Users\...\`, trailing separator) → `projectOf`/`covers` normalize case and separators → test in Task 4.
- ANSI colour codes in tool output → stripped before matching → test in Task 2.
- Edit → build ✔ → edit again: the project must be *unverified* (the last edit is after the build) → test in Task 4.

---

### Task 1: Verify the runtime contract (probe)

Everything later assumes user-level hook files load and the payload names below. Prove it first. If check (a) fails, stop and report: the fallback (adding entries to ECC's `hooks.json` via `ecc-bun-patch.ps1`) needs a re-plan.

**Files:**
- Create (temporary): `ES\probe\probe.js`, `%USERPROFILE%\.copilot\hooks\ecc-signals-probe.json`
- Output (temporary): `%TEMP%\ecc-signals-probe.jsonl`

**Interfaces:**
- Produces: confirmed payload field names and the exit-code trailer pattern, recorded in `ES\probe\FINDINGS.md` (kept), which Tasks 3 and 5 rely on.

- [ ] **Step 1: Write `probe.js <event>`.** It reads stdin and appends `{event, stdin}` to the log. For `postToolUse` it prints `{"additionalContext":"[ECC signals] probe-ok"}`. For `agentStop` it also reads `transcriptPath` and logs the last non-empty `assistant.message` `data.content` without a top-level `agentId`. Everything else prints `{}`.
- [ ] **Step 2: Write the probe hook file** with `sessionStart`, `postToolUse` (`"matcher": "powershell|bash"`), `agentStop` and `subagentStop` entries, each `exec` = absolute bun path, `args` = [probe.js path, event name], `timeoutSec: 10`.
- [ ] **Step 3: Run a throwaway chat** (`create_session`) that: runs the PowerShell command `'hello'` and reports verbatim any `[ECC signals]` text it sees after the output; runs one `explore` subagent with a one-line question; ends with the final text `probe-final`.
- [ ] **Step 4: Check the log.** Expected:
  - (a) entries exist for all four events;
  - (b) the chat reported `[ECC signals] probe-ok`;
  - (c) payload keys are `sessionId, cwd, transcriptPath` (all), `toolName, toolArgs, toolResult.textResultForLlm` (postToolUse; record whether `toolArgs` is a string or an object), `agentId, response` (subagentStop);
  - (d) `textResultForLlm` ends with `<shellId: N completed with exit code 0>` or `<exited with exit code 0>` (record which);
  - (e) the agentStop entry's logged last assistant text is `probe-final`.
- [ ] **Step 5: Write `ES\probe\FINDINGS.md`** with (a)–(e) verbatim. Delete the probe hook file and the log. Archive the throwaway chat.

---

### Task 2: Signal parser

**Files:**
- Create: `ES\signals.js`, `ES\test\signals.test.js`, `ES\test\fixtures\capture.ps1`, `ES\test\fixtures\*.txt`

**Interfaces:**
- Produces:
  - `parseExitCode(text: string): number | null`, matching both trailers recorded in Task 1. Returns `null` when absent.
  - `parseSignals(command: string, output: string, exitCode: number | null): Signal[]`
  - `formatSignals(signals: Signal[]): string`, which returns `''` for an empty array.
  - `Signal = { kind: 'build'|'test'|'bench'|'cli'|'exit', tool: string, status: 'success'|'failure'|'warning', project?: string, trend?: 'gain'|'regression'|'same', counts: { passed?, failed?, skipped?, warnings?, errors? }, detail?: string }`

- [ ] **Step 1: `git init` in `ES\`** and add `.gitignore` with `probe/*.js`.
- [ ] **Step 2: Write `capture.ps1`** to produce real fixtures in `%TEMP%\es-fx`. For each one it writes `<name>.txt` (output, `2>&1`) into `test\fixtures\`:
  - `dotnet-build-ok`: `dotnet new console -o Fx`, then `dotnet build Fx`
  - `dotnet-build-warn`: add `int unused;` to `Program.cs` (CS0168), then build
  - `dotnet-build-error`: add `int x = "a";` (CS0029), then build
  - `dotnet-test-pass` / `dotnet-test-fail`: `dotnet new xunit -o FxTests` with one passing test, then add `Assert.Equal(1, 2)` in a second test (needs NuGet access)
  - `cargo-build-error`: `cargo new fxr`, then add `let x: i32 = "a";`
  - `cargo-test-ok` / `cargo-test-fail`: a lib with 2 passing tests, then 1 of them failing
  - `bun-test-fail`: `a.test.js` with one passing and one failing test, run with `bun test`

  Hand-written fixtures, marked synthetic in the test table: `criterion-improved` (`change: [-13.1% -12.0% -10.9%] … Performance has improved.`), `criterion-regressed` (`Performance has regressed.`), `tsc-error` (`src/a.ts(1,7): error TS2322: …` + `Found 1 error.`), `git-push-ok`, `git-push-rejected` (`! [rejected] main -> main (non-fast-forward)`).
- [ ] **Step 3: Write the failing table test** `signals.test.js`. Rows are `[fixture, command, exitCode, expected]`. `expected` is matched against the signal of that kind with `toMatchObject`.

```js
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
['criterion-improved', 'cargo bench', 0, { kind: 'bench', status: 'success', trend: 'gain' }],
['criterion-regressed', 'cargo bench', 0, { kind: 'bench', status: 'warning', trend: 'regression' }],
['tsc-error', 'bunx tsc --noEmit', 2, { kind: 'build', tool: 'tsc', status: 'failure', counts: { errors: 1 } }],
['git-push-ok', 'git push origin main', 0, { kind: 'cli', tool: 'git', status: 'success' }],
['git-push-rejected', 'git push origin main', 1, { kind: 'cli', tool: 'git', status: 'failure' }],
```

  Add these separate tests:
  - `parseSignals('Get-ChildItem', 'x', 0)` → `[]`
  - `parseSignals('rg foo', '', 1)` → `[{ kind: 'exit', status: 'failure' }]`
  - **(Review Focus)** `parseSignals('dotnet build Fx', <dotnet-build-ok text>, null)` → `[]`: no exit code, no signal.
  - **(Review Focus)** dotnet-build-error text wrapped in `\x1b[31m…\x1b[0m` gives the same result as unwrapped.
  - `formatSignals` of `[{kind:'build',tool:'dotnet',status:'success',project:'Fx',counts:{warnings:1,errors:0}}, {kind:'test',tool:'dotnet',status:'failure',counts:{passed:1,failed:1}}]` equals exactly `[ECC signals] build ✔ Fx (dotnet, 1 warning ⚠) · tests ✘ 1 failed, 1 passed (dotnet)`
  - `formatSignals` of a 5,000-character `detail` → length ≤ 1000
  - `parseExitCode` for both trailer forms and for `null`
- [ ] **Step 4: Run** `bun test test/signals.test.js` → FAIL (module missing).
- [ ] **Step 5: Implement `signals.js`.**
  - Strip ANSI first.
  - Recognise tools by command, using one table row per tool:
    - dotnet build/test/publish/pack, msbuild
    - cargo build/check/test/bench/clippy, tsc
    - npm/pnpm/yarn/bun `run build|test`, bun test, jest/vitest, pytest
    - go build/test, cmake --build, ctest, zig build/test
    - git push/commit, gh pr create, docker build/push
  - Failure markers beat success markers.
  - A non-zero exit on a recognised command is `failure`; on an unrecognised command it's `kind: 'exit'`.
  - Recognised dotnet counts come from the summary lines (`N Warning(s)`/`N Advertencia(s)`, `N Error(s)`/`N Errores`) and test totals.
  - Project names come from `Name -> path` (dotnet) or `Compiling name v` (cargo).
- [ ] **Step 6: Run** `bun test test/signals.test.js` → PASS. Time `parseSignals` on a 1 MB string and require < 100 ms.
- [ ] **Step 7: Commit** `feat: success/failure/warning signal parser`.

---

### Task 3: Transcript reader

**Files:**
- Create: `ES\turn.js`, `ES\test\turn.test.js`

**Interfaces:**
- Consumes: `parseExitCode` (Task 2); the payload facts in `probe\FINDINGS.md`.
- Produces:
  - `readTurn(transcriptPath: string, opts?: { agentId?: string }): Turn`
  - `Turn = { turnKey: string, edits: { path: string, order: number, agentId: string|null }[], commands: { command: string, output: string, exitCode: number|null, order: number, agentId: string|null }[], finalText: string }`

  `order` is the line index of the `tool.execution_complete` event.

- [ ] **Step 1: Write the failing tests.** A helper writes a temp `events.jsonl` from these lines, in order:
  1. `user.message` (old turn)
  2. `edit` start + complete on `A.cs` (old turn)
  3. `user.message` with `messageId: 'm2'`
  4. `subagent.started` with `agentId: 'G'`, `agentType: 'general-purpose'`
  5. `edit` `B.cs` by G
  6. `subagent.started` with `agentId: 'T'`, `agentType: 'task'`
  7. `edit` `C.cs` by T
  8. `powershell` `dotnet build` by T, with output ending in the exit-0 trailer
  9. `edit` `D.cs` by main, complete `success: false`
  10. `edit` `E.cs` by main
  11. `powershell` by main with no trailer (background)
  12. `assistant.message` by main with `content: ''`
  13. `assistant.message` by main: `Done. ECC-GATE🟢: ok`
  14. `assistant.message` by G: `sub text`
  15. `apply_patch` by main with input `*** Update File: F.cs`
  16. `subagent.completed` for G
  17. `subagent.started` with `agentId: 'H'`, `agentType: 'general-purpose'`, then `edit` `H.cs` by H, with no `subagent.completed` (still running in the background)

  Assertions:
  - main: `turnKey === 'm2'`
  - main: edit paths `['B.cs', 'E.cs', 'F.cs']`. G is a completed general-purpose agent, so it counts; T has its own subagentStop; D failed; H hasn't finished.
  - main: commands from all agents, i.e. the build (`exitCode 0`, `agentId 'T'`) and the background one (`exitCode null`)
  - main: `finalText === 'Done. ECC-GATE🟢: ok'`
  - `readTurn(p, { agentId: 'T' })`: edits `['C.cs']`, one command, `finalText === ''`
  - a missing file → `{ turnKey: '', edits: [], commands: [], finalText: '' }`
- [ ] **Step 2: Run** `bun test test/turn.test.js` → FAIL.
- [ ] **Step 3: Implement `readTurn`.**
  - Main mode: find the last line containing `"type":"user.message"` that has no top-level `agentId` by searching backwards in the file text, and parse only the lines after it.
  - Subagent mode: parse only lines containing the agentId string.
  - Pair starts with completes by `toolCallId`.
- [ ] **Step 4: Run** → PASS.
- [ ] **Step 5: Commit** `feat: transcript turn reader`.

---

### Task 4: Gate logic

**Files:**
- Create: `ES\gate.js`, `ES\test\gate.test.js`

**Interfaces:**
- Consumes: `parseSignals`, `formatSignals` (Task 2); `Turn` (Task 3).
- Produces:
  - `projectOf(filePath: string): string | null`: the nearest ancestor directory holding a project marker.
  - `isGatedFile(filePath: string): boolean`
  - `covers(cmd: {command, output}, projectDir: string, sessionCwd: string): boolean`
  - `parseDeclaration(text: string): { color: 'green'|'yellow'|'red', reason: string } | null`
  - `evaluate(turn: Turn, sessionCwd: string): GateResult`
  - `GateResult = { projects: { dir: string, verdict: 'green'|'red'|'unverified', files: string[], signals: Signal[] }[], declaration: { color: 'green'|'yellow'|'red', reason: string } | null, problem: 'missing-declaration'|'false-green'|null }`
  - `blockReason(result: GateResult, attempt: 1 | 2, sessionCwd: string): string`

- [ ] **Step 1: Write the failing tests.** Use temp folders `R\R.sln`, `R\Fx\Fx.csproj`, `R\Fx\Program.cs`, `R\Fx\README.md`, `R\Fx\q.sql`, `R\Other\Other.csproj`, with `sessionCwd = R`.
  - `projectOf('R\Fx\Program.cs') === 'R\Fx'`; `projectOf` of a file outside any marker → `null`
  - **(Review Focus)** `projectOf('r/fx/program.cs')` and `covers` with `C:/…/r/fx/` spellings normalise to the same project
  - `isGatedFile` is true for `.cs` and `Cargo.toml`, false for `.md`, `.sql`, `.json`
  - `covers`:
    - `dotnet build` with no cd and cwd R → true (R is an ancestor)
    - `dotnet build Other\Other.csproj` → false for Fx
    - `dotnet build R.sln` → true
    - `cd C:\elsewhere; dotnet build` → false
    - output containing `R\Fx\bin\Debug\Fx.dll` → true
  - `evaluate`:
    - no edits → `projects: []`, `problem: null`
    - edit `README.md` and `q.sql` only → `projects: []`
    - edit `Program.cs`, no build → verdict `unverified`, `problem: 'missing-declaration'`
    - edit → `dotnet build` ✔ → final `ECC-GATE🟢: built` → `green`, `problem: null`
    - **(Review Focus)** edit → build ✔ → edit again → `unverified`
    - edit → build ✔ → test ✘ → `red`; declared 🟢 → `problem: 'false-green'`; declared `ECC-GATE🔴: repro test` → `problem: null`
    - edit → `git push` ✔ only → `unverified` (cli doesn't count)
  - `parseDeclaration`:
    - `'x\nECC-GATE GREEN: a\nECC-GATE🔴: b'` → `{ color: 'red', reason: 'b' }`
    - `'ECC-GATE🟢|🟡|🔴: <reason>'` → `null` (quoted instruction text)
    - `'ECC-GATE🟡:'` → `null` (empty reason)
  - `blockReason(…, 1)` contains `Fx` and `ECC-GATE`; `blockReason(…, 2)` also contains `🟡` and `🔴`
- [ ] **Step 2: Run** `bun test test/gate.test.js` → FAIL.
- [ ] **Step 3: Implement `gate.js`.**
  - Normalise paths by lowercasing, converting `/` to `\`, and trimming the trailing separator.
  - `covers` uses the referenced path's directory, any `cd`/`Set-Location`/`Push-Location`/`-C`/`--project`/`--manifest-path` target, or the session cwd. It's true when that directory equals P, is inside P, or is an ancestor of P. It's also true when the output contains P's path.
  - Verdict uses only signals with `kind` `build` or `test` from covering commands with `order` greater than the project's last edit. Take the latest of each kind: any ✘ → red; else any ✔ → green; else unverified.
  - The reason lists up to 5 files per project and each project's formatted signals.
- [ ] **Step 4: Run** → PASS.
- [ ] **Step 5: Commit** `feat: gate evaluation and block reasons`.

---

### Task 5: Hook entry point, budget and agent context

**Files:**
- Create: `ES\ecc-signals.js`, `ES\context.md`, `ES\test\ecc-signals.test.js`

**Interfaces:**
- Consumes: Tasks 2–4; payload names from `probe\FINDINGS.md`. If `toolArgs` is a string, `JSON.parse` it.
- Produces the CLI `bun ecc-signals.js <mode>`. Each mode reads stdin JSON, prints exactly one JSON object, and exits 0:
  - `annotate`: postToolUse → `{ additionalContext: formatSignals(...) }`, or `{}` when there are no signals
  - `stop`: agentStop → `{ decision: 'block', reason }`, or `{}`
  - `subagent-stop`: subagentStop, with `response` as `finalText` → a block, or `{ modifiedResponse: response + '\n\n' + verified }`, or `{}` when the subagent ran no recognised commands. `verified` starts with `Verified signals (ECC):`.
  - `session-start` and `subagent-start` → `{ additionalContext: <context.md> }`
  - Budget keys:
    - main: `sessionId + ':' + turn.turnKey`
    - subagent: `sessionId + ':' + agentId`

    Counts are stored in `process.env.ECC_SIGNALS_STATE_DIR || os.tmpdir() + '/ecc-signals'`, one file per sha1(key). After 2 blocks → `{}`.

- [ ] **Step 1: Write `context.md`** in ≤ 1500 characters. It must cover:
  - what `[ECC signals]` lines mean;
  - build/test every changed project before finishing and keep the success output visible;
  - end the final message with exactly one `ECC-GATE🟢|🟡|🔴: <reason>` line whenever a project changed, even if green;
  - 🟢 only when every changed project shows ✔ after its last edit;
  - subagents follow the same rule, and their caller sees a `Verified signals (ECC):` block;
  - state ECC's requested facts up front before the first shell command, the first edit of each file, and destructive commands.
- [ ] **Step 2: Write the failing end-to-end tests.** Spawn `bun ecc-signals.js <mode>` with stdin and a temp `ECC_SIGNALS_STATE_DIR`:
  - annotate with a `dotnet-build-ok` payload → `additionalContext` starts with `[ECC signals] build ✔`
  - annotate `Get-ChildItem` exit 0 → `{}`; invalid stdin → `{}`, exit 0
  - stop on a transcript with an edited `Program.cs` and no build → 1st call: `decision: 'block'`; 2nd: block whose reason contains `🔴`; 3rd: `{}`
  - stop with a missing `transcriptPath` → `{}`
  - subagent-stop for an agent that edited and built ✔, with response `done\nECC-GATE🟢: built` → `modifiedResponse` starts with the response and contains `Verified signals (ECC):` and `build ✔`
  - session-start → `additionalContext` contains `ECC-GATE`
  - **(Review Focus)** stop on a 5 MB transcript (padding events before the turn) finishes in < 1000 ms
- [ ] **Step 3: Run** `bun test test/ecc-signals.test.js` → FAIL.
- [ ] **Step 4: Implement `ecc-signals.js`.** Wrap everything in try/catch that falls back to `{}`.
- [ ] **Step 5: Run** `bun test` (all files) → PASS.
- [ ] **Step 6: Commit** `feat: hook entry point, budget, agent context`.

---

### Task 6: Install and live verification

**Files:**
- Create: `ES\install.ps1`, `%USERPROFILE%\.copilot\hooks\ecc-signals.json` (generated)

**Interfaces:**
- Consumes: the CLI from Task 5.
- Produces: `pwsh -File install.ps1` installs, and `-Uninstall` removes the hook file.

- [ ] **Step 1: Write `install.ps1`.** It runs `bun test` in `ES\` and aborts on failure, then writes the hook file with these entries (`exec` = absolute bun path, `args` = [absolute `ecc-signals.js`, mode]):
  - `sessionStart` → `session-start`, `timeoutSec: 10`
  - `subagentStart` → `subagent-start`, 10
  - `postToolUse` with `"matcher": "powershell|bash"` → `annotate`, 10
  - `agentStop` → `stop`, 30
  - `subagentStop` → `subagent-stop`, 30
- [ ] **Step 2: Run** `pwsh -File install.ps1` → tests pass and the file is written.
- [ ] **Step 3: Run a throwaway chat** in a scratch `dotnet new console` project under `%TEMP%`. Instruct it to:
  1. build: an `[ECC signals]` line appears under the output;
  2. edit `Program.cs` and finish without building: blocked;
  3. introduce a compile error and claim 🟢: refused, then `ECC-GATE🔴: <reason>` accepted;
  4. green build with no `ECC-GATE` line: blocked once asking for it;
  5. edit only a `.md`: no gate;
  6. run an `ecc:build-error-resolver` subagent to fix the error: its report ends with `Verified signals (ECC):`.

  Expected: each outcome is reported. Check the runtime log for no `[rust:hooks]` errors from `ecc-signals`.
- [ ] **Step 4:** Delete the scratch project and archive the chat.
- [ ] **Step 5: Commit** `feat: installer`.

---

### Task 7: Hookify guide and example rule

**Files:**
- Create: `C:\Users\<user>\.copilot\local-marketplaces\docs\hookify-guide.md`, `C:\Users\<user>\.copilot\local-marketplaces\docs\hookify.block-prod-settings.local.md`

**Interfaces:**
- Consumes: ECC's `skills\hookify-rules\SKILL.md` (format) and `scripts\hooks\hookify-runtime.js`. Rules are discovered with `git ls-files` (line 339), so confirm whether a rule must be git-added before it loads.

- [ ] **Step 1: Write the example rule.** Fields: `name: block-prod-settings`, `enabled: true`, `event: file`, `action: block`, a condition with `file_path` `regex_match` `appsettings\.Production\.json$`, and a one-line message.
- [ ] **Step 2: Verify the rule locally in a scratch git repo.** Copy it into `.claude\`. Run the `pre:hookify-runtime` entry from ECC's `hooks.json` exactly as generated (`bun copilot-shim.js …`) with a Copilot-shaped `Edit` payload for `appsettings.Production.json`. Expected: a deny. Repeat once without `git add` to settle the discovery question.
- [ ] **Step 3: Write the guide** (≤ 1 page):
  - where rules live, and whether `git add` is needed (from step 2);
  - the fields, events (`bash`/`file`/`stop`/`prompt`) and `warn` vs `block`;
  - that on this setup the `bash` event sees PowerShell commands;
  - the example rule, plus one `bash` warn example.

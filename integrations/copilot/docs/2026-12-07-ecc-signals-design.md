# Tool-result signals for Copilot + ECC — design

Date: 2026-12-07
Status: approved 2026-12-07

## Intent

The user wants every piece of work to be *definitely* solved, backed by evidence the
tools themselves printed rather than by an agent saying "done". Today that evidence is
invisible or inconsistent:

- Copilot's runtime returns tool output in its own shape. ECC's Claude-oriented hooks and
  agents can't reliably read success, failure or warnings from it.
- The main agent and subagents (including ECC's `ecc:*` custom agents) report "done" on
  their own say-so; the caller has no verified summary of what built, passed or failed.

The fix is a **global translator**: one parser that turns raw command output (builds,
tests, benchmarks, other CLI tools) into one standard signal format — success, failure
and warning — then feeds those signals to every agent, to subagent reports, and to an
end-of-turn gate so "done" requires a green signal for what was changed.

## Goals

1. **Global.** Works in every project and every chat with no per-repo setup. Covers the
   main agent and all subagents, including ECC's custom agents (`ecc:build-error-resolver`,
   `ecc:tdd-guide`, …).
2. **Annotate tool results.** After a shell command, attach one standard line under its
   output that the model sees, covering three outcomes:
   - success ✔ (e.g. `Build succeeded`, `0 Error(s)`, `test result: ok`, `Passed!`)
   - failure ✘ (compile errors, failing tests, non-zero exit)
   - warning ⚠ (build warning counts, skipped/ignored tests, deprecations, benchmark
     regressions)

   Example: `[ECC signals] build ✔ MyApp (dotnet, 3 warnings ⚠) · tests ✘ 2 failed, 126 passed · bench ▲ Parse −12% time`
3. **End-of-turn gate (main agent).** When a turn changed a project, the agent's final
   message must end with a status line, even when everything is green:
   `ECC-GATE<COLOR>: <reason>`, where COLOR is 🟢 (green), 🟡 (yellow) or 🔴 (red).
   The gate blocks the turn end, sending the agent back with the changed files, projects
   and latest ✘/⚠ summary, when:
   - the line is missing, or
   - it claims 🟢 but a changed project has no ✔ after its last edit, or has a later ✘.

   A 🟡 or 🔴 line with a reason is the legitimate way to finish without green (failures
   that were already there, an intentional red test, nothing able to verify the project).
4. **Subagent reports.** Before a subagent's answer returns to its caller, append a
   "Verified signals" block computed from that subagent's own commands (✔/✘/⚠ per
   project). The same gate and `ECC-GATE` line apply to subagents that changed a project.
5. **Agent awareness.** At chat start and at subagent start, tell agents how the signals
   and gates work: build/test changed projects before finishing, quote the signal lines,
   and end with the `ECC-GATE<COLOR>: <reason>` line whenever a project changed. Also
   mention ECC's existing fact-forcing gates (state facts before the first command/edit
   and before destructive commands).
6. **Hookify how-to.** A short guide to writing per-repo hookify rules, plus one example
   rule.

## Non-goals

- Running builds or tests itself. The gate only reads what the agent ran.
- Judging benchmark gains from a single run. Only tool-reported comparisons count
  (criterion "Performance has improved/regressed", BenchmarkDotNet with a baseline/ratio,
  hyperfine "× faster than", benchstat deltas).
- Rewriting the main agent's final message (the runtime only allows rewriting subagent
  responses). The main agent is covered by the gate plus instructions.
- Changing ECC's own hook scripts.
- Copilot cloud agent support.

## Anti-goals (failure even if it "works")

- **False ✔.** Exit code 0 with failing tests or errors in the output must not read as
  success. Failure markers win over success markers; a non-zero exit is always ✘.
- **Loops or nagging.** The gate must not block non-code work (notes, docs, scratch files)
  or block repeatedly: at most 2 forced continuations per turn, then let the turn end with
  the outstanding signals reported.
- **Noise.** Don't annotate ordinary commands (`Get-ChildItem`, `git status`) that carry no
  build/test/bench meaning and exit 0.
- **Fragility.** Any internal error fails open (no output, exit 0). It must never deny or
  block because of its own bug.
- **Slowness.** Annotation stays well under ~100 ms per shell command; gates read the
  transcript efficiently even when it is several MB.

## Constraints and facts (verified in this environment)

- Runtime: VS Code's bundled Copilot runtime 1.0.116 (`copilot-runtime.exe`), Windows,
  shell tool is `powershell`. Bun 1.4.4 is installed; Node is not.
- Hook contract: https://docs.github.com/en/copilot/reference/hooks-reference
  - `postToolUse` output `additionalContext` is appended after the tool output for the
    model; multiple hooks' contexts are joined and capped at 10 KB.
  - `agentStop` input: `sessionId`, `cwd`, `transcriptPath`, `stop_hook_active`; output
    `decision: "block"` + `reason` forces another turn with `reason` as the prompt. The
    runtime ends the turn anyway after 8 consecutive blocks.
  - `subagentStop` input: `agentId`, `agentName`, `agentType`, `transcriptPath`,
    `response` (full final text); output `decision`/`reason` and `modifiedResponse`
    (replaces the text returned to the parent). Fires for custom agents and built-in
    YAML agents, not for `general-purpose`.
  - `sessionStart` and `subagentStart` output `additionalContext` is injected into the
    session / prepended to the subagent's prompt.
  - Command hooks support `exec` + `args` (no shell). Starting PowerShell per hook costs
    ~176 ms; Bun directly ~15 ms. Already proven working for ECC's hooks.
- Transcript (`transcriptPath`) is the session's `events.jsonl` (3.4 MB in this chat):
  - `user.message` marks the start of a turn (ask_user answers are tool calls, not turn
    boundaries).
  - `tool.execution_start`: `data.toolCallId`, `data.toolName` (`powershell`, `edit`,
    `create`, …), `data.arguments` (`command`; `path` for edit/create).
  - `tool.execution_complete`: `data.toolCallId`, `data.success`, `data.result.content`.
    Shell output ends with `<shellId: N completed with exit code X>`.
  - Subagent events carry a top-level `agentId`, matching `subagentStop`'s `agentId`.
  - `assistant.message`: `data.content` holds the message text (empty for pure
    tool-request messages). Main-agent messages have no `agentId`; subagent messages do.
    The turn's final main-agent text is the last non-empty one without `agentId`.
  - `subagent.started`: `agentId` plus `data.agentName`/`data.agentType`
    (e.g. `explore`, `general-purpose`, `ecc:tdd-guide`).
- Plugin hooks run with the plugin folder as process cwd; the session's folder is the
  payload `cwd`.
- Existing setup to build on: `ecc-bun-patch.ps1` and `ecc-copilot-shim.js` in
  `C:\Users\<user>\.copilot\local-marketplaces\`. The patch script is re-run after ECC
  updates.

## Decided by the user

- The gate watches for signals in what the agent ran ("watch for any success log of the
  projects/solutions done"); it does not run builds.
- Translate builds, tests, benchmark gains and command-line indicators, including
  **failures and warnings**, not just success.
- Global: every project, all agents including those created for and by ECC; signals feed
  both subagent reports and the main agent's messages.
- Hookify: guide + example.
- **Finishing declaration:** `ECC-GATE<COLOR>: <reason>` in the final message, required
  whenever a project changed, *even if green*. A non-green color with a reason lets the
  agent finish without green; there is no baseline comparison of pre-existing failures.
- Design documents live in `C:\Users\<user>\.copilot\local-marketplaces\docs`.

## Calls made by the designer (user may override)

1. **Where it lives:** a user-level hook file `%USERPROFILE%\.copilot\hooks\ecc-signals.json`
   in Copilot's native camelCase format, with documented inputs/outputs. Independent of
   ECC's files, so ECC updates don't touch it. Fallback if this runtime ignores user-level
   hook files: the patch script adds the same entries to ECC's `hooks.json`.
2. **One script, one parser:** `ecc-signals.js` with modes `annotate`, `stop`,
   `subagent-stop`, `session-start`, `subagent-start`, sharing a single parser so the
   annotation and the gates always agree. Installed next to the patch script.
3. **Project mapping:** an edited file belongs to its nearest ancestor folder containing
   `*.sln`, `*.slnx`, `*.csproj`, `*.fsproj`, `*.vcxproj`, `Cargo.toml`, `package.json`,
   `CMakeLists.txt`, `go.mod`, `pyproject.toml`, `setup.py` or `build.zig`. Files with
   doc/media extensions (`.md`, `.txt`, `.rst`, images) and files outside any project
   don't trigger the gate. A solution file in an ancestor also counts as covering the
   project.
4. **Which signal covers which project:** a command's signal covers a project if the
   command references the project/solution path or a folder inside it, changes directory
   into it (`cd`/`Set-Location`/`-C`/`--project`/`--manifest-path`), its output names it
   (e.g. dotnet `MyApp -> …\bin\…`, cargo `Compiling myapp`), or the session folder is
   inside the project and the command doesn't change directory.
5. **Gate verdict per changed project:** only build and test signals count for the gate;
   git/gh/docker/other CLI signals and plain non-zero exits are annotation-only. After the
   project's last edit, take the latest covering build signal and the latest covering test
   signal: any ✘ → not green; at least one ✔ and no ✘ → green (a build ✔ alone is enough:
   "any success log"); none → not verified. ⚠ never makes it non-green but is listed.
   Benchmarks never affect the verdict.
6. **Declaration check:** the final message's `ECC-GATE` line is matched by
   `ECC-GATE\s*(🟢|🟡|🔴|GREEN|YELLOW|RED)\s*:\s*(.+)` (emoji is the canonical form; the
   words are accepted). Missing line → block. 🟢 while any changed project is not green →
   block, citing the signals. 🟡/🔴 with a non-empty reason → allow. No project changed
   this turn → no line required.
7. **Block budget:** at most 2 blocks per turn (main agent) and per subagent run, counted in
   a small state file keyed by session + agent. The second block's reason tells the agent
   to either fix it or end with a 🟡/🔴 line naming the outstanding ✘/⚠, so unresolved
   signals end up in the message the user reads. After that, allow.
8. **What counts as changing a project:** only the `edit`, `create` and `apply_patch` tools
   (paths taken from their arguments / patch headers). Files changed from the shell
   (formatters, `dotnet new`, `cargo add`, `Set-Content`, generators) are not tracked; a
   known ceiling, upgradeable later with a `git status` snapshot. Only source and project
   files count (allowlist): `.cs .fs .vb .razor .xaml .csproj .fsproj .props .targets .sln
   .slnx .rs Cargo.toml .ts .tsx .js .jsx .mjs .cjs .vue .svelte package.json .py .go
   go.mod .c .cc .cpp .h .hpp CMakeLists.txt .zig`. Notes, docs, SQL scripts, JSON/YAML
   config and media don't trigger the gate.
9. **Attribution:** the main gate checks edits made by the main agent and by
   `general-purpose` subagents (which have no `subagentStop` of their own), and accepts
   signals from any agent in the turn (builds are often delegated to a `task` agent).
   A subagent's gate checks only that subagent's own edits and signals. Subagents still
   running in the background when the main turn ends are ignored by the main gate.
10. **Subagent gate scope:** all subagents that emit `subagentStop`. Read-only agents
    (explore, research) never edit, so they never block; they still get the Verified
    block if they ran recognized commands.
11. **Annotation trigger:** only recognized build/test/bench/CLI commands, or any
    non-zero exit. Ordinary successful commands get no line.
12. **Recognized tools (initial table, one line per tool so additions are trivial):**
    dotnet build/test/publish/pack, msbuild, cargo build/check/test/bench/clippy, tsc,
    npm/pnpm/yarn/bun run build/test, bun test, jest/vitest, pytest, go build/test,
    cmake --build, ctest, zig build/test, git push/commit, gh pr create, docker build/push.
13. **Signal line prefix:** `[ECC signals]`.
14. **Hookify example:** a sample rule file in the docs folder to copy into a repo's
    `.claude/` folder (no repo is set up for this work).

## Left to the builder

- Exact regexes per tool and their failure/warning markers.
- Internal structure of the parser and the state file location.
- How to read `events.jsonl` efficiently (e.g. scan backwards to the last `user.message`).
- Wording of the session/subagent start context and block reasons (short and concrete).

## Verification

- **Parser check:** one runnable fixture file with real outputs: dotnet build success /
  errors / warnings, dotnet test pass/fail, cargo test, cargo bench (criterion improved and
  regressed), bun test, pytest, tsc errors, a command with exit 0 but failing tests.
- **Live, throwaway chat in a scratch project:**
  1. Build output shows the `[ECC signals]` line under it.
  2. Edit a source file and try to finish without building → blocked; build and end with
     `ECC-GATE🟢: …` → turn ends.
  3. Introduce a compile error → block reason carries the ✘ summary; claiming 🟢 is
     refused; ending with `ECC-GATE🔴: <reason>` is accepted.
  4. Green build but no `ECC-GATE` line → blocked once asking for the line.
  5. Editing only a `.md` file → no gate.
  6. An `ecc:*` subagent that edits and builds → its report ends with a Verified block.
- **First things to verify:** that this runtime loads the user-level hook file, shows
  `additionalContext` under the tool output, and has written the final `assistant.message`
  to the transcript by the time `agentStop` fires.

## Risks

- User-level hook files may not be loaded by this runtime build → fallback in call 1.
- Tool output formats vary by version and locale. Windows here is in Spanish (PowerShell
  errors print in Spanish), so `dotnet` may print `Compilación correcta.` instead of
  `Build succeeded.`. The parser should match on structure (error/warning codes, counts,
  exit codes) where possible and include known localized markers.
- The main agent's final text can't be rewritten; it depends on the gate and instructions.
- If the final `assistant.message` isn't in the transcript yet when `agentStop` fires, the
  declaration check can't read it; fallback: accept the declaration from the previous
  message or skip the declaration check (signals check still runs).
- Shell-made changes bypass the gate (call 8).

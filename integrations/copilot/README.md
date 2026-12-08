# ECC for GitHub Copilot (Bun)

Makes ECC's hooks work in the GitHub Copilot runtime, on [Bun](https://bun.sh) instead of Node. It also adds **ECC signals**: build, test, benchmark and CLI results translated into one standard line every agent sees, plus an end-of-turn gate that asks for evidence before an agent says "done".

Tested on Windows 11 with the Copilot runtime 1.0.116 bundled in VS Code, PowerShell 7 and Bun 1.4.4.

## What's here

| Path | What it does |
|---|---|
| `bun-patch/ecc-bun-patch.ps1` | Rewrites ECC's `hooks/hooks.json` so each hook runs `bun` directly (no PowerShell per hook), through the shim. Re-run after every ECC update. `-Revert` restores ECC's Node hooks. |
| `bun-patch/ecc-copilot-shim.js` | Translates Copilot hook input into what ECC's scripts expect: `path/old_str/new_str/file_text` → `file_path/old_string/new_string/content`, tool output → `tool_output`, and Windows shell commands → `PowerShell` so ECC's PowerShell safety rules apply. |
| `ecc-signals/` | User-level Copilot hooks (Bun, no dependencies): annotate command results, gate turn ends and subagent reports, inject agent context. `bun test` runs 86 tests. |
| `docs/` | Design, implementation plan, and a hookify guide with an example rule. |

## Install

1. Install ECC as a Copilot plugin from a local folder, for example a checkout of this repo:

   ```powershell
   copilot plugin marketplace add <path-to-ECC>
   copilot plugin install ecc@ecc
   ```

   The runtime loads ECC's hooks from that marketplace folder, which it exposes to hooks as `CLAUDE_PLUGIN_ROOT`.

2. Make ECC's hooks run on Bun. Without this, a machine with no Node blocks every tool call, because Copilot denies a tool call when its pre-tool hook fails:

   ```powershell
   pwsh -File integrations/copilot/bun-patch/ecc-bun-patch.ps1 -Root <path-to-ECC>
   ```

   The default `-Root` is `%USERPROFILE%\.copilot\local-marketplaces\ecc`.

3. Install ECC signals for every project and chat. This runs the tests, then writes `%USERPROFILE%\.copilot\hooks\ecc-signals.json`:

   ```powershell
   pwsh -File integrations/copilot/ecc-signals/install.ps1
   ```

New chats pick up the changes; chats that are already open don't.

## What agents see

- After a build or test: `[ECC signals] build ✔ MyApp (dotnet, 1 warning ⚠) · tests ✘ 2 failed, 10 passed (dotnet)`.
- When a turn changed source or project files, the final message must end with `ECC-GATE🟢: <reason>`, `ECC-GATE🟡: <reason>` or `ECC-GATE🔴: <reason>`. 🟢 needs a ✔ build or test after the last edit. The gate sends the agent back at most twice per turn.
- Subagent reports get a `Verified signals (ECC):` block built from the subagent's own commands.

## Uninstall

- ECC signals: `pwsh -File integrations/copilot/ecc-signals/install.ps1 -Uninstall`.
- ECC hooks: rename `<path-to-ECC>\hooks\hooks.json`. Use `-Revert` only if Node is installed.

## Known limits

- Files changed through shell commands, rather than the edit/create tools, aren't gated.
- Benchmark trends come from criterion only.
- Long commands finished through `read_powershell` count for the gate but get no annotation line.
- Some ECC hooks depend on Claude-only features (transcript format, macOS/WSL notifications) and do nothing here.
- The ECC version this was built against has hooks that slow every tool call by about 0.4 s and add about 1 s at the end of each turn.

See [docs/2026-12-07-ecc-signals-design.md](docs/2026-12-07-ecc-signals-design.md) for the design and [docs/hookify-guide.md](docs/hookify-guide.md) for writing your own rules.

## ECC signals and gates (active in this session)

- After builds, tests, benchmarks and some CLI commands you'll see a line like `[ECC signals] build ✔ MyApp (dotnet) · tests ✘ 2 failed, 10 passed (dotnet)`: ✔ success, ✘ failure, ⚠ warning, ▲/▼ benchmark gain/regression.
- Before you finish a turn in which you edited source or project files, build or test every changed project and keep the success output visible.
- Whenever a project changed, end your final message with exactly one line `ECC-GATE🟢: <reason>`, `ECC-GATE🟡: <reason>` or `ECC-GATE🔴: <reason>`, even when everything is green. Use 🟢 only if every changed project shows ✔ after its last edit; otherwise use 🟡 or 🔴 and say what is still failing or unverified (for example pre-existing failures or an intentional red test).
- An end-of-turn gate checks this and sends you back if the line is missing or a 🟢 isn't backed by signals.
- Subagents: the same rule applies to your final report; your caller also receives a `Verified signals (ECC):` block built from your own commands.
- ECC's fact-forcing gate: before your first shell command, your first edit of each file, and any destructive command, state the facts it asks for up front (the request in one sentence, what the command or edit does, and for destructive commands the targets and a rollback).

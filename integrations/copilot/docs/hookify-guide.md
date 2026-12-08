# Hookify rules: a quick guide

Hookify lets you add your own guardrails to a repo without writing code. Each rule is a small markdown file that ECC checks before a shell command or file edit, when you send a prompt, or when the agent finishes a turn. A rule either **warns** (the agent sees your message and carries on) or **blocks** (the action is denied with your message).

## Where rules live

- In the repo, at `.claude/hookify.<rule-name>.local.md`.
- **Keep them out of git.** ECC ignores rules that are committed (tracked), unless `ECC_HOOKIFY_ALLOW_TRACKED=1` is set. This stops a cloned repo from slipping rules into your session. Add `.claude/hookify.*.local.md` to `.gitignore`.
- Verified on this setup: an untracked rule blocked the edit; the same rule once committed was skipped with `tracked local rules require explicit approval via ECC_HOOKIFY_ALLOW_TRACKED=1`.
- Rules take effect immediately; no restart needed.

## Format

```markdown
---
name: warn-force-push          # unique, kebab-case: warn-*, block-*, require-*
enabled: true                  # false turns it off without deleting it
event: bash                    # bash | file | prompt | stop | all
action: warn                   # warn (default) or block
pattern: git\s+push\s+.*(--force|-f)\b   # regex; or use conditions (below)
---

Message the agent sees when the rule matches.
```

| Event | Fires on | Fields for `conditions` |
|---|---|---|
| `bash` | shell commands. **On this machine that means PowerShell**, so write patterns for the commands the agent actually runs (`Remove-Item`, `git`, `dotnet`…) | `command` |
| `file` | edit/create of a file | `file_path`, `new_text`, `old_text`, `content` |
| `prompt` | your message to the agent | `user_prompt` |
| `stop` | the agent finishing a turn (`pattern: .*` = always) | — |

Use `conditions` instead of `pattern` when you need several checks. All of them must match. Operators: `regex_match`, `contains`, `equals`, `not_contains`, `starts_with`, `ends_with`.

## Examples (both verified here)

**Block** edits to production settings. Copy [hookify.block-prod-settings.local.md](./hookify.block-prod-settings.local.md) into a repo's `.claude/` folder:

```markdown
---
name: block-prod-settings
enabled: true
event: file
action: block
conditions:
  - field: file_path
    operator: regex_match
    pattern: appsettings\.Production\.json$
---

Don't edit production settings from an agent session. Change `appsettings.Development.json` or ask the user to make this change.
```

**Warn** on force pushes (PowerShell or not, the command text is the same):

```markdown
---
name: warn-force-push
enabled: true
event: bash
action: warn
pattern: git\s+push\s+.*(--force|-f)\b
---

Force-pushing rewrites shared history. Prefer --force-with-lease and name the branch.
```

## Tips

- Escape regex dots: `\.env$`, not `.env$`.
- ECC wraps your message as untrusted data before showing it to the agent. Write it as guidance, not commands.
- ECC's own `hookify-rules` skill has more examples: ask the agent "write a hookify rule that …".

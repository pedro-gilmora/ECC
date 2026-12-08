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

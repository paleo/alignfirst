---
"alignfirst": minor
---

Added `alignfirst feedback`: the assistants record what surprised them in AlignFirst, in a project's setup or on the machine, and a new report on a known entry counts instead of repeating it. `feedback list` shows the entries, `feedback mark-escalated` records the issue that carries them, and `feedback dismiss` closes those that will not be fixed. `alignfirst doctor` prints the number of pending entries. `feedback add` requires the project of the report in `--project`, and a dispatcher escalates only the entries first recorded for the project where it starts. These commands need Node.js 22.13 or later, or Bun.

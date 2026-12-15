---
"alignfirst": minor
---

Added `alignfirst skills install|update|remove`, which manage the AlignFirst skills without `npx skills`: `install --with-skills` adds the default skills, `update` refreshes them, `uninstall` removes them and `doctor` checks them; while `npx skills` tracks them, the CLI leaves them unchanged and prints the commands that hand them over, and `manageSkills: false` in `~/.alignfirst/settings.json` keeps another skill manager.

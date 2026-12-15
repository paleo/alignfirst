---
"alignfirst": minor
---

Added `alignfirst skills install|update|remove`, which manage the AlignFirst skills without `npx skills`: `install --with-skills` adds the default skills, `update` refreshes them, `uninstall` removes them and `doctor` checks them; `skills install` takes them over from `npx skills`, and `manageSkills: false` in `~/.alignfirst/settings.json` keeps another skill manager.

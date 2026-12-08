---
"alignfirst": minor
"@alignfirst/workspace": minor
---

Added an optional maximum duration for dev servers, configured per project with `devServer.maxDurationMinutes` in `alignfirst.json` or machine-wide with `devServer.defaultMaxDurationMinutes` in `~/.alignfirst/settings.json`, stopping each run automatically at its deadline as `dev down` would.

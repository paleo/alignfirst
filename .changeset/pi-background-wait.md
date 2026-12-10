---
"@alignfirst/pi-background": minor
---

Added the `wait` action, which blocks until background jobs end, a status line counting running jobs, and a readable display of tool results and completion notices. A job that ends during a run now keeps its notice until the run settles, so `wait` collects it without an extra turn. Requires Pi 1.8.0 or later.

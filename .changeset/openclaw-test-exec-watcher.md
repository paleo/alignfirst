---
"@alignfirst/openclaw-test": patch
---

The exec watcher answers an unparsable request under the ID of its file, so the runner gets the error at once instead of timing out, and its startup sweep also removes stale `.req.json.tmp` files.

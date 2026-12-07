#!/usr/bin/env node
// The final aligndev release: whatever the arguments, it prints the upgrade notice and fails.
process.stderr.write(
  "aligndev is replaced by the alignfirst CLI and the alassistant skill.\n" +
    "Run `npx -y alignfirst setup` (or `bunx --bun alignfirst setup` with Bun), understand the output, " +
    "then ask your user for confirmation before upgrading your setup.\n",
);
process.exitCode = 1;

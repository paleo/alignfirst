#!/usr/bin/env node
import { runCli } from "@alignfirst/docmap/node-version";

// A dynamic import: a CLI that fails to load on an old Node.js still gets the hint.
process.exit(
  await runCli(new URL("../package.json", import.meta.url), async () => {
    const { main } = await import("../dist/cli.js");
    return main();
  }),
);

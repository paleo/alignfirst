#!/usr/bin/env node
import { runCli } from "@alignfirst/docmap/node-version";

// A reader that closes early raises EPIPE on the process's streams, and a closed terminal EIO.
// Unhandled, they would crash the CLI: a command that must know reads the failure from its write.
for (const stream of [process.stdout, process.stderr]) {
  stream.on("error", (error) => {
    if (error.code !== "EPIPE" && !(error.code === "EIO" && stream.isTTY)) throw error;
  });
}

// A dynamic import: a CLI that fails to load on an old Node.js still gets the hint.
process.exit(
  await runCli(new URL("../package.json", import.meta.url), async () => {
    const { main } = await import("../dist/cli.js");
    return main();
  }),
);

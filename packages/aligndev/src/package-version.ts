import { unsupportedNodeHint } from "@alignfirst/docmap/node-version";
import { readFileSync } from "node:fs";

const PACKAGE_JSON = new URL("../package.json", import.meta.url);

export function readPackageVersion(): string {
  const pkg = JSON.parse(readFileSync(PACKAGE_JSON, "utf8")) as {
    version?: string;
  };
  if (pkg.version === undefined) throw new Error("aligndev: package.json is missing 'version'");
  return pkg.version;
}

// The line that guides a user whose Node.js is below the package's `engines` minimum.
export function nodeVersionHint(): string | undefined {
  return unsupportedNodeHint(PACKAGE_JSON);
}

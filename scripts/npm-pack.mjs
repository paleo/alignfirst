export function readPackedFilename(packed) {
  const { filename } = packedPackage(packed);
  if (typeof filename !== "string") throw new Error("npm pack returned no filename");
  return filename;
}

/** The paths of the tarball, relative to the package root. */
export function readPackedPaths(packed) {
  const { files } = packedPackage(packed);
  if (!Array.isArray(files) || files.some(({ path }) => typeof path !== "string"))
    throw new Error("npm pack returned no file list");
  return files.map(({ path }) => path);
}

function packedPackage(packed) {
  // npm 11 returns an array; npm 12 returns an object keyed by package name.
  const [first] = Array.isArray(packed) ? packed : Object.values(packed ?? {});
  return first ?? {};
}

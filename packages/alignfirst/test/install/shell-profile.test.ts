import { rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { pathSetupOf } from "../../src/install/shell-profile.js";
import { makeTempDir } from "../helpers.js";

let home: string;

beforeEach(() => {
  home = makeTempDir("alignfirst-shell-profile-");
});

afterEach(() => rmSync(home, { recursive: true, force: true }));

describe("shell profile", () => {
  // A terminal on Linux opens a non-login bash, which reads only ~/.bashrc, even when it is absent.
  it.each<{ shell?: string; zdotdir?: string; xdgConfig?: string; profile: string }>([
    { shell: "/bin/zsh", profile: ".zshrc" },
    { shell: "/bin/zsh", zdotdir: "zdot", profile: "zdot/.zshrc" },
    { shell: "/bin/bash", profile: ".bashrc" },
    { shell: "/usr/bin/fish", profile: ".config/fish/config.fish" },
    { shell: "/usr/bin/fish", xdgConfig: "xdg", profile: "xdg/fish/config.fish" },
    { shell: "/bin/dash", profile: ".profile" },
    { profile: ".profile" },
  ])("follows $shell, ZDOTDIR $zdotdir, XDG_CONFIG_HOME $xdgConfig", (example) => {
    const inHome = (name: string | undefined) =>
      name === undefined ? undefined : join(home, name);
    const env = {
      SHELL: example.shell,
      ZDOTDIR: inHome(example.zdotdir),
      XDG_CONFIG_HOME: inHome(example.xdgConfig),
    };
    const setup = pathSetupOf(join(home, ".local", "bin"), home, env, "linux");
    expect(setup.profile).toBe(join(home, example.profile));
  });

  // A login shell reads only the first existing file: writing to another one would be ignored, and
  // creating ~/.bash_profile would hide the existing one.
  it.each([
    { existing: [".bashrc"], profile: ".bash_profile" },
    { existing: [".bashrc", ".profile"], profile: ".profile" },
    { existing: [".bash_login", ".profile"], profile: ".bash_login" },
    { existing: [".bash_profile", ".bash_login", ".profile"], profile: ".bash_profile" },
  ])("takes $profile for bash on macOS beside $existing", ({ existing, profile }) => {
    for (const name of existing) writeFileSync(join(home, name), "");
    const setup = pathSetupOf(join(home, ".local", "bin"), home, { SHELL: "/bin/bash" }, "darwin");
    expect(setup.profile).toBe(join(home, profile));
  });
});

describe("PATH line", () => {
  it("names ~/.local/bin through $HOME", () => {
    const setup = pathSetupOf(join(home, ".local", "bin"), home, { SHELL: "/bin/zsh" }, "linux");
    expect(setup.line).toBe('export PATH="$HOME/.local/bin:$PATH"');
  });

  // Without --move, fish_add_path leaves a directory already on PATH behind a shadowing binary.
  it("moves the directory first under fish", () => {
    const setup = pathSetupOf(
      join(home, ".local", "bin"),
      home,
      { SHELL: "/usr/bin/fish" },
      "linux",
    );
    expect(setup.line).toBe('fish_add_path --path --move "$HOME/.local/bin"');
  });

  it("keeps a directory outside the home absolute", () => {
    const setup = pathSetupOf("/opt/homebrew/bin", home, { SHELL: "/bin/zsh" }, "linux");
    expect(setup.line).toBe('export PATH="/opt/homebrew/bin:$PATH"');
  });
});

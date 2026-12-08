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
  it.each<{ shell?: string; zdotdir?: string; profile: string }>([
    { shell: "/bin/zsh", profile: ".zshrc" },
    { shell: "/bin/zsh", zdotdir: "zdot", profile: "zdot/.zshrc" },
    { shell: "/bin/bash", profile: ".profile" },
    { shell: "/usr/bin/fish", profile: ".config/fish/config.fish" },
    { shell: "/bin/dash", profile: ".profile" },
    { profile: ".profile" },
  ])("follows $shell, ZDOTDIR $zdotdir", ({ shell, zdotdir, profile }) => {
    const env = { SHELL: shell, ZDOTDIR: zdotdir === undefined ? undefined : join(home, zdotdir) };
    const setup = pathSetupOf(join(home, ".local", "bin"), home, env);
    expect(setup.profile).toBe(join(home, profile));
  });

  it("takes ~/.bashrc for bash when it exists", () => {
    writeFileSync(join(home, ".bashrc"), "");
    const setup = pathSetupOf(join(home, ".local", "bin"), home, { SHELL: "/bin/bash" });
    expect(setup.profile).toBe(join(home, ".bashrc"));
  });
});

describe("PATH line", () => {
  it("names ~/.local/bin through $HOME", () => {
    const setup = pathSetupOf(join(home, ".local", "bin"), home, { SHELL: "/bin/zsh" });
    expect(setup.line).toBe('export PATH="$HOME/.local/bin:$PATH"');
  });

  it("uses fish_add_path under fish", () => {
    const setup = pathSetupOf(join(home, ".local", "bin"), home, { SHELL: "/usr/bin/fish" });
    expect(setup.line).toBe('fish_add_path "$HOME/.local/bin"');
  });

  it("keeps a directory outside the home absolute", () => {
    const setup = pathSetupOf("/opt/homebrew/bin", home, { SHELL: "/bin/zsh" });
    expect(setup.line).toBe('export PATH="/opt/homebrew/bin:$PATH"');
  });
});

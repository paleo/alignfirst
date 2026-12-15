import { describe, expect, it } from "vitest";

import {
  type ReleaseResolution,
  type ResolutionInput,
  resolveRelease,
  shouldStartUpdate,
} from "../../src/install/release-resolution.js";

const DAY = 24 * 60 * 60 * 1000;
const NOW = 100 * DAY;
const RUNNING = "1.0.0";
const PREVIEW = "2.1.0-preview.0";
const RUNNER_CALL: ResolutionInput = {
  runningVersion: RUNNING,
  installed: false,
  runnerLaunch: true,
  respawned: false,
  preferInstalled: true,
  defaultVersion: "2.0.0",
};
const INSTALLED_CALL: ResolutionInput = {
  runningVersion: RUNNING,
  installed: true,
  runnerLaunch: false,
  respawned: false,
  preferInstalled: true,
  defaultVersion: RUNNING,
};

describe("release resolution", () => {
  it.each<[string, ResolutionInput, ReleaseResolution]>([
    [
      "a direct launch outside the store stays on the running release",
      { ...RUNNER_CALL, runnerLaunch: false },
      { storeMode: false, redirected: false, target: RUNNING, handover: false },
    ],
    [
      "a runner call without preferInstalled is not redirected",
      { ...RUNNER_CALL, preferInstalled: false },
      { storeMode: false, redirected: false, target: RUNNING, handover: false },
    ],
    [
      "a runner call without a default release is not redirected",
      { ...RUNNER_CALL, defaultVersion: undefined },
      { storeMode: false, redirected: false, target: RUNNING, handover: false },
    ],
    [
      "a runner call of a prerelease is not redirected",
      { ...RUNNER_CALL, runningVersion: "2.1.0-preview.0" },
      { storeMode: false, redirected: false, target: "2.1.0-preview.0", handover: false },
    ],
    [
      "a redirected call runs the default release",
      RUNNER_CALL,
      { storeMode: true, redirected: true, target: "2.0.0", handover: true },
    ],
    [
      "a redirected call hands over even to its own version, to drop the runner variables",
      { ...RUNNER_CALL, defaultVersion: RUNNING },
      { storeMode: true, redirected: true, target: RUNNING, handover: true },
    ],
    [
      "the project pin wins over the machine pin and the default",
      { ...RUNNER_CALL, projectPin: "1.5.0", machinePin: "1.6.0" },
      { storeMode: true, redirected: true, target: "1.5.0", handover: true },
    ],
    [
      "the machine pin wins over the default",
      { ...RUNNER_CALL, machinePin: "1.6.0" },
      { storeMode: true, redirected: true, target: "1.6.0", handover: true },
    ],
    [
      "an installed release runs itself without a pin",
      INSTALLED_CALL,
      { storeMode: true, redirected: false, target: RUNNING, handover: false },
    ],
    [
      "an installed release launched through a runner is redirected to the default",
      { ...INSTALLED_CALL, runnerLaunch: true, defaultVersion: "2.0.0" },
      { storeMode: true, redirected: true, target: "2.0.0", handover: true },
    ],
    [
      "an installed release launched through a runner hands over to itself, to drop the runner variables",
      { ...INSTALLED_CALL, runnerLaunch: true },
      { storeMode: true, redirected: true, target: RUNNING, handover: true },
    ],
    [
      "an installed prerelease launched through a runner is redirected",
      { ...INSTALLED_CALL, runningVersion: PREVIEW, runnerLaunch: true, defaultVersion: PREVIEW },
      { storeMode: true, redirected: true, target: PREVIEW, handover: true },
    ],
    [
      "an installed release launched through a runner without preferInstalled is not redirected",
      { ...INSTALLED_CALL, runnerLaunch: true, preferInstalled: false },
      { storeMode: true, redirected: false, target: RUNNING, handover: false },
    ],
    [
      "an installed release launched through a runner hands over to a pinned one",
      { ...INSTALLED_CALL, runnerLaunch: true, machinePin: "0.9.0" },
      { storeMode: true, redirected: true, target: "0.9.0", handover: true },
    ],
    [
      "an installed release hands over to a pinned one",
      { ...INSTALLED_CALL, machinePin: "0.9.0" },
      { storeMode: true, redirected: false, target: "0.9.0", handover: true },
    ],
    [
      "a workspace respawn stays on the release that the parent started, despite the pins",
      { ...INSTALLED_CALL, respawned: true, projectPin: "0.9.0", machinePin: "0.8.0" },
      { storeMode: true, redirected: false, target: RUNNING, handover: false },
    ],
    [
      "a workspace respawn under a package runner stays on the running release",
      { ...RUNNER_CALL, respawned: true },
      { storeMode: false, redirected: false, target: RUNNING, handover: false },
    ],
  ])("%s", (_, input, expected) => {
    expect(resolveRelease(input)).toEqual(expected);
  });
});

describe("background update schedule", () => {
  const due = { autoUpdate: true, lastCheck: NOW - 25 * 60 * 60 * 1000, now: NOW, command: "sync" };

  it.each([
    ["starts once the last check is a day old", due, true],
    ["starts when no check ever ran", { ...due, lastCheck: undefined }, true],
    [
      "waits for a day after the last check",
      { ...due, lastCheck: NOW - 23 * 60 * 60 * 1000 },
      false,
    ],
    ["never starts without autoUpdate", { ...due, autoUpdate: false }, false],
    ["never starts under a machine pin", { ...due, machinePin: "1.2.3" }, false],
    ["never starts from update itself", { ...due, command: "update" }, false],
    ["never starts from the skills commands", { ...due, command: "skills" }, false],
  ])("%s", (_, schedule, expected) => {
    expect(shouldStartUpdate(schedule)).toBe(expected);
  });
});

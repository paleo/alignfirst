# @alignfirst/service-openclaw-plugin

## 0.5.10

### Patch Changes

- 3c75f54: Changed the license to MIT-0. The code adapted from third parties stays under MIT.

## 0.5.9

### Patch Changes

- 476a1a9: Fixed `companion register`, `companion unregister` and `workspace setup`, which ran Git while holding a registry lock.

## 0.5.8

### Patch Changes

- 924a508: The README adds the `thread_handoff` tool with `tools.alsoAllow`; `tools.allow` restricted the agent to that tool alone.

## 0.5.7

### Patch Changes

- 6ae7f73: Extended OpenClaw support to `>=2026.9.3 <2027.1.0`.
- 96ae561: Upgraded runtime dependencies: TypeBox 1.4.9, and the Anthropic SDK 1.21 and OpenAI SDK 7.74 used by the judge.

## 0.5.6

### Patch Changes

- ef4f0bc: Improved documentation about the AlignFirst Assistant, formerly AlignDev.

## 0.5.5

### Patch Changes

- 27af2d8: Upgraded runtime dependencies: TypeBox 1.4.7, and the Anthropic SDK 1.14 and OpenAI SDK 7.65 used by the judge.

## 0.5.4

### Patch Changes

- 55705b8: Updated OpenClaw compatibility to 2026.10.9 and schema dependencies. Node now requires 24.22.1+ on the 24.x line or 26.12.1+. Updated the judge SDKs and removed sampling parameters from direct Anthropic requests.

## 0.5.3

### Patch Changes

- 205715a: Updated OpenClaw compatibility to 2026.10.5, including trusted Slack routing for native exec completion claims, TypeBox to 1.4.2 and the judge SDKs; pinned generated pnpm setup to 12.14.0.

## 0.5.2

### Patch Changes

- 9835d7e: Supports OpenClaw 2026.10.x.

## 0.5.1

### Patch Changes

- de96381: Renamed the AlignFirst Dev Kit to AlignDev; its OpenClaw deployment is AlignDev for OpenClaw. The product page moved to <https://alignfirst.paroi.tech/aligndev>.

## 0.5.0

### Minor Changes

- 2245262: On Discord, the handoff receipt is now the starter `thread-reply` into a thread the session created with an anchored `thread-create`. A `thread-create` carrying the starter no longer starts a handoff.

## 0.4.2

### Patch Changes

- 7af8fd1: Fixed `thread_handoff start` failing with `unverifiedThreadDelivery` on OpenClaw 2026.9.8.

## 0.4.1

### Patch Changes

- 34b5c46: Verified compatibility with OpenClaw 2026.9.5.

## 0.4.0

### Minor Changes

- 30b9db6: Renamed from `@paleo/alignfirst-developer-openclaw-plugin`, with plugin ID `alignfirst-service` and display name "AlignFirst Service". Update `plugins.allow` and `plugins.entries` in `openclaw.json` to the new ID. Thread-handoff state under `~/.openclaw/thread-handoff/` is unaffected.

### Patch Changes

- 30b9db6: Added the `homepage` field pointing to https://alignfirst.paroi.tech, and a link to the product page in the README of each presented product.

> Versions 0.1.0 through 0.3.1 were published as `@paleo/alignfirst-developer-openclaw-plugin`.

## 0.3.1

### Patch Changes

- d6b0b40: Fixed a leaked handoff database connection when the gateway stops during a takeover turn.
- c6ff65d: Immediate thread handoff now starts reliably on OpenClaw 2026.9.4.

## 0.3.0

### Minor Changes

- bf37177: Thread sessions now start with a static "Take over this thread." message from AlignFirst Service. Repeated claims by the same run return `claimed`. `openclaw thread-handoff list` exposes attempt counts and claimer identity. Databases from 0.2.0 migrate automatically and cannot be downgraded without deletion.

## 0.2.0

### Minor Changes

- 348c407: Required OpenClaw 2026.9.3 and Node 24.16+ or 26; the test image now runs Node 26.
- 348c407: Added native Slack delivery receipts, receipt inspection, and debug diagnostics for rejected deliveries. Handoff list JSON omits starter text.

### Patch Changes

- 348c407: Use the heartbeat acknowledgement for silent handoff wakes to avoid unsolicited recovery replies in OpenClaw 2026.9.3.

## 0.1.0

### Minor Changes

- 6d72df2: Added durable activation and claim handling for confirmed Slack and Discord thread starters.

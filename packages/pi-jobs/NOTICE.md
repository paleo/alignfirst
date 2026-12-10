# Provenance

The `subagent` tool adapts the subagent example shipped with `@earendil-works/pi-coding-agent` 1.3.0 (`examples/extensions/subagent/index.ts` and `agents.ts`) and its local adaptation maintained at `/home/hop/th/env/adm/pi-agent/extensions/subagent/` during development.

The example supplied the isolated-process delegation, profile discovery, concurrency, chain substitution, and compact Pi-tool integration patterns. This package replaces process supervision, protocol parsing, trust validation, result storage, and lifecycle ownership. It does not import the local extension at runtime or install its profiles or prompt templates.

The upstream MIT notice, including `Copyright (c) 2025 Mario Zechner`, is preserved in full in [LICENSE](LICENSE).

The `background` tool's registry, output ring, native completion guard, and public tool contract are maintained here. Design references reviewed for this work:

- `aliou/pi-processes`, commit `434fa0a860b1fa4fe9fccdc986964d865ef98e47` (cached source archive identifies `434fa0a`).
- `signalridge/pi-extensions`, commit `3ebe4317de18de0a724d88ea7a59e3360d04539b`, `@signalridge/pi-background@1.4.0` (cached source-match record verifies package files against that commit).

No code was copied from either design reference. Their schedulers, wake acknowledgements, persistence, and UI/adoption APIs are not included.

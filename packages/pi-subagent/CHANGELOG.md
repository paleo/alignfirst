# @alignfirst/pi-subagent

## 0.1.6

### Patch Changes

- ef4f0bc: Improved documentation about the AlignFirst Assistant, formerly AlignDev.

## 0.1.5

### Patch Changes

- 27af2d8: Documented that Pi refuses `/reload` while a subagent runs, from Pi 1.5.1.
- b8fd442: Cleanup returns as soon as every owned process has exited, instead of waiting out the five-second grace when a descendant outlives the leader.

## 0.1.4

### Patch Changes

- 91c08f2: Fixed process cleanup failing with "Invalid /proc stat." when an unrelated process exits during the scan.

## 0.1.3

### Patch Changes

- 55705b8: Updated Pi compatibility to 1.4.0.

## 0.1.2

### Patch Changes

- 8d9b706: On Linux, cleanup reads the process table from `/proc` and no longer fails when `ps` is slow. Processes it cannot read, such as other users' under `hidepid`, are skipped.

## 0.1.1

### Patch Changes

- 85aa30f: Added named coding profiles, project profile selection, account-isolated resume and explicit native quota sources. Convert former direct `code` launch settings to `code.profiles`; profile-aware delegation requires the new AlignFirst report contract. Added global Pi skill diagnostics and root Pi extension entries without `:dist` display suffixes. Preserved distinct run files during concurrent launches and handled disappearing Linux processes during Pi cleanup.

## 0.1.0

### Minor Changes

- cef29c6: Added synchronous isolated Pi subagents with a bundled worker, parallel and chain assignments, bounded results, and session-owned cleanup.

# ADR-0041: One pinned Bun version across dev, CI and production

## Status

Accepted

## Context

Bun is the runtime, the package manager and the test runner, but nothing kept its version consistent:

- CI hard-coded `bun-version: 1.3.14` in two places in the workflow.
- The dev machine had drifted to 1.3.8.
- The LXC had whatever the installer fetched on the day it was set up. `docs/deployment.md` used the unpinned installer, so a rebuilt LXC would get the latest release.
- `@types/bun` was `"latest"`, so it had jumped to the 1.4 types while every runtime was on 1.3. That can hide type errors (an API the runtime doesn't have) or invent them.

A Bun minor release can change runtime behaviour, so "tests pass in CI" only means something if production runs the same Bun.

Options considered:

1. **Pin in CI only.** That was the status quo, and it let dev and prod drift. Rejected.
2. **`engines.bun` in `package.json`.** Bun doesn't enforce it, and `setup-bun` can't read an exact version from it. Rejected.
3. **A `.bun-version` file as the single source, with a check.** `setup-bun` reads it natively (`bun-version-file`), the Makefile can read it, and a check can enforce it where it matters. Chosen.

## Decision

- `.bun-version` at the repo root holds the exact Bun version (`1.3.14` now, the version CI already ran).
- CI reads it via `setup-bun`'s `bun-version-file`.
- `@types/bun` is pinned to the same exact version.
- `make bun-check` fails if the installed Bun or `@types/bun` differs from `.bun-version`. It runs before `make install` and `make dev`, in CI, and in `make deploy` (after the `git pull`, so it sees the version being deployed).
- `make bun-install` installs the pinned version with the official installer. Run as root on the LXC, it also copies the binaries to `/usr/local/bin`.

## Consequences

- Upgrading Bun is a deliberate change: bump `.bun-version`, `bun add -d --exact @types/bun@<version>`, run the suites, then run `make bun-install` on each machine. A deploy that bumps Bun stops at the check until the LXC is upgraded. The running service is unaffected, since nothing is installed or restarted.
- A developer with the wrong Bun gets a clear error from `make install` or `make dev`, rather than subtle differences.
- `make test` and `make lint` don't run the check locally, so running them directly on the wrong Bun still works. CI covers those paths with the right version.
- Moving to Bun 1.4 is now a one-file change, made separately when we choose to.

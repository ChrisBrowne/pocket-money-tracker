# Architecture Decision Records

| ADR                                                             | Title                                                                           | Status                                       |
| --------------------------------------------------------------- | ------------------------------------------------------------------------------- | -------------------------------------------- |
| [0001](0001-use-adrs-for-decisions.md)                          | Use ADRs for decision recording                                                 | Accepted                                     |
| [0002](0002-google-oauth-with-email-whitelist.md)               | Google OAuth with email whitelist                                               | Accepted                                     |
| [0003](0003-sqlite-storage-with-json-export.md)                 | SQLite storage with JSON export format                                          | Accepted                                     |
| [0004](0004-negative-balances-allowed.md)                       | Negative balances allowed                                                       | Accepted                                     |
| [0005](0005-balance-derived-from-ledger.md)                     | Balance derived from transaction ledger                                         | Accepted                                     |
| [0006](0006-hard-delete-children.md)                            | Hard delete for child removal                                                   | Accepted                                     |
| [0007](0007-server-generated-timestamps.md)                     | Server-generated timestamps only                                                | Accepted                                     |
| [0008](0008-external-automated-backup.md)                       | External automated backup via cron                                              | Accepted                                     |
| [0009](0009-deployment-on-proxmox-lxc-with-tailscale.md)        | Deployment on Proxmox LXC with Tailscale                                        | Accepted (networking superseded by ADR-0039) |
| [0010](0010-tech-stack.md)                                      | Tech stack: Bun, Elysia, TSX, HTMX                                              | Accepted                                     |
| [0011](0011-allium-spec-for-domain-behaviour.md)                | Allium spec for domain behaviour                                                | Accepted                                     |
| [0012](0012-hand-rolled-result-type.md)                         | Hand-rolled Result type                                                         | Accepted                                     |
| [0013](0013-error-handling-htmx-oob-swap.md)                    | Error handling via HTMX OOB swap                                                | Accepted                                     |
| [0014](0014-currency-stored-as-integer-pence.md)                | Currency stored as integer pence                                                | Accepted                                     |
| [0015](0015-child-names-unique.md)                              | Child names are unique                                                          | Accepted                                     |
| [0016](0016-signed-cookie-sessions.md)                          | Signed HTTP-only cookie sessions                                                | Accepted                                     |
| [0017](0017-api-key-for-backup-cron.md)                         | API key for backup cron authentication                                          | Accepted (amended by ADR-0039)               |
| [0018](0018-config-via-env-vars.md)                             | Configuration via environment variables                                         | Accepted                                     |
| [0019](0019-deployment-systemd-git-pull.md)                     | Deployment via systemd and git pull                                             | Accepted                                     |
| [0020](0020-transaction-immutability.md)                        | Transaction immutability — corrections via offsetting                           | Accepted                                     |
| [0021](0021-parent-is-session-identity.md)                      | Parent is session identity, not a stored entity                                 | Accepted                                     |
| [0022](0022-database-path-env-var.md)                           | Database file path via DATABASE_PATH env var                                    | Accepted                                     |
| [0023](0023-zod-schema-for-backup-format.md)                    | Zod schema as the backup format contract                                        | Accepted (amended by ADR-0042)               |
| [0024](0024-remove-rename-child.md)                             | Remove rename child feature                                                     | Accepted                                     |
| [0025](0025-record-acting-parent-on-transactions.md)            | Record acting parent email on transactions                                      | Accepted                                     |
| [0026](0026-separate-auth-middleware.md)                        | Separate auth middleware for UI and backup API                                  | Accepted                                     |
| [0027](0027-env-var-catalogue.md)                               | Environment variable catalogue and .env.example                                 | Accepted                                     |
| [0028](0028-dev-mode-auth-bypass.md)                            | Dev-mode authentication bypass                                                  | Accepted (amended by ADR-0039)               |
| [0029](0029-structured-logging-with-pino.md)                    | Structured JSON logging with Pino                                               | Accepted                                     |
| [0030](0030-htmx-conventions.md)                                | HTMX conventions: vendored, always-200, OOB in template                         | Accepted (amended by ADR-0040)               |
| [0031](0031-https-via-tailscale-serve.md)                       | HTTPS termination via Tailscale Serve                                           | Superseded by ADR-0039                       |
| [0032](0032-generated-artifacts-built-on-deploy-host.md)        | Generated artifacts built on deploy host, not committed                         | Accepted                                     |
| [0033](0033-provisioning-split-runbook-and-makefile.md)         | Provisioning split: runbook for host/interactive, Makefile for repo-installable | Accepted                                     |
| [0034](0034-handler-modules-declare-middleware-dependencies.md) | Handler modules declare their middleware dependencies via `.use()`              | Accepted                                     |
| [0035](0035-ci-runs-lint-and-tests.md)                          | CI runs lint and tests on push and PR                                           | Accepted                                     |
| [0036](0036-version-display-via-env-and-git-head.md)            | Version display via VERSION env var → .git/HEAD fallback                        | Accepted                                     |
| [0037](0037-setup-features-behind-navigation-menu.md)           | Setup features live behind a navigation menu, not on the home page              | Accepted (amended by ADR-0038)               |
| [0038](0038-visual-redesign-midnight-strip.md)                  | Visual redesign — Midnight Strip neon theme                                     | Proposed (amended by ADR-0040)               |
| [0039](0039-lan-access-via-homelab-reverse-proxy.md)            | LAN access via the homelab's Caddy reverse proxy                                | Accepted                                     |
| [0040](0040-static-assets-under-static-prefix.md)               | Static assets served under /static/                                             | Accepted                                     |
| [0041](0041-single-pinned-bun-version.md)                       | One pinned Bun version across dev, CI and production                            | Accepted                                     |
| [0042](0042-versioned-backups-and-schema-migrations.md)         | Versioned backups that stay restorable across schema changes                    | Accepted                                     |

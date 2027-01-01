# Per-child default deposit: build and rollout plan

Follows [ADR-0042](../adr/0042-versioned-backups-and-schema-migrations.md). All work goes on the `per-child-default-deposit` branch, one commit per step, with tests in the same commit. It ships as one PR and one deploy.

## Build

**1. Spec and scenarios**

- `pocket-money.allium`: add `version` to `BackupData`, a rule that older versions are upgraded on restore, and rejection of newer ones. Run `allium check`.
- `docs/scenarios.md`: add the scenarios that step 5 tests.

**2. Capture today's format first**

- Before changing any code, export made-up data from the current app and commit it as `tests/fixtures/backups/v1.json`. This makes the v1 sample real output, not our guess at it.

**3. Database migrations** (`src/db.ts`)

- Add an ordered migration list, tracked by `user_version`. Each migration and its version update share one transaction.
- Migration 1 is the existing `CREATE TABLE IF NOT EXISTS` schema. Migration 2 adds `default_deposit_amount INTEGER NOT NULL DEFAULT 200 CHECK (default_deposit_amount > 0)`.
- Test: a new database; an existing database with data (balances unchanged, each child gets 200); a second startup does nothing; a failing migration leaves the data and version untouched.

**4. Versioned backups** (`src/backup/schema.ts`, `commands.ts`)

- Freeze the current schema as v1, add v2, and add a pure `v1ToV2` function that fills in a literal 200.
- `parseBackupFile` treats a missing version as v1, upgrades to v2, and tells you to update the app if the file is newer.
- Export and restore include the new field, so the UI download and the nightly cron both produce v2. `backup.sh` doesn't change.
- Commit `v2.json`. Test: every sample restores; migrating v1 data and upgrading a v1 backup give identical rows; an export matches the v2 format; damaged v1 files and orphaned transactions are still rejected.

**5. The setting on the child's page**

- Add a `changeDefaultDepositAmount` command in `src/children/`, returning `ChildNotFoundError` if the child is gone. New children start at £2.00.
- Add a small "default deposit" form, separate from the deposit form. It reuses `parsePence`, so zero, negative and non-numeric amounts are rejected with an inline error.
- Saving updates the deposit form's amount straight away, without a page reload. The hardcoded `2.00` goes. Withdrawals don't change.
- E2e tests: a new child shows £2.00; £3.50 saves, prefills and survives a reload; a one-off £10 deposit doesn't change the default; zero is rejected; one child's change doesn't affect another; a v1 file restores through the UI with £2.00.

**6. Rehearsal command and docs**

- Add `make check-backup FILE=<path>`. In temporary databases, it restores the file and also runs the same data through the migration, checks that both match, then prints each child's balance, default and transaction count. It starts no server and never touches the dev database.
- `docs/deployment.md`: add a "Deploy a database migration" section with the rollout steps below. `CLAUDE.md`: point to the ADR's checklist.

**Done when:** `make lint`, `make test` and `make test-e2e` pass, I've tried the page in a browser, and CI is green on the PR.

## Rollout

Do this when nobody is using the app. Anything entered between steps 2 and 4 wouldn't be in the backup.

1. **Merge** the PR once CI is green. Nothing deploys automatically.
2. **Back up**, as root on the LXC: `/opt/pocket-money/scripts/backup.sh`. Note each child's balance in the app.
3. **Rehearse** on the dev machine with that real file: `make check-backup FILE=<path>`. **Stop here if it fails or the balances don't match the app.** Production hasn't been touched. Delete the local copy afterwards, and never commit it.
4. **Deploy**: `sudo -u pocket-money git -C /opt/pocket-money pull`, then `sudo -u pocket-money make -C /opt/pocket-money deploy`. The migration runs as the app restarts.
5. **Check it started**: `journalctl -u pocket-money -n 30 --no-pager` shows the migration and the startup line, and `curl -s http://127.0.0.1:3000/health` answers.
6. **Check the data**: balances match step 2 and every child shows £2.00. Set one child's real amount, reload, and confirm it stuck.
7. **Back up again** with `backup.sh`, and confirm the new file says `"version": 2` and contains the amount you just set.

## If something goes wrong

- **The app won't start:** the failed migration was undone, so the data is as it was. systemd retries every 5 seconds, and the logs show the error. Fix it, push and deploy again.
- **The app runs but has a bug:** fix forward in the same way.
- **The data is wrong:** once the app is fixed, restore the step 2 file from the Backup page. It's a v1 file, so it also proves the upgrade works. Anything entered since step 2 is lost.

## Please check

- The label "default deposit": would "weekly amount" suit you better?
- `make check-backup` is an addition we haven't discussed. I think it's worth it because it tests your real data before production, and works for every later migration.

# ADR-0042: Versioned backups that stay restorable across schema changes

## Status

Accepted (amends [ADR-0023](0023-zod-schema-for-backup-format.md))

## Context

Each child is getting their own default deposit amount, which adds a column to `children` and a field to the backup format. It is the first change to stored data since the app went live, and two things stand in the way:

- **The live database won't pick it up.** Tables are created with `CREATE TABLE IF NOT EXISTS`, which does nothing to a table that already exists. The new code would fail with `no such column`.
- **Existing backups would stop restoring.** The backup schema is strict, so a new required field makes every earlier file invalid. ADR-0023 accepted this. It has happened once already, when `dob` was added on 2026-05-18.

The app runs on one LXC that holds all the state, so the backups are the safety net. They may sit on the share for months, and one that can't be restored is worthless. Being able to restore old backups matters more here than being able to roll back a deploy.

Options considered for restoring old backups:

1. **Defaults in the parser**: make new fields optional and fill them in. Only suits added fields, and can't tell an old file from a damaged new one.
2. **Version number in the file**, with a function to upgrade each version to the next.
3. **Replay the database migrations**: load the file into a temporary database at its old version, then migrate that. One upgrade path, but the most machinery.
4. **Back up the SQLite file**: startup migrations would upgrade it. Loses readable JSON (ADR-0003) and doesn't help with the JSON backups that already exist.

## Decision

### Backups carry a version and are upgraded on restore

Option 2. Every export includes an integer `version`. A restore checks the file strictly against the schema for its own version, then upgrades it one version at a time to the latest:

```
v1 file → check as v1 → upgrade to v2 → upgrade to v3 → check as v3 → restore
```

- **v1** is the format in use before this ADR. It has no `version` field, so a file without one is treated as v1.
- **v2** adds `version: 2` and `default_deposit_amount` on each child. The v1 → v2 upgrade sets it to 200 (£2.00), the amount the deposit form showed when those backups were made.
- Upgrade steps are pure functions. Values they fill in are written as literals, not read from current config, so changing a default later doesn't change what an old backup means.
- Once a version has shipped, its schema and upgrade step are frozen.
- A file with a version newer than the app knows is rejected with a message to update the app.

### The database is migrated at startup

Migrations are an ordered list in the code. SQLite's `user_version` records how many have been applied. On startup the app applies any that are missing, each in a transaction along with its `user_version` update. If one fails, its changes are undone and the app doesn't start.

The existing production database has `user_version` 0, and so does a new, empty one. The first migration is therefore the existing `CREATE TABLE IF NOT EXISTS` schema, which is safe to run on both.

### The two version numbers are independent

The database version describes the table structure and goes up with every migration. The backup version describes the shape of the exported file and goes up only when the backup's contents change. For example:

| Change                                           | Database version | Backup version |
| ------------------------------------------------ | ---------------- | -------------- |
| Before this ADR                                  | 0                | 1              |
| Add `default_deposit_amount`                     | 2                | 2              |
| Later, add an index on `transactions.child_name` | 3                | 2              |

The database goes from 0 to 2 in one deploy because two migrations run: the existing schema, then the new column. Both numbers being 2 at that point is a coincidence. The index changes nothing in the exported file, so the backup version stays at 2. Sharing one number would mean a new backup version with an upgrade step that does nothing.

The two are never compared. A restore upgrades the file to the latest backup version, then replaces the rows in a database that was already migrated at startup. It doesn't change `user_version`.

### We fix forward

There are no down migrations and no rollback procedure. A bad deploy is fixed with another deploy. If data is damaged, restore the latest good backup.

### Changing stored data

1. Decide what existing records get: a fixed value, a value worked out from existing data, or an explicit "unknown" that the app handles. Don't invent a plausible value for something nobody knows.
2. Write the database migration.
3. If the backup contents change, add a new version and the upgrade step from the previous one. The migration and the upgrade step must give existing records the same values.
4. Commit a sample backup in the new format. Never edit the existing samples.

### Tests enforce it

- Every committed sample backup, one per version and using made-up data, must restore into the current app.
- The same old data must end up identical whether it arrives through the database migration or through a backup upgrade.
- An export must match the latest sample's format, so changing the format without adding a version fails the build.

## Consequences

- Any backup from v1 onwards can be restored by the current app, whatever its age
- Backups from before `dob` was added have no version either, so they are read as v1 and still rejected. They could only be restored by adding dates of birth to the file by hand
- Old backup schemas and upgrade steps stay in the codebase for good: a small amount of code per version
- A change to stored data usually means writing both a migration and a backup upgrade, and a test keeps them consistent
- An older version of the app can't restore a newer backup. This is acceptable because we fix forward
- Restoring a backup loses anything entered after it was taken, so run `scripts/backup.sh` before deploying a migration
- Deploying needs no new steps: `make deploy` restarts the app, which migrates the database

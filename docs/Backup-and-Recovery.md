# Back up and recover CardVault

Use **More → Settings → Backup & Restore**. Choose the copy that fits your purpose.

| Copy | What it preserves | Where it lives |
| --- | --- | --- |
| Full server backup | SQLite, all server card photos, sale and shipping records, marketplace checks, shared batches, shared checklists and saved credentials | A private directory next to the server database |
| Portable collection | Collection records, profile and referenced card photos. It omits server-only history, reservations and credentials. | Downloaded JSON file |
| Device cache | Last complete inventory refresh, photos already saved locally, local checklists, working batches and pending edits | This browser profile, subject to space limits and browser cleanup |

A browser cache is temporary. A second folder on the server can help with an accidental edit, but a drive failure can take both copies. Store an encrypted offline copy of the complete backup folder on a separate drive. Restrict access to whoever manages the vault. Saved connections and buyer information are sensitive.

## Make a recovery point

1. Finish or sync edits on each device. Use **Batch → Share or resume a batch** to include work in progress. Share any local reference lists you want to preserve. Save original import files separately. Stop editing while you make the backup.
2. In Settings choose **Back up now**. CardVault uses SQLite's online backup, copies server images and checks file lengths, SHA-256 digests, database integrity, card count and card and batch photo references. A missing referenced image blocks completion. Reconnect the device with the original photos and resend them before retrying.
3. Choose a copy and **Verify selected backup**. Check the card count and backup date. Each complete folder contains a database, an images directory, a manifest and a summary. Keep these together. Files in a hidden writing directory are unfinished.
4. Optionally enable **Save daily while the server runs**. The server checks at startup and every 15 minutes, taking a snapshot when the last automatic copy is at least 24 hours old. Successful automatic snapshots retain the latest seven. Manual copies remain until you remove them yourself. Budget room for another full snapshot before rotation. A large image directory can take time to verify.
5. Copy the entire verified folder to your protected second drive. Keep the version of CardVault used to produce the backup. Keep custom environment files, HTTPS certificates and the private hosting configuration separately.

## Restore a separate copy

Use the project checkout with dependencies installed. The recovery command also works when the CardVault server is stopped. In Settings, **Recover to a new folder** shows the path to the selected backup. Substitute your actual path in this command.

```bash
npm run restore:backup -- "/path/to/verified-snapshot" "/path/to/new-vault"
```

The target must be a new folder with an existing parent. The utility verifies the source, copies the database and images into a fresh private directory, and verifies the copy again. An existing target is refused. The command never changes the active database or submits marketplace actions.

Before switching, stop the app, including any tray process. Preserve a separate copy of any newer work. Point `CARDVAULT_DB_PATH` at the restored `cardvault.db` and restart one instance. Use a fresh browser profile. Check the inventory, both sides of several cards, reserved groups, open orders, tracking and the latest sales against the source. The app can sync a connected eBay account when opened. Reconcile newer marketplace events before attempting any listing, refund, label or dispatch. Never replay a purchase or publication based only on an older snapshot.

For rollback, stop the restored instance and return to the original path. Keep both copies until you have reconciled any intervening edits. They do not merge automatically.

## Large collections and interrupted sync

Home reads inventory in pages of 2,000 rows, all from one inventory revision. A changed revision restarts the read. The app only replaces the visible collection after the full read succeeds. Large snapshots use IndexedDB, with a separate pending-write journal. After authentication, an unavailable inventory API can fall back to the last local snapshot. The app still requires its web server for initial access and sign-in.

An offline-copy warning after a confirmed server save means the card exists on the server. Free space, then retry sync. A failed photo upload keeps Scan open. Retry that same card so its ID and photos stay together.

Clearing a collection deletes unshared work from the current browser. Server reset checks all reviewed IDs and card timestamps in one transaction. It refuses protected history, shared batches, marketplace operations and reserved inventory. It preserves server image files, saved connections, shared checklists and separate backups. Use a new data directory and fresh browser profile for a separate vault.

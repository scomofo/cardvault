# One private CardVault collection

Choose one personal Windows PC or Mac that stays awake while you work. It stores the database and photos. Use a browser on each device, including the host. The desktop app, development server and a separately published Site have independent storage. Stop entering new cards in those copies after checking the move.

## Before starting

1. Finish open batches or share their latest revision on the source server. Wait for all writes and photo uploads to finish. Save the original checklist files or share them first. If you have an existing collection, follow **Move an existing collection** below before starting the host.
2. Install [Node.js 22 or 24 LTS](https://nodejs.org/) on the host and [Tailscale](https://tailscale.com/download) on every device. Sign in with the same personal account. Use untagged devices. On a Mac, install the [command line integration](https://tailscale.com/docs/reference/tailscale-cli) if needed. Check that `tailscale status` works.
3. Use [MagicDNS and HTTPS certificates](https://tailscale.com/docs/how-to/set-up-https-certificates). Choose a neutral computer name first. Certificate logs publicly record the DNS name. Keep **Funnel off**. Use [Serve](https://tailscale.com/docs/features/tailscale-serve) only. This setup refuses to change existing services or open router ports.
4. Download and extract a fresh copy of the repository on the host. In that folder open PowerShell or Terminal and run `npm ci`. Leave `PROXY_TOKEN` unset. No sample environment file, API key, domain purchase or external database is needed.

## Start and stop

- **Brand new collection only** — Run `npm run host -- --new` once. This creates `CardVault/data/cardvault.db` inside your home folder. Photos go in the adjacent `images` folder. If any other computer already has your data, move it first.
- **Existing collection or later starts** — Run `npm run host`. A missing database stops startup. Check your path before doing anything else.
- When Serve is ready, open the **same HTTPS URL** it prints in Safari on iPhone and in a browser on each computer. On iPhone allow camera access. Keep the host awake and its terminal open. Use Ctrl+C to stop. After reboot run `npm run host` again.

The launcher builds a fresh UI in a temporary folder and keeps the web server on loopback. It checks the Tailscale login on every request, including files, and keeps any existing CardVault password. Use a trusted single-user computer. Other processes on that computer can imitate the local proxy. The first launch remembers the login, address and database path in `.cardvault-private.json` in your home folder. If the address or account changes unexpectedly, stop and check your sign-in. For an intentional move, back up and rename that file while stopped before binding again.

## Move an existing collection

1. Verify the source count and a few photos. Stop CardVault completely, including the tray app, on the source and destination. Back up the **whole data directory** before switching. Keep SQLite sidecar files such as `cardvault.db-wal` and `cardvault.db-shm` with the database and `images/`. Secure the backup because it can include API keys. A JSON export alone is incomplete.
2. The web app normally uses `data/` inside its checkout. Desktop normally uses `%APPDATA%\CardVault` on Windows or `~/Library/Application Support/CardVault` on macOS. Check any custom `CARDVAULT_DB_PATH` or use the app's data folder. The separate ChatGPT Site uses different storage. This procedure imports no Site records.
3. Copy the stopped database, sidecars and images together to an **empty** folder at `CardVault/data` in the host user's home directory. Keep the original untouched. For an alternate local folder, set `CARDVAULT_DB_PATH` to the full absolute path of the copied database. Keep data outside the repository and cloud sync folders. Run only one server on that database.
4. Run `npm run host` and check the printed count. Use a fresh browser profile for the first check. An empty server can replace previously synced browser data. Confirm counts and both sides of several cards. If anything differs, stop and check the copy before using your everyday profile.

## Test the handoff

Save a draft with front and back photos on iPhone. Wait for uploads, then refresh on the other computer. Check both images and the cost. Stop and restart the host, then check again. No live listing or AI call is necessary. Avoid editing the same card in two tabs at once. Refresh before switching devices. For an unfinished [batch](Batch-Intake.md), choose **Share batch** before changing devices, then **Resume** on the other device. Use **More → Settings → Reference checklists → Share checklist** and **Shared checklists → Save to device** to transfer local matching data. Unshared work, pending changes and usage counters remain on the original device.

Enable [verified daily backups](Backup-and-Recovery.md) or repeat the stopped backup regularly. Test restoring a separate copy before retiring the old data. For rollback, stop the new server and reopen the original app and browser profile. Preserve any newer work separately before reverting. The two copies do not merge automatically.

# CardVault — Agent Guide

CardVault is a single-user sports-card cataloging, pricing, and sales app: scan a card with the camera, identify it against local checklists or optional providers, review price evidence, track it in a SQLite-backed collection, publish listings to marketplaces, and manage orders/shipping (Canada-focused: CAD, Canada Post). It ships as a web app (Vite + Express) and a macOS Electron app.

Keep this file in sync with CLAUDE.md (same content, two filenames for different agents).

## Commands

```bash
npm start          # Express API :3001 + Vite dev server :3000 (concurrently)
npm test           # node --test over tests/**/*.test.js — run from repo root
npm run lint       # eslint (config/eslint.config.js) over src/, tests/, server.js
npm run build      # vite build → dist/
npm run test:browser # built UI in Chrome, optionally set CHROME_PATH
npm run test:scale   # 50,000 cards and an interrupted inventory API
npm run mac:dev    # Electron dev shell (vite + api + electron)
```

Always run `npm test` and `npm run lint` after changes; run `npm run build` before considering work done.

## Layout

- `server.js` — Express entry: AI proxy (`/api/ai`), CV proxy, security headers, static dist serving. Routes register via `src/server/routes/index.js`.
- `src/server/` — backend. `routes/` (one file per resource), `services/` (decisions/, automation/, marketplaces/, pricing/, identification/, dashboard/, listings/), `integrations/` (ebay/, marketplaces/, shipping/), `schema.js` + `migrations.js` (SQLite via better-sqlite3, WAL; DB path `CARDVAULT_DB_PATH` or `./data/cardvault.db`).
- `src/components/` — React UI. `App.jsx` owns navigation; `scan/` is the 4-step scan flow; `settings/` holds connection sections + SetupWizard.
- `src/lib/` — client logic. `DataContext.jsx` (collections + sync), `sync/syncEngine.js`, `api.js` (all API wrappers), pure helper modules (testable without DOM).
- `src/hooks/` — `useScanWorkflow.js` (single-card scan), `useBatchDraft.js` (shared batch-to-draft queue), `useFeeModels.js`.
- `src/electron/` — macOS shell (deep links `cardvault://`, tray, Spotlight).
- `cv-service/` — optional Python centering-analysis service on :8000; app degrades gracefully when offline.
- `tests/` — node:test suites. `*.integration.test.js` boot the real server via `tests/helpers/testServer.js` (child process + temp SQLite file). Pure lib tests import `src/lib/*` directly.

## Architecture facts that bite

- **Host/Origin enforcement** (`src/server/auth.js` `enforceTrustedHostAndOrigin`, mounted on `/api` in `server.js`): without `PROXY_TOKEN`, a request whose `Host` is not in `getTrustedDevHosts()` (localhost, loopback, the machine's interface addresses, `DEV_HOSTNAME`) gets 403, and a non-GET request with a foreign `Origin` gets 403. Integration tests hit `127.0.0.1` so they pass; a test that sets a custom `Host` must expect 403. Marketplace publish/revise/end/sync/crosspost/handoff and `POST /api/automation/shipping/:orderId` sit behind `requireProtectedConfigWrite` like the settings routes.
- **Outbound URL guard** (`src/server/outboundUrlGuard.js`): partner/shipping URLs are rejected for any loopback (all of 127/8, IPv4-mapped IPv6), private, link-local, CGNAT, or unresolvable host, and `fetchPublic` drops `Authorization`/API-key headers on a cross-origin redirect. Tests that stand up a local partner set `CARDVAULT_ALLOW_LOCAL_OUTBOUND_URLS=1` (the test helper does).
- **Offline-first sync** — Explicit edits enter the durable `cv8_pendingWrites` journal before the 500 ms debounce. Use functional setters for user edits, `hydrateCollections(patch, { merge: true })` for server-confirmed rows and `hydrateCollections(patch)` for complete successful reads only. Omit a failed collection. `flushSync()` reports pending changes and storage errors. A manual sale uses one idempotent `POST /api/sales/manual` or one queued command. Keep pending sale previews out of generic writes. Marketplace services own channel and publication state, and an item edit must preserve a completed sale.
- **diffById**: a changed `updatedAt` always marks a record changed; a matching (or absent) `updatedAt` is *not* treated as proof of no change — it always falls through to a field-by-field comparison, since local edits never bump `updatedAt` themselves.
- **API casing is split**: `/api/items`, `/api/listings`, `/api/sales`, etc. return camelCase; `/api/marketplaces/*` channel endpoints return **raw snake_case DB rows** (and `overrides` is a JSON string). Consumers read both (`channel.externalListingId || channel.external_listing_id`).
- **Marketplace pipeline** (`src/server/services/marketplaces/publishService.js`): publish upserts a `listing_channels` row, appends a `listing_channel_events` audit event, and recomputes the listing's aggregate `status`/`publish_status`. Registry supports `ebay`, `comc`, `consignment`, `shopify`. eBay publication uses Trading (one create request; no Inventory-to-Trading retry fallback). **Disconnected publication remains a draft**, not a live listing — stub external ids look like `${marketplace}-${listingId.slice(0,12)}` (the client uses this to detect fake publishes, see `src/lib/scanPublish.js`). COMC/consignment use the handoff lifecycle (`handoff_ready → exported → submitted → accepted/settled`, `handoff_exception` on failure) driven by connection metadata URLs. eBay auth lives in the **settings table** (`ebay_access_token`…), not `marketplace_connections`.
- **Scan flow** in `useScanWorkflow.js` keeps the ID and photos across retries. Save the item before creating a draft. For eBay, open Sales for the checked approval flow. Recognition feedback applies only to the same scan session.
- **Batch intake** uses IndexedDB for local revisions and explicit server sharing for cross-device resume. `/api/batch/cards` keeps a card without a listing. `/api/listings/draft` saves a reviewed card and draft atomically. Group drafts reserve individual copies. Group payments keep per-copy sale rows. See `docs/Batch-Intake.md`.
- **Publish retries**: live eBay publication persists `publishing` before its create request. Confirmed real IDs are reused; ambiguous failures become `publish_unknown`. The API blocks retry until the user checks Seller Hub and passes `confirmNotPublished: true`; an active 120-second claim cannot be bypassed. Disconnecting cannot erase uncertainty. A successful timeout does not imply failure remotely.
- **Draft review**: `DraftReview` edits content and photo links through protected `POST /api/listings/:id/review`, which validates in a transaction and preserves unrelated item data. Missing offline drafts recover only after a confirmed 404, reusing item/listing IDs. Server-only image previews use authenticated `imagesAPI.read` blobs. `listingContent.js` is shared by client and server and must stay in Electron `build.files`. Live eBay preflight validates basic content, inspected raw condition and actual stored photos. Raw condition never implies a professional grade. A failed photo upload is `EBAY_PREPARATION_FAILED` and safely returns to draft before any listing-create call; failures after create remain uncertain.
- **Checked eBay fixed-price publication**: `ebayListingCheckService.js` stores account-bound selling defaults and single-use 15-minute checks in SQLite. Checking loads actual policies, uploads both photos, and calls `VerifyAddFixedPriceItem` without creating a listing. Publication requires the exact receipt ID, explicit approval and environment; it reloads policies and checks content/photo-byte/account fingerprints immediately before sending the stored XML. Never accept checked XML or successful verification from a client. Auction behavior remains separate. Unknown fixed-price attempts return to editable draft only through explicit protected recovery after Seller Hub review and the existing active-claim guard. Preserve concurrent sold/ended/confirmed state when a publish guard fails. See `docs/eBay-Checked-Drafts.md`.
- **Shipping**: a rate quote is `pending`, a provider-confirmed label is `label_purchased`, and neither is dispatched. Never synthesize tracking, label URLs, charges or dispatch timestamps. An uncertain/repeated purchase needs provider-history review (`retry` plus `confirmNoExistingLabel`), with an active purchasing claim protected for 120 seconds. `POST /api/orders/:id/dispatch` requires paid status and `confirmed: true`; entering tracking alone is not dispatch. Existing legacy shipment rows are not automatically rewritten.
- **Navigation contract** (`App.jsx`): views are `dashboard | sell | scan | cards | sales | dealer | tools | more | settings`; `handleNavigate` accepts a string or `{ view, toolsTab, focus }` (`toolsTab`: `batch|sets|grade|watch|trade`; `focus`: `{ type, id }` record deep-link held as `pendingFocus`, consumed by SalesFlow — tab switch + scroll/highlight via `sf-rec-<id>` element ids — and CatalogView — opens card detail). Queue/search→target mapping lives in `src/lib/search/searchNavigation.js`.
- **Seller home**: `DashboardView` opens `SellerHome`; analytics remain collapsed below. `sellerWorkflow.js` separates reviewed drafts, confirmed live listings, publication exceptions and paid shipping work using existing lifecycle evidence. Bulk eBay draft preparation keeps edits and retry IDs in device storage, checkpoints IDs before requests, and uses a shared in-tab save lock across remounts. Leaving preparation pauses subsequent cards; retry recovers the same draft ID. Condition and price remain explicit review fields. `scan_mode` / `batch` focus waits for `batchReady` before opening capture or resuming a saved queue.
- **Dashboard action queue**: `GET /api/dashboard` returns `{ kpis, actionQueue, performance, roadmap }`; `GET /api/action-queue` returns the bare array. Entries are camelCase with `queue`, `item`, `reason`, `suggestedAction`, `priorityScore`, `subjectType`, `subjectId` (handoff-exception entries add `marketplace`/`listingId`/`submissionReference`/`handoffNote`).

## Collection and seller safeguards

- `GET /api/items` retains the legacy array response. The app requests revision-bound pages with `X-CardVault-Page`. Only hydrate complete collections or explicitly merge confirmed rows. Keep inventory and profile cache failures separate from the pending-write journal.
- `valuation.js` and `intakeReview.js` are shared with the server. Keep shared modules in Electron's `build.files`. Exclude active asks and simulated prices from sold evidence. Missing cost is distinct from an explicit zero.
- `/api/listings/prepare` claims an inventory copy and records the inspected condition in a single transaction. Keep one ID on retry. Check marketplace activity and group reservations before sale or publication.
- Account order sync is incremental while the app is visible. Preserve missing fees and costs, statement revisions, returned copy links, uncertain tracking results and source orders. See `docs/Seller-Orders.md`.
- Full backups include sensitive settings. Verify copies locally and recover to a new directory only. Portable JSON has a narrower scope. See `docs/Backup-and-Recovery.md`.

## Testing conventions

- `import test from "node:test"` + `assert from "node:assert/strict"`, flat `test()` calls, no describe/it, no mocking libraries, no jsdom.
- Integration tests: `async (t)` signature, `startTestServer(t, { dirPrefix: "cardvault-<feature>-" })`, assert status codes before parsing JSON, create items before listings.
- New client logic goes in `src/lib/` as dependency-injection-style pure modules so it can be unit tested (pass APIs/idFactory/timestamps as parameters).
- Some suites assert on component **source text** via `readFile` (see `tests/batchServerSave.test.js`) — if you move code between files, update those paths.

## Working rules

- Do what was asked; prefer editing existing files; no speculative abstractions or unrequested features.
- Match surrounding style; keep files under ~500 lines; every changed line should trace to the request.
- Validate input at system boundaries; never hardcode or commit secrets/.env.
- State assumptions; if multiple interpretations exist, surface them before coding.
- Define verifiable success criteria (a test that fails before and passes after) and loop until green.

## Reviewed publication increment

- `services/batchPublish/` owns additive SQLite publication batches and rows,
  immutable checked XML/fingerprints, 15-minute proofs and explicit approvals.
  `routes/batchPublish.routes.js` protects action endpoints; never accept an XML
  definition from a JSON client. The adapter accepts the internal
  `REVIEWED_DEFINITION` Symbol and invokes its guard after token acquisition.
- Every processed row is claimed durably; only approved rows may process. Keep
  uncertain results out of retries. Real Failure Ack is `EBAY_REJECTED`, while
  interrupted transport remains `publish_unknown`. Missing/zero item IDs do not
  prove publication. No startup worker processes approvals automatically.
- Preflight requires front/back images, exact-policy CAD shipping, raw sports
  singles, unchanged content and active account authorization. Policy changes,
  photo replacement or edits invalidate approval. See `docs/Batch-Publish.md`.

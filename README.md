<p align="center">
  <img src="https://img.shields.io/badge/React-18-61dafb?style=flat-square&logo=react" />
  <img src="https://img.shields.io/badge/Vite-6-646cff?style=flat-square&logo=vite" />
  <img src="https://img.shields.io/badge/SQLite-3-003b57?style=flat-square&logo=sqlite" />
  <img src="https://img.shields.io/badge/Claude_AI-Powered-d97706?style=flat-square&logo=anthropic" />
  <img src="https://img.shields.io/badge/Platform-macOS%20%2B%20iPhone-111827?style=flat-square&logo=apple" />
</p>

# CardVault

> Professional sports card cataloging, pricing, and sales management with AI-powered recognition

---

### Highlights

| Feature | Description |
|:--------|:------------|
| **Card identification** | Match card backs to your collection and downloaded checklists. Optionally use OpenAI or Anthropic for unmatched pairs. |
| **AI Price Lookup** | Search-assisted price estimates; review the source evidence before listing |
| **AI Grade Prediction** | Photo-based condition suggestions, not professional grading or authentication |
| **Portfolio** | Daily CAD estimates, source evidence and gain on cards with known acquisition cost |
| **Selling** | Reviewed eBay Canada publication, account order sync, packing, tracking and payout reconciliation |
| **Batch scanning** | Keep unpriced cards, prepare selected drafts or reserve a group of physical copies |
| **Device storage** | Cache large collections in IndexedDB and recover pending edits after reconnecting |

---

### Tech Stack

```
Frontend        React 18  +  Vite 6  +  Modern Glass UI
Backend         Express.js  +  SQLite (better-sqlite3)
Recognition     Local English OCR, OpenAI or Anthropic
Pricing/grades  Anthropic Claude
Design          Glassmorphism  |  Cyan-to-violet neon accents  |  30+ SVG icons
Database        SCCD relational schema (16 tables, 90+ pre-seeded teams)
```

### Database Schema

```
leagues ── manufacturers ── teams
              |
          card_sets ── cards ── parallels
                                    |
                               user_items ── sales / listings / trades
```

Supports error taxonomy (ERR/COR/UER), parallel tiers, serial numbering (/99, /25, 1-of-1), and extensible JSON attributes.

---

### One private collection on Windows, Mac and iPhone

Pick one computer to stay awake and use [the private hosting guide](docs/Private-Hosting.md). Run `npm run host` there after setup. Open the same private HTTPS address in every browser. Saved cards and uploaded photos are shared after refresh. Use **Batch → Share or resume a batch** to transfer an unfinished queue with its photos. In **Reference checklists**, choose **Share checklist** on one device and **Save to device** on the other.

### Quick Start

```bash
npm install                    # Install dependencies
cp .env.example .env           # Optionally add OPENAI_API_KEY or ANTHROPIC_API_KEY, or use Settings
npm start                      # Server :3001  +  Frontend :3000
```

`PROXY_TOKEN` is optional and intended for API-only deployments whose clients send
`Authorization: Bearer <token>`. Leave it blank when using CardVault's built-in UI.

Without a token, the API only answers requests whose `Host` header is `localhost`, a
loopback or LAN address of the machine, or `DEV_HOSTNAME`, and it rejects state-changing
requests from any other `Origin`. This blocks DNS-rebinding and cross-site pages from
driving the API; if you reach the API through another hostname, set `DEV_HOSTNAME` to it.

### Mac AirBook Card Studio (native `.app`)

CardVault ships as a native macOS app via Electron. Run it as a single double-clickable `CardVault.app` instead of opening a browser tab.

```bash
npm install                    # Install (rebuilds better-sqlite3 for your toolchain)
npm run mac:dev                # Dev: hot-reload Vite UI inside an Electron window
npm run mac:build              # Build: produces CardVault.app (universal arm64+x64)
npm run mac:build:arm64        # Apple Silicon only build (smaller, faster)
npm run mac:verify             # Sanity-check the built .app (Info.plist, asar, launch)
```

The packaged app lives in `dist-electron/`. SQLite data and your `.env` are stored in `~/Library/Application Support/CardVault/` so they survive app updates. The first launch copies `.env.example` there as a starting point.

The Mac build declares camera access and Continuity Camera support. Allow camera access when prompted.

The Python `cv-service` is **not** bundled — start it separately on `:8000` when you need centering analysis. The Mac app gracefully reports it as offline otherwise.

### Windows desktop app

On a Windows x64 PC with Node 22 or later, run `npm ci`, then `npm run win:dev` for development or `npm run win:build` for an NSIS installer in `dist-electron/`. The desktop app serves the UI and API on the computer’s loopback interface. Run the native build on the target platform.

### Use an iPhone from the computer

1. Mount the phone so the rear camera faces the card. On a Mac use [Continuity Camera](https://support.apple.com/en-us/102546). On Windows open [Camo Camera and Camo Studio](https://camo.com/support/how-to/use-iphone-as-webcam), pair over Wi-Fi or USB and select the phone in Camo Studio.
2. In CardVault choose **Home → Scan a batch → Connect iPhone**. Allow camera access. The computer may briefly open its default camera to reveal the list of devices. Check the source name and preview, especially when using Camo. If several sources match, select the desired device and reconnect.
3. Rotate or crop on the computer. These changes apply to the saved video frame. Reset framing to request a full still photo if the camera offers one. The driver determines which focus, exposure, zoom and lighting controls appear.
4. Click the preview and press **Space** for the front, flip the card and press **Space** for the back. Wait for the saved count to advance. The next card starts with the front. Choose **Review** when finished or **Disconnect** to release the camera.

Unshared batches stay on the original device. For a hardware check on each system, verify the actual source, readable card text, orientation, front/back pairing, a second card without reopening the camera, recovery after disconnection and the saved pair after reopening Batch.

### Identify a stack with minimal API usage

1. In **More → Settings → Reference checklists**, import a UTF-8 CSV, TSV or JSON array. Choose **Preview checklist** before saving. CardVault accepts up to 50,000 rows and 12 MB per file. A single-set checklist can contain only the player and card number if you enter the set and year in the preview form. Retain leading zeros by keeping card numbers as text.
2. In **Scan** or **Batch**, select **Local OCR only** for zero API usage during identification. Turn on **Auto-identify new pairs** and capture fronts and backs in order. You can also import paired files in Batch.
3. Use **Check matches** to review uncertain finishes, conflicting details and unreadable cards. Enter corrections and verify condition on each physical copy. For unresolved cards, you can switch to **OCR then OpenAI** and press **Identify selected**. It skips named cards and existing suggestions. Changing providers turns off automatic sending until you enable it again.

Example checklist

```csv
Player,Set,Year,Card Number,Type,Artist,Design Year,Variant,Note
Example Player,Example Series,2024,007,sports,Example Artist,1984/87,Blue,Horizontal
```

Use **Year** for the issue year. **Artist**, **Design Year**, **Variant** (or **Parallel** or **Finish**) and **Note** are optional reference fields. Keep one variant column. Reimport older checklists to index these fields. Distinct designs and finishes stay separate. Scan and Batch show up to eight options for the same identity. Check the physical card before entering a finish. Checklist details stay out of inventory, listing text and AI requests.

For **Topps Project70**, select the issue year for the stack under **Set lock** and draw the number area around the collector number. The matcher ignores the word Project70 in the locked set name when reading an unlabelled number. Explicit conflicting numbers still require review.

Without a set lock, the local English OCR worker loads when there are reference cards. A match needs one unambiguous printed collector code, full name, set and year or season. The worker can miss stylized text, glare, unlabeled numeric codes and backs with several years of statistics. Review every parallel and finish separately. Checklists are searchable on the device that imported them. They stay outside your collection, marketplace listings, sales totals and JSON backups. Keep the original files to import on a second computer. Replacing a file with the same name updates its index.

For optional cloud identification, add an **OpenAI API key** or **Anthropic API key** under **Settings → Card identification**. Keys entered in Settings are stored in the server's SQLite database. Protect the database and its copies. A configured environment key takes precedence at startup. The status display shows only a masked suffix. Saving a key does not test billing or make a model request.

CardVault checks local references and up to 500 recent results for identical photos from the selected provider on this device. A lock always checks the back first. A cloud miss can send one request with reduced copies of the front (640 px long edge) and back (960 px) to the chosen provider. The request has a 400-token output limit, no web search and no automatic paid retries. **ID Only** accepts a single front photo on demand. Keep the batch open while it processes. Leaving the view cancels pending identification without replaying it at startup. Already sent requests can still incur charges.

### Work through a box

1. Open **Batch → Set lock**, pick the checklist or enter the set and year. On a sample back, draw around just the printed number. The device remembers this area by set and year. Keep orientation and framing consistent. Each photo pair keeps the lock it started with. **Retry with current set settings** applies a correction to a failed read. The number and printed name must agree with one reference. Check every finish yourself.
2. In **Automatic storage locations**, enter a prefix such as `Box A-` and a starting number. New photos get the next free location, such as `Box A-001`. Each browser keeps its own counter. Use separate prefixes across computers to avoid collisions.
3. Choose **Photograph cards → Start hands-free** with a fixed camera and an empty, plain mat. Leave a contrasting margin around the card. Wait for the flip prompt, show the back, then remove the card after the save. If glare or similar artwork confuses detection, use the manual shutter. Review photos before listing.
4. **Exceptions** brings uncertain identities, missing photos, similar copies, special editions, failed actions and potentially valuable cards together. **Check base cards together** lets you inspect and confirm straightforward matches individually in a grid. Condition remains a separate inspection.
5. Enter postage, packaging, buyer shipping and asking prices. The adjustable C$5 target is the amount you aim to keep on a single after those costs and marketplace fees. It is a sorting preference. The separate C$50 value threshold flags cards for closer review. A card's own minimum proceeds can block its draft.
6. **Selling plan** suggests player, team or bulk groups for low returns. Comparable base copies can share a quantity suggestion after separate review. Save a group draft to reserve the copies. Use **Group drafts** to review cards, export the draft, record a paid lot or partial quantity, or release the reservation. Publish and manage external group listings separately.
7. After a sale, use the **Picking list** on Home or in Sales to pull paid, unshipped cards by location. The printed list keeps order references. Checking a row never marks an order shipped.

### Check batch performance

Choose **Start timer** in Batch to measure work from capture through review and save. Focus on one exception at a time to see where your minutes go. **Finish timing** shows the pace per 100 saved cards. [How intake timing works](docs/Batch-Intake.md#time-a-stack)

Return to **Batch** after capture. The dashboard covers photo cards still in this queue, including saved drafts until you clear them. Filters and selection do not change it. Retaking a photo clears the old result. A retry replaces it.

- **Local matches** measures how many completed reads matched on this device. Failed reads stay in the denominator. The summary also shows matches that reused earlier results without another API call.
- **Reviewed accuracy** compares the suggested name, set, issue year and card number against the values you confirmed. Only complete pairs of identities count. Corrections count after you confirm again. Finish and condition still need separate inspection.
- **Average ID time** includes photo loading, recognition and provider waits for timed results and failures. It excludes time spent waiting in the queue or handling cards.
- **Est. API savings** values local or reused results from OCR then OpenAI at the current calculator cost for one photo ID. Local-only mode, Anthropic, price lookups and older rows without a recorded mode are excluded. Use the device usage panel for reported consumption.

### Control OpenAI usage

Expand **OpenAI · Batch cost calculator** in **Batch** or **Scan**. You can plan a batch offline without an API key. The calculator never submits cards or changes identification settings.

- **Plan a batch** shows estimated USD and CAD for one card, 100, 1,000, 10,000 and your chosen count. **Use selected count** copies the number of selected unfinished cards. Set **Local matches** to the percentage covered by free OCR, checklists or reused results. For local-only identification, set it to 100%. Paid searches per 100 cards are independent of identification. Count unique version and condition combinations after excluding prior-sale matches. Fractional counts represent averages.
- **Edit token estimates & rates** adjusts the expected tokens for both high-detail images together, prompt, output and sales research including search results. The initial 1,200 image tokens and C$1.40 per US$1 are planning assumptions. With no local matches or searches, the default model projects US$0.27 for 1,000 cards. **Use recorded averages per request** replaces the token estimates separately for each activity as samples arrive. The plan still prices one web search per paid lookup.
- **Recorded on this device** shows reported tokens since reset, including errors with usage data. The cost estimate uses current calculator rates, counts reported cache reads and writes within input, and assumes ordinary pricing for missing cache details. Each research response without search counts adds one assumed search. Other devices, unreported usage, Anthropic, taxes and exchange fees are excluded. Check your OpenAI bill for actual charges.
- **Warn at (CAD)** defaults to C$5 since reset. It flags recorded estimates and projections that reach this amount, including the paid search preview. For **Identify selected**, the warning assumes every eligible photo needs OpenAI. Warnings never stop requests. Set zero to disable them. **Reset token counts** preserves calculator preferences on this device.

The calculator uses [GPT-6 Luna standard rates](https://developers.openai.com/api/docs/models/gpt-6-luna), [30-minute cache writes](https://developers.openai.com/api/docs/guides/prompt-caching) and [web search fees](https://developers.openai.com/api/docs/pricing) checked December 22, 2026. CardVault sends individual Responses requests, so the Batch API discount does not apply.

For an optional check, confirm the version and inspected condition. Open **Price research** in Batch to review the selected cards. Flag an ordinary card from its details or choose a high-value or unusual unpriced copy without a previous matching sale. Matching versions in the same condition share research. **Preview paid searches** shows how many requests will be sent, including selected cards under other filters. The limit defaults to five per approval and can be set from one to ten. Each approved request uses text fields only, allows one web search and caps output at 500 tokens. See [OpenAI pricing](https://developers.openai.com/api/docs/pricing) for search and token charges. Research never fills an asking price. Inspect the linked sources before relying on a reported sale. You can also open sold listings on eBay Canada manually. The separate Anthropic photo pricing and grading actions have their own charges.

### Optional separate iPhone browser session

- Run the app on the MacBook Air with `HOST=0.0.0.0` so Vite and Express are reachable over your local network.
- Open `http://<your-macbook-lan-ip>:3000` on the iPhone when both devices are on the same Wi-Fi.
- iPhone Safari only allows `getUserMedia()` on `https://` or `localhost`. When testing over a LAN IP, use the app's `Upload` buttons to open the rear camera instead of the live camera preview.
- If you use eBay OAuth, set `EBAY_CALLBACK_URL` to the same host you opened in Safari and use your app's RuName for `EBAY_RU_NAME`.

### Trusted HTTPS For Live Camera

- One-command Mac setup:

```bash
npm run setup:mac-iphone-https
```

- Install `mkcert` on the MacBook Air and trust its local CA.
- Generate a cert that covers your Mac's Bonjour hostname and local IP. Example:

```bash
mkdir -p certs
mkcert -key-file certs/cardvault-key.pem -cert-file certs/cardvault-cert.pem localhost 127.0.0.1 ::1 cardvault.local 192.168.1.25
```

- Copy the generated file paths into `.env` using `SSL_KEY_FILE` and `SSL_CERT_FILE`.
- Keep `HOST=0.0.0.0`, then run `npm run start:secure`.
- Open `https://cardvault.local:3000` or the exact host covered by the cert on the iPhone.
- For the iPhone to trust the site, install and trust the mkcert root CA on the phone as well. After that, Safari should allow the live rear camera path.
- The setup script auto-detects the Mac's Bonjour hostname and LAN IP, writes the HTTPS env vars into `.env`, and prints the `rootCA.pem` path you need to AirDrop to the iPhone.

### API

| Endpoint | Description |
|:---------|:------------|
| `GET/POST /api/items` | Collection catalog |
| `GET/POST /api/sales` | Sales records |
| `GET/POST /api/listings` | Active listings |
| `CRUD /api/trades` | Trade log |
| `CRUD /api/watchlist` | Price alerts |
| `CRUD /api/gradings` | Grading submissions |
| `GET/POST /api/ref/*` | Reference data (leagues, sets, players, parallels) |
| `POST /api/migrate` | Import localStorage data to SQLite |
| `GET /api/ai/status` | Masked provider status |
| `POST /api/ai/key` | Save an OpenAI or Anthropic key under protected configuration |
| `POST /api/ai/identify` | Identify a front and optional back with the selected provider |
| `POST /api/ai/research` | Check completed sales using approved text fields and one OpenAI web search |
| `POST /api/ai` | Anthropic pricing and grading proxy |

### All Features

Home shows your estimated collection value and outstanding orders. Start with **Scan a batch**
or **Add photos or resume batch**, then open **Prepare cards** to select inventory,
review asking prices and inspected conditions, and save eBay Buy It Now drafts
together. Shipping is entered once per batch and remembered on this device.
Draft edits and retry IDs survive navigation and reloads on the same device.

The home screen separates draft review, confirmed live listings, and paid orders
to pack and ship. It prioritizes paid orders and publication exceptions; every
listing/order opens directly in Sales. **Review & publish** opens each eBay draft
with an editable title, description, asking price, shipping and inspected condition.
Add or replace front/back photos, then save your eBay Canada selling policies and
ship-from postal code once. **Save & check with eBay** uploads both photos and
checks the exact fixed-price listing without publishing it. Review the checked
photos, policy names, prices and Sandbox/Production environment, then explicitly
approve **Publish checked listing**. Edits, expired checks and changed account or
policy details require another check. Uncertain listing-creation outcomes still
require checking Seller Hub before recovering a draft for another attempt.
Collection analytics and advanced automation remain under the expandable
**Collection insights and advanced tools** section. Price estimates are still
unverified, and batch draft creation never publishes to a marketplace.

- [Batch intake](docs/Batch-Intake.md) covers keepers, individual drafts, lots, quantities, shared batches and switching devices. Preparing drafts never publishes them.
- **Scan** — 4-step workflow: photograph, AI identify, edit details, create listing
- [Collection and pricing](docs/Collection.md) covers individual and bulk edits, paired photos, locations, variants, duplicate copies, checklist completion and sale evidence.
- [Seller orders](docs/Seller-Orders.md) covers eBay account sync, unmatched orders, combined parcels, tracking, refunds, expenses and payouts.
- **Batch** — Camera and drag-and-drop photo intake share the selling queue, preserving unresolved work and reviewed drafts
- **Sets** — Completion tracking with progress bars per set
- **Grading** — PSA/BGS/SGC/CGC submission tracker with status pipeline
- **Watchlist** — Price target alerts with one-click refresh
- **Trades** — Log trades, calculate net balance per partner
- **Export** — CSV, eBay File Exchange bulk upload, printable insurance reports
- [Backup and recovery](docs/Backup-and-Recovery.md) covers manual and daily full snapshots, verification and recovery into a new directory. JSON remains available for portable collection data.

Collection value covers cards still owned. Estimated gain/loss compares only owned
cards with both a price estimate and a recorded cost; the overview shows how many
cards are included. Unpriced cards stay at the end when sorting by value. General collection exports cover the full collection. The [eBay export](docs/eBay-Bulk-Upload-Guide.md) includes only eligible rows that you select and review.

### Canadian Focus

All prices in CAD. Canada Post shipping rates built in. eBay listing generator with Canadian options.

---

*Built by Scott Morley*

### Selling workflow safety

Batch sessions retain unfinished scans locally and can share them through the private server. Retry an interrupted save in the same queue to reuse its original IDs. Choose the inspected condition explicitly. AI prices remain unverified estimates. New listings are drafts until a marketplace confirms them.

Preparing shipping can buy postage when a provider is connected. After a real
label purchase (or using your own postage), use **Confirm dispatched** only after
handing the package to the carrier. Check eBay/carrier history before retrying an
uncertain publish or label purchase. See [the safety notes](docs/Selling-Workflow-Safety.md)
for state contracts, test coverage, and remaining work. The
[draft review notes](docs/Selling-Draft-Review.md) cover the latest review flow and
current eBay publishing limitations. See [checked eBay publication](docs/eBay-Checked-Drafts.md)
for setup, supported policies and the sandbox acceptance checklist.

### Reviewed batch publication

Open **Batch → Check and publish saved drafts** to load eBay Canada business
policies, check up to 25 raw sports-card fixed-price drafts, review the exact
definitions and explicitly approve publication. Checking uploads photos and
validates but does not list anything. Results and unfinished approvals persist on
the server; uncertain outcomes never automatically retry. Begin with sandbox and
see `docs/Batch-Publish.md` for shipping constraints, recovery and test limitations.

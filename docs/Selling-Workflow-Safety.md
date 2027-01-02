# Selling workflow safety

## Intake and recovery

Use **Home → Scan a batch** to capture a stack. **Batch** reopens the same queue on this device. IndexedDB keeps unfinished scans and photo pairs on the current browser. Finish the save before closing the app. The single-card Scan screen remains separate.

Server reads update only the collections that returned valid rows. A failed read keeps the previous view. Use **Retry refresh** in Sales to try again. Edits are recorded locally before transmission. **Reconnect** checks for changes and retries outstanding work. If both copies changed, back up the local data and review both versions before choosing **Use server version**. Avoid editing the same card simultaneously on multiple devices.

A JSON backup contains the eight record collections, profile and referenced card photos. Missing photos stop the backup. A connected restore verifies photo bytes and inserts missing rows in one database transaction. Conflicting photo IDs and overlapping sale links stop the restore. Uploaded photos can remain if a subsequent database write fails. Existing rows stay unchanged. An empty database also receives the profile. Reconnect before restoring linked sales and orders.

For a complete recovery, quit CardVault, back up the SQLite database directory including its images and preserve the original browser profile. JSON excludes publication checks and history, channel events, order-line reservations, shipment records, labels, credentials, pending changes and unfinished batch sessions. Check existing marketplace activity and postage before acting on a JSON-only recovery.

Saving removes only successfully persisted cards. Unidentified cards, review
matches, failed identifications and failed saves remain. Stable intake IDs are
also used for item/image writes, so a retry upserts rather than intentionally
creating another inventory record. Server saves wait for actual photo uploads.
Local storage errors are shown rather than presented as complete saves.

High model-confidence matches can be ready for inventory; medium/low confidence
requires review. This is not calibrated probability or authentication. Select the
condition inspected for the ready cards explicitly. Parallel and price-source
results are retained. AI price results are labeled unverified estimates, not
verified sold transactions. Optional storage location follows cards into order
picking. Unknown acquisition costs are flagged in estimate metadata; the existing
numeric cost schema and all historical profit analytics have not been redesigned.

## Draft versus live

New local listings from Scan, Sales, or card-detail quick creation are drafts.
Creating a draft does not mark the card live. The active sales workspace includes
both drafts and live listings with separate labels. A real, non-stub external ID
and appropriate publish status are required for the client to call a listing live.
Disconnected eBay publishes leave drafts and a queue action, not fake live success.

Fixed-price eBay publication uses the existing Trading create operation directly;
it never falls back to another create API after an uncertain response. Outbound
eBay requests have timeouts. The server records `publishing` before calling eBay,
reuses confirmed IDs and retains ambiguous outcomes as `publish_unknown`.

**Before retrying an unknown outcome, check eBay Seller Hub for the listing.** The
review-and-retry action requires explicit confirmation that it was not published.
An active publishing claim cannot be overridden for 120 seconds. This prevents
ordinary overlap/retry duplicates; it does not reconcile an unknown remote listing
by itself or guarantee safety when someone incorrectly confirms a retry.

Missing order results preserve existing channel states. Sync reconciliation
blocks a sold/ended channel from reverting to active, revised, or draft.

## Recording a sale

Manual confirmation stores the sale, order, tracking and card state together. Retrying a lost reply reuses the same IDs. A manual entry records payment locally. Connected sellers get [automatic eBay order checks](Seller-Orders.md) while the app is visible. A seller can also refresh in Sales. A matched order with several cards shares a parcel, with one sale per card. Unpaid, unclear, refunded and cancelled orders stay out of the shipping queue. Use the statement form in Sales to reconcile fees, payouts, item refunds and physical returns. Confirm ambiguous matches in Seller Hub.

## Shipping and fulfillment

| Evidence | Stored state | What it does not mean |
| --- | --- | --- |
| Rate/planning service only | Label `pending`, shipment `pending` | No purchase, tracking, real label or dispatch |
| Provider-confirmed label artifact | Label `purchased`, shipment `label_purchased` | Not handed to the carrier |
| Ambiguous purchase result | `purchase_unknown` / exception | Not proof that the carrier did not charge |
| User confirms actual carrier handoff | Shipment/order `shipped` with dispatch timestamp | Not proof of delivery |

No fallback tracking number or example label path is generated. Untracked postage
remains untracked. Planning rates are estimates and are not posted as actual costs.
Label requests require payment. A durable purchasing claim prevents overlapping
requests from buying twice, including across separate API requests.

After an uncertain or failed purchase, check the provider purchase history before
using **Review and retry label**. The API requires both a retry request and an
explicit no-existing-label confirmation. Active claims have a 120-second guard.
The **Confirm dispatched** action is separate and requires explicit physical
handoff confirmation. Entering a tracking number while recording a sale no longer
marks the order shipped. Dispatch confirmation records the physical handoff locally. For a verified eBay order, use **Send tracking to eBay** separately to report the fulfillment. Review the order, environment and tracking number first. See [seller orders](Seller-Orders.md) for combining orders and recovering from uncertain uploads.

Legacy shipment rows, including any old synthetic labels/tracking, are **not**
automatically identified or repaired. Review suspicious existing records against
the carrier before relying on them. Existing provider connection-test behavior is
not generally converted into a side-effect-free probe in this change.

## Validation

Run `npm test`, `npm run lint` and `npm run build`. With Chrome installed, run `npm run test:browser` against that build. Set `CHROME_PATH` to use another Chromium executable. The browser suite uses temporary SQLite databases, local test photos and simulated failures.

Before live sales, check the [eBay sandbox procedure](eBay-Checked-Drafts.md), [batch recovery](Batch-Publish.md), physical camera access and the carrier account. An ambiguous label may require manual reconciliation with the provider.

## Release review follow-up

Carrier requests are capped at 60 seconds, below the 120-second claim lifetime.
An in-process purchase remains locked until it settles. Ready listings retain
the draft inventory marker, and a failed legacy batch removal stays visible.

# Seller orders

## Import and match eBay orders

Connect eBay in Settings. While the app is open, online and visible, CardVault checks the linked account every five minutes. It checks again when you return to the app or reconnect. Closing the app stops automatic checks. The Sales header shows the environment, last successful check, recent error and unmatched order IDs.

The first check requests orders modified in the last 89 days, up to 100 pages of 200. Later checks overlap the previous successful window by five minutes. Each completed page is saved atomically. A failed page leaves the checkpoint unchanged. Use **Sync orders** to retry or **Recheck 89 days** after fixing a listing link. Verify older orders or larger backlogs directly in Seller Hub.

- A real eBay item ID takes precedence. An exact CardVault SKU is used only when the order line lacks the item ID. Disconnected and CSV-only drafts provide no evidence of a sale.
- A fully matched paid order creates one sale per physical card, all on the same order. An unpaid order reserves the matched items without booking new sales. Ambiguous matches, duplicate copies of the same physical card, unsupported quantities, non-CAD prices, or conflicting fulfillment evidence hold the order for review.
- The unmatched list retains IDs until a later successful match. Verify them in Seller Hub. A different account authorization has a separate checkpoint and list. Changing authorization can require review of prior orders.
- Sync a live listing before trying to record a sale on another channel. If the card sold elsewhere, verify and end the exposed listing first. Check any independent marketplace or partner listings yourself. CardVault cannot withdraw external listings automatically.

## Pick and ship

Open **Sales → Orders**. Pick every physical card in the parcel. Check the order and payment status again before handing it to the carrier.

1. To buy a label, review the destination and enter measured package weight in ounces. eBay destinations are read directly from the order and rechecked before purchase. Manual orders require address entry. Native Canada Post requests need the sender name, ten-digit phone, complete return address, a street, city, province, country and postal code. A planning rate is an estimate. Check provider purchase history before retrying an uncertain charge.
2. For separate eBay orders in one parcel, obtain one tracked label outside CardVault. Choose **Record dispatch** and select the other pending orders from the same buyer. Enter the shared tracking number, carrier and total costs once. CardVault verifies the recipient and address on every order and splits the total by sale value to the cent. Combining orders is unavailable after a label purchase.
3. Confirm dispatch only after handoff. Enter actual postage if the carrier supplied no charge. Record packaging separately. An order becomes shipped locally at this step.
4. Choose **Send tracking to eBay** for each eligible order, including each order in a combined shipment. Confirm the environment and tracking number. CardVault submits the exact line IDs and quantities and requires an eBay shipment receipt. Handle untracked shipments in Seller Hub.
5. If eBay does not acknowledge the upload, use **Check receipt** to look for the exact tracking number and lines without creating a fulfillment. Check Seller Hub before authorizing another attempt. Retrying requires an empty eBay shipment list, a two-minute wait and explicit confirmation.

## Reconcile a statement

In **Sales → Orders**, open **Fees, refunds and returns**. Enter cumulative CAD amounts for the entire order. Enter the item refund, fees after credits and final payout after refunds and fees. Record missing acquisition costs where available. Enter zero only for a verified free acquisition. Confirm the return state. Saving updates local bookkeeping and records a revision. Refund buyers through the marketplace itself.

The original gross sale stays on file. Revenue deducts each order's item refund once. Profit starts with the final payout and subtracts acquisition cost, actual postage, packaging and grading. Missing payout or cost keeps profit pending. A full cancellation before shipping or a fully refunded parcel marked received releases the original acquisition cost from this sale. Returned cards stay out of available stock until inspected. A partial refund needs statement review. Reporting applies adjustments to the original sale month.

## Restock a return

After physically receiving the entire order, record the full item refund and choose **All cards received**. Reopen **Fees, refunds and returns**, select only the inspected copies, enter the storage location and choose **Return selected cards to inventory**. This step is optional. Leave damaged or disputed cards out of stock.

Each selected copy gets a linked inventory record carrying its identity and acquisition cost. The original remains sold, including its order, fees, postage and refund. Repeating the request cannot create another copy. Review the returned card's condition and add current photos in Collection before preparing another listing. This action does not publish anything or send money.

## Restoring a backup

A full server backup preserves seller history, provider links, label claims and all adjustment revisions. Portable JSON carries only the included items and records. If it includes the order, sales and return links, the latest statement and existing restock receipts are retained. Restored open paid marketplace orders and orders with a purchased or uncertain label are held for review. Check Seller Hub and the carrier before shipping or buying postage.

## Local verification

Run `node --test tests/ebayOrderLifecycle.test.js tests/manualSale.integration.test.js tests/salesViewState.test.js tests/shippingProviderLifecycle.integration.test.js`. These tests use temporary SQLite databases, local provider fixtures and simulated eBay responses. Before live use, verify the full order, address, label and tracking workflow with an authorized sandbox account.

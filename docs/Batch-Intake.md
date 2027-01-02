# From a stack of cards to inventory and sales

Open **Batch** for photos, manual entry or existing inventory. One queue can hold cards you plan to keep, sell individually or group together. Each physical card retains its own ID, photos, acquisition cost and location.

## Add and review cards

1. Choose **Photograph cards**, **Add manual card**, **Import photos** or **Add cards already in inventory**. For paired imports, check **Front/back pairs in selection order** first. Select the first front, first back, second front, second back and so on. An odd count stops the import before any pair is saved. Otherwise, each imported file becomes a separate front.
2. Check the set, storage sequence and identification settings before capture. Use **Save front only** or **Save and pause** before leaving the camera with an unfinished pair. Waiting for the saved count protects a capture from being lost when closing the browser.
3. Review each card's identity and variant. Leave an unknown acquisition cost blank. Enter zero for a free card. Record grading company and grade together. Check the serial number and physical location of each copy.
4. Select new cards and choose **Keep selected** or **Sell selected**. You can also change one row at a time. Actions include selected cards under other filters. Existing inventory is already saved and cannot be added twice.
5. Check the totals by **Save selected**. Only ready rows are processed. Review errors in the queue and retry. Saving does not publish.

| Destination | What the seller reviews | Result |
| --- | --- | --- |
| Keep in collection | Name and exact identity. Photos, condition and costs are optional. | One inventory card. Unconfirmed condition remains unknown. |
| Individual draft | Identity, front and back photos, inspected condition, asking price, buyer shipping, postage and packaging, minimum proceeds and buyer-facing text. | One inventory card and one linked eBay fixed-price draft. |
| Lot or quantity draft | Every identity, photo pair and inspected condition, then one group description, price and buyer shipping charge. | A separate group draft that reserves the physical copies on the server. |

Individual drafts can be checked in **Sales** or **Batch → Check and publish saved drafts**. [Reviewed batch publication](Batch-Publish.md) describes the eBay Canada limits, provider requests and final approval. **Scan → Save & review eBay draft** opens the individual draft in Sales. A failed scan save retains the editor for retry.

## Time a stack

Choose **Start timer** in Batch before you begin handling cards. Leave it running through capture, review and save. Pause for breaks and any waiting you want to exclude. Switching away from Batch or hiding the browser tab pauses the timer. The latest result for each batch stays in this tab until you start a new timer or close the tab.

Choose an exception such as **Read failed** in the timer to work through just those cards. Each option shows the remaining count and total time you spent in that filter. The longest timed category appears first. If a card has several problems, only the active filter gets the time. When the last matching row clears, the timer returns to general work. Choose **Show all cards** to leave the filter. Filtering preserves selections, so check the selected count before applying changes.

Choose **Finish timing** after saving. If you timed exceptions, the result highlights the longest review and suggests a change for that issue. The pace is timed minutes and seconds multiplied by 100 and divided by distinct physical cards saved while the timer ran. Keeps, individual drafts and each copy in a group count. Previously saved rows, failed saves and saves while paused add nothing. Clearing saved rows leaves the count intact. Compare similar stacks and use the same pause rules each time. Average ID time still measures identification separately.

## Switch devices

Use the [same private server](Private-Hosting.md) on both devices. Separate app installations have independent data.

1. On the first device, wait for identification and saving to finish. Open **Share or resume a batch → Share batch**. Photo uploads finish before the server accepts the queue. Check that a revision appears.
2. On the second device, choose **Refresh batches**, then **Resume** for that batch. Verify both photos and storage locations. Opening a batch never starts paid identification or marketplace publication.
3. After editing, choose **Update shared batch** before changing devices. Saving cards from an already shared batch also updates its server copy. Unfinished group text and prices travel with the queue. The next device must confirm its review before saving a group.
4. If another device changed the queue, resume the newest revision. **Open local copy** accesses the previous unsent edits on that device. Compare and reapply needed edits to the newest copy. Conflicting versions never merge automatically.

The browser still saves a working copy in IndexedDB. **Start another batch** sets aside unfinished local work. Clearing browser data can remove unsent changes. A shared queue needs a connection for card saves. Unshared queues can save individual cards and drafts locally for later sync. Check inventory and photo sync after reconnecting. Copying a queue does not transfer provider credentials, checklist installations or device consent settings.

## Make a group draft

Select at least two selling cards. Choose **Make a lot** for cards sold together at one price, or **Group matching copies** for interchangeable copies priced individually. You can also hold a suggestion in **Selling plan → Lots and quantity listings**. A hold excludes those rows from individual drafts. **Export packing list** produces a picking aid for a hold.

A quantity draft requires matching ungraded base cards with the same identity and inspected condition. Include set, year and card number. Serial-numbered, graded and variant cards cannot enter a quantity draft. Give each copy its own front and back photos.

Under **Selling plan**, review the group, confirm the terms and choose **Save lot draft** or **Save quantity draft**. This step requires the server. Reserved cards are unavailable for separate listings and sales. Under **Group drafts**, **Review copies** shows the cards and locations. **Release reservation** returns the remaining copies to inventory after you check that no outside listing depends on them. Clearing a finished queue entry leaves the reservation in place.

### Export and payment limits

- **Export draft CSV** creates one offer row with a private JSON manifest of physical copies, storage locations and photo IDs. It includes neither image files nor public URLs. Keep the manifest private. This file requires mapping and review before external use.
- Group drafts do not create live eBay listings or automatically update external quantities. Checked eBay publication supports eligible raw sports-card singles, one copy per listing.
- For a paid sale outside marketplace sync, choose **Review copies**. A lot sells together. For a quantity draft select the physical copies sold. Enter the actual card total across those copies, the buyer's shipping payment and fees in CAD. Adjust any external listing, verify payment and choose **Record paid group sale**. Avoid recording orders already imported by marketplace sync.
- Sales receives one paid order and one sale line per copy. Card proceeds are split evenly to the cent. A lot allocation is excluded from Batch single-card comparisons. Missing acquisition costs keep line profit unknown. Record actual postage in Sales when shipping. Unselected copies stay reserved.

## Verify locally

From the repository root run the focused integration tests with a temporary database and synthetic images.

```sh
node --test tests/batchIntake.integration.test.js tests/batchDraft.integration.test.js tests/scanPublish.test.js
```

The tests cover paired selection, mixed keep and sell saves, stale devices, lost responses, conflicting photos, reservation guards and partial quantity sales. For a device check, repeat an intake with two browsers pointed at the same test server. Verify both photo sides after resume and confirm that a stale edit cannot overwrite the newer revision. Hardware capture, actual carrier charges and live provider publication require separate verification.

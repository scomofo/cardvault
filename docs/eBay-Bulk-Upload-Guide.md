# Review eBay CSV rows

**Each Add row asks eBay to create a listing.** Downloading the file creates no live listing and reserves no inventory. Uploading a file twice can create duplicate listings. Keep the private collection CSV separate.

## Prepare the cards

Choose **Collection → Review eBay CSV**. In Dealer mode, select the inventory first, choose eBay, then open **Review eBay CSV**.

The form accepts raw sports singles with a name, year, set, card number, inspected condition and separate front and back photos. Save corrected details through **Edit card**. Finish syncing both photos to the CardVault server. Sold, listed, reserved and drafted copies are excluded. Review existing drafts in Sales.

## Review and download

1. Choose CAD or USD, enter the Canadian shipping origin, shipping service code and buyer shipping charge. Enter zero for free shipping. Changing these settings clears row approvals.
2. Search for a copy and select it. Check the title and seller-assessed condition. Enter an actual asking price in the selected currency. CardVault performs no currency conversion.
3. Confirm the physical copy, condition and price for each row. Use **Selected** to review the entire selection across pages. You can download up to 100 copies per file.
4. Choose **Download reviewed rows**. The server checks the current inventory, reservations, order links and photo files. If a copy changed, refresh the collection and review the affected rows again.

## Before uploading to eBay

Use the file as a worksheet for your current Seller Hub template. The export proposes fixed-price sports singles, quantity one, good until cancelled. It includes the reviewed price, condition and shipping information. It omits private storage details, acquisition cost and local photo addresses.

- Download the current upload template for your selling site and category from Seller Hub. Verify category, required item specifics, card condition descriptors, currency, shipping service, handling time, returns, fees and account policies. Site requirements can change.
- Supply publicly accessible direct photo URLs in the template's image fields. Match both sides to the exact copy. CardVault does not host the images publicly. Never expose the vault server or private backup to supply photos.
- Check the resulting titles and descriptions, especially variants, serial numbers, leading zeros and long names. Confirm every copy is still available and absent from active listings.
- Validate a small file first. Check the upload report and reconcile the resulting listings with your inventory before retrying any rows. A downloaded CSV carries no automatic publication or order confirmation.

This workflow has automated checks against local fixtures. Acceptance by a live Seller Hub account depends on its template, site and policies. For the connected listing workflow, see [checked eBay drafts](eBay-Checked-Drafts.md).

# Collection and pricing

## Find and edit a copy

Use **Collection** to search across your inventory. For example, store `Box 27 · Divider B` in **Storage location** and search for `divider 27 #007`. Combine search with a binder, ownership filter or **Duplicate copies**. The list and grid show 48 copies per page. Type a page number and press Enter to jump.

Open a card and choose **Edit card**. You can replace either photo, correct the year, set, number, parallel and serial number, record professional grading details, and add acquisition information and notes. Use a blank cost for unknown and zero for a gift. A blank condition means uninspected. Enter the grading company and grade together. Inspect both sides yourself before recording a condition.

- Changing identity, condition or grade clears the current estimate. Review any existing draft description after a correction.
- Listed, sold and group-reserved copies keep their identity and photos locked. You can still maintain storage and acquisition details. Editing acquisition cost does not recalculate settled orders.
- If another device changed the copy, reload and review the latest details before retrying. Offline changes are local until sync succeeds.

Choose **Bulk edit / move** and select individual cards across pages. **Select this page only** replaces the selection with eligible copies on the current page. Check the count and changes before confirming. Blank fields stay unchanged. A cost applies to **each** selected card. The server applies up to 100 edits in one transaction. Offline edits are limited to 20 copies at a time.

## Measure set completion

1. Open **Settings → Reference checklists → Import a checklist**. Use the sample CSV or supply UTF-8 CSV, TSV or a JSON array with name, issue year, set and card number. Include one variant column for parallels. Preserve leading zeros. Each file can contain up to 50,000 rows and 12 MB.
2. Preview and save the file. To use the same list on another device, choose **Share checklist**. On that device, open **Shared checklists** and choose **Save to device**. Download it again after any shared update.
3. Open **Collection → Set checklists** and select the reference file. A print is identified by year, set, name, card number and variant. A blank variant means base. Repeated checklist rows count once and sold cards do not count.
4. Expand a set to search missing prints, download a missing-card CSV or locate duplicate copies. The completion percentage uses the selected reference file as its denominator. Without one, you see owned counts only.

## Check the value

Collection values are estimates in CAD. Sold copies are excluded. Coverage shows how many owned copies are priced. Estimated gain or loss includes only copies with both a usable valuation and known cost.

Open **Value and evidence** on a card to inspect the sources.

| Evidence | How to read it |
| --- | --- |
| Active eBay Browse asks | These are search results. They may include other versions and never set collection values or recommendations. |
| Matching paid sales | Linked, paid single-copy sales from this vault. Group allocations are excluded. |
| Seller-reviewed sale | Supply a completed CAD sale amount, source date and HTTPS link. Verify the card, version, grade or condition and sale amount before confirming. |
| Seller estimate | Enter your own dated estimate. This changes the value of your copy without creating a sale or changing a listing. |
| Provider matches | Individual dated CAD sales with matching identity. Two or more matches can supply a median estimate and pricing recommendations. Seller-entered and imported values are preserved. Confidence reflects sample size. |

**Settings → Pricing Data → Refresh price references** checks up to 500 owned copies per run, starting with the oldest references. Results are cached for 24 hours by default. The screen distinguishes unavailable sources, failures, cached data and fresh results. No configured provider or no qualifying sales can leave a card unpriced.

The optional SportsCardsPro adapter expects a compatible service at `SPORTSCARDSPRO_API_BASE`, with a bearer token in `SPORTSCARDSPRO_API_KEY`. The service must support `POST /pricing/lookup` and return a `comps` array with structured identity, `status` of `sold`, `currency` of `CAD`, integer `compPriceCents`, `compDate` and a distinct HTTPS `url`. Matching checks the year, set, number, subject, parallel, serial number, raw condition or slab grade and company, plus recorded issue details. A headline price or another currency cannot supply these sales. The adapter contract has been tested with fixtures. Check compatibility with your provider before relying on live data.

**Portfolio history** shows the last synced observation for each UTC day, up to 365 observations. The server checks for changes after startup, every minute and on clean shutdown. Opening history or refreshing it records the current total. Missing days are left blank. Purchases, sales and changes in pricing coverage can all move the total.

Use **Net proceeds calculator** for a prospective sale. Enter the selling price, buyer shipping and tax, percentage and fixed fees, postage, packing, grading, advertising and other costs. The percentage fee applies to price, shipping and buyer tax. Tax passes through. Subtract the acquisition cost from net proceeds to estimate profit. Verify rates for your own account.

## Keep private records separate

The **CSV** export covers the whole catalog, including sold cards, acquisition costs and storage locations. **Insurance** prints an owned-card estimate with pricing coverage and source details. Use your print dialog to save a PDF. These reports contain private data and do not replace a full backup. For marketplace rows, follow the [eBay CSV guide](eBay-Bulk-Upload-Guide.md).

# Batch Sell v1 and current intake behavior

[Batch intake](Batch-Intake.md) is the current operator guide. The original single-card queue now also supports keep-only saves, explicit cross-device transfer, reserved group drafts and manual group payments. [Checked batch publication](Batch-Publish.md) is a separate approval step for eligible singles.

Open **Home → Scan a batch** to photograph cards or **Batch** to add photos, choose existing cards and resume unfinished work on this device. The older Tools route opens the same queue.
Single-card scanning and the existing Sales publishing controls remain separate.

## Workflow

Photograph front/back pairs, import photos, add a manual card, or select existing
inventory. Front/back import pairing is explicit and follows selection order.
Unpaired files become separate fronts. Existing inventory cards keep their IDs.
Sold, listed, drafted, reserved or already selected cards are blocked.

**Auto-identify new pairs** is optional and starts with new paired captures or
imports. Choose **Local OCR only** to check printed card backs against your
inventory, reviewed batch entries and downloaded checklists without using API
credits. Import checklists in **More → Settings → Reference checklists**. For
cloud assistance, **OCR then OpenAI** or **OCR then Anthropic** can send one
reduced photo pair on a local miss. Keep scanning while the queue processes.
**Identify selected** covers unfinished unnamed photos, including fronts only.
**Check matches** filters uncertain matches and failed reads. Replacing a photo
invalidates its suggestion and preserves your own corrections.

For keepers, confirm the identity and choose **Keep in collection**. Condition,
photos and prices are optional. For a selling draft, review the exact identity,
variant and inspected raw condition. AI identification
fills empty fields, preserves corrections and retains unverified pricing sources.
It never confirms an identity for you. Enter a price and postage estimate, then
review/edit the generated title and description. Saved presets remember selling
cost assumptions and location defaults, not a claim about inspected condition.
Applying defaults or an inspected condition to selected cards is explicit.

Use the **Needs review**, **Check matches**, **Ready**, **Lot / low return**, **Keep** and **Saved** filters. A card below the
chosen minimum proceeds stays held unless you explicitly allow individual selling.
Save the selected ready cards together. Failed and unresolved cards remain in the
queue. Saved rows open the card or individual draft. Use **Group drafts** to
manage reserved copies. Saving never calls a marketplace API. Check eligible
singles through **Check and publish saved drafts**.

Estimated proceeds use the configured fee percentage on price plus buyer-paid
shipping, minus estimated postage and packaging. Acquisition costs, tax, flat fees, promotional charges and other unmodelled
costs are excluded. The seller enters a postage estimate.

## Durability and boundaries

Queue metadata lives in IndexedDB's existing `batch_sessions` store under `selling`.
Photos are stored separately in `images`, so editing a title does not rewrite a
batch of full-size photos. Legacy `scan` and `tools` queues and their photos move in
one transaction. A malformed legacy entry aborts migration without deleting it.
Queue revision checks reject stale writes from another tab. Reloading recovers the
last saved queue after a storage or conflict error.

A completed capture pair is queued durably before capture clears it. Capture's
Review / Save and pause controls also save a pending front-only frame. Navigating
away using global navigation or closing the browser while a front is still an
unsaved camera frame does not guarantee its recovery. Queued photos and completed
edits survive ordinary navigation and reload. **Share or resume a batch**
transfers the queue and photos through the same private server. Unsent edits
remain on their original device. Browser data clearing can delete local queues.

The endpoint `POST /api/listings/draft` creates an item and a draft atomically and is
create-only. It reuses its stable item/draft IDs after lost responses, rejects
conflicting listings/marketplace activity, requires both photos to be stored,
and never overwrites existing inventory records or live listing content. Existing
inventory photos are not re-uploaded over their server copies. Edit an existing
card in Collection and reselect it to change identity, condition or photos.

Offline saves for unshared individual cards and drafts use the local sync journal.
Partial failures retain queued entries and stable IDs. Reconnect and reconcile the latest inventory
before publishing. The endpoint is available only on a server running this change.

## Validation

Node tests cover readiness, lot holds, immutable text overrides, preservation of
AI evidence/manual corrections, inventory exclusions, mixed-batch and retry
behavior, serialized edits, storage failure recovery, transactional legacy
migration, stale tab rejection, atomic draft creation, repeated/concurrent saves,
missing photos/confirmation, unchanged existing inventory and invalid input.

See [the current intake checks](Batch-Intake.md#verify-locally) for the test
command and device checks. Tests use temporary databases and synthetic images.

## Review follow-up

New inventory selections get a per-attempt draft ID, retaining ended history and
reusing only the current attempt on retries. Controlled edits appear immediately
while saving is displayed. Older writes cannot roll back newer typing. Storage
failures stop subsequent writes and restore the last committed queue until reload.

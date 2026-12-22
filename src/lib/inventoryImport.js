// Keep the same row IDs across retries. A lost response can mean the
// transaction committed, so reconcile the unfinished batch before resending.
export async function importInventory(attempt, api, onSaved) {
  while (attempt.offset < attempt.items.length) {
    const rows = attempt.items.slice(attempt.offset, attempt.offset + 200);
    let created;
    if (attempt.uncertain) {
      const existing = new Map((await api.list()).map((item) => [item.id, item]));
      const matches = rows.map((row) => existing.get(row.id)).filter(Boolean);
      if (matches.length === rows.length) created = matches;
      else if (matches.length) throw new Error("Some cards changed since the import. Check your collection before continuing.");
    }
    if (!created) {
      attempt.uncertain = true;
      created = (await api.bulkCreate(rows)).created;
    }
    if (!Array.isArray(created) || created.length !== rows.length ||
        !rows.every((row, index) => row.id === created[index]?.id)) {
      throw new Error("The server did not confirm all imported cards.");
    }
    onSaved(created);
    attempt.offset += rows.length;
    attempt.uncertain = false;
  }
  return attempt.offset;
}

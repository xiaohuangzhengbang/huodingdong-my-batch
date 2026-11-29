import { readFileSync } from 'node:fs';

export function verifyPublishHistory({ scans, store, since, draftIds }) {
  // ERP report timestamps use the store's UTC+08:00 clock.
  const time = value => Date.parse(String(value).replace(' ', 'T') + '+08:00');
  const cutoff = Date.parse(since);
  if (!Number.isFinite(cutoff) || !draftIds.length) throw Error('History scan needs draft IDs and a batch start');
  const counts = [];
  const matches = [];
  for (const status of ['0', '1', '2']) {
    const scan = scans[status];
    if (!scan) throw Error('Missing publication status ' + status);
    const pages = Array.isArray(scan) ? scan : [scan];
    const rows = [];
    let size, total;
    for (const [index, page] of pages.entries()) {
      const request = new URLSearchParams(readFileSync(page.request, 'utf8'));
      const current = index + 1;
      if (request.get('status') !== status || request.get('shopName') !== store ||
          request.get('current') !== String(current) || request.get('targetItemId') || request.get('itemName')) {
        throw Error('History request does not cover the unfiltered store status');
      }
      const response = JSON.parse(readFileSync(page.response, 'utf8'));
      size ??= Number(request.get('size'));
      total ??= Number(response.total);
      if (!Number.isInteger(size) || size <= 0 || !Number.isInteger(total) || total < 0 ||
          Number(request.get('size')) !== size || Number(response.total) !== total ||
          Number(response.current) !== current || Number(response.pages) !== Math.ceil(total / size) ||
          !Array.isArray(response.records) || response.records.length !== Math.min(size, Math.max(0, total - index * size))) {
        throw Error('Incomplete history scan');
      }
      rows.push(...response.records);
    }
    if (rows.length !== total || new Set(rows.map(row => row.id)).size !== rows.length) throw Error('Incomplete history scan');
    const times = rows.map(row => time(row.createTime));
    if (times.some((value, index) => !Number.isFinite(value) || (index > 0 && value > times[index - 1])) ||
        rows.length === size && times.at(-1) > cutoff) {
      throw Error('History scan does not cover the batch start');
    }
    counts.push({ status, checked: rows.length });
    for (const row of rows) if (draftIds.includes(row.productId)) matches.push({
      status, draft_id: row.productId, record_id: row.id, target_item_id: row.targetItemId ?? null
    });
  }
  return { match_field: 'productId', counts, matches, clear: matches.length === 0 };
}

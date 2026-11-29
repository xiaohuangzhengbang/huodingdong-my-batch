import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';

export async function publicationNetworkEntries(runner, pageId) {
  const result = await runner.step('mcp__chrome_devtools__list_network_requests', {
    pageId, resourceTypes: ['xhr', 'fetch'], includePreservedRequests: true, pageSize: 1000
  });
  return result.content.flatMap(block => (block.text ?? '').split('\n')).flatMap(line => {
    const m = /^reqid=(\d+) (\w+) https:\/\/www\.huodingdong\.com(\/[^?\s]+)(?:\?\S*)? \[([^\]]+)\]$/.exec(line);
    return m ? [{ id: Number(m[1]), method: m[2], path: m[3], status: m[4] }] : [];
  });
}

function parseJson(text) {
  try { return JSON.parse(text); } catch { return null; }
}

export function readSubmittedSkuArrays(text) {
  const root = parseJson(text) ?? Object.fromEntries(new URLSearchParams(text));
  const arrays = [];
  function visit(value, key, depth) {
    if (depth > 7 || value == null) return;
    if (typeof value === 'string') {
      if (/^\s*[\[{]/.test(value)) visit(parseJson(value), key, depth + 1);
      return;
    }
    if (typeof value !== 'object') return;
    if (Array.isArray(value) && value.length && value.every(row => row && typeof row === 'object' &&
        ('sourceModelId' in row || 'modelId' in row && 'tierIndex' in row))) {
      arrays.push({ path: key, rows: value.map(row => ({
        source_sku_id: row.sourceModelId ?? null, platform_sku_id: row.modelId ?? null,
        label: row.modelName ?? null, tier_index: row.tierIndex ?? null,
        status: row.modelStatus ?? null, prices: row.priceInfo ?? null, stock: row.stockInfo ?? null
      })) });
      return;
    }
    for (const [name, child] of Object.entries(value)) visit(child, key + '.' + name, depth + 1);
  }
  visit(root, '$', 0);
  return arrays;
}

export async function capturePublicationNetwork({ runner, pageId, evidenceDir, sourceKey, draftId, intentId, before, clickedAt }) {
  mkdirSync(evidenceDir, { recursive: true });
  const evidence_ref = resolve(evidenceDir, 'publish-network-' + intentId + '.json');
  const requests = [];
  let error = null;
  try {
    const limit = Date.now() + 2000;
    let matching;
    do {
      matching = (await publicationNetworkEntries(runner, pageId)).filter(row => row.id > before &&
        ['POST', 'PUT', 'PATCH'].includes(row.method) && row.path.startsWith('/api/product/') &&
        /(?:publish|update|save)/i.test(row.path.split('/').at(-1)) &&
        /\/(?:draft|publishRecord|publishProduct|common-product)\//.test(row.path));
      if (matching.some(row => /publish/i.test(row.path.split('/').at(-1)) && /^\d{3}$/.test(row.status))) break;
      if (Date.now() >= limit) break;
      await delay(100);
    } while (true);

    for (const row of matching) {
      const stem = resolve(evidenceDir, 'publish-network-' + intentId + '-' + row.id);
      const requestPath = stem + '.network-request', responsePath = stem + '.network-response';
      try {
        await runner.step('mcp__chrome_devtools__get_network_request', { pageId, reqid: row.id,
          requestFilePath: requestPath, ...(/^\d{3}$/.test(row.status) && { responseFilePath: responsePath }) });
      } catch (captureError) {
        error = captureError.message.split('\n')[0];
      }
      const hasRequest = existsSync(requestPath), hasResponse = existsSync(responsePath);
      const ack = hasResponse ? parseJson(readFileSync(responsePath, 'utf8')) : null;
      requests.push({ ...row, request_ref: hasRequest ? requestPath : null, response_ref: hasResponse ? responsePath : null,
        submitted_sku_arrays: hasRequest ? readSubmittedSkuArrays(readFileSync(requestPath, 'utf8')) : [],
        response_sku_arrays: hasResponse ? readSubmittedSkuArrays(readFileSync(responsePath, 'utf8')) : [],
        response_status: ack && { type: ack.type ?? null, code: ack.code ?? null, message: ack.message ?? null } });
    }
  } catch (captureError) {
    error = captureError.message.split('\n')[0];
  }
  const status = requests.some(row => row.request_ref) ? 'captured' : 'not_observed';
  writeFileSync(evidence_ref, JSON.stringify({ source_key: sourceKey, draft_id: draftId, intent_id: intentId,
    clicked_at: clickedAt, observed_at: new Date().toISOString(), status, error, requests }, null, 2) + '\n', { flag: 'wx' });
  return { status, evidence_ref };
}

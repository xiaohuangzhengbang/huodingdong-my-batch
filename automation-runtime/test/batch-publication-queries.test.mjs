import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { runInNewContext } from 'node:vm';
import { compareOnlineSkus, createBatchPublicationQueries, reconcileBatchPublications } from '../src/batch-publication-queries.mjs';
import { createBrowserHelpers } from '../src/browser-steps.mjs';
import { createPublicationReconciler } from '../src/receipts.mjs';

test('online SKU audit joins source IDs even when tiers are reordered and a variant is missing', () => {
  const onlineRow = { id: '100000000000000003', itemId: '100000000000000004', platformShopId: '11', region: 'MY' };
  const sourceInfo = { sourcePlatformCode: 'pdd', sourceId: '200' };
  const sku = (sourceModelId, originalPrice) => ({
    sourceModelId, modelName: 'option ' + sourceModelId, modelStatus: '1',
    priceInfo: [{ currency: 'MYR', originalPrice }], stockInfo: [{ currentStock: 1000 }]
  });
  const draft = { code: 200, bean: { id: '100', sourceInfo, itemInfo: { model: [
    sku('0', 21), sku('1', 21), sku('2', 32), { ...sku('3', 12), modelStatus: '0' }
  ] } } };
  const online = { code: 200, bean: { id: onlineRow.id, collectProductId: '100', sourceInfo,
    platformInfo: { platformShopId: '11', region: 'MY' },
    itemInfo: { itemId: onlineRow.itemId, model: [
      { ...sku('1', 21), modelId: '100000000000000006', tierIndex: [0] },
      { ...sku('0', 21), modelId: '100000000000000007', tierIndex: [1] }
    ] } } };
  const result = compareOnlineSkus({ sourceKey: 'pdd:200', draftId: '100', onlineRow, draft, online });
  assert.equal(result.status, 'differs');
  assert.equal(result.enabled_draft_skus, 3);
  assert.equal(result.actual_online_skus, 2);
  assert.deepEqual(result.rows.map(row => [row.source_sku_id, row.online_sku_id, row.status]), [
    ['0', '100000000000000007', 'matched'], ['1', '100000000000000006', 'matched'], ['2', null, 'missing']
  ]);
});

test('online SKU audit excludes a disabled blank-ID row only when the draft has the same disabled tier', () => {
  const onlineRow = { id: '1001', itemId: '1002', platformShopId: '11', region: 'MY' };
  const sourceInfo = { sourcePlatformCode: 'pdd', sourceId: '200' };
  const sku = { sourceModelId: '0_0', modelName: 'Blue', tierIndex: [0, 0],
    priceInfo: [{ currency: 'MYR', originalPrice: 32 }], stockInfo: [{ currentStock: 1000 }] };
  const disabled = { modelId: '', tierIndex: [1, 0], modelStatus: '0' };
  const draft = { code: 200, bean: { id: '100', sourceInfo, itemInfo: { model: [
    { ...sku, modelStatus: '1' }, { ...disabled, sourceModelId: '1_0' }
  ] } } };
  const compare = (placeholder) => compareOnlineSkus({ sourceKey: 'pdd:200', draftId: '100', onlineRow, draft,
    online: { code: 200, bean: { id: onlineRow.id, collectProductId: '100', sourceInfo,
      platformInfo: { platformShopId: '11', region: 'MY' },
      itemInfo: { itemId: onlineRow.itemId, model: [{ ...sku, modelId: '1003' }, placeholder] } } } });

  const result = compare(disabled);
  assert.equal(result.status, 'matched');
  assert.equal(result.actual_online_skus, 1);
  assert.deepEqual(result.ignored_disabled_placeholders, [{ tier_index: [1, 0] }]);
  assert.equal(compare({ ...disabled, modelStatus: '1' }).status, 'differs');
  assert.equal(compare({ ...disabled, tierIndex: [1, 1] }).status, 'differs');
  assert.equal(compare({ ...disabled, sourceModelId: '1_0', modelId: '1004' }).status, 'differs');
});

test('SKU readback detects a wrong option and stock even when the SKU ID and price match', () => {
  const onlineRow = { id: '1001', itemId: '1002', platformShopId: '11', region: 'MY' };
  const sourceInfo = { sourcePlatformCode: 'pdd', sourceId: '200' };
  const model = { sourceModelId: '0', modelName: 'Bentuk 8', tierIndex: [0],
    priceInfo: [{ currency: 'MYR', originalPrice: 32 }], stockInfo: [{ currentStock: 1000 }] };
  const itemInfo = (name, variant) => ({
    tierVariation: [{ optionList: [{ option: name }] }], model: [variant]
  });
  const draft = { code: 200, bean: { id: '100', sourceInfo,
    itemInfo: itemInfo('Bentuk 8', { ...model, modelStatus: '1' }) } };
  const audit = (label, stockInfo) => compareOnlineSkus({ sourceKey: 'pdd:200', draftId: '100', onlineRow, draft,
    online: { code: 200, bean: { id: onlineRow.id, collectProductId: '100', sourceInfo,
      platformInfo: { platformShopId: '11', region: 'MY' },
      itemInfo: { itemId: onlineRow.itemId,
        ...itemInfo(label, { ...model, modelName: label, modelId: '1003', stockInfo }) } } } });
  assert.equal(audit('Bentuk 8.', [{ currentStock: 1000 }]).status, 'matched');
  const mismatch = audit('Bentuk 6', [{ currentStock: 25 }]);
  assert.equal(mismatch.status, 'differs');
  assert.deepEqual(mismatch.rows[0].issues, ['option_label_differs', 'stock_differs']);
  const missing = audit('Bentuk 8', []);
  assert.equal(missing.status, 'differs');
  assert.equal(missing.rows[0].status, 'stock_unobserved');
});

test('the next product is readable after a failed detail, including when the virtual table grows at the bottom', async t => {
  const workspace = mkdtempSync(join(tmpdir(), 'sku-detail-'));
  t.after(() => rmSync(workspace, { recursive: true, force: true }));
  const draftRef = join(workspace, 'draft.json');
  const sourceInfo = { sourcePlatformCode: 'pdd', sourceId: '200' };
  const sku = { sourceModelId: '0', modelName: 'Blue', modelStatus: '1',
    priceInfo: [{ currency: 'MYR', originalPrice: 32 }], stockInfo: [{ currentStock: 1000 }] };
  writeFileSync(draftRef, JSON.stringify({ code: 200, bean: { id: '100', sourceInfo, itemInfo: { model: [sku] } } }));
  const onlineRow = { id: '1001', itemId: '1002', platformShopId: '11', region: 'MY' };
  const online = { code: 200, bean: { id: onlineRow.id, collectProductId: '100', sourceInfo,
    platformInfo: { platformShopId: '11', region: 'MY' },
    itemInfo: { itemId: onlineRow.itemId, model: [{ ...sku, modelId: '1003' }] } } };
  const content = text => ({ content: [{ type: 'text', text }] });
  let detailOpen = false, closed = false;
  const scroller = { clientHeight: 100, scrollTop: 0, scrolled: false,
    get scrollHeight() { return this.scrolled ? 450 : 210; },
    scrollTo({ top }) { this.scrollTop = top; if (top >= 100) this.scrolled = true; },
    getBoundingClientRect: () => ({ top: 0, bottom: 100 }) };
  const edit = { innerText: '编辑', getBoundingClientRect: () => ({ height: 20 }), click: () => { detailOpen = true; } };
  const row = { innerText: 'AutoRide.-MY\n在售中', getBoundingClientRect: () => ({ top: 10, bottom: 70, height: 60 }),
    querySelector: () => ({}), querySelectorAll: () => [edit] };
  const table = { parentElement: scroller, querySelectorAll: () => scroller.scrollTop >= 200 ? [row] : [] };
  const document = { querySelector: () => table, querySelectorAll: () => [] };
  const queries = createBatchPublicationQueries({ api: { helpers: createBrowserHelpers() }, taskPath: join(workspace, 'task.json'),
    task: { scope: { store_name: 'AutoRide.-MY', platform_id: '11', listing_country: 'MY' } },
    call: async (name, args) => {
      if (name.endsWith('list_pages')) return content('2: Shop (https://www.huodingdong.com/member/product/tiktok/shop-product)');
      if (name.endsWith('list_network_requests')) return content(detailOpen
        ? 'reqid=9 GET https://www.huodingdong.com/api/product/shop/getDetail?id=1001&platform=2 [200]' : '');
      if (name.endsWith('get_network_request')) {
        assert.equal(args.reqid, 9);
        writeFileSync(args.responseFilePath, JSON.stringify(online));
        return content('Saved');
      }
      if (name.endsWith('evaluate_script')) {
        if (args.function.includes('"onlineId":"333"')) return content('Error: Online detail control not found');
        if (args.function.includes('"onlineId":"1002"')) {
          const observed = await runInNewContext('(' + args.function + ')()', {
            document, getComputedStyle: () => ({ overflowY: 'auto' }), setTimeout: fn => fn()
          });
          assert.equal(observed, true);
        }
        else if (detailOpen) closed = true;
        return { structuredContent: true };
      }
      throw Error('Unexpected tool: ' + name);
    } });
  const input = { sourceKey: 'pdd:200', draftId: '100', draftRef };
  await assert.rejects(queries.readSku({ ...input, onlineRow: { ...onlineRow, itemId: '333' } }), /not found/);
  const result = await queries.readSku({ ...input, onlineRow });
  assert.equal(result.status, 'matched');
  assert.equal(result.actual_online_skus, 1);
  assert.ok(scroller.scrollTop > 110);
  assert.equal(closed, true);
});

test('one batch record lookup and one online lookup reconcile two original intents, holding the SKU gap', async () => {
  const observed_at = '2026-11-28T06:01:00.000Z';
  const entries = ['0', '1'].map(suffix => ({ sourceKey: 'pdd:20' + suffix, draftId: '10' + suffix,
    intent: { intent_id: 'intent-' + suffix, started_at: '2026-11-28T06:00:00.011Z',
      review: { evidence_ref: '/proof/draft-' + suffix + '.json' } } }));
  const calls = [], result = [];
  const queries = {
    write: label => '/proof/' + label + '.json',
    async scanHistory(drafts) {
      calls.push(['history', drafts]);
      return { scans: {}, matches: [], rows: drafts.map((productId, i) => ({ productId, targetItemId: '30' + i,
        published_status: '1', createTime: '2026-11-28 14:00:00', evidence_ref: '/proof/history.json', observed_at })) };
    },
    async scanShop(statuses, ids) {
      calls.push(['shop', statuses, ids]);
      return [{ rows: ids.map((itemId, i) => ({ itemId, itemStatus: 'ACTIVATE', auditStatus: 'APPROVED',
        collectProductId: '10' + i, sourcePlatformCode: 'pdd', sourceId: '20' + i, observed_at,
        evidence_ref: '/proof/online.json' })) }];
    },
    async readSku({ draftId }) { return { status: draftId === '100' ? 'matched' : 'differs' }; }
  };
  await reconcileBatchPublications({ api: { createPublicationReconciler }, queries,
    task: { scope: { store_name: 'AutoRide.-MY', listing_country: 'MY' } }, entries, waitForProcessing: true,
    probePromotion: async onlineId => {
      assert.equal(onlineId, '300');
      return { online_product_id: onlineId, store: 'AutoRide.-MY' };
    },
    observe: async (entry, receipt) => result.push([entry.intent.intent_id, receipt])
  });
  assert.deepEqual(calls, [['history', ['100', '101']], ['shop', ['ACTIVATE'], ['300', '301']]]);
  assert.deepEqual(result.map(([intent, receipt]) => [intent, receipt.intent_id, receipt.status, receipt.data.online_product_id]), [
    ['intent-0', 'intent-0', 'verified', '300'], ['intent-1', 'intent-1', 'pending', '301']
  ]);
  assert.equal(result[1][1].data.publication_phase, 'online_sku_check_required');
  assert.equal(result[1][1].data.platform_request_pending, false);
});

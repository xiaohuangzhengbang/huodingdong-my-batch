import test from 'node:test';
import assert from 'node:assert/strict';
import { runInNewContext } from 'node:vm';
import { createBrowserHelpers } from '../src/browser-steps.mjs';
import { createHuodingdongSourcePlans } from '../src/huodingdong-source-plans.mjs';

test('a resumed batch keeps successful source and collection reads with their original times', async () => {
  const source_key = 'pdd:123';
  const erp_collection_id = '1156554503768481792';
  const observed_at = '2026-11-24T05:48:14.386Z';
  const earlier = { source_key, erp_collection_id, observed_at,
    erp: { status: 'verified', observed_at }, pdd: { status: 'app_price_only', observed_at } };
  const state = { effects: [{ action: 'ingest', status: 'verified', receipt: {
    observed_at: '2026-11-24T01:49:00.000Z', data: { record_id: erp_collection_id, source_product_id: '123' }
  } }] };
  const plans = createHuodingdongSourcePlans({ call: () => assert.fail('Reused receipts must not reopen either page') });
  const [row] = await plans.readClaimSources({ items: [{ source_key, state }], previous: [earlier] });
  assert.equal(row.observed_at, observed_at);
  assert.equal(row.erp.reused, true);
  assert.equal(row.pdd.reused, true);
});

test('plans native plugin collection without reading or extracting source page data', async () => {
  const helpers = createBrowserHelpers();
  const call = async (name, args) => {
    if (name.endsWith('list_pages')) return { content: [{ type: 'text', text: [
      '1: ERP (https://www.huodingdong.com/member/product/general/collect-box)',
      '2: PDD (https://mobile.yangkeduo.com/goods.html?goods_id=123)'
    ].join('\n') }] };
    assert.ok(name.endsWith('evaluate_script'));
    assert.equal(args.pageId, 1, 'only the ERP filter may be evaluated during preparation');
    return { content: [{ type: 'text', text: '```json\n{"index":0,"status":""}\n```' }] };
  };
  const result = await createHuodingdongSourcePlans({ call, reuseTabs: true }).prepare({
    api: { helpers, createQueryBarrier: options => options },
    item: { source_key: 'pdd:123' },
    action: 'ingest',
    task: { defaults: { pdd_cost_price_basis: 'group' } },
    state: { qualification: { sku_matrix: [{ source_sku_id: '456', sellable: true, price_basis: 'group', cost_cny: 28 }] } }
  });
  assert.equal(result.sourcePageId, 2);
  assert.match(result.collectionControl.selector, /type="primary"/);
  assert.match(result.cacheControl.selector, /type="normal"/);
});

const firstUrl = 'https://mobile.yangkeduo.com/goods.html?goods_id=123';
const secondUrl = 'https://mobile.yangkeduo.com/goods.html?goods_id=456';
const verificationUrl = 'https://mobile.yangkeduo.com/psnl_verification.html?from=' + encodeURIComponent(firstUrl);

function wave({ verification = false, completeScan = false, waitSeconds = 2,
  afterScanUrl = firstUrl, pageText = '商品详情' } = {}) {
  const calls = [];
  let location = verification ? verificationUrl : firstUrl;
  const call = async (name, args) => {
    calls.push([name.split('__').at(-1), args]);
    const respond = text => ({ content: [{ type: 'text', text }] });
    if (name.endsWith('list_pages')) return respond('## Pages');
    if (name.endsWith('new_page')) return respond(args.url === firstUrl
      ? '1: PDD (' + location + ')' : '2: PDD (' + args.url + ')');
    if (name.endsWith('select_page')) return respond('Selected verification tab');
    assert.ok(name.endsWith('evaluate_script'));
    assert.equal(args.pageId, 1);
    const state = runInNewContext('(' + args.function + ')()', {
      URL, location: { href: location }, getComputedStyle: () => ({ visibility: 'visible' }),
      document: { readyState: 'complete', title: '拼多多', body: { innerText: pageText }, querySelectorAll: () => [{
        innerText: '采集此商品', disabled: false, getAttribute: () => null, getBoundingClientRect: () => ({ height: 1 })
      }] }
    });
    return respond('```json\n' + JSON.stringify(state) + '\n```');
  };
  const plans = createHuodingdongSourcePlans({ call, parallelCollection: true, onVerificationRequired: sourceKey => {
    calls.push(['awaiting_scan', sourceKey]);
    if (completeScan) location = afterScanUrl;
  } });
  const api = { helpers: createBrowserHelpers() };
  const pending = [123, 456].map(id => ({ source_key: 'pdd:' + id, next: { action: 'ingest' } }));
  const acceptFirst = () => plans.waitForFirstSource({ api, pending,
    task: { execution_policy: { exception_review_budget_seconds: waitSeconds } } });
  const open = item => plans.prepare({ api, item, action: 'ingest' });
  return { calls, acceptFirst, open, pending };
}

test('a ready first PDD detail tab is reused before opening the remaining tabs', async () => {
  const w = wave();
  await w.acceptFirst();
  await Promise.all(w.pending.map(w.open));
  const opened = w.calls.filter(([name]) => name === 'new_page').map(([, args]) => args);
  assert.deepEqual(opened.map(({ url, background }) => [url, Boolean(background)]), [[firstUrl, false], [secondUrl, true]]);
  assert.ok(w.calls.findIndex(([name]) => name === 'evaluate_script') < w.calls.findIndex(([name, args]) =>
    name === 'new_page' && args.url === secondUrl));
});

test('a PDD verification tab waits until the intended product returns after the scan', async () => {
  const w = wave({ verification: true, completeScan: true });
  await w.acceptFirst();
  await w.open(w.pending[1]);
  assert.deepEqual(w.calls.filter(([name]) => name === 'select_page'), [['select_page', { pageId: 1, bringToFront: true }]]);
  assert.deepEqual(w.calls.filter(([name]) => name === 'awaiting_scan'), [['awaiting_scan', 'pdd:123']]);
  assert.ok(w.calls.filter(([name]) => name === 'evaluate_script').length >= 2);
  assert.deepEqual(w.calls.filter(([name]) => name === 'new_page').map(([, args]) => args.url), [firstUrl, secondUrl]);
});

test('an uncompleted PDD scan pauses the batch with only the first source open', async () => {
  const w = wave({ verification: true, waitSeconds: 0 });
  await assert.rejects(w.acceptFirst(), /扫码|验证/);
  assert.deepEqual(w.calls.filter(([name]) => name === 'new_page').map(([, args]) => args.url), [firstUrl]);
});

test('a scan that returns to a different product does not release the wave', async () => {
  const w = wave({ verification: true, completeScan: true, afterScanUrl: secondUrl });
  await assert.rejects(w.acceptFirst(), /与货源 123 不符/);
  assert.equal(w.calls.filter(([name]) => name === 'new_page').length, 1);
});

test('a first source with an explicit platform collection restriction does not open other tabs', async () => {
  const w = wave({ pageText: '商品详情\n您的账号已触发PDD反爬机制，无法采集该商品信息。' });
  await assert.rejects(w.acceptFirst(), /限制采集/);
  assert.equal(w.calls.filter(([name]) => name === 'new_page').length, 1);
});

test('the native source plan opens the recorded search result instead of opening a bare product URL', async () => {
  const search = { url: 'https://mobile.yangkeduo.com/search_result.html?search_key=brush', image_path: '/goods/brush.jpg' };
  const calls = [];
  const reply = text => ({ content: [{ type: 'text', text }] });
  const call = async (name, args) => {
    calls.push([name, args]);
    if (name.endsWith('list_pages')) return reply('## Pages');
    if (name.endsWith('new_page')) return reply('2: Search (' + args.url + ') [selected]');
    throw Error('Unexpected call: ' + name);
  };
  const api = { helpers: createBrowserHelpers(), createSourceStages: () => ({
    openSearchResult: async (_runner, options) => { calls.push(['search-result', options]); return true; }
  }) };
  const plans = createHuodingdongSourcePlans({ call, parallelCollection: true, requireSearchOrigin: true });
  const item = { source_key: 'pdd:123' };
  await assert.rejects(plans.prepare({ api, item, action: 'ingest' }), /原搜索/);
  assert.ok(!calls.some(([name]) => name.endsWith('new_page')));
  const result = await plans.prepare({ api, item, action: 'ingest', task: {
    products: [{ identity: { source_key: item.source_key, pdd_search: search } }]
  } });
  assert.equal(result.sourcePageId, 2);
  assert.equal(result.requireSearchOrigin, true);
  assert.deepEqual(calls.filter(([name]) => name.endsWith('new_page')).map(([, args]) => args.url), [search.url]);
  assert.deepEqual(calls.find(([name]) => name === 'search-result')[1], {
    pageId: 2, searchKey: 'brush', imagePath: search.image_path
  });
});

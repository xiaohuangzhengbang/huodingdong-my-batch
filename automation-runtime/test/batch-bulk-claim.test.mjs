import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { createHash } from 'node:crypto';
import { createBatchBrowserAdapter } from '../src/batch-browser-adapter.mjs';
import { runBatch } from '../src/batch-runner.mjs';
import { compileBatchInputs } from '../src/batch-inputs.mjs';
import { buildContentPlans } from '../src/content-plan.mjs';
import { nativeClaimReadbackFile } from '../src/claim-source-readback.mjs';
import { createStageExecutor } from '../src/stage-executor.mjs';
import { createBrowserHelpers } from '../src/browser-steps.mjs';
import { beginAction, createRun, getNextAction, loadRun, observeAction, recordMaterials,
  recordQualification, saveRun } from '../src/engine.mjs';

function fixture(t, { incomplete = false, lostReply = false, fromLedger = false, unclearQuantity = false,
  refreshClaimEvidence, publish = false } = {}) {
  const workspace = mkdtempSync(join(tmpdir(), 'bulk-claim-'));
  t.after(() => rmSync(workspace, { recursive: true, force: true }));
  const taskPath = join(workspace, 'task.json');
  const file = (name, value = {}) => {
    const ref = join(workspace, name);
    writeFileSync(ref, JSON.stringify(value));
    return ref;
  };
  const proof = file('proof.json');
  const images = Array.from({ length: 5 }, (_, index) => file('image-' + index + '.jpg'));
  const ids = ['101', '102'];
  const task = {
    batch_id: 'bulk-claim-fixture',
    scope: { listing_country: 'MY', store_name: 'AutoRide.-MY', multi_country_sales: false,
      requested_count: 2, publication_limit: 2 },
    defaults: { pdd_cost_price_basis: 'group' },
    authorization: { collect: true, claim_drafts: true, publish_products: publish },
    products: ids.map((id, index) => ({
      identity: { source_key: 'pdd:' + id, source_platform: 'pdd', source_product_id: id, draft_id: null },
      stage_status: { collection: 'verified', claim: 'not_requested' },
      erp_ingestion: { record_id: String(index + 301) }
    }))
  };
  const evidence = (source_key, data) => ({
    source_key, status: 'verified', evidence_ref: proof, observed_at: new Date().toISOString(), data
  });
  writeFileSync(taskPath, JSON.stringify(task));
  const products = task.products.map((p, index) => {
    const id = ids[index], source_key = p.identity.source_key;
    const statePath = join(workspace, 'items', id, 'runtime-state.json');
    mkdirSync(dirname(statePath), { recursive: true });
    const run = createRun({
      batch_id: 'bulk-claim-fixture-' + id,
      scope: { country: 'MY', store: 'AutoRide.-MY', multi_country: false, max_products: 1 },
      source: { platform: 'pdd', product_id: id },
      authorization: { collect: true, claim: true, publish, discount: false, flash: false, source_ref: taskPath },
      parent_task_ref: taskPath, pending_source_keys: [], pending_source_refs: [],
      collection_before_qualification: true
    });
    if (!fromLedger && (!incomplete || index === 0)) {
      recordMaterials(run, {
        ...evidence(source_key), source_ref: file('source-' + id + '.json', { platform: 'pdd', goodsId: id }),
        manifest_ref: proof, main_images: 5,
        detail_images: 0, videos: 0, download_failures: [], gallery_coverage_verified: true
      });
      recordQualification(run, {
        ...evidence(source_key),
        sku: { label: 'brush', unit_count: 1, complete: true, price_basis: 'group', cost_cny: 4, conditions_verified: true },
        logistics: { weight_kg: 0.1, estimated: false, provenance_ref: proof, estimate_authorization: null },
        images: { clean_main_image_refs: images, distinct_content_verified: true, matching_clean_verified: true, visual_review_ref: proof }
      });
    }
    saveRun(run, statePath);
    beginAction(run, 'ingest');
    observeAction(run, 'ingest', evidence(source_key, {
      collected: true, source_platform: 'pdd', source_product_id: id, collection_status: 'success',
      record_id: p.erp_ingestion.record_id, row_evidence_ref: proof
    }));
    return { source_key, statePath };
  });
  if (fromLedger) {
    const rows = task.products.map((product, index) => ({
      source_key: product.identity.source_key,
      erp_collection_id: product.erp_ingestion.record_id,
      observed_at: new Date().toISOString(),
      skus: [{ options: [['款式', unclearQuantity && index === 1 ? '海绵5个装（多送一个）' : '出风口刷']],
        current_source_selectable: true, pdd_one_unit_group_price_cny: 4, erp_imported_cny: 4, price_check: 'matched' }]
    }));
    const skuRef = file('sku-readback.json', { batch_id: task.batch_id, rows });
    const packagingRef = file('package-readback.json', { batch_id: task.batch_id, previous_sku_price_readback: skuRef,
      products: rows.slice(0, 1).map(row => ({ source_key: row.source_key, erp_collection_id: row.erp_collection_id,
        skus: row.skus.map(sku => ({ options: sku.options,
          packaging: { status: 'verified', shipping_gross_kg: 0.1, reference: proof } })) })) });
    for (const product of task.products) product.evidence_refs = { preclaim_materials_and_packaging: packagingRef };
    const estimated = rows[1];
    task.products[1].evidence_refs.authorized_sku_weight_estimates = file('weight-approval.json', { batch_id: task.batch_id,
      authorizations: [{ source_key: estimated.source_key, erp_collection_id: estimated.erp_collection_id,
        accepted: [{ options: estimated.skus[0].options, estimated_weight_kg: 0.15, estimated: true, measured: false }] }] });
    writeFileSync(taskPath, JSON.stringify(task));
  }
  let confirms = 0;
  let secondReady = !lostReply;
  const bySource = new Map(products.map(item => [item.source_key, item]));
  const api = {
    createExecutor: options => createStageExecutor({ ...options, helpers: createBrowserHelpers() }),
    createStages: () => ({}),
    createToolHost: () => ({ checkpoint: async () => {}, finalize: async () => ({ path: proof }), effect: action => ({ action }) }),
    createSourceStages: () => ({
      async runClaim({ sourceKey, resume }) {
        assert.ok(resume, 'individual claim may only read back the existing intent');
        const run = loadRun(bySource.get(sourceKey).statePath);
        const intent = run.effects.at(-1);
        assert.equal(resume.submit_and_verify.intent_id, intent.intent_id);
        const index = ids.indexOf(sourceKey.slice(4));
        if (index === 1 && !secondReady) return;
        observeAction(run, 'claim', evidence(sourceKey, { draft_id: String(index + 601), country: 'MY', store: 'AutoRide.-MY' }));
      }
    })
  };
  const adapter = createBatchBrowserAdapter({
    workspace, call: () => assert.fail('browser transport is stubbed'), claimAfterCollection: true,
    refreshClaimEvidence,
    prepare: ({ action, reconcile }) => {
      assert.equal(action, 'claim');
      assert.equal(reconcile, true);
      return {};
    },
    prepareClaimBatch: async ({ items }) => {
      assert.deepEqual(items.map(({ source_key }) => source_key), ['pdd:101', 'pdd:102']);
      return {
        proof: { selected_count: items.length },
        async confirm() {
          confirms++;
          for (const item of products) {
            const intent = loadRun(item.statePath).effects.at(-1);
            assert.equal(intent.action, 'claim');
            assert.equal(intent.status, 'submitting');
          }
          if (lostReply) throw Error('Connection ended after confirmation');
          return { clicked: true };
        }
      };
    }
  });
  const context = action => ({
    phase: 'selection_collection', api, task, taskPath, products,
    pending: products.map(item => ({ ...item, next: getNextAction(loadRun(item.statePath)) }))
      .filter(item => item.next.action === action)
  });
  return { adapter, context, products, ledger: () => JSON.parse(readFileSync(taskPath, 'utf8')),
    task, taskPath, api, confirmations: () => confirms, makeSecondReady: () => { secondReady = true; } };
}

test('one bulk confirmation binds all collection records before reading back their drafts', async t => {
  const f = fixture(t);
  await f.adapter.selection_collection(f.context('claim'));
  assert.equal(f.confirmations(), 1);
  assert.deepEqual(f.ledger().products.map(p => [p.stage_status.claim, p.identity.draft_id]),
    [['verified', '601'], ['verified', '602']]);
});

test('one unqualified product keeps the entire batch from being claimed', async t => {
  const f = fixture(t, { incomplete: true });
  await f.adapter.selection_collection(f.context('claim'));
  assert.equal(f.confirmations(), 0);
  assert.deepEqual(f.products.map(p => loadRun(p.statePath).effects.length), [1, 1]);
});

test('a lost bulk confirmation response resumes via draft readback only', async t => {
  const f = fixture(t, { lostReply: true });
  await assert.rejects(f.adapter.selection_collection(f.context('claim')), /Connection ended/);
  assert.equal(f.confirmations(), 1);
  assert.deepEqual(f.ledger().products.map(p => p.identity.draft_id), ['601', null]);
  f.makeSecondReady();
  await f.adapter.reconcile(f.context('reconcile'));
  await f.adapter.selection_collection(f.context('claim'));
  assert.equal(f.confirmations(), 1);
  assert.deepEqual(f.ledger().products.map(p => p.identity.draft_id), ['601', '602']);
});

test('batch reads SKU and packaging files, writes qualification, and claims once without per-item inputs', async t => {
  const f = fixture(t, { fromLedger: true });
  const run = () => runBatch({ task: f.task, taskPath: f.taskPath, through: 'selection_collection', held: new Set(),
    api: f.api, adapter: f.adapter, initializeSources: true });
  assert.equal((await run()).status, 'verified');
  assert.equal(f.confirmations(), 1);
  assert.deepEqual(f.ledger().products.map(p => p.identity.draft_id), ['601', '602']);
  const qualification = loadRun(f.products[0].statePath).qualification;
  assert.equal(qualification.sku_matrix[0].packaged_weight_kg, 0.1);
  assert.equal(qualification.sku_matrix[0].cost_cny, 4);
  const estimate = loadRun(f.products[1].statePath).qualification;
  assert.equal(estimate.logistics.estimate_authorization.authorized_weight_kg, 0.15);
  assert.equal(estimate.sku_matrix[0].weight_estimated, true);
  assert.equal((await run()).status, 'verified');
  assert.equal(f.confirmations(), 1);
});

test('offline batch names an ambiguous gift quantity and keeps source checkpoints read-only', async t => {
  const f = fixture(t, { fromLedger: true, unclearQuantity: true });
  const result = await runBatch({ task: f.task, taskPath: f.taskPath, through: 'selection_collection', held: new Set(), offline: true });
  const [ready, incomplete] = result.stages[0].records;
  assert.equal(ready.next_action, 'claim');
  assert.deepEqual(incomplete.claim_preflight.missing[0].fields, ['shipment_quantity']);
  assert.deepEqual(result.stages[0].claim_preflight_summary, {
    products_checked: 2, priced_skus: 2, weighted_skus: 2, missing_fields: { shipment_quantity: 1 }
  });
  assert.equal(f.confirmations(), 0);
  assert.ok(f.products.every(product => loadRun(product.statePath).qualification === null));
});

test('native source readback feeds one batch claim and a later resume uses the same draft receipts', async t => {
  const f = fixture(t, { fromLedger: true });
  for (const product of f.task.products) delete product.evidence_refs;
  writeFileSync(f.taskPath, JSON.stringify(f.task));
  const readback = join(dirname(f.taskPath), nativeClaimReadbackFile);
  mkdirSync(dirname(readback), { recursive: true });
  writeFileSync(readback, JSON.stringify({ batch_id: f.task.batch_id, rows: f.task.products.map(product => ({
    source_key: product.identity.source_key, erp_collection_id: product.erp_ingestion.record_id, observed_at: new Date().toISOString(),
    erp: { status: 'verified', packed_weight_kg: null, product_fields: [], skus: [{ options: [['款式', '活动装（加赠）']],
      source_sku_id: null, erp_imported_cny: 4 }] },
    pdd: { status: 'visible', buy_available: true, variant_rows: [], product_fields: ['拼单价：4元', '实发数量：6个', '包裹毛重：150g'] }
  })) }));
  const run = () => runBatch({ task: f.task, taskPath: f.taskPath, through: 'selection_collection', held: new Set(),
    api: f.api, adapter: f.adapter, initializeSources: true });
  assert.equal((await run()).status, 'verified');
  assert.equal(f.confirmations(), 1);
  const [first] = f.products.map(item => loadRun(item.statePath));
  assert.equal(first.qualification.sku.unit_count, 6);
  assert.equal(first.qualification.logistics.weight_kg, 0.15);
  assert.deepEqual(f.ledger().products.map(row => row.identity.draft_id), ['601', '602']);
  await run();
  assert.equal(f.confirmations(), 1);
});

test('the normal run reads missing claim evidence and claims without a separate CLI mode', async t => {
  let reads = 0;
  const f = fixture(t, { fromLedger: true, refreshClaimEvidence: async ({ task, taskPath, items }) => {
    reads++;
    assert.equal(items.length, 2);
    const readback = join(dirname(taskPath), nativeClaimReadbackFile);
    mkdirSync(dirname(readback), { recursive: true });
    const rows = items.map(({ state }) => ({
      source_key: state.identity.source_key, erp_collection_id: state.effects.at(-1).receipt.data.record_id,
      observed_at: new Date().toISOString(), erp: { status: 'verified', packed_weight_kg: null, product_fields: [],
        skus: [{ options: [['规格', '普通款']], erp_imported_cny: 4 }] },
      pdd: { status: 'visible', buy_available: true, variant_rows: [],
        product_fields: ['拼单价：4元', '实际发货1件', '包装毛重：150g'] }
    }));
    writeFileSync(readback, JSON.stringify({ batch_id: task.batch_id, rows }));
  } });
  for (const product of f.task.products) product.evidence_refs = {};
  writeFileSync(f.taskPath, JSON.stringify(f.task));
  const run = () => runBatch({ task: f.task, taskPath: f.taskPath, through: 'selection_collection', held: new Set(),
    api: f.api, adapter: f.adapter, initializeSources: true });
  assert.equal((await run()).status, 'verified');
  assert.equal((await run()).status, 'verified');
  assert.equal(f.confirmations(), 1);
  assert.equal(reads, 1);
});

test('listing receives the draft IDs written by the immediately preceding claim in the same run', async t => {
  const f = fixture(t, { fromLedger: true, publish: true });
  const inputs = compileBatchInputs(f.task);
  const entered = [];
  const adapter = { ...f.adapter, async listing(context) {
    entered.push(context.inputs.products.map(({ draft_id }) => draft_id));
  } };
  await runBatch({ task: f.task, taskPath: f.taskPath, through: 'listing', held: new Set(), inputs,
    api: f.api, adapter, initializeSources: true });
  assert.deepEqual(entered, [['601', '602']]);
  assert.equal(f.confirmations(), 1);
});

test('a native draft uses this batch’s reviewed copy and images without historical material files', async t => {
  const f = fixture(t, { fromLedger: true });
  await runBatch({ task: f.task, taskPath: f.taskPath, through: 'selection_collection', held: new Set(),
    api: f.api, adapter: f.adapter, initializeSources: true });
  const dir = dirname(f.taskPath), copy = join(dir, 'content-copy.json');
  const main_images = Array.from({ length: 5 }, (_, i) => {
    const content_ref = 'approved-' + i + '.jpg', data = 'fixture-' + i;
    writeFileSync(join(dir, content_ref), data);
    return { url: 'https://example.com/' + content_ref, content_ref,
      content_sha256: createHash('sha256').update(data).digest('hex') };
  });
  writeFileSync(join(dir, 'review.json'), JSON.stringify({ source_key: 'pdd:101', observed_at: new Date().toISOString(),
    matching_clean_verified: true, promotional_content_absent: true, main_images, sku_images: [] }));
  writeFileSync(copy, JSON.stringify({ batch_id: f.task.batch_id,
    products: { '101': { title: 'Approved title', paragraphs: ['Approved description'], media_review_ref: 'review.json' } } }));
  const read = () => buildContentPlans(f.taskPath, copy, { native: true, sourceKeys: new Set(['pdd:101']) });
  const [plan] = read();
  assert.equal(plan.draft_id, '601');
  assert.equal(plan.source_skus[0].cost_cny, 4);
  assert.deepEqual(plan.source_images.map(row => row.source_url), main_images.map(row => row.url));
  const rejected = [];
  assert.equal(buildContentPlans(f.taskPath, copy, { native: true, onRejected: row => rejected.push(row) }).length, 1);
  assert.deepEqual(rejected.map(row => row.source_key), ['pdd:102']);
  writeFileSync(join(dir, main_images[0].content_ref), 'changed content');
  assert.throws(read, /Reviewed image URL or file changed/);
});

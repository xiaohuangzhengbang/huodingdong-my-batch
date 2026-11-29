import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as campaigns from '../src/batch-campaign-runner.mjs';
import { createBatchBrowserAdapter } from '../src/batch-browser-adapter.mjs';
import { verifyBatchCampaignForm } from '../src/huodingdong-campaign-ui.mjs';

test('dispatches one campaign per stage with all ten pending products', async () => {
  const pending = Array.from({ length: 10 }, (_, i) => ({ source_key: 'pdd:' + (100 + i) }));
  const stages = [];
  const adapter = createBatchBrowserAdapter({
    workspace: process.cwd(),
    call: () => assert.fail('no live browser in this test'),
    prepare: () => assert.fail('campaign preparation must not run once per product'),
    runCampaignBatch: ({ phase, pending: products }) => {
      assert.equal(products, pending);
      stages.push(phase);
    }
  });
  await adapter.product_discount({ phase: 'product_discount', pending });
  await adapter.flash_sale({ phase: 'flash_sale', pending });
  assert.deepEqual(stages, ['product_discount', 'flash_sale']);
});
test('one campaign submission is journaled before the click and is reconciled without a second save', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'shared-campaign-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, 'submission.json');
  let submitted = 0, plans = 0;
  const run = expected => campaigns.submitCampaignOnce({ file, expected,
    async prepare() { plans++; return { schedule: { start: '2026-11-27 18:00:00' } }; },
    async begin() { return ['intent-one', 'intent-two']; },
    async submit() {
      assert.deepEqual(JSON.parse(readFileSync(file)).intents, ['intent-one', 'intent-two']);
      submitted++;
      throw Error('transport ended after the click');
    },
    async read(proof) { return { campaign_id: '456', schedule: proof.schedule }; }
  });
  const expected = { batch_id: 'test', phase: 'product_discount', name: 'fixed', online_ids: ['101', '102'] };
  await assert.rejects(run(expected), /transport ended/);
  assert.equal((await run(expected)).campaign_id, '456');
  await assert.rejects(run({ ...expected, online_ids: ['101', '222'] }), /scope/i);
  assert.equal(submitted, 1);
  assert.equal(plans, 1);
});

test('an interrupted pre-click checkpoint finishes the same preparation without a second click', async t => {
  const dir = mkdtempSync(join(tmpdir(), 'campaign-before-save-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  let submits = 0;
  const options = { file: join(dir, 'submission.json'), expected: { batch_id: 'batch-1' },
    prepare: async () => ({}),
    begin: async ({ recovering }) => {
      if (!recovering) throw Error('interrupted before save');
      return ['original-intent', 'new-intent'];
    },
    submit: async () => { submits++; },
    read: async proof => proof.intents };
  await assert.rejects(campaigns.submitCampaignOnce(options), /interrupted/);
  assert.equal(submits, 0);
  assert.deepEqual(await campaigns.submitCampaignOnce(options), ['original-intent', 'new-intent']);
  assert.equal(submits, 1);
});

test('the form guard requires all ten approved items and their calculated prices', () => {
  const members = Array.from({ length: 10 }, (_, index) => ({ id: String(100 + index), listPrice: 45.54 }));
  for (const kind of ['discount', 'flash']) {
    const rows = members.map(({ id }) => ({ online_product_id: id, original_price_myr: '45.54',
      discount_off_pct: kind === 'discount' ? '48' : '49', promotion_price_myr: kind === 'discount' ? '23.68' : '23.23',
      update_status: '成功' }));
    const form = { name: 'fixed-name', store: 'Tiktok / 马来西亚 / AutoRide.-MY',
      auto_renew: true, errors: [], rows, dates: ['2026-11-11 04:35:34', '2027-05-11 04:35:34'] };
    const options = { name: form.name, kind, terminal: true, plan: { start: form.dates[0], end: form.dates[1] },
      members };
    assert.equal(verifyBatchCampaignForm(form, options).rows.length, 10);
    assert.throws(() => verifyBatchCampaignForm({ ...form, rows: form.rows.slice(0, 9) }, options), /member IDs/);
    const modified = structuredClone(form);
    modified.rows[0].promotion_price_myr = '0.01';
    assert.throws(() => verifyBatchCampaignForm(modified, options), /price differs/);
  }
});

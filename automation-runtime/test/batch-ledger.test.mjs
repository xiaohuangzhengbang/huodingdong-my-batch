import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const bin = fileURLToPath(new URL('../bin/batch.mjs', import.meta.url));
const cli = (...args) => spawnSync(process.execPath, [bin, ...args], { encoding: 'utf8' });

test('batch entry creates an empty local task, retains the Chrome anchor and never copies old receipts or approval', t => {
  const root = mkdtempSync(join(tmpdir(), 'my-batch-init-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const existing = file => join(root, file, 'task.json');
  const seedPath = existing('old-batch'), anchor = existing('chrome-anchor'), taskPath = existing('new-batch');
  for (const path of [seedPath, anchor]) mkdirSync(dirname(path), { recursive: true });
  const scope = { listing_country: 'MY', store_name: 'AutoRide.-MY', requested_count: 10,
    store_id: '123', platform_id: '456', multi_country_sales: false };
  const seed = { scope, defaults: { price_template: 'old-price', pdd_cost_price_basis: 'old-basis' },
    source_selection: { pdd_queries: [{ keyword: 'source' }] }, chrome_session_task_ref: '../chrome-anchor/task.json',
    products: [{ identity: { source_key: 'pdd:201', online_product_id: '300' } }],
    diagnostic_pending_source_keys: ['pdd:202'], authorization: { collect: true, publish_products: true },
    metrics: { started_at: '2026-11-28T00:00:00Z', finished_at: '2026-11-28T01:00:00Z' },
    campaigns: [{ campaign_id: '400' }] };
  writeFileSync(seedPath, JSON.stringify(seed));
  writeFileSync(anchor, JSON.stringify({ scope, products: [] }));
  assert.equal(cli('--task', taskPath, '--init', '--from-task', seedPath, '--run').status, 1);
  assert.equal(existsSync(taskPath), false);
  const initialized = cli('--task', taskPath, '--init', '--from-task', seedPath);
  assert.equal(initialized.status, 0, initialized.stderr);
  const task = JSON.parse(readFileSync(taskPath, 'utf8'));
  assert.equal(task.batch_id, 'new-batch');
  assert.deepEqual(task.products, []);
  assert.deepEqual(task.planned_source_keys, []);
  assert.deepEqual(task.diagnostic_pending_source_keys, ['pdd:201', 'pdd:202']);
  assert.equal(task.authorization.collect, null);
  assert.equal(task.authorization.publish_products, null);
  assert.equal(task.authorization.source_instruction_ref, null);
  assert.equal(task.metrics.started_at, null);
  assert.ok(task.campaigns.every(campaign => campaign.campaign_id === null));
  assert.equal(task.defaults.price_template, '跨境 马来西亚');
  assert.equal(task.defaults.pdd_cost_price_basis, 'group');
  assert.equal(resolve(dirname(taskPath), task.chrome_session_task_ref), anchor);
  assert.equal(cli('--task', taskPath, '--init', '--from-task', seedPath).status, 1);
  assert.equal(cli('--task', taskPath, '--report', '--chrome-local').status, 1);
  const output = cli('--task', taskPath, '--report');
  assert.equal(output.status, 0, output.stderr);
  assert.deepEqual(JSON.parse(output.stdout).rows, []);
  assert.equal(readFileSync(seedPath, 'utf8'), JSON.stringify(seed));
});

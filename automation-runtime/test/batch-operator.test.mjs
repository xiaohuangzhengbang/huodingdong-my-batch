import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';

const read = file => JSON.parse(readFileSync(file, 'utf8'));
const write = (file, value) => writeFileSync(file, JSON.stringify(value));

function fixture(t, mode = 'verify') {
  const root = mkdtempSync(join(tmpdir(), 'hdd Mac profile '));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const seed = join(root, 'shop seed', 'task.json'), configPath = join(root, 'operator-settings.json');
  mkdirSync(dirname(seed));
  const source = { scope: { requested_count: 10, listing_country: 'MY', store_name: 'AutoRide.-MY',
    store_id: '123', platform_id: '456', multi_country_sales: false },
  source_selection: { pdd_queries: [{ keyword: 'brush' }] }, defaults: {},
  products: [], authorization: { collect: true } };
  write(seed, source);
  const config = { mode, seed_task: 'shop seed/task.json', clash_config: 'my clash.yaml',
    ...(mode === 'execute' && { instruction: 'Operator authorized this ten-item MY workflow.' }) };
  write(configPath, config);
  return { root, seed, source, config, configPath };
}

test('the desktop start and resume reuse one task and stay no-submit even after a settings change', async t => {
  const { runBatchOperator } = await import('../src/batch-operator.mjs');
  const f = fixture(t), calls = [], messages = [];
  const run = async (argv, emit) => {
    calls.push(argv);
    emit({ page_verification: { pages: [], complete: false, resumed: 0 } });
  };
  const launch = action => runBatchOperator({ action, configPath: f.configPath, run, log: message => messages.push(message) });
  await launch('start');
  const taskPath = calls[0][calls[0].indexOf('--task') + 1];
  const task = read(taskPath);
  assert.deepEqual(task.products, []);
  assert.equal(task.authorization.collect, null);
  assert.equal(resolve(dirname(taskPath), task.chrome_session_task_ref), f.seed);
  await assert.rejects(launch('start'), /继续上次/);
  write(f.configPath, { ...f.config, mode: 'execute', instruction: 'Later authorization' });
  await launch('resume');
  assert.deepEqual(calls[1], calls[0]);
  assert.ok(calls.every(args => args.includes('--verify-pages') && !args.includes('--run')));
  await launch('report');
  assert.equal(calls.length, 2);
  assert.ok(messages.some(message => message.includes(task.batch_id)));
  assert.deepEqual(read(f.seed), f.source);
});

test('the execute shortcut records this operator authorization and delegates to the original four stages', async t => {
  const { runBatchOperator } = await import('../src/batch-operator.mjs');
  const f = fixture(t, 'execute');
  await runBatchOperator({ action: 'start', configPath: f.configPath, log: () => {},
    run: async (args, emit) => {
      const task = read(args[args.indexOf('--task') + 1]);
      assert.ok(args.includes('--run') && args.includes('--select-sources'));
      assert.equal(args[args.indexOf('--through') + 1], 'flash_sale');
      assert.equal(task.authorization.save_flash_sale, true);
      assert.equal(task.authorization.source_instruction_ref, f.config.instruction);
      emit({ execution: { status: 'paused' } });
    } });
});

test('continuing a completed verification reports its saved result without launching again', async t => {
  const { runBatchOperator } = await import('../src/batch-operator.mjs');
  const f = fixture(t), calls = [];
  const run = async (args, emit) => {
    calls.push(args);
    emit({ page_verification: { pages: [{}, {}, {}, {}], complete: true, resumed: 0 } });
  };
  await runBatchOperator({ action: 'start', configPath: f.configPath, run, log: () => {} });
  await runBatchOperator({ action: 'resume', configPath: f.configPath, run, log: () => {} });
  assert.equal(calls.length, 1);
});

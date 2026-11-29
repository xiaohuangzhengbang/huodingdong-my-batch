import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { selectPddSources } from '../src/pdd-source-selection.mjs';

const json = value => ({ content: [{ type: 'text', text: '```json\n' + JSON.stringify(value) + '\n```' }] });
const page = value => ({ content: [{ type: 'text', text: value }] });

test('a native whole-batch command can start with selection while the direct route guard still applies', () => {
  const bin = fileURLToPath(new URL('../bin/batch.mjs', import.meta.url));
  const task = fileURLToPath(new URL('../../任务模板.json', import.meta.url));
  const result = spawnSync(process.execPath, [bin, '--task', task, '--run', '--select-sources',
    '--through', 'flash_sale', '--chrome-local', '--content-copy', 'unused-content.json'], { encoding: 'utf8' });
  assert.equal(result.status, 2, result.stderr);
  assert.equal(JSON.parse(result.stdout).source_selection.reason, 'domestic_routes_not_observed');
});
const query = { keyword: '洗车玻璃刮水板', title_groups: [['刮水板'], ['汽车', '洗车']] };

test('an empty selection follows real search controls, excludes historical source IDs, and preserves a price hint separately', async () => {
  const actions = [];
  let opened = null;
  const cards = [{ title: '洗车刮水板', image_path: '/old.jpg', price_hint_cny: 7 },
    { title: '汽车刮水板', image_path: '/new.jpg', price_hint_cny: 8 }];
  const call = async (name, args) => {
    actions.push([name, args]);
    if (name.endsWith('list_pages')) return page('## Pages');
    if (name.endsWith('new_page')) return page('8: Search (' + args.url + ')');
    if (name.endsWith('navigate_page')) {
      assert.equal(args.type, 'url');
      assert.equal(new URL(args.url).searchParams.get('search_key'), query.keyword);
      opened = null;
      return page('Reopened the original search');
    }
    if (args.function.includes('function readPddSearchCards')) return json({ status: 'ready', cards });
    if (args.function.includes('function clickSearchResult')) {
      opened = args.function.includes('"imagePath":"/old.jpg"') ? '101' : '102';
      return json(true);
    }
    if (args.function.includes('function readPddSelectedSource')) {
      return json({ status: 'observed', source_id: opened, title: '汽车洗车用硅胶刮水板', price_status: 'app_price_only' });
    }
    assert.fail('Unexpected tool ' + name);
  };
  const result = await selectPddSources({ call, queries: [query], count: 1, excluded: ['pdd:101'] });
  assert.equal(result.status, 'selected');
  assert.deepEqual(result.selected.map(row => row.source_key), ['pdd:102']);
  assert.equal(result.selected[0].price_status, 'app_price_only');
  assert.equal(result.selected[0].price_hint_cny, 8);
  assert.equal(result.selected[0].search.image_path, '/new.jpg');
  assert.equal(actions.filter(([, args]) => args.function?.includes('function readPddSearchCards')).length, 2);
  assert.ok(actions.every(([name]) => !name.endsWith('click')));
});

test('a verification requirement on the first search prevents the remaining search tabs opening', async () => {
  const opened = [];
  const call = async (name, args) => {
    if (name.endsWith('list_pages')) return page('## Pages');
    if (name.endsWith('new_page')) { opened.push(args.url); return page('1: Search (' + args.url + ')'); }
    if (args.function.includes('function readPddSearchCards')) return json({ status: 'verification_required', cards: [] });
    assert.fail('A verification screen must not be acted on');
  };
  const result = await selectPddSources({ call, queries: [query, { keyword: '汽车毛巾', title_groups: [['毛巾']] }], count: 2 });
  assert.equal(result.status, 'paused');
  assert.equal(result.reason, 'verification_required');
  assert.equal(opened.length, 1);
  assert.deepEqual(result.selected, []);
});

test('a live run waits on the original verification tab and resumes selection after a user scan', async () => {
  const opened = [];
  let verified = false;
  const card = { title: '洗车刮水板', image_path: '/candidate.jpg', price_hint_cny: null };
  const call = async (name, args) => {
    if (name.endsWith('list_pages')) return page('## Pages');
    if (name.endsWith('new_page')) {
      opened.push(args.url);
      return page(opened.length + ': Search (' + args.url + ')');
    }
    if (name.endsWith('select_page')) {
      assert.deepEqual(args, { pageId: 1, bringToFront: true });
      return page('Verification tab selected');
    }
    if (args.function.includes('function readPddSearchCards')) {
      return json(verified ? { status: 'ready', cards: [card] } : { status: 'verification_required', cards: [] });
    }
    assert.equal(verified, true);
    if (args.function.includes('function clickSearchResult')) return json(true);
    if (args.function.includes('function readPddSelectedSource')) {
      return json({ status: 'observed', source_id: String(100 + args.pageId), title: '汽车洗车刮水板' });
    }
    assert.fail('Unexpected browser action ' + name);
  };
  const result = await selectPddSources({ call, queries: [query, { ...query, keyword: '汽车刮水板' }], count: 2,
    onVerificationRequired: ({ phase }) => {
      assert.equal(phase, 'search');
      assert.equal(opened.length, 1);
      verified = true;
    } });
  assert.equal(opened.length, 2);
  assert.deepEqual(result.selected.map(row => row.source_key), ['pdd:101', 'pdd:102']);
});

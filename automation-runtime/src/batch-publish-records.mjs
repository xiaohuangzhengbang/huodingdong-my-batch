import { createBrowserHelpers } from './browser-steps.mjs';
import { createQueryBarrier } from './query-barrier.mjs';

export async function checkPublishRecordTitles({ call, pageId, store, plans }) {
  const helpers = createBrowserHelpers();
  const records = [];
  const selector = 'main form input[placeholder="请输入"]';
  for (const { source_key, draft_id, title } of plans) {
    for (const status of ['0', '1', '2']) {
      const runner = helpers.createCheckedRunner(call);
      const filter = { selector, store, title, status };
      try {
        await runner.step('mcp__chrome_devtools__evaluate_script', {
          pageId, function: '() => (' + selectRecordFilters.toString() + ')(' + JSON.stringify(filter) + ')'
        });
        const q = createQueryBarrier({ helpers, path: '/api/product/publishRecord/getPublishRecordPage',
          filters: [{ selector, index: 0, value: store }, { selector, index: 1, value: title },
            { selector: 'main input[type=radio][value="' + status + '"]', property: 'checked', value: true }],
          render: { rootSelector: 'main .virtual-table-container', loadingSelector: '.t-loading__overlay',
            rowSelector: '.virtual-table-tr--line', emptySelector: '.table-empty-state__title',
            emptyText: '暂无符合条件的数据' } });
        const before = await q.capture(runner, { pageId });
        const clickProof = await q.click(runner, { pageId, before });
        const proof = await q.wait(runner, { pageId, before, clickProof });
        records.push({ source_key, draft_id, status_filter: status, lookup: 'store_and_current_title',
          empty: proof.render.empty, request_id: proof.request_id, observed_at: proof.observed_at });
      } catch (error) {
        records.push({ source_key, draft_id, status_filter: status, error: error.message.split('\n')[0] });
      }
    }
  }
  return records;
}

function selectRecordFilters({ selector, title, store, status }) {
  if (location.origin !== 'https://www.huodingdong.com' ||
      location.pathname !== '/member/product/tiktok/publish-record') throw Error('Wrong publication history page');
  const matching = [...document.querySelectorAll('main input[type=radio]')].filter(input => input.value === status);
  if (matching.length !== 1) throw Error('Publication history status unavailable');
  if (!matching[0].checked) matching[0].closest('label').click();
  const inputs = [...document.querySelectorAll(selector)];
  if (inputs.length !== 3 || inputs[2].value) throw Error('Publication history filters changed or product ID is set');
  for (const [index, value] of [[0, store], [1, title]]) {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(inputs[index], value);
    inputs[index].dispatchEvent(new Event('input', { bubbles: true }));
    inputs[index].dispatchEvent(new Event('change', { bubbles: true }));
  }
  return true;
}

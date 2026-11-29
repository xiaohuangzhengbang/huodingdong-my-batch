import { createBrowserHelpers } from './browser-steps.mjs';
import { createQueryBarrier } from './query-barrier.mjs';

// Call with the existing browser tool transport and the visible source-ID filter.
export async function checkBatchDrafts({ call, pageId, sourceKeys, view = 'draft', onlineStatus = 'ACTIVATE' }) {
  if (!['draft', 'active'].includes(view)) throw Error('Unknown ERP view');
  const active = view === 'active';
  const pagePath = '/member/product/tiktok/' + (active ? 'shop-product' : 'publish');
  const rootSelector = active ? '.shop-product-container' : 'main .virtual-table-container';
  const h = createBrowserHelpers();
  const selector = 'main input[placeholder="请输入货源ID"]';
  const results = [];
  for (const key of sourceKeys) {
    if (!/^pdd:\d+$/.test(key)) throw Error('Expected a PDD source key');
    const value = key.slice(4);
    const runner = h.createCheckedRunner(call);
    const evaluate = async (fn, args) => h.toolValue(await runner.step(
      'mcp__chrome_devtools__evaluate_script', {
        pageId, function: '() => (' + fn.toString() + ')(' + JSON.stringify(args) + ')',
        waitForStableDom: false
      }
    ));
    await evaluate(async ({ selector, value, pagePath, active, onlineStatus }) => {
      if (location.origin !== 'https://www.huodingdong.com' ||
          location.pathname !== pagePath) throw Error('Wrong ERP page');
      if (active && ![...document.querySelectorAll('main input[type=radio]:checked')]
        .some(input => input.value === onlineStatus && input.closest('label')?.getBoundingClientRect().height)) {
        throw Error('Expected online status tab not selected: ' + onlineStatus);
      }
      const visible = e => e.getBoundingClientRect().height > 0 && getComputedStyle(e).visibility !== 'hidden';
      const inputsForSource = () => [...document.querySelectorAll(selector)].filter(visible);
      if (active && !inputsForSource().length) {
        const modes = [...document.querySelectorAll('main .t-form__item input[readonly]')].filter(e =>
          visible(e) && e.value === '商品标题');
        if (modes.length !== 1) throw Error('ERP product search mode was not identified');
        modes[0].click();
        const deadline = Date.now() + 2500;
        let choices;
        do {
          choices = [...document.querySelectorAll('.t-select-option')].filter(e => visible(e) && e.innerText.trim() === '货源ID');
          if (choices.length) break;
          await new Promise(resolve => setTimeout(resolve, 75));
        } while (Date.now() < deadline);
        if (choices.length !== 1) throw Error('ERP source-ID search mode was not available');
        choices[0].click();
        while (!inputsForSource().length && Date.now() < deadline) await new Promise(resolve => setTimeout(resolve, 75));
      }
      const inputs = inputsForSource();
      if (inputs.length !== 1) throw Error('Select the ERP source-ID filter');
      const input = inputs[0];
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, value);
      input.dispatchEvent(new Event('input', { bubbles: true }));
      input.dispatchEvent(new Event('change', { bubbles: true }));
      return input.value;
    }, { selector, value, pagePath, active, onlineStatus });
    const barrier = createQueryBarrier({ helpers: h, path: active ? '/api/product/shop/getPage' : '/api/product/draft/getPage',
      filters: [{ selector, value }, ...(active ? [{
        selector: 'main input[type="radio"][value="' + onlineStatus + '"]', property: 'checked', value: true
      }] : [])],
      render: { rootSelector, loadingSelector: active ? '.t-loading' : '.t-loading__overlay',
        rowSelector: '.virtual-table-tr--line', emptySelector: active ? '.virtual-table-empty .table-empty-state__title' : '.table-empty-state__title',
        emptyText: '暂无符合条件的数据' }
    });
    const before = await barrier.capture(runner, { pageId });
    const clickProof = await barrier.click(runner, { pageId, before });
    const proof = await barrier.wait(runner, { pageId, before, clickProof });
    const matching = await evaluate(({ value, rootSelector }) => {
      const root = document.querySelector(rootSelector);
      const bounds = root.getBoundingClientRect();
      return [...root.querySelectorAll('.virtual-table-tr--line')].filter(row => {
        const rect = row.getBoundingClientRect();
        return rect.height > 0 && rect.top < bounds.bottom && rect.bottom > bounds.top &&
          getComputedStyle(row).visibility === 'visible' && row.innerText.includes('AutoRide.-MY') &&
          [...row.querySelectorAll('a[href]')].some(a => {
            const url = new URL(a.href);
            return /(^|\.)yangkeduo\.com$/.test(url.hostname) && url.searchParams.get('goods_id') === value;
          });
      }).length;
    }, { value, rootSelector });
    results.push({ source_key: key, matching_rows: matching, request_id: proof.request_id,
      empty: proof.render?.empty === true, rendered_rows: proof.render?.row_count,
      render_verified: proof.render_verified, observed_at: proof.observed_at });
  }
  return results;
}

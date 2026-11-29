import { randomUUID } from 'node:crypto';
import { readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { claimSkuKey, matchesErpGroupPrice, readCollectedSource, readPddClaimPage } from './claim-source-readback.mjs';

// Native PDD and ERP controls observed in the MY store. This supplies page
// plans to the existing executor, which owns every durable business action.
export function createHuodingdongSourcePlans({ call, reuseTabs = false, parallelCollection = false,
  requireSearchOrigin = false, onVerificationRequired }) {
  const erp = 'https://www.huodingdong.com';
  const collectPath = '/member/product/general/collect-box';
  const draftPath = '/member/product/tiktok/publish';
  const collectSelector = 'main form input[placeholder="请选择"]:not([readonly])';
  const draftSelector = 'main input[placeholder="请输入货源ID"]';
  const rows = 'main .virtual-table-tr--line';
  const pickCollection = 'button.hdd_collect-button_HPXqD[type="primary"]';
  const shopId = '1139950232289726464';
  const claimTemplate = 'input[placeholder="请选择认领配置模板"]';
  const claimControls = { rowSelector: rows, draftRowSelector: rows, draftSearchFields: [], dialogText: '认领',
    selectionSelector: 'input[type="checkbox"]', storeInputsSelector: 'input[type="radio"]',
    expectedStoreValue: shopId, templateSelector: claimTemplate, publishSwitchSelector: '.t-switch',
    confirmText: '确定' };
  const managedPages = new Map();
  const claimReadbacks = new Map();
  let collectionQuery = Promise.resolve();

  function text(reply) {
    return reply.content.flatMap(block => (block.text ?? '').split('\n'));
  }

  const browserPages = reply => text(reply).flatMap(line => {
    const row = /^\s*(\d+):.*\((https:\/\/[^\s]+)\)(?:\s|$)/.exec(line);
    return row ? [{ id: Number(row[1]), url: new URL(row[2]), selected: line.endsWith('[selected]') }] : [];
  });

  async function tab(runner, url, matches, allowReuse, background = false, open) {
    if (managedPages.has(url)) return managedPages.get(url);
    const id = reply => browserPages(reply).find(p => matches(p.url))?.id;
    let pageId;
    if (allowReuse) pageId = id(await runner.step('mcp__chrome_devtools__list_pages', {}));
    if (!pageId) {
      pageId = open ? await open() : id(await runner.step('mcp__chrome_devtools__new_page', {
        url, timeout: 12000, background
      }));
      if (!pageId) throw Error('Expected page did not open. Check login or source verification.');
    }
    managedPages.set(url, pageId);
    return pageId;
  }

  const page = (api, runner, pageId, fn, options) => runner.step('mcp__chrome_devtools__evaluate_script', {
    pageId, function: '() => (' + fn.toString() + ')(' + JSON.stringify(options) + ')',
    waitForStableDom: false
  }).then(api.helpers.toolValue);

  async function pddTab(api, runner, sourceId, search, first = false) {
    const url = new URL('https://mobile.yangkeduo.com/goods.html?goods_id=' + sourceId);
    const background = parallelCollection && !first;
    const open = requireSearchOrigin ? async () => {
      const searchUrl = search?.url && new URL(search.url);
      const searchKey = searchUrl && searchUrl.searchParams.get('search_key');
      if (!searchKey || searchUrl.origin !== url.origin || searchUrl.pathname !== '/search_result.html' ||
          !/^\/(?!\/)[^?#]+$/.test(search?.image_path ?? '')) throw Error(`货源 ${sourceId} 缺少原搜索结果记录`);
      const reply = await runner.step('mcp__chrome_devtools__new_page', { url: searchUrl.href,timeout:12000,background });
      const pageId = browserPages(reply).find(p => p.selected && p.url.origin === searchUrl.origin &&
        p.url.pathname === searchUrl.pathname && p.url.searchParams.get('search_key') === searchKey)?.id;
      if (!pageId) throw Error(`货源 ${sourceId} 的原搜索结果页未打开`);
      const opened = await api.createSourceStages().openSearchResult(runner, { pageId,searchKey,imagePath:search.image_path });
      if (!opened) throw Error(`货源 ${sourceId} 的原搜索结果卡片未找到或不唯一`);
      return pageId;
    } : undefined;
    return tab(runner, url.href, candidate => {
      if (candidate.origin !== url.origin) return false;
      if (candidate.pathname === url.pathname) return candidate.searchParams.get('goods_id') === sourceId;
      if (!first || candidate.pathname !== '/psnl_verification.html') return false;
      const from = candidate.searchParams.get('from');
      return from?.startsWith(url.origin + url.pathname + '?') && new URL(from).searchParams.get('goods_id') === sourceId;
    }, true, background, open);
  }

  const searchFor = (task, sourceKey) => task?.products?.find(product => product.identity.source_key === sourceKey)?.identity.pdd_search;

  function readSourcePageStatus({ sourceId, selector }) {
    const url = new URL(location.href);
    if (url.origin !== 'https://mobile.yangkeduo.com') return 'unexpected';
    const pageText = document.body?.innerText ?? '';
    if (url.pathname === '/psnl_verification.html' || document.title === '安全验证' ||
        pageText.includes('拼多多安全验证')) return 'verification';
    if (url.pathname !== '/goods.html' || url.searchParams.get('goods_id') !== sourceId) return 'unexpected';
    if (pageText.includes('您的账号已触发PDD反爬机制，无法采集该商品信息。')) return 'restricted';
    if (document.readyState !== 'complete' || !pageText.includes('商品详情')) return 'loading';
    const controls = [...document.querySelectorAll(selector)].filter(element =>
      element.getBoundingClientRect().height > 0 && getComputedStyle(element).visibility !== 'hidden');
    const control = controls[0];
    return controls.length === 1 && control.innerText.trim() === '采集此商品' &&
      !control.disabled && control.getAttribute('aria-disabled') !== 'true' ? 'ready' : 'loading';
  }

  async function waitForFirstSource({ api, pending, task }) {
    const first = pending.find(item => item.next?.action === 'ingest' && item.source_key.startsWith('pdd:'));
    if (!first) return;
    const sourceId = first.source_key.slice(4);
    const runner = api.helpers.createCheckedRunner(call);
    const pageId = await pddTab(api, runner, sourceId, searchFor(task, first.source_key), true);
    let waitingForScan = false;
    let deadline = Date.now() + 12000;
    while (true) {
      let status;
      try {
        status = await page(api, api.helpers.createCheckedRunner(call), pageId, readSourcePageStatus,
          { sourceId, selector: pickCollection });
      } catch (error) {
        // A scan can navigate the tab while a read-only observation is in progress.
        if (!/Execution context was destroyed|Cannot find context with specified id/.test(error.message)) throw error;
      }
      if (status === 'ready') return;
      if (status === 'unexpected') throw Error(`拼多多首件页面与货源 ${sourceId} 不符，已暂停开页`);
      if (status === 'restricted') throw Error(`拼多多首件货源 ${sourceId} 当前限制采集，已暂停开页`);
      if (status === 'verification' && !waitingForScan) {
        waitingForScan = true;
        await runner.step('mcp__chrome_devtools__select_page', { pageId, bringToFront: true });
        const budget = task?.execution_policy?.exception_review_budget_seconds;
        const seconds = Number.isFinite(budget) && budget >= 0 ? Math.min(budget, 180) : 180;
        deadline = Date.now() + seconds * 1000;
        await onVerificationRequired?.(first.source_key);
      }
      const remaining = deadline - Date.now();
      if (remaining <= 0) throw Error(waitingForScan
        ? `拼多多货源 ${sourceId} 仍在等待扫码验证，完成后可用同一任务续跑`
        : `拼多多首件货源 ${sourceId} 尚未加载可用的商品详情，已暂停开页`);
      await new Promise(resolve => setTimeout(resolve, Math.min(500, remaining)));
    }
  }

  function verifyCollectedSkus(rows, approved) {
    if (!Array.isArray(approved) || rows.length !== approved.length) throw Error('ERP did not return the full approved SKU set');
    const specsKey = specs => claimSkuKey(specs.map(spec => [spec.dimension, spec.value]));
    const variants = new Map(approved.map(sku => [specsKey(sku.specs), sku]));
    if (variants.size !== approved.length) throw Error('Qualified SKU combinations are ambiguous');
    return rows.map(row => {
      const options = row.options.map(([dimension, value]) => ({ dimension, value }));
      const key = specsKey(options);
      const source = variants.get(key);
      if (!source || row.source_sku_id && row.source_sku_id !== source.source_sku_id) {
        throw Error('ERP SKU does not match the exact PDD variant');
      }
      variants.delete(key);
      if (source.sellable && !matchesErpGroupPrice(row, source.cost_cny)) {
        throw Error('ERP source cost differs from the qualified unit group price for ' + (source.pdd_sku_id ?? source.source_sku_id ?? key));
      }
      return { source_sku_id: source.source_sku_id, specs: options, cost_cny: source.cost_cny,
        erp_source_sku_id: row.source_sku_id, match: row.source_sku_id ? 'id_and_specs' : 'exact_specs' };
    });
  }

  async function readCollectionDetail(api, runner, pageId, { sourceId, recordId, captureToFile = false }) {
    const detailRequests = async () => text(await runner.step('mcp__chrome_devtools__list_network_requests', {
      pageId, resourceTypes: ['xhr', 'fetch'], pageSize: 1000
    })).flatMap(line => {
      const match = /reqid=(\d+) GET (https:\/\/www\.huodingdong\.com\/api\/product\/collect\/getDetail\?\S+) \[200\]/.exec(line);
      return match && new URL(match[2]).searchParams.get('id') === recordId ? [Number(match[1])] : [];
    });
    const before = Math.max(0, ...await detailRequests());
    await page(api, runner, pageId, ({ recordId }) => {
      const table = document.querySelector('main .virtual-table-container');
      const bounds = table?.getBoundingClientRect();
      const buttons = [...(table?.querySelectorAll('.virtual-table-tr--line') ?? [])].flatMap(row => {
        const rect = row.getBoundingClientRect();
        if (rect.bottom <= bounds.top || rect.top >= bounds.bottom ||
            row.querySelector('input[type="checkbox"]')?.value !== recordId) return [];
        return [...row.querySelectorAll('button')].filter(e => e.getBoundingClientRect().height > 0 && e.innerText.trim() === '编辑');
      });
      if (buttons.length !== 1) throw Error('Exact read-only collection detail control is unavailable');
      buttons[0].click();
      return true;
    }, { recordId });
    try {
      let requestId;
      for (let n = 0; n < 20 && !requestId; n++) {
        requestId = (await detailRequests()).findLast(id => id > before);
        if (!requestId) await new Promise(resolve => setTimeout(resolve, 150));
      }
      if (!requestId) throw Error('No fresh ERP collection detail response');
      let body;
      if (!captureToFile) {
        const lines = text(await runner.step('mcp__chrome_devtools__get_network_request', { pageId, reqid: requestId }));
        const start = lines.findIndex(line => line.trim() === '### Response Body');
        if (start < 0) throw Error('ERP collection detail response body missing');
        body = lines.slice(start + 1).join('\n').trim();
      }
      if (captureToFile || body.endsWith('... <truncated>')) {
        const responseFilePath = join(tmpdir(), 'hdd-collection-' + randomUUID() + '.network-response');
        try {
          await runner.step('mcp__chrome_devtools__get_network_request', { pageId, reqid: requestId, responseFilePath });
          body = await readFile(responseFilePath, 'utf8');
        } finally {
          await rm(responseFilePath, { force: true });
        }
      }
      const response = JSON.parse(body);
      if (response.type !== 'SUCCESS' || response.code !== '200') throw Error('ERP collection detail failed');
      return { request_id: requestId, record_id: recordId, observed_at: new Date().toISOString(),
        ...readCollectedSource(response.bean, { sourceId, recordId }) };
    } finally {
      // Use a new checked runner so the read-only editor can close after a failed capture.
      await page(api, api.helpers.createCheckedRunner(call), pageId, async () => {
        const pause = () => new Promise(resolve => setTimeout(resolve, 100));
        const dialogs = () => [...document.querySelectorAll('.t-dialog')].filter(e =>
          e.getBoundingClientRect().height > 0 && e.querySelector('#productSku'));
        for (let n = 0; n < 18 && !dialogs().length; n++) await pause();
        const editor = dialogs();
        if (!editor.length) return false;
        const cancel = [...editor[0].querySelectorAll('button')].filter(e =>
          e.closest('.t-dialog') === editor[0] && e.getBoundingClientRect().height > 0 && e.innerText.trim() === '取消');
        if (editor.length !== 1 || cancel.length !== 1) throw Error('Collection detail close control is ambiguous');
        cancel[0].click();
        let discarded = false;
        for (let n = 0; n < 25 && dialogs().length; n++) {
          const discard = [...document.querySelectorAll('.t-dialog button')].find(e => {
            if (discarded || e.innerText.trim() !== '确认' || !e.closest('.t-dialog')?.innerText.includes(
              '尚未保存修改，离开后不会保存修改，是否确认离开？')) return false;
            const b = e.getBoundingClientRect();
            return b.width > 0 && b.height > 0 && e.contains(document.elementFromPoint(b.x+b.width/2, b.y+b.height/2));
          });
          if (discard) {
            discard.click();
            discarded = true;
          }
          await pause();
        }
        if (dialogs().length) throw Error('Collection detail did not close without saving');
        return true;
      }, null);
    }
  }

  async function verifyImportedSkus(api, runner, pageId, { sourceId, recordId, approved }) {
    const proof = await readCollectionDetail(api, runner, pageId, { sourceId, recordId });
    return { request_id: proof.request_id, record_id: recordId, observed_at: proof.observed_at,
      skus: verifyCollectedSkus(proof.skus, approved) };
  }

  async function readClaimSources({ api, items, previous = [], refresh = [] }) {
    const bySource = new Map(previous.map(row => [row.source_key, row]));
    const reopen = new Set(refresh);
    const specs = items.map(({ source_key, state }) => {
      const ingest = state.effects.findLast(effect => effect.action === 'ingest');
      const sourceId = source_key.slice(4);
      const recordId = ingest?.receipt?.data?.record_id;
      if (!/^pdd:\d{1,32}$/.test(source_key) || ingest?.status !== 'verified' ||
          ingest.receipt.data.source_product_id !== sourceId || !/^\d{1,32}$/.test(recordId ?? '')) {
        throw Error('Verified PDD collection required before source readback: ' + source_key);
      }
      const prior = bySource.get(source_key);
      const cached = !reopen.has(source_key) && prior?.erp_collection_id === recordId &&
        Date.parse(prior.observed_at) >= Date.parse(ingest.receipt.observed_at) ? prior : null;
      return { source_key, sourceId, recordId, cached };
    });
    const failed = (status, error) => ({ status, reason: String(error.message).split('\n')[0].slice(0, 200) });
    const readErp = async () => {
      const results = [];
      for (const { source_key, sourceId, recordId, cached } of specs) {
        if (cached?.erp?.status === 'verified') {
          results.push({ ...cached.erp, reused: true });
          continue;
        }
        try {
          let runner = api.helpers.createCheckedRunner(call);
          const collect = await search(api, runner, sourceId, false);
          try {
            await queryErp(runner, collect);
          } catch (error) {
            if (!/Query result render timeout/.test(error.message)) throw error;
            // A stable original ID may already be in view. The native detail
            // click still requires a fresh response for that exact record.
            runner = api.helpers.createCheckedRunner(call);
          }
          const detail = await readCollectionDetail(api, runner, collect.pageId, { sourceId, recordId, captureToFile: true });
          const erp = { status: 'verified', ...detail };
          results.push(erp);
          claimReadbacks.set(source_key, erp);
        } catch (error) {
          results.push(failed('collection_detail_unavailable', error));
        }
      }
      return results;
    };
    const readSource = async ({ sourceId }) => {
      try {
        const runner = api.helpers.createCheckedRunner(call);
        const target = 'https://mobile.yangkeduo.com/goods.html?goods_id=' + sourceId;
        const pageId = await tab(runner, target, url => url.origin === 'https://mobile.yangkeduo.com' &&
          ((url.pathname === '/goods.html' && url.searchParams.get('goods_id') === sourceId) ||
           (url.pathname === '/psnl_verification.html' && url.searchParams.get('from')?.startsWith(target))), true, true);
        return { ...await page(api, runner, pageId, readPddClaimPage, { sourceId }), observed_at: new Date().toISOString() };
      } catch (error) {
        return failed('source_page_unavailable', error);
      }
    };
    const readPdd = async () => {
      const reusable = ['visible', 'app_price_only', 'sold_out'];
      const results = specs.map(spec => reusable.includes(spec.cached?.pdd?.status) &&
        (spec.cached.pdd.status !== 'visible' || Object.hasOwn(spec.cached.pdd, 'source_skus'))
        ? { ...spec.cached.pdd, reused: true } : null);
      const pending = specs.flatMap((spec, index) => results[index] ? [] : [{ spec, index }]);
      const blocked = value => ['verification_required', 'source_access_restricted'].includes(value.status);
      for (let offset = 0; offset < pending.length;) {
        const size = offset === 0 ? 1 : 4;
        const wave = pending.slice(offset, offset + size);
        const resultsInWave = await Promise.all(wave.map(({ spec }) => readSource(spec)));
        wave.forEach(({ index }, i) => { results[index] = resultsInWave[i]; });
        if (resultsInWave.some(blocked)) break;
        offset += size;
      }
      return results;
    };
    const [erp, pdd] = await Promise.all([readErp(), readPdd()]);
    return specs.map(({ source_key, recordId, cached }, index) => ({
      source_key, erp_collection_id: recordId,
      observed_at: erp[index]?.reused && pdd[index]?.reused ? cached.observed_at : new Date().toISOString(),
      erp: erp[index], pdd: pdd[index] ?? { status: 'not_opened_after_source_restriction' }
    }));
  }

  async function configureQuery({ path, selector, sourceId, draft, unclaimed, minimumPageSize }) {
    if (location.origin !== 'https://www.huodingdong.com' || location.pathname !== path) throw Error('Wrong ERP page');
    const visible = e => e?.getBoundingClientRect().height > 0 && getComputedStyle(e).visibility !== 'hidden';
    const pause = () => new Promise(resolve => setTimeout(resolve, 100));
    const waitFor = async (read, message) => {
      for (let n = 0; n < 40; n++) {
        const value = read();
        if (value) return value;
        await pause();
      }
      throw Error(message);
    };
    const unique = matches => matches.length === 1 ? matches[0] : null;
    const radios = () => [...document.querySelectorAll('main input[type="radio"]')].filter(e => visible(e.closest('label')));
    const exact = (list, label) => unique(list.filter(e => visible(e) && e.innerText.trim() === label));
    const radio = await waitFor(() => unique(radios().filter(e => draft
      ? e.value === '0' && /草箱稿|草稿箱/.test(e.closest('label').innerText)
      : unclaimed
        ? e.value === '1' && /^未认领/.test(e.closest('label').innerText)
        : e.value === '' && /^全部/.test(e.closest('label').innerText))), 'ERP status tab unavailable');
    if (!radio.checked) radio.closest('label').click();
    if (draft) {
      const store = await waitFor(() => exact([...document.querySelectorAll('main .select-block-item')], 'AutoRide.-MY'),
        'MY draft filter unavailable');
      if (!store.classList.contains('t-tag--checked')) store.click();
      const name = await waitFor(() => unique([...document.querySelectorAll('main .t-form__item')]
        .filter(e => visible(e) && e.querySelector('label')?.innerText.trim() === '商品筛选')
        .flatMap(e => [...e.querySelectorAll('input[readonly]')].filter(visible))), 'Draft search selector unavailable');
      if (name.value !== '货源ID') {
        name.click();
        const option = await waitFor(() => exact([...document.querySelectorAll('.t-select-option')], '货源ID'),
          'Draft source ID option unavailable');
        option.click();
      }
    }
    const field = await waitFor(() => unique([...document.querySelectorAll(selector)].filter(e => visible(e) &&
      (draft || e.closest('.t-form__item')?.querySelector('label')?.innerText.trim() === '货源ID'))),
    'ERP source ID search field unavailable');
    const index = [...document.querySelectorAll(selector)].filter(visible).indexOf(field);
    if (field.value !== sourceId) {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(field, sourceId);
      field.dispatchEvent(new Event('input', { bubbles: true }));
      field.dispatchEvent(new Event('change', { bubbles: true }));
    }
    if (minimumPageSize > 20) {
      const size = await waitFor(() => unique([...document.querySelectorAll('main .t-pagination input[readonly]')]
        .filter(e => visible(e) && /\d+\s*条\/页/.test(e.value))), 'Collection page size unavailable');
      if (Number.parseInt(size.value, 10) < minimumPageSize) {
        size.click();
        const option = await waitFor(() => [...document.querySelectorAll('.t-select-option')]
          .find(e => visible(e) && /^\d+\s*条\/页$/.test(e.innerText.trim()) &&
            Number.parseInt(e.innerText, 10) >= minimumPageSize), 'Collection page cannot fit this batch');
        const targetSize = Number.parseInt(option.innerText, 10);
        option.click();
        await waitFor(() => Number.parseInt(size.value, 10) === targetSize, 'Collection page size did not settle');
      }
    }
    await waitFor(() => field.value === sourceId && radio.checked &&
      (!draft || exact([...document.querySelectorAll('main .select-block-item.t-tag--checked')], 'AutoRide.-MY')),
    'ERP source filter did not settle');
    return { index, status: radio.value };
  }

  async function search(api, runner, sourceId, draft, { unclaimed = false, minimumPageSize = 0, foreground = false, reload = false } = {}) {
    const path = draft ? draftPath : collectPath, selector = draft ? draftSelector : collectSelector;
    const pageId = await tab(runner, erp + path, url => url.origin === erp && url.pathname === path, reuseTabs);
    if (foreground) await runner.step('mcp__chrome_devtools__select_page', { pageId, bringToFront: true });
    if (reload) await runner.step('mcp__chrome_devtools__navigate_page', { pageId, type: 'reload', timeout: 12000 });
    const { index, status } = await page(api, runner, pageId, configureQuery, { path, selector, sourceId, draft, unclaimed, minimumPageSize });
    const queryBarrier = api.createQueryBarrier({
      path: draft ? '/api/product/draft/getPage' : '/api/product/collect/getPage',
      filters: [{ selector, index, value: sourceId },
        { selector: 'main input[type="radio"][value="' + status + '"]', index: 0, property: 'checked', value: true }],
      render: { rootSelector: 'main .virtual-table-container', rowSelector: '.virtual-table-tr--line',
        loadingSelector: '.t-loading__overlay', emptySelector: '.table-empty-state__title',
        emptyText: '暂无符合条件的数据' }
    });
    return { pageId, queryBarrier };
  }

  async function queryErp(runner, { pageId, queryBarrier }) {
    const before = await queryBarrier.capture(runner, { pageId });
    const clickProof = await queryBarrier.click(runner, { pageId, before });
    const proof = await queryBarrier.wait(runner, { pageId, before, clickProof });
    if (proof.completed !== true || proof.render_verified !== true) throw Error('Current ERP query did not complete and render');
    return proof;
  }

  async function openClaim({ sourceId, recordId, storeId, template, batchRows }) {
    const visible = e => e?.getBoundingClientRect().height > 0 && getComputedStyle(e).visibility !== 'hidden';
    const table = document.querySelector('main .virtual-table-container');
    const waitFor = async (read, message) => {
      for (let n = 0; n < 40; n++) {
        const value = read();
        if (value) return value;
        await new Promise(resolve => setTimeout(resolve, 100));
      }
      throw Error(message);
    };
    if (!table) throw Error('ERP collection table unavailable');
    const rendered = viewport => {
      const bounds = table.getBoundingClientRect();
      return [...table.querySelectorAll('.virtual-table-tr--line')].filter(row => {
        const rect = row.getBoundingClientRect();
        return visible(row) && rect.bottom > Math.max(bounds.top, viewport?.top ?? -Infinity) &&
          rect.top < Math.min(bounds.bottom, viewport?.bottom ?? Infinity);
      });
    };
    const sourceMatches = (row, id) => {
      const sources = [...row.innerText.matchAll(/货源ID[：:]\s*(\d+)/g)].map(match => match[1]);
      return sources.length === 1 && sources[0] === id &&
        row.innerText.split('\n').some(line => line.trim() === '未认领');
    };
    if (batchRows) {
      if (document.visibilityState !== 'visible') throw Error('Bring the collection tab to the foreground before selecting rows');
      const scroller = table.closest('section.tdesign-starter-layout');
      const toolbar = document.querySelector('main .claim-batch-actions');
      if (!scroller || !toolbar) throw Error('Native bulk claim controls unavailable');
      const count = () => Number(toolbar.parentElement.innerText.match(/已选\s*(\d+)\s*\//)?.[1] ?? 0);
      if (count()) throw Error('Clear the existing collection selection before bulk claim');
      const missing = new Map(batchRows.map(row => [row.record_id, row.source_key.slice(4)]));
      const step = Math.floor(scroller.clientHeight * 0.65);
      const bottom = Math.max(0, scroller.scrollHeight - scroller.clientHeight);
      if (step < 1) throw Error('Collection table viewport unavailable');
      for (let y = 0; missing.size; y = Math.min(y + step, bottom)) {
        scroller.scrollTop = y;
        // Let the virtual row pool settle after scrolling. Short rows and table
        // padding need not fill the entire viewport, and the exact ID set is
        // verified independently before opening the claim dialog.
        let previous;
        const visibleRows = await waitFor(() => {
          const viewport = scroller.getBoundingClientRect();
          const current = rendered(viewport);
          if (!current.length || Math.abs(scroller.scrollTop - y) > 2) return null;
          const fingerprint = current.map(row => row.querySelector('input[type="checkbox"]')?.value).join(',');
          const settled = fingerprint === previous;
          previous = fingerprint;
          return settled ? current : null;
        }, 'Collection rows did not render at scroll position ' + y);
        for (const row of visibleRows) {
          const input = row.querySelector('input[type="checkbox"]');
          const record = input?.value, id = missing.get(record);
          if (!id) continue;
          const source = [...row.querySelectorAll('a[href]')].some(a => {
            const link = new URL(a.href);
            return link.origin === 'https://mobile.yangkeduo.com' && link.pathname === '/goods.html' &&
              link.searchParams.get('goods_id') === id;
          });
          if (!sourceMatches(row, id) || !source || input.checked) throw Error('Collection identity or selection has changed: ' + id);
          input.closest('label').click();
          await waitFor(() => input.value === record && input.checked, 'Native checkbox did not select the collection record');
          missing.delete(record);
        }
        if (y === bottom) break;
      }
      if (missing.size) throw Error('Exact unclaimed collection records not rendered: ' + [...missing.values()].join(', '));
      await waitFor(() => count() === batchRows.length, 'Native bulk selection count differs from the batch');
      const buttons = [...toolbar.querySelectorAll('button')].filter(e => visible(e) && !e.disabled && e.innerText.trim() === '认领');
      if (buttons.length !== 1) throw Error('Native bulk claim button unavailable');
      buttons[0].click();
    } else {
      const matches = rendered();
      const scoped = matches.filter(row => row.querySelector('input[type="checkbox"]')?.value === recordId && sourceMatches(row, sourceId));
      if (scoped.length !== 1) throw Error('No exact unclaimed collection record');
      const row = scoped[0], input = row.querySelector('input[type="checkbox"]');
      if (matches.some(other => other !== row && other.querySelector('input[type="checkbox"]')?.checked)) {
        throw Error('Other collection records are selected');
      }
      if (!input.checked) input.closest('label')?.click();
      const buttons = [...row.querySelectorAll('button')].filter(e => visible(e) && e.innerText.trim() === '认领');
      if (buttons.length !== 1) throw Error('Exact claim control is unavailable');
      buttons[0].click();
    }
    const dialog = await waitFor(() => [...document.querySelectorAll('.t-dialog')].find(e =>
      visible(e) && e.innerText.split('\n')[0].trim() === '认领'), 'Claim dialog unavailable');
    const stores = [...dialog.querySelectorAll('input[type="radio"]')].filter(e =>
      e.value === storeId && visible(e.closest('label')) && e.closest('label').innerText.includes('AutoRide.-MY'));
    if (stores.length !== 1) throw Error('Exact MY store is unavailable');
    if (!stores[0].checked) stores[0].closest('label').click();
    const control = await waitFor(() => {
      const input = dialog.querySelector(template);
      return visible(input) ? input : null;
    }, 'Claim template is unavailable');
    if (control.value !== '马来（专属）') {
      control.click();
      const option = await waitFor(() => {
        const options = [...document.querySelectorAll('.t-select-option.configOption')].filter(e =>
          visible(e) && e.innerText.split('\n')[0].trim() === '马来');
        return options.length === 1 ? options[0] : null;
      }, 'Exact MY claim template is unavailable');
      option.click();
      await waitFor(() => dialog.querySelector(template)?.value === '马来（专属）', 'Claim template did not settle');
    }
    return batchRows ?? true;
  }

  async function prepare({ api, item, action, state, task, reconcile = false, validation = false }) {
    const sourceKey = item.source_key;
    if (!/^pdd:\d{1,32}$/.test(sourceKey)) throw Error('PDD source identity required');
    const sourceId = sourceKey.slice(4);
    const runner = api.helpers.createCheckedRunner(call);
    if (action === 'ingest') {
      const collect = parallelCollection ? {
        withErpQuery(queryRunner, read) {
          const result = collectionQuery.then(async () => read(await search(api, queryRunner, sourceId, false)));
          collectionQuery = result.catch(() => {});
          return result;
        }
      } : await search(api, runner, sourceId, false);
      const searchResult = searchFor(task, sourceKey);
      const sourcePageId = reconcile ? undefined : await pddTab(api, runner, sourceId, searchResult);
      if (!reconcile && !validation && !state?.task?.collection_before_qualification && task?.defaults?.pdd_cost_price_basis === 'group') {
        const approved = state?.qualification?.sku_matrix;
        if (!Array.isArray(approved) || !approved.length ||
            approved.some(sku => !/^\d{1,32}$/.test(sku.source_sku_id) || sku.price_basis !== 'group' ||
              sku.sellable && !(sku.cost_cny > 0))) {
          throw Error('Qualified PDD SKU and group-price evidence is required');
        }
      }
      return { erpPageId: collect.pageId, withErpQuery: collect.withErpQuery, sourcePageId, rowSelector: rows, searchFields: [],
        requireSearchOrigin, searchImagePath: searchResult?.image_path,
        successText: '未认领', queryBarrier: collect.queryBarrier, collectionControl: { selector: pickCollection },
        cacheControl: { selector: 'button.hdd_collect-button_HPXqD[type="normal"]' },
        queryAttempts: 4, queryIntervalMs: 2000 };
    }
    if (action === 'claim') {
      const draft = await search(api, runner, sourceId, true, { foreground: reconcile });
      const collect = reconcile ? null : await search(api, runner, sourceId, false);
      let skuReadback;
      if (collect && !validation) {
        const recordId = state?.effects.findLast(effect => effect.action === 'ingest')?.receipt?.data?.record_id;
        if (!recordId) throw Error('Verified collection record ID required before claim');
        await queryErp(runner, collect);
        if (task?.defaults?.pdd_cost_price_basis === 'group') {
          skuReadback = await verifyImportedSkus(api, runner, collect.pageId, {
            sourceId, recordId, approved: state.qualification?.sku_matrix
          });
        }
        await page(api, runner, collect.pageId, openClaim, { sourceId, recordId, storeId: shopId, template: claimTemplate });
      }
      return { erpPageId: collect?.pageId ?? draft.pageId, draftPageId: draft.pageId,
        draftQueryBarrier: draft.queryBarrier, queryAttempts: 4, queryIntervalMs: 2000, successText: '未认领',
        context: skuReadback ? { collected_sku_readback: skuReadback } : {},
        claimControls };
    }
    throw Error('Fresh listing preparation is required before publishing');
  }

  async function verifyIngest({ api, item, state, runner = api.helpers.createCheckedRunner(call) }) {
    const effect = state.effects.findLast(effect => effect.action === 'ingest');
    const sourceId = item.source_key.slice(4);
    const recordId = effect?.receipt?.data?.record_id;
    if (effect?.status !== 'verified' || !recordId) throw Error('Verified ingest record is required');
    const fresh = claimReadbacks.get(item.source_key);
    if (fresh?.record_id === recordId) return { request_id: fresh.request_id, record_id: recordId,
      observed_at: fresh.observed_at, skus: verifyCollectedSkus(fresh.skus, state.qualification?.sku_matrix) };
    const collect = await search(api, runner, sourceId, false);
    await queryErp(runner, collect);
    return verifyImportedSkus(api, runner, collect.pageId, {
      sourceId, recordId, approved: state.qualification?.sku_matrix
    });
  }

  async function prepareClaimBatch({ api, items, task, runner = api.helpers.createCheckedRunner(call), preview = false }) {
    const batchRows = items.map(item => {
      const ingest = item.state.effects.findLast(effect => effect.action === 'ingest');
      const data = ingest?.receipt?.data;
      if (!/^pdd:\d{1,32}$/.test(item.source_key) || ingest?.status !== 'verified' ||
          item.source_key !== 'pdd:' + data?.source_product_id || !/^\d{1,32}$/.test(data?.record_id)) {
        throw Error('Exact verified ERP intake required for bulk claim: ' + item.source_key);
      }
      return { source_key: item.source_key, record_id: data.record_id };
    });
    if (!batchRows.length || new Set(batchRows.map(row => row.record_id)).size !== batchRows.length ||
        new Set(batchRows.map(row => row.source_key)).size !== batchRows.length) {
      throw Error('Bulk claim requires distinct intake records and sources');
    }
    const source = api.createSourceStages(api.createExecutor({ call }));
    const draftChecks = [];
    for (const { source_key } of batchRows) {
      const draft = await search(api, runner, source_key.slice(4), true);
      const proof = await queryErp(runner, draft);
      const result = await source.readErpExactRow(runner, { pageId: draft.pageId,
        sourceKey: source_key, rowSelector: rows, phase: 'claim' });
      if (result.exists) throw Error('Existing MY draft requires reconciliation: ' + source_key);
      draftChecks.push({ source_key, query: proof, existing: false });
    }
    const skuReadbacks = [];
    if (!preview && task.defaults?.pdd_cost_price_basis === 'group') {
      for (const item of items) {
        skuReadbacks.push({ source_key: item.source_key, ...await verifyIngest({ api, item, state: item.state, runner }) });
      }
    }
    const collect = await search(api, runner, '', false, { unclaimed: true, minimumPageSize: batchRows.length, foreground: true,
      reload: true });
    await queryErp(runner, collect);
    const config = { pageId: collect.pageId, ...claimControls, expectedSelectedCount: batchRows.length };
    const cancel = () => api.helpers.createCheckedRunner(call).step('mcp__chrome_devtools__navigate_page',
      { pageId: collect.pageId, type: 'reload', timeout: 12000 });
    let ready = false;
    try {
      const selected = await page(api, runner, collect.pageId, openClaim, { storeId: shopId, template: claimTemplate, batchRows });
      const dialog = await source.checkClaimDialog(runner, { ...config, click: false });
      const proof = { mode: preview ? 'no_submit' : 'preflight', selected, draft_checks: draftChecks,
        ...(skuReadbacks.length && { sku_readbacks: skuReadbacks }), ...dialog };
      ready = true;
      if (preview) return { ...proof, submitted: false };
      return { proof, confirm: confirmRunner => source.checkClaimDialog(confirmRunner, { ...config, click: true }), cancel };
    } finally {
      if (preview || !ready) await cancel();
    }
  }

  return { prepare, prepareClaimBatch, readClaimSources, verifyIngest, waitForFirstSource, parallelCollection };
}

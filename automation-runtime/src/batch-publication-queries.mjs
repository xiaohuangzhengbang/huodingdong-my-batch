import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { verifyPublishHistory } from './publish-history-evidence.mjs';
import { loadRun } from './engine.mjs';
import { compareOnlineSkus } from './sku-readback.mjs';
export { compareOnlineSkus } from './sku-readback.mjs';

const base = 'https://www.huodingdong.com/member/product/tiktok/';
const id = value => typeof value === 'string' && /^\d+$/.test(value);
const read = file => JSON.parse(readFileSync(file, 'utf8'));
const lines = result => result.content.flatMap(block => (block.text ?? '').split('\n'));
const sourceOf = row => row.sourcePlatformCode + ':' + row.sourceId;
const erpTime = value => typeof value === 'string' ? Date.parse(value.replace(' ', 'T') + '+08:00') : NaN;
const historyInput = 'main form input[placeholder="请输入"]';
const onlineInput = 'main form input[placeholder="请输入商品ID"]';
export const shopStatuses = ['ACTIVATE', 'PENDING', 'STOP_SALE', 'SELLER_DEACTIVATED', 'DRAFT', 'DELETED'];
const concernTabs = [['PLATFORM_DEACTIVATED', '平台暂停销售'], ['FREEZE', '平台冻结'], ['FAILED', '未通过']];

export function createBatchPublicationQueries({ api, call, task, taskPath, isolatedPages = false,
  evidenceDir = resolve(dirname(taskPath), 'evidence') }) {
  const { store_name: store, platform_id: shopId, listing_country: country } = task.scope;
  const dir = resolve(evidenceDir, 'listing-query-' + randomUUID());
  mkdirSync(dir, { recursive: true });
  const runner = api.helpers.createCheckedRunner(call);
  const toolWith = current => (name, args) => current.step('mcp__chrome_devtools__' + name, args);
  const tool = toolWith(runner);
  const evaluate = async (pageId, fn, value, browser = tool) => api.helpers.toolValue(await browser('evaluate_script', {
    pageId, waitForStableDom: false, function: '() => (' + fn.toString() + ')(' + JSON.stringify(value) + ')'
  }));
  const pages = new Map();
  const ownedPages = new Set();
  const counts = { shop_pages: 0, history_pages: 0, sku_details: 0 };
  let serial = 0, activeOnlineIds, pendingActiveRefresh;
  const write = (label, data) => {
    const path = resolve(dir, label + '.json');
    writeFileSync(path, JSON.stringify(data, null, 2) + '\n', { flag: 'wx' });
    return path;
  };
  async function page(kind) {
    if (pages.has(kind)) return pages.get(kind);
    const url = base + (kind === 'shop' ? 'shop-product' : 'publish-record');
    const find = (result, selected = false) => lines(result).filter(line =>
      line.includes('(' + url + ')') && (!selected || line.includes('[selected]')))
      .map(line => Number(/^\s*(\d+):/.exec(line)?.[1])).filter(Number.isInteger);
    let pageId = isolatedPages ? undefined : find(await tool('list_pages', {})).at(-1);
    if (pageId === undefined) {
      pageId = find(await tool('new_page', { url, timeout: 12000 }), true).at(-1);
      if (Number.isInteger(pageId)) ownedPages.add(pageId);
    }
    if (!Number.isInteger(pageId)) throw Error('ERP query tab unavailable for ' + kind);
    pages.set(kind, pageId);
    return pageId;
  }
  async function close() {
    for (const pageId of ownedPages) await call('mcp__chrome_devtools__close_page', { pageId });
    ownedPages.clear();
  }

  async function configure(pageId, kind, status, onlineIds, tabLabel) {
    const value = kind === 'shop' ? onlineIds.join(',') : store;
    await evaluate(pageId, async ({ kind, status, value, store, onlineInput, historyInput, tabLabel }) => {
      const visible = e => e?.getBoundingClientRect().height > 0 && getComputedStyle(e).visibility !== 'hidden';
      const find = (root, selector) => [...root.querySelectorAll(selector)].filter(visible);
      const waitFor = async lookup => {
        for (let turn = 0; turn < 40; turn++) {
          const results = lookup();
          if (results.length === 1) return results[0];
          await new Promise(resolve => setTimeout(resolve, 75));
        }
        throw Error('ERP query control unavailable or ambiguous');
      };
      const main = await waitFor(() => find(document, 'main'));
      const set = (input, next) => {
        if (input.value === next) return;
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(input, next);
        for (const type of ['input', 'change']) input.dispatchEvent(new Event(type, { bubbles: true }));
      };
      const option = label => waitFor(() => find(document, '.t-select-option').filter(e => label.test(e.innerText.trim())));
      if (kind === 'shop') {
        const tags = find(main, '.shop-cascader .t-tag').map(e => e.innerText.trim());
        if (tags.length !== 1 || tags[0] !== store) throw Error('Select the batch store on the ERP product list');
        if (!find(document, onlineInput).length) {
          const mode = await waitFor(() => find(main, 'form input[readonly]').filter(e =>
            /^(商品标题|货源ID|主货号|平台SKU|全球商品ID|货源平台)$/.test(e.value)));
          mode.click();
          (await option(/^商品(?:编号|ID)$/)).click();
        }
        set(await waitFor(() => find(document, onlineInput)), value);
      } else {
        const fields = find(document, historyInput);
        if (fields.length !== 3 || !fields[0].closest('.t-form__item')?.innerText.includes('店铺名称')) {
          throw Error('ERP publication history filter unavailable');
        }
        fields.forEach((field, index) => set(field, index === 0 ? value : ''));
      }
      const size = find(main, '.t-pagination input[readonly]').at(0);
      if (size && !/^500\s*条\/页$/.test(size.value)) {
        size.click();
        (await option(/^500\s*条\/页$/)).click();
      }
      const radio = await waitFor(() => [...main.querySelectorAll('input[type=radio]')].filter(e => {
        const label = e.closest('label');
        return e.value === status && visible(label) && (kind === 'shop' || /发布中|发布成功|发布失败/.test(label.innerText));
      }));
      if (!radio.checked) radio.closest('label').click();
      if (tabLabel) {
        const tab = await waitFor(() => find(main, '.t-tabs__nav-item').filter(e => e.innerText.split('\n')[0].trim() === tabLabel));
        if (!tab.classList.contains('t-is-active')) tab.click();
      }
      return true;
    }, { kind, status, value, store, onlineInput, historyInput, tabLabel });
    return value;
  }

  async function scanStatus(kind, status, onlineIds = [], [subStatus, tabLabel] = ['', null]) {
    const pageId = await page(kind), shop = kind === 'shop';
    const value = await configure(pageId, kind, status, onlineIds, tabLabel);
    const statusSelector = 'main input[type=radio][value="' + status + '"]';
    const filters = [{ selector: shop ? onlineInput : historyInput, value, ...(!shop && { index: 0 }) },
      { selector: statusSelector, property: 'checked', value: true, ...(!shop && { index: 0 }) }];
    const barrier = api.createQueryBarrier({ path: shop ? '/api/product/shop/getPage' : '/api/product/publishRecord/getPublishRecordPage',
      filters, timeoutMs: 10000, render: {
        rootSelector: shop ? '.shop-product-container' : 'main .virtual-table-container',
        loadingSelector: shop ? '.t-loading' : '.t-loading__overlay', rowSelector: '.virtual-table-tr--line',
        emptySelector: shop ? '.virtual-table-empty .table-empty-state__title' : '.table-empty-state__title',
        emptyText: '暂无符合条件的数据'
      } });
    const refs = [], rows = [];
    let total, size, pageCount, observed_at;
    for (let current = 1; ; current++) {
      const before = await barrier.capture(runner, { pageId });
      const clickProof = await barrier.click(runner, { pageId, before,
        ...(current > 1 && { selector: '.t-pagination .t-pagination__btn-next' }) });
      const proof = await barrier.wait(runner, { pageId, before, clickProof });
      const stem = resolve(dir, kind + '-' + status + '-' + (++serial));
      const request = stem + '.network-request', response = stem + '.network-response';
      await tool('get_network_request', { pageId, reqid: proof.request_id, requestFilePath: request, responseFilePath: response });
      counts[shop ? 'shop_pages' : 'history_pages']++;
      const body = new URLSearchParams(readFileSync(request, 'utf8'));
      const raw = read(response);
      const excluded = ['marked', 'region', 'itemName', 'itemSkus', 'modelSku', 'hasSizeChart', 'hasVideo',
        'sourceId', 'globalItemId', 'sourcePlatformCode', 'createTimeStart', 'createTimeEnd', 'groupIds',
        'minSale', 'maxSale', 'sourceType', 'infringementCheckStatus', 'infringementCheckRiskLabelsIncludeBit',
        'infringementCheckRiskLabelsExcludeBit', 'aiOptimizationStatus'];
      if (shop && (body.get('platformShopId') !== shopId || body.get('itemStatus') !== status ||
          (body.get('itemSecondStatus') ?? '') !== subStatus ||
          body.get('itemIds') !== value || excluded.some(name => body.get(name)))) throw Error('Online list query differs from the batch scope');
      if (!shop && ['taskType', 'createTimeStart', 'createTimeEnd', 'creatorId', 'subTaskType', 'subTaskStatus']
        .some(name => body.get(name))) throw Error('Publication history is restricted by another filter');
      total ??= Number(raw.total);
      size ??= Number(raw.size);
      pageCount ??= Math.ceil(total / size);
      if (!Number.isSafeInteger(total) || total < 0 || !Number.isSafeInteger(size) || size < 1 ||
          body.get('platform') !== '2' || Number(body.get('size')) !== size || Number(body.get('current')) !== current ||
          Number(raw.total) !== total || Number(raw.size) !== size || Number(raw.current) !== current ||
          Number(raw.pages) !== pageCount || !Array.isArray(raw.records) ||
          raw.records.length !== Math.min(size, Math.max(0, total - (current - 1) * size))) {
        throw Error('Incomplete or changed ERP query: ' + kind + ' ' + status);
      }
      if (shop && raw.records.some(row => row.platformShopId !== shopId || row.shopName !== store || row.region !== country ||
          (onlineIds.length && !onlineIds.includes(row.itemId)))) throw Error('Online query returned a row outside the batch store or IDs');
      if (!shop && raw.records.some(row => row.platformShopId !== shopId || row.shopName !== store)) {
        throw Error('Publication history contains a row outside the exact batch store');
      }
      refs.push({ request, response });
      rows.push(...raw.records.map(row => ({ ...row, observed_at: proof.observed_at, evidence_ref: response })));
      observed_at = proof.observed_at;
      if (current >= pageCount) break;
    }
    if (new Set(rows.map(row => row.id)).size !== rows.length) throw Error('ERP records changed during pagination');
    return { refs, rows, observed_at };
  }

  async function scanShop(statuses, onlineIds = []) {
    const sets = [];
    for (const status of statuses) {
      for (const tab of status === 'STOP_SALE' ? concernTabs : [undefined]) {
        sets.push({ status, sub_status: tab?.[0] ?? null, ...await scanStatus('shop', status, onlineIds, tab) });
      }
      if (status === 'ACTIVATE' && onlineIds.length) activeOnlineIds = onlineIds;
    }
    return sets;
  }
  async function scanHistory(draftIds) {
    const sets = [];
    for (const status of ['0', '1', '2']) sets.push({ status, ...await scanStatus('history', status) });
    const scans = Object.fromEntries(sets.map(result => [result.status, result.refs]));
    const verified = verifyPublishHistory({ scans, store, since: task.metrics.started_at, draftIds });
    return { ...verified, scans, rows: sets.flatMap(set => set.rows.filter(row => draftIds.includes(row.productId))
      .map(row => ({ ...row, published_status: set.status, store }))) };
  }

  async function readSku({ sourceKey, draftId, onlineRow, draftRef }) {
    if (pendingActiveRefresh) {
      await scanStatus('shop', 'ACTIVATE', pendingActiveRefresh);
      pendingActiveRefresh = null;
    }
    const pageId = await page('shop');
    const onlineId = onlineRow.itemId;
    const detailTool = toolWith(api.helpers.createCheckedRunner(call));
    const requests = async () => lines(await detailTool('list_network_requests', {
      pageId, resourceTypes: ['xhr', 'fetch'], pageSize: 1000
    })).map(line => /^reqid=(\d+) GET https:\/\/www\.huodingdong\.com\/api\/product\/shop\/getDetail\?id=(\d+)&[^ ]* \[200\]$/.exec(line))
      .filter(match => match?.[2] === onlineRow.id).map(match => Number(match[1]));
    const watermark = Math.max(0, ...await requests());
    const onSale = await evaluate(pageId, async ({ onlineId, store }) => {
      const root = document.querySelector('main .virtual-table-container');
      if (!root) throw Error('Online table unavailable');
      if ([...document.querySelectorAll('.t-dialog')].some(node =>
        node.getBoundingClientRect().height > 0 && node.innerText.includes('销售信息'))) throw Error('An online detail dialog is already open');
      let scroller = root;
      while (scroller && !(scroller.clientHeight && scroller.scrollHeight > scroller.clientHeight + 20 &&
          /auto|scroll/.test(getComputedStyle(scroller).overflowY))) scroller = scroller.parentElement;
      const visibleRow = () => {
        const bounds = (scroller ?? root).getBoundingClientRect();
        const rows = [...root.querySelectorAll('.virtual-table-tr--line')].filter(row => {
          const rect = row.getBoundingClientRect();
          return rect.height > 0 && rect.top < bounds.bottom && rect.bottom > bounds.top &&
            row.querySelector('[data-value="' + onlineId + '"]') && row.innerText.includes(store);
        });
        const options = rows.flatMap(row => [...row.querySelectorAll('button')]).filter(button =>
          button.innerText.trim() === '编辑' && !button.disabled && button.getBoundingClientRect().height > 0);
        if (options.length > 1) throw Error('Online detail control is ambiguous: ' + onlineId);
        if (!options.length) return null;
        const onSale = rows[0].innerText.split('\n').some(line => line.trim() === '在售中');
        options[0].click();
        return onSale;
      };
      const alreadyVisible = visibleRow();
      if (alreadyVisible !== null) return alreadyVisible;
      if (scroller) {
        let top = 0;
        for (let position = 0; position < 24; position++) {
          scroller.scrollTo({ top, behavior: 'instant' });
          for (let attempt = 0; attempt < 4; attempt++) {
            await new Promise(resolve => setTimeout(resolve, 65));
            const observed = visibleRow();
            if (observed !== null) return observed;
          }
          // The virtual table expands its measured height as it renders more rows.
          const max = scroller.scrollHeight - scroller.clientHeight;
          const next = Math.min(max, scroller.scrollTop + Math.max(1, Math.floor(scroller.clientHeight / 2)));
          if (next <= scroller.scrollTop) break;
          top = next;
        }
      }
      throw Error('Online detail control not found: ' + onlineId);
    }, { onlineId, store }, detailTool);
    let requestId;
    try {
      for (let attempt = 0; attempt < 35 && !requestId; attempt++) {
        requestId = (await requests()).findLast(value => value > watermark);
        if (!requestId) await delay(100);
      }
      if (!requestId) throw Error('Fresh exact online SKU detail was not returned for ' + onlineId);
      const online_detail_ref = resolve(dir, 'online-skus-' + onlineId + '-' + (++serial) + '.network-response');
      await detailTool('get_network_request', { pageId, reqid: requestId, responseFilePath: online_detail_ref });
      counts.sku_details++;
      return { ...compareOnlineSkus({ sourceKey, draftId, onlineRow, draft: read(draftRef), online: read(online_detail_ref) }),
        draft_detail_ref: draftRef, online_detail_ref, online_list_ref: onlineRow.evidence_ref, on_sale_label: onSale };
    } finally {
      await evaluate(pageId, async () => {
        const visible = e => e?.isConnected && e.getBoundingClientRect().height > 0 &&
          getComputedStyle(e).visibility === 'visible';
        const dialogs = () => [...document.querySelectorAll('.t-dialog')].filter(visible);
        const button = (dialog, label) => [...dialog.querySelectorAll('button')].find(e =>
          visible(e) && !e.disabled && e.innerText.trim() === label);
        let detail, cancelled = false, confirmed = false;
        const before = new Set(dialogs());
        for (let attempt = 0; attempt < 40; attempt++) {
          if (cancelled) {
            if (!visible(detail)) return true;
            const discard = dialogs().find(dialog => !before.has(dialog) &&
              dialog.querySelector('.t-dialog__body')?.innerText.trim() === '尚未保存修改，离开后不会保存修改，是否确认离开？');
            const confirm = discard && button(discard, '确认');
            if (confirm && !confirmed) {
              confirm.click();
              confirmed = true;
            }
          } else {
            detail = dialogs().find(e => e.innerText.includes('销售信息'));
            const cancel = detail && button(detail, '取消');
            if (cancel) {
              cancel.click();
              cancelled = true;
            }
          }
          await new Promise(resolve => setTimeout(resolve, 100));
        }
        throw Error('Online detail could not be closed without saving');
      }, null, toolWith(api.helpers.createCheckedRunner(call))).catch(async error => {
        if (isolatedPages && ownedPages.has(pageId) && activeOnlineIds) {
          pages.delete('shop');
          pendingActiveRefresh = activeOnlineIds;
          const closed = await call('mcp__chrome_devtools__close_page', { pageId }).catch(() => null);
          if (closed && !closed.isError) ownedPages.delete(pageId);
        }
        throw error;
      });
    }
  }
  async function checkDuplicates(items) {
    const started = Date.now();
    const shop = await scanShop(shopStatuses);
    const draftIds = [...new Set(items.flatMap(item => [item.draftId, item.previousDraftId]).filter(Boolean))];
    const history = await scanHistory(draftIds);
    const records = items.map(({ sourceKey, draftId, previousDraftId }) => {
      const online = shop.flatMap(set => set.rows.filter(row => sourceOf(row) === sourceKey ||
        row.collectProductId === draftId || previousDraftId && row.collectProductId === previousDraftId)
        .map(row => ({ status: set.status, sub_status: set.sub_status, online_id: row.itemId, draft_id: row.collectProductId })));
      const matches = history.matches.filter(row => row.draft_id === draftId || row.draft_id === previousDraftId);
      return { source_key: sourceKey, draft_id: draftId, clear: !online.length && !matches.length, online, matches };
    });
    const summary = { elapsed_seconds: (Date.now() - started) / 1000, records,
      all_status_scan: shop.map(result => ({ status: result.status, sub_status: result.sub_status,
        checked: result.rows.length, pages: result.refs })), history: history.scans };
    return { ...summary, evidence_ref: write('batch-deduplication-' + (++serial), summary) };
  }
  return { counts, write, scanShop, scanHistory, readSku, checkDuplicates, close };
}

export async function reconcileBatchPublications({ api, queries, task, entries, probePromotion, observe, waitForProcessing }) {
  const reader = api.createPublicationReconciler();
  const expires = Date.now() + 180000;
  const unresolved = entries.filter(entry => !['verified', 'failed'].includes(entry.intent.status));
  const outstanding = new Set(new Map(unresolved.map(entry => [entry.intent.intent_id, entry])).values());
  const observations = new Map();
  const onlineIds = new Map([...outstanding].map(entry => [entry, entry.intent.receipt?.data?.online_product_id ?? null]));
  const observeFrom = (entry, proof, row = null) => reader.normalize({ ...entry, intentId: entry.intent.intent_id,
    readback: { source_key: entry.sourceKey, draft_id: entry.draftId, intent_id: entry.intent.intent_id,
      country: task.scope.listing_country, store: task.scope.store_name, request_and_render_verified: true,
      evidence_ref: proof.evidence_ref, observed_at: proof.observed_at,
      rows: row ? [{ ...row, source_key: entry.sourceKey, draft_id: entry.draftId }] : [] } });
  try {
    for (let round = 0; outstanding.size; round++) {
      const needingId = [...outstanding].filter(entry => !onlineIds.get(entry));
      if (needingId.length) {
        const history = await queries.scanHistory(needingId.map(entry => entry.draftId));
        const proof = { observed_at: new Date().toISOString(), evidence_ref: queries.write('publication-records-' + (round + 1) +
          '-' + randomUUID(), { scans: history.scans, matches: history.matches, records: history.rows.map(row => {
            const elapsed = (erpTime(row.updateTime) - erpTime(row.createTime)) / 1000;
            return { draft_id: row.productId, record_id: row.id, online_product_id: row.targetItemId ?? null,
              status: row.published_status, erp_created_at: row.createTime ?? null,
              erp_terminal_update_at: row.published_status === '0' ? null : row.updateTime ?? null,
              erp_queue_and_publish_seconds: row.published_status !== '0' && elapsed >= 0 ? elapsed : null,
              observed_at: row.observed_at, evidence_ref: row.evidence_ref };
          }) }) };
        for (const entry of needingId) {
          const matches = history.rows.filter(row => row.productId === entry.draftId &&
            erpTime(row.createTime) >= Math.floor(Date.parse(entry.intent.started_at) / 1000) * 1000);
          const found = matches.length === 1 ? matches[0] : null;
          if (found?.published_status === '1' && id(found.targetItemId)) onlineIds.set(entry, found.targetItemId);
          const code = typeof found?.remarks === 'string' ? /(?:ErrCode|错误码)\s*[:：]\s*([\w-]+)/i.exec(found.remarks)?.[1] : null;
          const row = found?.published_status === '0' ? { status: 'processing' } :
            found?.published_status === '2' && code ? { status: 'failed', code, reason: found.remarks } : null;
          observations.set(entry, observeFrom(entry, found ?? proof, row));
          if (row?.status === 'failed') outstanding.delete(entry);
        }
      }
      const withId = [...outstanding].filter(entry => onlineIds.get(entry));
      if (withId.length) {
        const [active] = await queries.scanShop(['ACTIVATE'], withId.map(entry => onlineIds.get(entry)));
        for (const entry of withId) {
          const onlineId = onlineIds.get(entry);
          const matches = active.rows.filter(row => row.itemId === onlineId &&
            sourceOf(row) === entry.sourceKey && row.collectProductId === entry.draftId);
          const row = matches.length === 1 ? matches[0] : null;
          if (!row || row.itemStatus !== 'ACTIVATE' || row.auditStatus != null && row.auditStatus !== 'APPROVED') continue;
          let sku;
          try {
            sku = await queries.readSku({ ...entry, onlineRow: row, draftRef: entry.intent.review.evidence_ref });
          } catch (error) {
            sku = { source_key: entry.sourceKey, draft_id: entry.draftId, online_product_id: onlineId,
              status: 'unverified', reason: error.message.split('\n')[0] };
          }
          const sku_audit_ref = queries.write('sku-audit-' + onlineId + '-' + randomUUID(), sku);
          const approved = row.auditStatus === 'APPROVED';
          const onSale = approved || sku.on_sale_label;
          let candidate;
          if (onSale && sku.status === 'matched' && probePromotion) {
            try {
              const proof = await probePromotion(onlineId);
              if (proof.online_product_id !== onlineId || proof.store !== task.scope.store_name) throw Error('Promotion candidate identity differs');
              candidate = queries.write('promotion-candidate-' + onlineId + '-' + randomUUID(), { ...proof,
                source_key: entry.sourceKey, draft_id: entry.draftId, intent_id: entry.intent.intent_id });
            } catch (error) {
              queries.write('promotion-candidate-error-' + onlineId + '-' + randomUUID(), { reason: error.message });
            }
          }
          observations.set(entry, observeFrom(entry, row, { status: 'online', online_product_id: onlineId,
            online_status: approved ? 'ACTIVATE' : 'ACTIVE', audit_status: row.auditStatus ?? null,
            ...(onSale && !approved && { audit_status_observation: 'not_exposed', online_status_text: '在售中' }),
            online_row_evidence_ref: row.evidence_ref, sku_audit_ref, sku_audit_status: sku.status,
            promotion_eligible: candidate ? true : null, ...(candidate && { promotion_candidate_ref: candidate }) }));
          outstanding.delete(entry);
        }
        const pending = withId.filter(entry => outstanding.has(entry));
        if (pending.length) {
          const [review] = await queries.scanShop(['PENDING'], pending.map(entry => onlineIds.get(entry)));
          const proof = { evidence_ref: review.refs.at(-1).response, observed_at: review.observed_at };
          for (const entry of pending) {
            const row = review.rows.find(row => row.itemId === onlineIds.get(entry) &&
              row.collectProductId === entry.draftId && sourceOf(row) === entry.sourceKey);
            observations.set(entry, observeFrom(entry, row ?? proof, row ? { status: 'processing' } : null));
          }
        }
      }
      const processing = [...outstanding].some(entry => observations.get(entry)?.data?.platform_request_pending === true);
      if (!outstanding.size || !waitForProcessing || Date.now() >= expires || !processing && round >= 1) break;
      await delay(Math.min(5000, Math.max(0, expires - Date.now())));
    }
  } finally {
    const errors = [];
    for (const [entry, receipt] of observations) {
      try { await observe(entry, receipt); }
      catch (error) { errors.push(entry.sourceKey + ': ' + error.message); }
    }
    if (errors.length) throw Error(errors.join(' | '));
  }
}

export async function auditExistingBatchSkus({ api, call, task, taskPath, evidenceDir }) {
  const started = Date.now();
  const items = task.products.map(({ identity }) => {
    const { source_key: sourceKey, source_product_id } = identity;
    const item = { sourceKey, draftId: identity.draft_id ?? null, onlineId: identity.online_product_id ?? null };
    try {
      const run = loadRun(resolve(dirname(taskPath), 'items', source_product_id, 'runtime-state.json'));
      const publish = run.effects.findLast(effect => effect.action === 'publish');
      const data = publish?.receipt?.data;
      if (run.identity.source_key !== sourceKey || run.identity.draft_id !== data?.draft_id ||
          item.draftId && item.draftId !== data.draft_id || item.onlineId && item.onlineId !== data.online_product_id ||
          !id(data?.online_product_id) || !publish.review?.evidence_ref) {
        throw Error('No matching existing publication receipt');
      }
      return { ...item, draftId: data.draft_id, onlineId: data.online_product_id, draftRef: publish.review.evidence_ref };
    } catch (error) {
      return { ...item, reason: error.message.split('\n')[0] };
    }
  });
  const queries = createBatchPublicationQueries({ api, call, task, taskPath, evidenceDir, isolatedPages: true });
  try {
    const eligible = items.filter(item => !item.reason);
    const ids = [...new Set(eligible.map(item => item.onlineId))];
    const [active] = ids.length ? await queries.scanShop(['ACTIVATE'], ids) : [];
    const rows = [];
    for (const item of items) {
      let audit;
      try {
        if (item.reason) throw Error(item.reason);
        const matches = active.rows.filter(row => row.itemId === item.onlineId && row.collectProductId === item.draftId &&
          sourceOf(row) === item.sourceKey && row.itemStatus === 'ACTIVATE');
        if (matches.length !== 1) throw Error('No unique on-sale batch row');
        audit = await queries.readSku({ ...item, onlineRow: matches[0] });
      } catch (error) {
        audit = { source_key: item.sourceKey, draft_id: item.draftId, online_product_id: item.onlineId,
          status: 'unverified', reason: error.message.split('\n')[0] };
      }
      const evidence_ref = queries.write('sku-audit-' + (item.onlineId ?? item.sourceKey.replace(':', '-')) + '-' + randomUUID(), audit);
      rows.push({ ...audit, evidence_ref });
    }
    const sum = field => rows.every(row => Number.isInteger(row[field]))
      ? rows.reduce((n, row) => n + row[field], 0) : null;
    const result = { batch_id: task.batch_id, mode: 'read_only', observed_at: new Date().toISOString(),
      elapsed_seconds: (Date.now() - started) / 1000, queries: queries.counts,
      checked_products: rows.length, enabled_draft_skus: sum('enabled_draft_skus'),
      actual_online_skus: sum('actual_online_skus'),
      matched_products: rows.filter(row => row.status === 'matched').length,
      differing_products: rows.filter(row => row.status === 'differs').length,
      unverified_products: rows.filter(row => row.status === 'unverified').length,
      online_list_refs: active?.refs.map(row => row.response) ?? [], rows };
    return { ...result, evidence_ref: queries.write('batch-online-sku-audit', result) };
  } finally {
    await queries.close();
  }
}

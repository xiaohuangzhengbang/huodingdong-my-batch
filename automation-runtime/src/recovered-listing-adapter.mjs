import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { loadRun, readDraftDetailEvidence } from './engine.mjs';
import { listingReadbackControls, originalErpLanguage } from './listing-readback-controls.mjs';
import { verifyPublishHistory } from './publish-history-evidence.mjs';

const statusTabs = ['ACTIVATE', 'PENDING', 'STOP_SALE', 'SELLER_DEACTIVATED', 'DRAFT', 'DELETED'];
const erp = 'https://www.huodingdong.com/member/product/tiktok/';
const text = reply => reply.content.flatMap(block => (block.text ?? '').split('\n'));
const checks = Object.fromEntries('category_attributes title_description images_visual main_image_count_and_order sku_enabled_and_image_binding logistics pricing warehouse_stock my_only'.split(' ').map(name => [name, 'verified']));
const load = path => JSON.parse(readFileSync(path, 'utf8'));

export function createRecoveredListingPlans({ call, preparedRows, contentPlans, fresh = false, probePromotion, batchQueries }) {
  let editTab, duplicateSnapshot;
  async function prepare({ api, stages, item, task, taskPath, readbackOnly = false }) {
    const source_key = item.source_key, draft_id = item.next.ids.draft_id;
    const content = contentPlans.find(plan => plan.source_key === source_key && plan.draft_id === draft_id);
    const saved = preparedRows.find(row => row.source_key === source_key && row.status === 'verified' && row.pricing);
    if (!readbackOnly && (!content || !saved)) {
      throw Error(preparedRows.find(row => row.source_key === source_key)?.reason ??
        'This draft has no verified preparation and template receipt');
    }
    const runner = api.helpers.createCheckedRunner(call);
    const callBrowser = (name, args) => runner.step('mcp__chrome_devtools__' + name, args);
    const tab = (reply, url) => {
      const ids = text(reply).filter(line => line.includes('(' + url + ')'))
        .map(line => Number(/^\s*(\d+):/.exec(line)?.[1])).filter(Number.isInteger);
      if (ids.length !== 1) throw Error('Expected a single ERP tab for ' + url);
      return ids[0];
    };
    const pages = await callBrowser('list_pages', {});
    const openQuery = async path => {
      const url = erp + path;
      if (!fresh || text(pages).some(line => line.includes('(' + url + ')'))) return tab(pages, url);
      return tab(await callBrowser('new_page', { url, timeout: 12000 }), url);
    };
    const online = batchQueries ? null : await openQuery('shop-product');
    const history = batchQueries ? null : await openQuery('publish-record');
    const dir = resolve(dirname(item.statePath), 'evidence');
    const write = (label, data) => {
      const name = resolve(dir, label + '-' + Date.now() + '.json');
      writeFileSync(name, JSON.stringify(data, null, 2), { flag: 'wx' });
      return name;
    };
    const evaluate = async (pageId, fn, args) => api.helpers.toolValue(await callBrowser('evaluate_script', {
      pageId, function: '() => (' + fn.toString() + ')(' + JSON.stringify(args ?? null) + ')'
    }));
    let preflight, prepared, listingReview;
    let expectedPrices = null;
    if (!readbackOnly) {
    const url = erp + 'edit?id=' + draft_id + '&scene=draft';
    const existing = text(pages).some(line => line.includes('(' + url + ')'));
    if (fresh && editTab === undefined) {
      const opened = await callBrowser('new_page', { url: erp + 'publish', timeout: 12000 });
      editTab = Number(text(opened).find(line => line.includes('(' + erp + 'publish)') && line.endsWith('[selected]'))?.match(/^\s*(\d+):/)?.[1]);
      if (!Number.isInteger(editTab)) throw Error('Dedicated ERP listing tab unavailable');
    }
    const pageId = editTab ?? (existing ? tab(pages, url) : tab(await callBrowser('new_page', { url, timeout: 12000 }), url));
    await callBrowser('navigate_page', { pageId, ...(fresh ? { type: 'url', url } : { type: 'reload' }),
      timeout: 12000, initScript: originalErpLanguage });
    const frame = await evaluate(pageId, async () => {
      for (let attempt = 0; attempt < 45; attempt++) {
        const frames = [...document.querySelectorAll('#productBase iframe')];
        if (frames.length === 1 && frames[0].contentDocument?.body?.isContentEditable) return frames[0].title || 'Rich Text Area';
        await new Promise(resolve => setTimeout(resolve, 100));
      }
      return null;
    });
    if (!frame) throw Error('Current draft description control unavailable');
    const detailEvidence = readDraftDetailEvidence({ source_key, draft_id, evidence_ref: saved.evidence_ref, observed_at: saved.observed_at });
    const projection = detailEvidence.projection;
    const readback = listingReadbackControls(null, projection.option_groups.length, frame, source_key.split(':')[0]);
    readback.descriptionSelector = '#productBase iframe';
    readback.sku.tableSelector = '#productSale .sku-table table';
    const snapshot = (await stages.runListingSnapshot({ pageId, identity: { source_key, draft_id }, readback, detailEvidence })).results.read_current_listing;
    const sku = projection.sku_mapping.filter(row => row.enabled);
    expectedPrices = sku.map(row => row.price_myr);
    const imageUrls = content.source_images.map(image => image.source_url);
    const images = [...new Map([...(content.sku_images ?? []), ...content.source_images].map(image =>
      [image.source_url, { url: image.source_url, content_ref: image.content_ref, content_sha256: image.content_sha256 }])).values()];
    const ready = fresh ? sku.length > 0 && saved.pricing.rows.length === sku.length &&
      sku.every(row => row.stock === 1000 && row.image_url && saved.pricing.rows.some(price =>
        price.source_sku_id === row.source_sku_id && price.value === row.price_myr))
      : sku.length === 1 && sku[0].stock === 1000 && sku[0].image_url === imageUrls[0];
    if (!snapshot?.detail_verification?.options_and_all_sku_rows || !ready) throw Error('Draft SKU and image proof incomplete');
    const savedLogistics = { source_key, draft_id, ...projection.logistics, saved_and_read_back: true,
      observed_at: detailEvidence.observed_at };
    savedLogistics.evidence_ref = write('recovered-saved-logistics', savedLogistics);
    const plan = { source_key, draft_id, country: 'MY', store: task.scope.store_name, multi_country: false,
      title: content.title, paragraphs: content.paragraphs, main_images: imageUrls, description_images: imageUrls,
      logistics: { ...projection.logistics, estimated: fresh ? content.logistics.estimated : true,
        ...(!fresh || content.logistics.estimated ? { authorization_source_key: source_key } : {}) },
      enabled_sku_labels: sku.map(row => row.label),
      sku_mapping: sku.map(({ source_sku_id, label, image_url }) => ({ source_sku_id, label, image_url })),
      image_manifest: images, content_revision: 1, category_attributes: snapshot.category_attributes };
    const review = { source_key, draft_id, content_revision: 1, observed_at: snapshot.observed_at,
      evidence_ref: saved.evidence_ref, approved_plan: plan, checks,
      image_review: { items: images, distinct_content_verified: true, matching_clean_verified: true,
        promotional_content_absent: true, visual_review_ref: content.translated_cover_review_ref ?? content.source_visual_review_ref } };
    listingReview = { ...review, country: 'MY', store: task.scope.store_name, multi_country: false,
      currency: 'MYR', category_attributes: plan.category_attributes, price_template: '跨境 马来西亚',
      warehouse: '鑫标(手动管理)', stock_per_sku: 1000, enabled_sku_count: sku.length,
      sku_prices_myr: sku.map(row => row.price_myr), weight_saved_readback: true };
    const configurationReader = r => api.createListingBulkHelpers().readConfiguration(r, { pageId, draftId: draft_id });
    prepared = { plan, review };
    preflight = { pageId, prepared, readback, savedLogistics, listingReview, detailEvidence,
      pricingApplication: { ...saved.pricing, ...(fresh && { enabled_sku_readback: true }) }, configurationReader };
    } else {
      const intent = loadRun(item.statePath).effects.findLast(effect => effect.action === 'publish');
      expectedPrices = intent?.review?.sku_prices_myr ?? null;
    }
    const selectStatus = (pageId, status) => evaluate(pageId, ({ status, history }) => {
      const matches = [...document.querySelectorAll('main input[type=radio]')].filter(el => {
        const label = el.closest('label');
        return el.value === status && label?.getBoundingClientRect().height &&
          (!history || /发布中|发布成功|发布失败/.test(label.innerText));
      });
      if (matches.length !== 1) throw Error('Status tab not unique');
      if (!matches[0].checked) matches[0].closest('label').click();
      return true;
    }, { status, history: pageId === history });
    const onlineQuery = async status => {
      await selectStatus(online, status);
      const [row] = await api.checkBatchDrafts({ call, pageId: online, sourceKeys: [source_key], view: 'active', onlineStatus: status });
      if (!row.render_verified) throw Error('Online status was not rendered: ' + status);
      return row;
    };
    const ids = async () => text(await callBrowser('list_network_requests', { pageId: history, resourceTypes: ['xhr', 'fetch'] }))
      .filter(line => line.includes('/getPublishRecordPage') && line.endsWith('[200]'))
      .map(line => Number(/reqid=(\d+)/.exec(line)?.[1]));
    const captureHistory = async (before, status, page) => {
      let requestId;
      for (let i = 0; i < 14 && !requestId; i++) {
        requestId = (await ids()).findLast(id => id > before);
        if (!requestId) await delay(120);
      }
      if (!requestId) throw Error('Fresh publication history response missing');
      const stem = resolve(dir, 'recovered-history-' + status + '-' + page + '-' + Date.now());
      const files = { request: stem + '.network-request', response: stem + '.network-response' };
      await callBrowser('get_network_request', { pageId: history, reqid: requestId,
        requestFilePath: files.request, responseFilePath: files.response });
      return files;
    };
    return {
      preflight,
      async checkDuplicates() {
        if (batchQueries) {
          duplicateSnapshot ??= batchQueries.checkDuplicates(contentPlans.map(plan => ({ sourceKey: plan.source_key,
            draftId: plan.draft_id, previousDraftId: task.products.find(product => product.identity.source_key === plan.source_key)?.identity.draft_id })));
          const snapshot = await duplicateSnapshot;
          const record = snapshot.records.find(row => row.source_key === source_key && row.draft_id === draft_id);
          if (!record) throw Error('Draft is missing from the batch duplicate check');
          const run = loadRun(item.statePath);
          const failed = run.effects.at(-1);
          const retry = failed?.action === 'publish' && failed.status === 'failed' &&
            run.listing_recovery?.after_intent_id === failed.intent_id ? load(run.listing_recovery.evidence_ref) : null;
          const allowed = retry && !record.online.length && record.matches.length === 1 &&
            record.matches[0].status === '2' && record.matches[0].draft_id === draft_id &&
            record.matches[0].record_id === retry.failed_record_id && record.matches[0].target_item_id === null;
          return { ...record, clear: record.clear || !!allowed, history_ref: snapshot.evidence_ref,
            ...(allowed && { allowed_failed_record_id: retry.failed_record_id }) };
        }
        const onlineRows = [];
        for (const status of statusTabs) {
          const row = await onlineQuery(status);
          if (!row.empty || row.matching_rows) return { source_key, draft_id, clear: false };
          onlineRows.push({ ...row, status });
        }
        await evaluate(history, store => {
          const fields = [...document.querySelectorAll('main form input[placeholder="请输入"]')].filter(node =>
            node.getBoundingClientRect().height > 0);
          const storeField = fields.find(field => field.closest('.t-input')?.innerText.includes('店铺名称'));
          if (fields.length !== 3 || !storeField) throw Error('Publication history store filter unavailable');
          for (const field of fields) {
            const value = field === storeField ? store : '';
            if (field.value === value) continue;
            Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set.call(field, value);
            field.dispatchEvent(new Event('input', { bubbles: true }));
            field.dispatchEvent(new Event('change', { bubbles: true }));
          }
          return true;
        }, task.scope.store_name);
        const scans = {};
        for (const status of ['0', '1', '2']) {
          const before = Math.max(0, ...await ids());
          await selectStatus(history, status);
          await api.controls.clickText(runner, { pageId: history, text: '查询', root: 'main' });
          const first = await captureHistory(before, status, 1);
          scans[status] = [first];
          const pages = load(first.response).pages;
          for (let page = 2; page <= pages; page++) {
            const before = Math.max(0, ...await ids());
            await evaluate(history, () => {
              const next = [...document.querySelectorAll('main .t-pagination .t-pagination__btn-next')].filter(control =>
                control.getBoundingClientRect().height > 0 && !control.disabled &&
                !control.classList.contains('t-is-disabled') && control.getAttribute('aria-disabled') !== 'true');
              if (next.length !== 1) throw Error('Publication history next-page control unavailable');
              next[0].click();
              return true;
            });
            scans[status].push(await captureHistory(before, status, page));
          }
        }
        const previous = item.next.ids.draft_id === draft_id ? task.products.find(p => p.identity.source_key === source_key)?.identity.draft_id : null;
        const result = verifyPublishHistory({ scans, store: task.scope.store_name, since: task.metrics.started_at,
          draftIds: [...new Set([draft_id, previous].filter(Boolean))] });
        const run = loadRun(item.statePath);
        const failed = run.effects.at(-1);
        const retry = failed?.action === 'publish' && failed.status === 'failed' &&
          run.listing_recovery?.after_intent_id === failed.intent_id ? load(run.listing_recovery.evidence_ref) : null;
        const allowedFailure = retry && result.matches.length === 1 && result.matches[0].status === '2' &&
          result.matches[0].draft_id === draft_id && result.matches[0].record_id === retry.failed_record_id &&
          result.matches[0].target_item_id === null;
        const clear = result.clear || !!allowedFailure;
        const history_ref = write('recovered-duplicate-history', { scans, ...result, clear,
          allowed_failed_record_id: allowedFailure ? retry.failed_record_id : null });
        return { source_key, draft_id, clear, online: onlineRows, history_ref };
      },
      persistReview({ preflight, duplicate }) {
        const observed = preflight.results.read_current_listing;
        return write('recovered-publish-review', { ...listingReview, observed_at: observed.observed_at,
          content_binding: { prepared, observed }, duplicate_evidence: duplicate });
      },
      async readPublication({ intentId }) {
        let lastEmpty;
        for (let round = 0; round < 6; round++) {
          for (const status of ['ACTIVATE', 'PENDING']) {
            const q = await onlineQuery(status);
            const ref = resolve(dir, 'recovered-online-' + status + '-' + Date.now() + '.network-response');
            await callBrowser('get_network_request', { pageId: online, reqid: q.request_id, responseFilePath: ref });
            const base = { source_key, draft_id, intent_id: intentId, country: 'MY', store: task.scope.store_name,
              request_and_render_verified: true, evidence_ref: ref, observed_at: q.observed_at };
            lastEmpty = { ...base, rows: [] };
            const raw = load(ref), matches = (raw.records ?? []).filter(row => row.sourceId === source_key.slice(4) &&
              row.collectProductId === draft_id && row.shopName === task.scope.store_name);
            if (q.matching_rows > 1 || q.matching_rows !== matches.length) throw Error('Online row association differs');
            if (status === 'ACTIVATE' && matches[0] &&
                (matches[0].auditStatus === 'APPROVED' || fresh && matches[0].auditStatus == null)) {
              const row = matches[0];
              if (!expectedPrices?.length || Number(row.minSkuPrice) !== Math.min(...expectedPrices) ||
                  (expectedPrices.length === 1 ? Number(row.stock) !== 1000 : !(Number(row.stock) > 0))) {
                throw Error('Online price or inventory differs');
              }
              const unexposed = row.auditStatus == null;
              if (unexposed) {
                const onSale = await evaluate(online, id => {
                  const root = document.querySelector('main .virtual-table-container');
                  const bounds = root.getBoundingClientRect();
                  return [...root.querySelectorAll('.virtual-table-tr--line')].some(node => {
                    const r = node.getBoundingClientRect();
                    return r.height > 0 && r.top < bounds.bottom && r.bottom > bounds.top &&
                      [...node.querySelectorAll('[data-value]')].some(control => control.getAttribute('data-value') === id) &&
                      node.innerText.split('\n').some(line => line.trim() === '在售中');
                  });
                }, row.itemId);
                if (!onSale) continue;
              }
              let candidate;
              if (probePromotion) {
                try {
                  const proof = await probePromotion(row.itemId);
                  if (proof.online_product_id !== row.itemId || proof.store !== task.scope.store_name) {
                    throw Error('Promotion candidate identity differs from the online row');
                  }
                  candidate = write('promotion-candidate', { ...proof, source_key, draft_id, intent_id: intentId });
                } catch (error) {
                  write('promotion-candidate-pending', { ...base, online_product_id: row.itemId, reason: error.message });
                }
              }
              return { ...base, rows: [{ source_key, draft_id, status: 'online', online_product_id: row.itemId,
                online_status: unexposed ? 'ACTIVE' : row.itemStatus, audit_status: row.auditStatus ?? null,
                ...(unexposed && { audit_status_observation: 'not_exposed', online_status_text: '在售中' }),
                online_row_evidence_ref: ref, promotion_eligible: candidate ? true : null,
                ...(candidate && { promotion_candidate_ref: candidate }) }] };
            }
            if (status === 'PENDING' && matches[0]) lastEmpty = { ...base, rows: [{ source_key, draft_id, status: 'processing' }] };
          }
          if (round < 5) await delay(3000);
        }
        return lastEmpty;
      }
    };
  }
  return { prepare };
}

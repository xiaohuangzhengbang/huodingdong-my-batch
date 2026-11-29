import { readFileSync, writeFileSync } from 'node:fs';
import { setTimeout as delay } from 'node:timers/promises';
import { dirname, resolve } from 'node:path';
import { readDraftDetailEvidence } from './engine.mjs';
import { listingReadbackControls } from './listing-readback-controls.mjs';

export async function observeBatchListings({ api, call, taskPath, plans, pages, verifyPricing = false, savePricing = false }) {
  const items = [];
  const base = JSON.parse(readFileSync(new URL('../verification/20261116-my-pricing-application/live-input.json',
    import.meta.url), 'utf8')).readback;
  for (const { source_key, draft_id } of plans) {
    try {
      const matches = pages.filter(line => line.includes('/member/product/tiktok/edit?id=' + draft_id + '&scene=draft'))
        .map(line => Number(/^\s*(\d+):/.exec(line)?.[1])).filter(Number.isInteger);
      if (matches.length !== 1) throw Error('Expected exactly one open editor for this draft');
      const pageId = matches[0];
      const dir = resolve(dirname(taskPath), 'items', source_key.split(':')[1], 'evidence');
      const runner = api.helpers.createCheckedRunner(call);
      await runner.step('mcp__chrome_devtools__navigate_page', { pageId, type: 'reload', timeout: 12000,
        initScript: 'document.addEventListener("DOMContentLoaded", () => document.documentElement.setAttribute("translate", "no"), {once:true});' });
      let reqid;
      for (let attempt = 0; attempt < 10 && !reqid; attempt++) {
        const reply = await runner.step('mcp__chrome_devtools__list_network_requests', {
          pageId, resourceTypes: ['xhr', 'fetch'], includePreservedRequests: false
        });
        const line = reply.content.flatMap(block => (block.text ?? '').split('\n'))
          .find(line => line.includes('/api/product/draft/getDetail?id=' + draft_id + '&') && line.endsWith('[200]'));
        reqid = Number(/reqid=(\d+)/.exec(line ?? '')?.[1]);
        if (!reqid) await delay(150);
      }
      if (!reqid) throw Error('Saved detail response was not observed after reload');
      const evidence_ref = resolve(dir, 'listing-reload-' + Date.now() + '.network-response');
      await runner.step('mcp__chrome_devtools__get_network_request', { pageId, reqid, responseFilePath: evidence_ref });
      const detail = readDraftDetailEvidence({ source_key, draft_id, evidence_ref, observed_at: new Date().toISOString() });
      const frame = api.helpers.toolValue(await runner.step('mcp__chrome_devtools__evaluate_script', {
        pageId, function: '() => document.querySelector("#productBase iframe")?.title'
      }));
      if (!['Rich Text Area', '富文本区域'].includes(frame)) throw Error('Draft rich text editor unavailable');
      const readback = listingReadbackControls(base, detail.projection.option_groups.length, frame);
      readback.descriptionSelector = '#productBase iframe';
      readback.sku.tableSelector = '#productSale .sku-table table';
      const stages = api.createStages(api.createExecutor({ call }));
      const errors = [];
      let snapshot;
      let configuration;
      let pricing;
      try {
        const report = await stages.runListingSnapshot({ pageId, identity: { source_key, draft_id }, readback, detailEvidence: detail });
        snapshot = report.results?.read_current_listing;
        if (!snapshot) errors.push('Strict draft snapshot did not return');
      } catch (error) { errors.push(error.message.split('\n')[0]); }
      try {
        configuration = await api.createListingBulkHelpers().readConfiguration(runner, { pageId, draftId: draft_id });
      } catch (error) { errors.push(error.message.split('\n')[0]); }
      if (verifyPricing && snapshot?.detail_verification?.options_and_all_sku_rows) {
        try {
          const receipt = await api.createListingBulkHelpers().applyMyPriceTemplate(runner, {
            pageId, draftId: draft_id, skuMapping: snapshot.all_sku_mapping
          });
          const saved = detail.projection.sku_mapping;
          const matches = receipt.rows.length === saved.length && receipt.rows.every(row =>
            saved.some(sku => sku.source_sku_id === row.source_sku_id && sku.label === row.label && sku.price_myr === row.value));
          pricing = { saved_prices_match: matches, receipt };
          if (!matches) errors.push('Actual pricing differs from saved SKU prices');
          else if (savePricing) {
            const list = async () => (await runner.step('mcp__chrome_devtools__list_network_requests',
              { pageId, resourceTypes: ['xhr', 'fetch'] })).content.flatMap(block => (block.text ?? '').split('\n'));
            const id = line => Number(/reqid=(\d+)/.exec(line)?.[1]);
            const before = Math.max(0, ...(await list()).map(id).filter(Number.isFinite));
            const mark = resolve(dir, 'price-save-verification-intent.json');
            writeFileSync(mark, JSON.stringify({ source_key, draft_id, calculation: receipt.calculation,
              started_at: new Date().toISOString() }), { flag: 'wx' });
            await api.controls.clickText(runner, { pageId, text: '保存修改', root: 'main' });
            let update, fresh;
            for (let attempt = 0; attempt < 15 && !fresh; attempt++) {
              const rows = await list();
              update = rows.findLast(line => line.includes('/api/product/draft/update') && line.endsWith('[200]') && id(line) > before);
              fresh = update && rows.findLast(line => line.includes('/api/product/draft/getDetail?id=' + draft_id + '&') &&
                line.endsWith('[200]') && id(line) > id(update));
              if (!fresh) await delay(150);
            }
            if (!update || !fresh) throw Error('Price save submitted; fresh save and detail proof unavailable');
            const capture = async (line, stem) => {
              const path = resolve(dir, stem + '-' + Date.now() + '.network-response');
              await runner.step('mcp__chrome_devtools__get_network_request', { pageId, reqid: id(line), responseFilePath: path });
              return path;
            };
            const save_ref = await capture(update, 'price-save-confirmation');
            const ack = JSON.parse(readFileSync(save_ref, 'utf8'));
            if (ack.type !== 'SUCCESS' || String(ack.code) !== '200') throw Error('ERP did not confirm the price save');
            const saved_ref = await capture(fresh, 'price-save-detail');
            const current = readDraftDetailEvidence({ source_key, draft_id, evidence_ref: saved_ref, observed_at: new Date().toISOString() });
            if (JSON.stringify(current.projection) !== JSON.stringify(detail.projection)) throw Error('Saved draft differs from verified baseline');
            pricing = { ...pricing, persisted: true, save_ref, saved_ref };
          }
        } catch (error) { errors.push(error.message.split('\n')[0]); }
      }
      items.push({ source_key, draft_id, evidence_ref, detail_verification: snapshot?.detail_verification ?? null,
        enabled_skus: snapshot?.sku_mapping?.map(({source_sku_id, tier_index, price_myr, stock, stock_location_id, image_url}) =>
          ({source_sku_id, tier_index, price_myr, stock, stock_location_id, image_bound: !!image_url})) ?? null,
        gaps: snapshot?.observation_gaps ?? null, configuration: configuration ?? null, pricing: pricing ?? null, errors });
    } catch (error) {
      items.push({ source_key, draft_id, errors: [error.message.split('\n')[0]] });
    }
  }
  return items;
}

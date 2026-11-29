import { existsSync, readFileSync, mkdirSync, renameSync, writeFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { dirname, resolve } from 'node:path';
import { beginAction, getNextAction, loadRun, observeAction, readDraftDetailEvidence } from './engine.mjs';
import { buildReceipt } from './receipts.mjs';
import { applyDraftContent } from './apply-draft-content.mjs';
import { originalErpLanguage } from './listing-readback-controls.mjs';
import { bindNativeSkuImage, disableUnavailableSkus, fillDraftLogistics, fillDraftSkuOptions,
  nativeDraftPreparation, prepareRecoveredDraft, priceNativeDraft } from './recovered-draft-preparation.mjs';

export async function runBatchContent({ api, call, taskPath, plans, held, recovery = {}, fresh = false }) {
  const output = [];
  const text = result => result.content.map(block => block.text ?? '').join('\n');
  const open = await call('mcp__chrome_devtools__new_page', {
    url: 'https://www.huodingdong.com/member/product/tiktok/publish', timeout: 10000
  });
  const pageId = Number(text(open).split('\n').find(line =>
    line.includes('/member/product/tiktok/publish)') && line.includes('[selected]'))?.match(/^\s*(\d+):/)?.[1]);
  if (open.isError || !Number.isInteger(pageId)) throw Error('Dedicated ERP work tab unavailable');
  try {
    for (const content of plans) {
      const { source_key, draft_id } = content;
      const item = resolve(dirname(taskPath), 'items', source_key.split(':')[1]);
      let started = false;
      try {
        if (held.has(source_key)) { output.push({ source_key, status: 'held' }); continue; }
        const run = loadRun(resolve(item, 'runtime-state.json'));
        const next = getNextAction(run);
        const saving = fresh && next.action === 'reconcile' && run.effects.at(-1)?.action === 'save';
        if (next.ids.source_key !== source_key || next.ids.draft_id !== draft_id || next.action !== 'publish' && !saving) {
          throw Error('Current draft cannot be edited; resolve its runtime action first');
        }
        const runner = api.helpers.createCheckedRunner(call);
        await runner.step('mcp__chrome_devtools__navigate_page', { pageId, type: 'url',
          url: 'https://www.huodingdong.com/member/product/tiktok/edit?id=' + draft_id + '&scene=draft',
          initScript: originalErpLanguage, timeout: 10000 });
        const capture = async (after = 0, preliminary = false) => {
          const deadline = Date.now() + (after ? 9000 : 5500);
          const validationCheckAt = Date.now() + 600;
          let checkedValidation = false;
          while (Date.now() < deadline) {
            const lines = text(await runner.step('mcp__chrome_devtools__list_network_requests',
              { pageId, resourceTypes: ['xhr', 'fetch'] })).split('\n');
            const id = line => Number(line.match(/reqid=(\d+)/)?.[1]);
            const updated = after ? lines.filter(line => line.includes('/api/product/draft/update') &&
              line.endsWith('[200]') && id(line) > after).map(id).at(-1) : 0;
            const reqid = (!after || updated) && lines.filter(line => line.includes('/api/product/draft/getDetail?id=' + draft_id + '&') &&
              line.endsWith('[200]')).map(id).find(id => id > Math.max(after, updated));
            if (reqid) {
              const dir = resolve(item, 'evidence');
              mkdirSync(dir, { recursive: true });
              if (after) {
                const saveRef = resolve(dir, 'draft-save-' + Date.now() + '.network-response');
                await runner.step('mcp__chrome_devtools__get_network_request',
                  { pageId, reqid: updated, responseFilePath: saveRef });
                const saved = JSON.parse(readFileSync(saveRef, 'utf8'));
                if (saved.type !== 'SUCCESS' || String(saved.code) !== '200') {
                  throw Error('ERP draft save did not succeed: ' + (saved.message ?? 'no success receipt'));
                }
              }
              const evidence_ref = resolve(dir, 'live-preflight-' + Date.now() + '.network-response');
              const reply = await runner.step('mcp__chrome_devtools__get_network_request',
                { pageId, reqid, responseFilePath: evidence_ref });
              if (!text(reply).includes('Saved to')) throw Error('Saved draft response unavailable');
              const input = { source_key, draft_id, evidence_ref, observed_at: new Date().toISOString() };
              const raw = JSON.parse(readFileSync(evidence_ref, 'utf8'));
              return { input, reqid, ...(preliminary ? { raw } : { projection: readDraftDetailEvidence(input).projection }),
                persisted: raw.bean.itemInfo };
            }
            if (after && !updated && !checkedValidation && Date.now() >= validationCheckAt) {
              checkedValidation = true;
              const message = api.helpers.toolValue(await runner.step('mcp__chrome_devtools__evaluate_script', { pageId,
                function: '() => [...document.querySelectorAll(".t-message--error,.t-notification--error,.t-form__controls-message--error")].filter(e => e.getBoundingClientRect().height > 0).map(e => e.innerText.trim()).filter(Boolean).join(" | ")',
                waitForStableDom: false }));
              if (message) throw Error('ERP draft validation: ' + message);
            }
            await new Promise(resolve => setTimeout(resolve, 150));
          }
          throw Error('Fresh draft response not observed');
        };
        const replacement = run.listing_recovery?.draft_id === draft_id && recovery[source_key]?.previous_detail_ref ?
          recovery[source_key] : null;
        let before = await capture(0, !!replacement || fresh);
        const urls = content.source_images.map(image => image.source_url);
        const matches = detail => detail.projection.title === content.title &&
          JSON.stringify(detail.projection.main_images) === JSON.stringify(urls) &&
          content.paragraphs.every(paragraph => detail.persisted.description?.includes(paragraph)) &&
          urls.every(url => detail.persisted.description?.includes(url));
        if (fresh && !replacement) {
          const preparationFile = resolve(item, 'listing-preparation.json');
          const savePreparation = data => {
            const outgoing = preparationFile + '.' + randomUUID() + '.tmp';
            writeFileSync(outgoing, JSON.stringify(data, null, 2) + '\n', { flag: 'wx' });
            renameSync(outgoing, preparationFile);
          };
          const baseline = nativeDraftPreparation(content, before.raw);
          const project = detail => ({ ...detail, projection: readDraftDetailEvidence(detail.input).projection });
          const matchesPreparation = (detail, pricing) => {
            const prepared = project(detail);
            const skus = prepared.projection.sku_mapping.filter(row => row.enabled);
            const current = nativeDraftPreparation(content, detail.raw);
            return matches(prepared) && skus.length === baseline.skuMapping.length &&
              !current.optionChanges.length && !current.imageTargets.some(target => target.changed) &&
              pricing?.calculation_verified === true && pricing.rows.length === skus.length &&
              skus.every(sku => sku.stock === 1000 && sku.stock_location_id && sku.image_url &&
                pricing.rows.some(row => row.source_sku_id === sku.source_sku_id && row.value === sku.price_myr && row.label === sku.label));
          };
          const saveEffect = run.effects.findLast(effect => effect.action === 'save');
          const recover = existsSync(preparationFile) ? JSON.parse(readFileSync(preparationFile, 'utf8')) : null;
          const ownPreparation = recover?.source_key === source_key && recover.draft_id === draft_id &&
            recover.intent_id === saveEffect?.intent_id;
          const categoryRepair = content.category && !before.persisted.categoryId;
          let retryLogistics = false;
          const accept = (detail, item) => {
            const receipt = buildReceipt({ ...detail.input, action: 'save',
              data: { draft_id, saved_fields: item.fields, readback_verified: true } });
            observeAction(run, 'save', receipt);
            started = false;
            const result = { ...item, status: 'verified', evidence_ref: detail.input.evidence_ref,
              observed_at: detail.input.observed_at };
            savePreparation(result);
            return result;
          };
          if (saving) {
            if (ownPreparation && baseline.needsLogisticsSave && (!recover.resume_attempted || categoryRepair) &&
                JSON.stringify(recover.fields) === '["logistics"]' && recover.before_detail_ref &&
                Date.now() >= Date.parse(saveEffect.deadline)) {
              const prior = JSON.parse(readFileSync(recover.before_detail_ref, 'utf8')).bean;
              retryLogistics = prior.id === draft_id && prior.sourceInfo?.sourceId === source_key.split(':')[1] &&
                Number(prior.itemInfo.weight) === Number(before.persisted.weight) &&
                JSON.stringify(prior.itemInfo.dimension) === JSON.stringify(before.persisted.dimension);
            }
            if (!ownPreparation || baseline.needsLogisticsSave && !retryLogistics ||
                recover.pricing && !matchesPreparation(before, recover.pricing)) {
              throw Error('Saved draft intent needs reconciliation before editing');
            }
            if (!retryLogistics) {
              const resumed = accept(before, recover);
              if (resumed.pricing) { output.push(resumed); continue; }
            }
          } else if (ownPreparation && saveEffect?.status === 'verified' && recover.pricing &&
              !baseline.needsLogisticsSave && matchesPreparation(before, recover.pricing)) {
            output.push({ ...recover, status: 'verified', evidence_ref: before.input.evidence_ref,
              observed_at: before.input.observed_at });
            continue;
          }
          const persist = async (fields, pricing, existingIntent = null) => {
            const snapshot = text(await runner.step('mcp__chrome_devtools__take_snapshot', { pageId }));
            const saves = [...snapshot.matchAll(/^\s*uid=(\S+) button "保存修改"(?:\s|$)/gm)];
            if (saves.length !== 1) {
              throw Error('Native draft save control unavailable');
            }
            const intent = existingIntent ?? beginAction(run, 'save');
            started = true;
            const preparation = { source_key, draft_id, intent_id: intent.intent_id, fields, pricing,
              ...(fields.includes('sku_option_labels') && { sku_option_changes: baseline.optionChanges }),
              before_detail_ref: before.input.evidence_ref, ...(existingIntent && { resume_attempted: true }) };
            savePreparation(preparation);
            await runner.step('mcp__chrome_devtools__click', { pageId, uid: saves[0][1] });
            const after = await capture(before.reqid, true);
            if (nativeDraftPreparation(content, after.raw).needsLogisticsSave ||
                fields.includes('category_attributes') && !after.persisted.categoryId ||
                pricing && !matchesPreparation(after, pricing)) throw Error('Saved draft preparation differs from the approved values');
            return { after, proof: accept(after, preparation) };
          };
          if (categoryRepair) {
            await api.controls.selectCascade(runner, { pageId, selector: '#productAttribute .t-cascader input',
              labels: content.category.labels, expected: content.category.expected, expandWith: 'click' });
          }
          if (baseline.needsLogisticsSave || categoryRepair) {
            await fillDraftLogistics({ api, runner, pageId, logistics: baseline.logistics });
            ({ after: before } = await persist(categoryRepair ? ['logistics', 'category_attributes'] : ['logistics'],
              null, retryLogistics ? saveEffect : null));
          }
          const stages = api.createStages(api.createExecutor({ call }));
          await applyDraftContent({ api, call, stages, pageId, content, detail: {
            country: 'MY', store: run.task.scope.store, logistics: baseline.logistics,
            sku_mapping: baseline.skuMapping.map(row => ({ ...row, enabled: true }))
          } });
          const imageChanges = baseline.imageTargets.filter(target => target.changed);
          for (const target of imageChanges) await bindNativeSkuImage({ api, runner, pageId, target });
          await fillDraftSkuOptions({ api, runner, pageId, draftId: draft_id, changes: baseline.optionChanges });
          await disableUnavailableSkus({ api, runner, pageId, draftId: draft_id, unavailable: baseline.unavailable });
          const pricing = await priceNativeDraft({ api, runner, pageId, draftId: draft_id, skuMapping: baseline.skuMapping });
          output.push((await persist(['title', 'description', 'main_images', 'warehouse_stock', 'sku_price',
            ...(imageChanges.length ? ['sku_image'] : []),
            ...(baseline.optionChanges.length ? ['sku_option_labels'] : [])], pricing)).proof);
          continue;
        }
        if (!replacement && matches(before)) { output.push({ source_key, status: 'already_verified' }); continue; }
        const executor = api.createExecutor({ call });
        const stages = api.createStages(executor);
        let pricing, logistics;
        if (replacement) {
          const previous = JSON.parse(readFileSync(resolve(dirname(taskPath), replacement.previous_detail_ref), 'utf8')).bean;
          if (previous.id !== run.listing_recovery.previous_draft_id) throw Error('Previous approved logistics draft mismatch');
          const { weight, dimension } = previous.itemInfo;
          logistics = { weight_kg: Number(weight), dimensions_cm: ['packageLength','packageWidth','packageHeight'].map(key => Number(dimension[key])) };
          if (logistics.weight_kg !== content.logistics.weight_kg || logistics.dimensions_cm.some(value => !Number.isFinite(value) || value <= 0)) throw Error('Recovered draft logistics approval mismatch');
          pricing = await prepareRecoveredDraft({ api, call, stages, pageId, content, raw: before.raw,
            previous: { logistics, sku_id: run.listing_recovery.sku_id, applyContent: applyDraftContent } });
        } else {
          await applyDraftContent({ api, call, stages, pageId, content, detail: before.projection });
        }
        const snapshot = text(await runner.step('mcp__chrome_devtools__take_snapshot', { pageId }));
        const saves = [...snapshot.matchAll(/^\s*uid=(\S+) button "保存修改"(?:\s|$)/gm)];
        if (saves.length !== 1) throw Error('Native draft save control unavailable');
        beginAction(run, 'save');
        started = true;
        await runner.step('mcp__chrome_devtools__click', { pageId, uid: saves[0][1] });
        const after = await capture(before.reqid);
        const sku = after.projection.sku_mapping[0];
        const retained = replacement ? after.projection.sku_mapping.length === 1 && sku.enabled &&
          sku.source_sku_id === run.listing_recovery.sku_id && sku.image_url === urls[0] && sku.stock === 1000 &&
          pricing.rows.length === 1 && pricing.rows[0].source_sku_id === sku.source_sku_id && pricing.rows[0].value === sku.price_myr &&
          JSON.stringify(logistics) === JSON.stringify(after.projection.logistics) :
          JSON.stringify(before.projection.sku_mapping) === JSON.stringify(after.projection.sku_mapping) &&
          JSON.stringify(before.projection.logistics) === JSON.stringify(after.projection.logistics);
        if (!matches(after) || !retained) {
          throw Error('Saved content or retained SKU/logistics differs');
        }
        observeAction(loadRun(resolve(item, 'runtime-state.json')), 'save', buildReceipt({
          ...after.input, action: 'save', data: { draft_id, saved_fields: replacement ?
            ['title', 'description', 'main_images', 'sku_image', 'warehouse_stock', 'sku_price', 'logistics'] :
            ['title', 'description', 'main_images'], readback_verified: true }
        }));
        output.push({ source_key, status: 'verified', evidence_ref: after.input.evidence_ref,
          observed_at: after.input.observed_at, ...(pricing ? { pricing } : {}) });
      } catch (error) {
        output.push({ source_key, status: started ? 'save_needs_reconciliation' : 'needs_adjustment',
          reason: error.message.split('\n')[0] });
      }
    }
  } finally {
    await call('mcp__chrome_devtools__close_page', { pageId });
  }
  return output;
}

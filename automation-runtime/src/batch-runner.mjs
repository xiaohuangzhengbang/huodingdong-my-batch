import { existsSync, mkdirSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { continueListing, createRun, getNextAction, loadRun, recordMaterials, recordQualification, saveRun } from './engine.mjs';
import { compileBatchInputs, createClaimPreflight } from './batch-inputs.mjs';
import { archivedPublicationSku } from './sku-readback.mjs';

const phases = [
  ['selection_collection', ['collect', 'claim_drafts'], 'claim'],
  ['listing', ['publish_products'], 'publish'],
  ['product_discount', ['save_product_discount'], 'discount'],
  ['flash_sale', ['save_flash_sale'], 'flash']
];

export async function runBatch({ task, taskPath, through, held, adapter = {}, api, inputs, listingRecovery = {},
  offline = false, initializeSources = false }) {
  const start = Date.now();
  const skuEvidence = new Map();
  const stopAt = phases.findIndex(([name]) => name === through);
  const output = [];
  let status = 'verified';
  const products = task.products.map(({ identity }) => ({
    source_key: identity.source_key,
    statePath: resolve(dirname(taskPath), 'items', identity.source_product_id, 'runtime-state.json')
  }));
  let claimPreflight = createClaimPreflight({ task, taskPath });
  const prepareClaimState = (run, persist) => {
    const check = claimPreflight(run);
    if (check?.qualification) {
      if (persist) recordQualification(run, check.qualification);
      else run = { ...run, qualification: check.qualification };
    } else if (run.qualification && check?.summary.missing.length) {
      run = { ...run, qualification: null };
    }
    return { run, claim_preflight: check?.summary };
  };
  const applySourceEvidence = (run, dir) => {
    const materials = resolve(dir, 'runtime-materials.json'), qualification = resolve(dir, 'runtime-qualification.json');
    if (!run.materials && existsSync(materials)) recordMaterials(run, JSON.parse(readFileSync(materials, 'utf8')));
    if (!run.qualification && existsSync(qualification)) recordQualification(run, JSON.parse(readFileSync(qualification, 'utf8')));
  };
  const initialize = item => {
    const dir = dirname(item.statePath);
    const [platform, product_id] = item.source_key.split(':');
    if (existsSync(item.statePath)) {
      const run = loadRun(item.statePath);
      if (run.task.collection_before_qualification && getNextAction(run).state === 'erp_ready') applySourceEvidence(run, dir);
      return;
    }
    const run = createRun({
      batch_id: task.batch_id + '-' + platform + '-' + product_id,
      scope: { country: task.scope.listing_country, store: task.scope.store_name,
        multi_country: task.scope.multi_country_sales, max_products: 1, publication_limit: 1 },
      source: { platform, product_id },
      collection_before_qualification: platform === 'pdd',
      authorization: { collect: task.authorization.collect, claim: task.authorization.claim_drafts,
        publish: task.authorization.publish_products === true, discount: false, flash: false, source_ref: taskPath },
      parent_task_ref: taskPath, pending_source_keys: task.diagnostic_pending_source_keys ?? [],
      pending_source_refs: [], defaults: task.defaults
    });
    applySourceEvidence(run, dir);
    if (platform !== 'pdd' && (!run.materials || !run.qualification)) {
      throw Error('Approved material and SKU/logistics qualification evidence are required');
    }
    mkdirSync(dir, { recursive: true });
    saveRun(run, item.statePath);
  };
  const state = (item, checkClaim, persist) => {
    if (!existsSync(item.statePath)) return null;
    const recorded = loadRun(item.statePath);
    if (recorded.identity.source_key !== item.source_key) throw Error('Batch runtime source mismatch');
    const { run, claim_preflight } = checkClaim ? prepareClaimState(recorded, persist) : { run: recorded };
    const next = getNextAction(run);
    if (task.defaults?.pdd_cost_price_basis === 'group' && item.source_key.startsWith('pdd:') &&
        run.qualification && run.qualification.sku.price_basis !== 'group') {
      throw Error('PDD sourcing cost must match the qualified SKU group price');
    }
    return { next, effects: run.effects, claim_preflight };
  };
  const publicationSku = snapshot => {
    const effect = snapshot?.effects.findLast(row => row.action === 'publish');
    if (!effect?.receipt?.data?.online_product_id) return null;
    const ref = effect.receipt.evidence_ref;
    if (!skuEvidence.has(ref)) {
      skuEvidence.set(ref, archivedPublicationSku({ sourceKey: snapshot.next.ids.source_key,
        draftId: snapshot.next.ids.draft_id, effect, scope: task.scope }));
    }
    return skuEvidence.get(ref);
  };
  const onSale = (snapshot, action) => {
    if (action !== 'publish' || !offline && stopAt > 1 && adapter.prepareCampaignStage) return null;
    const result = snapshot?.effects.findLast(effect => effect.action === 'publish')?.receipt?.data;
    return result?.platform_request_pending === false &&
      ['ACTIVATE', 'ACTIVE'].includes(result.online_status) &&
      result.audit_status === 'APPROVED' && publicationSku(snapshot)?.status === 'matched' ? result.online_product_id : null;
  };
  const verified = (snapshot, action) => {
    const last = snapshot?.effects.findLast(effect => effect.action === action);
    return last?.status === 'verified' && (action !== 'publish' || publicationSku(snapshot)?.status === 'matched');
  };
  for (const [phase, authorization, terminal] of phases.slice(0, stopAt + 1)) {
    const begun = Date.now();
    const authorized = authorization.every(key => task.authorization?.[key] === true);
    const nativeClaim = phase === 'selection_collection' && initializeSources && authorized;
    const inspect = item => state(item, phase === 'selection_collection' && (offline || nativeClaim), !offline && nativeClaim);
    const report = { phase, authorized, status: 'not_reached', records: [], elapsed_seconds: null };
    const awaitingSourceCount = phase === 'selection_collection'
      ? Math.max(0, task.scope.requested_count - products.length) : 0;
    if (awaitingSourceCount > 0) report.awaiting_source_count = awaitingSourceCount;
    output.push(report);
    if (status !== 'verified') continue;
    const campaignStage = terminal === 'discount' || terminal === 'flash';
    const campaignContext = { task, taskPath, phase, products };
    if (campaignStage && !offline && authorized && adapter.prepareCampaignStage &&
        !products.some(item => held.has(item.source_key))) {
      try {
        await adapter.prepareCampaignStage(campaignContext);
      } catch (error) {
        report.ledger_error = error.message;
        report.status = status = 'paused';
        report.elapsed_seconds = (Date.now() - begun) / 1000;
        continue;
      }
    }
    let phaseInputs = inputs;
    if (inputs && phase !== 'selection_collection') {
      const current = compileBatchInputs(task);
      const previous = new Map((inputs.products ?? []).map(row => [row.source_key, row]));
      current.products = current.products.map(row => ({ ...previous.get(row.source_key), ...row }));
      phaseInputs = { ...inputs, ...current };
    }
    const pending = [];
    for (const item of products) {
      try {
        if (phase === 'selection_collection' && !offline && initializeSources && authorized &&
            !held.has(item.source_key)) initialize(item);
        const recovery = !offline && phase === 'listing' && !held.has(item.source_key) && listingRecovery[item.source_key];
        if (recovery) continueListing(loadRun(item.statePath), {
          ...recovery, evidence_ref: resolve(dirname(taskPath), recovery.evidence_ref)
        });
        const before = inspect(item);
        const sku = terminal === 'publish' ? publicationSku(before) : null;
        const onlineId = onSale(before, terminal);
        if (onlineId) {
          report.records.push({ source_key: item.source_key, status: 'already_verified', observed_online_product_id: onlineId });
        } else if (verified(before, terminal)) {
          const receipt = before.effects.findLast(effect => effect.action === terminal).receipt;
          report.records.push({ source_key: item.source_key, status: 'already_verified',
            evidence_ref: receipt.evidence_ref,
            ...(terminal === 'publish' && { observed_online_product_id: receipt.data.online_product_id, sku_audit_ref: sku.evidence_ref }),
            ...(terminal === 'claim' && { draft_id: receipt.data.draft_id }),
            ...(campaignStage && { campaign_id: receipt.data.campaign_id }) });
        } else if (sku && before.effects.findLast(effect => effect.action === 'publish').status === 'verified') {
          report.records.push({ source_key: item.source_key, status: 'online_sku_check_required',
            observed_online_product_id: sku.online_product_id, sku_audit_status: sku.status, reason: sku.reason ?? null });
        } else if (terminal === 'publish' && before?.effects.at(-1)?.status === 'failed' &&
            (held.has(item.source_key) || !before.next.action)) {
          const last = before.effects.at(-1);
          report.records.push({ source_key: item.source_key, status: 'failed', attempt: last.attempt,
            evidence_ref: last.receipt.evidence_ref, code: last.receipt.data?.code ?? null });
        } else if (held.has(item.source_key)) {
          report.records.push({ source_key: item.source_key, status: 'held' });
        } else {
          pending.push({ ...item, next: before?.next ?? null, claim_preflight: before?.claim_preflight });
        }
      } catch (error) {
        report.records.push({ source_key: item.source_key, status: 'needs_adjustment', reason: error.message });
      }
    }
    const handler = offline ? undefined : adapter[phase];
    const unresolved = pending.filter(item => item.next?.action === 'reconcile');
    const reconciled = new Set();
    if (!offline && authorized && unresolved.length && typeof adapter.reconcile === 'function') {
      try {
        await adapter.reconcile({ api, task, taskPath, phase, pending: unresolved, products, inputs: phaseInputs,
          waitForProcessing: unresolved.length === pending.length });
      } catch (error) {
        report.reconcile_error = error.message;
      }
      for (const item of unresolved) {
        try {
          const after = inspect(item);
          if (onSale(after, terminal) || verified(after, terminal)) reconciled.add(item);
          item.next = after?.next ?? item.next;
        } catch (error) {
          report.reconcile_error ??= String(error.message);
        }
      }
    }
    const candidates = pending.filter(item => !reconciled.has(item) && item.next?.action !== 'reconcile' &&
      (!item.next || (item.next.action && !item.next.blocked_reasons.length)) &&
      (terminal !== 'publish' || item.next?.action === 'publish'));
    const claimCandidates = nativeClaim && adapter.refreshClaimEvidence && awaitingSourceCount === 0
      ? [...new Map([...candidates, ...pending.filter(item => item.next?.state === 'erp_ready' &&
        item.next?.action !== 'reconcile')].map(item => [item.source_key, item])).values()] : null;
    if ((candidates.length || claimCandidates?.length) && authorized && typeof handler === 'function') {
      try {
        await handler({ api, task, taskPath, phase, pending: candidates, products, inputs: phaseInputs, unresolved,
          ...(nativeClaim && { prepareClaimState: run => prepareClaimState(run, true).run }),
          ...(claimCandidates && { claimCandidates,
            reloadClaimEvidence: () => { claimPreflight = createClaimPreflight({ task, taskPath }); } }) });
      } catch (error) {
        report.adapter_error = error.message;
      }
    }
    if (phase === 'selection_collection' && !offline && authorized && adapter.syncVerifiedClaims) {
      try {
        adapter.syncVerifiedClaims({ task, taskPath, products });
      } catch (error) {
        report.ledger_error = error.message;
      }
    }
    for (const item of pending) {
      try {
        const after = inspect(item);
        const sku = terminal === 'publish' ? publicationSku(after) : null;
        const onlineId = onSale(after, terminal);
        const outcome = onlineId || verified(after, terminal) ? 'verified'
          : terminal === 'publish' && after?.effects.at(-1)?.status === 'failed' ? 'failed'
          : !authorized ? 'not_authorized'
          : after?.next.action === 'reconcile' ? 'reconcile'
          : after?.next.blocked_reasons.length ? 'needs_adjustment'
          : offline ? 'offline_pending'
          : typeof handler !== 'function' ? 'adapter_missing'
          : 'needs_adjustment';
        const claim_preflight = after?.claim_preflight ?? item.claim_preflight;
        const receipt = after?.effects.findLast(effect => effect.action === terminal && effect.status === 'verified')?.receipt;
        report.records.push({ source_key: item.source_key, status: outcome,
          next_action: after?.next.action ?? null, intent_id: after?.next.intent_id ?? null,
          ...(receipt && { evidence_ref: receipt.evidence_ref }),
          ...(sku && { observed_online_product_id: sku.online_product_id, sku_audit_status: sku.status,
            sku_audit_ref: sku.evidence_ref ?? null }),
          ...(receipt && terminal === 'claim' && { draft_id: receipt.data.draft_id }),
          ...(receipt && campaignStage && { campaign_id: receipt.data.campaign_id }),
          ...(claim_preflight && { claim_preflight }),
          ...(after?.next.blocked_reasons.length ? { blocked_reasons: after.next.blocked_reasons } : {}),
          ...(after?.next.publication?.online_product_id ? {
            publication_phase: after.next.publication.publication_phase,
            observed_online_product_id: after.next.publication.online_product_id
          } : {}) });
      } catch (error) {
        report.records.push({ source_key: item.source_key, status: 'needs_adjustment', reason: error.message });
      }
    }
    const checks = report.records.flatMap(record => record.claim_preflight ? [record.claim_preflight] : []);
    if (checks.length) {
      const summary = { products_checked: checks.length, priced_skus: 0, weighted_skus: 0, missing_fields: {} };
      for (const check of checks) {
        summary.priced_skus += check.priced_skus ?? 0;
        summary.weighted_skus += check.weighted_skus ?? 0;
        for (const { fields } of check.missing) {
          for (const field of fields) summary.missing_fields[field] = (summary.missing_fields[field] ?? 0) + 1;
        }
      }
      report.claim_preflight_summary = summary;
    }
    if (campaignStage && !offline && authorized && adapter.closeCampaign &&
        report.records.every(row => ['already_verified', 'verified'].includes(row.status))) {
      try {
        adapter.closeCampaign(campaignContext);
        report.campaign_id = task.campaigns.find(row => row.kind === phase)?.campaign_id ?? null;
      } catch (error) {
        report.ledger_error = error.message;
      }
    }
    report.elapsed_seconds = (Date.now() - begun) / 1000;
    report.status = !report.ledger_error && !awaitingSourceCount &&
      report.records.every(record => ['verified', 'already_verified'].includes(record.status)) ? 'verified'
      : phase === 'listing' && task.stages?.listing?.status === 'closed_with_failures' &&
        report.records.every(record => ['verified', 'already_verified', 'failed'].includes(record.status)) ? 'closed_with_failures'
      : authorized ? 'paused' : 'not_authorized';
    if (report.status !== 'verified') {
      status = 'paused';
    }
  }
  const stop = output.find(stage => !['verified', 'not_reached'].includes(stage.status));
  return { batch_id: task.batch_id, status, started_at: task.metrics?.started_at ?? null,
    ...(task.metrics?.finished_at && { finished_at: task.metrics.finished_at, batch_elapsed_seconds: task.metrics.elapsed_seconds }),
    resume: stop ? { phase: stop.phase, reason: stop.status,
      source_keys: stop.records.filter(row => !['verified', 'already_verified'].includes(row.status)).map(row => row.source_key) } : null,
    execution_elapsed_seconds: (Date.now() - start) / 1000, stages: output };
}

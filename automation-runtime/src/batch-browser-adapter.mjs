import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { dirname, resolve } from 'node:path';
import { beginAction, getNextAction, loadRun } from './engine.mjs';
import { applyDraftContent } from './apply-draft-content.mjs';
import { capturePublicationNetwork, publicationNetworkEntries } from './publication-network-evidence.mjs';

// The deployment supplies the authenticated tool transport and page-specific
// plans. Business effects still go through the existing fixed executor.
export function createBatchBrowserAdapter({ call, workspace, prepare, reconcile, runCampaignBatch, verifyIngest, prepareClaimBatch,
  claimAfterCollection = false, claimExisting = false, parallelCollection = false, waitForFirstSource, refreshClaimEvidence,
  reconcileListing, deferPublicationReadback = false, reconcileCampaign, prepareCampaignStage, closeCampaign }) {
  if (typeof call !== 'function' || typeof prepare !== 'function') {
    throw Error('Browser tool transport and observed stage plans are required');
  }
  const createHost = (api, item) => api.createToolHost({
    call, workspace: resolve(workspace), statePath: item.statePath,
    evidenceDir: resolve(dirname(item.statePath), 'batch-evidence'), sourceKey: item.source_key
  });
  function recordCollection({ task, taskPath }, item, effect, proof) {
    const product = task.products.find(row => row.identity.source_key === item.source_key);
    const received = effect.receipt;
    if (!proof && product.erp_ingestion?.readback_ref === received.evidence_ref) return;
    const ledger = JSON.parse(readFileSync(taskPath, 'utf8'));
    const row = ledger.products.find(row => row.identity.source_key === item.source_key);
    if (ledger.batch_id !== task.batch_id || !row) throw Error('Batch ledger changed during ingest readback');
    if (proof) {
      const proofPath = resolve(dirname(item.statePath), 'erp-imported-skus-' + randomUUID() + '.json');
      writeFileSync(proofPath, JSON.stringify({ ...proof, source_key: item.source_key,
        ingest_receipt_ref: received.evidence_ref }, null, 2) + '\n', { flag: 'wx' });
      row.erp_ingestion = { ...row.erp_ingestion, mapping_check: 'verified', mapping_ref: proofPath };
    }
    row.stage_status.collection = 'verified';
    row.erp_ingestion = { ...row.erp_ingestion, method: 'huodingdong_plugin', record_id: received.data.record_id,
      submission_confirmed: true, submitted_at: effect.started_at, verified_at: received.observed_at,
      readback_ref: received.evidence_ref };
    const temporary = taskPath + '.tmp-' + randomUUID();
    writeFileSync(temporary, JSON.stringify(ledger, null, 2) + '\n', { flag: 'wx' });
    renameSync(temporary, taskPath);
    Object.assign(product, row);
  }
  function syncVerifiedClaims({ task, taskPath, products }) {
    const updates = products.flatMap(item => {
      if (!existsSync(item.statePath)) return [];
      const p = task.products.find(row => row.identity.source_key === item.source_key);
      const state = loadRun(item.statePath);
      if (state.identity.source_key !== item.source_key) throw Error('Claim runtime source differs from the batch ledger');
      const effect = state.effects.findLast(effect => effect.action === 'claim');
      if (effect?.status !== 'verified' ||
          p?.stage_status.claim === 'verified' &&
          [effect.receipt.data.draft_id, state.identity.draft_id].includes(p.identity.draft_id)) return [];
      return [{ sourceKey: item.source_key, effect }];
    });
    if (!updates.length) return;
    const ledger = JSON.parse(readFileSync(taskPath, 'utf8'));
    if (ledger.batch_id !== task.batch_id) throw Error('Batch ledger changed during claim readback');
    for (const { sourceKey, effect } of updates) {
      const row = ledger.products.find(product => product.identity.source_key === sourceKey);
      const draftId = effect.receipt.data.draft_id;
      if (!row || row.identity.draft_id && row.identity.draft_id !== draftId ||
          ledger.products.some(other => other !== row && other.identity.draft_id === draftId)) {
        throw Error('Claim draft ID conflicts with the batch ledger: ' + sourceKey);
      }
      row.identity.draft_id = draftId;
      row.stage_status.claim = 'verified';
      row.evidence_refs = { ...row.evidence_refs, erp_claim: effect.receipt.evidence_ref };
    }
    const temporary = taskPath + '.tmp-' + randomUUID();
    writeFileSync(temporary, JSON.stringify(ledger, null, 2) + '\n', { flag: 'wx' });
    renameSync(temporary, taskPath);
    for (const { sourceKey } of updates) {
      Object.assign(task.products.find(row => row.identity.source_key === sourceKey),
        ledger.products.find(row => row.identity.source_key === sourceKey));
    }
  }
  async function reconcileSources(context) {
    if (context.phase !== 'selection_collection') return;
    const issues = [];
    for (const item of context.pending) {
      try {
        const state = loadRun(item.statePath);
        const intent = state.effects.at(-1);
        if (!['ingest', 'claim'].includes(intent?.action) || intent.intent_id !== item.next.intent_id) {
          throw Error('Original source intent is unavailable');
        }
        const { api } = context, host = createHost(api, item);
        const executor = api.createExecutor({ call, onCheckpoint: host.checkpoint, onReport: host.finalize });
        const source = api.createSourceStages(executor);
        const plan = await prepare({ ...context, item, action: intent.action, state, host, executor, source, reconcile: true });
        const execute = intent.action === 'ingest' ? source.runCollection : source.runClaim;
        await execute({ ...plan, ...(context.bulkClaimReadback ? { queryAttempts: 2 } : {}),
          sourceKey: item.source_key, effect: host.effect(intent.action), mode: 'execute',
          resume: { submit_and_verify: { status: intent.status, intent_id: intent.intent_id } } });
        if (intent.action === 'ingest' && state.task.collection_before_qualification) {
          const receipt = loadRun(item.statePath).effects.at(-1);
          if (receipt.status === 'verified') recordCollection(context, item, receipt);
        }
      } catch (error) {
        issues.push(item.source_key + ': ' + String(error.message).split('\n')[0]);
      }
    }
    if (prepareClaimBatch) syncVerifiedClaims(context);
    if (issues.length) throw Error(issues.join(' | '));
  }
  const runItems = async (context, sourceAction) => {
    const { api, phase, pending } = context;
    if (phase === 'product_discount' || phase === 'flash_sale') {
      if (typeof runCampaignBatch !== 'function') throw Error('One shared campaign runner is required for the batch');
      return runCampaignBatch({ ...context, call, workspace: resolve(workspace) });
    }
    const issues = [];
    const parallel = parallelCollection && sourceAction === 'ingest';
    const canClearCache = () => !context.products.some(item => existsSync(item.statePath) &&
      getNextAction(loadRun(item.statePath)).action === 'reconcile');
    const runItem = async (item, beforeSubmit) => {
      try {
        const host = createHost(api, item);
        const executor = api.createExecutor({ call, onCheckpoint: host.checkpoint, onReport: host.finalize });
        const stages = api.createStages(executor);
        const source = api.createSourceStages(executor);
        const tools = { api, host, executor, stages, source };
        const plan = action => prepare({ ...context, item, action, state: loadRun(item.statePath), ...tools });
        if (phase === 'selection_collection') {
          let cleanup;
          if (sourceAction !== 'claim' && item.next?.action === 'ingest') {
            const options = { ...await plan('ingest'), sourceKey: item.source_key,
              effect: host.effect('ingest'), mode: 'execute', beforeSubmit };
            const report = await source.runCollection(parallel ? { ...options, deferCacheCleanup: true, canClearCache } : options);
            if (parallel && options.cacheControl && report.results?.submit_and_verify?.status === 'verified') {
              cleanup = () => source.clearCollectionCache(api.helpers.createCheckedRunner(call), options);
            }
          }
          if (sourceAction !== 'claim' && verifyIngest && context.task.defaults?.pdd_cost_price_basis === 'group') {
            const state = loadRun(item.statePath);
            const effect = state.effects.findLast(effect => effect.action === 'ingest');
            const product = context.task.products.find(product => product.identity.source_key === item.source_key);
            if (effect?.status === 'verified' && product?.erp_ingestion?.mapping_check !== 'verified') {
              const proof = state.task.collection_before_qualification ? undefined : await verifyIngest({ api, item, state });
              recordCollection(context, item, effect, proof);
            }
          }
          if (sourceAction !== 'ingest') {
            const state = loadRun(item.statePath);
            if (getNextAction(state).action === 'claim') {
              const options = await plan('claim');
              const proof = options.context?.collected_sku_readback;
              if (state.task.collection_before_qualification && proof) {
                recordCollection(context, item, state.effects.findLast(effect => effect.action === 'ingest'), proof);
              }
              await source.runClaim({ ...options, sourceKey: item.source_key, effect: host.effect('claim'), mode: 'execute' });
            }
          }
          return cleanup;
        } else if (phase === 'listing') {
          if (item.next?.action !== 'publish') return;
          let listing = await plan('publish');
          if (listing.contentEdit) {
            if (typeof listing.saveContentAndRefresh !== 'function') {
              throw Error('Durable content save and fresh preflight are required');
            }
            const original = context.inputs?.products.find(product => product.source_key === item.source_key)?.content_plan;
            const recovery = loadRun(item.statePath).listing_recovery;
            const content = original && recovery?.previous_draft_id === original.draft_id &&
              recovery.draft_id === item.next.ids.draft_id ? { ...original, draft_id: recovery.draft_id } : original;
            if (content?.draft_id !== item.next.ids.draft_id) throw Error('Content plan does not bind the batch draft');
            const edit = await applyDraftContent({ api, call, stages, content, ...listing.contentEdit });
            listing = await listing.saveContentAndRefresh({ edit, host, item, api, executor, stages });
          }
          if (typeof listing.checkDuplicates !== 'function' || typeof listing.readPublication !== 'function' ||
              typeof listing.persistReview !== 'function') throw Error('Live listing checks and readback are required');
          const { pageId, prepared } = listing.preflight;
          const draftId = item.next.ids.draft_id;
          if (prepared.plan.source_key !== item.source_key || prepared.plan.draft_id !== draftId) {
            throw Error('Listing plan does not match the batch draft');
          }
          const duplicate = await listing.checkDuplicates({ item, pageId, draftId });
          if (duplicate?.source_key !== item.source_key || duplicate.draft_id !== draftId || duplicate.clear !== true) {
            throw Error('Live publish deduplication did not pass');
          }
          // A full history scan can take minutes. Verify the current editor after it finishes.
          const preflight = await stages.runListingPreflight({ ...listing.preflight, mode: 'validate' });
          if (preflight.results?.pre_publish_guard?.ready_to_publish !== true) throw Error('Listing preflight did not pass');
          const reviewRef = await listing.persistReview({ preflight, duplicate });
          const effect = host.effect('publish', { reviewRef });
          const reader = api.createPublicationReconciler(executor);
          let publishUid;
          await stages.runObservedStage({ stage: 'listing', mode: 'execute', steps: [{
            id: 'verify_publish_control',
            run: async ({ runner }) => {
              const identity = api.helpers.toolValue(await runner.step('mcp__chrome_devtools__evaluate_script', {
                pageId, function: '() => ({ origin: location.origin, path: location.pathname, id: new URL(location.href).searchParams.get("id") })'
              }));
              if (identity?.origin !== 'https://www.huodingdong.com' ||
                  identity.path !== '/member/product/tiktok/edit' || identity.id !== draftId) {
                throw Error('Draft identity changed before publish');
              }
              const snapshot = await runner.step('mcp__chrome_devtools__take_snapshot', { pageId });
              const buttons = snapshot.content.flatMap(block => (block.text ?? '').split('\n'))
                .map(line => /^\s*uid=(\S+) button "保存并发布"(?:\s+focusable)?(?:\s+focused)?\s*$/.exec(line))
                .filter(Boolean);
              if (buttons.length !== 1) throw Error('Native save-and-publish control unavailable');
              publishUid = buttons[0][1];
              return { draft_id: draftId, control_verified: true };
            }
          }, {
            id: 'publish_and_read_online', ...(!deferPublicationReadback && { effect }),
            run: async ({ runner, intent }) => {
              const before = deferPublicationReadback
                ? Math.max(0, ...(await publicationNetworkEntries(runner, pageId)).map(row => row.id)) : null;
              if (deferPublicationReadback) intent = await effect.begin();
              const intentId = intent.intent_id ?? intent.intent.intent_id;
              if (deferPublicationReadback) {
                const clickedAt = new Date().toISOString();
                let publication_network;
                try { await runner.step('mcp__chrome_devtools__click', { pageId, uid: publishUid }); }
                finally {
                  publication_network = await capturePublicationNetwork({ runner, pageId,
                    evidenceDir: resolve(dirname(item.statePath), 'batch-evidence'),
                    sourceKey: item.source_key, draftId, intentId, before, clickedAt });
                }
                return { intent_id: intentId, dispatch_attempted: true, publication_network };
              }
              await runner.step('mcp__chrome_devtools__click', { pageId, uid: publishUid });
              return reader.normalize({ sourceKey: item.source_key, draftId, intentId,
                readback: await listing.readPublication({ runner, item, draftId, intentId }) });
            }
          }] });
        }
      } catch (error) {
        issues.push(item.source_key + ': ' + String(error.message).split('\n')[0]);
      }
    };
    if (parallel && pending.length) {
      await waitForFirstSource?.(context);
      let release;
      const ready = new Promise(resolve => { release = resolve; });
      let remaining = pending.length;
      const cleanups = await Promise.all(pending.map(item => {
        let arrived = false;
        const arrive = () => {
          if (!arrived && --remaining === 0) release();
          arrived = true;
          return ready;
        };
        return runItem(item, arrive).finally(arrive);
      }));
      const cleanup = cleanups.find(Boolean);
      if (cleanup && canClearCache()) await cleanup();
    } else {
      for (const item of pending) await runItem(item);
    }
    if (phase === 'listing' && deferPublicationReadback) {
      const dispatched = [...pending, ...(context.unresolved ?? [])].flatMap(item => {
        if (!existsSync(item.statePath)) return [];
        const run = loadRun(item.statePath), next = getNextAction(run);
        return next.action === 'reconcile' && run.effects.at(-1)?.action === 'publish' ? [{ ...item, next }] : [];
      });
      if (dispatched.length) {
        try { await reconcileListing({ ...context, pending: dispatched, waitForProcessing: true }); }
        catch (error) { issues.push('Batch publication readback: ' + error.message); }
      }
    }
    if (issues.length) throw Error(issues.join(' | '));
  };
  async function claimBatch(context) {
    const candidates = new Set((context.claimCandidates ?? context.pending).map(item => item.source_key));
    const items = [];
    for (const item of context.products) {
      let state = loadRun(item.statePath);
      if (state.effects.findLast(effect => effect.action === 'claim')?.status === 'verified') continue;
      if (!candidates.has(item.source_key) || state.identity.source_key !== item.source_key) return;
      if (context.prepareClaimState) state = context.prepareClaimState(state);
      if (getNextAction(state).action !== 'claim') return;
      items.push({ ...item, state });
    }
    if (!items.length) return;

    const { api } = context;
    const host = createHost(api, items[0]);
    const executor = api.createExecutor({ call, onCheckpoint: host.checkpoint, onReport: host.finalize });
    let plan;
    const begun = [];
    let dispatching = false;
    try {
      await executor.run({
        stage: 'selection_collection', mode: 'execute',
        steps: [{
          id: 'prepare_bulk_claim',
          run: async ({ runner }) => {
            plan = await prepareClaimBatch({ api, items, runner, task: context.task });
            return plan.proof;
          }
        }, {
          id: 'confirm_bulk_claim',
          run: async ({ runner }) => {
            for (const item of items) {
              const intent = beginAction(loadRun(item.statePath), 'claim');
              begun.push({ ...item, next: { intent_id: intent.intent_id } });
            }
            await host.checkpoint({ stage: 'selection_collection', event: 'bulk_claim_intents_durable',
              at: new Date().toISOString(), intents: begun.map(item => ({
                source_key: item.source_key, intent_id: item.next.intent_id
              })) });
            dispatching = true;
            return plan.confirm(runner);
          }
        }]
      });
    } finally {
      if (dispatching) await reconcileSources({ ...context, pending: begun, bulkClaimReadback: true });
      else await plan?.cancel?.();
    }
  }
  async function run(context) {
    if (context.phase !== 'selection_collection' || !claimAfterCollection) return runItems(context);
    if (!claimExisting) await runItems(context, 'ingest');
    // The source list can grow while selecting. Claim only after every item
    // in the complete batch has a persisted collection receipt.
    if (context.products.length !== context.task.scope.requested_count) return;
    for (const item of context.products) {
      if (!existsSync(item.statePath) ||
          loadRun(item.statePath).effects.findLast(effect => effect.action === 'ingest')?.status !== 'verified') return;
    }
    if (!claimExisting && refreshClaimEvidence && context.claimCandidates) {
      const items = context.claimCandidates.map(item => ({ ...item, state: loadRun(item.statePath) }))
        .filter(({ state, claim_preflight }) => state.effects.at(-1)?.action === 'ingest' &&
          (!state.qualification || claim_preflight?.missing.length));
      if (items.length) {
        await refreshClaimEvidence({ ...context, items });
        context.reloadClaimEvidence();
      }
    }
    if (prepareClaimBatch) await claimBatch(context);
    else await runItems(context, 'claim');
  }
  return { selection_collection: run, listing: run, product_discount: run, flash_sale: run,
    reconcile: reconcile ?? (context => context.phase === 'listing' && reconcileListing ? reconcileListing(context)
      : ['product_discount', 'flash_sale'].includes(context.phase) && reconcileCampaign ? reconcileCampaign(context)
      : reconcileSources(context)),
    ...(prepareCampaignStage && { prepareCampaignStage, closeCampaign }), ...(prepareClaimBatch && { syncVerifiedClaims }),
    ...(refreshClaimEvidence && { refreshClaimEvidence }) };
}

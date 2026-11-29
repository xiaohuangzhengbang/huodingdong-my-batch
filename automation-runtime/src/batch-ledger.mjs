import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { basename, dirname, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { getNextAction, loadRun } from './engine.mjs';
import { archivedPublicationSku } from './sku-readback.mjs';

const read = file => JSON.parse(readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
const templatePath = fileURLToPath(new URL('../../任务模板.json', import.meta.url));
const writeActions = ['collect', 'claim_drafts', 'publish_products', 'save_product_discount', 'save_flash_sale'];
const stableKey = key => /^(pdd|1688):\d+$/.test(key);

export function initializeBatchTask({ taskPath, fromPath, chromeSessionTask, authorize, instruction }) {
  const dir = dirname(taskPath), batchId = basename(dir);
  if (basename(taskPath) !== 'task.json' || !/^[\w.-]+$/.test(batchId) || existsSync(taskPath)) {
    throw Error('--init requires a new <batch-id>/task.json');
  }
  const from = read(fromPath);
  const scope = from.scope;
  if (scope?.listing_country !== 'MY' || scope.store_name !== 'AutoRide.-MY' || scope.requested_count !== 10 ||
      !scope.store_id || !scope.platform_id || scope.multi_country_sales !== false ||
      !from.source_selection?.pdd_queries?.length || !from.defaults) {
    throw Error('--from-task must supply the established 10-product MY store configuration and sourcing queries');
  }
  const actions = authorize?.split(',').map(action => action.trim()) ?? [];
  if (actions.some(action => !writeActions.includes(action)) || Boolean(actions.length) !== Boolean(instruction?.trim())) {
    throw Error('--authorize requires comma-separated batch actions and an explicit --instruction');
  }
  const session = chromeSessionTask ?? (from.chrome_session_task_ref
    ? resolve(dirname(fromPath), from.chrome_session_task_ref) : fromPath);
  if (!existsSync(session)) throw Error('Configured original Chrome session task does not exist');

  const history = new Set();
  const runs = new Set([dirname(dirname(fromPath)), dirname(dir)]);
  for (const root of runs) {
    if (!existsSync(root)) continue;
    for (const entry of readdirSync(root, { withFileTypes: true })) {
      const path = resolve(root, entry.name, 'task.json');
      if (!entry.isDirectory() || !existsSync(path)) continue;
      const previous = path === fromPath ? from : read(path);
      if (previous.scope?.listing_country !== scope.listing_country || previous.scope?.store_name !== scope.store_name ||
          previous.scope?.platform_id && previous.scope.platform_id !== scope.platform_id) continue;
      for (const key of previous.diagnostic_pending_source_keys ?? []) if (stableKey(key)) history.add(key);
      for (const { identity } of previous.products ?? []) if (stableKey(identity?.source_key)) history.add(identity.source_key);
    }
  }
  const task = read(templatePath);
  task.batch_id = batchId;
  task.created_at = new Date().toISOString();
  task.scope = { ...scope, max_products: 10, publication_limit: 10, exclude_existing_online: true };
  task.defaults = { ...task.defaults, ...from.defaults, claim_and_publish: false,
    price_template: '跨境 马来西亚', pdd_cost_price_basis: 'group' };
  task.source_selection = { pdd_queries: from.source_selection.pdd_queries };
  task.chrome_session_task_ref = relative(dir, session).split('\\').join('/');
  task.diagnostic_pending_source_keys = [...history].sort();
  task.planned_source_keys = [];
  task.current_stage = 'selection_collection';
  task.workflow_order = 'batch_stage_gated';
  task.metrics = { started_at: null, finished_at: null, elapsed_seconds: null };
  for (const action of actions) task.authorization[action] = true;
  if (actions.length) task.authorization.source_instruction_ref = instruction.trim();
  mkdirSync(dir, { recursive: true });
  writeFileSync(taskPath, JSON.stringify(task, null, 2) + '\n', { flag: 'wx' });
  return { batch_id: task.batch_id, task_ref: taskPath, status: 'initialized', scope: task.scope,
    authorized_actions: actions, chrome_session_task_ref: task.chrome_session_task_ref,
    excluded_historical_sources: history.size, selected_count: 0, started_at: null };
}

function publicationHistory(taskPath) {
  const dir = resolve(dirname(taskPath), 'evidence'), history = new Map(), errors = [];
  if (existsSync(dir)) for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (!entry.isDirectory() || !entry.name.startsWith('listing-query-')) continue;
    const query = resolve(dir, entry.name);
    for (const name of readdirSync(query)) {
      if (!/^publication-records-.*\.json$/.test(name)) continue;
      const ref = resolve(query, name);
      try {
        for (const row of read(ref).records) {
          const key = row.draft_id + ':' + (row.online_product_id ?? '');
          if (!history.has(key)) history.set(key, new Map());
          const records = history.get(key), prior = records.get(row.record_id);
          if (!prior || String(row.observed_at) > String(prior.observed_at)) records.set(row.record_id, row);
        }
      } catch (error) { errors.push({ ref, reason: error.message }); }
    }
  }
  return { history, errors };
}

export function buildBatchReport({ task, taskPath }) {
  const { history, errors } = publicationHistory(taskPath);
  const rows = task.products.map(({ identity }) => {
    const sourceKey = identity.source_key, sourceId = identity.source_product_id;
    const statePath = resolve(dirname(taskPath), 'items', sourceId, 'runtime-state.json');
    const base = { source_key: sourceKey,
      recorded_draft_id: identity.draft_id ?? null, recorded_online_product_id: identity.online_product_id ?? null,
      collection: null, claim: null, listing: null, discount: null, flash_sale: null };
    if (!existsSync(statePath)) return { ...base, state: 'unstarted' };
    try {
      const run = loadRun(statePath);
      if (run.identity.source_key !== sourceKey) throw Error('Runtime source ID mismatch');
      const next = getNextAction(run);
      const latest = action => run.effects.findLast(effect => effect.action === action);
      const receipt = action => {
        const effect = latest(action);
        if (!effect) return null;
        const data = effect.receipt?.data;
        return { status: effect.status, intent_id: effect.intent_id, submitted_at: effect.started_at,
          observed_at: effect.receipt?.observed_at ?? null, evidence_ref: effect.receipt?.evidence_ref ?? null,
          ...(action === 'ingest' && { record_id: data?.record_id ?? null }),
          ...(action === 'claim' && { draft_id: data?.draft_id ?? null }),
          ...(['discount', 'flash'].includes(action) && { campaign_id: data?.campaign_id ?? null }),
          ...(effect.status === 'failed' && { code: data?.code ?? null, reason: data?.reason ?? null }) };
      };
      const draftId = run.identity.draft_id, publish = latest('publish'), recorded = receipt('publish');
      const sku = archivedPublicationSku({ sourceKey, draftId, effect: publish, scope: task.scope });
      const records = [...(history.get(draftId + ':' + (sku.online_product_id ?? ''))?.values() ?? [])]
        .filter(row => Date.parse(String(row.erp_created_at).replace(' ', 'T') + '+08:00') >=
          Math.floor(Date.parse(recorded?.submitted_at) / 1000) * 1000);
      const record = records.length === 1 ? records[0] : null;
      return { ...base, state: next.state, next_action: next.action, blocked_reasons: next.blocked_reasons,
        collection: receipt('ingest'), claim: receipt('claim'),
        listing: publish ? { ...recorded, publication_status: recorded.status, draft_id: draftId,
          status: sku.status === 'matched' ? 'verified' : sku.online_product_id
            ? 'online_sku_check_required' : recorded.status === 'verified' ? 'unverified' : recorded.status,
          online_product_id: sku.online_product_id, online_status: publish.receipt?.data?.online_status ?? null,
          publication_record_id: record?.record_id ?? null,
          erp_queue_and_publish_seconds: record?.erp_queue_and_publish_seconds ?? null, sku } : null,
        discount: receipt('discount'), flash_sale: receipt('flash') };
    } catch (error) { return { ...base, state: 'runtime_unreadable', reason: error.message }; }
  });
  const published = rows.flatMap(row => row.listing?.online_product_id ? [row.listing] : []);
  const sum = (field, statuses) => published.length && published.every(row => statuses.includes(row.sku.status))
    ? published.reduce((total, row) => total + row.sku[field], 0) : null;
  return { batch_id: task.batch_id, mode: 'recorded_receipts', scope: task.scope,
    timing: { started_at: task.metrics?.started_at ?? null, finished_at: task.metrics?.finished_at ?? null,
      elapsed_seconds: task.metrics?.elapsed_seconds ?? null },
    totals: { requested: task.scope.requested_count, selected: rows.length,
      collected: rows.filter(row => row.collection?.status === 'verified').length,
      claimed: rows.filter(row => row.claim?.status === 'verified').length,
      online: published.length, online_skus_verified: published.filter(row => row.sku.status === 'matched').length,
      online_skus_pending: published.filter(row => row.sku.status !== 'matched').length,
      enabled_skus: sum('enabled_draft_skus', ['matched', 'differs']),
      observed_online_skus: sum('actual_online_skus', ['matched', 'differs']) },
    campaigns: (task.campaigns ?? []).map(campaign => {
      const key = campaign.kind === 'product_discount' ? 'discount' : 'flash_sale';
      const verified = rows.filter(row => row[key]?.status === 'verified' &&
        row[key].campaign_id === campaign.campaign_id && campaign.result?.success_ids?.includes(row.listing?.online_product_id));
      return { kind: campaign.kind, campaign_id: campaign.campaign_id ?? null, verified_products: verified.length,
        evidence_ref: campaign.result?.evidence_ref ?? null };
    }), archive_errors: errors, rows };
}

import { existsSync, readFileSync, writeFileSync, renameSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { randomUUID } from 'node:crypto';
import { loadRun } from './engine.mjs';
import { archivedPublicationSku } from './sku-readback.mjs';

export function closeBatchListing(task, taskPath) {
  const records = task.products.map(product => {
    const { source_key, source_product_id } = product.identity;
    const statePath = resolve(dirname(taskPath), 'items', source_product_id, 'runtime-state.json');
    let run;
    try {
      if (existsSync(statePath)) run = loadRun(statePath);
      if (run && run.identity.source_key !== source_key) throw Error('Listing runtime identifies another item');
    } catch (error) {
      return { source_key, draft_id: product.identity.draft_id ?? null,
        status: 'pending', reason: 'listing_runtime_unreadable', detail: error.message };
    }
    const effect = run?.effects.findLast(row => row.action === 'publish');
    const receipt = effect?.receipt, data = receipt?.data;
    const draft_id = run?.identity.draft_id ?? product.identity.draft_id ?? null;
    const ref = data?.online_row_evidence_ref ?? receipt?.evidence_ref ?? null;
    const base = { source_key, draft_id, observed_at: receipt?.observed_at ?? null, evidence_ref: ref,
      intent_id: effect?.intent_id ?? null, attempt: effect?.attempt ?? null, submitted_at: effect?.started_at ?? null };
    if (!data || data.draft_id !== draft_id) {
      return { ...base, status: 'pending', reason: 'publication_readback_required' };
    }
    if (effect.status === 'failed') {
      const { records } = JSON.parse(readFileSync(ref, 'utf8'));
      const failed = records.filter(row => row.productId === draft_id && row.status === '2' && !row.targetItemId &&
        row.shopName === task.scope.store_name && row.remarks === data.reason);
      const latest = failed.sort((a,b) => String(b.createTime).localeCompare(String(a.createTime)))[0];
      if (!latest || Date.parse(latest.createTime.replace(' ', 'T') + '+08:00') < Date.parse(effect.started_at) - 1000) {
        throw Error('Latest failure row does not bind the final attempt for ' + source_key);
      }
      return { ...base, status: 'failed', record_id: latest.id, code: data.code, reason: data.reason };
    }
    const sku = archivedPublicationSku({ sourceKey: source_key, draftId: draft_id, effect, scope: task.scope });
    const online = { ...base, online_product_id: sku.online_product_id, online_status: data.online_status ?? null,
      sku_audit_status: sku.status, sku_audit_ref: sku.evidence_ref ?? null };
    if (!sku.online_product_id) return { ...online, status: 'pending', reason: 'publication_readback_required' };
    if (sku.status !== 'matched') return { ...online, status: 'pending', reason: 'online_sku_check_required' };
    return { ...online, status: 'verified', price_myr: sku.rows.reduce((min, row) => Math.min(min, row.online_original_price_myr), Infinity),
      stock: sku.rows.reduce((sum, row) => sum + row.online_stock, 0) };
  });
  const ids = records.map(row => row.online_product_id).filter(Boolean);
  if (new Set(ids).size !== ids.length) throw Error('Duplicate terminal online ID');
  const totals = { requested: task.scope.requested_count, online_count: ids.length,
    online_verified: records.filter(row => row.status === 'verified').length,
    failed: records.filter(row => row.status === 'failed').length };
  totals.pending = totals.requested - totals.online_verified - totals.failed;
  const started_at = task.metrics?.started_at ?? null;
  if (totals.pending) return { status: 'pending', started_at, finished_at: null, elapsed_seconds: null, totals, records };
  const start = Date.parse(task.metrics?.started_at);
  const end = Math.max(...records.map(row => Date.parse(row.observed_at)));
  if (!Number.isFinite(start) || end < start) throw Error('Batch original timing unavailable');
  const finished_at = new Date(end).toISOString();
  const elapsed_seconds = (end - start) / 1000;
  const prior = task.stages.listing.closeout;
  const closeout = { status: totals.failed ? 'closed_with_failures' : 'verified',
    started_at, finished_at, elapsed_seconds, totals, records };
  // A new projection can audit already-closed records without rewriting them.
  if (prior || task.metrics?.finished_at) return closeout;
  for (const [i,row] of records.entries()) {
    const p = task.products[i];
    if (p.identity.draft_id !== row.draft_id) {
      p.identity.previous_draft_ids = [...new Set([...(p.identity.previous_draft_ids ?? []), p.identity.draft_id].filter(Boolean))];
      p.identity.draft_id = row.draft_id;
    }
    p.stage_status.listing = row.status;
    p.publish = { ...p.publish, final_status: row.status, submitted_at: row.submitted_at };
    p.result_evidence_ref = row.evidence_ref;
    if (row.status === 'verified') {
      p.identity.online_product_id = row.online_product_id;
      p.online = { ...p.online, status: row.online_status, verified_at: row.observed_at, sku_audit_ref: row.sku_audit_ref };
    } else {
      p.error = { code: row.code, reason: row.reason, record_id: row.record_id, attempt: row.attempt };
    }
  }
  task.stages.listing.status = closeout.status;
  task.stages.listing.closeout = closeout;
  task.metrics = { ...task.metrics, finished_at, elapsed_seconds, closeout_recorded_at: new Date().toISOString(),
    elapsed_scope: 'original batch start through last terminal listing reconciliation; promotions not executed' };
  task.execution_checkpoint = { ...task.execution_checkpoint, observed_at: finished_at, status: task.stages.listing.status,
    online_verified_count: totals.online_verified, listing_failed_count: totals.failed, elapsed_seconds_so_far: elapsed_seconds,
    pending_source_key: null, pending_intent_id: null, unsubmitted_count: 0, finished: true, resume_condition: null };
  const temp = taskPath + '.' + randomUUID() + '.tmp';
  writeFileSync(temp, JSON.stringify(task, null, 2) + '\n', { flag: 'wx' });
  renameSync(temp, taskPath);
  return closeout;
}

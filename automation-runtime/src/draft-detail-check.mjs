import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { readDraftDetailEvidence } from './engine.mjs';

export function inspectRecordedDraftDetails(taskPath, task, contentPlans = []) {
return task.products.map(({ identity }) => {
  const { source_key, source_product_id, draft_id } = identity;
  const evidenceDir = resolve(dirname(taskPath), 'items', source_product_id, 'evidence');
  if (!existsSync(evidenceDir)) return { source_key, draft_id, status: 'unobserved' };
  const file = readdirSync(evidenceDir).filter(name => /^live-preflight-\d+\.network-response$/.test(name))
    .sort((a, b) => Number(b.split('-')[2].split('.')[0]) - Number(a.split('-')[2].split('.')[0]))[0];
  if (!file) return { source_key, draft_id, status: 'unobserved' };
  const evidence_ref = resolve(evidenceDir, file);
  const observed_at = statSync(evidence_ref).mtime.toISOString();
  const record = { source_key, draft_id, evidence_ref, observed_at };
  try {
    const response = JSON.parse(readFileSync(evidence_ref, 'utf8'));
    const draft = response.bean;
    if (response.type !== 'SUCCESS' || String(response.code) !== '200' ||
        draft?.id !== draft_id || draft.sourceInfo?.sourcePlatformCode + ':' + draft.sourceInfo?.sourceId !== source_key ||
        draft.platformInfo?.shopName !== 'AutoRide.-MY' || draft.platformInfo?.region !== 'MY') {
      throw Error('Draft detail response identity mismatch');
    }
    const category = draft.itemInfo?.categoryId;
    if (!/^\d+$/.test(String(category ?? ''))) {
      return { ...record, status: 'needs_adjustment', reason: 'Draft category missing',
        next_step: 'select_category_then_verify_source_sku_mapping' };
    }
    const { projection } = readDraftDetailEvidence(record);
    const plan = contentPlans.find(plan => plan.source_key === source_key && plan.draft_id === draft_id);
    const content_delta = plan ? {
      title_matches: projection.title === plan.title,
      exact_source_images_in_draft: plan.source_images.filter(image => image.source_url &&
        projection.main_images.includes(image.source_url)).length,
      draft_image_count: projection.main_images.length,
      approved_source_image_count: plan.source_images.length,
      target_order_matches: JSON.stringify(projection.main_images) === JSON.stringify(plan.source_images.map(image => image.source_url)),
      publish_readiness_verified: false
    } : null;
    return { ...record, status: 'detail_verified', mapped_skus: projection.sku_mapping.length, content_delta };
  } catch (error) {
    return { ...record, status: 'needs_adjustment', reason: error.message };
  }
});
}

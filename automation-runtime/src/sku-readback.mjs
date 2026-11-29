import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const read = file => JSON.parse(readFileSync(file, 'utf8'));
const id = value => typeof value === 'string' && /^\d+$/.test(value);
const normalizeLabel = value => value.normalize('NFKC').trim().replace(/[.。]+$/, '').trim().replace(/\s+/g, ' ').toLowerCase();

function optionLabels(item, model) {
  if (!model) return null;
  const groups = item.tierVariation;
  const labels = groups?.length
    ? groups.length === model.tierIndex?.length && groups.map((group, axis) => group.optionList?.[model.tierIndex[axis]]?.option)
    : [model.modelName];
  return labels && labels.every(label => typeof label === 'string' && normalizeLabel(label)) ? labels : null;
}

function stockTotal(model) {
  if (!model?.stockInfo?.length) return null;
  const values = model.stockInfo.map(({ currentStock }) =>
    typeof currentStock === 'number' || typeof currentStock === 'string' && /^\d+$/.test(currentStock) ? Number(currentStock) : NaN);
  if (values.some(value => !Number.isSafeInteger(value) || value < 0)) return null;
  const sum = values.reduce((total, value) => total + value, 0);
  return Number.isSafeInteger(sum) ? sum : null;
}

function originalPrice(model) {
  const price = model?.priceInfo?.find(row => row.currency === 'MYR')?.originalPrice;
  return (typeof price === 'number' || typeof price === 'string' && price.trim()) &&
    Number.isFinite(Number(price)) && Number(price) > 0 ? Number(price) : null;
}

export function compareOnlineSkus({ sourceKey, draftId, onlineRow, draft, online }) {
  const item = online?.bean, draftItem = draft?.bean;
  const source = item?.sourceInfo;
  if (String(online?.code) !== '200' || item?.id !== onlineRow.id || item.collectProductId !== draftId ||
      item.itemInfo?.itemId !== onlineRow.itemId || item.platformInfo?.platformShopId !== onlineRow.platformShopId ||
      item.platformInfo?.region !== onlineRow.region || source?.sourcePlatformCode + ':' + source?.sourceId !== sourceKey ||
      String(draft?.code) !== '200' || draftItem?.id !== draftId ||
      draftItem.sourceInfo?.sourcePlatformCode + ':' + draftItem.sourceInfo?.sourceId !== sourceKey) {
    throw Error('SKU detail identity differs from the source, draft, shop or online record');
  }
  const planned = draftItem.itemInfo?.model;
  const models = item.itemInfo.model;
  if (!Array.isArray(planned) || !planned.length || !Array.isArray(models)) throw Error('SKU rows not exposed in a bound detail');
  const blankId = value => value == null || value === '';
  const disabledTier = model => String(model.modelStatus) === '0' && blankId(model.modelId) &&
    Array.isArray(model.tierIndex) && model.tierIndex.length &&
    model.tierIndex.every(Number.isInteger) ? model.tierIndex.join(',') : null;
  const disabledDraftTiers = new Set(planned.map(disabledTier).filter(tier => tier !== null));
  const ignored_disabled_placeholders = [];
  const bySource = new Map(), onlineSkuIds = new Set();
  const conflicts = [];
  for (const model of models) {
    // ERP keeps disabled combinations without either SKU ID in online details.
    if (blankId(model.sourceModelId) && disabledDraftTiers.delete(disabledTier(model))) {
      ignored_disabled_placeholders.push({ tier_index: model.tierIndex });
      continue;
    }
    const sourceId = model.sourceModelId;
    if (typeof sourceId !== 'string' || !sourceId || !id(model.modelId) || bySource.has(sourceId) || onlineSkuIds.has(model.modelId)) {
      conflicts.push({ source_sku_id: sourceId ?? null, online_sku_id: model.modelId ?? null });
      continue;
    }
    bySource.set(sourceId, model);
    onlineSkuIds.add(model.modelId);
  }
  const rows = planned.filter(model => String(model.modelStatus) === '1').map(model => {
    const linked = bySource.get(model.sourceModelId);
    const options = optionLabels(draftItem.itemInfo, model), onlineOptions = optionLabels(item.itemInfo, linked);
    const expectedPrice = originalPrice(model), actualPrice = originalPrice(linked);
    const expectedStock = stockTotal(model), actualStock = stockTotal(linked);
    const issues = [];
    if (!linked) {
      issues.push('missing');
    } else {
      if (String(linked.modelStatus) === '0') issues.push('disabled_online');
      if (expectedPrice === null || actualPrice === null) issues.push('price_unobserved');
      else if (expectedPrice !== actualPrice) issues.push('price_differs');
      if (!options || !onlineOptions) issues.push('option_label_unobserved');
      else if (options.length !== onlineOptions.length ||
        options.some((label, axis) => normalizeLabel(label) !== normalizeLabel(onlineOptions[axis]))) issues.push('option_label_differs');
      if (expectedStock === null || actualStock === null) issues.push('stock_unobserved');
      else if (expectedStock !== actualStock) issues.push('stock_differs');
    }
    return { source_sku_id: model.sourceModelId, label: model.modelName,
      online_sku_id: linked?.modelId ?? null, online_label: linked?.modelName ?? null,
      option_labels: options, online_option_labels: onlineOptions,
      original_price_myr: expectedPrice, online_original_price_myr: actualPrice,
      draft_stock: expectedStock, online_stock: actualStock, status: issues[0] ?? 'matched', issues };
  });
  const extra = [...bySource].filter(([sourceId]) => !rows.some(row => row.source_sku_id === sourceId))
    .map(([sourceId, model]) => ({ source_sku_id: sourceId, online_sku_id: model.modelId }));
  return { source_key: sourceKey, draft_id: draftId, online_product_id: onlineRow.itemId,
    enabled_draft_skus: rows.length, actual_online_skus: models.length - ignored_disabled_placeholders.length,
    status: rows.length && rows.every(row => row.status === 'matched') && !extra.length && !conflicts.length ? 'matched' : 'differs',
    rows, extra, conflicts, ignored_disabled_placeholders };
}

// Legacy checkpoints can retain the audit reference in the original receipt envelope.
export function archivedPublicationSku({ sourceKey, draftId, effect, scope }) {
  const receipt = effect?.receipt, data = receipt?.data;
  const onlineId = data?.online_product_id ?? null;
  const incomplete = reason => ({ source_key: sourceKey, draft_id: draftId, online_product_id: onlineId,
    status: 'unverified', reason });
  if (!id(onlineId) || data.draft_id !== draftId || receipt.source_key !== sourceKey) return incomplete('No exact online publication receipt');
  let ref = data.sku_audit_ref;
  try {
    if (!ref) {
      const envelope = read(receipt.evidence_ref);
      const proof = envelope.actual_proof;
      if (envelope.action === 'publish' && envelope.intent_id === effect.intent_id && envelope.source_key === sourceKey &&
        envelope.data?.draft_id === draftId && envelope.data?.online_product_id === onlineId && proof?.intent_id === effect.intent_id) {
        ref = proof.sku_audit_ref;
      }
    }
    if (!ref) return incomplete('No stored per-SKU audit');
    const audit = read(ref);
    if (audit.source_key !== sourceKey || audit.draft_id !== draftId || audit.online_product_id !== onlineId) {
      return incomplete('SKU audit identifies another source, draft or online product');
    }
    if (!audit.draft_detail_ref || !audit.online_detail_ref) {
      return { ...incomplete(audit.reason ?? 'SKU detail evidence missing'), evidence_ref: ref };
    }
    if (!effect.review?.evidence_ref || resolve(effect.review.evidence_ref) !== resolve(audit.draft_detail_ref)) {
      return { ...incomplete('SKU audit does not reference the published draft snapshot'), evidence_ref: ref };
    }
    const list = read(data.online_row_evidence_ref ?? audit.online_list_ref);
    const rows = list.records.filter(row => row.itemId === onlineId && row.collectProductId === draftId &&
      row.sourcePlatformCode + ':' + row.sourceId === sourceKey && row.shopName === scope.store_name &&
      row.region === scope.listing_country && (!scope.platform_id || row.platformShopId === scope.platform_id) &&
      row.itemStatus === 'ACTIVATE');
    if (rows.length !== 1) return incomplete('No unique archived online product row');
    return { ...compareOnlineSkus({ sourceKey, draftId, onlineRow: rows[0],
      draft: read(audit.draft_detail_ref), online: read(audit.online_detail_ref) }), evidence_ref: ref };
  } catch (error) {
    return { ...incomplete(error.message.split('\n')[0]), ...(ref && { evidence_ref: ref }) };
  }
}

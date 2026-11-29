import { existsSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { NativeQualificationSchema } from './schema.mjs';
import { claimSkuKey as optionKey, erpOnlyOptionCombinations, matchesErpGroupPrice, mergeSourceReadbacks,
  nativeClaimReadbackFile } from './claim-source-readback.mjs';

// Compile the existing task ledger into the input contract for the browser adapter.
export function compileBatchInputs(task) {
  const { scope, defaults } = task;
  const store = {
    country: scope.listing_country,
    name: scope.store_name,
    store_id: scope.store_id,
    platform_shop_id: scope.platform_id,
    timezone: scope.timezone,
    multi_country: scope.multi_country_sales,
    claim_template: defaults.claim_template,
    publish_on_claim: defaults.claim_and_publish,
    pricing_template: defaults.price_template,
    currency: defaults.price_currency,
    warehouse: defaults.warehouse,
    stock_per_sku: defaults.stock_per_sku,
    exclude_existing_online: scope.exclude_existing_online
  };
  const products = task.products.map(product => ({
    source_key: product.identity.source_key,
    source_url: product.identity.source_url,
    draft_id: product.identity.draft_id ?? null,
    online_product_id: product.identity.online_product_id ?? null,
    approved_skus: product.recommended_skus ?? null,
    quote: product.quote ?? null,
    logistics: product.logistics ?? null,
    content_ref: product.content_ref ?? null,
    evidence_refs: product.evidence_refs ?? null
  }));
  const missing_store_fields = Object.entries(store).filter(([, value]) =>
    value === undefined || value === null || value === '').map(([key]) => key);
  return { store, products, missing_store_fields,
    products_without_content_plan: products.filter(product => !product.content_ref).map(product => product.source_key) };
}

const positive = value => Number.isFinite(value) && value > 0;
const countWord = '(?:[1-9]\\d*|[一二两三四五六七八九十]+)';
const countPatterns = [
  new RegExp('到手\\s*(' + countWord + ')\\s*[件个块条支只片包]'),
  new RegExp('拍\\s*' + countWord + '\\s*发\\s*(' + countWord + ')'),
  new RegExp('(' + countWord + ')\\s*[件个块条支只片包]\\s*(?:装|套|$|[【（( /])')
];

export function declaredSkuUnits(label) {
  const each = /([^【 /]+\+[^【 /]+)各(?:一|1)个/.exec(label)?.[1];
  if (each) return each.split('+').length;
  for (const pattern of countPatterns) {
    const count = pattern.exec(label)?.[1];
    if (!count) continue;
    if (/^\d+$/.test(count)) return Number(count);
    const digit = value => '〇一二三四五六七八九'.indexOf(value === '两' ? '二' : value);
    if (count.includes('十')) {
      const [tens, ones] = count.split('十');
      if (tens.length <= 1 && ones.length <= 1) return (tens ? digit(tens) : 1) * 10 + (ones ? digit(ones) : 0);
    } else if (count.length === 1) return digit(count);
  }
  const tools = label.split('+');
  if (tools.length > 1 && tools.every(name => /^\p{Script=Han}+刷$/u.test(name))) return tools.length;
  return null;
}

export function createClaimPreflight({ task, taskPath }) {
  const dir = dirname(taskPath);
  const products = new Map(task.products.map(product => [product.identity.source_key, product]));
  const cache = new Map();
  const read = file => {
    if (!cache.has(file)) cache.set(file, JSON.parse(readFileSync(file, 'utf8')));
    return cache.get(file);
  };
  const limit = Math.min(task.scope.max_recommended_sku_cost_cny ?? 100, 100);
  const liveRef = resolve(dir, nativeClaimReadbackFile);

  return run => {
    const ingest = run.effects.at(-1);
    if (task.defaults?.pdd_cost_price_basis !== 'group' || !run.task.collection_before_qualification ||
        run.task.source?.platform !== 'pdd' || ingest?.action !== 'ingest' || ingest.status !== 'verified') return null;
    const source_key = run.identity.source_key;
    const record_id = ingest.receipt.data.record_id;
    const summary = { record_id, priced_skus: 0, weighted_skus: 0, missing: [] };
    const report = existsSync(liveRef) ? read(liveRef) : null;
    const matchingRow = row => row.source_key === source_key && row.erp_collection_id === record_id;
    const live = report?.batch_id === task.batch_id ? report.rows.find(matchingRow) : null;
    if (run.qualification && !live) {
      const skus = run.qualification.sku_matrix;
      summary.priced_skus = skus?.filter(sku => sku.sellable && positive(sku.cost_cny)).length ?? null;
      summary.weighted_skus = skus?.filter(sku => positive(sku.packaged_weight_kg)).length ?? null;
      return { summary, qualification: null };
    }
    const finish = fields => ({ summary: { ...summary, missing: [{ options: null, fields }] }, qualification: null });
    if (!record_id) return finish(['erp_collection_id']);
    const current = row => Date.parse(row?.observed_at) >= Date.parse(ingest.receipt.observed_at);
    if (live && (live.erp.status !== 'verified' || !current(live))) return finish(['erp_collection_readback']);
    const refs = products.get(source_key)?.evidence_refs ?? {};
    const packRef = refs.preclaim_materials_and_packaging && resolve(dir, refs.preclaim_materials_and_packaging);
    const pack = packRef && read(packRef);
    const savedSkuRef = refs.pdd_sku_readback ? resolve(dir, refs.pdd_sku_readback)
      : pack?.previous_sku_price_readback ? resolve(dirname(packRef), pack.previous_sku_price_readback) : null;
    if (!savedSkuRef && !live) return finish(['sku_readback']);
    const sourceProof = savedSkuRef ? read(savedSkuRef) : null;
    const rows = sourceProof?.batch_id === task.batch_id && Array.isArray(sourceProof.rows) ? sourceProof.rows.filter(matchingRow) : [];
    const saved = rows.length === 1 && current(rows[0]) ? rows[0] : null;
    if (!live && !saved) {
      return finish(['sku_readback_identity_or_time']);
    }
    const skuRef = live ? liveRef : savedSkuRef;
    if (live && saved && Array.isArray(saved.skus)) {
      const exact = new Set(live.erp.skus.map(sku => optionKey(sku.options)));
      if (saved.skus.length !== exact.size || saved.skus.some(sku => !exact.has(optionKey(sku.options)))) return finish(['sku_matrix_changed']);
    }
    const erpOnly = Array.isArray(live?.pdd?.source_skus) ? erpOnlyOptionCombinations(live.erp, live.pdd) : [];
    if (!erpOnly) return finish(['sku_matrix_changed']);
    if (erpOnly.length) summary.erp_only_unavailable_options = erpOnly.map(row => row.options);
    const sourceSkus = live ? mergeSourceReadbacks({ erp: live.erp, page: live.pdd, previous: saved?.skus,
      evidenceRef: liveRef, erpOnly }) : saved.skus;
    if (!Array.isArray(sourceSkus) || !sourceSkus.length || sourceSkus.some(sku => !Array.isArray(sku.options) ||
        !sku.options.length || sku.options.some(pair => !Array.isArray(pair) || pair.length !== 2 ||
          pair.some(value => typeof value !== 'string' || !value.trim()))) ||
        new Set(sourceSkus.map(sku => optionKey(sku.options))).size !== sourceSkus.length) return finish(['sku_matrix']);

    const packages = pack?.batch_id === task.batch_id ? pack.products.find(matchingRow)?.skus ?? [] : [];
    const approvalRef = refs.authorized_sku_weight_estimates && resolve(dir, refs.authorized_sku_weight_estimates);
    const approval = approvalRef && read(approvalRef);
    const estimates = approval?.batch_id === task.batch_id ? approval.authorizations.find(matchingRow)?.accepted ?? [] : [];
    const byOptions = new Map(packages.map(sku => [optionKey(sku.options), sku.packaging]));
    const approvedWeights = new Map(estimates.map(sku => [optionKey(sku.options), sku]));
    const sku_matrix = sourceSkus.map(sku => {
      const fields = [];
      const label = sku.options.map(([, value]) => value).join(' / ');
      const active = sku.current_source_selectable === true;
      const price = sku.pdd_one_unit_group_price_cny;
      const priceVerified = sku.price_check === 'matched' && matchesErpGroupPrice(sku, price);
      if (active && priceVerified) summary.priced_skus++;
      if (typeof sku.current_source_selectable !== 'boolean') fields.push('source_availability');
      if (active && !priceVerified) fields.push('group_price');
      const recommended = active && priceVerified && price <= limit;
      const result = { source_sku_id: sku.source_sku_id ?? null,
        ...(sku.pdd_sku_id && { pdd_sku_id: sku.pdd_sku_id }),
        specs: sku.options.map(([dimension, value]) => ({ dimension, value })), sellable: active,
        cost_cny: priceVerified ? price : null, price_basis: 'group', recommended,
        unit_count: null, packaged_weight_kg: null };

      if (recommended) {
        const key = optionKey(sku.options);
        const packageReadback = byOptions.get(key);
        const estimate = approvedWeights.get(key);
        const weightRef = packageReadback?.reference && resolve(dirname(packRef), packageReadback.reference);
        const quantityRef = sku.shipment_quantity_evidence_ref &&
          resolve(dirname(savedSkuRef ?? skuRef), sku.shipment_quantity_evidence_ref);
        if (sku.quantity_conflict) {
          fields.push('shipment_quantity_conflict');
        } else if (quantityRef && Number.isSafeInteger(sku.shipment_quantity) && sku.shipment_quantity > 0 && existsSync(quantityRef)) {
          result.unit_count = sku.shipment_quantity;
          result.quantity_evidence_ref = quantityRef;
        } else if (packageReadback?.status === 'pack_count_uncertain' || /赠|多送|另送/.test(label)) {
          fields.push('shipment_quantity');
        } else {
          const count = declaredSkuUnits(label);
          result.unit_count = count ?? 1;
          if (count !== null) result.quantity_evidence_ref = skuRef;
        }

        const savedWeight = packageReadback?.status === 'verified' && positive(packageReadback.shipping_gross_kg) &&
          weightRef && existsSync(weightRef) ? packageReadback.shipping_gross_kg : null;
        const liveWeight = positive(sku.shipping_gross_kg) ? sku.shipping_gross_kg : null;
        if (sku.weight_conflict || liveWeight && savedWeight && liveWeight !== savedWeight) {
          fields.push('packed_weight_conflict');
        } else if (liveWeight || savedWeight) {
          Object.assign(result, { packaged_weight_kg: liveWeight ?? savedWeight,
            weight_estimated: false, package_evidence_ref: liveWeight ? liveRef : weightRef });
        } else if (estimate?.estimated === true && estimate.measured === false && positive(estimate.estimated_weight_kg)) {
          Object.assign(result, { packaged_weight_kg: estimate.estimated_weight_kg,
            weight_estimated: true, measured: false, label: '非实测', package_evidence_ref: approvalRef });
          const dimensions = estimate.package_dimensions_cm;
          if (Array.isArray(dimensions) && dimensions.length === 3 && dimensions.every(positive)) {
            result.package_dimensions_cm = dimensions;
          }
        } else {
          fields.push('packed_weight_kg');
        }
        if (result.packaged_weight_kg !== null) summary.weighted_skus++;
      }
      if (fields.length) summary.missing.push({ options: sku.options, fields });
      return result;
    });
    const primary = sku_matrix.find(sku => sku.recommended);
    if (!primary && !summary.missing.length) return finish(['sku_within_cost_limit']);
    if (summary.missing.length || run.qualification) return { summary, qualification: null };
    const recommended = sku_matrix.filter(sku => sku.recommended);
    const heaviest = recommended.reduce((a, b) => b.packaged_weight_kg > a.packaged_weight_kg ? b : a);
    const dimensions = recommended.every(sku => sku.package_dimensions_cm)
      ? [0, 1, 2].map(index => Math.max(...recommended.map(sku => sku.package_dimensions_cm[index])))
      : null;
    const { packaged_weight_kg: weight_kg, weight_estimated: estimated, package_evidence_ref: provenance_ref } = heaviest;
    const qualification = NativeQualificationSchema.parse({
      source_key, observed_at: new Date().toISOString(), evidence_ref: skuRef,
      sku: { label: primary.specs.map(spec => spec.value).join(' / '), unit_count: primary.unit_count,
        cost_cny: primary.cost_cny, price_basis: 'group', complete: true, conditions_verified: true },
      logistics: { weight_kg, estimated, provenance_ref,
        ...(estimated && { measured: false, label: '非实测' }),
        ...(dimensions && { dimensions_cm: dimensions, dimensions_estimated: true, dimensions_provenance_ref: approvalRef }),
        estimate_authorization: estimated ? { source_key, instruction_ref: provenance_ref, authorized_weight_kg: weight_kg } : null },
      sku_matrix
    });
    return { summary, qualification };
  };
}

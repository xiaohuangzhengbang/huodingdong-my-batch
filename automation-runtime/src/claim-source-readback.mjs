export const nativeClaimReadbackFile = 'evidence/claim-native-source-readback.json';

const positive = value => Number.isFinite(value) && value > 0;
export const claimSkuKey = options => JSON.stringify([...options].sort());
export const matchesErpGroupPrice = (row, groupPrice) => positive(groupPrice) &&
  [row.erp_imported_cny, row.erp_original_cny].includes(groupPrice);

export function erpOnlyOptionCombinations(erp, page) {
  const sources = page.source_skus;
  const sourceKeys = new Set(sources.map(row => claimSkuKey(row.options)));
  const erpKeys = new Set(erp.skus.map(row => claimSkuKey(row.options)));
  if (sourceKeys.size !== sources.length || erpKeys.size !== erp.skus.length ||
      [...sourceKeys].some(key => !erpKeys.has(key))) return null;
  const extra = erp.skus.filter(row => !sourceKeys.has(claimSkuKey(row.options)));
  if (!extra.length) return extra;
  const dimensionKeys = row => JSON.stringify(row.options.map(([dimension]) => dimension).sort());
  const combinations = new Set(sources.map(dimensionKeys));
  const options = new Set(sources.flatMap(row => row.options.map(pair => JSON.stringify(pair))));
  if (page.status !== 'visible' || combinations.size !== 1 || sources.some(row => !/^\d+$/.test(row.pdd_sku_id ?? '')) ||
      new Set(sources.map(row => row.pdd_sku_id)).size !== sources.length ||
      extra.some(row => row.source_sku_id != null || row.options.length < 2 ||
        !combinations.has(dimensionKeys(row)) || row.options.some(pair => !options.has(JSON.stringify(pair))))) return null;
  return extra;
}

function weightKg(value, unit) {
  const amount = Number(value);
  if (!positive(amount)) return null;
  if (/^(?:kg|千克|公斤)$/i.test(unit)) return amount;
  if (/^(?:g|克)$/i.test(unit)) return amount / 1000;
  return null;
}

const labelPattern = /^(?:拼单价|包裹毛重|包裹重量|包装毛重|包装重量|发货重量|实发数量|实发件数|发货数量|发货件数|每包实发)(?=\s|[:：]|[￥¥\d]|$)/;

export function readCollectedSource(bean, { sourceId, recordId }) {
  if (bean?.id !== recordId || bean.sourceInfo?.sourceId !== sourceId ||
      (bean.sourceInfo.sourcePlatformCode && bean.sourceInfo.sourcePlatformCode !== 'pdd')) {
    throw Error('Wrong ERP collection detail');
  }
  const item = bean.itemInfo;
  if (!Array.isArray(item?.model) || !item.model.length || !Array.isArray(item.tierVariation)) {
    throw Error('ERP did not return the collected SKU matrix');
  }
  const skus = item.model.map(row => {
    const options = row.tierIndex.map((index, i) => [
      item.tierVariation[i]?.name, item.tierVariation[i]?.optionList[index]?.option
    ]);
    if (options.some(pair => pair.some(value => typeof value !== 'string' || !value.trim()))) {
      throw Error('Incomplete option labels in ERP collection');
    }
    const prices = (row.priceInfo ?? []).filter(price => price.sourceCurrency === 'CNY');
    const price = prices.length === 1 ? Number(prices[0].sourceCurrentPrice) : null;
    const original = prices.length === 1 ? Number(prices[0].sourceOriginalPrice) : null;
    return { options, source_sku_id: row.sourceModelId || null, erp_imported_cny: positive(price) ? price : null,
      ...(positive(original) && { erp_original_cny: original }) };
  });
  if (new Set(skus.map(sku => claimSkuKey(sku.options))).size !== skus.length) throw Error('Duplicate option combinations in ERP collection');
  const attributes = (item.attributeList ?? []).filter(row => labelPattern.test(row.originalAttributeName ?? '')).flatMap(row =>
    (row.attributeValueList ?? []).map(value => row.originalAttributeName + '：' + value.originalValueName + (value.valueUnit ?? '')));
  return { skus, packed_weight_kg: weightKg(item.weight, item.displayWeightUnit),
    product_fields: [...attributes, ...String(item.descriptionText ?? '').split(/\r?\n/).filter(line => labelPattern.test(line.trim()))] };
}

// Runs in the source tab. Only return visible product facts, never click an order control.
export function readPddClaimPage({ sourceId }) {
  const url = new URL(location.href);
  const body = document.body?.innerText ?? '';
  const empty = status => ({ status, product_fields: [], variant_rows: [], buy_available: false });
  if (url.origin !== 'https://mobile.yangkeduo.com') return empty('wrong_source_page');
  if (url.pathname === '/psnl_verification.html' || document.title === '安全验证' || body.includes('拼多多安全验证')) return empty('verification_required');
  if (url.pathname !== '/goods.html' || url.searchParams.get('goods_id') !== sourceId) return empty('wrong_source_page');
  if (/账号.{0,20}(限制|受限)|当前限制采集/.test(body)) return empty('source_access_restricted');
  if (document.readyState === 'loading' || !body.trim()) return empty('source_not_ready');
  if (/^(?:商品已下架|该商品已售罄|商品已售罄)$/m.test(body)) return empty('sold_out');
  const label = /^(?:拼单价|包裹毛重|包裹重量|包装毛重|包装重量|发货重量|实发数量|实发件数|发货数量|发货件数|每包实发)(?=\s|[:：]|[￥¥\d]|$)/;
  const lines = value => value.split(/\n+/).map(value => value.trim()).filter(Boolean);
  const visible = element => element.getBoundingClientRect().height > 0 && getComputedStyle(element).visibility !== 'hidden';
  const masked = /前往\s*APP\s*查看价格/i.test(body);
  const buttons = [...document.querySelectorAll('button,[role="button"]')].filter(button => visible(button) &&
    !button.disabled && button.getAttribute('aria-disabled') !== 'true').map(button => button.innerText.trim().replace(/\s+/g, ' '));
  const buy = buttons.filter(label => /^(?:[￥¥]\s*\d+(?:\.\d{1,2})?\s*)?(?:发起拼单|去拼单|参与拼单)$/.test(label));
  const product_fields = lines(body).flatMap((line, index, rows) => {
    if (!label.test(line) || line.length > 100) return [];
    return /[:：]$/.test(line) || !/\d/.test(line) ? [line + ' ' + (rows[index + 1] ?? '').slice(0, 35)] : [line];
  }).slice(0, 40);
  if (!masked && buy.length === 1) {
    const price = buy[0].match(/^[￥¥]\s*(\d+(?:\.\d{1,2})?)/)?.[1];
    if (price) product_fields.push('拼单价：' + price);
  }
  const variant_rows = [...document.querySelectorAll('tr,[role="row"]')].filter(visible).flatMap(row => {
    const cells = [...row.querySelectorAll('th,td,[role="cell"]')].flatMap(cell => lines(cell.innerText));
    return cells.some(value => label.test(value)) && cells.length <= 20 && cells.every(value => value.length <= 150) ? [cells] : [];
  }).slice(0, 100);
  // This is the product payload delivered to the current signed-in goods page.
  // The plugin keeps groupPrice as the original price and may import a lower
  // display price as the current price. An unlabeled weight is not a parcel weight.
  const product = globalThis.rawData?.store?.initDataObj?.goods;
  const source_skus = !masked && String(product?.goodsID) === sourceId && Array.isArray(product.skus)
    ? product.skus.map(sku => {
      const groupPrice = /^\d+(\.\d{1,2})?$/.test(String(sku.groupPrice)) ? Number(sku.groupPrice) : null;
      return { pdd_sku_id: String(sku.skuID ?? sku.skuId ?? ''),
        options: (sku.specs ?? []).map(spec => [spec.spec_key, spec.spec_value]),
        group_price_cny: groupPrice > 0 ? groupPrice : null,
        selectable: product.isGoodsOnSale === false ? false :
          Number.isInteger(sku.quantity) && sku.quantity >= 0 ? sku.quantity > 0 : null };
    }) : null;
  return { status: masked ? 'app_price_only' : 'visible', product_fields, variant_rows, buy_available: buy.length > 0,
    source_skus };
}

function disclosedFields(lines) {
  const weights = new Set(), quantities = new Set(), prices = new Set();
  for (const line of lines) {
    const weight = /^(?:包裹毛重|包裹重量|包装毛重|包装重量|发货重量)\s*[:：]?\s*(\d+(?:\.\d+)?)\s*(kg|g|千克|公斤|克)$/i.exec(line);
    if (weight) weights.add(weightKg(weight[1], weight[2]));
    const quantity = /^(?:实发数量|实发件数|发货数量|发货件数|每包实发)\s*[:：]?\s*([1-9]\d*)\s*(?:件|块|个|条|支|只|片|套)?$/.exec(line);
    if (quantity) quantities.add(Number(quantity[1]));
    const price = /^拼单价\s*[:：]?\s*[￥¥]?\s*(\d+(?:\.\d{1,2})?)\s*元?$/.exec(line);
    if (price) prices.add(Number(price[1]));
  }
  return { weights: [...weights].filter(positive), quantities: [...quantities].filter(positive), groupPrice: prices.size === 1 ? [...prices][0] : null };
}

function sourceVariantFacts(erp, page, options) {
  const onlySku = erp.skus.length === 1;
  const labelled = (page.variant_rows ?? []).filter(row => options.length && options.every(([, value]) => row.includes(value)));
  const lines = labelled.length === 1 ? labelled[0] : onlySku ? page.product_fields ?? [] : [];
  const fields = disclosedFields(lines);
  const source = page.status === 'visible' ? page.source_skus?.find(row =>
    claimSkuKey(row.options) === claimSkuKey(options)) : null;
  const erpFields = onlySku ? disclosedFields(erp.product_fields) : { weights: [], quantities: [] };
  const unique = values => [...new Set(values.filter(positive))];
  const weights = unique([...fields.weights, ...erpFields.weights, onlySku ? erp.packed_weight_kg : null]);
  const quantities = unique([...fields.quantities, ...erpFields.quantities]);
  const active = page.status === 'sold_out' || lines.some(line => /^(?:已售罄|无货|不可选)$/.test(line)) ? false
    : source?.selectable ?? (lines.some(line => /^(?:有货|可选|可购买)$/.test(line)) ||
        (onlySku && page.buy_available) ? true : null);
  return { active, group_price: page.status === 'visible' ? source?.group_price_cny ?? fields.groupPrice : null,
    pdd_sku_id: source?.pdd_sku_id ?? null,
    weight: weights.length === 1 ? weights[0] : null, weight_conflict: weights.length > 1,
    quantity: quantities.length === 1 ? quantities[0] : null, quantity_conflict: quantities.length > 1 };
}

export function mergeSourceReadbacks({ erp, page, previous = [], evidenceRef, erpOnly = [] }) {
  const byOptions = new Map(previous.map(row => [claimSkuKey(row.options), row]));
  const absent = new Set(erpOnly.map(row => claimSkuKey(row.options)));
  return erp.skus.map(row => {
    if (absent.has(claimSkuKey(row.options))) return { ...row, current_source_selectable: false,
      price_check: 'erp_combination_missing_from_source', pdd_one_unit_group_price_cny: null };
    const saved = byOptions.get(claimSkuKey(row.options));
    const facts = sourceVariantFacts(erp, page, row.options);
    const current_source_selectable = facts.active ?? saved?.current_source_selectable ?? null;
    const groupPrice = facts.group_price ?? (saved?.price_check === 'matched' ? saved.pdd_one_unit_group_price_cny : null);
    const price_check = current_source_selectable === false ? 'currently_unselectable'
      : positive(groupPrice) ? matchesErpGroupPrice(row, groupPrice)
        ? 'matched' : 'source_price_mismatch' : 'price_unverified';
    return { ...row, current_source_selectable, price_check, pdd_one_unit_group_price_cny: groupPrice,
      ...(facts.pdd_sku_id && { pdd_sku_id: facts.pdd_sku_id }),
      shipping_gross_kg: facts.weight, weight_conflict: facts.weight_conflict,
      shipment_quantity: facts.quantity ?? saved?.shipment_quantity ?? null,
      shipment_quantity_evidence_ref: facts.quantity ? evidenceRef : saved?.shipment_quantity_evidence_ref,
      quantity_conflict: facts.quantity_conflict };
  });
}

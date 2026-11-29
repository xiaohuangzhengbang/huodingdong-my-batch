import test from 'node:test';
import assert from 'node:assert/strict';
import { readCollectedSource, mergeSourceReadbacks } from '../src/claim-source-readback.mjs';
import { declaredSkuUnits } from '../src/batch-inputs.mjs';
import { directDomainRule } from '../src/domestic-route.mjs';

const first = [['款式', '1个装']];
const promo = [['款式', '5个装（多送一个）']];

function collection(options = [first, promo]) {
  return readCollectedSource({ id: '1156554503768481792', sourceInfo: { sourceId: '996563474112', sourcePlatformCode: 'pdd' },
    itemInfo: { weight: '200', displayWeightUnit: 'G', tierVariation: [{ name: '款式',
      optionList: options.map(([[, option]]) => ({ option })) }], model: options.map((_, index) => ({
      tierIndex: [index], sourceModelId: `sku-${index}`, priceInfo: [{ sourceCurrency: 'CNY', sourceCurrentPrice: index ? 8.85 : 2.85 }]
    })) } }, { recordId: '1156554503768481792', sourceId: '996563474112' });
}

test('source capture attaches a displayed offer, shipped count, and package weight to its exact SKU', () => {
  const rows = mergeSourceReadbacks({ erp: collection(), page: { status: 'visible', product_fields: ['包裹重量：200g'],
    variant_rows: [['1个装', '拼单价：2.85元', '可选'],
      ['5个装（多送一个）', '有货', '拼单价：8.85元', '实发数量：6块', '包裹毛重：250g']] }, previous: [], evidenceRef: '/live.json' });
  assert.equal(rows[0].price_check, 'matched');
  assert.equal(rows[0].shipping_gross_kg, null, 'product-level weight cannot populate a multi-SKU row');
  assert.deepEqual(rows[1].options, promo);
  assert.equal(rows[1].price_check, 'matched');
  assert.equal(rows[1].shipment_quantity, 6);
  assert.equal(rows[1].shipment_quantity_evidence_ref, '/live.json');
  assert.equal(rows[1].shipping_gross_kg, 0.25);
});

test('a masked price preserves comparable saved evidence; an ERP amount cannot stand in for a missing group price', () => {
  const previous = [{ options: first, price_check: 'matched', current_source_selectable: true, pdd_one_unit_group_price_cny: 2.85 }];
  const erp = collection();
  const page = { status: 'app_price_only', product_fields: ['首件¥8.85'], variant_rows: [] };
  let rows = mergeSourceReadbacks({ erp, page, previous, evidenceRef: '/live.json' });
  assert.equal(rows[0].price_check, 'matched');
  assert.equal(rows[1].pdd_one_unit_group_price_cny, null);
  assert.equal(rows[1].shipment_quantity, null);
  erp.skus[0].erp_imported_cny = 3.85;
  rows = mergeSourceReadbacks({ erp, page, previous, evidenceRef: '/live.json' });
  assert.equal(rows[0].price_check, 'source_price_mismatch');
});

test('matches the unit group price to the original ERP amount and preserves the discounted current amount', () => {
  const erp = collection();
  Object.assign(erp.skus[0], { erp_imported_cny: 2.85, erp_original_cny: 4.9 });
  const page = { status: 'visible', product_fields: [], variant_rows: [],
    source_skus: [{ options: first, group_price_cny: 4.9, selectable: true, pdd_sku_id: '701' },
      { options: promo, group_price_cny: 8.85, selectable: false, pdd_sku_id: '702' }] };
  const [available, soldOut] = mergeSourceReadbacks({ erp, page });
  assert.equal(available.pdd_one_unit_group_price_cny, 4.9);
  assert.equal(available.erp_imported_cny, 2.85);
  assert.equal(available.price_check, 'matched');
  assert.equal(available.pdd_sku_id, '701');
  assert.equal(soldOut.price_check, 'currently_unselectable');
  assert.equal(available.shipping_gross_kg, null);
});

test('uses the stated pack quantity without dividing the price of the purchased SKU', () => {
  assert.equal(declaredSkuUnits('促销【拍一发2】升级款2个装'), 2);
  assert.equal(declaredSkuUnits('拍二发三【实惠装】到手三只'), 3);
  assert.equal(declaredSkuUnits('清洁软胶 / 20包装【开袋即用】'), 20);
  assert.equal(declaredSkuUnits('黑色+蓝色各一个'), 2);
  assert.equal(declaredSkuUnits('轮胎刷+缝隙刷'), 2);
  assert.equal(declaredSkuUnits('三件套'), 3);
  assert.equal(declaredSkuUnits('黑+黄9770B'), null);
});

test('a single exact SKU may use the original record package weight and conflicting values are surfaced', () => {
  const erp = collection([first]);
  const previous = [{ options: first, price_check: 'matched', current_source_selectable: true, pdd_one_unit_group_price_cny: 2.85 }];
  const page = { status: 'visible', product_fields: [], variant_rows: [] };
  assert.equal(mergeSourceReadbacks({ erp, page, previous })[0].shipping_gross_kg, 0.2);
  page.product_fields.push('包裹重量：230g');
  const [sku] = mergeSourceReadbacks({ erp, page, previous });
  assert.equal(sku.shipping_gross_kg, null);
  assert.equal(sku.weight_conflict, true);
});

test('an idle source may use a live DIRECT rule only before any other possible match', () => {
  const direct = { type: 'DomainSuffix', payload: 'yangkeduo.com', proxy: 'DIRECT' };
  const unrelated = { type: 'DomainSuffix', payload: 'huodingdong.com', proxy: 'DIRECT' };
  assert.equal(directDomainRule([unrelated, direct], 'mobile.yangkeduo.com'), true);
  assert.equal(directDomainRule([{ type: 'Domain', payload: 'mobile.yangkeduo.com', proxy: 'Proxy' }, direct], 'mobile.yangkeduo.com'), false);
  assert.equal(directDomainRule([{ type: 'RuleSet', payload: 'unknown', proxy: 'Proxy' }, direct], 'mobile.yangkeduo.com'), false);
});

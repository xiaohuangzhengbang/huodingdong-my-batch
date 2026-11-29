import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { readDraftDetailEvidence } from './engine.mjs';

export function readVariantEditor() {
  const stack = [document.querySelector('#app')?._vnode], seen = new Set(), editors = [];
  while (stack.length && seen.size < 3500) {
    const node = stack.pop();
    if (!node || typeof node !== 'object' || seen.has(node)) continue;
    seen.add(node);
    const component = node.component;
    if (component) {
      if ((component.type.name ?? component.type.__name) === 'MultipleItem') editors.push(component.props);
      stack.push(component.subTree);
    }
    if (Array.isArray(node.children)) stack.push(...node.children);
    if (node.suspense?.activeBranch) stack.push(node.suspense.activeBranch);
  }
  if (editors.length !== 1) throw Error('Expected exactly one live SKU editor');
  const { skuInfo, modelInfo } = editors[0];
  return {
    groups: skuInfo.map(group => ({ name: group.name, options: group.optionList.map(option => option.option) })),
    model: modelInfo.map(row => ({ id: row.sourceModelId, on: String(row.modelStatus) === '1', tier: row.tierIndex,
      price: row.priceInfo?.[0]?.originalPrice, stock: row.stockInfo?.[0]?.currentStock,
      warehouse: row.stockInfo?.[0]?.stockLocationId }))
  };
}

export async function saveVariantCheck({ api, call, pageId, evidenceDir, proof }) {
  const { source_key, draft_id, before, after } = proof;
  const same = (a,b) => JSON.stringify(a) === JSON.stringify(b);
  if (before.groups.length !== 2 || after.groups.length !== 2 || !same(before.groups[1], after.groups[1]) ||
      before.groups[0].options.length !== 2 || after.groups[0].options.length !== 1 ||
      before.groups[0].options[0] !== after.groups[0].options[0] || before.groups[0].name !== after.groups[0].name ||
      !same(before.model.filter(row => row.tier[0] === 0), after.model) ||
      !same(before.model.filter(row => row.on), after.model.filter(row => row.on))) {
    throw Error('Variant test changed another field or an enabled SKU');
  }
  const runner = api.helpers.createCheckedRunner(call);
  const live = api.helpers.toolValue(await runner.step('mcp__chrome_devtools__evaluate_script', { pageId,
    function: '() => { if(new URL(location.href).searchParams.get("id")!==' + JSON.stringify(draft_id) +
      ')throw Error("Draft changed");return (' + readVariantEditor.toString() + ')();}' }));
  if (!same(live, after)) throw Error('Current unsaved SKU selection differs from tested values');
  const requests = async () => (await runner.step('mcp__chrome_devtools__list_network_requests', {
    pageId, resourceTypes: ['xhr', 'fetch']
  })).content.flatMap(block => (block.text ?? '').split('\n'));
  const id = line => Number(/reqid=(\d+)/.exec(line)?.[1]);
  const floor = Math.max(0, ...(await requests()).map(id).filter(Number.isFinite));
  const intent = resolve(evidenceDir, 'variant-check-save-intent.json');
  writeFileSync(intent, JSON.stringify({ source_key, draft_id, started_at: new Date().toISOString(), after }), { flag: 'wx' });
  await api.controls.clickText(runner, { pageId, text: '保存修改', root: 'main' });
  let update, detail;
  for (let i = 0; i < 15 && !detail; i++) {
    const rows = await requests();
    update = rows.findLast(line => line.includes('/api/product/draft/update') && line.endsWith('[200]') && id(line) > floor);
    detail = update && rows.findLast(line => line.includes('/api/product/draft/getDetail?id=' + draft_id + '&') &&
      line.endsWith('[200]') && id(line) > id(update));
    if (!detail) await delay(150);
  }
  if (!detail) throw Error('Fresh save and detail requests unavailable; reconcile the existing attempt');
  const capture = async (line, name) => {
    const ref = resolve(evidenceDir, name + '-' + Date.now() + '.network-response');
    await runner.step('mcp__chrome_devtools__get_network_request', { pageId, reqid: id(line), responseFilePath: ref });
    return ref;
  };
  const save_ref = await capture(update, 'variant-check-save');
  const ack = JSON.parse(readFileSync(save_ref));
  if (ack.type !== 'SUCCESS' || String(ack.code) !== '200') throw Error('ERP did not confirm variant save');
  const evidence_ref = await capture(detail, 'variant-check-detail');
  const observed_at = new Date().toISOString();
  const result = readDraftDetailEvidence({ source_key, draft_id, evidence_ref, observed_at });
  const saved = result.projection;
  if (!same(saved.option_groups.map(group => ({name:group.name,options:group.options.map(option=>option.label)})), after.groups) ||
      !same(saved.sku_mapping.map(row => ({id:row.source_sku_id,on:row.enabled,tier:row.tier_index,price:row.price_myr,
        stock:row.stock,warehouse:row.stock_location_id})), after.model)) throw Error('Saved variant association differs from the unsaved test');
  return { status: 'verified', source_key, draft_id, observed_at, evidence_ref, save_ref };
}

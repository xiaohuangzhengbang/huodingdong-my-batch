const malayColors = new Map(Object.entries({
  绿色: 'Hijau', 绿: 'Hijau', 浅蓝: 'Biru Muda', 浅蓝色: 'Biru Muda',
  蓝色: 'Biru', 蓝: 'Biru', 深蓝色: 'Biru Tua', 深蓝: 'Biru Tua', 咖色: 'Coklat', 棕色: 'Coklat',
  黄色: 'Kuning', 黄: 'Kuning', 黑色: 'Hitam', 黑: 'Hitam', 白色: 'Putih', 白: 'Putih',
  灰色: 'Kelabu', 灰: 'Kelabu', 红色: 'Merah', 红: 'Merah', 粉色: 'Merah Jambu', 橙色: 'Jingga', 紫色: 'Ungu'
}));
const optionKey = (dimension, value) => JSON.stringify([dimension, value]);
const normalizedLabel = value => value.normalize('NFKC').trim().replace(/\s+/g, ' ').toLowerCase();

function planOptionLabels(item, bindings, reviewed = []) {
  if (!Array.isArray(reviewed)) throw Error('Reviewed SKU option labels must be an array');
  const overrides = new Map();
  for (const { dimension, source_value, label } of reviewed) {
    if (![dimension, source_value, label].every(value => typeof value === 'string' && value.trim()) ||
        label.trim().length > 50 || overrides.has(optionKey(dimension, source_value))) {
      throw Error('Invalid or duplicate reviewed SKU option label');
    }
    overrides.set(optionKey(dimension, source_value), label.trim());
  }
  const groups = item.tierVariation ?? [];
  const changes = [];
  const labels = groups.map((group, tier) => {
    const original = new Map();
    for (const { model, specs } of bindings) {
      const index = model.tierIndex?.[tier], spec = specs[tier];
      if (!group.optionList[index] || group.name !== spec?.dimension) continue;
      if (original.has(index) && original.get(index) !== spec.value) throw Error('SKU option mapping differs within its source tier');
      original.set(index, spec.value);
    }
    const values = group.optionList.map((option, index) => original.get(index) ?? option.option);
    // Preserve the distinguishing colour before ERP translates and truncates option text.
    const parts = values.map(value => /^(.{10,}[-—：:|丨])\s*([^—：:|丨-]+)$/u.exec(value));
    const colors = parts.map(part => malayColors.get(part?.[2].trim()));
    const stripPrefix = parts.length > 1 && parts.every(part => part && part[1] === parts[0][1]) &&
      colors.every(Boolean) && new Set(colors).size === values.length;
    const desired = values.map((value, index) => {
      const key = optionKey(group.name, value), current = group.optionList[index].option;
      const override = overrides.get(key);
      if (override) overrides.delete(key);
      return { current, value, label: override ?? (stripPrefix ? colors[index] : current) };
    });
    if (desired.some(option => option.label !== option.current) &&
        new Set(desired.map(option => normalizedLabel(option.label))).size !== desired.length) {
      throw Error('Duplicate storefront labels in one SKU option group: ' + group.name);
    }
    for (const [index, { current, value, label }] of desired.entries()) {
      if (label === current) continue;
      if (current !== value) throw Error('Draft SKU option no longer matches the qualified source: ' + current);
      changes.push({ tier, index, current, label });
    }
    return desired.map(option => option.label);
  });
  if (overrides.size) throw Error('Reviewed SKU option does not exist in the qualified draft');
  return { labels, changes };
}

export function nativeDraftPreparation(content, raw) {
  const item = raw.bean?.itemInfo;
  if (raw.bean?.id !== content.draft_id || !Array.isArray(item?.model)) throw Error('Draft identity changed');
  const expected = content.source_skus;
  const enabled = item.model.filter(row => String(row.modelStatus) === '1');
  if (!expected?.some(row => row.recommended) || new Set(item.model.map(row => row.sourceModelId)).size !== item.model.length) {
    throw Error('Draft SKU coverage differs from approved source variants');
  }
  const requestedImages = new Map((content.sku_images ?? []).map(row => [row.source_sku_id, row.source_url]));
  const approvedImages = new Set([...(content.source_images ?? []), ...(content.sku_images ?? [])].map(row => row.source_url));
  const imageTargets = new Map();
  const unavailable = [];
  const bindings = [];
  const skuMapping = expected.flatMap(row => {
    const sourceValues = row.specs.map(spec => spec.value.trim());
    const matching = item.model.filter(model => {
      if (row.source_sku_id) return model.sourceModelId === row.source_sku_id;
      if (Array.isArray(model.tierIndex) && Array.isArray(item.tierVariation)) {
        if (model.tierIndex.length !== row.specs.length || !model.tierIndex.every((index, tier) =>
          item.tierVariation[tier]?.name === row.specs[tier].dimension &&
          item.tierVariation[tier].optionList?.[index])) return false;
        const savedValues = model.tierIndex.map((index, tier) => item.tierVariation[tier].optionList[index].option);
        // After a native rename, ERP retains the original SKU name beside the current storefront name.
        return savedValues.every((value, tier) => value === row.specs[tier].value) ||
          model.sourceModelName === sourceValues.join(',');
      }
      return model.modelName?.trim() === sourceValues.join(' / ');
    });
    if (!row.recommended && !matching.length) return [];
    if (matching.length !== 1 || typeof matching[0].sourceModelId !== 'string' ||
        !matching[0].sourceModelId.trim() || !matching[0].modelName) {
      throw Error('Draft SKU coverage differs from approved source variants');
    }
    const model = matching[0], source_sku_id = model.sourceModelId;
    bindings.push({ model, specs: row.specs });
    if (!row.recommended) {
      unavailable.push({ model, specs: row.specs });
      return [];
    }
    if (String(model.modelStatus) !== '1') throw Error('A sellable SKU is disabled in the draft: ' + source_sku_id);
    const price = model.priceInfo?.find(price => price.currency === 'MYR');
    const sourcePrice = price?.sourceOriginalPrice ?? price?.sourceCurrentPrice;
    if (row.cost_cny != null && (price?.sourceCurrency !== 'CNY' || Number(sourcePrice) !== row.cost_cny)) {
      throw Error('Draft source cost differs from the verified group price for ' + source_sku_id);
    }
    if (content.sku_images) {
      const index = model.tierIndex?.[0], option = item.tierVariation?.[0]?.optionList[index];
      const current = option?.image?.imageUrl ?? null;
      const desired = requestedImages.get(source_sku_id) ?? requestedImages.get(row.pdd_sku_id) ?? current;
      if (!option || !approvedImages.has(desired)) throw Error('Reviewed SKU image is missing for ' + source_sku_id);
      const target = imageTargets.get(index);
      if (target && target.url !== desired) throw Error('SKU images conflict for one shared option: ' + option.option);
      imageTargets.set(index, { index, label: option.option, url: desired, current, changed: current !== desired });
    }
    return [{ source_sku_id, label: model.modelName,
      display_label: sourceValues.join(','), cost_cny: row.cost_cny }];
  });
  const enabledUnavailable = unavailable.filter(({ model }) => String(model.modelStatus) === '1');
  if (new Set(skuMapping.map(row => row.source_sku_id)).size + enabledUnavailable.length !== enabled.length) {
    throw Error('Draft SKU coverage is ambiguous');
  }
  const options = planOptionLabels(item, bindings, content.sku_option_labels);
  const labelsFor = model => model.tierIndex?.map((index, tier) => options.labels[tier]?.[index]);
  for (const sku of skuMapping) {
    const { model } = bindings.find(row => row.model.sourceModelId === sku.source_sku_id);
    const labels = labelsFor(model);
    if (!labels?.length || labels.some(label => !label)) continue;
    const renamed = model.tierIndex.some((index, tier) =>
      options.changes.some(change => change.tier === tier && change.index === index));
    sku.display_label = labels.join(',');
    if (renamed) sku.label = sku.display_label;
  }
  const previous = ['packageLength', 'packageWidth', 'packageHeight'].map(key => Number(item.dimension?.[key]));
  const weight_kg = content.logistics?.weight_kg;
  const dimensions_cm = content.logistics?.dimensions_cm ?? previous;
  if (!Number.isFinite(weight_kg) || weight_kg <= 0 || dimensions_cm.length !== 3 ||
      dimensions_cm.some(value => !Number.isFinite(value) || value <= 0)) throw Error('Verified packaging dimensions and weight are required');
  const toDisable = (options.changes.length ? unavailable : enabledUnavailable).map(({ model, specs }) => {
    const labels = labelsFor(model);
    return labels?.length && labels.every(Boolean) ? labels : specs.map(spec => spec.value.trim());
  });
  return { skuMapping, unavailable: toDisable, optionChanges: options.changes,
    imageTargets: [...imageTargets.values()], logistics: { weight_kg, dimensions_cm },
    needsLogisticsSave: Number(item.weight) !== weight_kg || dimensions_cm.some((value, index) => value !== previous[index]) };
}

export async function fillDraftSkuOptions({ api, runner, pageId, draftId, changes }) {
  if (!changes.length) return;
  const fields = changes.map(({ tier, index, label, current }) => ({
    selector: '#productSale .t-form-item__tierList_' + tier + '_optionList_' + index + '_option input[placeholder="规格选项"]',
    value: label, current
  }));
  const verify = ({ draftId, fields }) => new URL(location.href).searchParams.get('id') === draftId &&
    fields.every(({ selector, current }) => {
      const inputs = [...document.querySelectorAll(selector)].filter(input => input.getBoundingClientRect().height > 0);
      return inputs.length === 1 && inputs[0].value === current;
    });
  const result = await runner.step('mcp__chrome_devtools__evaluate_script', { pageId,
    function: '() => (' + verify.toString() + ')(' + JSON.stringify({ draftId, fields }) + ')', waitForStableDom: false });
  if (api.helpers.toolValue(result) !== true) throw Error('Current SKU option inputs differ from the draft baseline');
  await api.controls.fillFieldsDom(runner, { pageId, fields });
}

export async function disableUnavailableSkus({ api, runner, pageId, draftId, unavailable }) {
  if (!unavailable.length) return;
  const action = async ({ draftId, unavailable }) => {
    if (new URL(location.href).searchParams.get('id') !== draftId) throw Error('Wrong draft for SKU availability');
    for (const labels of unavailable) {
      const rows = [...document.querySelectorAll('#productSale .sku-table tbody tr')].filter(row =>
        row.getBoundingClientRect().height > 0 && labels.every((label, i) => row.cells[i + 1]?.innerText.trim() === label));
      const row = rows[0], toggle = row?.querySelector('.t-switch');
      if (rows.length !== 1 || !toggle) {
        throw Error('Exact unavailable SKU switch missing');
      }
      if (!toggle.classList.contains('t-is-checked')) continue;
      if (toggle.disabled) throw Error('Unavailable SKU switch cannot be turned off');
      toggle.click();
      for (let i = 0; i < 20 && row.querySelector('.t-is-checked'); i++) await new Promise(resolve => setTimeout(resolve, 75));
      if (row.querySelector('.t-switch.t-is-checked')) throw Error('Unavailable SKU switch stayed enabled');
    }
    return true;
  };
  const result = await runner.step('mcp__chrome_devtools__evaluate_script', { pageId,
    function: '() => (' + action.toString() + ')(' + JSON.stringify({ draftId, unavailable }) + ')', waitForStableDom: false });
  if (api.helpers.toolValue(result) !== true) throw Error('Disabled SKU readback unavailable');
}

export async function bindNativeSkuImage({ api, runner, pageId, target }) {
  const hover = async (kind) => {
    const label = 'HDD-SKU-' + target.index + '-' + kind;
    const mark = ({ index, option, kind, label }) => {
      const card = [...document.querySelectorAll('#productSale .sku-image-pane .g-image-item')]
        .filter(node => node.getBoundingClientRect().height > 0)[index];
      if (card?.querySelector('.g-image-name')?.innerText.trim() !== option) throw Error('SKU image option identity changed');
      const control = card.querySelector(kind === 'photo' ? '.g-image-self img' :
        'button:has(svg.t-icon-rollback), .g-add-image--default');
      if (!control || control.disabled) throw Error('Native SKU image control unavailable');
      control.scrollIntoView({ block: 'center' });
      if (control.classList.contains('g-add-image--default')) control.setAttribute('role', 'button');
      control.setAttribute('aria-label', label);
      return true;
    };
    await runner.step('mcp__chrome_devtools__evaluate_script', { pageId,
      function: '() => (' + mark.toString() + ')(' + JSON.stringify({ index: target.index, option: target.label, kind, label }) + ')',
      waitForStableDom: false });
    const snapshot = await runner.step('mcp__chrome_devtools__take_snapshot', { pageId });
    const matches = snapshot.content.flatMap(block => (block.text ?? '').split('\n')).filter(line =>
      line.includes('"' + label + '"')).map(line => /^\s*uid=(\S+)\s+(?:button|image)\s/.exec(line)).filter(Boolean);
    if (matches.length !== 1) throw Error('Native SKU image target not visible: ' + kind);
    await runner.step('mcp__chrome_devtools__hover', { pageId, uid: matches[0][1] });
  };
  if (target.current) await hover('photo');
  await hover('replace');
  const result = await runner.step('mcp__chrome_devtools__evaluate_script', {
    pageId, function: '() => (' + bindSkuOption.toString() + ')(' + JSON.stringify(target) + ')', waitForStableDom: false
  });
  if (api.helpers.toolValue(result)?.url !== target.url) throw Error('Native SKU photo readback differs');
}

async function bindSkuOption({ index, label, url }) {
  const visible = el => el?.getBoundingClientRect().height > 0;
  const wait = async (get, message) => {
    for (let attempt = 0; attempt < 70; attempt++) {
      const value = get();
      if (value) return value;
      await new Promise(resolve => setTimeout(resolve, 100));
    }
    throw Error(message);
  };
  const selectCard = () => {
    const card = [...document.querySelectorAll('#productSale .sku-image-pane .g-image-item')].filter(visible)[index];
    if (!card || card.querySelector('.g-image-name')?.innerText.trim() !== label) throw Error('SKU image option identity changed');
    return card;
  };
  const picture = () => selectCard().querySelector('.g-image-self img');
  let uploadDialog;
  if (picture()?.getAttribute('src') !== url) {
    const button = (root, text) => [...root.querySelectorAll('button')]
      .find(el => visible(el) && !el.disabled && el.innerText.trim() === text);
    (await wait(() => button(document, '使用网络图片'), 'Native SKU network-image option missing')).click();
    const input = await wait(() => [...document.querySelectorAll('.t-dialog textarea')]
      .find(el => visible(el) && el.placeholder.includes('请输入图片链接')), 'Native SKU network-image input missing');
    const dialog = input.closest('.t-dialog');
    uploadDialog = dialog;
    const box = [...dialog.querySelectorAll('label')].find(node => node.innerText.includes('保存图片到图片空间'))
      ?.querySelector('input[type=checkbox]');
    if (!box) throw Error('Native SKU image-space control missing');
    if (box.checked) box.closest('label').click();
    const confirm = button(dialog, '确定') ?? button(dialog, '确认');
    if (box.checked || !confirm) throw Error('Native SKU photo confirmation unavailable');
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(input, url);
    input.dispatchEvent(new Event('input', { bubbles: true }));
    input.dispatchEvent(new Event('change', { bubbles: true }));
    confirm.click();
  }
  await wait(() => {
    const image = picture();
    return image?.getAttribute('src') === url && image.naturalWidth > 0 && !visible(uploadDialog);
  }, 'Native SKU photo or upload dialog did not settle');
  return { url };
}

async function configureStock({ bulk, runner, pageId, draftId }) {
  await bulk.prepareStock(runner, { pageId, draftId });
  const snapshot = await runner.step('mcp__chrome_devtools__take_snapshot', { pageId });
  const tree = snapshot.content.flatMap(block => (block.text ?? '').split('\n'));
  const label = tree.findIndex(line => /radio "统一将库存设置为：" checked/.test(line));
  const field = label < 0 ? null : tree.slice(label + 1, label + 5)
    .map(line => /^\s*uid=(\S+) textbox(?: value="[^"]*")?\s*$/.exec(line)).find(Boolean);
  if (!field) throw Error('Native warehouse stock input unavailable');
  await bulk.fillAndConfirmStock(runner, { pageId, draftId, stockInputUid: field[1] });
}

export async function priceNativeDraft({ api, runner, pageId, draftId, skuMapping }) {
  const bulk = api.createListingBulkHelpers();
  await configureStock({ bulk, runner, pageId, draftId });
  return bulk.applyMyPriceTemplate(runner, { pageId, draftId, skuMapping });
}

export async function fillDraftLogistics({ api, runner, pageId, logistics }) {
  const { weight_kg, dimensions_cm } = logistics;
  const names = ['包裹重量', '长', '宽', '高'];
  const fields = names.map((label, index) => ({
    selector: '#productLogistics input[placeholder="' + label + '"]',
    value: String([weight_kg, ...dimensions_cm][index]), numeric: true
  }));
  const ready = async selectors => {
    for (let attempt = 0; attempt < 60; attempt++) {
      const blocking = [...document.querySelectorAll('.t-loading__fullscreen.t-loading__overlay')].some(node =>
        node.getBoundingClientRect().height > 0 && getComputedStyle(node).visibility !== 'hidden');
      if (!blocking && selectors.every(selector => {
        const input = document.querySelector(selector);
        return input && !input.disabled && !input.readOnly && input.getBoundingClientRect().height > 0;
      })) return true;
      await new Promise(resolve => setTimeout(resolve, 100));
    }
    throw Error('Draft loading overlay still blocks the package fields');
  };
  await runner.step('mcp__chrome_devtools__evaluate_script', { pageId,
    function: '() => (' + ready.toString() + ')(' + JSON.stringify(fields.map(field => field.selector)) + ')', waitForStableDom: false });
  const controls = (await runner.step('mcp__chrome_devtools__take_snapshot', { pageId })).content
    .flatMap(block => (block.text ?? '').split('\n'));
  for (const [index, field] of fields.entries()) {
    const matching = controls.map(line => new RegExp('^\\s*uid=(\\S+) textbox "' + names[index] + '"(?:\\s|$)').exec(line)).filter(Boolean);
    if (matching.length !== 1) throw Error('Native logistics field unavailable: ' + names[index]);
    field.uid = matching[0][1];
    field.inputMode = 'native';
  }
  await api.controls.fillFieldsObserved(runner, { pageId, fields });
}

// Prepare the recovered one-SKU draft using the same ERP controls as the listing executor.
export async function prepareRecoveredDraft({ api, call, stages, pageId, content, raw, previous }) {
  const runner = api.helpers.createCheckedRunner(call);
  const bulk = api.createListingBulkHelpers();
  const select = (fn, args) => runner.step('mcp__chrome_devtools__evaluate_script', {
    pageId, function: '() => (' + fn.toString() + ')(' + JSON.stringify(args) + ')'
  }).then(api.helpers.toolValue);
  const item = raw.bean.itemInfo;
  const sku = item.model[0];
  if (raw.bean.id !== content.draft_id || item.model.length !== 1 ||
      sku.sourceModelId !== previous.sku_id || String(sku.modelStatus) !== '1') {
    throw Error('Recovered draft SKU identity changed');
  }
  await fillDraftLogistics({ api, runner, pageId, logistics: previous.logistics });
  const applied = await previous.applyContent({ api, call, stages, pageId, content, detail: {
    country: 'MY', store: 'AutoRide.-MY', logistics: previous.logistics,
    sku_mapping: [{ enabled: true, label: sku.modelName }]
  } });
  if (applied.edit.status !== 'completed') throw Error('Draft content was not applied');

  const url = content.source_images[0].source_url;
  const photo = await select(({ url }) => {
    const cards = [...document.querySelectorAll('#productSale .sku-image-pane .g-image-item')];
    if (cards.length !== 1) throw Error('Expected one SKU image card');
    const card = cards[0];
    if (card.querySelector('.g-image-self img')?.getAttribute('src') === url) return 'bound';
    const plus = card.querySelector('.g-add-image--default');
    if (!plus) throw Error('Unexpected existing SKU photo');
    plus.scrollIntoView({ block: 'center' });
    plus.setAttribute('aria-label', 'Recovered SKU image upload');
    plus.setAttribute('role', 'button');
    return 'blank';
  }, { url });
  if (photo === 'blank') {
    const snapshot = await runner.step('mcp__chrome_devtools__take_snapshot', { pageId });
    const button = snapshot.content.flatMap(block => (block.text ?? '').split('\n'))
      .map(line => /^\s*uid=(\S+) button "Recovered SKU image upload"/.exec(line)).filter(Boolean);
    if (button.length !== 1) throw Error('Native SKU photo upload control unavailable');
    await runner.step('mcp__chrome_devtools__click', { pageId, uid: button[0][1] });
    await select(async url => {
      const wait = async fn => {
        for (let i = 0; i < 50; i++) {
          const node = fn();
          if (node) return node;
          await new Promise(resolve => setTimeout(resolve, 100));
        }
        throw Error('Native SKU image control did not settle');
      };
      const button = (node, text) => [...node.querySelectorAll('button')].find(el =>
        el.getBoundingClientRect().height && el.innerText.trim() === text);
      (await wait(() => button(document, '使用网络图片'))).click();
      const input = await wait(() => [...document.querySelectorAll('.t-dialog textarea')].find(el =>
        el.getBoundingClientRect().height && el.placeholder.includes('请输入图片链接')));
      const dialog = input.closest('.t-dialog');
      const box = dialog.querySelector('input[type=checkbox]');
      if (!box) throw Error('Image space checkbox missing');
      if (box.checked) box.closest('label').click();
      if (box.checked) throw Error('Image space checkbox still enabled');
      Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(input, url);
      input.dispatchEvent(new Event('input', { bubbles: true }));
      input.dispatchEvent(new Event('change', { bubbles: true }));
      button(dialog, '确定').click();
      await wait(() => {
        const img = document.querySelector('#productSale .sku-image-pane .g-image-self img');
        return img?.getAttribute('src') === url && img.naturalWidth > 0;
      });
      return true;
    }, url);
  }

  const warehouse = sku.stockInfo?.some(row => row.stockLocationId && Number(row.currentStock) === 1000)
    ? await bulk.readConfiguration(runner, { pageId, draftId: content.draft_id }) : null;
  if (!warehouse?.warehouse_rows?.some(row => row.name === '鑫标' && row.management === '手动管理' && row.stock === 1000)) {
    await configureStock({ bulk, runner, pageId, draftId: content.draft_id });
  }
  return bulk.applyMyPriceTemplate(runner, { pageId, draftId: content.draft_id,
    skuMapping: [{ source_sku_id: sku.sourceModelId, label: sku.modelName }] });
}

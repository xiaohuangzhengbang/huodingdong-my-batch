// Apply an exact approved image set. The caller owns persistence
// and must verify the saved response before reporting a successful edit.
export async function applyDraftContent({ api, call, stages, pageId, content, detail }) {
  const images = content.source_images.map(image => image.source_url);
  if (content.first_image_translation_required) throw Error('Reviewed translated cover binding required');
  const plan = {
    source_key: content.source_key, draft_id: content.draft_id, country: detail.country,
    store: detail.store, multi_country: false, title: content.title,
    paragraphs: content.paragraphs, main_images: images, description_images: images,
    logistics: detail.logistics, enabled_sku_labels: detail.sku_mapping.filter(row => row.enabled).map(row => row.label)
  };
  stages.validateEditPlan(plan);
  const runner = api.helpers.createCheckedRunner(call);
  const galleryState = api.helpers.toolValue(await runner.step('mcp__chrome_devtools__evaluate_script', {
    pageId, function: '() => [...document.querySelectorAll("#productImage .g-image-item .g-image-self img")].map(img => img.getAttribute("src"))'
  }));
  if (Array.isArray(galleryState) && images.some(url => !galleryState.includes(url))) {
    await runner.step('mcp__chrome_devtools__evaluate_script', {
      pageId, function: '() => { const control = [...document.querySelectorAll("#productImage button")].find(node => node.innerText.trim() === "上传图片"); control?.scrollIntoView({ block: "center" }); }'
    });
    const menu = await runner.step('mcp__chrome_devtools__take_snapshot', { pageId });
    const controls = menu.content.flatMap(block => (block.text ?? '').split('\n'))
      .map(line => /^\s*uid=(\S+) button "上传图片"(?:\s|$)/.exec(line)).filter(Boolean);
    if (controls.length !== 1) throw Error('Native image upload control unavailable');
    await runner.step('mcp__chrome_devtools__click', { pageId, uid: controls[0][1] });
  }
  const result = await runner.step('mcp__chrome_devtools__evaluate_script', {
    pageId,
    function: '() => (' + cleanGallery.toString() + ')(' + JSON.stringify({
      id: content.draft_id, images
    }) + ')',
    waitForStableDom: false
  });
  const gallery = api.helpers.toolValue(result);
  if (gallery?.verified !== true) throw Error('Exact draft gallery readback required');
  const snapshot = await runner.step('mcp__chrome_devtools__take_snapshot', { pageId });
  const titles = snapshot.content.flatMap(block => (block.text ?? '').split('\n'))
    .map(line => /^\s*uid=(\S+) textbox "产品标题"(?:\s|$)/.exec(line)).filter(Boolean);
  if (titles.length !== 1) throw Error('Draft title control unavailable');
  const edit = await stages.runDraftFields({ pageId, plan, mode: 'execute',
    fields: [{ uid: titles[0][1], selector: '#productBase input[placeholder="产品标题"]', value: plan.title }],
    descriptionSelector: gallery.descriptionSelector });
  if (edit.status !== 'completed') throw Error('Draft content edit did not complete');
  return { plan, edit, persisted: false };
}

async function cleanGallery({ id, images }) {
  if (location.origin !== 'https://www.huodingdong.com' || location.pathname !== '/member/product/tiktok/edit' ||
      new URL(location.href).searchParams.get('id') !== id) throw Error('Wrong draft page');
  const cards = () => [...document.querySelectorAll('#productImage .g-image-item')]
    .filter(card => card.getBoundingClientRect().height && card.querySelector('.g-image-self img'));
  const url = card => card.querySelector('.g-image-self img').getAttribute('src');
  const visible = node => node.getBoundingClientRect().height > 0;
  async function waitFor(check, message, timeout = 2500) {
    const end = Date.now() + timeout;
    do {
      const value = check();
      if (value) return value;
      await new Promise(resolve => setTimeout(resolve, 75));
    } while (Date.now() < end);
    throw Error(message);
  }
  await waitFor(() => cards().length, 'Draft gallery not ready');
  const frame = [...document.querySelectorAll('#productBase iframe')].filter(e => e.contentDocument?.body?.isContentEditable);
  if (frame.length !== 1 || !['Rich Text Area', '富文本区域'].includes(frame[0].title)) throw Error('Description editor unavailable');
  const initial = cards();
  const missing = images.filter(value => !initial.some(card => url(card) === value));
  const remove = async button => {
    if (!button?.isConnected || button.disabled) throw Error('Native image removal unavailable');
    const previous = cards().length;
    button.click();
    await waitFor(() => cards().length === previous - 1, 'Image removal did not settle');
  };
  if (missing.length) {
    const exact = (selector, label, scope = document) => {
      const matches = [...scope.querySelectorAll(selector)].filter(node => visible(node) && node.innerText.trim() === label);
      return matches.length === 1 ? matches[0] : null;
    };
    const upload = exact('#productImage button', '上传图片');
    if (!upload) throw Error('Native gallery upload menu unavailable');
    if (!exact('button', '使用网络图片')) upload.click();
    (await waitFor(() => exact('button', '使用网络图片'), 'Native network-image option missing')).click();
    const field = await waitFor(() => [...document.querySelectorAll('.t-dialog textarea')].find(node =>
      visible(node) && node.placeholder.includes('请输入图片链接')), 'Native network-image input missing');
    const dialog = field.closest('.t-dialog');
    const checkbox = [...dialog.querySelectorAll('label')].find(node => node.innerText.includes('保存图片到图片空间'));
    const check = checkbox?.querySelector('input[type=checkbox]');
    const confirm = exact('button', '确定', dialog);
    if (!check || !confirm) throw Error('Network-image dialog controls unavailable');
    if (check.checked) checkbox.click();
    if (check.checked) throw Error('Image-space save remained selected');
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set.call(field, missing.join('\n'));
    field.dispatchEvent(new Event('input', { bubbles: true }));
    field.dispatchEvent(new Event('change', { bubbles: true }));
    confirm.click();
    await waitFor(() => missing.every(value => cards().some(card => url(card) === value)),
      'Imported image URLs do not match the reviewed source set', 7000);
  }
  const seen = new Set();
  const removals = cards().map(card => {
    const value = url(card);
    if (images.includes(value) && !seen.has(value)) { seen.add(value); return null; }
    const button = card.querySelector('button:has(svg.t-icon-delete)');
    if (!button || button.disabled) throw Error('Image removal unavailable');
    return button;
  }).filter(Boolean);
  for (const button of removals.reverse()) await remove(button);
  for (const [target, value] of images.entries()) {
    let position = cards().findIndex(card => url(card) === value);
    if (position < target) throw Error('Image order changed unexpectedly');
    while (position > target) {
      const button = cards()[position].querySelector('button:has(svg.t-icon-arrow-left)');
      if (!button || button.disabled) throw Error('Native image order control unavailable');
      button.click();
      position--;
      await waitFor(() => cards()[position] && url(cards()[position]) === value, 'Image reorder did not settle');
    }
  }
  if (JSON.stringify(cards().map(url)) !== JSON.stringify(images)) throw Error('Final approved image order differs');
  const descriptionSelector = '#productBase iframe.tox-edit-area__iframe';
  return { verified: true, descriptionSelector };
}

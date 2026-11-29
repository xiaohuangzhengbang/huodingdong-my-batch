import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { createHash, randomUUID } from 'node:crypto';
import { createBrowserHelpers } from './browser-steps.mjs';

const host = 'https://www.huodingdong.com';
const stages = [
  ['selection_collection', '/member/product/general/collect-box', ['查询']],
  ['listing', '/member/product/tiktok/shop-product', ['查询']],
  ['product_discount', '/member/product/tiktok/product-discount', ['查询', '创建活动']],
  ['flash_sale', '/member/product/tiktok/product-flash', ['查询', '创建活动']]
];

export async function verifyBatchPages({ task, taskPath, checkpoint, pauseAfter, openChrome }) {
  if (pauseAfter && !stages.some(([phase]) => phase === pauseAfter)) throw Error('Unknown verification pause stage');
  const batch_sha256 = createHash('sha256').update(readFileSync(taskPath)).digest('hex');
  const state = existsSync(checkpoint) ? JSON.parse(readFileSync(checkpoint, 'utf8')) :
    { batch_id: task.batch_id, batch_sha256, mode: 'no_submit', pages: [] };
  if (state.batch_id !== task.batch_id || state.batch_sha256 !== batch_sha256 || state.mode !== 'no_submit' ||
      !Array.isArray(state.pages) || state.pages.length > stages.length ||
      state.pages.some((row, i) => row.phase !== stages[i][0] || row.path !== stages[i][1] ||
        row.status !== 'page_verified')) throw Error('Page verification checkpoint differs from the batch or stage order');
  const resumed = state.pages.length;
  if (resumed === stages.length) return { ...state, resumed, complete: true };
  const chrome = await openChrome();
  const helpers = createBrowserHelpers();
  const runner = helpers.createCheckedRunner((name, args) => {
    if (!['mcp__chrome_devtools__new_page', 'mcp__chrome_devtools__navigate_page',
      'mcp__chrome_devtools__evaluate_script', 'mcp__chrome_devtools__close_page'].includes(name)) {
      throw Error('Page verification does not allow this browser action');
    }
    return chrome.call(name, args);
  });
  let pageId;
  try {
    for (const [phase, path, controls] of stages.slice(resumed)) {
      const url = host + path;
      if (pageId === undefined) {
        const reply = await runner.step('mcp__chrome_devtools__new_page', { url, timeout: 12000 });
        const selected = reply.content.flatMap(block => (block.text ?? '').split('\n'))
          .find(line => line.includes('[selected]'));
        pageId = Number(/^\s*(\d+):/.exec(selected ?? '')?.[1]);
        if (!Number.isInteger(pageId)) throw Error('Verification tab did not open');
      } else {
        await runner.step('mcp__chrome_devtools__navigate_page', { pageId, type: 'url', url, timeout: 12000 });
      }
      const proof = helpers.toolValue(await runner.step('mcp__chrome_devtools__evaluate_script', {
        pageId, function: '() => (' + inspectPage.toString() + ')(' + JSON.stringify({ path, controls }) + ')'
      }));
      state.pages.push({ phase, path, status: 'page_verified', ...proof });
      const pending = checkpoint + '.' + randomUUID() + '.tmp';
      writeFileSync(pending, JSON.stringify(state, null, 2) + '\n', { flag: 'wx' });
      renameSync(pending, checkpoint);
      if (pauseAfter === phase && state.pages.length < stages.length) return { ...state, resumed, complete: false };
    }
    return { ...state, resumed, complete: true };
  } finally {
    if (Number.isInteger(pageId)) {
      await chrome.call('mcp__chrome_devtools__close_page', { pageId });
    }
    chrome.close();
  }
}

async function inspectPage({ path, controls }) {
  const visible = node => node.getBoundingClientRect().height > 0;
  for (let attempt = 0; attempt < 55; attempt++) {
    const main = document.querySelector('main');
    if (location.origin === 'https://www.huodingdong.com' && location.pathname === path && main) {
      const labels = [...main.querySelectorAll('button')].filter(visible).map(button => button.innerText.trim());
      if (controls.every(label => labels.includes(label))) {
        return { observed_at: new Date().toISOString(), controls, title: document.title };
      }
    }
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  throw Error('Expected signed-in ERP page and controls unavailable: ' + path);
}

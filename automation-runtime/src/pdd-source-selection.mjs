import { createBrowserHelpers } from './browser-steps.mjs';
import { createSourceStages } from './source-stages.mjs';
import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';

const sourceOrigin = 'https://mobile.yangkeduo.com';
const searchUrl = keyword => sourceOrigin + '/search_result.html?' + new URLSearchParams({ search_key: keyword });
const sourceBlocked = status => ['verification_required', 'source_access_restricted', 'login_required'].includes(status);

function listedPages(reply) {
  return reply.content.flatMap(block => (block.text ?? '').split('\n')).flatMap(line => {
    const match = /^\s*(\d+):.*\((https:\/\/[^\s]+)\)(?:\s|$)/.exec(line);
    return match ? [{ pageId: Number(match[1]), url: new URL(match[2]) }] : [];
  });
}

async function readPddSearchCards({ keyword }) {
  const visible = element => element?.getBoundingClientRect().height > 0 && getComputedStyle(element).visibility !== 'hidden';
  const empty = status => ({ status, cards: [] });
  const deadline = Date.now() + 5000;
  while (true) {
    const url = new URL(location.href), text = document.body?.innerText ?? '';
    if (url.origin !== 'https://mobile.yangkeduo.com') return empty('wrong_search_page');
    if (url.pathname === '/psnl_verification.html' || document.title === '安全验证' || text.includes('拼多多安全验证')) {
      return empty('verification_required');
    }
    if (url.pathname.includes('login')) return empty('login_required');
    if (/账号.{0,20}(限制|受限)|当前限制采集/.test(text)) return empty('source_access_restricted');
    if (url.pathname !== '/search_result.html' || url.searchParams.get('search_key') !== keyword) return empty('wrong_search_page');
    const cards = [...document.querySelectorAll('[data-uniqid]')].flatMap(card => {
      const img = card.querySelector('img');
      if (!visible(img)) return [];
      const gallery = [img.currentSrc, img.getAttribute('src'), img.getAttribute('data-src')].flatMap(value => {
        if (!value) return [];
        const asset = new URL(value, url);
        return asset.protocol === 'https:' && /(^|\.)pddpic\.com$/.test(asset.hostname) ? [asset.pathname] : [];
      })[0];
      const lines = (card.innerText ?? '').split(/\n+/).map(line => line.trim()).filter(Boolean);
      const title = lines[0];
      if (!gallery || !title || title.length < 5 || title.length > 115 || /^[¥￥]/.test(title)) return [];
      const priceIndex = lines.findIndex(line => /^[¥￥]/.test(line));
      let hint = priceIndex < 0 ? '' : lines[priceIndex].slice(1).trim() || lines[priceIndex + 1] || '';
      const following = lines[priceIndex + (lines[priceIndex]?.length === 1 ? 2 : 1)] ?? '';
      if (/^[.．][\d?？]+$/.test(following)) hint += following.replace('．', '.');
      return [{ title, image_path: gallery, price_hint_cny: /^\d+(?:\.\d{1,2})?$/.test(hint) ? Number(hint) : null }];
    }).slice(0, 60);
    if (cards.length) {
      const frequencies = new Map();
      for (const card of cards) frequencies.set(card.image_path, (frequencies.get(card.image_path) ?? 0) + 1);
      return { status: 'ready', cards: cards.filter(card => frequencies.get(card.image_path) === 1) };
    }
    if (/暂无相关商品|没有找到相关商品|未找到相关商品/.test(text)) return empty('no_results');
    if (Date.now() >= deadline) return empty('search_results_unavailable');
    await new Promise(resolve => setTimeout(resolve, 150));
  }
}

function readPddSelectedSource({ hint }) {
  const url = new URL(location.href), body = document.body?.innerText ?? '';
  if (url.origin !== 'https://mobile.yangkeduo.com') return { status: 'wrong_source_page' };
  if (url.pathname === '/psnl_verification.html' || document.title === '安全验证' || body.includes('拼多多安全验证')) {
    return { status: 'verification_required' };
  }
  if (url.pathname.includes('login')) return { status: 'login_required' };
  if (/账号.{0,20}(限制|受限)|当前限制采集/.test(body)) return { status: 'source_access_restricted' };
  if (url.pathname === '/search_result.html') return { status: 'loading' };
  const source_id = url.searchParams.get('goods_id');
  if (url.pathname !== '/goods.html' || !/^\d{1,32}$/.test(source_id ?? '')) return { status: 'wrong_source_page' };
  if (/^(?:商品已下架|该商品已售罄|商品已售罄)$/m.test(body)) return { status: 'unavailable', source_id };
  const normalize = text => text.replace(/[\s.…·]+/g, '');
  const prefix = normalize(hint).slice(0, 9);
  const lines = body.split(/\n+/).map(line => line.trim()).filter(Boolean);
  const names = [...document.querySelectorAll('h1,[itemprop="name"],.H3PGeW_l')]
    .filter(element => element.getBoundingClientRect().height > 0).map(element => element.innerText.trim());
  const title = [...names, ...lines.slice(0, 35)].find(value => value && normalize(value).startsWith(prefix) && value.length <= 180);
  if (!title) return { status: document.readyState === 'complete' && body.includes('商品详情') ? 'title_unconfirmed' : 'loading', source_id };
  return { status: 'observed', source_id, title,
    price_status: /前往\s*APP\s*查看价格/i.test(body) ? 'app_price_only' : 'sku_price_unverified' };
}

function matchesTitle(title, { title_groups, exclude_prefixes = [] }, preview = false) {
  const normalized = title.replace(/\s+/g, '').toLowerCase();
  const groups = preview ? title_groups.slice(0, 1) : title_groups;
  return groups.every(group => group.some(term => normalized.includes(term.replace(/\s+/g, '').toLowerCase()))) &&
    !exclude_prefixes.some(term => normalized.startsWith(term.replace(/\s+/g, '').toLowerCase()));
}

export async function selectPddSources({ call, queries, count, excluded = [], alreadySelected = [],
  onVerificationRequired, verificationWaitMs = 180000 }) {
  if (!Number.isInteger(count) || count < 1 || count < alreadySelected.length || !Array.isArray(queries) || !queries.length ||
      queries.some(rule => typeof rule.keyword !== 'string' || !rule.keyword.trim() || !Array.isArray(rule.title_groups) ||
        !rule.title_groups.length || rule.title_groups.some(group => !Array.isArray(group) || !group.length ||
          group.some(term => typeof term !== 'string' || !term.trim())) ||
        (rule.exclude_prefixes && (!Array.isArray(rule.exclude_prefixes) || rule.exclude_prefixes.some(term => typeof term !== 'string' || !term.trim())))) ||
      new Set(queries.map(rule => rule.keyword)).size !== queries.length) throw Error('Invalid PDD selection rules');
  const helpers = createBrowserHelpers();
  const source = createSourceStages({ helpers });
  const runner = () => helpers.createCheckedRunner(call);
  const read = (pageId, fn, args) => runner().step('mcp__chrome_devtools__evaluate_script', { pageId,
    function: '() => (' + fn.toString() + ')(' + JSON.stringify(args) + ')', waitForStableDom: false }).then(helpers.toolValue);
  const selected = [...alreadySelected];
  const attempts = [];
  const excludedKeys = new Set([...excluded, ...selected.map(row => row.source_key)]);
  const remaining = queries.filter(rule => !selected.some(row => row.keyword === rule.keyword));
  if (selected.length === count) return { status: 'selected', reason: null, selected, attempts };
  let inventory;
  try {
    inventory = await runner().step('mcp__chrome_devtools__list_pages', {});
  } catch (error) {
    return { status: 'paused', reason: 'chrome_connection_unavailable', selected,
      attempts: [{ status: 'browser_read_failed', reason: error.message.split('\n')[0].slice(0, 240) }] };
  }
  const initialPages = listedPages(inventory);
  const searchMatch = (url, keyword) => url.origin === sourceOrigin && url.pathname === '/search_result.html' &&
    url.searchParams.get('search_key') === keyword;
  const searchOrVerification = (url, keyword) => {
    if (searchMatch(url, keyword)) return true;
    const from = url.searchParams.get('from');
    return url.origin === sourceOrigin && url.pathname === '/psnl_verification.html' && from &&
      searchMatch(new URL(from, sourceOrigin), keyword);
  };
  let verificationQueue = Promise.resolve(), verificationDeadline;
  function waitForVerification(pageId, current, observe, context) {
    if (current?.status !== 'verification_required' || !onVerificationRequired) return current;
    const waiting = verificationQueue.then(async () => {
      verificationDeadline ??= Date.now() + verificationWaitMs;
      if (Date.now() >= verificationDeadline) return current;
      const next = await observe();
      if (next.status !== 'verification_required' && next.status !== 'loading') return next;
      await runner().step('mcp__chrome_devtools__select_page', { pageId, bringToFront: true });
      await onVerificationRequired(context);
      while (Date.now() < verificationDeadline) {
        try {
          const result = await observe();
          if (!['verification_required', 'loading', 'search_results_unavailable'].includes(result.status)) return result;
        } catch (error) {
          if (!/Execution context was destroyed|Cannot find context/.test(error.message)) throw error;
        }
        await new Promise(resolve => setTimeout(resolve, Math.min(1250, Math.max(0, verificationDeadline - Date.now()))));
      }
      return current;
    });
    verificationQueue = waiting.catch(() => {});
    return waiting;
  }
  async function inspectQuery(rule) {
    const { keyword } = rule, url = searchUrl(keyword);
    const rejected = [];
    let pageId, visible_cards = null;
    try {
      pageId = initialPages.findLast(page => searchOrVerification(page.url, keyword))?.pageId;
      if (!pageId) {
        const opened = await runner().step('mcp__chrome_devtools__new_page', { url, background: true, timeout: 12000 });
        const page = listedPages(opened).findLast(tab => searchOrVerification(tab.url, keyword));
        pageId = page?.pageId;
      }
      if (!pageId) return { keyword, status: 'search_page_unavailable', visible_cards, rejected };
      const observeSearch = () => read(pageId, readPddSearchCards, { keyword });
      const searchResults = () => observeSearch().then(result =>
        waitForVerification(pageId, result, observeSearch, { keyword, phase: 'search' }));
      let current = await searchResults();
      if (current.status !== 'ready') return { keyword, status: current.status, visible_cards, rejected };
      visible_cards = current.cards.length;
      const tried = new Set();
      while (tried.size < 8) {
        const card = current.cards.find(card => !tried.has(card.image_path) && matchesTitle(card.title, rule, true));
        if (!card) break;
        tried.add(card.image_path);
        const opened = await source.openSearchResult(runner(), { pageId, searchKey: keyword, imagePath: card.image_path });
        if (!opened) {
          rejected.push({ image_path: card.image_path, reason: 'card_changed' });
          continue;
        }
        let detail;
        const deadline = Date.now() + 5500;
        do {
          try { detail = await read(pageId, readPddSelectedSource, { hint: card.title }); }
          catch (error) {
            if (!/Execution context was destroyed|Cannot find context/.test(error.message)) throw error;
          }
          if (detail && detail.status !== 'loading') break;
          await new Promise(resolve => setTimeout(resolve, 150));
        } while (Date.now() < deadline);
        detail = await waitForVerification(pageId, detail,
          () => read(pageId, readPddSelectedSource, { hint: card.title }), { keyword, phase: 'detail' });
        if (sourceBlocked(detail?.status)) return { keyword, status: detail.status, visible_cards, rejected };
        const key = detail?.source_id ? 'pdd:' + detail.source_id : null;
        const reason = detail?.status !== 'observed' ? detail?.status ?? 'source_not_ready'
          : excludedKeys.has(key) ? 'excluded_source_id'
          : !matchesTitle(detail.title, rule) ? 'title_outside_rule' : null;
        if (!reason) return { keyword, status: 'candidate_observed', visible_cards, rejected,
          candidate: { source_key: key, source_id: detail.source_id, title: detail.title, keyword,
            canonical_url: sourceOrigin + '/goods.html?goods_id=' + detail.source_id,
            search: { url, image_path: card.image_path }, price_hint_cny: card.price_hint_cny,
            price_status: detail.price_status, observed_at: new Date().toISOString() } };
        rejected.push({ ...(key && { source_key: key }), image_path: card.image_path, reason });
        if (!detail || detail.status === 'loading') break;
        // Back can land on an intermediate goods route. Reopen the same
        // configured search in this tab and require a current matching card.
        await runner().step('mcp__chrome_devtools__navigate_page', { pageId, type: 'url', url, timeout: 12000 });
        current = await searchResults();
        if (current.status !== 'ready') return { keyword, status: current.status, visible_cards, rejected };
      }
      return { keyword, status: 'no_new_candidate', visible_cards, rejected };
    } catch (error) {
      return { keyword, status: /安全验证|扫码/.test(error.message) ? 'verification_required' : 'browser_read_failed',
        visible_cards, rejected, reason: String(error.message).split('\n')[0].slice(0, 240) };
    }
  }
  let reason = null;
  for (let offset = 0; offset < remaining.length && selected.length < count;) {
    const wave = remaining.slice(offset, offset + (offset === 0 ? 1 : Math.min(4, count - selected.length)));
    for (const result of await Promise.all(wave.map(inspectQuery))) {
      const { candidate, ...attempt } = result;
      if (candidate && !excludedKeys.has(candidate.source_key)) {
        selected.push(candidate);
        excludedKeys.add(candidate.source_key);
      } else if (candidate) {
        attempt.status = 'excluded_source_id';
      }
      attempts.push(attempt);
      if (sourceBlocked(result.status)) reason ??= result.status;
    }
    if (reason) break;
    offset += wave.length;
  }
  return { status: selected.length === count ? 'selected' : 'paused',
    reason: selected.length === count ? null : reason ?? 'candidate_shortage', selected, attempts };
}

export async function preparePddSelection({ task, taskPath, call, onVerificationRequired }) {
  if (!Array.isArray(task.source_selection?.pdd_queries) || !task.source_selection.pdd_queries.length ||
      !Array.isArray(task.products) || !task.product_record_template?.identity) {
    throw Error('PDD selection needs pdd_queries and the existing product task template');
  }
  const evidence_ref = resolve(dirname(taskPath), 'evidence', 'pdd-source-selection.json');
  const prior = existsSync(evidence_ref) ? JSON.parse(readFileSync(evidence_ref, 'utf8')) : null;
  if (prior && prior.batch_id !== task.batch_id) throw Error('PDD selection checkpoint batch mismatch');
  const saved = prior?.selected ?? [];
  if (task.products.some((product, index) => product.identity.source_key !== saved[index]?.source_key)) {
    throw Error('PDD selection starts with empty products or resumes its own recorded selection');
  }
  const started_at = task.metrics?.started_at ?? prior?.started_at ?? new Date().toISOString();
  const begun = Date.now();
  const selection = await selectPddSources({ call, queries: task.source_selection.pdd_queries,
    count: task.scope.requested_count, excluded: task.diagnostic_pending_source_keys ?? [], alreadySelected: saved,
    onVerificationRequired,
    verificationWaitMs: Math.min(180, task.execution_policy?.exception_review_budget_seconds ?? 180) * 1000 });
  const elapsed_seconds = (Date.now() - begun) / 1000;
  const receipt = { batch_id: task.batch_id, started_at, observed_at: new Date().toISOString(),
    elapsed_seconds, requested_count: task.scope.requested_count, ...selection };
  const replace = (file, value) => {
    const temporary = file + '.' + randomUUID() + '.tmp';
    writeFileSync(temporary, JSON.stringify(value, null, 2) + '\n', { flag: 'wx' });
    renameSync(temporary, file);
  };
  if (!prior || selection.attempts.length || prior.status !== selection.status) {
    mkdirSync(dirname(evidence_ref), { recursive: true });
    replace(evidence_ref, receipt);
  }
  if (task.products.length !== selection.selected.length || task.metrics?.started_at !== started_at) {
    for (const row of selection.selected.slice(task.products.length)) {
      const product = structuredClone(task.product_record_template);
      Object.assign(product.identity, { source_platform: 'pdd', source_key: row.source_key, source_product_id: row.source_id,
        source_goods_id: row.source_id, source_url: row.canonical_url, pdd_search: row.search });
      product.evidence_refs = { ...product.evidence_refs, search_selection: evidence_ref };
      product.source_preflight = { ...product.source_preflight, selection_title: row.title, search_keyword: row.keyword,
        visible_price_hint_cny: row.price_hint_cny, sku_price_status: row.price_status };
      task.products.push(product);
    }
    task.planned_source_keys = task.products.map(product => product.identity.source_key);
    task.metrics = { ...task.metrics, started_at };
    replace(taskPath, task);
  }
  return { ...receipt, evidence_ref };
}

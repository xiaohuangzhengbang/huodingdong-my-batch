import { setTimeout as delay } from 'node:timers/promises';

const base = 'https://www.huodingdong.com/member/product/tiktok/';
const store = 'Tiktok / 马来西亚 / AutoRide.-MY';
const storeSelector = 'input[placeholder="请选择店铺"]';
const kindOf = phase => phase === 'flash_sale' ? 'flash' : 'discount';
const pagePath = phase => 'product-' + kindOf(phase);

export function verifyBatchCampaignForm(form, { members, kind, name, plan, terminal = false, allowUnsettled = false, now = Date.now() }) {
  if (form.store !== store || form.name !== name || !form.auto_renew || form.errors.length ||
      form.dates.length !== 2 || form.dates[0] !== plan.start || form.dates[1] !== plan.end ||
      !terminal && (!form.radios.includes('PRODUCT') || kind === 'discount' && !form.radios.includes('DIRECT_DISCOUNT'))) {
    const { store, name, auto_renew, dates, radios, errors } = form;
    throw Error('Campaign form policy or schedule differs from the batch: ' +
      JSON.stringify({ store, name, auto_renew, dates, radios, errors }));
  }
  const ids = new Set(members.map(row => row.id));
  if (form.rows.length !== ids.size || new Set(form.rows.map(row => row.online_product_id)).size !== ids.size ||
      form.rows.some(row => !ids.has(row.online_product_id))) throw Error('Campaign member IDs differ from the batch');
  const off = kind === 'flash' ? 49 : 48;
  for (const row of form.rows) {
    const original = Math.round(members.find(member => member.id === row.online_product_id).listPrice * 100);
    const cents = value => /^\d+(\.\d{1,2})?$/.test(String(value)) ? Math.round(Number(value) * 100) : null;
    if (cents(row.original_price_myr) !== original || String(row.discount_off_pct) !== String(off) ||
        cents(row.promotion_price_myr) !== Math.round(original * (100 - off) / 100)) {
      throw Error('Campaign price differs for ' + row.online_product_id + ': ' +
        JSON.stringify({ original, off, observed: row }));
    }
    if (terminal && !allowUnsettled && row.update_status !== '成功') throw Error('Campaign product result is not successful: ' + row.online_product_id);
  }
  if (!terminal && Date.parse(plan.start.replace(' ', 'T') + '+08:00') - now < 30000) {
    throw Error('Campaign start is too close; no activity saved');
  }
  return form;
}

// Read the virtual table with the same viewport rule used in the verified
// ten-item campaigns. Parked rows and offscreen recycling cells are excluded.
async function sweep({ ids, kind }) {
  const visible = element => element.getBoundingClientRect().height > 0 && getComputedStyle(element).visibility !== 'hidden';
  const tables = [...document.querySelectorAll('main .virtual-table-container')].filter(visible);
  if (tables.length !== 1) throw Error('Expected one visible activity table');
  const table = tables[0];
  let scroller = table.parentElement;
  while (scroller && !(scroller.scrollHeight > scroller.clientHeight + 30 && /auto|scroll/.test(getComputedStyle(scroller).overflowY))) {
    scroller = scroller.parentElement;
  }
  const max = scroller ? scroller.scrollHeight - scroller.clientHeight : 0;
  const positions = [0];
  if (scroller?.clientHeight > 0) {
    for (let y = scroller.clientHeight / 2; y < max; y += scroller.clientHeight / 2) positions.push(y);
    if (max) positions.push(max);
  }
  const seen = new Map();
  for (const top of positions) {
    scroller?.scrollTo({ top, behavior: 'instant' });
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(resolve, 80))));
    const bounds = scroller?.getBoundingClientRect(), tb = table.getBoundingClientRect();
    const topEdge = Math.max(0, tb.top, bounds?.top ?? 0), bottom = Math.min(innerHeight, tb.bottom, bounds?.bottom ?? innerHeight);
    for (const node of table.querySelectorAll('.virtual-table-tr[data-index]')) {
      const r = node.getBoundingClientRect();
      if (r.top < topEdge - 1 || r.bottom > bottom + 1 || !visible(node)) continue;
      const id = node.querySelector('.product-card .copy-btn[data-value]')?.getAttribute('data-value');
      if (!id) continue;
      if (!ids.includes(id)) throw Error('Unexpected online ID in activity: ' + id);
      const cells = [...node.children].filter(cell => cell.classList.contains('virtual-table-td'));
      const flash = kind === 'flash';
      const flashPriceFields = flash ? cells[3]?.querySelectorAll('.t-input-number input.t-input__inner') : null;
      if (flash && flashPriceFields?.length !== 2) throw Error('Flash price and percentage controls unavailable: ' + id);
      const originalPrice = cells[2]?.innerText.match(/(?:^|\s)(\d+(?:\.\d{1,2})?)(?:\s*~\s*\d+(?:\.\d{1,2})?)?\s*$/)?.[1] ?? null;
      const row = { online_product_id: id, original_price_myr: originalPrice,
        discount_off_pct: flash ? flashPriceFields[1].value : cells[3]?.querySelector('input')?.value ?? null,
        promotion_price_myr: flash ? flashPriceFields[0].value : cells[4]?.innerText.trim(),
        update_status: node.innerText.match(/更新状态[：:\s]*([^\n]+)/)?.[1]?.trim() ?? null };
      const previous = seen.get(id);
      if (previous && JSON.stringify(previous) !== JSON.stringify(row)) throw Error('Campaign row changed during readback: ' + id);
      seen.set(id, row);
    }
  }
  const renew = [...document.querySelectorAll('.auto-continue-switch__control .t-switch')].filter(visible);
  return { observed_at: new Date().toISOString(), url: location.href,
    store: document.querySelector('main input[placeholder="请选择店铺"]')?.value,
    name: document.querySelector('main input[placeholder="请输入活动名称"]')?.value,
    dates: [...document.querySelectorAll('main input[placeholder="请选择日期"]')].filter(visible).map(e => e.value),
    auto_renew: renew.length === 1 && renew[0].classList.contains('t-is-checked'),
    radios: [...document.querySelectorAll('main form input[type=radio]')].filter(e => e.checked&&visible(e.closest('label')??e)).map(e => e.value),
    errors: [...document.querySelectorAll('.t-message--error,.t-form__status,.t-alert--error')].filter(visible)
      .map(e => e.innerText.trim()).filter(Boolean),
    rows: [...seen.values()] };
}

export function createHuodingdongCampaignUI({ api, call }) {
  const { helpers, controls } = api;
  const native = api.createStages(null).campaignControls;
  const pages = new Map();
  const tool = (runner, name, args) => runner.step('mcp__chrome_devtools__' + name, args);
  const evaluate = async (runner, pageId, fn, data) => helpers.toolValue(await tool(runner, 'evaluate_script', {
    pageId, function: '() => (' + fn.toString() + ')(' + JSON.stringify(data ?? null) + ')', waitForStableDom: false
  }));
  async function openList(runner, phase) {
    const url = base + pagePath(phase);
    let pageId = pages.get(phase);
    if (!pageId) {
      const result = await tool(runner, 'new_page', { url, timeout: 12000 });
      const selected = result.content.flatMap(block => (block.text ?? '').split('\n'))
        .find(line => line.includes('[selected]') && line.includes(url));
      pageId = Number(/^\s*(\d+):/.exec(selected ?? '')?.[1]);
      if (!pageId) throw Error('Expected signed-in campaign page');
      pages.set(phase, pageId);
    } else {
      await tool(runner, 'navigate_page', { pageId, type: 'url', url, timeout: 12000 });
    }
    await tool(runner, 'select_page', { pageId, bringToFront: true });
    return pageId;
  }
  async function findActivity(runner, pageId, phase, name, edit) {
    const list = await evaluate(runner, pageId, async path => {
      for (let attempt = 0; attempt < 60; attempt++) {
        const visible = element => element.getBoundingClientRect().height > 0;
        if (location.pathname.endsWith('/' + path) && [...document.querySelectorAll('main button')].some(e => visible(e)&&e.innerText.trim()==='查询')) {
          const inputs = [...document.querySelectorAll('main input[placeholder]')].filter(e => visible(e)&&!e.disabled);
          const names = inputs.filter(e => !e.readOnly&&/活动名称/.test(e.placeholder));
          const field = names.length===1?names[0]:inputs.find(e=>/活动\s*(ID|编号)/i.test(e.placeholder))??inputs.find(e=>e.placeholder==='请选择店铺');
          const table = ['main .t-table','main .virtual-table-container'].find(s=>[...document.querySelectorAll(s)].filter(visible).length===1);
          if (field&&table) return { selector:'main input[placeholder='+JSON.stringify(field.placeholder)+']', value:field.value,
            byName:names.length===1, table, virtual:table.endsWith('virtual-table-container') };
        }
        await new Promise(resolve => setTimeout(resolve,100));
      }
      throw Error('Campaign list query filters or table are unavailable');
    }, pagePath(phase));
    if (list.byName && list.value !== name) {
      await controls.fillFieldsDom(runner, { pageId, fields: [{ selector: list.selector, value: name }] });
    }
    const barrier = api.createQueryBarrier({ path: '/api/market/promotion/queryList', timeoutMs: 10000,
      filters: [{ selector: list.selector, value: list.byName ? name : list.value }],
      render: { rootSelector: list.table, rowSelector: list.virtual ? '.virtual-table-tr' : 'tbody tr',
        loadingSelector: '.t-loading__overlay', emptySelector: list.virtual ? '.table-empty-state__title' : '.t-table__empty',
        emptyText: list.virtual ? '暂无符合条件的数据' : '暂无数据' } });
    const before = await barrier.capture(runner, { pageId });
    const clickProof = await barrier.click(runner, { pageId, before });
    const proof = await barrier.wait(runner, { pageId, before, clickProof });
    const listing = await evaluate(runner, pageId, ({ name, edit, table }) => {
      const rows = [...document.querySelectorAll(table + ' tbody tr,' + table + ' .virtual-table-tr')].filter(row =>
        row.getBoundingClientRect().height > 0 && row.innerText.split('\n').some(text=>text.trim()===name));
      if (rows.length > 1) throw Error('Campaign name has multiple matching activities');
      if (!rows.length) {
        const next = [...document.querySelectorAll('main .t-pagination button')].find(b => /next/i.test(b.className));
        const pager = document.querySelector('main .t-pagination');
        if (pager && (!next || !next.disabled && next.getAttribute('aria-disabled')!=='true' && !next.classList.contains('t-is-disabled'))) {
          throw Error('Campaign name absence is not proven across list pages');
        }
        return null;
      }
      const row = rows[0], campaign_id = row.innerText.match(/(?:^|\n)\s*ID[：:]\s*(\d+)/i)?.[1];
      if (!campaign_id) throw Error('Exact activity row has no platform ID');
      const result = { campaign_id, row: row.innerText };
      if (edit) {
        const button = [...row.querySelectorAll('button')].find(e=>e.innerText.trim()==='编辑'&&!e.disabled);
        if (!button) throw Error('Activity detail control is unavailable');
        button.click();
      }
      return result;
    }, { name, edit, table: list.table });
    return listing && { ...listing, list_query: proof };
  }
  async function waitForm(runner, pageId, phase, mode) {
    return evaluate(runner, pageId, async ({ path, mode, selector }) => {
      for (let attempt = 0; attempt < 70; attempt++) {
        const url = new URL(location.href), field = document.querySelector('main ' + selector);
        if (url.pathname.endsWith('/' + path + '-edit') && url.searchParams.get('type') === mode &&
            field?.getBoundingClientRect().height > 0) return true;
        await new Promise(resolve => setTimeout(resolve,100));
      }
      throw Error('Expected campaign editor did not open');
    }, { path: pagePath(phase), mode, selector: storeSelector });
  }
  async function createForm(runner, pageId, phase) {
    await controls.clickText(runner, { pageId, text: '创建活动', root: 'main' });
    await waitForm(runner, pageId, phase, 'create');
    if ((await native.read(runner, pageId)).store !== store) {
      await controls.selectCascade(runner, { pageId, selector: storeSelector,
        labels: ['Tiktok', '马来西亚', 'AutoRide.-MY'], aliases: { Tiktok: ['抖音'] },
        expected: store, expandWith: 'menu_hover' });
    }
  }
  return {
    async probe(onlineId) {
      const phase = 'product_discount', runner = helpers.createCheckedRunner(call);
      let pageId = pages.get(phase);
      if (!pageId || (await native.read(runner, pageId)).store !== store) {
        pageId = await openList(runner, phase);
        await createForm(runner, pageId, phase);
      }
      try {
        return { ...await native.addExact(runner, pageId, 'discount', onlineId, { probe: true, searchById: true }),
          country: 'MY', store: 'AutoRide.-MY' };
      } catch (error) {
        // Discard just the unsubmitted eligibility form. A subsequent probe can reopen the list.
        await openList(helpers.createCheckedRunner(call), phase).catch(() => {});
        throw error;
      }
    },
    async prepare({ phase, name, members }) {
      const runner = helpers.createCheckedRunner(call), kind = kindOf(phase), pageId = await openList(runner, phase);
      if (await findActivity(runner, pageId, phase, name, false)) throw Error('An activity with this batch name already exists');
      await createForm(runner, pageId, phase);
      if (kind === 'discount') {
        await controls.selectRadio(runner, { pageId, selector: 'main input[type="radio"][value="DIRECT_DISCOUNT"]' });
      }
      await evaluate(runner, pageId, async () => {
        const control = () => [...document.querySelectorAll('main .auto-continue-switch__control .t-switch')]
          .filter(node => node.getBoundingClientRect().height > 0);
        const enabled = node => node?.classList.contains('t-is-checked') || node?.getAttribute('aria-checked') === 'true';
        for (let attempt = 0; attempt < 40; attempt++) {
          const switches = control();
          if (switches.length === 1 && !switches[0].disabled && switches[0].getAttribute('aria-disabled') !== 'true') {
            if (!enabled(switches[0])) switches[0].click();
            for (let check = 0; check < 40; check++) {
              if (control().length === 1 && enabled(control()[0])) return true;
              await new Promise(resolve => setTimeout(resolve, 100));
            }
            throw Error('The activity auto-renew switch did not turn on');
          }
          await new Promise(resolve => setTimeout(resolve, 100));
        }
        throw Error('Editable auto-renew switch unavailable on the activity form');
      });
      await native.fill(runner, pageId, '请输入活动名称', name);
      const plan = helpers.planCampaign({ kind, now: new Date().toISOString() });
      await controls.setDateRange(runner, { pageId, dates: [plan.start, plan.end] });
      const candidates = [];
      for (const { id } of members) candidates.push(await native.addExact(runner, pageId, kind, id, { searchById: true }));
      const rate_input = await native.setDiscount(runner, pageId, kind);
      const form = await evaluate(runner, pageId, sweep, { ids: members.map(row => row.id), kind });
      verifyBatchCampaignForm(form, { members, kind, name, plan });
      return { plan, form, candidates, rate_input };
    },
    async submit({ phase, proof }) {
      const runner = helpers.createCheckedRunner(call), pageId = pages.get(phase);
      const current = await native.read(runner, pageId);
      if (current.url !== proof.form.url || current.name !== proof.form.name || current.store !== store ||
          current.dates.join() !== [proof.plan.start, proof.plan.end].join() ||
          Date.parse(proof.plan.start.replace(' ', 'T') + '+08:00') - Date.now() < 30000) {
        throw Error('Campaign edit identity or time window changed before save');
      }
      await controls.clickText(runner, { pageId, text: '保存', root: 'main' });
      await evaluate(runner, pageId, async path => {
        for (let attempt = 0; attempt < 80; attempt++) {
          if (location.pathname.endsWith('/' + path)) return true;
          await new Promise(resolve => setTimeout(resolve,125));
        }
        throw Error('Campaign save response not confirmed; reconcile only');
      }, pagePath(phase));
    },
    async read({ phase, proof, name, members }) {
      const runner = helpers.createCheckedRunner(call), kind = kindOf(phase);
      const pageId = await openList(runner, phase);
      let match;
      for (let attempt = 0; attempt < 3 && !match; attempt++) {
        if (attempt) await delay(1500);
        match = await findActivity(runner, pageId, phase, name, true);
      }
      if (!match) throw Error('Saved activity is not visible by its exact name yet; reconcile only');
      await waitForm(runner, pageId, phase, 'edit');
      let form;
      for (let attempt = 0; attempt < 3; attempt++) {
        form = await evaluate(runner, pageId, sweep, { ids: members.map(row => row.id), kind });
        if (form.rows.length === members.length) break;
        await delay(500);
      }
      verifyBatchCampaignForm(form, { members, kind, name, plan: proof.plan, terminal: true, allowUnsettled: true });
      return { ...form, ...match };
    }
  };
}

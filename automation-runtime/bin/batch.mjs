#!/usr/bin/env node
import { existsSync, mkdirSync, readFileSync, realpathSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { parseArgs } from 'node:util';
import { execFileSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { loadRun, getNextAction } from '../src/engine.mjs';
import { checkDomesticRoutes } from '../src/domestic-route.mjs';
import { inspectErpBrowser } from '../src/browser-preflight.mjs';
import { inspectRecordedDraftDetails } from '../src/draft-detail-check.mjs';
import { runBatch } from '../src/batch-runner.mjs';
import { closeBatchListing } from '../src/batch-closeout.mjs';
import { verifyBatchPages } from '../src/batch-page-verification.mjs';
import { connectChromeTools, createBatchChromeSession } from '../src/chrome-tool-transport.mjs';
import { connectExternalChromeDirectory } from '../src/chrome-external-transport.mjs';
import { createRecoveredListingPlans } from '../src/recovered-listing-adapter.mjs';
import { createBatchCampaignRunner } from '../src/batch-campaign-runner.mjs';
import { createHuodingdongCampaignUI } from '../src/huodingdong-campaign-ui.mjs';
import { saveVariantCheck } from '../src/variant-check-save.mjs';
import { checkBatchDrafts } from '../src/batch-draft-check.mjs';
import { createBatchBrowserAdapter } from '../src/batch-browser-adapter.mjs';
import { createHuodingdongSourcePlans } from '../src/huodingdong-source-plans.mjs';
import { compileBatchInputs, createClaimPreflight } from '../src/batch-inputs.mjs';
import { nativeClaimReadbackFile } from '../src/claim-source-readback.mjs';
import { buildContentPlans } from '../src/content-plan.mjs';
import { runBatchContent } from '../src/batch-content-run.mjs';
import { checkPublishRecordTitles } from '../src/batch-publish-records.mjs';
import { observeBatchListings } from '../src/batch-listing-observe.mjs';
import { verifyPublishHistory } from '../src/publish-history-evidence.mjs';
import { preparePddSelection } from '../src/pdd-source-selection.mjs';
import { auditExistingBatchSkus, createBatchPublicationQueries, reconcileBatchPublications } from '../src/batch-publication-queries.mjs';
import { buildBatchReport, initializeBatchTask } from '../src/batch-ledger.mjs';
import { runBatchOperator } from '../src/batch-operator.mjs';

const read = file => JSON.parse(readFileSync(file, 'utf8'));

async function readBatchClaimEvidence({ task, taskPath, plans, api, items, refresh }) {
  const start = Date.now();
  const evidence_ref = resolve(dirname(taskPath), nativeClaimReadbackFile);
  const prior = existsSync(evidence_ref) ? read(evidence_ref) : null;
  const previous = prior?.batch_id === task.batch_id && prior.started_at === task.metrics.started_at ? prior.rows : [];
  const rows = await plans.readClaimSources({ api, items, previous, refresh });
  if (!rows.length) return null;
  if (rows.some(row => !row.erp.reused || !row.pdd.reused)) {
    const merged = new Map([...previous, ...rows].map(row => [row.source_key, row]));
    mkdirSync(dirname(evidence_ref), { recursive: true });
    const temporary = evidence_ref + '.' + process.pid + '.tmp';
    writeFileSync(temporary, JSON.stringify({ batch_id: task.batch_id, started_at: task.metrics.started_at,
      rows: [...merged.values()] }, null, 2) + '\n', { flag: 'wx' });
    renameSync(temporary, evidence_ref);
  }
  return { evidence_ref, elapsed_seconds: (Date.now() - start) / 1000, rows: rows.map(row => ({
    source_key: row.source_key, erp_collection_id: row.erp_collection_id, erp: row.erp.status,
    sku_count: row.erp.skus?.length ?? null, pdd: row.pdd.status,
    erp_reused: row.erp.reused === true, pdd_reused: row.pdd.reused === true,
    ...(row.erp.reason && { erp_reason: row.erp.reason }),
    ...(row.pdd.reason && { pdd_reason: row.pdd.reason })
  })) };
}
function installedChromeEntry() {
  const manifestPath = fileURLToPath(new URL('../.tools/node_modules/chrome-devtools-mcp/package.json', import.meta.url));
  if (!existsSync(manifestPath)) {
    throw Error('Local Chrome tool missing. Run npm --prefix automation-runtime run setup:chrome');
  }
  return resolve(dirname(manifestPath), read(manifestPath).bin['chrome-devtools-mcp']);
}

const phases = [
  { id: 'selection_collection', auth: ['collect', 'claim_drafts'], done: p => p.stage_status?.collection === 'verified' && p.stage_status?.claim === 'verified' && !!p.identity.draft_id },
  { id: 'listing', auth: ['publish_products'], done: p => p.stage_status?.listing === 'verified' && !!p.identity.online_product_id },
  { id: 'product_discount', auth: ['save_product_discount'] },
  { id: 'flash_sale', auth: ['save_flash_sale'] }
];

let selectionConnection;

const printJson = (value, space = 2) => console.log(JSON.stringify(value, null, space));

async function main(args = process.argv.slice(2), { emit = printJson, startChromeAnchor = false } = {}) {
  const { values } = parseArgs({ args, options: {
    task: { type: 'string' }, through: { type: 'string' },
    operator: { type: 'string' },
    'operator-config': { type: 'string' },
    hold: { type: 'string', multiple: true, default: [] },
    resume: { type: 'string', multiple: true, default: [] },
    decisions: { type: 'string' },
    init: { type: 'boolean' },
    'from-task': { type: 'string' },
    authorize: { type: 'string' },
    instruction: { type: 'string' },
    report: { type: 'boolean' },
    'clash-config': { type: 'string' },
    'browser-port': { type: 'string' },
    accept: { type: 'boolean' },
    'draft-details': { type: 'boolean' },
    run: { type: 'boolean' },
    offline: { type: 'boolean' },
    'close-listing': { type: 'boolean' },
    'verify-pages': { type: 'string' },
    'preview-batch-claim': { type: 'boolean' },
    'read-source-preflight': { type: 'boolean' },
    'select-sources': { type: 'boolean' },
    'pause-page-after': { type: 'string' },
    adapter: { type: 'string' },
    'chrome-local': { type: 'boolean' },
    'chrome-session': { type: 'string' },
    'chrome-session-task': { type: 'string' },
    'chrome-tool-entry': { type: 'string' },
    'chrome-log-file': { type: 'string' },
    'chrome-external': { type: 'string' },
    'live-drafts': { type: 'boolean' },
    'live-active': { type: 'boolean' },
    'live-all-status': { type: 'boolean' },
    'live-sku-audit': { type: 'boolean' },
    'audit-evidence-dir': { type: 'string' },
    'live-publish-records': { type: 'boolean' },
    'live-listing-details': { type: 'boolean' },
    'live-price-proof': { type: 'boolean' },
    'save-price-proof': { type: 'boolean' },
    'save-variant-check': { type: 'string' },
    'history-evidence': { type: 'string' },
    inputs: { type: 'boolean' },
    'content-copy': { type: 'string' },
    'apply-content': { type: 'boolean' },
    'prepared-receipt': { type: 'string' },
    'finish-recovered': { type: 'boolean' }
  } });
  if (values.operator !== undefined) {
    const allowed = new Set(['operator', 'operator-config', 'pause-page-after']);
    if (Object.entries(values).some(([key, value]) => !allowed.has(key) && (Array.isArray(value) ? value.length : value))) {
      throw Error('运营入口使用本机配置和批次检查点');
    }
    if (values.operator === 'report' && values['pause-page-after']) throw Error('查看结果不需要暂停参数');
    const configPath = values['operator-config'] ? resolve(values['operator-config'])
      : fileURLToPath(new URL('../../runs/operator-settings.json', import.meta.url));
    return runBatchOperator({ action: values.operator, configPath, pauseAfter: values['pause-page-after'],
      run: (argv, output) => main(argv, { emit: output, startChromeAnchor: true }) });
  }
  if (values['operator-config']) throw Error('--operator-config requires --operator');
  if (!values.task) throw Error('--task is required');
  const taskPath = resolve(values.task);
  if (values.init || values.report) {
    const ownFlags = values.init ? ['init', 'from-task', 'authorize', 'instruction', 'chrome-session-task'] : ['report'];
    const allowed = new Set(['task', ...ownFlags]);
    if (Object.entries(values).some(([key, value]) => !allowed.has(key) && (Array.isArray(value) ? value.length : value))) {
      throw Error('--init and --report are standalone local commands');
    }
    if (values.init && !values['from-task']) throw Error('--init requires --from-task');
    const result = values.init ? initializeBatchTask({ taskPath, fromPath: resolve(values['from-task']),
      chromeSessionTask: values['chrome-session-task'] ? resolve(values['chrome-session-task']) : undefined,
      authorize: values.authorize, instruction: values.instruction }) :
      buildBatchReport({ task: read(taskPath), taskPath });
    emit(result);
    return;
  }
  if (values['from-task'] || values.authorize || values.instruction) throw Error('Batch setup options require --init');
  if (values['audit-evidence-dir'] && !values['live-sku-audit']) throw Error('--audit-evidence-dir requires --live-sku-audit');
  values.through ??= values['preview-batch-claim'] || values['read-source-preflight'] || values['select-sources']
    ? 'selection_collection' : values.offline ? 'flash_sale' : 'listing';
  if (values.offline && Object.keys(values).some(key => values[key] &&
      /^(run|adapter|chrome-|browser-port|clash-config|live-|save-|apply-content|finish-recovered|prepared-receipt|verify-pages|preview-batch-claim|read-source-preflight|select-sources|pause-page-after)/.test(key))) {
    throw Error('Offline mode cannot open a browser or run live actions');
  }
  if (values['close-listing'] && !values.offline) throw Error('Listing closeout requires offline mode');
  if (values['save-price-proof'] && (!values['live-price-proof'] || !values['live-listing-details'] ||
      values.run || values['apply-content'])) throw Error('Price-save verification is a separate listing diagnostic without publication');
  if ([values['chrome-external'], values['chrome-local'], values['chrome-tool-entry']].filter(Boolean).length > 1 ||
      (values['chrome-external'] && values['browser-port'])) {
    throw Error('Choose only one Chrome connection');
  }
  const hasLocalChrome = values['chrome-local'] || values['chrome-tool-entry'];
  const hasChrome = values['chrome-external'] || hasLocalChrome;
  if (values['live-sku-audit'] && (!hasChrome || Object.keys(values).some(key => values[key] &&
      /^(run$|select-sources|save-|apply-content|finish-recovered|preview-batch-claim|read-source-preflight|verify-pages)/.test(key)))) {
    throw Error('Online SKU audit requires Chrome and a read-only run');
  }
  if (values['select-sources'] && (!hasChrome || (!values.run && (values.through !== 'selection_collection' || values['content-copy'])) ||
      Object.keys(values).some(key => values[key] &&
        /^(adapter|live-|save-|apply-content|finish-recovered|prepared-receipt|verify-pages|preview-batch-claim|read-source-preflight|close-listing)/.test(key)))) {
    throw Error('PDD selection requires the existing Chrome and its native batch path');
  }
  if (values['read-source-preflight'] && (!hasChrome || !values.run || values.through !== 'selection_collection' ||
      values.adapter || values['finish-recovered'])) {
    throw Error('Source readback requires the native Chrome selection_collection run');
  }
  if (values['preview-batch-claim'] && (!hasChrome || values.through !== 'selection_collection' ||
      Object.keys(values).some(key => values[key] && /^(run|adapter|live-|save-|apply-content|finish-recovered|prepared-receipt|verify-pages)/.test(key)))) {
    throw Error('Bulk claim preview needs Chrome and cannot be combined with other browser actions');
  }
  if (values['pause-page-after'] && !values['verify-pages']) throw Error('--pause-page-after requires --verify-pages');
  if (values['verify-pages'] && (!hasChrome || Object.keys(values).some(key => values[key] &&
      /^(run|adapter|live-|save-|apply-content|finish-recovered|prepared-receipt|close-listing)/.test(key)))) {
    throw Error('Page verification requires Chrome and cannot be combined with live execution');
  }
  const task = read(taskPath);
  const canRetainChrome = values['chrome-local'] && !values['browser-port'];
  if (values['chrome-session-task'] && !canRetainChrome) {
    throw Error('--chrome-session-task requires --chrome-local and an existing session');
  }
  const sessionTask = values['chrome-session-task'] ?? (canRetainChrome && task.chrome_session_task_ref
    ? resolve(dirname(taskPath), task.chrome_session_task_ref) : null);
  if (sessionTask && values['chrome-session'] === 'release') throw Error('Cannot release a borrowed Chrome session');
  const logFile = values['chrome-log-file'] ? resolve(values['chrome-log-file']) : undefined;
  const onAttachWaiting = () => process.stderr.write('等待原 Chrome 的调试连接。如弹出「要允许远程调试吗？」，请在原窗口点击「允许」。\n');
  let retainedChrome, chromeSession;
  const localSession = () => (retainedChrome ??= createBatchChromeSession({ entry: installedChromeEntry(),
    scope: realpathSync(sessionTask ? resolve(sessionTask) : taskPath), logFile, onAttachWaiting,
    existingOnly: !!sessionTask && !startChromeAnchor }));
  if (values['chrome-session']) {
    const action = values['chrome-session'];
    const sessionOptions = new Set(['task', 'through', 'hold', 'resume', 'chrome-local', 'chrome-session',
      'chrome-session-task', 'chrome-log-file']);
    if (!canRetainChrome || !['check', 'release'].includes(action) ||
        Object.keys(values).some(key => !sessionOptions.has(key))) {
      throw Error('--chrome-session requires --task, --chrome-local and check or release');
    }
    if (action === 'release') {
      emit({ released: await localSession().release() }, 0);
    } else {
      const client = await localSession().connect();
      emit({ attached: true, ...client.session }, 0);
      client.close();
    }
    return;
  }
  const connect = async () => {
    if (values['chrome-external']) return connectExternalChromeDirectory({ directory: values['chrome-external'] });
    if (canRetainChrome) {
      const client = await localSession().connect();
      chromeSession = client.session;
      return client;
    }
    return connectChromeTools({ entry: values['chrome-tool-entry'] ?? (values['chrome-local'] ? installedChromeEntry() : undefined),
      port: values['browser-port'] ? Number(values['browser-port']) : undefined, logFile, onAttachWaiting });
  };
  const openChrome = () => selectionConnection ?? connect();
  if (values['apply-content'] && values['prepared-receipt']) throw Error('Choose edit or saved preparation receipt');
  if (values['finish-recovered'] && (!values['run'] || !(values['apply-content'] || values['prepared-receipt']) ||
      !values['content-copy'] || !values['chrome-external'] ||
      values.through !== 'listing' || values.adapter)) throw Error('Recovered listing requires the external Chrome batch preparation and listing-only run');
  const end = phases.findIndex(phase => phase.id === values.through);
  if (end < 0) throw Error('Unknown --through phase');
  const readOnlyVerification = values['live-sku-audit'] || values['verify-pages'];
  let domestic_network = null;
  if (values['clash-config']) {
    try { domestic_network = await checkDomesticRoutes(values['clash-config'], {
      allowRuleProof: values['read-source-preflight'] || values['select-sources'] || readOnlyVerification
    }); }
    catch (error) { domestic_network = { status: 'unavailable', error: error.code ?? error.message }; }
    if (readOnlyVerification && (domestic_network.pdd?.status !== 'direct' || domestic_network.erp?.status !== 'direct')) {
      throw Error('Direct route evidence unavailable for the no-submit run: ' + JSON.stringify(domestic_network));
    }
  }
  let source_selection = null;
  if (values['select-sources']) {
    if (domestic_network?.pdd?.status !== 'direct') {
      source_selection = { status: 'paused', reason: 'domestic_routes_not_observed', selected: [] };
    } else {
      source_selection = await preparePddSelection({ task, taskPath,
        call: async (name, args) => {
          selectionConnection ??= connect();
          return (await selectionConnection).call(name, args);
        },
        onVerificationRequired: values.run ? ({ keyword }) => process.stderr.write(
          `原 Chrome 的拼多多页面「${keyword}」需要 App 扫码。脚本将在原标签页等候并继续。\n`) : undefined
      });
    }
    if (!values.run || source_selection.status !== 'selected') {
      emit({ batch_id: task.batch_id, started_at: task.metrics?.started_at ?? null,
        mode: values.run ? 'execute' : 'read_only', domestic_network, source_selection });
      if (source_selection.status !== 'selected') process.exitCode = 2;
      return;
    }
  }
  const inputs = compileBatchInputs(task);
  const nativeRun = values.run && hasChrome && !values.adapter && !values['finish-recovered'] &&
    !values['apply-content'] && !values['prepared-receipt'];
  const contentPlans = values['content-copy'] && !nativeRun ? buildContentPlans(taskPath, resolve(values['content-copy'])) : null;
  if (contentPlans) {
    const bySource = new Map(contentPlans.map(plan => [plan.source_key, plan]));
    inputs.products = inputs.products.map(product => ({ ...product, content_plan: bySource.get(product.source_key) }));
    inputs.products_without_content_plan = inputs.products.filter(product => !product.content_plan && !product.content_ref)
      .map(product => product.source_key);
  }
  const products = task.products;
  const keys = products.map(p => p.identity.source_key);
  const selecting = values.through === 'selection_collection' && (values.offline || values.run) ||
    values.run && hasChrome && !values['finish-recovered'];
  const count = task.scope.requested_count;
  if (!Number.isInteger(count) || count < 1 || keys.length > count ||
      (!selecting && !values['verify-pages'] && keys.length !== count) ||
      new Set(keys).size !== keys.length || keys.some(key => !/^(pdd|1688):\d+$/.test(key)) ||
      (task.planned_source_keys && (task.planned_source_keys.length !== keys.length ||
        keys.some(key => !task.planned_source_keys.includes(key))))) {
    throw Error('Batch product IDs do not match the declared scope');
  }
  if (values['live-sku-audit']) {
    const executor = fileURLToPath(new URL('./executor.mjs', import.meta.url));
    const api = eval(execFileSync(process.execPath, [executor, 'emit'], { encoding: 'utf8' }));
    const client = await openChrome();
    try {
      const report = await auditExistingBatchSkus({ api, call: client.call, task, taskPath,
        evidenceDir: values['audit-evidence-dir'] ? resolve(values['audit-evidence-dir']) : undefined });
      emit({ ...report, domestic_network, chrome_session: chromeSession });
      if (report.matched_products !== report.checked_products) process.exitCode = 2;
    } finally {
      client.close();
    }
    return;
  }
  const decisions = values.decisions ? read(resolve(values.decisions)) : { batch_id: task.batch_id, hold: [] };
  if (decisions.batch_id !== task.batch_id || !Array.isArray(decisions.hold)) {
    throw Error('Decision file must contain the same batch_id and a hold array');
  }
  for (const key of [...decisions.hold, ...values.hold, ...values.resume]) {
    if (!keys.includes(key)) throw Error('Unknown decision product: ' + key);
  }
  const held = new Set([...decisions.hold, ...values.hold]);
  for (const key of values.resume) held.delete(key);
  const history = values['history-evidence'] ? (() => {
    const prior = read(resolve(values['history-evidence']));
    const known = new Set(task.products.map(product => product.identity.draft_id));
    if (!Array.isArray(prior.draftIds) || prior.draftIds.some(id => !known.has(id))) {
      throw Error('Publication history draft IDs do not match the batch');
    }
    return { draft_ids: prior.draftIds, mode: 'recorded_history',
      ...verifyPublishHistory({ scans: prior.scans, store: inputs.store.name,
        since: task.metrics.started_at, draftIds: prior.draftIds }) };
  })() : null;

  const closeout = values['close-listing'] ? closeBatchListing(task, taskPath) : task.stages?.listing?.closeout ?? null;
  if (values['close-listing'] && closeout.status === 'pending') process.exitCode = 2;
  const stages = phases.slice(0, end + 1).map(phase => {
    const authorized = phase.auth.every(key => task.authorization?.[key] === true);
    // Campaign completion is handled by the existing campaign gates. A status
    // string alone does not establish terminal proof for a campaign.
    const remaining = phase.done ? products.filter(p => !phase.done(p)) : products;
    return { phase: phase.id, authorized, recorded_verified: products.length - remaining.length, remaining };
  });
  const current = stages.find(stage => stage.remaining.length) ??
    (selecting && keys.length < count ? stages[0] : undefined);
  const queue = current?.remaining.map(product => {
    const key = product.identity.source_key;
    const itemDir = resolve(dirname(taskPath), 'items', key.split(':')[1]);
    const statePath = resolve(itemDir, 'runtime-state.json');
    const hold = held.has(key);
    const blockerPath = resolve(itemDir, 'evidence', 'listing-category-binding-blocker.json');
    const blocker = current.phase === 'listing' && existsSync(blockerPath) ? read(blockerPath) : null;
    const item = { source_key: key, draft_id: product.identity.draft_id ?? null, held: hold };
    if (!existsSync(statePath)) return { ...item, status: 'runtime_missing' };
    try {
      const status = getNextAction(loadRun(statePath));
      if (status.ids.source_key !== key) throw Error('Runtime source ID mismatch');
      return { ...item, status: status.state, recorded_next_action: status.action,
        intent_id: status.intent_id ?? null, blocked_reasons: [
          ...status.blocked_reasons,
          ...(blocker?.source_key === key && blocker.draft_id === item.draft_id ? [blocker.blocker] : [])
        ] };
    } catch (error) {
      return { ...item, status: 'runtime_unreadable', error: error.message };
    }
  }) ?? [];
  let browser = null;
  if (values['browser-port']) {
    const port = Number(values['browser-port']);
    if (!Number.isInteger(port) || port < 1 || port > 65535) throw Error('Invalid browser port');
    try {
      browser = await inspectErpBrowser(port, keys);
    } catch (error) {
      browser = { status: 'unavailable', error: error.message };
    }
  }
  // This entry point currently verifies prerequisites and the saved ledger.
  // A reachable target and a locally complete ledger cannot attest to a live run.
  const live = {};
  const currentDraft = plan => {
    const state = resolve(dirname(taskPath), 'items', plan.source_key.split(':')[1], 'runtime-state.json');
    if (!existsSync(state)) return plan;
    const run = loadRun(state);
    if (run.listing_recovery?.previous_draft_id !== plan.draft_id ||
        run.identity.source_key !== plan.source_key) return plan;
    return { ...plan, draft_id: run.identity.draft_id };
  };
  let content_execution = null;
  if (values['save-variant-check']) {
    if (!values['chrome-external'] || values['apply-content'] || values.run ||
        domestic_network?.erp?.status !== 'direct' || task.authorization?.publish_products !== true) {
      throw Error('Variant test save requires authorized listing, direct external Chrome and a save-only run');
    }
    const proof = read(resolve(values['save-variant-check']));
    const product = task.products.find(p => p.identity.source_key === proof.source_key);
    if (product?.identity.draft_id !== proof.draft_id) throw Error('Variant test is outside the current batch');
    const dir = resolve(dirname(taskPath), 'items', product.identity.source_product_id, 'evidence');
    const client = await openChrome();
    try {
      const reply = await client.call('mcp__chrome_devtools__list_pages', {});
      const matches = reply.content.flatMap(block => (block.text ?? '').split('\n')).filter(line =>
        line.includes('(https://www.huodingdong.com/member/product/tiktok/edit?id=' + proof.draft_id + '&scene=draft)'));
      const pageId = Number(/^\s*(\d+):/.exec(matches[0] ?? '')?.[1]);
      if (matches.length !== 1 || !Number.isInteger(pageId)) throw Error('Expected one current draft editor');
      const executor = fileURLToPath(new URL('./executor.mjs', import.meta.url));
      const api = eval(execFileSync(process.execPath, [executor, 'emit'], { encoding: 'utf8' }));
      content_execution = [await saveVariantCheck({ api, call: client.call, pageId, evidenceDir: dir, proof })];
    } finally { client.close(); }
  }
  if (values['prepared-receipt']) {
    const saved = read(resolve(values['prepared-receipt']));
    if (saved.batch_id !== task.batch_id || !Array.isArray(saved.content_execution)) {
      throw Error('Preparation receipt belongs to a different batch');
    }
    content_execution = saved.content_execution;
  }
  if (values['apply-content']) {
    if (!contentPlans || !hasChrome || task.authorization?.publish_products !== true) {
      throw Error('Content plan, Chrome entry and listing authorization required');
    }
    if (domestic_network?.erp?.status !== 'direct' || domestic_network?.pdd?.status === 'mixed_or_non_direct') {
      throw Error('ERP direct route must be observed and PDD must not use a proxy');
    }
    const executor = fileURLToPath(new URL('./executor.mjs', import.meta.url));
    const api = eval(execFileSync(process.execPath, [executor, 'emit'], { encoding: 'utf8' }));
    const client = await openChrome();
    try {
      const preparationPlans = values['finish-recovered']
        ? contentPlans.filter(plan => decisions.listing_recovery?.[plan.source_key])
        : contentPlans;
      content_execution = await runBatchContent({ api, call: client.call, taskPath,
        plans: preparationPlans.map(currentDraft), held, recovery: decisions.listing_recovery });
      if (content_execution.some(row => !['verified', 'already_verified'].includes(row.status))) process.exitCode = 2;
    } finally { client.close(); }
  }
  if (values['live-drafts'] || values['live-active'] || values['live-all-status'] || values['live-publish-records'] || values['live-listing-details']) {
    let client;
    try {
      client = await openChrome();
      const result = await client.call('mcp__chrome_devtools__list_pages', {});
      const pages = result.content.flatMap(block => (block.text ?? '').split('\n'));
      if (values['live-listing-details']) {
        if (values['live-price-proof'] && domestic_network?.erp?.status !== 'direct') {
          throw Error('Observed domestic ERP route required for price calculation');
        }
        const executor = fileURLToPath(new URL('./executor.mjs', import.meta.url));
        const api = eval(execFileSync(process.execPath, [executor, 'emit'], { encoding: 'utf8' }));
        const plans = inputs.products.filter(plan => !held.has(plan.source_key)).map(currentDraft);
        if (values['save-price-proof'] && (plans.length !== 1 || task.authorization?.publish_products !== true)) {
          throw Error('Price-save verification requires exactly one authorized draft');
        }
        const records = await observeBatchListings({ api, call: client.call, taskPath, plans, pages,
          verifyPricing: values['live-price-proof'] === true, savePricing: values['save-price-proof'] === true });
        live.listing_details = { status: records.length && records.every(row => !row.errors.length && !row.gaps?.length)
          ? 'verified' : 'needs_adjustment', records };
      }
      if (values['live-publish-records']) {
        try {
          if (!contentPlans) throw Error('Publication record titles require --content-copy');
          const matching = pages.filter(line => line.includes('(https://www.huodingdong.com/member/product/tiktok/publish-record)'))
            .map(line => Number(/^\s*(\d+):/.exec(line)?.[1])).filter(Number.isInteger);
          if (matching.length !== 1) throw Error('Expected one open publication history page');
          const records = await checkPublishRecordTitles({ call: client.call, pageId: matching[0], store: inputs.store.name,
            plans: contentPlans.filter(plan => !held.has(plan.source_key)).map(currentDraft) });
          live.publish_records = { status: records.length && records.every(row => !row.error) ? 'verified' : 'needs_adjustment', records };
        } catch (error) { live.publish_records = { status: 'unavailable', reason: error.message }; }
      }
      for (const [flag, view, path] of [['live-drafts', 'draft', 'publish'], ['live-active', 'active', 'shop-product']]) {
        if (!values[flag] && !(view === 'active' && values['live-all-status'])) continue;
        try {
          const url = 'https://www.huodingdong.com/member/product/tiktok/' + path;
          const matches = pages.filter(line => line.includes('(' + url + ')'))
            .map(line => Number(/^\s*(\d+):/.exec(line)?.[1])).filter(Number.isInteger);
          if (matches.length !== 1) throw Error('Expected one open ERP page: ' + path);
          const pageId = matches[0];
          const all = view === 'active' && values['live-all-status'];
          const statuses = all ? ['ACTIVATE', 'PENDING', 'STOP_SALE', 'SELLER_DEACTIVATED', 'DRAFT', 'DELETED'] : ['ACTIVATE'];
          const records = [];
          for (const status of statuses) {
            if (all) {
              const result = await client.call('mcp__chrome_devtools__evaluate_script', { pageId,
                function: '() => {const v=' + JSON.stringify(status) + ';const x=[...document.querySelectorAll("main input[type=radio]")].filter(e=>e.value===v&&e.closest("label")?.getBoundingClientRect().height);if(x.length!==1)throw Error("Online status control missing");if(!x[0].checked)x[0].closest("label").click();return true;}' });
              if (result.isError) throw Error('Could not select ERP online status: ' + status);
            }
            const subset = all ? keys.filter(key => !held.has(key)) : keys;
            const rows = await checkBatchDrafts({ call: client.call, pageId, sourceKeys: subset, view, onlineStatus: status });
            records.push(...rows.map(row => ({ ...row, online_status_filter: view === 'active' ? status : null })));
          }
          const verified = records.every(row => row.render_verified && (view === 'draft' ? row.matching_rows === 1
            : row.matching_rows === 1 || row.empty));
          live[view] = { status: verified ? 'verified' : 'needs_adjustment', statuses, records };
        } catch (error) {
          live[view] = { status: 'unavailable', reason: error.message };
        }
      }
    } catch (error) {
      live.connection = { status: 'unavailable', reason: error.message };
    } finally { client?.close(); }
    if (Object.values(live).some(check => check.status !== 'verified')) process.exitCode = 2;
  }
  let page_verification = null;
  if (values['verify-pages']) {
    page_verification = await verifyBatchPages({ task, taskPath, checkpoint: resolve(values['verify-pages']),
      pauseAfter: values['pause-page-after'], openChrome });
    if (!page_verification.complete) process.exitCode = 75;
  }
  let execution = null, batch_claim_preview = null, claim_source_readback = null;
  if (values.offline) execution = await runBatch({ task, taskPath, through: values.through, held, inputs, offline: true });
  if (values.run || values['preview-batch-claim']) {
    const preview = values['preview-batch-claim'];
    const readSources = values['read-source-preflight'];
    const nativeSource = hasChrome && !values.adapter && !values['finish-recovered'];
    const intactIntake = nativeSource && values.through === 'selection_collection' && keys.length === count &&
      products.every(({ identity }) => {
        try {
          const state = loadRun(resolve(dirname(taskPath), 'items', identity.source_product_id, 'runtime-state.json'));
          return state.identity.source_key === identity.source_key &&
            state.effects.findLast(effect => effect.action === 'ingest')?.status === 'verified';
        } catch {
          return false;
        }
      });
    const routesReady = domestic_network?.erp?.status === 'direct' &&
      ((!readSources && (preview || intactIntake || values['finish-recovered'])) || domestic_network?.pdd?.status === 'direct');
    const useNativeBrowser = nativeSource && keys.length > 0;
    if (readSources && (!intactIntake || held.size || keys.some(key => !key.startsWith('pdd:')))) {
      throw Error('Source readback requires the complete unheld batch of verified PDD collection records');
    }
    if (preview && (keys.length !== count || held.size)) throw Error('Bulk claim preview requires the complete unheld batch');
    if (preview && !routesReady) throw Error('Domestic direct route to ERP not observed');
    if ((values.adapter || values['finish-recovered'] || useNativeBrowser) && !routesReady) {
      execution = { status: 'paused', reason: 'domestic_routes_not_observed' };
    } else {
      const configuration = values.adapter ? (await import(pathToFileURL(resolve(values.adapter)).href)).default : null;
      const executor = fileURLToPath(new URL('./executor.mjs', import.meta.url));
      const api = values.adapter || values['finish-recovered'] || useNativeBrowser
        ? eval(execFileSync(process.execPath, [executor, 'emit'], { encoding: 'utf8' })) : null;
      if (api && !values.adapter) {
        const createHost = api.createToolHost;
        api.createToolHost = options => createHost({
          writeEvidence({ path, value }) {
            const json = JSON.stringify(value, null, 2) + '\n';
            mkdirSync(dirname(path), { recursive: true });
            writeFileSync(path, json, { encoding: 'utf8', flag: 'wx', mode: 0o600, flush: true });
            if (readFileSync(path, 'utf8') !== json) throw Error('Evidence readback mismatch');
            return path;
          },
          ...options
        });
      }
      let connection, publicationQueries;
      try {
        let adapter = configuration ?? {};
        if ((configuration || values['finish-recovered'] || useNativeBrowser) && hasChrome) {
          const call = async (name, args) => {
            if (name !== 'exec_command') {
              connection ??= Promise.resolve().then(openChrome);
              return (await connection).call(name, args);
            }
            const shell = process.platform === 'win32' ? 'pwsh' : 'sh';
            try {
              const output = execFileSync(shell, [process.platform === 'win32' ? '-Command' : '-c', args.cmd],
                { cwd: args.workdir, encoding: 'utf8', windowsHide: true, timeout: 15000 });
              return { exit_code: 0, output };
            } catch (error) { return { exit_code: error.status ?? 1, output: error.stdout ?? '' }; }
          };
          const workspace = resolve(dirname(executor), '..', '..');
          const plans = values['finish-recovered'] ? { workspace, ...createRecoveredListingPlans({
            call, preparedRows: content_execution, contentPlans: contentPlans.map(currentDraft)
          }) } : configuration ?? { workspace, claimAfterCollection: true,
            ...createHuodingdongSourcePlans({ call, reuseTabs: true, parallelCollection: true, requireSearchOrigin: true,
              onVerificationRequired: sourceKey => process.stderr.write(
                `拼多多货源 ${sourceKey} 需要扫码。请在当前 Chrome 完成验证，恢复商品详情后会自动打开其余页面。\n`) }) };
          if (preview || readSources) {
            const items = products.map(({ identity }) => ({
              source_key: identity.source_key,
              state: loadRun(resolve(dirname(taskPath), 'items', identity.source_product_id, 'runtime-state.json'))
            }));
            if (readSources) {
              const pending = items.filter(({ state }) => !state.effects.some(effect =>
                effect.action === 'claim' && effect.status === 'verified'));
              claim_source_readback = await readBatchClaimEvidence({ task, taskPath, plans, api,
                items: pending, refresh: values.resume });
            }
            if (preview) {
              const checkClaim = createClaimPreflight({ task, taskPath });
              const proof = await plans.prepareClaimBatch({ api, items, task, preview: true });
              batch_claim_preview = { ...proof, eligibility: items.map(({ source_key, state }) => {
                const check = checkClaim(state);
                const projected = check?.summary.missing.length ? { ...state, qualification: null }
                  : check?.qualification ? { ...state, qualification: check.qualification } : state;
                const next = getNextAction(projected);
                return { source_key, ready_to_claim: next.action === 'claim', blocked_reasons: next.blocked_reasons,
                  ...(check && { claim_preflight: check.summary }) };
              }) };
            }
          }
          let listingPlans;
          const listingQueries = () => publicationQueries ??= createBatchPublicationQueries({ api, call, task, taskPath,
            isolatedPages: true });
          const campaignUI = nativeRun && !readSources ? createHuodingdongCampaignUI({ api, call }) : null;
          const promotionProbe = campaignUI && task.authorization.save_product_discount === true
            ? onlineId => campaignUI.probe(onlineId) : undefined;
          const prepareDrafts = async pending => {
            const copyPath = resolve(values['content-copy'] ?? resolve(dirname(taskPath), 'content-copy.json'));
            if (!existsSync(copyPath)) throw Error('Batch content-copy.json is required to edit new drafts');
            const unavailable = [];
            const current = buildContentPlans(taskPath, copyPath, { native: true,
              sourceKeys: new Set(pending.map(row => row.source_key)), onRejected: row => unavailable.push(row) });
            const applied = current.length ? await runBatchContent({ api, call, taskPath, plans: current, held, fresh: true }) : [];
            const rows = [...unavailable, ...applied];
            content_execution = [...new Map([...(content_execution ?? []), ...rows].map(row => [row.source_key, row])).values()];
            const incomplete = rows.filter(row => row.status !== 'verified' || !row.pricing);
            const unresolvedSaves = products.filter(({ identity }) => {
              const state = loadRun(resolve(dirname(taskPath), 'items', identity.source_product_id, 'runtime-state.json'));
              const effect = state.effects.at(-1);
              return effect?.action === 'save' && effect.status !== 'verified';
            }).map(row => row.identity.source_key);
            if (task.execution_policy?.partial_handoff_allowed === false && (incomplete.length || unresolvedSaves.length)) {
              throw Error('Batch draft preparation remains incomplete: ' + [...new Set([
                ...incomplete.map(row => row.source_key), ...unresolvedSaves])].join(', '));
            }
            return createRecoveredListingPlans({ call, fresh: true, preparedRows: rows,
              contentPlans: current, probePromotion: promotionProbe, batchQueries: listingQueries() });
          };
          if (!preview) adapter = createBatchBrowserAdapter({ ...plans, call, claimExisting: readSources,
            ...(campaignUI && createBatchCampaignRunner({ ui: campaignUI })),
            ...(nativeRun && !readSources && {
              deferPublicationReadback: true,
              prepare: async context => {
                if (context.phase !== 'listing') return plans.prepare(context);
                listingPlans ??= prepareDrafts(context.pending);
                return (await listingPlans).prepare(context);
              },
              reconcileListing: async context => {
                const saved = [];
                const entries = [];
                for (const item of context.pending) {
                  const run = loadRun(item.statePath);
                  const intent = run.effects.at(-1);
                  if (intent?.action === 'save') saved.push(item);
                  if (intent?.action === 'publish') entries.push({ sourceKey: item.source_key,
                    draftId: run.identity.draft_id, statePath: item.statePath, intent });
                }
                if (saved.length) await prepareDrafts(saved);
                if (entries.length) await reconcileBatchPublications({ api, queries: listingQueries(), task, entries,
                  probePromotion: promotionProbe, waitForProcessing: context.waitForProcessing,
                  observe: ({ sourceKey, statePath, intent }, receipt) => api.createToolHost({ call, workspace, statePath,
                    evidenceDir: resolve(dirname(statePath), 'batch-evidence'), sourceKey })
                    .effect('publish').observe(receipt, { intent }) });
              }
            }),
            ...(nativeRun && task.defaults?.pdd_cost_price_basis === 'group' && { refreshClaimEvidence: async ({ items }) => {
              claim_source_readback = await readBatchClaimEvidence({ task, taskPath, plans, api, items, refresh: values.resume });
            } }) });
        }
        if (!preview) execution = await runBatch({ task, taskPath, through: values.through, held, adapter, api, inputs,
          listingRecovery: decisions.listing_recovery, initializeSources: nativeSource });
      } finally {
        try { await publicationQueries?.close(); }
        finally { if (connection) (await connection.catch(() => null))?.close(); }
      }
    }
    if (values.run && execution.status !== 'verified') process.exitCode = 2;
  }
  const acceptance = values.accept ? {
    status: execution?.status === 'verified' ? 'verified' : 'incomplete',
    online_stage_execution: execution?.status ?? 'not_requested',
    direct_routes_observed: domestic_network?.pdd?.status === 'direct' && domestic_network?.erp?.status === 'direct',
    browser
  } : null;
  if (acceptance?.status === 'incomplete') process.exitCode = 2;
  if (canRetainChrome && !sessionTask && values.run && values.through === 'flash_sale' &&
      execution?.status === 'verified' && task.metrics?.finished_at) {
    try { chromeSession = { ...chromeSession, released: await localSession().release() }; }
    catch (error) { chromeSession = { ...chromeSession, release_error: error.message }; }
  }
  emit({
    batch_id: task.batch_id, mode: values.run ? 'execute' : 'read_only', started_at: task.metrics?.started_at ?? null,
    current_phase: current?.phase ?? null, stages: stages.map(({ remaining, ...stage }) => ({
      ...stage, remaining: remaining.length
    })), queue, domestic_network, browser, live_drafts: live.draft ?? null, live_active: live.active ?? null,
    live_connection: live.connection ?? null, live_publish_records: live.publish_records ?? null,
    live_listing_details: live.listing_details ?? null, history,
    acceptance, execution, content_execution, inputs: values.inputs ? inputs : null,
    recorded_draft_details: values['draft-details'] ? inspectRecordedDraftDetails(taskPath, task, contentPlans ?? []) : null,
    decisions: { batch_id: task.batch_id, hold: [...held] }, listing_closeout: closeout, page_verification,
    batch_claim_preview,
    ...(chromeSession && { chrome_session: chromeSession }),
    ...(source_selection && { source_selection }),
    ...(claim_source_readback && { claim_source_readback })
  });
}

try {
  await main();
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
} finally {
  if (selectionConnection) (await selectionConnection.catch(() => null))?.close();
}

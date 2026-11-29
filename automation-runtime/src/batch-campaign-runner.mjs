import { createHash, randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { authorizeBatchStage, beginAction, loadRun, observeAction } from './engine.mjs';

const read = file => JSON.parse(readFileSync(file, 'utf8'));
const sha256 = file => createHash('sha256').update(readFileSync(file)).digest('hex');
const atomicWrite = (file, data) => {
  const temp = file + '.' + randomUUID() + '.tmp';
  writeFileSync(temp, JSON.stringify(data, null, 2) + '\n', { flag: 'wx' });
  renameSync(temp, file);
};
const iso = () => new Date().toISOString();

// An existing submission means readback only, including when the original click
// lost its response. The journal is written after all item intents and before
// the one shared business write.
export async function submitCampaignOnce({ file, expected, prepare, begin, submit, read: observe }) {
  let saved;
  if (existsSync(file)) {
    saved = read(file);
    if (JSON.stringify(saved.expected) !== JSON.stringify(expected)) throw Error('Campaign submission scope changed');
  } else {
    const prepared = await prepare();
    const preparationFile = file + '.prepared';
    const recovering = existsSync(preparationFile);
    if (recovering) {
      if (JSON.stringify(read(preparationFile).expected) !== JSON.stringify(expected)) throw Error('Campaign preparation scope changed');
    } else {
      writeFileSync(preparationFile, JSON.stringify({ expected }), { flag: 'wx', flush: true });
    }
    const intents = await begin({ recovering });
    saved = { expected, ...prepared, intents, submitted_at: iso() };
    writeFileSync(file, JSON.stringify(saved, null, 2) + '\n', { flag: 'wx', flush: true });
    await submit(prepared);
  }
  return observe(saved);
}

const phaseAction = phase => phase === 'product_discount' ? 'discount' : 'flash';
const publication = run => run.effects.findLast(effect => effect.action === 'publish');

function onlineMembers(products) {
  return products.map(item => {
    const state = loadRun(item.statePath);
    const effect = publication(state);
    const data = effect?.receipt?.data;
    if (effect?.status !== 'verified' || data.promotion_eligible !== true ||
        state.identity.source_key !== item.source_key || !data.promotion_candidate_ref) {
      throw Error('Verified online and promotion eligibility are required for ' + item.source_key);
    }
    const prices = effect.review?.sku_prices_myr;
    if (!prices?.length || prices.some(value => !Number.isFinite(value) || value <= 0)) {
      throw Error('Verified published SKU prices are required for ' + item.source_key);
    }
    return { item, state, effect, id: data.online_product_id, listPrice: Math.min(...prices) };
  });
}

function terminalMappings(members, action) {
  const previous = action === 'discount' ? 'publish' : 'discount';
  return members.map(({ item, state }) => {
    const effect = state.effects.findLast(effect => effect.action === previous);
    if (effect?.status !== 'verified') throw Error('Upstream batch action is not verified for ' + item.source_key);
    return { source_key: item.source_key, draft_id: state.identity.draft_id, online_product_id: state.identity.online_product_id,
      state_ref: item.statePath, terminal_intent_id: effect.intent_id,
      terminal_evidence_ref: effect.receipt.evidence_ref, terminal_evidence_sha256: sha256(effect.receipt.evidence_ref) };
  });
}

export function createBatchCampaignRunner({ ui }) {
  async function prepareCampaignStage({ task, taskPath, phase, products }) {
    const action = phaseAction(phase);
    const members = onlineMembers(products);
    if (members.every(({ state }) => state.task.authorization[action])) return;
    const ids = members.map(row => row.id);
    if (ids.length !== task.scope.requested_count || new Set(ids).size !== ids.length) throw Error('Incomplete shared campaign scope');
    const dir = resolve(dirname(taskPath), 'evidence');
    mkdirSync(dir, { recursive: true });
    const mapping = terminalMappings(members, action);
    const runtime_statuses = mapping.map(row => ({ ...row, last_intent_id: row.terminal_intent_id,
      state: action === 'discount' ? 'online_ready' : 'discount_ready' }));
    const live = read(taskPath);
    if (live.batch_id !== task.batch_id) throw Error('Campaign parent task changed');
    if (live.authorization[action === 'discount' ? 'save_product_discount' : 'save_flash_sale'] !== true) {
      throw Error('Campaign authorization is not present in the batch task');
    }
    const campaign = live.campaigns.find(row => row.kind === phase);
    if (!campaign) throw Error('Declared campaign policy is missing');
    if (campaign.requested_product_ids?.length && campaign.requested_product_ids.slice().sort().join() !== ids.slice().sort().join()) {
      throw Error('Declared campaign whitelist differs from the verified group');
    }
    campaign.scope_mode ??= 'explicit_ids';
    campaign.requested_product_ids = ids;
    const discount = live.campaigns.find(row => row.kind === 'product_discount');
    const upstream = action === 'discount' ? resolve(dir, 'campaign-ready-online.json') : discount?.result?.evidence_ref;
    if (!upstream) throw Error('The shared discount receipt is required before flash sale');
    if (action === 'discount' && !existsSync(upstream)) {
      atomicWrite(upstream, { batch_id: live.batch_id, observed_at: iso(), parent_target: ids.length,
        online_count: ids.length, promotion_eligible_count: ids.length, runtime_statuses });
    }
    live.current_stage = phase;
    live.workflow_order ??= 'batch_stage_gated';
    live.scope.max_products ??= live.scope.requested_count;
    live.authorization[action] = true;
    live.summary = { ...live.summary, verified_online: ids.length, promotion_eligible_verified: ids.length };
    live.stages.listing = { ...live.stages.listing, status: 'completed', verified_online_count: ids.length,
      promotion_eligible_count: ids.length, ...(action === 'discount' && { result_ref: upstream }) };
    for (const { item, state, effect, id } of members) {
      const p = live.products.find(row => row.identity.source_key === item.source_key);
      Object.assign(p.identity, { draft_id: state.identity.draft_id, online_product_id: id });
      p.runtime_state_ref = item.statePath;
      p.stage_status.listing = 'verified';
      p.online = { ...p.online, status: effect.receipt.data.online_status, promotion_eligible: true,
        verified_at: effect.receipt.observed_at };
    }
    atomicWrite(taskPath, live);
    Object.assign(task, live);
    const projection = resolve(dir, phase + '-authorization-' + randomUUID() + '.json');
    atomicWrite(projection, { kind: 'batch_stage_authorization_projection', batch_id: task.batch_id,
      parent_ref: taskPath, parent_sha256: sha256(taskPath), action, target_count: ids.length,
      observed_at: iso(), mappings: mapping, stage_gate_refs: [{ ref: upstream, sha256: sha256(upstream) }] });
    for (const { state } of members) {
      if (!state.task.authorization[action]) authorizeBatchStage(state, action, { evidence_ref: projection });
    }
  }

  async function runCampaignBatch({ task, taskPath, phase, products, pending }) {
    const action = phaseAction(phase);
    const members = onlineMembers(products);
    const policy = task.campaigns.find(row => row.kind === phase);
    const name = policy.final_name ?? task.batch_id + '-' + (action === 'discount' ? '48' : '49') + 'OFF';
    const dir = resolve(dirname(taskPath), 'evidence');
    const file = resolve(dir, phase + '-submission.json');
    const readbackPath = resolve(dir, phase + '-readback.json');
    if (!existsSync(file) && !existsSync(file + '.prepared') && (pending.length !== members.length || members.some(({ state }) =>
      state.effects.some(effect => effect.action === action)))) {
      throw Error('Campaign scope has prior effects or incomplete authorization; read back before creating an activity');
    }
    const expected = { batch_id: task.batch_id, phase, name, online_ids: members.map(row => row.id) };
    const result = await submitCampaignOnce({ file, expected,
      prepare: () => ui.prepare({ phase, name, members }),
      begin: ({ recovering }) => members.map(({ item }) => {
        const current = loadRun(item.statePath);
        const previous = current.effects.at(-1);
        if (recovering && previous?.action === action && previous.status === 'submitting' && !previous.observations.length) {
          return previous.intent_id;
        }
        return beginAction(current, action).intent_id;
      }),
      submit: proof => ui.submit({ phase, proof }),
      read: async proof => {
        if (existsSync(readbackPath)) {
          const saved = read(readbackPath);
          if (saved.complete && JSON.stringify(saved.expected) === JSON.stringify(expected) &&
              JSON.stringify(saved.intents) === JSON.stringify(proof.intents)) return saved.result;
        }
        return ui.read({ phase, proof, name, members });
      } });
    const final = result.rows.filter(row => row.update_status === '成功');
    const journal = read(file);
    const complete = final.length === members.length && new Set(final.map(row => row.online_product_id)).size === members.length &&
      final.every(row => expected.online_ids.includes(row.online_product_id));
    atomicWrite(readbackPath, { expected, intents: journal.intents, complete, result });
    if (!complete) {
      throw Error('Shared activity result is pending or failed for part of the batch; readback only');
    }
    for (const [index, { item, id }] of members.entries()) {
      const state = loadRun(item.statePath);
      const intent = state.effects.findLast(effect => effect.action === action);
      if (intent?.status === 'verified') continue;
      if (intent?.intent_id !== journal.intents[index]) {
        throw Error('Stored campaign intent differs for ' + item.source_key);
      }
      const evidence_ref = resolve(dir, phase + '-terminal-' + id + '.json');
      const data = { campaign_id: result.campaign_id, online_product_ids: [id],
        discount_off_pct: policy.discount_off_pct, duration: policy.duration, auto_renew: true,
        country: 'MY', store: task.scope.store_name, submitted_ids: [id], success_ids: [id], failures: [], pending_ids: [],
        result_status: 'verified', row_evidence_ref: readbackPath };
      const receipt = { source_key: item.source_key, action, status: 'verified', observed_at: result.observed_at,
        intent_id: intent.intent_id, evidence_ref, data };
      atomicWrite(evidence_ref, receipt);
      observeAction(state, action, receipt);
    }
    closeCampaign({ task, taskPath, phase, products, result });
  }

  function closeCampaign({ task, taskPath, phase, products, result }) {
    const action = phaseAction(phase);
    const members = onlineMembers(products);
    const ids = members.map(row => row.id);
    const effects = members.map(({ state }) => state.effects.findLast(effect => effect.action === action));
    if (effects.some(effect => effect?.status !== 'verified')) return;
    const campaign_id = effects[0].receipt.data.campaign_id;
    if (effects.some(effect => effect.receipt.data.campaign_id !== campaign_id)) throw Error('Shared activity mapping changed');
    const live = read(taskPath);
    const campaign = live.campaigns.find(row => row.kind === phase);
    if (campaign.result?.verified_at) return;
    result ??= read(resolve(dirname(taskPath), 'evidence', phase + '-readback.json')).result;
    if (result.campaign_id !== campaign_id) throw Error('Shared activity readback has a different campaign ID');
    const evidence_ref = resolve(dirname(taskPath), 'evidence', phase + '-terminal.json');
    const runtime_statuses = members.map(({ item, state, id }, index) => ({
      source_key: item.source_key, draft_id: state.identity.draft_id, online_product_id: id, state_ref: item.statePath,
      state: loadRun(item.statePath).snapshot.value, last_intent_id: effects[index].intent_id
    }));
    const verified_at = iso();
    atomicWrite(evidence_ref, { ...result, batch_id: live.batch_id, campaign_id, observed_at: verified_at,
      parent_target: ids.length, ...(action === 'discount' && { discount_success_count: ids.length }),
      success_ids: ids, runtime_statuses });
    campaign.campaign_id = campaign_id;
    campaign.final_name = result.name;
    campaign.schedule = { start: result.dates[0], end: result.dates[1], timezone: task.scope.timezone };
    campaign.result = { submitted_ids: ids, success_ids: ids, pending_ids: [], failures: [], evidence_ref, verified_at };
    live.stages[phase] = { ...live.stages[phase], status: 'completed', verified_count: ids.length, result_ref: evidence_ref };
    for (const product of live.products) product.stage_status[action] = 'verified';
    if (action === 'flash') {
      live.metrics = { ...live.metrics, finished_at: verified_at,
        elapsed_seconds: (Date.parse(verified_at) - Date.parse(live.metrics.started_at)) / 1000 };
    }
    atomicWrite(taskPath, live);
    Object.assign(task, live);
  }

  return { prepareCampaignStage, runCampaignBatch, reconcileCampaign: runCampaignBatch, closeCampaign };
}

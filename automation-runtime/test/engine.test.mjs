import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, writeFileSync, readFileSync, rmSync, unlinkSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawn, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createRun, getNextAction, recordMaterials, recordQualification, selectSource, beginAction, observeAction, saveRun, loadRun } from '../src/engine.mjs';
import * as engine from '../src/engine.mjs';
import {buildReceipt,createPublicationReconciler} from '../src/receipts.mjs';
import {boundListing} from '../test-support/listing-proof.mjs';
import {createErpStages} from '../src/erp-stages.mjs';
import { createBatchBrowserAdapter } from '../src/batch-browser-adapter.mjs';
import { closeBatchListing } from '../src/batch-closeout.mjs';
import { buildBatchReport } from '../src/batch-ledger.mjs';
import { runBatch } from '../src/batch-runner.mjs';

function fixture(t, source = {platform:'pdd',product_id:'1025752580620'}) {
  const dir=mkdtempSync(join(tmpdir(),'workflow-test-')); t.after(()=>rmSync(dir,{recursive:true,force:true}));
  const file=(name,data={test_fixture:true})=>{const p=join(dir,name);writeFileSync(p,JSON.stringify(data));return p;};
  const proof=file('proof.json');
  const parent=file('parent.json',{scope:{listing_country:'MY',store_name:'AutoRide.-MY',multi_country_sales:false,publication_limit:50},products:[]});
  const task={batch_id:'test-one',scope:{country:'MY',store:'AutoRide.-MY',multi_country:false,max_products:1},source,
    authorization:{collect:true,claim:true,publish:true,discount:true,flash:true,source_ref:proof},parent_task_ref:parent,pending_source_keys:[],pending_source_refs:[]};
  const sourceKey='pdd:1025752580620';
  const sourceRef=file('source.json',{platform:'pdd',goodsId:'1025752580620'});
  const materials={source_key:sourceKey,observed_at:'2026-11-10T00:00:01Z',evidence_ref:proof,source_ref:sourceRef,manifest_ref:file('manifest.json'),main_images:5,detail_images:0,videos:0,download_failures:[],gallery_coverage_verified:true};
  const qualification={source_key:sourceKey,observed_at:'2026-11-10T00:00:01Z',evidence_ref:proof,
    sku:{label:'complete two-piece kit',unit_count:2,complete:true,cost_cny:20,price_basis:'group-buy, 2 units',conditions_verified:true},
    logistics:{weight_kg:0.3,estimated:false,provenance_ref:proof,estimate_authorization:null},
    images:{clean_main_image_refs:Array.from({length:5},(_,i)=>file('image-'+i+'.jpg')),visual_review_ref:proof,distinct_content_verified:true,matching_clean_verified:true}};
  const listing={source_key:sourceKey,observed_at:'2026-11-10T00:00:03Z',evidence_ref:proof,draft_id:'4001',country:'MY',store:'AutoRide.-MY',multi_country:false,currency:'MYR',price_template:'跨境 马来西亚',warehouse:'鑫标(手动管理)',stock_per_sku:1000,enabled_sku_count:1,sku_prices_myr:[40],weight_saved_readback:true,
    checks:Object.fromEntries(['category_attributes','title_description','images_visual','main_image_count_and_order','sku_enabled_and_image_binding','logistics','pricing','warehouse_stock','my_only'].map(k=>[k,'verified'])),accepted_exceptions:[]};
  const receipt=(data,status='verified')=>({source_key:sourceKey,observed_at:'2026-11-10T00:00:04Z',evidence_ref:proof,status,data:data?.audit_status==='APPROVED'?{...data,online_row_evidence_ref:data.online_row_evidence_ref??file('online-row.json',{source_key:sourceKey,draft_id:data.draft_id,online_product_id:data.online_product_id}),promotion_candidate_ref:data.promotion_candidate_ref??file('promotion-row.json',{source_key:sourceKey,online_product_id:data.online_product_id})}:data});
  const f={dir,file,proof,parent,task,materials,qualification,listing,receipt,state:join(dir,'state.json')};f.listing=boundListing(f).listing;return f;
}
function ready(t) { const f=fixture(t);const run=createRun(f.task,{now:'2026-11-10T00:00:00Z'});recordMaterials(run,f.materials);recordQualification(run,f.qualification);saveRun(run,f.state);return {...f,run}; }
function toDraft(f) {beginAction(f.run,'ingest',{now:'2026-11-10T00:00:02Z'});observeAction(f.run,'ingest',f.receipt({collected:true,record_id:'3001',source_platform:'pdd',source_product_id:'1025752580620',collection_status:'success',row_evidence_ref:f.proof}));beginAction(f.run,'claim');observeAction(f.run,'claim',f.receipt({draft_id:'4001',country:'MY',store:'AutoRide.-MY'}));}
function toOnline(f) {toDraft(f);beginAction(f.run,'publish',{evidence:f.listing});observeAction(f.run,'publish',f.receipt({draft_id:'4001',online_product_id:'9007199254740993123',audit_status:'APPROVED',online_status:'ACTIVATE',promotion_eligible:true}));}

test('an approved on-sale row without SKU proof stays pending in the ledger, report and batch', async t => {
  const f = ready(t), sourceId = '1025752580620', sourceKey = 'pdd:' + sourceId, onlineId = '9007199254740993123';
  toDraft(f);
  beginAction(f.run, 'publish', { evidence: f.listing, now: '2026-11-10T00:00:03Z' });
  const online = f.file('online-list.json', { records: [{ itemId: onlineId, collectProductId: '4001', sourceId,
    shopName: 'AutoRide.-MY', region: 'MY', itemStatus: 'ACTIVATE', auditStatus: 'APPROVED' }] });
  observeAction(f.run, 'publish', f.receipt({ draft_id: '4001', online_product_id: onlineId,
    online_status: 'ACTIVATE', audit_status: 'APPROVED', platform_request_pending: false,
    publication_phase: 'online_promotion_qualification_unknown', online_row_evidence_ref: online }, 'pending'));
  const itemDir = join(f.dir, 'items', sourceId);
  mkdirSync(itemDir, { recursive: true });
  writeFileSync(join(itemDir, 'runtime-state.json'), readFileSync(f.state));
  const task = { batch_id: 'batch-audit', scope: { ...JSON.parse(readFileSync(f.parent)).scope, requested_count: 1 },
    authorization: { collect: true, claim_drafts: true, publish_products: true },
    products: [{ identity: { source_key: sourceKey, source_product_id: sourceId, draft_id: '4001' },
      stage_status: { listing: 'pending' } }],
    metrics: { started_at: '2026-11-10T00:00:02Z' }, stages: { listing: { status: 'pending' } } };
  writeFileSync(f.parent, JSON.stringify(task));
  const result = closeBatchListing(task, f.parent);
  assert.equal(result.status, 'pending');
  assert.deepEqual(result.totals, { requested: 1, online_count: 1, online_verified: 0, failed: 0, pending: 1 });
  assert.equal(result.records[0].online_product_id, onlineId);
  assert.equal(result.records[0].reason, 'online_sku_check_required');
  assert.equal(result.finished_at, null);
  assert.equal(task.metrics.finished_at, undefined);
  const report = buildBatchReport({ task, taskPath: f.parent });
  assert.equal(report.rows[0].listing.status, 'online_sku_check_required');
  assert.equal(report.rows[0].listing.online_product_id, onlineId);
  assert.equal(report.totals.online_skus_verified, 0);
  const batch = await runBatch({ task, taskPath: f.parent, through: 'listing', held: new Set(), offline: true });
  const listing = batch.stages.find(stage => stage.phase === 'listing');
  assert.equal(listing.status, 'paused');
  assert.equal(listing.records[0].observed_online_product_id, onlineId);
  assert.equal(readFileSync(f.parent, 'utf8'), JSON.stringify(task));
});

test('native PDD intake claims with verified SKU and logistics proof before image review', t => {
  const f = fixture(t);
  const run = createRun({ ...f.task, collection_before_qualification: true });
  saveRun(run, f.state);
  assert.equal(getNextAction(run).action, 'ingest');
  beginAction(run, 'ingest', { now: '2026-11-10T00:00:02Z' });
  assert.equal(getNextAction(loadRun(f.state)).action, 'reconcile');
  observeAction(run, 'ingest', f.receipt({ collected: true, record_id: '3001', source_platform: 'pdd',
    source_product_id: '1025752580620', collection_status: 'success', row_evidence_ref: f.proof }));
  const resumed = loadRun(f.state);
  assert.equal(getNextAction(resumed).state, 'erp_ready');
  assert.equal(getNextAction(resumed).action, null);
  assert.throws(() => beginAction(resumed, 'claim'), /qualification_unverified/);
  recordQualification(resumed, { ...f.qualification, images: undefined });
  const qualified = loadRun(f.state);
  assert.equal(qualified.materials, null);
  assert.equal(qualified.qualification.images, undefined);
  assert.equal(getNextAction(qualified).action, 'claim');
  beginAction(qualified, 'claim');
  observeAction(qualified, 'claim', f.receipt({ draft_id: '4001', country: 'MY', store: 'AutoRide.-MY' }));
  const draft = loadRun(f.state);
  assert.equal(draft.identity.draft_id, '4001');
  assert.throws(() => beginAction(draft, 'publish', { evidence: {
    ...f.listing, checks: { ...f.listing.checks, images_visual: 'not_checked' }
  } }), /images_visual/);
});

test('non-native intake still needs source image review before collection', t => {
  const f = fixture(t);
  const run = createRun(f.task);
  recordMaterials(run, f.materials);
  assert.throws(() => recordQualification(run, { ...f.qualification, images: undefined }), /images/);
  assert.equal(getNextAction(run).action, null);
  assert.ok(getNextAction(run).blocked_reasons.includes('qualification_unverified'));
});

test('native intake launches ready tabs together and clears once after their receipts', async t => {
  const f = fixture(t);
  const requestedCount = 50;
  const pending = Array.from({ length: requestedCount }, (_, i) => {
    const product_id = String(100 + i);
    const statePath = join(f.dir, product_id + '.json');
    saveRun(createRun({ ...f.task, source: { platform: 'pdd', product_id }, collection_before_qualification: true }), statePath);
    return { source_key: 'pdd:' + product_id, statePath, next: { action: 'ingest' } };
  });
  const opened = [], clicked = [], verified = [];
  let cleared = 0;
  let finishReceipts;
  const allClicked = new Promise(resolve => { finishReceipts = resolve; });
  let firstReady = false;
  const adapter = createBatchBrowserAdapter({ call: () => {}, workspace: f.dir, parallelCollection: true,
    async waitForFirstSource() { await Promise.resolve(); firstReady = true; },
    claimAfterCollection: true, prepare: async ({ item }) => {
      assert.ok(firstReady);
      opened.push(item.source_key);
      if (item === pending[0]) throw Error('source verification required');
      return { cacheControl: { selector: '#cache' } };
    } });
  const api = { createToolHost: () => ({ effect: () => ({}) }), createExecutor: () => ({}), createStages: () => ({}),
    helpers: { createCheckedRunner: () => ({}) }, createSourceStages: () => ({
      async runCollection(options) {
        await options.beforeSubmit();
        assert.equal(opened.length, requestedCount);
        assert.equal(options.deferCacheCleanup, true);
        assert.equal(typeof options.canClearCache, 'function');
        clicked.push(options.sourceKey);
        if (clicked.length === requestedCount - 1) finishReceipts();
        await allClicked;
        verified.push(options.sourceKey);
        return { results: { submit_and_verify: { status: 'verified' } } };
      },
      clearCollectionCache() { assert.deepEqual(verified, clicked); cleared++; }
    }) };
  await assert.rejects(adapter.selection_collection({ api, phase: 'selection_collection', pending,
    products: pending, task: { scope: { requested_count: requestedCount } } }), /source verification required/);
  assert.equal(clicked.length, requestedCount - 1);
  assert.equal(cleared, 1);
});

test('a confirmed failed publish cannot be downgraded to unknown or silently retried',t=>{
 const f=ready(t);toDraft(f);beginAction(f.run,'publish',{evidence:f.listing});
 observeAction(f.run,'publish',f.receipt({draft_id:'4001',code:'12038002',reason:'主图上传数据为空'},'failed'));
 const before=readFileSync(f.state,'utf8');
 assert.throws(()=>observeAction(f.run,'publish',f.receipt(null,'unknown')),/failed|terminal|review/i);
 assert.equal(readFileSync(f.state,'utf8'),before);assert.equal(getNextAction(f.run).action,null);
 assert.throws(()=>beginAction(f.run,'publish',{evidence:f.listing}),/review|blocked/i);
});
test('publish failures and partial online observations retain the exact claimed draft',t=>{
 const f=ready(t);toDraft(f);beginAction(f.run,'publish',{evidence:f.listing});
 assert.throws(()=>observeAction(f.run,'publish',f.receipt({draft_id:'999',code:'12038002',reason:'主图上传数据为空'},'failed')),/draft/i);
 assert.throws(()=>observeAction(f.run,'publish',f.receipt({draft_id:'4001',reason:' '},'failed')),/reason/i);
 observeAction(f.run,'publish',f.receipt({draft_id:'4001',online_product_id:'9007199254740993123',publication_phase:'online_awaiting_promotion',platform_request_pending:false},'pending'));
 const status=getNextAction(loadRun(f.state));assert.equal(status.action,'reconcile');assert.equal(status.publication.publication_phase,'online_awaiting_promotion');assert.equal(status.publication.platform_request_pending,false);assert.equal(status.publication.online_product_id,'9007199254740993123');
});

test('bound listing proof blocks changed reviewed images before a publication intent can persist',t=>{
 const f=ready(t);toDraft(f);const {listing}=boundListing(f);listing.content_binding.observed.main_images[0].complete=false;
 const before=readFileSync(f.state,'utf8');assert.throws(()=>beginAction(f.run,'publish',{evidence:listing}),/image|readback/i);assert.equal(readFileSync(f.state,'utf8'),before);
});
test('bound listing proof verifies saved logistics and local image bytes rather than unchecked declarations',t=>{
 const f=ready(t);toDraft(f);const {listing,plan,saved}=boundListing(f);
 writeFileSync(plan.image_manifest[0].content_ref,'changed bytes');assert.throws(()=>beginAction(f.run,'publish',{evidence:listing}),/image|hash|content/i);
 const fresh=boundListing(f);writeFileSync(fresh.saved.evidence_ref,JSON.stringify({...saved,weight_kg:9}));assert.throws(()=>beginAction(f.run,'publish',{evidence:fresh.listing}),/logistics|saved|hash/i);
});
test('bound publication review retains integrity across restore and referenced evidence changes',t=>{
 const f=ready(t);toDraft(f);const {listing,saved}=boundListing(f);const intent=beginAction(f.run,'publish',{evidence:listing});
 assert.ok(intent.review_integrity);assert.equal(getNextAction(loadRun(f.state)).action,'reconcile');
 writeFileSync(saved.evidence_ref,JSON.stringify({...saved,weight_kg:9}));assert.throws(()=>loadRun(f.state),/integrity|hash|logistics/i);
});
test('a bound estimated weight cannot replace the original product-specific authorized weight',t=>{
 const f=ready(t);toDraft(f);const {listing}=boundListing(f);const p=listing.content_binding.prepared;
 p.plan.logistics.estimated=true;p.plan.logistics.authorization_source_key=listing.source_key;p.review.approved_plan=structuredClone(p.plan);
 assert.throws(()=>beginAction(f.run,'publish',{evidence:listing}),/weight|authorization/i);
});
test('new publish intents cannot drop the content binding to take a legacy compatibility path',t=>{
 const f=ready(t);toDraft(f);const {listing}=boundListing(f);delete listing.content_binding;
 assert.throws(()=>beginAction(f.run,'publish',{evidence:listing}),/content|bound|review/i);
});
function draftDetailForListing(f, listing) {
 const p=listing.content_binding.prepared.plan,sku=p.sku_mapping[0];
 const response={type:'SUCCESS',code:'200',bean:{id:p.draft_id,sourceInfo:{sourcePlatformCode:'pdd',sourceId:p.source_key.slice(4)},platformInfo:{region:'MY',shopName:'AutoRide.-MY'},itemInfo:{itemName:p.title,weight:String(p.logistics.weight_kg),dimension:{packageLength:'30',packageWidth:'20',packageHeight:'4'},image:{imageUrlList:p.images},tierVariation:[{name:'Option',optionList:[{option:sku.label,image:{imageUrl:sku.image_url}}]}],model:[{sourceModelId:sku.source_sku_id,modelName:sku.label,modelStatus:'1',tierIndex:[0],priceInfo:[{currency:'MYR',originalPrice:40,currentPrice:20,sourceCurrentPrice:20,sourceCurrency:'CNY'}],stockInfo:[{stockLocationId:'actual-stock-location',currentStock:1000}]}]}}};
 const ref=f.file('draft-detail.json',response),detail=createErpStages({}).prepareDraftDetailEvidence({source_key:p.source_key,draft_id:p.draft_id,observed_at:'2026-11-10T00:00:02Z',evidence_ref:ref,content_sha256:createHash('sha256').update(readFileSync(ref)).digest('hex'),response});
 listing.content_binding.observed.detail_evidence=structuredClone(detail);listing.content_binding.observed.detail_verification={identity_and_fields:true,options_and_all_sku_rows:true};return {response,ref,detail};
}
for(const tamper of ['hash','projection'])test('bound draft detail rejects forged '+tamper+' before a publication intent',t=>{
 const f=ready(t);toDraft(f);const {listing}=boundListing(f);draftDetailForListing(f,listing);const proof=listing.content_binding.observed.detail_evidence;
 if(tamper==='hash')proof.content_sha256='0'.repeat(64);else proof.projection.sku_mapping[0].source_sku_id='forged-id';
 const before=readFileSync(f.state,'utf8');assert.throws(()=>beginAction(f.run,'publish',{evidence:listing}),/detail|projection|hash|integrity/i);assert.equal(readFileSync(f.state,'utf8'),before);
});
test('bound draft detail uses actual response projection and restores with its independent file',t=>{
 const f=ready(t);toDraft(f);const {listing}=boundListing(f);const {ref}=draftDetailForListing(f,listing);
 const actual=engine.readDraftDetailEvidence({source_key:listing.source_key,draft_id:listing.draft_id,observed_at:'2026-11-10T00:00:02Z',evidence_ref:ref});
 assert.deepEqual(actual,listing.content_binding.observed.detail_evidence);assert.equal(actual.projection.sku_mapping[0].price_myr,40);assert.equal(actual.projection.sku_mapping[0].source_price,20);
 const intent=beginAction(f.run,'publish',{evidence:listing});assert.ok(intent.review_integrity);assert.equal(loadRun(f.state).effects.at(-1).intent_id,intent.intent_id);
 const stored=JSON.parse(readFileSync(ref,'utf8'));stored.bean.itemInfo.model[0].priceInfo[0].originalPrice=99;writeFileSync(ref,JSON.stringify(stored));assert.throws(()=>loadRun(f.state),/detail|hash|integrity/i);
});
for(const change of ['price','unchecked_mapping','gap'])test('bound draft detail blocks current '+change+' mismatch',t=>{
 const f=ready(t);toDraft(f);const {listing}=boundListing(f);draftDetailForListing(f,listing);const observed=listing.content_binding.observed;
 if(change==='price'){observed.sku_mapping[0].price_myr=41;listing.sku_prices_myr=[41];}
 else if(change==='unchecked_mapping')observed.detail_verification.options_and_all_sku_rows=false;
 else observed.observation_gaps=['warehouse'];
 assert.throws(()=>beginAction(f.run,'publish',{evidence:listing}),/detail|gap|mapping|price/i);
});
test('legacy publication intents remain readable without creating a replacement intent',t=>{
 const f=ready(t);toDraft(f);const intent=beginAction(f.run,'publish',{evidence:f.listing});
 const disk=JSON.parse(readFileSync(f.state,'utf8')),last=disk.effects.at(-1);delete last.review.content_binding;delete last.review_integrity;
 writeFileSync(f.state,JSON.stringify(disk));const before=readFileSync(f.state,'utf8'),restored=loadRun(f.state),next=getNextAction(restored);
 assert.equal(next.action,'reconcile');assert.equal(next.target_action,'publish');assert.equal(restored.effects.at(-1).intent_id,intent.intent_id);
 assert.throws(()=>beginAction(restored,'publish',{evidence:f.listing}),/unresolved|pending|reconcile/i);assert.equal(readFileSync(f.state,'utf8'),before);
});
test('approved online reconciliation retains and validates both independent actual evidence files',t=>{
 const f=ready(t);toDraft(f);const {listing}=boundListing(f);const intent=beginAction(f.run,'publish',{evidence:listing});
 const observed=createPublicationReconciler().normalize({sourceKey:listing.source_key,draftId:listing.draft_id,intentId:intent.intent_id,readback:{source_key:listing.source_key,draft_id:listing.draft_id,intent_id:intent.intent_id,country:'MY',store:'AutoRide.-MY',observed_at:'2026-11-10T00:00:05Z',evidence_ref:f.proof,request_and_render_verified:true,rows:[{source_key:listing.source_key,draft_id:listing.draft_id,status:'online',online_product_id:'9007199254740993123',audit_status:'APPROVED',online_status:'ACTIVE',promotion_eligible:true,online_row_evidence_ref:join(f.dir,'missing-online.json'),promotion_candidate_ref:join(f.dir,'missing-candidate.json')}]}});
 const receipt=buildReceipt({action:'publish',...observed,evidence_ref:f.proof});assert.throws(()=>observeAction(f.run,'publish',receipt),/missing/i);
});

test('null source can be initialized but no write is permitted before qualification and materials',t=>{
  const f=fixture(t,null);const run=createRun(f.task);assert.equal(getNextAction(run).action,null);assert.ok(getNextAction(run).blocked_reasons.includes('source_unknown'));
  selectSource(run,{platform:'pdd',product_id:'1025752580620'});recordMaterials(run,f.materials);assert.equal(getNextAction(run).action,null);assert.throws(()=>beginAction(run,'claim'));
});
test('qualified complete conditional quote unlocks ingestion, never claim from materials alone',t=>{
  const f=ready(t);assert.equal(getNextAction(f.run).action,'ingest');assert.throws(()=>beginAction(f.run,'claim'));
  const bad=structuredClone(f.qualification);bad.logistics.estimated=true;assert.throws(()=>recordQualification(f.run,bad));
});
test('pending intent is durable before caller acts; restart and timeout only reconcile',t=>{
  const f=ready(t);saveRun(f.run,f.state);const intent=beginAction(f.run,'ingest',{now:'2026-11-10T00:00:02Z',timeout_ms:180000});
  const disk=JSON.parse(readFileSync(f.state));assert.equal(disk.effects[0].intent_id,intent.intent_id);assert.equal(disk.effects[0].deadline,'2026-11-10T00:03:02.000Z');
  const restored=loadRun(f.state);assert.throws(()=>beginAction(restored,'ingest'));const next=getNextAction(restored,'2026-11-10T00:05:02Z');assert.equal(next.action,'reconcile');assert.equal(next.effect_status,'unknown');assert.equal(restored.effects[0].status,'submitting');
  observeAction(restored,'ingest',f.receipt(null,'unknown'));assert.throws(()=>beginAction(restored,'ingest'));
});
test('CAS prevents two restored processes from committing distinct ingestion intents',t=>{
  const f=ready(t);saveRun(f.run,f.state);const first=loadRun(f.state);const stale=loadRun(f.state);beginAction(first,'ingest');assert.throws(()=>beginAction(stale,'ingest'),/revision|concurrent|conflict/i);assert.equal(loadRun(f.state).effects.length,1);
});
test('history-derived pending exclusions cannot be omitted on init or removed on restore',t=>{
  const f=fixture(t,null);const pending=f.file('pending.json',{source_key:'pdd:415477671068',status:'waiting'});const parent=JSON.parse(readFileSync(f.parent));parent.stages={selection_collection:{diagnostic_result_ref:pending}};writeFileSync(f.parent,JSON.stringify(parent));
  assert.throws(()=>createRun(f.task),/pending/i);f.task.pending_source_keys=['pdd:415477671068'];const run=createRun(f.task);assert.throws(()=>selectSource(run,{platform:'pdd',product_id:'415477671068'}),/pending/i);
  saveRun(run,f.state);const disk=JSON.parse(readFileSync(f.state));disk.task.pending_source_keys=[];writeFileSync(f.state,JSON.stringify(disk));assert.throws(()=>loadRun(f.state),/pending/i);
});
test('publication cap is refreshed from parent on restore and again before publish',t=>{
  const f=ready(t);toDraft(f);saveRun(f.run,f.state);const parent=JSON.parse(readFileSync(f.parent));parent.scope.publication_limit=1;parent.products=[{identity:{source_key:'pdd:88',online_product_id:'88'},online:{verified_at:'2026-11-10',status:'ACTIVATE'}}];writeFileSync(f.parent,JSON.stringify(parent));
  const restored=loadRun(f.state);assert.ok(getNextAction(restored).blocked_reasons.includes('parent_publication_cap_reached'));assert.throws(()=>beginAction(restored,'publish',{evidence:f.listing}),/cap/i);
});
test('listing proof and exact source/draft ID mapping are mandatory for online verification',t=>{
  const f=ready(t);toDraft(f);assert.throws(()=>beginAction(f.run,'publish'));const wrong=structuredClone(f.listing);wrong.draft_id='999';assert.throws(()=>beginAction(f.run,'publish',{evidence:wrong}));beginAction(f.run,'publish',{evidence:f.listing});
  assert.throws(()=>observeAction(f.run,'publish',f.receipt({draft_id:'999',online_product_id:'9999',audit_status:'APPROVED',online_status:'ACTIVATE',promotion_eligible:true})));assert.equal(f.run.identity.online_product_id,null);
});
test('promotion must cover the exact online ID and preserve the fixed discount',t=>{
  const f=ready(t);toOnline(f);beginAction(f.run,'discount');const data={campaign_id:'5001',online_product_ids:['9007199254740993123'],discount_off_pct:48,duration:{value:6,unit:'calendar_month'},auto_renew:true,country:'MY',store:'AutoRide.-MY',submitted_ids:['9007199254740993123'],success_ids:['9007199254740993123'],pending_ids:[],failures:[],result_status:'verified',row_evidence_ref:f.proof};
  assert.throws(()=>observeAction(f.run,'discount',f.receipt({...data,online_product_ids:['999']})));assert.throws(()=>observeAction(f.run,'discount',f.receipt({...data,discount_off_pct:49})));observeAction(f.run,'discount',f.receipt(data));beginAction(f.run,'flash');observeAction(f.run,'flash',f.receipt({...data,campaign_id:'5002',discount_off_pct:49,duration:{value:3,unit:'day'}}));assert.equal(getNextAction(f.run).state,'complete');
});
test('restoring an inconsistent terminal snapshot is rejected rather than inventing success',t=>{
  const f=ready(t);saveRun(f.run,f.state);const disk=JSON.parse(readFileSync(f.state));disk.snapshot.value='complete';writeFileSync(f.state,JSON.stringify(disk));assert.throws(()=>loadRun(f.state),/snapshot|ledger/i);
});

export {fixture,ready,toDraft,toOnline};

test('library refuses begin if the caller has not bound a durable state file',t=>{
  const f=fixture(t);const run=createRun(f.task);recordMaterials(run,f.materials);recordQualification(run,f.qualification);assert.throws(()=>beginAction(run,'ingest'),/durable|persist|state file/i);
});

test('CLI creates a null-source record, reports blockers, and protects existing state',t=>{
  const f=fixture(t,null);const taskRef=f.file('task.json',f.task);const cli=fileURLToPath(new URL('../bin/workflow.mjs',import.meta.url));
  const invoke=args=>spawnSync(process.execPath,[cli,...args],{encoding:'utf8'});
  const first=invoke(['init','--task',taskRef,'--state',f.state]);assert.equal(first.status,0,first.stderr);assert.equal(JSON.parse(first.stdout).state,'preflight');assert.equal(JSON.parse(first.stdout).action,null);
  const duplicate=invoke(['init','--task',taskRef,'--state',f.state]);assert.equal(duplicate.status,1);assert.match(duplicate.stderr,/exists|overwrite/);
  const selected=invoke(['select-source','--state',f.state,'--platform','pdd','--product-id','1025752580620']);assert.equal(selected.status,0,selected.stderr);assert.equal(JSON.parse(selected.stdout).ids.source_key,'pdd:1025752580620');
});

test('a full parent publication budget blocks selection and ingestion rather than consuming new work',t=>{
  const f=fixture(t,null);const parent=JSON.parse(readFileSync(f.parent));parent.scope.publication_limit=1;parent.products=[{identity:{source_key:'pdd:77',online_product_id:'77'},stage_status:{listing:'verified'}}];writeFileSync(f.parent,JSON.stringify(parent));
  const run=createRun(f.task);assert.ok(getNextAction(run).blocked_reasons.includes('parent_publication_cap_reached'));assert.throws(()=>selectSource(run,{platform:'pdd',product_id:'1025752580620'}),/cap/i);
});

test('pilot-only online IDs and aggregate parent ceiling consume the same publication budget',t=>{
  const f=fixture(t,null);const added=Array.from({length:10},(_,i)=>String(100+i));
  const pilot=f.file('pilot.json',{scope:{maximum_new_publications:10,maximum_parent_verified_plus_inflight_during_pilot:11},baseline_existing_online_ids:['77'],online_ids:added,counts:{new_verified_online:10},products:[]});
  const parent=JSON.parse(readFileSync(f.parent));parent.products=[{identity:{source_key:'pdd:77',online_product_id:'77'},stage_status:{listing:'verified'}}];parent.progress={verified_online_today:11};parent.pilot_ref=pilot;writeFileSync(f.parent,JSON.stringify(parent));
  const next=getNextAction(createRun(f.task));assert.equal(next.safety.remaining_publications,0);assert.ok(next.blocked_reasons.includes('parent_publication_cap_reached'));
});
test('inconsistent pilot publication counts block and pilot inflight identities are deduplicated',t=>{
  const f=fixture(t,null);const pilot=f.file('pilot.json',{scope:{maximum_new_publications:10,maximum_parent_verified_plus_inflight_during_pilot:11},baseline_existing_online_ids:[],online_ids:[],counts:{new_verified_online:1},products:[]});
  const parent=JSON.parse(readFileSync(f.parent));parent.pilot_ref=pilot;writeFileSync(f.parent,JSON.stringify(parent));
  assert.equal(getNextAction(createRun(f.task)).safety.remaining_publications,0);
  const data=JSON.parse(readFileSync(pilot));data.counts.new_verified_online=0;data.inflight_source_keys=['pdd:9','pdd:9'];data.scope.maximum_new_publications=1;writeFileSync(pilot,JSON.stringify(data));
  const next=getNextAction(createRun(f.task));assert.equal(next.safety.parent_inflight,1);assert.equal(next.safety.remaining_publications,0);
});

test('two real CLI processes can persist only one external intent for the same state',async t=>{
  const f=ready(t);const cli=fileURLToPath(new URL('../bin/workflow.mjs',import.meta.url));
  const attempt=()=>new Promise((resolve,reject)=>{const child=spawn(process.execPath,[cli,'begin','--state',f.state,'--action','ingest'],{stdio:['ignore','pipe','pipe']});let stdout='',stderr='';child.stdout.on('data',x=>stdout+=x);child.stderr.on('data',x=>stderr+=x);child.on('error',reject);child.on('exit',status=>resolve({status,stdout,stderr}));});
  const results=await Promise.all([attempt(),attempt()]);assert.deepEqual(results.map(x=>x.status).sort(),[0,1]);assert.equal(loadRun(f.state).effects.length,1);assert.equal(results.filter(x=>x.stdout.includes('intent_id')).length,1);
});

test('publish may preserve unknown audit when separate on-sale and candidate evidence files exist',t=>{
  const f=ready(t);toDraft(f);beginAction(f.run,'publish',{evidence:f.listing});
  const candidate=f.file('promotion-candidate.json',{online_product_ids:['1738472803709650774'],candidate_visible:true});
  const row=f.file('online-row.json',{online_product_id:'1738472803709650774',status_tab:'在售中'});
  const data={draft_id:'4001',online_product_id:'1738472803709650774',audit_status:null,audit_status_observation:'not_exposed',online_status:'ACTIVE',online_status_text:'在售中',promotion_eligible:true,promotion_candidate_ref:candidate,online_row_evidence_ref:row};
  assert.throws(()=>observeAction(f.run,'publish',f.receipt({...data,promotion_candidate_ref:join(f.dir,'missing-candidate.json')})),/missing/i);
  assert.throws(()=>observeAction(f.run,'publish',f.receipt({...data,draft_id:'999'})),/Draft/i);
  observeAction(f.run,'publish',f.receipt(data));const restored=loadRun(f.state);
  assert.equal(getNextAction(restored).action,'discount');assert.equal(restored.effects.at(-1).receipt.data.audit_status,null);assert.equal(restored.identity.online_product_id,'1738472803709650774');
});

const fileHash=path=>createHash('sha256').update(readFileSync(path)).digest('hex');
function batchProjectionFixture(t,{action='discount',pendingPeer=false}={}) {
 const f=fixture(t),parent={batch_id:'projection-parent',workflow_order:'batch_stage_gated',current_stage:'product_discount',scope:{listing_country:'MY',store_name:'AutoRide.-MY',multi_country_sales:false,country:'MY',store:'AutoRide.-MY',multi_country:false,max_products:10,requested_count:10,publication_limit:10},authorization:{discount:true,flash:true},products:[],planned_source_keys:[],summary:{target:10,verified_online:10,promotion_eligible_verified:10},stages:{selection_collection:{status:'completed',verified_collected_count:10,verified_claimed_count:10},listing:{status:'completed',verified_online_count:10,promotion_eligible_count:10,finished_at:'2026-11-10T00:00:10Z'}}};
 parent.campaigns=[{kind:'product_discount',scope_mode:'explicit_ids',discount_off_pct:48,duration:{value:6,unit:'calendar_month'},auto_renew:true,requested_product_ids:[]},{kind:'flash_sale',scope_mode:'explicit_ids',discount_off_pct:49,duration:{value:3,unit:'day'},auto_renew:true,requested_product_ids:[]}];
 const putParent=()=>writeFileSync(f.parent,JSON.stringify(parent));putParent();const items=[];
 for(let i=0;i<10;i++){
  const sourceId=String(1000+i),sourceKey='pdd:'+sourceId,draftId=String(2000+i),onlineId=String(9000+i),state=f.file('batch-state-'+i+'.json',{});
  const task={...f.task,batch_id:'projection-item-'+i,source:{platform:'pdd',product_id:sourceId},authorization:{...f.task.authorization,discount:action==='flash',flash:false,source_ref:f.parent},parent_task_ref:f.parent};
  const run=createRun(task);recordMaterials(run,{...f.materials,source_key:sourceKey,source_ref:f.file('batch-source-'+i+'.json',{platform:'pdd',goodsId:sourceId})});recordQualification(run,{...f.qualification,source_key:sourceKey});
  // The fixture state path must not pre-exist when revision0 is first saved.
  unlinkSync(state);saveRun(run,state);
  const receipt=(data,evidenceRef=f.proof,observed='2026-11-10T00:00:08Z')=>({source_key:sourceKey,observed_at:observed,evidence_ref:evidenceRef,status:'verified',data:data?.audit_status==='APPROVED'?{...data,online_row_evidence_ref:f.file('online-row-'+i+'.json',{source_key:sourceKey,online_product_id:onlineId}),promotion_candidate_ref:f.file('candidate-row-'+i+'.json',{source_key:sourceKey,online_product_id:onlineId})}:data});
  beginAction(run,'ingest');observeAction(run,'ingest',receipt({collected:true,record_id:String(3000+i),source_platform:'pdd',source_product_id:sourceId,collection_status:'success',row_evidence_ref:f.proof}));
  beginAction(run,'claim');observeAction(run,'claim',receipt({draft_id:draftId,country:'MY',store:'AutoRide.-MY'}));
  const intent=beginAction(run,'publish',{evidence:boundListing({...f,listing:{...f.listing,source_key:sourceKey,draft_id:draftId}}).listing});
  const terminal=f.file('batch-publish-'+i+'.json',{}),published=receipt({draft_id:draftId,online_product_id:onlineId,audit_status:'APPROVED',online_status:'ACTIVATE',promotion_eligible:true},terminal);
  writeFileSync(terminal,JSON.stringify({...published,action:'publish',intent_id:intent.intent_id}));if(!pendingPeer||i!==9)observeAction(run,'publish',published);
  items.push({run,state,sourceKey,draftId,onlineId,receipt});
 }
 parent.products=items.map(x=>({identity:{source_key:x.sourceKey,draft_id:x.draftId,online_product_id:x.onlineId},runtime_state_ref:x.state,stage_status:{collection:'verified',claim:'verified',listing:'verified'},online:{promotion_eligible:true}}));parent.planned_source_keys=items.map(x=>x.sourceKey);for(const c of parent.campaigns)c.requested_product_ids=items.map(x=>x.onlineId);putParent();
 const upstream=f.file('upstream-gate.json',{});
 parent.stages.listing.result_ref=upstream;
 if(action==='flash'){
  for(const x of items){const intent=beginAction(x.run,'discount'),ref=f.file('batch-discount-'+x.sourceKey.slice(4)+'.json',{}),data={campaign_id:'5001',online_product_ids:[x.onlineId],discount_off_pct:48,duration:{value:6,unit:'calendar_month'},auto_renew:true,country:'MY',store:'AutoRide.-MY',submitted_ids:[x.onlineId],success_ids:[x.onlineId],pending_ids:[],failures:[],result_status:'verified',row_evidence_ref:f.proof},r=x.receipt(data,ref,'2026-11-10T00:00:14Z');writeFileSync(ref,JSON.stringify({...r,action:'discount',intent_id:intent.intent_id}));observeAction(x.run,'discount',r);}
  parent.current_stage='flash_sale';parent.stages.discount={status:'completed',verified_count:10,finished_at:'2026-11-10T00:00:18Z'};parent.campaigns[0].campaign_id='5001';parent.campaigns[0].result={submitted_ids:items.map(x=>x.onlineId),success_ids:items.map(x=>x.onlineId),pending_ids:[],failures:[],verified_at:'2026-11-10T00:00:18Z',evidence_ref:upstream};
 }
 putParent();
 const upstreamGate={batch_id:parent.batch_id,observed_at:'2026-11-10T00:00:20Z',parent_target:10,stage01_count:10,online_count:10,promotion_eligible_count:10,runtime_statuses:items.map(x=>({source_key:x.sourceKey,draft_id:x.draftId,online_product_id:x.onlineId,state:action==='discount'?'online_ready':'discount_ready',state_ref:x.state,last_intent_id:x.run.effects.at(-1).intent_id}))};
 if(action==='flash')Object.assign(upstreamGate,{discount_success_count:10,campaign_id:'5001',success_ids:items.map(x=>x.onlineId)});
 writeFileSync(upstream,JSON.stringify(upstreamGate));
 const gate={kind:'batch_stage_authorization_projection',batch_id:parent.batch_id,parent_ref:f.parent,parent_sha256:fileHash(f.parent),action,target_count:10,observed_at:'2026-11-10T00:00:21Z',mappings:items.map(x=>{const e=x.run.effects.at(-1);return {source_key:x.sourceKey,draft_id:x.draftId,online_product_id:x.onlineId,state_ref:x.state,terminal_intent_id:e.intent_id,terminal_evidence_ref:e.receipt?.evidence_ref??f.proof,terminal_evidence_sha256:fileHash(e.receipt?.evidence_ref??f.proof)};}),stage_gate_refs:[{ref:upstream,sha256:fileHash(upstream)}]};
 const gateRef=f.file('projection-gate.json',gate);
 return {...f,items,parentData:parent,gate,gateRef,upstream,upstreamGate,putParent,putGate(){writeFileSync(gateRef,JSON.stringify(gate));},refreshParent(){putParent();gate.parent_sha256=fileHash(f.parent);this.putGate();},project(index=0,selectedAction=action){assert.equal(typeof engine.authorizeBatchStage,'function','Missing guarded batch-stage authorization projection');return engine.authorizeBatchStage(items[index].run,selectedAction,{evidence_ref:gateRef});}};
}
function projectionUnchanged(f,mutate,pattern) {
 assert.equal(typeof engine.authorizeBatchStage,'function');
 const x=f.items[0],beforeFile=readFileSync(x.state,'utf8'),beforeRun=JSON.stringify(x.run);mutate();assert.throws(()=>f.project(),pattern);assert.equal(readFileSync(x.state,'utf8'),beforeFile);assert.equal(JSON.stringify(x.run),beforeRun);
}
test('shared campaign runner projects native permissions and resumes the same discount before one flash sale', async t => {
 const f=batchProjectionFixture(t),task=f.parentData;
 task.authorization={save_product_discount:true,save_flash_sale:true};
 task.metrics={started_at:'2026-11-10T00:00:00Z'};
 delete task.workflow_order;delete task.scope.max_products;
 f.putParent();
 const {createBatchCampaignRunner}=await import('../src/batch-campaign-runner.mjs');
 const saves=[],readbacks=[];
 const runner=createBatchCampaignRunner({ui:{
  async prepare({phase,members}){assert.equal(members.length,10);return {plan:{phase}};},
  async submit({phase}){saves.push(phase);if(phase==='product_discount')throw Error('lost save response');},
  async read({phase,name,members}){readbacks.push(phase);return {campaign_id:phase==='product_discount'?'5001':'5002',
   observed_at:new Date().toISOString(),name,dates:['2026-11-11 00:00:00','2026-11-14 00:00:00'],
   rows:members.map(item=>({online_product_id:item.id,update_status:'成功'}))};}
 }});
 const products=f.items.map(item=>({source_key:item.sourceKey,statePath:item.state}));
 const context={task,taskPath:f.parent,products,pending:products,phase:'product_discount'};
 await runner.prepareCampaignStage(context);
 await assert.rejects(runner.runCampaignBatch(context),/lost save response/);
 assert.ok(products.every(item=>loadRun(item.statePath).snapshot.value==='discount_pending'));
 await runner.reconcileCampaign(context);
 assert.ok(products.every(item=>loadRun(item.statePath).snapshot.value==='discount_ready'));
 assert.equal(task.campaigns[0].campaign_id,'5001');
 const flash={...context,phase:'flash_sale'};
 await runner.prepareCampaignStage(flash);
 await runner.runCampaignBatch(flash);
 assert.deepEqual(saves,['product_discount','flash_sale']);
 assert.deepEqual(readbacks,['product_discount','flash_sale']);
 assert.ok(products.every(item=>loadRun(item.statePath).snapshot.value==='complete'));
 assert.equal(task.campaigns[1].campaign_id,'5002');
 assert.equal(task.metrics.started_at,'2026-11-10T00:00:00Z');
 assert.ok(task.metrics.elapsed_seconds>0);
});
test('batch projection unlocks only discount for the exact complete ten-item online set',t=>{
 const f=batchProjectionFixture(t),x=f.items[0],before=structuredClone(x.run),parentBefore=readFileSync(f.parent,'utf8');f.project();const current=loadRun(x.state);
 assert.equal(current.task.authorization.discount,true);assert.equal(current.task.authorization.flash,false);for(const key of ['collect','claim','publish','source_ref'])assert.equal(current.task.authorization[key],before.task.authorization[key]);
 assert.deepEqual(current.effects,before.effects);assert.deepEqual(current.identity,before.identity);assert.deepEqual(current.task.scope,before.task.scope);assert.equal(current.revision,before.revision+1);assert.equal(readFileSync(f.parent,'utf8'),parentBefore);assert.equal(getNextAction(current).action,'discount');assert.equal(current.task.batch_stage_authorizations.length,1);assert.equal(current.task.batch_stage_authorizations[0].evidence_ref,f.gateRef);
});
test('one frozen parent gate can project all ten items without granting early flash',t=>{
 const f=batchProjectionFixture(t);for(let i=0;i<10;i++)f.project(i);for(const x of f.items){const r=loadRun(x.state);assert.equal(getNextAction(r).action,'discount');assert.equal(r.task.authorization.flash,false);assert.throws(()=>beginAction(r,'flash'));}
 const intents=f.items.map(x=>beginAction(loadRun(x.state),'discount'));assert.equal(new Set(intents.map(x=>x.intent_id)).size,10);for(const x of f.items){const r=loadRun(x.state);assert.equal(r.snapshot.value,'discount_pending');assert.equal(r.task.authorization.flash,false);}
});
test('flash projection requires complete shared-campaign discount receipts for all ten',t=>{
 const f=batchProjectionFixture(t,{action:'flash'}),before=structuredClone(f.items[0].run);f.project();const r=loadRun(f.items[0].state);assert.equal(getNextAction(r).action,'flash');assert.equal(r.task.authorization.flash,true);assert.deepEqual(r.effects,before.effects);assert.equal(r.task.authorization.discount,before.task.authorization.discount);
});
test('same projection is rejected without another revision or state write',t=>{
 const f=batchProjectionFixture(t);f.project();const before=readFileSync(f.items[0].state,'utf8');assert.throws(()=>f.project(),/already|projected/i);assert.equal(readFileSync(f.items[0].state,'utf8'),before);
});
const badProjectionCases=[
 ['parent action denied',f=>{f.parentData.authorization.discount=false;f.refreshParent();},/authorization|denied/i],
 ['cross-parent gate',f=>{f.gate.parent_ref=f.file('different-parent.json',f.parentData);f.putGate();},/parent/i],
 ['old fifty-product scope',f=>{Object.assign(f.parentData.scope,{max_products:50,requested_count:50,publication_limit:50});f.refreshParent();},/scope|ten|10|count/i],
 ['partial active products',f=>{f.parentData.products.pop();f.refreshParent();},/complete|count|scope|mapping/i],
 ['duplicate parent online IDs',f=>{f.parentData.products[1].identity.online_product_id=f.items[0].onlineId;f.refreshParent();},/duplicate|unique|mapping/i],
 ['partial gate mappings',f=>{f.gate.mappings.pop();f.putGate();},/complete|count|mapping/i],
 ['duplicate gate source',f=>{f.gate.mappings[1].source_key=f.gate.mappings[0].source_key;f.putGate();},/duplicate|unique|mapping/i],
 ['duplicate state reference',f=>{f.gate.mappings[1].state_ref=f.gate.mappings[0].state_ref;f.putGate();},/duplicate|unique|mapping|state/i],
 ['missing peer state',f=>{f.gate.mappings[3].state_ref=join(f.dir,'missing-state.json');f.putGate();},/missing|ENOENT|state|mapping/i],
 ['stale parent snapshot',f=>{f.parentData.note='changed after gate';f.putParent();},/hash|stale|snapshot/i],
 ['missing gate evidence',f=>{f.gate.stage_gate_refs=[];f.putGate();},/gate|evidence/i],
 ['stale upstream intent',f=>{f.upstreamGate.runtime_statuses[1].last_intent_id='stale-intent';writeFileSync(f.upstream,JSON.stringify(f.upstreamGate));f.gate.stage_gate_refs[0].sha256=fileHash(f.upstream);f.putGate();},/intent|stale|upstream/i],
 ['gate predates terminal proof',f=>{f.gate.observed_at='2026-11-10T00:00:01Z';f.putGate();},/stale|time|predate/i],
 ['parent listing incomplete',f=>{f.parentData.stages.listing.status='in_progress';f.refreshParent();},/listing|stage|completed/i],
 ['changed fixed discount',f=>{f.parentData.campaigns[0].discount_off_pct=47;f.refreshParent();},/discount|policy|campaign/i],
 ['non-explicit campaign scope',f=>{f.parentData.campaigns[0].scope_mode='all_products';f.refreshParent();},/scope|policy|campaign/i],
 ['foreign campaign whitelist',f=>{f.parentData.campaigns[0].requested_product_ids[0]='999999';f.refreshParent();},/whitelist|campaign|mapping/i],
 ['unbound upstream stage gate',f=>{f.parentData.stages.listing.result_ref=f.file('other-upstream.json',f.upstreamGate);f.refreshParent();},/upstream|gate|binding/i],
 ['tampered referenced terminal proof',f=>{const m=f.gate.mappings[3],raw=JSON.parse(readFileSync(m.terminal_evidence_ref));raw.status='unknown';writeFileSync(m.terminal_evidence_ref,JSON.stringify(raw));m.terminal_evidence_sha256=fileHash(m.terminal_evidence_ref);f.putGate();},/receipt|terminal|verified|proof/i]
];
for(const [name,mutate,pattern]of badProjectionCases)test('batch projection refuses '+name+' atomically',t=>{const f=batchProjectionFixture(t);projectionUnchanged(f,()=>mutate(f),pattern);});
test('a declared complete gate cannot hide an unresolved peer publish intent',t=>{
 const f=batchProjectionFixture(t,{pendingPeer:true});projectionUnchanged(f,()=>{},/pending|unresolved|online_ready|runtime|identity/i);
});
test('flash cannot be projected from a ten-item online-only batch',t=>{
 const f=batchProjectionFixture(t),before=readFileSync(f.items[0].state,'utf8');assert.equal(typeof engine.authorizeBatchStage,'function');f.gate.action='flash';f.putGate();assert.throws(()=>f.project(0,'flash'),/discount|stage|phase|runtime/i);assert.equal(readFileSync(f.items[0].state,'utf8'),before);
});
test('flash refuses a different campaign among otherwise strict verified discounts',t=>{
 const f=batchProjectionFixture(t,{action:'flash'}),x=f.items[3],disk=JSON.parse(readFileSync(x.state));disk.effects.at(-1).receipt.data.campaign_id='5002';disk.effects.at(-1).observations.at(-1).data.campaign_id='5002';writeFileSync(x.state,JSON.stringify(disk));const m=f.gate.mappings[3],raw=JSON.parse(readFileSync(m.terminal_evidence_ref));raw.data.campaign_id='5002';writeFileSync(m.terminal_evidence_ref,JSON.stringify(raw));m.terminal_evidence_sha256=fileHash(m.terminal_evidence_ref);f.putGate();projectionUnchanged(f,()=>{},/shared|campaign/i);
});
test('flash refuses a partial parent success whitelist despite ten verified runtimes',t=>{
 const f=batchProjectionFixture(t,{action:'flash'});projectionUnchanged(f,()=>{f.parentData.campaigns[0].result.success_ids.pop();f.refreshParent();},/success|whitelist|discount/i);
});
test('projection-time parent hash is not a permanent lock on schedule and result metadata',t=>{
 const f=batchProjectionFixture(t);f.project();f.parentData.note='normal progress';f.parentData.campaigns[0].schedule={start:'later validated by campaign controls'};f.putParent();const r=loadRun(f.items[0].state);assert.equal(getNextAction(r).action,'discount');beginAction(r,'discount');f.parentData.campaigns[0].final_name='actual controller name';f.putParent();const data={campaign_id:'5001',online_product_ids:[f.items[0].onlineId],discount_off_pct:48,duration:{value:6,unit:'calendar_month'},auto_renew:true,country:'MY',store:'AutoRide.-MY',submitted_ids:[f.items[0].onlineId],success_ids:[f.items[0].onlineId],pending_ids:[],failures:[],result_status:'verified',row_evidence_ref:f.proof};observeAction(r,'discount',f.items[0].receipt(data));assert.equal(loadRun(f.items[0].state).snapshot.value,'discount_ready');
});
test('projected authority is rechecked against current stable parent rules before begin',t=>{
 const f=batchProjectionFixture(t);f.project();f.parentData.authorization.discount=false;f.putParent();const r=loadRun(f.items[0].state),before=readFileSync(f.items[0].state,'utf8');assert.equal(getNextAction(r).action,null);assert.throws(()=>beginAction(r,'discount'),/authorization|projection|parent/i);assert.equal(readFileSync(f.items[0].state,'utf8'),before);
});
test('a replaced parent upstream gate blocks begin after projection without pinning metadata',t=>{
 const f=batchProjectionFixture(t);f.project();f.parentData.stages.listing.result_ref=f.file('other-upstream.json',f.upstreamGate);f.putParent();const r=loadRun(f.items[0].state),before=readFileSync(f.items[0].state,'utf8');assert.equal(getNextAction(r).action,null);assert.throws(()=>beginAction(r,'discount'),/projection|binding|gate/i);assert.equal(readFileSync(f.items[0].state,'utf8'),before);
});
test('a corrupted peer state blocks stage begin even when parent counts and gate hashes match',t=>{
 const f=batchProjectionFixture(t);f.project();writeFileSync(f.items[3].state,'{');const r=loadRun(f.items[0].state),before=readFileSync(f.items[0].state,'utf8');assert.equal(getNextAction(r).action,null);assert.throws(()=>beginAction(r,'discount'),/projection|peer|JSON/i);assert.equal(readFileSync(f.items[0].state,'utf8'),before);
});
test('projection preserves CAS and failed persistence leaves both object and disk untouched',t=>{
 const f=batchProjectionFixture(t),stale=loadRun(f.items[0].state);f.project();const before=readFileSync(f.items[0].state,'utf8'),staleBefore=JSON.stringify(stale);assert.throws(()=>engine.authorizeBatchStage(stale,'discount',{evidence_ref:f.gateRef}),/revision|conflict|projected/i);assert.equal(readFileSync(f.items[0].state,'utf8'),before);assert.equal(JSON.stringify(stale),staleBefore);
 const fresh=f.items[1],beforeFile=readFileSync(fresh.state,'utf8'),beforeObject=JSON.stringify(fresh.run);writeFileSync(fresh.state+'.lock','fixture-owned lock');assert.throws(()=>f.project(1),/lock|concurrent/i);assert.equal(readFileSync(fresh.state,'utf8'),beforeFile);assert.equal(JSON.stringify(fresh.run),beforeObject);
});
test('workflow CLI exposes only guarded discount or flash projection and rejects generic authorization',t=>{
 const f=batchProjectionFixture(t),cli=fileURLToPath(new URL('../bin/workflow.mjs',import.meta.url));
 const bad=spawnSync(process.execPath,[cli,'authorize-batch-stage','--state',f.items[0].state,'--action','publish','--evidence',f.gateRef],{encoding:'utf8'});assert.equal(bad.status,1);assert.equal(loadRun(f.items[0].state).task.authorization.discount,false);
 const good=spawnSync(process.execPath,[cli,'authorize-batch-stage','--state',f.items[0].state,'--action','discount','--evidence',f.gateRef],{encoding:'utf8'});assert.equal(good.status,0,good.stderr);const result=JSON.parse(good.stdout);assert.equal(result.action,'discount');assert.equal(result.intent,null);assert.equal(loadRun(f.items[0].state).effects.length,3);
});

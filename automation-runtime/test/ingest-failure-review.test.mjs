import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,writeFileSync,readFileSync,rmSync,symlinkSync,mkdirSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {spawnSync} from 'node:child_process';
import * as engine from '../src/engine.mjs';
import {createToolHost} from '../src/tool-host.mjs';
import {boundListing} from '../test-support/listing-proof.mjs';

const hash=ref=>createHash('sha256').update(readFileSync(ref)).digest('hex');
function fixture(t,{status='failed',action='ingest',campaignAuthorization=true,failureCode='201010'}={}) {
 const dir=mkdtempSync(join(tmpdir(),'ingest-review-'));t.after(()=>rmSync(dir,{recursive:true,force:true}));
 const file=(name,value={fixture:true})=>{const ref=join(dir,name);writeFileSync(ref,JSON.stringify(value));return ref;};
 const at=offset=>new Date(Date.now()+offset).toISOString(),sourceKey='pdd:123',state=join(dir,'state.json');
 const parent={batch_id:'ten-source-batch',workflow_order:'batch_stage_gated',current_stage:'selection_collection',scope:{country:'MY',store:'AutoRide.-MY',multi_country:false,listing_country:'MY',store_name:'AutoRide.-MY',multi_country_sales:false,max_products:10,requested_count:10,publication_limit:10},authorization:{collect:true},products:Array.from({length:10},(_,i)=>({identity:{source_key:'pdd:'+String(123+i),source_platform:'pdd',source_product_id:String(123+i)},runtime_state_ref:i?join(dir,'peer-'+i+'.json'):state,stage_status:{collection:'failed'}})),planned_source_keys:Array.from({length:10},(_,i)=>'pdd:'+String(123+i))};
 const parentRef=file('parent.json',parent),proof=file('proof.json');
 const task={batch_id:'ten-source-batch-item-123',scope:{country:'MY',store:'AutoRide.-MY',multi_country:false,max_products:1},source:{platform:'pdd',product_id:'123'},authorization:{collect:true,claim:true,publish:true,discount:campaignAuthorization,flash:campaignAuthorization,source_ref:parentRef},parent_task_ref:parentRef,pending_source_keys:[],pending_source_refs:[]};
 const run=engine.createRun(task);engine.recordMaterials(run,{source_key:sourceKey,observed_at:at(-60000),evidence_ref:proof,source_ref:file('source.json',{platform:'pdd',goodsId:'123'}),manifest_ref:proof,main_images:5,detail_images:0,videos:0,download_failures:[],gallery_coverage_verified:true});
 engine.recordQualification(run,{source_key:sourceKey,observed_at:at(-60000),evidence_ref:proof,sku:{label:'kit',unit_count:1,complete:true,cost_cny:10,price_basis:'group',conditions_verified:true},logistics:{weight_kg:0.1,estimated:false,provenance_ref:proof,estimate_authorization:null},images:{clean_main_image_refs:Array.from({length:5},(_,i)=>file('image-'+i+'.jpg')),distinct_content_verified:true,matching_clean_verified:true,visual_review_ref:proof}});engine.saveRun(run,state);
 const receipt=(data,status='verified')=>({source_key:sourceKey,observed_at:at(-50000),evidence_ref:proof,status,data});
 if(action!=='ingest') {
  engine.beginAction(run,'ingest');engine.observeAction(run,'ingest',receipt({collected:true,record_id:'301',source_platform:'pdd',source_product_id:'123',collection_status:'success',row_evidence_ref:proof}));
  if(action!=='claim'){engine.beginAction(run,'claim');engine.observeAction(run,'claim',receipt({draft_id:'401',country:'MY',store:'AutoRide.-MY'}));}
 }
 const intent=engine.beginAction(run,action);
 const failureRef=file('failure.json',{source_key:sourceKey,action,intent_id:intent.intent_id,status:'failed',data:{reason:'quota exhausted',code:failureCode,source_platform:'pdd',source_product_id:'123'}});
 if(status!=='submitting')engine.observeAction(run,action,{source_key:sourceKey,observed_at:at(-40000),evidence_ref:failureRef,status,data:status==='failed'?{reason:'quota exhausted',code:failureCode,source_platform:'pdd',source_product_id:'123'}:null});
 const quotaObserved=at(-30000),dedupObserved=at(-20000);
 const quota=file('quota.json',{observed_at:quotaObserved,plan_cards:['paid 1/1'],entitlement_rows:['collect 200/day/store']});
 const rawDedup=['collection','draft','online'].map(kind=>({id:'123',kind,status:'completed',results:{['fresh_'+kind+'_dedup']:{completed:true,request_id:1,path:{collection:'/api/product/collect/getPage',draft:'/api/product/draft/getPage',online:'/api/product/shop/getPage'}[kind],status:200,filters_verified:true,render_verified:true,loading_cycle_observed:true,render:{render_verified:true,row_count:0,empty:true,loading:false},observed_at:dedupObserved}}}));
 const dedup=file('dedup.json',rawDedup);
 const continuation=file('continue.json',{instruction:'quota restored; continue this same batch',source_key:sourceKey,parent_task_ref:parentRef});
 const review={kind:'reviewed_ingest_failure_retry',source_key:sourceKey,observed_at:at(-10000),failed_intent_id:intent.intent_id,failed_evidence_ref:failureRef,failed_evidence_sha256:hash(failureRef),parent_task_ref:parentRef,parent_task_sha256:hash(parentRef),parent_batch_id:parent.batch_id,collect:true,scope:{country:'MY',store:'AutoRide.-MY',multi_country:false,max_products:10,requested_count:10,publication_limit:10},continue_instruction_ref:continuation,continue_instruction_sha256:hash(continuation),quota_restored_ref:quota,quota_restored_sha256:hash(quota),quota_restored:true,fresh_dedup_ref:dedup,fresh_dedup_sha256:hash(dedup),dedup:{source_key:sourceKey,observed_at:dedupObserved,request_and_render_verified:true,collection_matches:0,draft_matches:0,online_matches:0,pending_intents:0}};
 const reviewRef=file('review.json',review),putReview=()=>writeFileSync(reviewRef,JSON.stringify(review)),putParent=()=>writeFileSync(parentRef,JSON.stringify(parent));
 const reviewFailure=()=>{assert.equal(typeof engine.reviewIngestFailure,'function');return engine.reviewIngestFailure(run,{evidence_ref:reviewRef});};
 return {dir,file,at,sourceKey,state,parent,parentRef,run,intent,failureRef,quota,dedup,rawDedup,continuation,review,reviewRef,putReview,putParent,reviewFailure,receipt,proof};
}

test('review preserves the failed ledger and grants exactly one fresh ingest intent',t=>{
 const f=fixture(t),original=structuredClone(f.run.effects[0]);assert.equal(engine.getNextAction(f.run).action,null);
 f.reviewFailure();assert.deepEqual(f.run.effects,[original]);assert.equal(engine.getNextAction(engine.loadRun(f.state)).action,'ingest');
 const retry=engine.beginAction(f.run,'ingest');assert.notEqual(retry.intent_id,f.intent.intent_id);assert.equal(retry.attempt,2);assert.equal(retry.retry_of_intent_id,f.intent.intent_id);assert.equal(retry.failure_review.evidence_ref,f.reviewRef);assert.equal(retry.failure_review.evidence_sha256,hash(f.reviewRef));assert.deepEqual(f.run.effects[0],original);
 assert.equal(engine.getNextAction(engine.loadRun(f.state)).action,'reconcile');assert.throws(()=>engine.beginAction(f.run,'ingest'),/unresolved|intent|blocked/i);assert.throws(f.reviewFailure,/failed|review|unresolved/i);
});

for(const status of ['submitting','pending','unknown','verified'])test('review cannot unlock '+status+' ingestion',t=>{
 const f=fixture(t,{status:status==='verified'?'submitting':status});if(status==='verified')engine.observeAction(f.run,'ingest',f.receipt({collected:true,record_id:'301',source_platform:'pdd',source_product_id:'123',collection_status:'success',row_evidence_ref:f.proof}));
 const before=readFileSync(f.state,'utf8');assert.throws(f.reviewFailure,/failed|review/i);assert.equal(readFileSync(f.state,'utf8'),before);
});
test('review cannot authorize a failed claim or change another authorization',t=>{
 const f=fixture(t,{action:'claim'}),before=readFileSync(f.state,'utf8');assert.throws(f.reviewFailure,/ingest|failed|review/i);assert.equal(readFileSync(f.state,'utf8'),before);
});
const badReviews=[
 ['wrong source',f=>{f.review.source_key='pdd:124';}],
 ['wrong dedup source',f=>{f.review.dedup.source_key='pdd:124';}],
 ['wrong original intent',f=>{f.review.failed_intent_id='foreign-intent';}],
 ['wrong failure proof',f=>{f.review.failed_evidence_ref=f.proof;f.review.failed_evidence_sha256=hash(f.proof);}],
 ['changed scope',f=>{f.review.scope.max_products=11;}],
 ['missing collect authority',f=>{f.review.collect=false;}],
 ['no restored quota',f=>{f.review.quota_restored=false;}],
 ['nonempty dedup',f=>{f.review.dedup.draft_matches=1;}],
 ['stale dedup before failure',f=>{f.review.dedup.observed_at=f.at(-80000);}],
 ['stale original parent',f=>{f.parent.note='changed';f.putParent();}],
 ['foreign parent mapping',f=>{f.parent.products[0].identity.source_key='pdd:999';f.putParent();f.review.parent_task_sha256=hash(f.parentRef);}],
 ['revoked parent authorization',f=>{f.parent.authorization.collect=false;f.putParent();f.review.parent_task_sha256=hash(f.parentRef);}],
 ['tampered quota proof',f=>{writeFileSync(f.quota,'{}');}]
];
for(const [name,mutate]of badReviews)test('review rejects '+name+' atomically',t=>{const f=fixture(t),before=readFileSync(f.state,'utf8'),object=JSON.stringify(f.run);mutate(f);f.putReview();assert.throws(f.reviewFailure,/./);assert.equal(readFileSync(f.state,'utf8'),before);assert.equal(JSON.stringify(f.run),object);});

test('approved review is rechecked before begin and its evidence cannot be silently replaced',t=>{
 const f=fixture(t);f.reviewFailure();const before=readFileSync(f.state,'utf8');f.parent.note='changed after review';f.putParent();assert.equal(engine.getNextAction(f.run).action,null);assert.throws(()=>engine.beginAction(f.run,'ingest'),/review|parent|hash|stale|blocked/i);assert.equal(readFileSync(f.state,'utf8'),before);
});
test('consumed review permits ordinary parent progress but continues to reject source/scope changes',t=>{
 const f=fixture(t);f.reviewFailure();engine.beginAction(f.run,'ingest');engine.observeAction(f.run,'ingest',f.receipt({collected:true,record_id:'301',source_platform:'pdd',source_product_id:'123',collection_status:'success',row_evidence_ref:f.proof}));
 f.parent.note='normal progress';f.parent.current_stage='listing';f.putParent();const restored=engine.loadRun(f.state);assert.equal(engine.getNextAction(restored).action,'claim');engine.beginAction(restored,'claim');
 f.parent.scope.requested_count=11;f.putParent();assert.throws(()=>engine.loadRun(f.state),/scope|review|batch/i);
});
test('consumed reviews retain original failed proof and review digest validation',t=>{
 const f=fixture(t);f.reviewFailure();engine.beginAction(f.run,'ingest');writeFileSync(f.failureRef,'{}');assert.throws(()=>engine.loadRun(f.state),/hash|proof|failure|review/i);
});
test('review rejects a non-quota ingest failure',t=>{
 const f=fixture(t,{failureCode:'500'});const before=readFileSync(f.state,'utf8');assert.throws(f.reviewFailure,/201010|quota/i);assert.equal(readFileSync(f.state,'utf8'),before);
});
test('active review expires before a business intent can be created',t=>{
 const f=fixture(t);f.reviewFailure();const before=readFileSync(f.state,'utf8'),later=f.at(16*60000);assert.equal(engine.getNextAction(f.run,later).action,null);assert.throws(()=>engine.beginAction(f.run,'ingest',{now:later}),/fresh|review|blocked/i);assert.equal(readFileSync(f.state,'utf8'),before);
});
test('review digest tampering and removed stable binding fail restoration',t=>{
 const f=fixture(t);f.reviewFailure();f.review.quota_restored=false;f.putReview();assert.throws(()=>engine.loadRun(f.state),/hash|review/i);
 const g=fixture(t);g.reviewFailure();const raw=JSON.parse(readFileSync(g.state,'utf8'));delete raw.ingest_failure_reviews[0].binding;writeFileSync(g.state,JSON.stringify(raw));assert.throws(()=>engine.loadRun(g.state),/binding|ledger|review/i);
});
test('ledger cannot relabel or detach the retry review after the grant is consumed',t=>{
 const f=fixture(t);f.reviewFailure();engine.beginAction(f.run,'ingest');const disk=JSON.parse(readFileSync(f.state,'utf8'));disk.effects[1].attempt=1;writeFileSync(f.state,JSON.stringify(disk));assert.throws(()=>engine.loadRun(f.state),/review|retry|attempt/i);
});
test('review pins the full original failed intent, receipt and observation history',t=>{
 const f=fixture(t);f.reviewFailure();const disk=JSON.parse(readFileSync(f.state,'utf8'));disk.effects[0].receipt.data.reason='silently rewritten';writeFileSync(f.state,JSON.stringify(disk));assert.throws(()=>engine.loadRun(f.state),/failure|review|ledger|digest|hash/i);
});
const badRawDedup=[
 ['foreign source',f=>{for(const row of f.rawDedup)row.id='124';}],
 ['duplicate kind',f=>{f.rawDedup.push(structuredClone(f.rawDedup[0]));}],
 ['missing online kind',f=>{f.rawDedup.pop();}],
 ['nonzero rows hidden by summary',f=>{f.rawDedup[0].results.fresh_collection_dedup.render.row_count=1;}],
 ['false empty state',f=>{f.rawDedup[0].results.fresh_collection_dedup.render.empty=false;}],
 ['wrong endpoint',f=>{f.rawDedup[1].results.fresh_draft_dedup.path='/api/product/collect/getPage';}],
 ['unverified filter',f=>{f.rawDedup[1].results.fresh_draft_dedup.filters_verified=false;}],
 ['missing loading cycle',f=>{f.rawDedup[2].results.fresh_online_dedup.loading_cycle_observed=false;}],
 ['stale original observations hidden by summary',f=>{for(const row of f.rawDedup)row.results['fresh_'+row.kind+'_dedup'].observed_at=f.at(-80000);}],
 ['different raw latest timestamp',f=>{f.rawDedup[2].results.fresh_online_dedup.observed_at=f.at(-19000);}]
];
for(const [name,mutate]of badRawDedup)test('review raw dedup rejects '+name,t=>{const f=fixture(t),before=readFileSync(f.state,'utf8');mutate(f);writeFileSync(f.dedup,JSON.stringify(f.rawDedup));f.review.fresh_dedup_sha256=hash(f.dedup);f.putReview();assert.throws(f.reviewFailure,/dedup|source|query|render|observation|row|kind|time/i);assert.equal(readFileSync(f.state,'utf8'),before);});
test('duplicate review and stale or locked writers preserve both object and disk',t=>{
 const f=fixture(t),stale=engine.loadRun(f.state);f.reviewFailure();const before=readFileSync(f.state,'utf8');assert.throws(f.reviewFailure,/already|review/i);assert.throws(()=>engine.reviewIngestFailure(stale,{evidence_ref:f.reviewRef}),/revision|conflict|concurrent/i);assert.equal(readFileSync(f.state,'utf8'),before);
 const g=fixture(t),object=JSON.stringify(g.run),disk=readFileSync(g.state,'utf8');writeFileSync(g.state+'.lock','owned lock');assert.throws(g.reviewFailure,/lock|concurrent/i);assert.equal(JSON.stringify(g.run),object);assert.equal(readFileSync(g.state,'utf8'),disk);
});
test('workflow review CLI adds no effect and existing tool host begins the single allowed retry',async t=>{
 const f=fixture(t),cli=fileURLToPath(new URL('../bin/workflow.mjs',import.meta.url));
 const result=spawnSync(process.execPath,[cli,'review-ingest-failure','--state',f.state,'--evidence',f.reviewRef],{encoding:'utf8'});assert.equal(result.status,0,result.stderr);const status=JSON.parse(result.stdout);assert.equal(status.action,'ingest');assert.equal(status.intent,null);assert.equal(engine.loadRun(f.state).effects.length,1);
 symlinkSync(fileURLToPath(new URL('..',import.meta.url)),join(f.dir,'automation-runtime'),process.platform==='win32'?'junction':'dir');mkdirSync(join(f.dir,'evidence'));
 const call=async(name,args)=>{assert.equal(name,'exec_command');const r=spawnSync(args.cmd,{shell:args.shell??true,cwd:args.workdir,encoding:'utf8'});return {exit_code:r.status,output:r.stdout+r.stderr};};
 const host=createToolHost({call,workspace:f.dir,statePath:f.state,evidenceDir:join(f.dir,'evidence'),sourceKey:f.sourceKey});const retry=await host.effect('ingest').begin();assert.equal(retry.intent.attempt,2);assert.equal(engine.loadRun(f.state).effects.length,2);
});

function quotaProjectionFixture(t,{blockedSecond=null}={}) {
 const f=fixture(t,{campaignAuthorization:false}),items=[];
 const observe=(run,action,data,evidenceRef=f.proof,status='verified')=>engine.observeAction(run,action,{source_key:run.identity.source_key,observed_at:new Date().toISOString(),evidence_ref:evidenceRef,status,data});
 for(let i=0;i<10;i++){
  const id=String(123+i),sourceKey='pdd:'+id,state=i?join(f.dir,'peer-'+i+'.json'):f.state;
  let run=f.run;
  if(i){run=engine.createRun({...structuredClone(f.run.task),batch_id:'ten-source-batch-item-'+id,source:{platform:'pdd',product_id:id}});engine.recordMaterials(run,{...structuredClone(f.run.materials),source_key:sourceKey,source_ref:f.file('source-'+id+'.json',{platform:'pdd',goodsId:id})});engine.recordQualification(run,{...structuredClone(f.run.qualification),source_key:sourceKey});engine.saveRun(run,state);}
  const item={run,state,sourceKey,draftId:String(400+i),onlineId:String(9000+i)};items.push(item);
  if(i<2){
   if(i===1){const intent=engine.beginAction(run,'ingest'),ref=f.file('failure-'+id+'.json',{source_key:sourceKey,action:'ingest',intent_id:intent.intent_id,status:'failed',data:{reason:'quota exhausted',code:'201010',source_platform:'pdd',source_product_id:id}});engine.observeAction(run,'ingest',{...structuredClone(f.run.effects[0].receipt),source_key:sourceKey,evidence_ref:ref,data:{reason:'quota exhausted',code:'201010',source_platform:'pdd',source_product_id:id}});}
   if(i===1&&blockedSecond==='failed')continue;
   const failed=run.effects.at(-1),rawDedup=JSON.parse(readFileSync(f.dedup,'utf8')).map(row=>({...row,id})),dedup=f.file('dedup-'+id+'.json',rawDedup),instruction=f.file('continue-'+id+'.json',{source_key:sourceKey,parent_task_ref:f.parentRef,instruction:'continue the same ten-source batch after quota restoration'});
   const review={...structuredClone(f.review),source_key:sourceKey,failed_intent_id:failed.intent_id,failed_evidence_ref:failed.receipt.evidence_ref,failed_evidence_sha256:hash(failed.receipt.evidence_ref),fresh_dedup_ref:dedup,fresh_dedup_sha256:hash(dedup),continue_instruction_ref:instruction,continue_instruction_sha256:hash(instruction),dedup:{...f.review.dedup,source_key:sourceKey}};
   engine.reviewIngestFailure(run,{evidence_ref:f.file('review-'+id+'.json',review)});
   if(i===1&&blockedSecond==='review_unconsumed')continue;
   engine.beginAction(run,'ingest');
   if(i===1&&blockedSecond?.startsWith('retry_')&&['submitting','pending','unknown','failed'].includes(blockedSecond.slice(6))){const status=blockedSecond.slice(6);if(status!=='submitting')observe(run,'ingest',status==='failed'?{reason:'quota exhausted again',code:'201010',source_platform:'pdd',source_product_id:id}:null,f.proof,status);continue;}
  }else engine.beginAction(run,'ingest');
  observe(run,'ingest',{collected:true,record_id:String(3000+i),source_platform:'pdd',source_product_id:id,collection_status:'success',row_evidence_ref:f.proof});
  engine.beginAction(run,'claim');observe(run,'claim',{draft_id:item.draftId,country:'MY',store:'AutoRide.-MY'});
  const listing={source_key:sourceKey,observed_at:new Date().toISOString(),evidence_ref:f.proof,draft_id:item.draftId,country:'MY',store:'AutoRide.-MY',multi_country:false,currency:'MYR',price_template:'跨境 马来西亚',warehouse:'鑫标(手动管理)',stock_per_sku:1000,enabled_sku_count:1,sku_prices_myr:[40],weight_saved_readback:true,checks:Object.fromEntries(['category_attributes','title_description','images_visual','main_image_count_and_order','sku_enabled_and_image_binding','logistics','pricing','warehouse_stock','my_only'].map(k=>[k,'verified']))};
  const intent=engine.beginAction(run,'publish',{evidence:boundListing({...f,listing},{weightKg:0.1}).listing});
  const ref=f.file('publish-'+id+'.json',{}),receipt={source_key:sourceKey,observed_at:new Date().toISOString(),evidence_ref:ref,status:'verified',data:{draft_id:item.draftId,online_product_id:item.onlineId,audit_status:'APPROVED',online_status:'ACTIVATE',promotion_eligible:true,online_row_evidence_ref:f.file('online-row-'+id+'.json',{draft_id:item.draftId,online_product_id:item.onlineId}),promotion_candidate_ref:f.file('promotion-row-'+id+'.json',{online_product_id:item.onlineId})}};writeFileSync(ref,JSON.stringify({...receipt,action:'publish',intent_id:intent.intent_id}));engine.observeAction(run,'publish',receipt);
 }
 f.parent.products=items.map(x=>({identity:{source_key:x.sourceKey,source_platform:'pdd',source_product_id:x.sourceKey.slice(4),draft_id:x.draftId,online_product_id:x.onlineId},runtime_state_ref:x.state,stage_status:{collection:'verified',claim:'verified',listing:'verified'},online:{promotion_eligible:true}}));
 f.parent.authorization={collect:true,discount:true,flash:true};f.parent.summary={verified_online:10,promotion_eligible_verified:10};f.parent.stages={listing:{status:'completed',verified_online_count:10,promotion_eligible_count:10}};
 f.parent.campaigns=[{kind:'product_discount',scope_mode:'explicit_ids',discount_off_pct:48,duration:{value:6,unit:'calendar_month'},auto_renew:true,requested_product_ids:items.map(x=>x.onlineId)},{kind:'flash_sale',scope_mode:'explicit_ids',discount_off_pct:49,duration:{value:3,unit:'day'},auto_renew:true,requested_product_ids:items.map(x=>x.onlineId)}];
 if(['retry_missing_review','retry_mismatch'].includes(blockedSecond)){const item=items[1],disk=JSON.parse(readFileSync(item.state,'utf8'));if(blockedSecond==='retry_missing_review')delete disk.ingest_failure_reviews;else disk.effects[1].failure_review.evidence_sha256='0'.repeat(64);writeFileSync(item.state,JSON.stringify(disk));}
 function projection(action){
  const upstream=f.file('stage-'+action+'.json',{}),requiredState=action==='discount'?'online_ready':'discount_ready';f.parent.current_stage=action==='discount'?'product_discount':'flash_sale';
  if(action==='discount')f.parent.stages.listing.result_ref=upstream;
  else {f.parent.stages.discount={status:'completed',verified_count:10};f.parent.campaigns[0].campaign_id='5001';f.parent.campaigns[0].result={submitted_ids:items.map(x=>x.onlineId),success_ids:items.map(x=>x.onlineId),pending_ids:[],failures:[],verified_at:new Date().toISOString(),evidence_ref:upstream};}
  f.putParent();const observedAt=new Date().toISOString(),mappings=items.map(x=>{const e=x.run.effects.at(-1);return {source_key:x.sourceKey,draft_id:x.draftId,online_product_id:x.onlineId,state_ref:x.state,terminal_intent_id:e.intent_id,terminal_evidence_ref:e.receipt?.evidence_ref??f.proof,terminal_evidence_sha256:hash(e.receipt?.evidence_ref??f.proof)};});
  const stage={batch_id:f.parent.batch_id,observed_at:observedAt,parent_target:10,online_count:10,promotion_eligible_count:10,runtime_statuses:items.map(x=>({source_key:x.sourceKey,draft_id:x.draftId,online_product_id:x.onlineId,state_ref:x.state,state:requiredState,last_intent_id:x.run.effects.at(-1).intent_id}))};if(action==='flash')Object.assign(stage,{discount_success_count:10,campaign_id:'5001',success_ids:items.map(x=>x.onlineId)});writeFileSync(upstream,JSON.stringify(stage));
  return f.file('projection-'+action+'.json',{kind:'batch_stage_authorization_projection',batch_id:f.parent.batch_id,parent_ref:f.parentRef,parent_sha256:hash(f.parentRef),action,target_count:10,observed_at:observedAt,mappings,stage_gate_refs:[{ref:upstream,sha256:hash(upstream)}]});
 }
 return {f,items,projection};
}
test('batch projection accepts two strictly reviewed quota recoveries through discount and flash without erasing failures',t=>{
 const f=quotaProjectionFixture(t),originals=f.items.slice(0,2).map(x=>structuredClone(x.run.effects[0])),discount=f.projection('discount');
 for(const x of f.items){engine.authorizeBatchStage(x.run,'discount',{evidence_ref:discount});assert.equal(engine.getNextAction(x.run).action,'discount');}
 for(const x of f.items){const intent=engine.beginAction(x.run,'discount'),ref=f.f.file('discount-'+x.onlineId+'.json',{}),receipt={source_key:x.sourceKey,observed_at:new Date().toISOString(),evidence_ref:ref,status:'verified',data:{campaign_id:'5001',online_product_ids:[x.onlineId],discount_off_pct:48,duration:{value:6,unit:'calendar_month'},auto_renew:true,country:'MY',store:'AutoRide.-MY',submitted_ids:[x.onlineId],success_ids:[x.onlineId],pending_ids:[],failures:[],result_status:'verified',row_evidence_ref:f.f.proof}};writeFileSync(ref,JSON.stringify({...receipt,action:'discount',intent_id:intent.intent_id}));engine.observeAction(x.run,'discount',receipt);}
 const flash=f.projection('flash');for(const x of f.items){engine.authorizeBatchStage(x.run,'flash',{evidence_ref:flash});assert.equal(engine.getNextAction(x.run).action,'flash');}for(let i=0;i<2;i++)assert.deepEqual(engine.loadRun(f.items[i].state).effects[0],originals[i]);
 for (const item of f.items) {
  const intent = engine.beginAction(item.run, 'flash');
  const ref = f.f.file('flash-' + item.onlineId + '.json', {});
  const receipt = {
   source_key: item.sourceKey, observed_at: new Date().toISOString(), evidence_ref: ref, status: 'verified',
   data: {
    campaign_id: '5002', online_product_ids: [item.onlineId], discount_off_pct: 49,
    duration: { value: 3, unit: 'day' }, auto_renew: true, country: 'MY', store: 'AutoRide.-MY',
    submitted_ids: [item.onlineId], success_ids: [item.onlineId], pending_ids: [], failures: [],
    result_status: 'verified', row_evidence_ref: f.f.proof
   }
  };
  writeFileSync(ref, JSON.stringify({ ...receipt, action: 'flash', intent_id: intent.intent_id }));
  engine.observeAction(item.run, 'flash', receipt);
  const restored = engine.loadRun(item.state);
  assert.equal(restored.effects.at(-1).receipt.data.campaign_id, '5002');
  assert.equal(engine.getNextAction(restored).action, null);
 }
});
for(const blockedSecond of ['failed','review_unconsumed','retry_submitting','retry_pending','retry_unknown','retry_failed','retry_missing_review','retry_mismatch'])test('batch projection rejects quota history '+blockedSecond+' despite declared complete parent counts',t=>{
 const f=quotaProjectionFixture(t,{blockedSecond}),ref=f.projection('discount'),before=readFileSync(f.items[0].state,'utf8');assert.throws(()=>engine.authorizeBatchStage(f.items[0].run,'discount',{evidence_ref:ref}),/review|retry|unresolved|online_ready|intent|ledger|snapshot/i);assert.equal(readFileSync(f.items[0].state,'utf8'),before);
});

import { createActor, createMachine } from 'xstate';
import { createHash, randomUUID } from 'node:crypto';
import { closeSync, existsSync, fsyncSync, openSync, readFileSync, realpathSync, renameSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, resolve } from 'node:path';
import { parseTask, MaterialsSchema, QualificationSchema, NativeQualificationSchema, ListingReviewSchema, ObservationSchema, VerifiedDataSchemas, IngestFailureReviewSchema, SourceKey, Id } from './schema.mjs';
import { createErpStages } from './erp-stages.mjs';

const NEXT={ready:'ingest',erp_ready:'claim',draft_ready:'publish',online_ready:'discount',discount_ready:'flash'};
const AUTH={ingest:'collect',claim:'claim',save:'publish',publish:'publish',discount:'discount',flash:'flash'};
const nativeIntake = run => run.task.collection_before_qualification === true && run.task.source?.platform === 'pdd';
const qualificationSchema = run => nativeIntake(run) ? NativeQualificationSchema : QualificationSchema;
const machine=createMachine({id:'one-product',initial:'preflight',states:{
  preflight:{on:{READY:'ready'}},ready:{on:{BEGIN_INGEST:'ingest_pending'}},
  ingest_pending:{on:{VERIFY_INGEST:'erp_ready',REVIEW_INGEST_FAILURE:'ready'}},erp_ready:{on:{BEGIN_CLAIM:'claim_pending'}},
  claim_pending:{on:{VERIFY_CLAIM:'draft_ready'}},draft_ready:{on:{BEGIN_SAVE:'save_pending',BEGIN_PUBLISH:'publish_pending'}},
  save_pending:{on:{VERIFY_SAVE:'draft_ready'}},publish_pending:{on:{VERIFY_PUBLISH:'online_ready',REVIEW_PUBLISH_FAILURE:'draft_ready'}},
  online_ready:{on:{BEGIN_DISCOUNT:'discount_pending'}},discount_pending:{on:{VERIFY_DISCOUNT:'discount_ready'}},
  discount_ready:{on:{BEGIN_FLASH:'flash_pending'}},flash_pending:{on:{VERIFY_FLASH:'complete'}},complete:{type:'final'}
}});
const clone=v=>structuredClone(v);
const keyOf=source=>source?source.platform+':'+source.product_id:null;
const json=path=>JSON.parse(readFileSync(path,'utf8'));
function date(value=new Date()) { const ms=new Date(value).getTime();if(!Number.isFinite(ms))throw new Error('Invalid time');return new Date(ms).toISOString(); }
function requireFile(path) {if(!existsSync(path)||!statSync(path).isFile())throw new Error('Evidence file missing: '+path);}
function checkRefs(value,key='') {
  if(typeof value==='string'&&(key.endsWith('_ref')||key.endsWith('_refs')||key==='clean_main_image_refs'))requireFile(value);
  else if(Array.isArray(value))for(const child of value)checkRefs(child,key);
  else if(value&&typeof value==='object')for(const [childKey,child]of Object.entries(value))checkRefs(child,childKey);
}
function proofMatches(run,evidence) {if(evidence.source_key!==keyOf(run.task.source))throw new Error('Receipt source ID/platform mismatch');checkRefs(evidence);}
function sourceIdentity(source) {
  const parsed=parseTask({batch_id:'identity',scope:{country:'MY',store:'AutoRide.-MY',multi_country:false,max_products:1},source,authorization:{collect:false,claim:false,publish:false,discount:false,flash:false,source_ref:'/identity'},parent_task_ref:null,pending_source_keys:[],pending_source_refs:[]});
  if(!parsed.source)throw new Error('Source is required');return parsed.source;
}

// Read only explicitly linked parent/pilot/diagnostic JSON. Business files remain untouched.
function safety(task) {
  requireFile(task.authorization.source_ref);
  const required=new Set();const historyRefs=new Set(task.pending_source_refs);let parent=null;let pilot=null;
  if(task.parent_task_ref){requireFile(task.parent_task_ref);parent=json(task.parent_task_ref);
    if(parent.scope?.listing_country!=='MY'||parent.scope?.store_name!=='AutoRide.-MY'||parent.scope?.multi_country_sales!==false)throw new Error('Parent scope mismatch');
    const pilotRef=parent.pilot_ref??parent.pilot?.pilot_ref;
    if(pilotRef){requireFile(pilotRef);pilot=json(pilotRef);}
    for(const document of [parent,pilot])if(document){
      for(const k of document.diagnostic_pending_source_keys??[])required.add(SourceKey.parse(k));
      const stage=document.stages?.selection_collection;
      for(const ref of [stage?.diagnostic_result_ref,stage?.recovery_retry_ref,document.results?.diagnostic_collection_ref,document.results?.recovery_retry_ref])if(ref)historyRefs.add(ref);
    }
    for(const product of parent.products??[]){
      const status=product.stage_status?.collection;
      if(product.identity?.source_key&&(status==='submitted'||product.erp_ingestion?.submitted_at)&&status!=='verified'&&status!=='failed')required.add(SourceKey.parse(product.identity.source_key));
    }
  }
  for(const ref of historyRefs){requireFile(ref);const document=json(ref);
    if(document.source_key)required.add(SourceKey.parse(document.source_key));
    for(const k of document.pending_source_keys??document.diagnostic_pending_source_keys??[])required.add(SourceKey.parse(k));
  }
  for(const k of required)if(!task.pending_source_keys.includes(k))throw new Error('Historical pending exclusion missing: '+k);
  const products=[...(parent?.products??[]),...(pilot?.products??[])];const onlineIds=new Set();const onlineSources=new Set();const inflightSources=new Set();const aliases=new Map();const inconsistencies=[];
  for(const p of products){const source=p.identity?.source_key;for(const id of [p.identity?.online_product_id,p.publish?.task_id])if(source&&id)aliases.set(String(id),source);}
  for(const p of products){const id=p.identity?.online_product_id;const source=p.identity?.source_key??id;
    if(id&&(p.online?.verified_at||p.stage_status?.listing==='verified'||p.publish?.final_status==='verified')){onlineIds.add(String(id));if(source)onlineSources.add(source);}
  }
  for(const id of pilot?.online_ids??[]){onlineIds.add(Id.parse(id));if(aliases.has(id))onlineSources.add(aliases.get(id));}
  for(const p of products){const source=p.identity?.source_key;
    if(source&&!onlineSources.has(source)&&p.publish?.submitted_at&&!['verified','failed'].includes(p.publish?.final_status))inflightSources.add(source);
  }
  for(const key of [...(pilot?.inflight_source_keys??[]),...(pilot?.pending_publication_source_keys??[])])if(!onlineSources.has(SourceKey.parse(key)))inflightSources.add(key);
  for(const id of pilot?.inflight_online_or_publish_task_ids??[]){Id.parse(id);const source=aliases.get(id);if(!onlineIds.has(id)&&!onlineSources.has(source))inflightSources.add(source??'unmapped-publish:'+id);}
  let limit=parent?.scope?.publication_limit??parent?.scope?.requested_count??null;
  if(parent&&(!Number.isInteger(limit)||limit<1))throw new Error('Parent publication limit unknown');
  const parentReported=parent?.progress?.verified_online_today;
  if(parentReported!==undefined&&(!Number.isInteger(parentReported)||parentReported<0))throw new Error('Invalid parent verified count');
  if(parentReported!==undefined&&parentReported!==onlineIds.size)inconsistencies.push('parent_verified_count_vs_id_details');
  const verified=Math.max(onlineIds.size,parentReported??0);
  let remaining=limit===null?null:Math.max(0,limit-verified-inflightSources.size);
  if(pilot){const maximum=pilot.scope?.maximum_new_publications??parent.pilot?.maximum_new_publications;
    if(!Number.isInteger(maximum)||maximum<1)throw new Error('Pilot publication limit unknown');
    const baseline=new Set(pilot.baseline_existing_online_ids??parent.pilot?.baseline_existing_online_ids??[]);
    const newOnline=[...onlineIds].filter(id=>!baseline.has(id)).length;
    const reported=pilot.counts?.new_verified_online;
    if(reported!==undefined&&(!Number.isInteger(reported)||reported<0))throw new Error('Invalid pilot verified count');
    if(reported!==undefined&&reported!==newOnline)inconsistencies.push('pilot_verified_count_vs_id_details');
    const pendingReported=pilot.counts?.new_publish_pending;
    if(pendingReported!==undefined&&pendingReported!==inflightSources.size)inconsistencies.push('pilot_inflight_count_vs_id_details');
    const used=Math.max(newOnline,reported??0)+inflightSources.size;
    remaining=Math.min(remaining,Math.max(0,maximum-used));
    const parentDuring=pilot.scope?.maximum_parent_verified_plus_inflight_during_pilot;
    if(parentDuring!==undefined){if(!Number.isInteger(parentDuring)||parentDuring<1)throw new Error('Pilot parent ceiling invalid');remaining=Math.min(remaining,Math.max(0,parentDuring-verified-inflightSources.size));}
  }
  if(inconsistencies.length)remaining=0;
  return {parent_verified:verified,parent_inflight:inflightSources.size,parent_limit:limit,remaining_publications:remaining,budget_inconsistencies:inconsistencies,excluded_source_keys:[...new Set([...task.pending_source_keys,...required])],online_source_keys:[...onlineSources],inflight_source_keys:[...inflightSources],history_refs:[...historyRefs]};
}

function validateReceipt(run,action,evidence,identity=run.identity,effect=run.effects.at(-1)) {
  const receipt=ObservationSchema.parse(evidence);proofMatches(run,receipt);
  if(receipt.status==='verified'){
    receipt.data=VerifiedDataSchemas[action].parse(receipt.data);
    if(action==='ingest'&&receipt.data.source_platform+':'+receipt.data.source_product_id!==receipt.source_key)throw new Error('Collection row source ID/platform mismatch');
    if(['save','publish'].includes(action)&&receipt.data.draft_id!==identity.draft_id)throw new Error('Draft ID mismatch');
    if(action==='publish'&&effect?.review?.content_binding){
      for(const key of ['promotion_candidate_ref','online_row_evidence_ref'])if(typeof receipt.data[key]!=='string')throw new Error('Bound publication requires independent online and promotion evidence');
      checkRefs(receipt.data);const a=realpathSync(receipt.data.promotion_candidate_ref),b=realpathSync(receipt.data.online_row_evidence_ref);
      if((process.platform==='win32'?a.toLowerCase():a)===(process.platform==='win32'?b.toLowerCase():b))throw new Error('Online row and promotion candidate require separate actual evidence files');
    }
    if(['discount','flash'].includes(action)&&receipt.data.online_product_ids[0]!==identity.online_product_id)throw new Error('Campaign whitelist must match exact verified online ID');
  }
  if(receipt.status==='failed'&&(!receipt.data||typeof receipt.data.reason!=='string'||!receipt.data.reason.trim()))throw new Error('Confirmed failure needs the platform error reason');
  if(action==='publish'&&receipt.data?.draft_id!==undefined&&receipt.data.draft_id!==identity.draft_id)throw new Error('Publication observation draft ID mismatch');
  return receipt;
}
export function readDraftDetailEvidence({source_key,draft_id,observed_at,evidence_ref}={}) {
  requireFile(evidence_ref);
  return createErpStages({}).prepareDraftDetailEvidence({source_key,draft_id,observed_at,evidence_ref,content_sha256:digest(evidence_ref),response:json(evidence_ref)});
}
function validateDraftDetailBinding(observed) {
  const declared=observed.detail_evidence;if(!declared)return;
  const actual=readDraftDetailEvidence(declared);
  // Older immutable reviews predate the separately captured source list price.
  const legacy=declared.projection?.sku_mapping?.every(row=>!Object.hasOwn(row,'source_original_price'));
  const comparable=legacy?{...actual,projection:{...actual.projection,sku_mapping:actual.projection.sku_mapping.map(({source_original_price,...row})=>row)}}:actual;
  if(valueDigest(comparable)!==valueDigest(declared))throw new Error('Draft detail evidence hash or projection mismatch');
  const p=actual.projection;
  if(actual.source_key!==observed.source_key||actual.draft_id!==observed.draft_id||Date.parse(actual.observed_at)>Date.parse(observed.observed_at)||observed.detail_verification?.identity_and_fields!==true||observed.detail_verification?.options_and_all_sku_rows!==true)throw new Error('Draft detail identity, time or full page binding missing');
  if(['country','store','title'].some(k=>p[k]!==observed[k])||p.logistics.weight_kg!==observed.logistics?.weight_kg||valueDigest(p.logistics.dimensions_cm)!==valueDigest(observed.logistics?.dimensions_cm)||valueDigest(p.main_images)!==valueDigest(observed.main_images?.map(x=>x.url)))throw new Error('Current listing differs from actual draft detail content');
  const rows=p.sku_mapping.filter(x=>x.enabled),seen=new Set();
  if(rows.length!==observed.sku_mapping?.length)throw new Error('Draft detail enabled SKU whitelist changed');
  for(const row of observed.sku_mapping){
    const source=rows.find(x=>x.source_sku_id===row.source_sku_id);
    if(!source||seen.has(row.source_sku_id)||['label','image_url','price_myr','stock'].some(k=>source[k]!==row[k])||['stock_location_id','tier_index'].some(k=>row[k]!==undefined&&valueDigest(source[k])!==valueDigest(row[k]))||row.source_price!==undefined&&row.source_price!==source.source_price&&row.source_price!==source.source_original_price)throw new Error('Draft detail source SKU mapping or saved price/stock mismatch');
    seen.add(row.source_sku_id);
  }
}
function listingIntegrity(review,integrity,qualification) {
  if(!review.content_binding){if(integrity)throw new Error('Bound listing review integrity missing its original content');return null;}
  const {prepared,observed}=review.content_binding;
  validateDraftDetailBinding(observed);
  if(observed.observation_gaps?.length)throw new Error('Current listing still has unverified observation gaps');
  createErpStages({}).verifyListingReadback({prepared,observed,listingReview:review});
  const stored=json(observed.logistics.saved_readback_ref),p=prepared.plan;
  if(p.logistics.estimated||qualification?.logistics.estimated){const authorized=qualification?.logistics.estimate_authorization;if(qualification?.logistics.estimated!==true||authorized?.source_key!==p.source_key||authorized.authorized_weight_kg!==p.logistics.weight_kg||qualification.logistics.weight_kg!==p.logistics.weight_kg)throw new Error('Reviewed estimated weight must retain the original product-specific authorization');}
  if(stored.source_key!==p.source_key||stored.draft_id!==p.draft_id||stored.saved_and_read_back!==true||stored.weight_kg!==p.logistics.weight_kg||JSON.stringify(stored.dimensions_cm)!==JSON.stringify(p.logistics.dimensions_cm)||!Number.isFinite(Date.parse(stored.observed_at))||Date.parse(stored.observed_at)>Date.parse(observed.observed_at))throw new Error('Saved logistics evidence does not match reviewed values');
  if(realpathSync(observed.logistics.saved_readback_ref)===realpathSync(review.evidence_ref))throw new Error('Saved logistics requires independent readback evidence');
  for(const image of p.image_manifest){
    if(typeof image.content_ref!=='string')throw new Error('Reviewed local image content reference required');
    requireFile(image.content_ref);if(digest(image.content_ref)!==image.content_sha256)throw new Error('Reviewed image content hash changed');
  }
  const refs=new Set();const collect=(value,key='')=>{
    if(typeof value==='string'&&(key.endsWith('_ref')||key.endsWith('_refs')||key==='clean_main_image_refs')){requireFile(value);refs.add(realpathSync(value));}
    else if(Array.isArray(value))for(const child of value)collect(child,key);
    else if(value&&typeof value==='object')for(const [k,v]of Object.entries(value))collect(v,k);
  };collect(review);
  const current={review_sha256:valueDigest(review),references:[...refs].sort().map(ref=>({ref,sha256:digest(ref)}))};
  if(integrity&&JSON.stringify(current)!==JSON.stringify(integrity))throw new Error('Listing review evidence integrity/hash changed');
  return current;
}
function validatedSnapshot(run) {
  const actor=createActor(machine);actor.start();
  const identity={source_key:keyOf(run.task.source),draft_id:null,online_product_id:null};
  try{
    const reviews=validateIngestFailureReviews(run);const intentIds=new Set();
    if(run.materials){proofMatches(run,MaterialsSchema.parse(run.materials));const source=json(run.materials.source_ref);const platform=source.platform??source.source_platform;
      const id=source.goodsId??source.goods_id??source.source_product_id??source.offerId;
      if(platform!==run.task.source?.platform||id!==run.task.source?.product_id)throw new Error('Material source platform or string ID mismatch');}
    if(run.qualification)proofMatches(run,qualificationSchema(run).parse(run.qualification));
    if(nativeIntake(run)||(run.materials&&run.qualification))actor.send({type:'READY'});
    const recovery=run.listing_recovery;
    const applyRecovery=()=>{
      if(!recovery)return;
      const prior=run.effects.find(e=>e.intent_id===recovery.after_intent_id);
      if(!prior||recovery.source_key!==identity.source_key||recovery.previous_draft_id!==identity.draft_id)throw new Error('Listing recovery identity mismatch');
      if(digest(recovery.evidence_ref)!==recovery.evidence_sha256)throw new Error('Listing recovery evidence changed');
      if(recovery.draft_id!==identity.draft_id){
        if(prior.status!=='verified'||actor.getSnapshot().value!=='draft_ready'||run.effects.slice(0,run.effects.indexOf(prior)+1).some(e=>e.action==='publish'))throw new Error('Cannot replace a submitted draft');
        const detail=json(recovery.evidence_ref),d=detail.bean;
        if(detail.type!=='SUCCESS'||String(detail.code)!=='200'||d?.id!==recovery.draft_id||
          d.sourceInfo?.sourcePlatformCode+':'+d.sourceInfo?.sourceId!==identity.source_key||
          d.platformInfo?.region!==run.task.scope.country||d.platformInfo?.shopName!==run.task.scope.store)throw new Error('Recovered draft source or store mismatch');
        const enabled=d.itemInfo.model.filter(row=>String(row.modelStatus)==='1');
        if(enabled.length!==1||enabled[0].sourceModelId!==recovery.sku_id)throw new Error('Recovered draft source SKU mismatch');
        identity.draft_id=recovery.draft_id;
      }else{
        if(prior.action!=='publish'||prior.status!=='failed'||prior.attempt!==1||actor.getSnapshot().value!=='publish_pending')throw new Error('Retry requires the original terminal publish failure');
        const proof=json(recovery.evidence_ref);
        if(proof.failed_intent_id!==prior.intent_id||proof.draft_id!==identity.draft_id||proof.source_key!==identity.source_key||proof.correction_verified!==true||!proof.field||proof.before===undefined||proof.after===undefined||valueDigest(proof.before)===valueDigest(proof.after)||!proof.platform_diagnostic_ref||!proof.saved_readback_ref)throw new Error('Retry correction and field diagnosis must be verified');
        if(digest(proof.platform_diagnostic_ref)!==recovery.diagnostic_sha256||digest(proof.saved_readback_ref)!==recovery.readback_sha256)throw new Error('Retry correction evidence changed');
        const corrected=readDraftDetailEvidence({source_key:identity.source_key,draft_id:identity.draft_id,observed_at:proof.saved_observed_at,evidence_ref:proof.saved_readback_ref});
        if(Date.parse(corrected.observed_at)<=Date.parse(prior.receipt.observed_at)||
          corrected.content_sha256===prior.review?.content_binding?.observed?.detail_evidence?.content_sha256)throw new Error('Retry requires a later corrected saved draft');
        actor.send({type:'REVIEW_PUBLISH_FAILURE'});
      }
    };
    for(const [i,effect]of run.effects.entries()){
      if(effect.action==='claim'&&(!run.qualification||(!nativeIntake(run)&&!run.materials)))throw new Error('Claim requires verified source qualification and any required materials');
      if(!Object.hasOwn(AUTH,effect.action)||effect.source_key!==identity.source_key||!effect.intent_id||intentIds.has(effect.intent_id)||!Number.isFinite(Date.parse(effect.deadline))||!Number.isFinite(Date.parse(effect.started_at)))throw new Error('Invalid effect intent ledger');
      intentIds.add(effect.intent_id);
      const previous=run.effects[i-1],retryReview=previous&&reviews.get(previous.intent_id);
      const retryPublication=previous?.status==='failed'&&previous.action==='publish'&&recovery?.after_intent_id===previous.intent_id;
      if(retryPublication){
        if(effect.action!=='publish'||effect.attempt!==2||effect.retry_of_intent_id!==previous.intent_id||effect.failure_review!==undefined)throw new Error('Only one reviewed publication retry is allowed');
        if(effect.review?.content_binding?.observed?.detail_evidence?.content_sha256!==recovery.readback_sha256)throw new Error('Retry preflight does not match corrected saved detail');
      }else if(previous?.status==='failed'){
        if(!retryReview||effect.action!=='ingest'||effect.retry_of_intent_id!==previous.intent_id||effect.attempt!==previous.attempt+1||JSON.stringify(effect.failure_review)!==JSON.stringify(reviewIntentBinding(retryReview)))throw new Error('Retry intent lacks exact one-use failed-ingest review binding');
      }else if(effect.retry_of_intent_id!==undefined||effect.failure_review!==undefined)throw new Error('Retry review requires the immediately preceding failed ingest');
      if(!['submitting','pending','unknown','failed','verified'].includes(effect.status))throw new Error('Invalid effect status');
      const before=actor.getSnapshot().value;actor.send({type:'BEGIN_'+effect.action.toUpperCase()});
      if(actor.getSnapshot().value===before)throw new Error('Out-of-order action in effect ledger: '+effect.action);
      if(effect.action==='publish'){
        if(!effect.review)throw new Error('Publish intent lacks listing proof');const review=ListingReviewSchema.parse(effect.review);proofMatches(run,review);
        if(review.draft_id!==identity.draft_id)throw new Error('Listing review draft ID mismatch');
        if(review.content_binding&&!effect.review_integrity)throw new Error('Bound listing review lacks durable integrity binding');
        listingIntegrity(review,effect.review_integrity,run.qualification);
      }
      if(effect.status==='verified'){
        const receipt=validateReceipt(run,effect.action,effect.receipt,identity,effect);
        if(receipt.status!=='verified')throw new Error('Verified effect lacks verified receipt');
        if(effect.action==='claim')identity.draft_id=receipt.data.draft_id;
        if(effect.action==='publish')identity.online_product_id=receipt.data.online_product_id;
        actor.send({type:'VERIFY_'+effect.action.toUpperCase()});
      }else if(effect.status==='failed'&&reviews.has(effect.intent_id))actor.send({type:'REVIEW_INGEST_FAILURE'});
      else if(i!==run.effects.length-1&&recovery?.after_intent_id!==effect.intent_id)throw new Error('Unresolved intent before later effects');
      if(effect.receipt)validateReceipt(run,effect.action,effect.receipt,identity,effect);
      if(recovery?.after_intent_id===effect.intent_id)applyRecovery();
    }
    return {snapshot:actor.getPersistedSnapshot(),identity};
  }finally{actor.stop();}
}
function bind(run,path){Object.defineProperty(run,'_statePath',{value:path,writable:true,enumerable:false,configurable:true});return run;}
function update(run,fn){const next=clone(run);if(run._statePath)bind(next,run._statePath);const result=fn(next);const built=validatedSnapshot(next);next.snapshot=built.snapshot;next.identity=built.identity;next.updated_at=date();if(run._statePath)saveRun(next,run._statePath);Object.assign(run,next);return result??run;}

const digest=path=>createHash('sha256').update(readFileSync(path)).digest('hex');
const valueDigest=value=>createHash('sha256').update(JSON.stringify(value)).digest('hex');
function batchRef(path) {if(typeof path!=='string'||!isAbsolute(path))throw new Error('Absolute batch evidence/state reference required');requireFile(path);return realpathSync(path);}
const pathKey=path=>{const value=batchRef(path);return process.platform==='win32'?value.toLowerCase():value;};
const sameRef=(a,b)=>pathKey(a)===pathKey(b);
function exactIds(values,expected,label) {if(!Array.isArray(values)||values.length!==expected.length||new Set(values).size!==values.length||values.some(v=>typeof v!=='string'||!expected.includes(v)))throw new Error('Exact complete '+label+' whitelist required');}
function ingestReviewParentBinding(run,review,{active=false}={}) {
  if(!run._statePath||!run.task.parent_task_ref||!sameRef(review.parent_task_ref,run.task.parent_task_ref)||!sameRef(run.task.authorization.source_ref,run.task.parent_task_ref))throw new Error('Failed-ingest review requires the original durable parent authorization');
  const parentRef=batchRef(run.task.parent_task_ref),parent=json(parentRef),s=parent.scope??{};
  if(parent.batch_id!==review.parent_batch_id||parent.workflow_order!=='batch_stage_gated'||s.max_products!==10||s.requested_count!==10||s.publication_limit!==10||s.listing_country!=='MY'||s.store_name!=='AutoRide.-MY'||s.multi_country_sales!==false||s.country!==undefined&&s.country!=='MY'||s.store!==undefined&&s.store!=='AutoRide.-MY'||s.multi_country!==undefined&&s.multi_country!==false)throw new Error('Failed-ingest review parent ten-item MY scope mismatch');
  if(active&&(digest(parentRef)!==review.parent_task_sha256||parent.authorization?.collect!==true||run.task.authorization.collect!==true||parent.current_stage!=='selection_collection'))throw new Error('Failed-ingest review parent hash, stage or collect authorization changed');
  if(!Array.isArray(parent.products)||parent.products.length!==10)throw new Error('Failed-ingest review needs the complete ten-source batch');
  const mappings=parent.products.map(p=>{const x=p.identity??{},source=SourceKey.parse(x.source_key),[platform,id]=source.split(':');if(x.source_platform!==platform||x.source_product_id!==id)throw new Error('Parent source platform/ID mismatch');if(typeof p.runtime_state_ref!=='string'||!isAbsolute(p.runtime_state_ref))throw new Error('Parent runtime state mapping required');return {source_key:source,state_ref:resolve(p.runtime_state_ref)};}).sort((a,b)=>a.source_key.localeCompare(b.source_key));
  exactIds(parent.planned_source_keys,mappings.map(x=>x.source_key),'ingest review source');
  if(new Set(mappings.map(x=>x.source_key)).size!==10||new Set(mappings.map(x=>process.platform==='win32'?x.state_ref.toLowerCase():x.state_ref)).size!==10)throw new Error('Duplicate parent source/state mapping');
  const own=mappings.find(x=>x.source_key===keyOf(run.task.source));if(!own||!sameRef(own.state_ref,run._statePath))throw new Error('Failed-ingest review source/state mapping changed');
  return {parent_task_ref:parentRef,parent_batch_id:parent.batch_id,scope:review.scope,mappings};
}
const reviewIntentBinding=entry=>({review_id:entry.review_id,evidence_ref:entry.evidence_ref,evidence_sha256:entry.evidence_sha256});
function validateReviewDedup(review,receipt,quotaAt,{active,now}) {
  const rows=json(review.fresh_dedup_ref),id=review.source_key.split(':')[1],paths={collection:'/api/product/collect/getPage',draft:'/api/product/draft/getPage',online:'/api/product/shop/getPage'};
  if(!Array.isArray(rows))throw new Error('Review needs original fresh dedup query results');
  const target=rows.filter(x=>x?.id===id);if(target.length!==3||new Set(target.map(x=>x.kind)).size!==3)throw new Error('Review raw dedup must cover exactly three unique target-source query kinds');
  const observed=[];for(const row of target){
    const result=row.results?.['fresh_'+row.kind+'_dedup'],render=result?.render;
    if(!Object.hasOwn(paths,row.kind)||row.status!=='completed'||result?.completed!==true||!Number.isInteger(result.request_id)||result.request_id<1||result.path!==paths[row.kind]||result.status!==200||result.filters_verified!==true||result.render_verified!==true||result.loading_cycle_observed!==true||render?.render_verified!==true||render.row_count!==0||render.empty!==true||render.loading!==false)throw new Error('Review raw dedup query/render/zero-row proof invalid: '+row.kind);
    const at=Date.parse(result.observed_at);if(!Number.isFinite(at)||at<quotaAt||at<Date.parse(receipt.observed_at)||at>Date.parse(review.observed_at)||active&&(at>new Date(now).getTime()||new Date(now).getTime()-at>15*60*1000))throw new Error('Review raw dedup observation is stale or out of order');observed.push(at);
  }
  if(Date.parse(review.dedup.observed_at)!==Math.max(...observed))throw new Error('Review dedup summary must match the raw latest observation time');
}
function validateIngestFailureReview(run,entry,{active=false,now=new Date(),bindingRequired=true}={}) {
  if(!entry||typeof entry.review_id!=='string'||!entry.review_id||!/^[a-f0-9]{64}$/.test(entry.evidence_sha256??'')||bindingRequired&&!entry.binding)throw new Error('Invalid failed-ingest review ledger or missing stable binding');
  const evidenceRef=batchRef(entry.evidence_ref);if(digest(evidenceRef)!==entry.evidence_sha256)throw new Error('Failed-ingest review evidence hash changed');
  const review=IngestFailureReviewSchema.parse(json(evidenceRef));proofMatches(run,review);
  const failed=run.effects.find(x=>x.intent_id===review.failed_intent_id);
  if(entry.source_key!==review.source_key||entry.failed_intent_id!==review.failed_intent_id||!failed||failed.action!=='ingest'||failed.status!=='failed'||failed.receipt?.status!=='failed'||!Number.isInteger(failed.attempt)||failed.attempt<1)throw new Error('Review requires an exact confirmed failed ingest intent');
  if(entry.failed_effect_sha256!==valueDigest(failed))throw new Error('Original failed ingest intent/receipt/history hash changed');
  const receipt=validateReceipt(run,'ingest',failed.receipt),data=receipt.data,[platform,id]=review.source_key.split(':');
  if(data.code!=='201010'||data.source_platform!==platform||data.source_product_id!==id||!sameRef(receipt.evidence_ref,review.failed_evidence_ref))throw new Error('Review requires original exact-source quota failure 201010 proof');
  for(const [ref,sha]of [[review.failed_evidence_ref,review.failed_evidence_sha256],[review.continue_instruction_ref,review.continue_instruction_sha256],[review.quota_restored_ref,review.quota_restored_sha256],[review.fresh_dedup_ref,review.fresh_dedup_sha256]])if(digest(batchRef(ref))!==sha)throw new Error('Failed-ingest review provenance proof hash changed');
  const quotaAt=Date.parse(json(review.quota_restored_ref).observed_at),dedupAt=Date.parse(review.dedup.observed_at),reviewAt=Date.parse(review.observed_at);
  if(review.dedup.source_key!==review.source_key||!Number.isFinite(quotaAt)||quotaAt<Date.parse(receipt.observed_at)||dedupAt<quotaAt||dedupAt<Date.parse(receipt.observed_at)||reviewAt<dedupAt)throw new Error('Failed-ingest review quota/dedup source or observation order is stale');
  validateReviewDedup(review,receipt,quotaAt,{active,now});
  if(active){const nowAt=new Date(now).getTime();if(!Number.isFinite(nowAt)||nowAt<reviewAt||nowAt-dedupAt>15*60*1000)throw new Error('Failed-ingest review requires fresh dedup within fifteen minutes');}
  const binding=ingestReviewParentBinding(run,review,{active});if(entry.binding&&JSON.stringify(entry.binding)!==JSON.stringify(binding))throw new Error('Failed-ingest review stable parent source/scope binding changed');
  return {review,failed,binding};
}
function validateIngestFailureReviews(run) {
  if(run.ingest_failure_reviews===undefined)return new Map();if(!Array.isArray(run.ingest_failure_reviews))throw new Error('Invalid failed-ingest review ledger');
  const found=new Map(),ids=new Set();for(const entry of run.ingest_failure_reviews){validateIngestFailureReview(run,entry);if(found.has(entry.failed_intent_id)||ids.has(entry.review_id))throw new Error('Duplicate failed-ingest review');found.set(entry.failed_intent_id,entry);ids.add(entry.review_id);}return found;
}
export function reviewIngestFailure(run,{evidence_ref,now}={}) {
  if(!run._statePath)throw new Error('Review requires a durable state file');
  const failed=run.effects.at(-1);if(!failed||failed.action!=='ingest'||failed.status!=='failed')throw new Error('Review requires the current confirmed failed ingest');
  if(run.ingest_failure_reviews?.some(x=>x.failed_intent_id===failed.intent_id))throw new Error('Failed ingest already reviewed; no duplicate grant');
  const ref=batchRef(evidence_ref),entry={review_id:randomUUID(),source_key:keyOf(run.task.source),failed_intent_id:failed.intent_id,failed_effect_sha256:valueDigest(failed),evidence_ref:ref,evidence_sha256:digest(ref)};
  entry.binding=validateIngestFailureReview(run,entry,{active:true,now,bindingRequired:false}).binding;
  return update(run,next=>{(next.ingest_failure_reviews??=[]).push(entry);return clone(entry);});
}
function batchParentBinding(run,action) {
  if(!['discount','flash'].includes(action))throw new Error('Batch stage action must be discount or flash');
  if(!run._statePath||!run.task.parent_task_ref)throw new Error('Durable item and original parent required');
  const parentRef=batchRef(run.task.parent_task_ref);if(!sameRef(run.task.authorization.source_ref,parentRef))throw new Error('Original authorization source must remain the parent');
  const parent=json(parentRef),s=parent.scope??{},n=s.max_products;
  if(n!==10||s.requested_count!==n||s.publication_limit!==n||s.listing_country!=='MY'||s.store_name!=='AutoRide.-MY'||s.multi_country_sales!==false||s.country!==undefined&&s.country!=='MY'||s.store!==undefined&&s.store!=='AutoRide.-MY'||s.multi_country!==undefined&&s.multi_country!==false||parent.workflow_order!=='batch_stage_gated')throw new Error('Current ten-item MY batch scope mismatch');
  if(parent.authorization?.[action]!==true)throw new Error('Current parent stage authorization denied');
  const phases=action==='discount'?['product_discount','discount']:['flash_sale','flash'];if(!phases.includes(parent.current_stage))throw new Error('Parent batch stage/phase mismatch');
  if(!Array.isArray(parent.products)||parent.products.length!==n)throw new Error('Complete active parent product count required');
  const mappings=parent.products.map(p=>{const x=p.identity??{};SourceKey.parse(x.source_key);Id.parse(x.draft_id);Id.parse(x.online_product_id);if(p.stage_status?.listing!=='verified'||p.online?.promotion_eligible!==true)throw new Error('Every parent product needs verified listing and promotion eligibility');return {source_key:x.source_key,draft_id:x.draft_id,online_product_id:x.online_product_id,state_ref:batchRef(p.runtime_state_ref)};}).sort((a,b)=>a.source_key.localeCompare(b.source_key));
  for(const key of ['source_key','draft_id','online_product_id','state_ref'])if(new Set(mappings.map(x=>key==='state_ref'?pathKey(x[key]):x[key])).size!==n)throw new Error('Duplicate active batch mapping '+key);
  exactIds(parent.planned_source_keys,mappings.map(x=>x.source_key),'active source');
  const own=mappings.find(x=>x.source_key===keyOf(run.task.source));if(!own||own.draft_id!==run.identity.draft_id||own.online_product_id!==run.identity.online_product_id||!sameRef(own.state_ref,run._statePath))throw new Error('Item source/draft/online/state identity not in parent batch mapping');
  const listing=parent.stages?.listing;if(listing?.status!=='completed'||listing.verified_online_count!==n||listing.promotion_eligible_count!==n||parent.summary?.verified_online!==n||parent.summary?.promotion_eligible_verified!==n)throw new Error('Parent listing stage must be completed for all ten eligible online products');
  const kind=action==='discount'?'product_discount':'flash_sale',campaigns=parent.campaigns?.filter(x=>x.kind===kind);if(!Array.isArray(campaigns)||campaigns.length!==1)throw new Error('Unique parent campaign policy required');
  const campaign=campaigns[0],off=action==='discount'?48:49,duration=action==='discount'?{value:6,unit:'calendar_month'}:{value:3,unit:'day'};
  if(campaign.scope_mode!=='explicit_ids'||campaign.discount_off_pct!==off||campaign.duration?.value!==duration.value||campaign.duration?.unit!==duration.unit||campaign.auto_renew!==true)throw new Error('Fixed parent campaign scope/discount/duration/renewal policy mismatch');
  const onlineIds=mappings.map(x=>x.online_product_id);exactIds(campaign.requested_product_ids,onlineIds,'parent campaign');
  let sharedCampaignId=null,upstreamRef=action==='discount'?batchRef(listing.result_ref):null;
  if(action==='flash'){
    const stage=parent.stages?.discount??parent.stages?.product_discount;if(stage?.status!=='completed'||stage.verified_count!==n)throw new Error('Parent discount stage must be completed for all ten');
    const discounts=parent.campaigns?.filter(x=>x.kind==='product_discount');if(discounts?.length!==1)throw new Error('Unique completed shared discount campaign required');const discount=discounts[0],r=discount.result;Id.parse(discount.campaign_id);sharedCampaignId=discount.campaign_id;
    if(discount.discount_off_pct!==48||discount.duration?.value!==6||discount.duration?.unit!=='calendar_month'||discount.auto_renew!==true||!r||!Number.isFinite(Date.parse(r.verified_at))||!Array.isArray(r.pending_ids)||r.pending_ids.length||!Array.isArray(r.failures)||r.failures.length)throw new Error('Completed original shared discount result required');
    exactIds(r.submitted_ids,onlineIds,'discount submitted');exactIds(r.success_ids,onlineIds,'discount success');upstreamRef=batchRef(r.evidence_ref);
  }
  return {parent,parentRef,mappings,binding:{parent_ref:parentRef,batch_id:parent.batch_id,target_count:n,country:'MY',store:'AutoRide.-MY',multi_country:false,mappings,upstream_gate_ref:upstreamRef,policy:{kind,scope_mode:'explicit_ids',discount_off_pct:off,duration,auto_renew:true,requested_product_ids:[...onlineIds].sort()},shared_discount_campaign_id:sharedCampaignId}};
}
function verifyProjectionFiles(gate) {
  if(!Array.isArray(gate.stage_gate_refs)||gate.stage_gate_refs.length!==1)throw new Error('One explicit upstream stage gate evidence required');
  for(const x of [...gate.stage_gate_refs,...gate.mappings.map(m=>({ref:m.terminal_evidence_ref,sha256:m.terminal_evidence_sha256}))])if(!/^[a-f0-9]{64}$/.test(x.sha256??'')||digest(batchRef(x.ref))!==x.sha256)throw new Error('Batch stage evidence hash mismatch');
}
function assertProjectedStageCurrent(run,action) {
  const entries=run.task.batch_stage_authorizations;if(entries===undefined)return;if(!Array.isArray(entries))throw new Error('Invalid batch projection ledger');
  const found=entries.filter(x=>x.action===action);if(found.length!==1)throw new Error('Current batch stage projection missing or ambiguous');const entry=found[0];
  const ref=batchRef(entry.evidence_ref);if(entry.kind!=='batch_stage_authorization_projection'||digest(ref)!==entry.evidence_sha256)throw new Error('Batch projection evidence changed');
  const gate=json(ref);verifyProjectionFiles(gate);const current=batchParentBinding(run,action);
  if(JSON.stringify(current.binding)!==JSON.stringify(entry.binding))throw new Error('Stable parent batch projection binding changed');
  const requiredAction=action==='discount'?'publish':'discount';
  for(const row of gate.mappings){
    const peer=loadRun(row.state_ref);if(!sameRef(peer.task.parent_task_ref,current.parentRef)||!sameRef(peer.task.authorization.source_ref,current.parentRef)||peer.identity.source_key!==row.source_key||peer.identity.draft_id!==row.draft_id||peer.identity.online_product_id!==row.online_product_id)throw new Error('Current peer batch identity changed');
    const index=peer.effects.findIndex(x=>x.intent_id===row.terminal_intent_id&&x.action===requiredAction&&x.status==='verified');if(index<0)throw new Error('Current peer terminal intent no longer verified');const effect=peer.effects[index],tail=peer.effects.slice(index+1),receipt=validateReceipt(peer,requiredAction,effect.receipt),raw=json(row.terminal_evidence_ref);
    if(!sameRef(receipt.evidence_ref,row.terminal_evidence_ref)||receipt.observed_at!==raw.observed_at||JSON.stringify(receipt.data)!==JSON.stringify(VerifiedDataSchemas[requiredAction].parse(raw.data)))throw new Error('Current peer terminal receipt changed');
    if(tail.length>1||tail.some(x=>x.action!==action||x.status==='failed'))throw new Error('Peer advanced beyond or failed the current batch stage');
  }
}
export function authorizeBatchStage(run,action,{evidence_ref}={}) {
  if(!['discount','flash'].includes(action))throw new Error('Batch stage action must be discount or flash');
  if(run.task.authorization[action]===true||run.task.batch_stage_authorizations?.some(x=>x.action===action))throw new Error('Batch stage authority already projected; no repeat write');
  const ref=batchRef(evidence_ref),gate=json(ref),current=batchParentBinding(run,action),{parent,parentRef,mappings}=current;
  if(gate.kind!=='batch_stage_authorization_projection'||gate.action!==action||gate.batch_id!==parent.batch_id||gate.target_count!==10||!sameRef(gate.parent_ref,parentRef))throw new Error('Batch stage projection kind/action/parent/count mismatch');
  if(!/^[a-f0-9]{64}$/.test(gate.parent_sha256??'')||digest(parentRef)!==gate.parent_sha256)throw new Error('Stale parent authorization snapshot hash');
  if(!Number.isFinite(Date.parse(gate.observed_at))||!Array.isArray(gate.mappings)||gate.mappings.length!==10)throw new Error('Complete current batch mappings and observation time required');
  for(const key of ['source_key','draft_id','online_product_id','state_ref'])if(new Set(gate.mappings.map(x=>key==='state_ref'?pathKey(x[key]):x[key])).size!==10)throw new Error('Duplicate batch projection mapping '+key);
  verifyProjectionFiles(gate);if(!sameRef(gate.stage_gate_refs[0].ref,current.binding.upstream_gate_ref))throw new Error('Upstream stage gate is not bound to the parent result');const requiredAction=action==='discount'?'publish':'discount',requiredState=action==='discount'?'online_ready':'discount_ready',loaded=[];
  for(const expected of mappings){
    const row=gate.mappings.find(x=>x.source_key===expected.source_key);if(!row||row.draft_id!==expected.draft_id||row.online_product_id!==expected.online_product_id||!sameRef(row.state_ref,expected.state_ref))throw new Error('Exact parent/runtime projection mapping required');
    const peer=loadRun(row.state_ref),last=peer.effects.at(-1);
    // loadRun already replays the ledger and validates every review/provenance.
    // Preserve a quota failure only when its exact, review-bound retry verified.
    const unresolved=peer.effects.some((effect,index)=>{
      if(effect.status==='verified')return false;
      const retry=peer.effects[index+1],review=peer.ingest_failure_reviews?.find(x=>x.failed_intent_id===effect.intent_id);
      return effect.action!=='ingest'||effect.status!=='failed'||!review||retry?.action!=='ingest'||retry.status!=='verified'||retry.retry_of_intent_id!==effect.intent_id||JSON.stringify(retry.failure_review)!==JSON.stringify(reviewIntentBinding(review));
    });
    if(peer.snapshot.value!==requiredState||!last||last.action!==requiredAction||last.status!=='verified'||unresolved)throw new Error('Every runtime must be '+requiredState+' with no unresolved intent');
    if(!sameRef(peer.task.parent_task_ref,parentRef)||!sameRef(peer.task.authorization.source_ref,parentRef)||peer.identity.source_key!==row.source_key||peer.identity.draft_id!==row.draft_id||peer.identity.online_product_id!==row.online_product_id)throw new Error('Runtime parent or stable identity mismatch');
    const receipt=validateReceipt(peer,requiredAction,last.receipt),raw=json(row.terminal_evidence_ref);
    if(row.terminal_intent_id!==last.intent_id||!sameRef(row.terminal_evidence_ref,receipt.evidence_ref)||raw.status!=='verified'||raw.action!==requiredAction||raw.intent_id!==last.intent_id||raw.source_key!==row.source_key||raw.observed_at!==receipt.observed_at)throw new Error('Exact verified terminal receipt/intent proof required');
    const data=VerifiedDataSchemas[requiredAction].parse(raw.data);if(JSON.stringify(data)!==JSON.stringify(receipt.data))throw new Error('Referenced terminal proof differs from verified receipt');
    if(action==='discount'&&data.promotion_eligible!==true||action==='flash'&&data.campaign_id!==current.binding.shared_discount_campaign_id)throw new Error('Eligible online proof or shared discount campaign mismatch');
    if(Date.parse(gate.observed_at)<Date.parse(receipt.observed_at))throw new Error('Stale projection predates terminal proof');loaded.push({row,peer,last,receipt});
  }
  const self=loaded.find(x=>sameRef(x.row.state_ref,run._statePath));if(!self||self.peer.revision!==run.revision)throw new Error('State revision conflict; reload before projection');
  const upstreamRef=gate.stage_gate_refs[0].ref,upstream=json(upstreamRef);
  if(upstream.batch_id!==parent.batch_id||upstream.parent_target!==10||!Number.isFinite(Date.parse(upstream.observed_at))||Date.parse(gate.observed_at)<Date.parse(upstream.observed_at)||!Array.isArray(upstream.runtime_statuses)||upstream.runtime_statuses.length!==10)throw new Error('Current complete upstream stage gate required');
  if(action==='discount'&&(upstream.online_count!==10||upstream.promotion_eligible_count!==10)||action==='flash'&&(upstream.discount_success_count!==10||upstream.campaign_id!==current.binding.shared_discount_campaign_id))throw new Error('Upstream stage terminal coverage mismatch');
  for(const x of loaded){const rows=upstream.runtime_statuses.filter(r=>r.source_key===x.row.source_key);if(rows.length!==1)throw new Error('Unique upstream source mapping required');const r=rows[0];if(r.draft_id!==x.row.draft_id||r.online_product_id!==x.row.online_product_id||r.state!==requiredState||r.last_intent_id!==x.last.intent_id||!sameRef(r.state_ref,x.row.state_ref)||Date.parse(upstream.observed_at)<Date.parse(x.receipt.observed_at))throw new Error('Stale upstream runtime identity/intent proof');}
  if(action==='flash'){exactIds(upstream.success_ids,mappings.map(x=>x.online_product_id),'upstream discount success');const result=(parent.campaigns.find(x=>x.kind==='product_discount')).result;if(!sameRef(result.evidence_ref,upstreamRef))throw new Error('Discount result must reference the verified upstream stage gate');}
  const entry={kind:gate.kind,action,evidence_ref:ref,evidence_sha256:digest(ref),parent_ref:parentRef,parent_sha256_at_projection:gate.parent_sha256,projected_at:date(),binding:current.binding};
  return update(run,next=>{next.task.authorization[action]=true;(next.task.batch_stage_authorizations??=[]).push(entry);return clone(entry);});
}

export function createRun(task,{now}={}) {
  const parsed=parseTask(task);const safetyState=safety(parsed);
  const run={runtime_version:1,revision:0,task:parsed,created_at:date(now),updated_at:date(now),materials:null,qualification:null,effects:[],identity:{source_key:keyOf(parsed.source),draft_id:null,online_product_id:null},safety:safetyState};
  run.snapshot=validatedSnapshot(run).snapshot;return run;
}
export function selectSource(run,source) {
  return update(run,next=>{if(next.effects.length||next.materials||next.qualification)throw new Error('Source is locked after evidence or intent');const parsed=sourceIdentity(source);const key=keyOf(parsed);const gate=safety(next.task);
    if(gate.excluded_source_keys.includes(key))throw new Error('Historical pending source: reconcile only');
    if(gate.remaining_publications===null)throw new Error('Parent publication budget unknown');
    if(gate.remaining_publications===0)throw new Error('Parent publication cap reached');
    if(gate.online_source_keys.includes(key)||gate.inflight_source_keys.includes(key))throw new Error('Source already published or publication pending');next.task.source=parsed;next.safety=gate;});
}
function sourceEvidenceLocked(run) {
  return run.effects.length && !(nativeIntake(run) && run.effects.every(effect => effect.action === 'ingest') &&
    run.effects.at(-1).status === 'verified');
}
export function recordMaterials(run,evidence) {
  return update(run,next=>{if(sourceEvidenceLocked(next))throw new Error('Materials are locked after external intent');next.materials=MaterialsSchema.parse(evidence);proofMatches(next,next.materials);});
}
export function recordQualification(run,evidence) {
  return update(run,next=>{if(sourceEvidenceLocked(next))throw new Error('Qualification is locked after external intent');next.qualification=qualificationSchema(next).parse(evidence);proofMatches(next,next.qualification);});
}
export function continueListing(run,{draft_id,sku_id,evidence_ref}={}) {
  const last=run.effects.at(-1);
  if(!run._statePath||!last||!run.task.authorization.publish)throw new Error('Durable authorized listing state required');
  if(run.listing_recovery){
    if(run.listing_recovery.draft_id===draft_id&&sameRef(run.listing_recovery.evidence_ref,evidence_ref))return run;
    throw new Error('Listing recovery already exists');
  }
  const ref=batchRef(evidence_ref),observed_at=statSync(ref).mtime.toISOString();
  const recovery={source_key:run.identity.source_key,previous_draft_id:run.identity.draft_id,draft_id,sku_id:sku_id??null,
    after_intent_id:last.intent_id,evidence_ref:ref,evidence_sha256:digest(ref),observed_at};
  if(draft_id===run.identity.draft_id){
    const proof=json(ref);
    recovery.diagnostic_sha256=digest(batchRef(proof.platform_diagnostic_ref));
    recovery.readback_sha256=digest(batchRef(proof.saved_readback_ref));
  }
  return update(run,next=>{next.listing_recovery=recovery;});
}
const reviewedPublishFailure=(run,last)=>last?.action==='publish'&&last.status==='failed'&&run.listing_recovery?.after_intent_id===last.intent_id;
export function getNextAction(run,now=new Date()) {
  const gate=safety(run.task);const state=run.snapshot.value;const last=run.effects.at(-1);
  const data=last?.receipt?.data,publication=last?.action==='publish'?{publication_phase:last.status==='verified'?'verified':last.status==='failed'?'failed_requires_review':data?.publication_phase??'unclassified_pending',online_product_id:data?.online_product_id??null,platform_request_pending:['verified','failed'].includes(last.status)?false:typeof data?.platform_request_pending==='boolean'?data.platform_request_pending:null}:null;
  const failureReview=last?.status==='failed'?run.ingest_failure_reviews?.find(x=>x.failed_intent_id===last.intent_id):null;
  if(failureReview){try{validateIngestFailureReview(run,failureReview,{active:true,now});}catch(error){return {state,action:null,target_action:'ingest',effect_status:'failed',blocked_reasons:['ingest_failure_review_invalid:'+error.message],intent_id:last.intent_id,deadline:last.deadline,ids:run.identity,safety:gate};}}
  if(last&&last.status!=='verified'&&!failureReview&&!reviewedPublishFailure(run,last))return {state,action:last.status==='failed'?null:'reconcile',target_action:last.action,effect_status:last.status!=='failed'&&new Date(now).getTime()>=Date.parse(last.deadline)?'unknown':last.status,blocked_reasons:[last.status==='failed'?'confirmed_failure_requires_review':'unresolved_intent_no_resubmit'],intent_id:last.intent_id,deadline:last.deadline,ids:run.identity,safety:gate,...(publication?{publication}:{})};
  const reasons=[];if(!run.task.source)reasons.push('source_unknown');
  if(gate.excluded_source_keys.includes(keyOf(run.task.source)))reasons.push('historical_pending_source_reconcile_only');
  if(gate.online_source_keys.includes(keyOf(run.task.source))&&state!=='complete'&&!run.identity.online_product_id)reasons.push('source_already_online');
  if(gate.inflight_source_keys.includes(keyOf(run.task.source))&&!run.effects.some(e=>e.action==='publish'))reasons.push('source_publication_already_pending');
  const candidate=NEXT[state]??null;
  if(!nativeIntake(run)&&!run.materials)reasons.push('materials_unverified');
  if((candidate!=='ingest'||!nativeIntake(run))&&!run.qualification)reasons.push('qualification_unverified');
  if(candidate&&!run.task.authorization[AUTH[candidate]])reasons.push('authorization_missing:'+candidate);
  if(['discount','flash'].includes(candidate)&&run.task.authorization[candidate]&&run.task.batch_stage_authorizations!==undefined){try{assertProjectedStageCurrent(run,candidate);}catch(error){reasons.push('batch_stage_projection_invalid:'+error.message);}}
  if(!run.identity.online_product_id&&gate.remaining_publications===null)reasons.push('parent_publication_budget_unknown');
  if(!run.identity.online_product_id&&gate.remaining_publications===0)reasons.push('parent_publication_cap_reached');
  return {state,action:reasons.length?null:candidate,blocked_reasons:reasons,ids:run.identity,safety:gate};
}
export function beginAction(run,action,{now,timeout_ms=180000,evidence}={}) {
  if(!run._statePath)throw new Error('Begin requires a durable state file; call saveRun first');
  if(!Object.hasOwn(AUTH,action))throw new Error('Unknown action');
  const nextAction=getNextAction(run,now);const allowed=nextAction.action===action||(action==='save'&&nextAction.state==='draft_ready'&&nextAction.blocked_reasons.length===0&&run.task.authorization.publish);
  if(!allowed)throw new Error('Action blocked: '+(nextAction.blocked_reasons.join(',')||'expected '+nextAction.action));
  if(!Number.isInteger(timeout_ms)||timeout_ms<1)throw new Error('Invalid timeout');
  const started=date(now);const intent={intent_id:randomUUID(),action,source_key:keyOf(run.task.source),started_at:started,deadline:date(Date.parse(started)+timeout_ms),status:'submitting',receipt:null,observations:[],attempt:1};
  const previous=run.effects.at(-1);
  if(reviewedPublishFailure(run,previous)){
    if(action!=='publish')throw new Error('Reviewed failure allows only publication retry');
    intent.attempt=2;intent.retry_of_intent_id=previous.intent_id;
    if(evidence?.content_binding?.observed?.detail_evidence?.content_sha256!==run.listing_recovery.readback_sha256)throw new Error('Retry preflight must use the corrected saved detail');
  }else if(previous?.status==='failed'){const entry=run.ingest_failure_reviews.find(x=>x.failed_intent_id===previous.intent_id);validateIngestFailureReview(run,entry,{active:true,now:started});intent.attempt=previous.attempt+1;intent.retry_of_intent_id=previous.intent_id;intent.failure_review=reviewIntentBinding(entry);}
  if(action==='publish'){intent.review=ListingReviewSchema.parse(evidence);proofMatches(run,intent.review);if(intent.review.draft_id!==run.identity.draft_id)throw new Error('Listing review draft ID mismatch');if(!intent.review.content_binding)throw new Error('New publication requires bound prepared content and current listing readback');intent.review_integrity=listingIntegrity(intent.review,undefined,run.qualification);}
  update(run,next=>{next.safety=safety(next.task);next.effects.push(intent);});
  return clone(intent);
}
export function observeAction(run,action,evidence) {
  const last=run.effects.at(-1);if(!last||last.action!==action||last.status==='verified')throw new Error('No unresolved intent for this action');
  if(last.status==='failed')throw new Error('Confirmed failed terminal requires explicit review; observation cannot replace it');
  const receipt=validateReceipt(run,action,evidence);return update(run,next=>{const current=next.effects.at(-1);current.status=receipt.status;current.receipt=receipt;current.observations.push(receipt);if(receipt.status==='verified')current.finished_at=receipt.observed_at;});
}

export function saveRun(run,statePath) {
  const path=resolve(statePath);const lockPath=path+'.lock';let lock;let tmp;
  try{
    try{lock=openSync(lockPath,'wx',0o600);}catch(error){if(error.code==='EEXIST')throw new Error('Concurrent state lock exists; inspect before removing: '+lockPath);throw error;}
    writeFileSync(lock,JSON.stringify({pid:process.pid,created_at:date()}));fsyncSync(lock);
    const present=existsSync(path);const current=present?json(path):null;
    if(present&&current.revision!==run.revision)throw new Error('State revision conflict; reload before retrying');
    if(!present&&run.revision!==0)throw new Error('State file missing for existing revision');
    if(present&&current.task?.batch_id!==run.task.batch_id)throw new Error('Refusing to overwrite another batch');
    const built=validatedSnapshot(run);const payload={...run,snapshot:built.snapshot,identity:built.identity,safety:safety(run.task),revision:run.revision+1};
    tmp=path+'.tmp-'+randomUUID();const fd=openSync(tmp,'wx',0o600);try{writeFileSync(fd,JSON.stringify(payload,null,2)+'\n');fsyncSync(fd);}finally{closeSync(fd);}
    renameSync(tmp,path);tmp=null;
    // Windows does not support Node's directory fsync; file/lock fsync and CAS
    // remain mandatory, but rename metadata cannot gain this POSIX durability step.
    if(process.platform!=='win32'){const dir=openSync(dirname(path),'r');try{fsyncSync(dir);}finally{closeSync(dir);}}
    Object.assign(run,payload);bind(run,path);return run;
  }finally{if(tmp&&existsSync(tmp))unlinkSync(tmp);if(lock!==undefined){closeSync(lock);unlinkSync(lockPath);}}
}
export function loadRun(statePath) {
  const path=resolve(statePath);const run=json(path);if(run.runtime_version!==1||!Number.isInteger(run.revision)||run.revision<1||!Array.isArray(run.effects))throw new Error('Unsupported runtime state');
  bind(run,path);
  run.task=parseTask(run.task);run.safety=safety(run.task);const built=validatedSnapshot(run);
  if(run.snapshot?.value!==built.snapshot.value||JSON.stringify(run.identity)!==JSON.stringify(built.identity))throw new Error('Snapshot/identity does not match evidence ledger');
  run.snapshot=built.snapshot;return bind(run,path);
}

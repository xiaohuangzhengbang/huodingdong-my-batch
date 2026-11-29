import { ObservationSchema, VerifiedDataSchemas } from './schema.mjs';

// Reporting metadata stays in the evidence file, outside strict runtime data.
// These lists contain only fields from the existing action schemas. Required
// values are never defaulted: the schema rejects an incomplete terminal row.
const FIELDS={
  ingest:['collected','record_id','source_platform','source_product_id','collection_status','row_evidence_ref'],
  claim:['draft_id','country','store'],
  save:['draft_id','saved_fields','readback_verified'],
  discount:['campaign_id','online_product_ids','discount_off_pct','duration','auto_renew','country','store','submitted_ids','success_ids','pending_ids','failures','result_status','row_evidence_ref'],
  flash:['campaign_id','online_product_ids','discount_off_pct','duration','auto_renew','country','store','submitted_ids','success_ids','pending_ids','failures','result_status','row_evidence_ref']
};
const APPROVED_PUBLISH=['draft_id','online_product_id','audit_status','online_status','promotion_eligible','promotion_candidate_ref','online_row_evidence_ref'];
const ON_SALE_PUBLISH=[...APPROVED_PUBLISH,'audit_status_observation','online_status_text'];

/** Build a receipt from already-observed business fields; never from a toast.
 * This checks structure and source identity. The caller still owns actual
 * terminal observation, file persistence, and linked draft/online ID checks.
 */
export function buildReceipt({action,source_key,observed_at,evidence_ref,status='verified',data}={}) {
  if(!Object.hasOwn(VerifiedDataSchemas,action))throw new Error('Unsupported receipt action');
  const receipt=ObservationSchema.parse({source_key,observed_at,evidence_ref,status,data});
  if(status==='verified'){
    const fields=action==='publish'?(data?.audit_status===null?ON_SALE_PUBLISH:APPROVED_PUBLISH):FIELDS[action];
    const projected=Object.fromEntries(fields.filter(key=>data!==null&&Object.hasOwn(data,key)).map(key=>[key,data[key]]));
    receipt.data=VerifiedDataSchemas[action].parse(projected);
    if(action==='ingest'&&receipt.data.source_platform+':'+receipt.data.source_product_id!==source_key)
      throw new Error('Collection row source identity mismatch');
  }
  if(status==='failed'&&(typeof receipt.data?.reason!=='string'||!receipt.data.reason.trim()))
    throw new Error('Confirmed failure requires an actual platform reason');
  return receipt;
}

// Reconcile an existing publication intent from a fresh exact-ID readback.
// This self-contained factory never begins a new intent or retries a publication.
export function createPublicationReconciler({executor,now=()=>Date.now(),pause=ms=>new Promise(r=>setTimeout(r,ms))}={}) {
  const fail=message=>{throw Error(message);};
  const id=value=>typeof value==='string'&&/^\d{1,32}$/.test(value);
  const ref=value=>typeof value==='string'&&(/^[A-Za-z]:[\\/]/.test(value)||value.startsWith('/'));
  const refKey=value=>{const windows=/^[A-Za-z]:[\\/]/.test(value),parts=[];for(const part of value.replace(/\\/g,'/').split('/')){if(!part||part==='.')continue;if(part==='..')parts.pop();else parts.push(part);}const key=parts.join('/');return windows?key.toLowerCase():key;};
  const identity=o=>{if(!/^(pdd|1688):\d{1,32}$/.test(o?.sourceKey)||!id(o.draftId)||typeof o.intentId!=='string'||!o.intentId)fail('Exact publication source/draft/intent required');};
  function normalize(o) {
    identity(o);const r=o.readback;
    if(!r||r.source_key!==o.sourceKey||r.draft_id!==o.draftId||r.intent_id!==o.intentId||r.country!=='MY'||r.store!=='AutoRide.-MY')fail('Publication readback identity/store mismatch');
    if(r.request_and_render_verified!==true||!Array.isArray(r.rows)||r.rows.length>1)fail('Fresh exact publication query and unique row required');
    if(!ref(r.evidence_ref)||typeof r.observed_at!=='string'||!Number.isFinite(Date.parse(r.observed_at)))fail('Actual publication observation time and evidence reference required');
    const base={source_key:o.sourceKey,observed_at:r.observed_at,evidence_ref:r.evidence_ref,intent_id:o.intentId};
    if(!r.rows.length)return {...base,status:'unknown',data:{draft_id:o.draftId,publication_phase:'not_observed',platform_request_pending:null}};
    const row=r.rows[0];
    if(!row||row.source_key!==o.sourceKey||row.draft_id!==o.draftId)fail('Exact publication row source/draft mismatch');
    if(row.status==='failed'){
      if(typeof row.reason!=='string'||!row.reason.trim()||typeof row.code!=='string'||!row.code.trim())fail('Actual platform failure code and reason required');
      return {...base,status:'failed',data:{draft_id:o.draftId,code:row.code,reason:row.reason,publication_phase:'failed_requires_review',platform_request_pending:false}};
    }
    if(row.status==='processing')return {...base,status:'pending',data:{draft_id:o.draftId,publication_phase:'platform_processing',platform_request_pending:true}};
    if(row.status!=='online'||!id(row.online_product_id)||!['ACTIVE','ACTIVATE'].includes(row.online_status)||!ref(row.online_row_evidence_ref))fail('Explicit online status, exact online ID and actual row proof required');
    const promotionEligible=typeof row.promotion_eligible==='boolean'?row.promotion_eligible:null;
    const data={draft_id:o.draftId,online_product_id:row.online_product_id,audit_status:row.audit_status??null,online_status:row.online_status,promotion_eligible:promotionEligible};
    if(row.sku_audit_status!==undefined){
      if(!ref(row.sku_audit_ref))fail('Online SKU audit evidence reference required');
      if(row.sku_audit_status!=='matched')return {...base,status:'pending',data:{...data,
        online_row_evidence_ref:row.online_row_evidence_ref,sku_audit_ref:row.sku_audit_ref,
        publication_phase:'online_sku_check_required',platform_request_pending:false}};
    }
    if(promotionEligible!==true)return {...base,status:'pending',data:{...data,online_row_evidence_ref:row.online_row_evidence_ref,publication_phase:promotionEligible===false?'online_awaiting_promotion':'online_promotion_qualification_unknown',platform_request_pending:false,
      ...(row.sku_audit_ref&&{sku_audit_ref:row.sku_audit_ref})}};
    if(!ref(row.promotion_candidate_ref)||refKey(row.promotion_candidate_ref)===refKey(row.online_row_evidence_ref))fail('Separate online and promotion candidate evidence required');
    if(row.audit_status!=='APPROVED'){
      if(row.audit_status!==null||row.audit_status_observation!=='not_exposed'||row.online_status!=='ACTIVE'||row.online_status_text!=='在售中')fail('Actual approved audit or explicit unexposed on-sale evidence required');
      Object.assign(data,{audit_status_observation:'not_exposed',online_status_text:'在售中',promotion_candidate_ref:row.promotion_candidate_ref,online_row_evidence_ref:row.online_row_evidence_ref});
    }
    Object.assign(data,{online_row_evidence_ref:row.online_row_evidence_ref,promotion_candidate_ref:row.promotion_candidate_ref});
    return {...base,status:'verified',data,actual_proof:{source_key:o.sourceKey,draft_id:o.draftId,intent_id:o.intentId,evidence_type:'stable_id_terminal_readback',online_row_evidence_ref:row.online_row_evidence_ref,promotion_candidate_ref:row.promotion_candidate_ref,
      ...(row.sku_audit_ref&&{sku_audit_ref:row.sku_audit_ref})}};
  }
  async function reconcile(o) {
    identity(o);
    if(!executor||typeof executor.run!=='function'||typeof o.read!=='function'||o.effect?.action!=='publish'||typeof o.effect.observe!=='function')fail('Existing executor, exact publish effect and read-only query callback required');
    if(!['pending','submitting','unknown'].includes(o.state?.status)||o.state.intent_id!==o.intentId||o.state.action!==undefined&&o.state.action!=='publish')fail('Only the exact unresolved pending publication may be reconciled');
    const wait=o.wait??{timeoutMs:180000,intervalMs:2000},clock=()=>{const value=Number(new Date(now()));if(!Number.isFinite(value))fail('Invalid publication wait clock');return value;};
    if(typeof now!=='function'||typeof pause!=='function'||!Number.isInteger(wait.timeoutMs)||wait.timeoutMs<1||wait.timeoutMs>180000||!Number.isInteger(wait.intervalMs)||wait.intervalMs<100||wait.intervalMs>10000)fail('Bounded publication wait policy required');
    let observation;const polling={attempts:0,confirmed_pause_ms:0,stop_reason:null,observations:[]};
    const readUntilSettled=async args=>{
      const start=clock();let previous=start;
      while(true){
        observation=normalize({...o,readback:await o.read(args)});polling.attempts++;
        polling.observations.push({observed_at:observation.observed_at,status:observation.status,evidence_ref:observation.evidence_ref,publication_phase:observation.data?.publication_phase??'verified'});
        const end=clock();if(end<previous)fail('Publication wait clock rolled back');previous=end;
        if(observation.status==='verified'||observation.status==='failed'||observation.data?.platform_request_pending!==true){polling.stop_reason=observation.data?.online_product_id?'online':observation.status;break;}
        if(end-start>=wait.timeoutMs||polling.attempts>=91){polling.stop_reason='deadline';break;}
        const ms=Math.min(wait.intervalMs,wait.timeoutMs-(end-start)),pauseStarted=clock();await pause(ms);
        const after=clock();if(after<previous||after<pauseStarted)fail('Publication wait clock rolled back');polling.confirmed_pause_ms+=after-pauseStarted;previous=after;
        if(after-start>=wait.timeoutMs){polling.stop_reason='deadline';break;}
      }
      return {...observation,polling};
    };
    const effect={...o.effect,action:'publish',begin:()=>fail('Publication reconciliation must never begin or resubmit'),reconcile:readUntilSettled};
    const report=await executor.run({stage:'listing',context:{...o.context,sourceKey:o.sourceKey},resume:{reconcile_publication:o.state},steps:[{id:'reconcile_publication',effect,run:()=>fail('Publication reconciliation must never submit')}]});
    return {...report,polling,publication:observation?{publication_phase:observation.data?.publication_phase??'verified',online_product_id:observation.data?.online_product_id??null,platform_request_pending:observation.status==='verified'?false:observation.data?.platform_request_pending??null,status:observation.status}:null};
  }
  return {normalize,reconcile};
}

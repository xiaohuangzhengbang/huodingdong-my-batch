import test from 'node:test';
import assert from 'node:assert/strict';
import * as receipts from '../src/receipts.mjs';
import {createStageExecutor} from '../src/stage-executor.mjs';

const identity={sourceKey:'pdd:609334731036',draftId:'1151883192321282049',intentId:'existing-intent'};
const proof={source_key:identity.sourceKey,draft_id:identity.draftId,country:'MY',store:'AutoRide.-MY',intent_id:identity.intentId,observed_at:'2026-11-11T08:00:00Z',request_and_render_verified:true,evidence_ref:'/evidence/current-query.json'};
const failed={...proof,rows:[{source_key:identity.sourceKey,draft_id:identity.draftId,status:'failed',code:'12038002',reason:'主图上传数据为空'}]};
function api(options={}) {assert.equal(typeof receipts.createPublicationReconciler,'function');return receipts.createPublicationReconciler(options);}
const online=()=>({...proof,rows:[{source_key:identity.sourceKey,draft_id:identity.draftId,status:'online',online_product_id:'1730000000000000001',audit_status:'APPROVED',online_status:'ACTIVE',online_row_evidence_ref:'/evidence/online.json',promotion_eligible:false}]});

test('bounded reconciliation reads immediately then stops on online without waiting for promotions',async()=>{
 let ms=0,reads=0,observes=0;const pauses=[];
 const executor=createStageExecutor({call:async()=>{throw Error('Must not submit');}});
 const r=await api({executor,now:()=>ms,pause:async n=>{pauses.push(n);ms+=n;}}).reconcile({...identity,state:{status:'pending',intent_id:identity.intentId},wait:{timeoutMs:3000,intervalMs:1000},read:async()=>{reads++;return reads===1?{...proof,rows:[{source_key:identity.sourceKey,draft_id:identity.draftId,status:'processing'}]}:online();},effect:{action:'publish',observe:async x=>{observes++;return {status:x.status};}}});
 assert.equal(reads,2);assert.deepEqual(pauses,[1000]);assert.equal(observes,1);
 assert.equal(r.publication.platform_request_pending,false);assert.equal(r.polling.stop_reason,'online');
});

test('bounded reconciliation stops at deadline, keeps original intent and never resubmits',async()=>{
 let ms=0,reads=0;const executor=createStageExecutor({call:async()=>{throw Error('Must not submit');}});
 const r=await api({executor,now:()=>ms,pause:async n=>{ms+=n;}}).reconcile({...identity,state:{status:'pending',intent_id:identity.intentId},wait:{timeoutMs:2000,intervalMs:1000},read:async()=>{reads++;return {...proof,rows:[{source_key:identity.sourceKey,draft_id:identity.draftId,status:'processing'}]};},effect:{action:'publish',observe:async x=>({status:x.status})}});
 assert.equal(reads,2);assert.equal(ms,2000);assert.equal(r.polling.stop_reason,'deadline');assert.equal(r.publication.platform_request_pending,true);
});

test('reconciliation records actual awaited wall time and passes polling evidence to durable observe',async()=>{
 let ms=0,reads=0,saved;
 const executor=createStageExecutor({call:async()=>{throw Error('Must not submit');}});
 const r=await api({executor,now:()=>ms,pause:async()=>{ms+=1500;}}).reconcile({...identity,state:{status:'pending',intent_id:identity.intentId},wait:{timeoutMs:4000,intervalMs:1000},read:async()=>++reads===1?{...proof,rows:[{source_key:identity.sourceKey,draft_id:identity.draftId,status:'processing'}]}:online(),effect:{action:'publish',observe:async x=>{saved=x;return {status:x.status};}}});
 assert.equal(r.polling.confirmed_pause_ms,1500);assert.equal(saved.polling.attempts,2);assert.equal(saved.polling.stop_reason,'online');
});

test('actual upload failure becomes confirmed failure without guessing from a toast',()=>{
 const observed=api().normalize({...identity,readback:failed});
 assert.equal(observed.status,'failed');assert.equal(observed.data.code,'12038002');assert.equal(observed.data.draft_id,identity.draftId);assert.equal(observed.data.reason,'主图上传数据为空');
 assert.equal(observed.data.publication_phase,'failed_requires_review');
});
test('online with explicitly false promotion qualification remains pending with a truthful distinct phase',()=>{
 const observed=api().normalize({...identity,readback:online()});
 assert.equal(observed.data.promotion_eligible,false);
 assert.equal(observed.status,'pending');assert.equal(observed.data.publication_phase,'online_awaiting_promotion');assert.equal(observed.data.online_product_id,'1730000000000000001');assert.equal(observed.data.platform_request_pending,false);
});
for(const [name,value]of [['missing',undefined],['null',null],['string true','true'],['string false','false'],['numeric true',1],['numeric false',0],['object',{}],['array',[]]])test('online with '+name+' promotion qualification preserves unknown instead of reporting false',()=>{
 const input=online();
 if(value===undefined)delete input.rows[0].promotion_eligible;else input.rows[0].promotion_eligible=value;
 const observed=api().normalize({...identity,readback:input});
 assert.equal(observed.status,'pending');assert.equal(observed.data.promotion_eligible,null);
 assert.equal(observed.data.publication_phase,'online_promotion_qualification_unknown');
 assert.equal(observed.data.online_product_id,'1730000000000000001');assert.equal(observed.data.online_status,'ACTIVE');
 assert.equal(observed.data.online_row_evidence_ref,'/evidence/online.json');assert.equal(observed.data.platform_request_pending,false);
 assert.equal(observed.actual_proof,undefined);
 assert.throws(()=>receipts.buildReceipt({action:'publish',...observed,status:'verified'}));
});
test('unknown online promotion qualification remains unresolved without claiming a pending platform request',async()=>{
 const executor=createStageExecutor({call:async()=>{throw Error('No browser call in this offline test');}}),input=online();
 delete input.rows[0].promotion_eligible;
 const report=await api({executor}).reconcile({...identity,state:{status:'pending',intent_id:identity.intentId,action:'publish'},read:async()=>input,effect:{action:'publish',observe:async value=>({status:value.status,evidence_ref:value.evidence_ref})}});
 assert.equal(report.status,'awaiting_reconciliation');assert.equal(report.publication.status,'pending');
 assert.equal(report.publication.publication_phase,'online_promotion_qualification_unknown');
 assert.equal(report.publication.online_product_id,'1730000000000000001');assert.equal(report.publication.platform_request_pending,false);
 assert.match(executor.blocked,/unresolved intent/i);
});
test('only complete exact online and separate promotion proof verifies the publication',()=>{
 const input=online();Object.assign(input.rows[0],{promotion_eligible:true,promotion_candidate_ref:'/evidence/candidate.json'});
 const observed=api().normalize({...identity,readback:input});assert.equal(observed.status,'verified');assert.equal(observed.actual_proof.evidence_type,'stable_id_terminal_readback');
 assert.equal(receipts.buildReceipt({action:'publish',...observed,evidence_ref:proof.evidence_ref}).status,'verified');
 input.rows[0].promotion_candidate_ref=input.rows[0].online_row_evidence_ref;
 assert.throws(()=>api().normalize({...identity,readback:input}),/separate|distinct/i);
});
for(const [name,change] of [
 ['wrong source',x=>x.rows[0].source_key='pdd:999'],['wrong draft',x=>x.rows[0].draft_id='999'],
 ['wrong intent',x=>x.intent_id='other'],['wrong store',x=>x.store='Other'],['duplicate rows',x=>x.rows.push({...x.rows[0]})],
 ['old query',x=>x.request_and_render_verified=false],['missing actual reason',x=>x.rows[0].reason=''],
 ['submitted toast',x=>{x.rows=[{...x.rows[0],status:'success',reason:undefined}];}],
]) test('publication reconciliation rejects '+name,()=>{const input=structuredClone(failed);change(input);assert.throws(()=>api().normalize({...identity,readback:input}));});
test('an empty fresh result is unknown and never confirms a failed or online publication',()=>{
 const observed=api().normalize({...identity,readback:{...proof,rows:[]}});assert.equal(observed.status,'unknown');assert.equal(observed.data.publication_phase,'not_observed');
});
test('fixed reconciliation observes the original pending intent and never begins or submits',async()=>{
 const executor=createStageExecutor({call:async()=>{throw Error('No browser call in this offline test');}});let began=0,observed=0;
 const result=await api({executor}).reconcile({...identity,state:{status:'pending',intent_id:identity.intentId,action:'publish'},read:async()=>failed,effect:{action:'publish',begin:async()=>{began++;},observe:async(value,{intent})=>{observed++;assert.equal(intent.intent_id,identity.intentId);assert.equal(value.status,'failed');return {status:'failed',evidence_ref:'/evidence/failure.json'};}}});
 assert.equal(result.status,'failed');assert.equal(result.publication.publication_phase,'failed_requires_review');assert.equal(began,0);assert.equal(observed,1);
});
test('failed and verified intents cannot enter the pending reconciliation mutation path',async()=>{
 const executor=createStageExecutor({call:async()=>({})});let reads=0;
 for(const status of ['failed','verified'])await assert.rejects(api({executor}).reconcile({...identity,state:{status,intent_id:identity.intentId,action:'publish'},read:async()=>{reads++;return failed;},effect:{action:'publish',begin:async()=>{},observe:async()=>{}}}),/pending|unresolved/i);
 assert.equal(reads,0);
});
test('unknown reconciliation does not turn absence of a row into proof that no platform task is pending',async()=>{
 const executor=createStageExecutor({call:async()=>({})});
 const report=await api({executor}).reconcile({...identity,state:{status:'unknown',intent_id:identity.intentId},read:async()=>({...proof,rows:[]}),effect:{action:'publish',observe:async()=>({status:'unknown'})}});
 assert.equal(report.publication.platform_request_pending,null);
});
test('different path spelling cannot reuse the same online proof as promotion proof',()=>{
 const input=online();Object.assign(input.rows[0],{promotion_eligible:true,online_row_evidence_ref:'C:/proof/online.json',promotion_candidate_ref:'c:\\proof\\other\\..\\online.json'});
 assert.throws(()=>api().normalize({...identity,readback:input}),/separate|distinct/i);
});

import test from 'node:test';
import assert from 'node:assert/strict';
import { parseTask, VerifiedDataSchemas, QualificationSchema } from '../src/schema.mjs';

const task = () => ({
  batch_id: 'test-one', scope: { country: 'MY', store: 'AutoRide.-MY', multi_country: false, max_products: 1 },
  source: { platform: 'pdd', product_id: '1025752580620' },
  authorization: { collect: true, claim: true, publish: true, discount: true, flash: true, source_ref: '/user-authorization' },
  pending_source_keys: [], pending_source_refs: [], parent_task_ref:null,
});
test('task rejects a different country rather than changing the user scope', () => {
  const value=task(); value.scope.country='TH';
  assert.throws(()=>parseTask(value));
  const wrongStore=task();wrongStore.scope.store='Other-MY';assert.throws(()=>parseTask(wrongStore));
  const wrongPlatform=task();wrongPlatform.source.platform='taobao';assert.throws(()=>parseTask(wrongPlatform));
});
test('long source IDs must stay strings and missing authorization cannot become true', () => {
  const value=task(); value.source.product_id=1025752580620;
  assert.throws(()=>parseTask(value));
  const missing=task(); delete missing.authorization;
  assert.throws(()=>parseTask(missing));
});
test('material-ready input cannot pretend to be a qualified product', () => {
  const value=task(); value.materials={status:'verified'};
  const result=parseTask(value);
  assert.equal(result.qualification ?? null,null);
});

export { task };

test('a collection toast with no successful exact-source row is never terminal proof',()=>{
  assert.throws(()=>VerifiedDataSchemas.ingest.parse({collected:true,record_id:null,status:'submitted',toast:'任务提交成功'}));
});
test('campaign configuration alone and contradictory processing status cannot pass terminal verification',()=>{
  const data={campaign_id:'5001',online_product_ids:['9007199254740993123'],discount_off_pct:48,duration:{value:6,unit:'calendar_month'},auto_renew:true,country:'MY',store:'AutoRide.-MY'};
  assert.throws(()=>VerifiedDataSchemas.discount.parse(data));
  assert.throws(()=>VerifiedDataSchemas.discount.parse({...data,submitted_ids:data.online_product_ids,success_ids:data.online_product_ids,pending_ids:[],failures:[],result_status:'verified',row_evidence_ref:'/evidence',status:'processing'}));
});

test('a weight estimate must match the product-specific authorized weight value',()=>{
  const value={source_key:'pdd:123',observed_at:'2026-11-10T00:00:00Z',evidence_ref:'/proof',sku:{label:'kit',unit_count:1,complete:true,cost_cny:10,price_basis:'group-buy',conditions_verified:true},logistics:{weight_kg:0.5,estimated:true,provenance_ref:'/proof',estimate_authorization:{source_key:'pdd:123',instruction_ref:'/authorization',authorized_weight_kg:0.2}},images:{clean_main_image_refs:['/1','/2','/3','/4','/5'],distinct_content_verified:true,matching_clean_verified:true,visual_review_ref:'/proof'}};
  assert.throws(()=>QualificationSchema.parse(value));
});

test('unexposed audit status stays null only with explicit on-sale and promotion-candidate proof',()=>{
  const data={draft_id:'4001',online_product_id:'1738472803709650774',audit_status:null,audit_status_observation:'not_exposed',online_status:'ACTIVE',online_status_text:'在售中',promotion_eligible:true,promotion_candidate_ref:'/candidate.json',online_row_evidence_ref:'/online-row.json'};
  assert.equal(VerifiedDataSchemas.publish.parse(data).audit_status,null);
  for(const patch of [{online_status_text:'审核中'},{online_status:'PENDING'},{promotion_eligible:false},{audit_status_observation:'not_checked'},{promotion_candidate_ref:undefined},{online_row_evidence_ref:undefined},{online_row_evidence_ref:'/candidate.json'}])assert.throws(()=>VerifiedDataSchemas.publish.parse({...data,...patch}));
  assert.throws(()=>VerifiedDataSchemas.publish.parse({draft_id:'4001',online_product_id:'1738472803709650774',audit_status:null,online_status:'ACTIVE',promotion_eligible:true}));
});

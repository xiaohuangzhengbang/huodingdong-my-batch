import test from 'node:test';
import assert from 'node:assert/strict';
import { buildReceipt } from '../src/receipts.mjs';
import { ObservationSchema, VerifiedDataSchemas } from '../src/schema.mjs';

const proof={source_key:'pdd:611347738122',observed_at:'2026-11-10T06:30:19.543Z',evidence_ref:'/evidence/product-final-row.json'};
const campaign=(kind='flash')=>({campaign_id:'7706425991744407316',online_product_ids:['1738474527350949718'],discount_off_pct:kind==='flash'?49:48,duration:{value:kind==='flash'?3:6,unit:kind==='flash'?'day':'calendar_month'},auto_renew:true,country:'MY',store:'AutoRide.-MY',submitted_ids:['1738474527350949718'],success_ids:['1738474527350949718'],pending_ids:[],failures:[],result_status:'verified',row_evidence_ref:proof.evidence_ref});

test('campaign receipt excludes reporting-only metadata and is accepted by strict runtime schema',()=>{
  const original={...campaign(),erp_campaign_id:'2120041264792670209',price_myr:34.44,start:'2026-11-10 14:30:53',end:'2026-11-13 14:30:53'};
  const result=buildReceipt({...proof,action:'flash',data:original});
  assert.equal(result.status,'verified');
  assert.deepEqual(result.data,campaign());
  assert.equal(original.price_myr,34.44);
  assert.deepEqual(VerifiedDataSchemas.flash.parse(ObservationSchema.parse(result).data),campaign());
});

test('all six business actions produce only their exact verified data fields',()=>{
  const cases={
    ingest:{collected:true,record_id:null,source_platform:'pdd',source_product_id:'611347738122',collection_status:'success',row_evidence_ref:proof.evidence_ref},
    claim:{draft_id:'1151538140675944448',country:'MY',store:'AutoRide.-MY'},
    save:{draft_id:'1151538140675944448',saved_fields:['weight_kg'],readback_verified:true},
    publish:{draft_id:'1151538140675944448',online_product_id:'1738474527350949718',audit_status:'APPROVED',online_status:'ACTIVE',promotion_eligible:true},
    discount:campaign('discount'),flash:campaign()
  };
  for(const [action,data] of Object.entries(cases)){
    const result=buildReceipt({...proof,action,data:{...data,reporting_note:'preserved in original evidence'}});
    assert.deepEqual(result,{...proof,status:'verified',data});
    assert.deepEqual(VerifiedDataSchemas[action].parse(result.data),data);
  }
});

test('unexposed audit publication keeps distinct online and candidate evidence without inventing approval',()=>{
  const data={draft_id:'1151538140675944448',online_product_id:'1738474527350949718',audit_status:null,audit_status_observation:'not_exposed',online_status:'ACTIVE',online_status_text:'在售中',promotion_eligible:true,promotion_candidate_ref:'/evidence/promotion-candidate.json',online_row_evidence_ref:'/evidence/online-row.json'};
  const result=buildReceipt({...proof,action:'publish',data});
  assert.deepEqual(result.data,data);
  assert.throws(()=>buildReceipt({...proof,action:'publish',data:{...data,promotion_candidate_ref:data.online_row_evidence_ref}}),/separate evidence/);
});

test('toast and aggregate counts cannot create a verified business receipt',()=>{
  for(const action of Object.keys(VerifiedDataSchemas))assert.throws(()=>buildReceipt({...proof,action,data:{toast:'成功',success_count:1}}));
});

test('missing terminal fields and non-matching campaign whitelist fail rather than being filled',()=>{
  const missing=campaign();delete missing.success_ids;
  assert.throws(()=>buildReceipt({...proof,action:'flash',data:missing}));
  assert.throws(()=>buildReceipt({...proof,action:'flash',data:{...campaign(),success_ids:['999']}}),/exact submitted whitelist/);
  assert.throws(()=>buildReceipt({...proof,action:'discount',data:campaign()}));
});

test('ingestion identity must equal the proof source key',()=>{
  assert.throws(()=>buildReceipt({...proof,action:'ingest',data:{collected:true,record_id:null,source_platform:'pdd',source_product_id:'415477671068',collection_status:'success',row_evidence_ref:proof.evidence_ref}}),/source.*mismatch/i);
});

test('explicit pending and unknown receipts stay unresolved with null business data',()=>{
  for(const status of ['pending','unknown'])assert.deepEqual(buildReceipt({...proof,action:'flash',status,data:null}),{...proof,status,data:null});
});

test('confirmed failed receipt requires the actual reason and preserves supplied diagnostics',()=>{
  assert.throws(()=>buildReceipt({...proof,action:'flash',status:'failed',data:null}),/reason/i);
  assert.throws(()=>buildReceipt({...proof,action:'flash',status:'failed',data:{reason:' '}}),/reason/i);
  const data={reason:'平台价格规则拒绝',online_product_id:'1738474527350949718'};
  assert.deepEqual(buildReceipt({...proof,action:'flash',status:'failed',data}),{...proof,status:'failed',data});
});

test('invalid actions, source strings and relative proof paths are rejected',()=>{
  assert.throws(()=>buildReceipt({...proof,action:'other',data:{}}),/action/i);
  assert.throws(()=>buildReceipt({...proof,action:'toString',data:{}}),/action/i);
  assert.throws(()=>buildReceipt({...proof,action:'flash',evidence_ref:'relative.json',data:campaign()}));
  assert.throws(()=>buildReceipt({...proof,action:'flash',source_key:'pdd:bad',data:campaign()}));
  assert.throws(()=>buildReceipt({...proof,action:'flash',observed_at:'bad',data:campaign()}));
});

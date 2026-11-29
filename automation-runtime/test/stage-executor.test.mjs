import test from 'node:test';
import assert from 'node:assert/strict';
import { createStageExecutor } from '../src/stage-executor.mjs';
import { createBrowserHelpers } from '../src/browser-steps.mjs';

const helpers=createBrowserHelpers();
const make=(overrides={})=>createStageExecutor({call:async()=>({ok:true}),helpers,...overrides});

test('automatic final report hook runs once after stage completion and includes final checkpoint',async()=>{
 const order=[];let saved;
 const executor=make({onCheckpoint:async e=>order.push(e.event),onReport:async r=>{order.push('report');saved=r;}});
 const r=await executor.run({stage:'listing',mode:'validate',steps:[{id:'read',run:async()=>42}]});
 assert.equal(order.at(-1),'report');assert.equal(order.filter(x=>x==='report').length,1);
 assert.equal(saved.results.read,42);assert.equal(saved.events.at(-1).event,'stage_finished');
 assert.equal(r.delivery.status,'persisted');assert.ok(r.delivery.total_elapsed_seconds>=r.metrics.elapsed_seconds);
});

test('failed final report persistence stops executor without retrying a business step or writer',async()=>{
 let writes=0,actions=0;const executor=make({onReport:async()=>{writes++;throw Error('Report disk full');}});
 await assert.rejects(executor.run({stage:'listing',steps:[{id:'once',run:async()=>{actions++;}}]}),/disk full/);
 assert.equal(actions,1);assert.equal(writes,1);assert.ok(executor.blocked);
});

test('fixed steps run continuously, checkpoint before next step and keep context',async()=>{
  const order=[],context={n:0};
  const executor=make({onCheckpoint:async e=>order.push(e.event+':'+(e.step_id??''))});
  const result=await executor.run({stage:'listing',context,steps:[
    {id:'prepare',run:async({context})=>{context.n++;order.push('prepare');return 12;},check:r=>r===12},
    {id:'readback',run:async({context})=>{order.push('readback');return context.n;},check:r=>r===1}
  ]});
  assert.equal(result.status,'completed');assert.equal(context.n,1);
  assert.ok(order.indexOf('step_finished:prepare')<order.indexOf('readback'));
  assert.deepEqual(result.steps.map(s=>s.status),['checked','checked']);
  assert.equal(result.metrics.confirmed_wait_seconds,null);
});

test('tool error stops dependent calls and latches failure',async()=>{
  const calls=[];const executor=make({call:async n=>{calls.push(n);return {isError:true,content:[{type:'text',text:'Error: UI not ready'}]};}});
  await assert.rejects(executor.run({stage:'listing',steps:[
    {id:'one',run:({runner})=>runner.step('click',{})},
    {id:'two',run:({runner})=>runner.step('save',{})}
  ]}),/UI not ready/);
  assert.deepEqual(calls,['click']);assert.match(executor.blocked,/UI not ready/);
  await assert.rejects(executor.run({stage:'listing',steps:[]}),/blocked/i);
});

test('check mismatch stops next step even when tool returned success',async()=>{
  let next=false;const executor=make();
  await assert.rejects(executor.run({stage:'listing',steps:[
    {id:'price',run:async()=>67.52,check:r=>r===35.11},
    {id:'publish',run:async()=>{next=true;}}
  ]}),/check/i);assert.equal(next,false);
});

test('checkpoint failure prevents mutation and subsequent steps',async()=>{
  let touched=false;const executor=make({onCheckpoint:async e=>{if(e.event==='step_started')throw Error('disk unavailable');}});
  await assert.rejects(executor.run({stage:'listing',steps:[{id:'publish',run:async()=>{touched=true;}}]}),/disk unavailable/);
  assert.equal(touched,false);assert.ok(executor.blocked);
});

test('validation stops at effect barrier without begin, run or following dependencies',async()=>{
  const calls=[];const executor=make();
  const result=await executor.run({stage:'product_discount',mode:'validate',steps:[
    {id:'prepare',run:async()=>calls.push('prepare')},
    {id:'save',effect:{action:'discount',begin:async()=>calls.push('begin'),observe:async()=>calls.push('observe')},run:async()=>calls.push('save')},
    {id:'after',run:async()=>calls.push('after')}
  ]});assert.deepEqual(calls,['prepare']);assert.equal(result.status,'validated');assert.equal(result.steps.at(-1).status,'skipped_effect');
});

test('effect intent is durable before browser submission and verified observation before next step',async()=>{
  const order=[];const executor=make();
  const result=await executor.run({stage:'flash_sale',steps:[
    {id:'save',effect:{action:'flash',begin:async()=>{order.push('begin');return {intent_id:'intent-1'};},observe:async(r,{intent})=>{assert.equal(intent.intent_id,'intent-1');order.push('observe');return {status:'verified',evidence_ref:'/receipt.json'};}},run:async()=>{order.push('submit');return {toast:'accepted'};}},
    {id:'end',run:async()=>order.push('end')}
  ]});assert.deepEqual(order,['begin','submit','observe','end']);assert.equal(result.steps[0].business_outcome,'verified');
});

test('begin persistence failure never submits',async()=>{
  let submitted=false;const executor=make();
  await assert.rejects(executor.run({stage:'flash_sale',steps:[{id:'save',effect:{action:'flash',begin:async()=>{throw Error('fsync failed');},observe:async()=>({status:'verified'})},run:async()=>{submitted=true;}}]}),/fsync failed/);
  assert.equal(submitted,false);
});

test('unknown submission is pending and cannot continue or resubmit',async()=>{
  let submits=0,after=false;const executor=make();
  const result=await executor.run({stage:'flash_sale',steps:[
    {id:'save',effect:{action:'flash',begin:async()=>({intent_id:'pending-1'}),observe:async()=>({status:'unknown'})},run:async()=>{submits++;return {toast:'ok'};}},
    {id:'after',run:async()=>{after=true;}}
  ]});assert.equal(result.status,'awaiting_reconciliation');assert.equal(submits,1);assert.equal(after,false);
  await assert.rejects(executor.run({stage:'flash_sale',steps:[]}),/blocked|unresolved/i);
});

test('resume pending only reconciles and observes, never calls begin or original mutation',async()=>{
  const calls=[];const executor=make();
  const result=await executor.run({stage:'flash_sale',resume:{save:{status:'unknown',intent_id:'old-1'}},steps:[
    {id:'save',effect:{action:'flash',begin:async()=>calls.push('begin'),reconcile:async({state})=>{calls.push('reconcile');assert.equal(state.intent_id,'old-1');return {row:'success'};},observe:async()=>{calls.push('observe');return {status:'verified',evidence_ref:'/old.json'};}},run:async()=>calls.push('submit')}
  ]});assert.deepEqual(calls,['reconcile','observe']);assert.equal(result.status,'completed');assert.equal(result.steps[0].reconciled,true);
});

test('pending resume without reconcile rejects without any browser write',async()=>{
  let called=false;const executor=make();
  await assert.rejects(executor.run({stage:'listing',resume:{publish:{status:'pending',intent_id:'old'}},steps:[{id:'publish',effect:{action:'publish',begin:async()=>({intent_id:'new'}),observe:async()=>({status:'verified'})},run:async()=>{called=true;}}]}),/reconcile/i);assert.equal(called,false);
});

test('concurrent stage run blocks both continuations',async()=>{
  let release,after=false;const gate=new Promise(r=>release=r);const executor=make();
  const first=executor.run({stage:'listing',steps:[{id:'wait',run:async()=>gate},{id:'publish',run:async()=>{after=true;}}]});
  await assert.rejects(executor.run({stage:'flash_sale',steps:[]}),/concurrent/i);release();await assert.rejects(first,/concurrent|blocked/i);assert.equal(after,false);
});

test('timing separates tool interval from unclassified wall time without inventing wait',async()=>{
  let clock=0;const executor=make({now:()=>clock,call:async()=>{clock+=500;return {ok:true};},onCheckpoint:async()=>{clock+=100;}});
  const result=await executor.run({stage:'listing',steps:[{id:'one',run:async({runner})=>{clock+=200;await runner.step('read',{});clock+=300;}}]});
  assert.equal(result.metrics.tool_envelope_seconds,.5);
  assert.ok(result.metrics.elapsed_seconds>result.metrics.tool_envelope_seconds);
  assert.equal(result.metrics.unclassified_outside_tool_seconds,Number((result.metrics.elapsed_seconds-.5).toFixed(3)));
  assert.equal(result.metrics.confirmed_wait_seconds,null);
});

test('checkpoint timing measures awaited hooks separately while preserving outside-tool time',async()=>{
  let clock=0;
  const executor=make({now:()=>clock,call:async()=>{clock+=5;return {ok:true};},onCheckpoint:async()=>{clock+=7;}});
  const result=await executor.run({stage:'listing',steps:[{id:'read',run:async({runner})=>{clock+=3;await runner.step('read',{});}}]});
  assert.equal(result.metrics.checkpoint_call_count,5);
  assert.equal(result.metrics.checkpoint_seconds,.035);
  assert.equal(result.metrics.elapsed_seconds,.043);
  assert.equal(result.metrics.tool_envelope_seconds,.005);
  assert.equal(result.metrics.unclassified_outside_tool_seconds,.038);
  assert.equal(result.metrics.confirmed_wait_seconds,null);
  const next=await executor.run({stage:'listing',steps:[]});
  assert.equal(next.metrics.checkpoint_call_count,2);
  assert.equal(next.metrics.checkpoint_seconds,.014);
});

test('failed checkpoint duration remains reported while mutation and continuation stay blocked',async()=>{
  let clock=0,touched=false;
  const executor=make({now:()=>clock,onCheckpoint:async e=>{clock+=7;if(e.event==='step_started')throw Error('disk unavailable');}});
  let failure;
  await assert.rejects(executor.run({stage:'listing',steps:[{id:'publish',run:async()=>{touched=true;}}]}),error=>{failure=error;return /disk unavailable/.test(error.message);});
  assert.equal(touched,false);
  assert.equal(failure.report.metrics.checkpoint_call_count,2);
  assert.equal(failure.report.metrics.checkpoint_seconds,.014);
  assert.equal(failure.report.metrics.elapsed_seconds,.014);
  assert.equal(failure.report.metrics.tool_envelope_seconds,0);
  assert.equal(failure.report.metrics.unclassified_outside_tool_seconds,.014);
  assert.equal(failure.report.metrics.confirmed_wait_seconds,null);
  await assert.rejects(executor.run({stage:'listing',steps:[]}),/blocked/i);
});

test('factory serializes without module closure and checks tool text errors without helpers',async()=>{
  const factory=eval('('+createStageExecutor.toString()+')');
  const executor=factory({call:async()=>({content:[{type:'text',text:'Error: actual error'}]})});
  await assert.rejects(executor.run({stage:'listing',steps:[{id:'bad',run:({runner})=>runner.step('read',{})}]}),/actual error/);
});

test('duplicate step ids and invalid effects reject before execution',async()=>{
  const executor=make();let called=false;
  await assert.rejects(executor.run({stage:'listing',steps:[{id:'same',run:async()=>{called=true;}},{id:'same',run:async()=>{}}]}),/duplicate/i);
  assert.equal(called,false);
  const other=make();await assert.rejects(other.run({stage:'listing',steps:[{id:'submit',effect:{action:'publish'},run:async()=>{called=true;}}]}),/begin|observe/i);assert.equal(called,false);
});

test('verified receipt without evidence reference never permits dependent mutation',async()=>{
  let next=false;const executor=make();
  await assert.rejects(executor.run({stage:'flash_sale',steps:[
    {id:'save',effect:{action:'flash',begin:async()=>({intent_id:'one'}),observe:async()=>({status:'verified'})},run:async()=>({toast:'ok'})},
    {id:'next',run:async()=>{next=true;}}
  ]}),/evidence/i);assert.equal(next,false);
});

test('inherited resume keys do not become persisted effect state',async()=>{
  let begin=0;const executor=make();
  const result=await executor.run({stage:'listing',steps:[{id:'constructor',effect:{action:'save',begin:async()=>{begin++;return {intent_id:'new'};},observe:async()=>({status:'verified',evidence_ref:'/proof.json'})},run:async()=>({saved:true})}]});
  assert.equal(begin,1);assert.equal(result.status,'completed');
});

test('verified resume requires durable verification callback before any continuation',async()=>{
  const executor=make();let writes=0;
  await assert.rejects(executor.run({stage:'flash_sale',context:{sourceKey:'pdd:123'},resume:{save:{status:'verified',intent_id:'intent-1',evidence_ref:'/proof.json'}},steps:[
    {id:'save',effect:{action:'flash',begin:async()=>{writes++;},observe:async()=>{writes++;}},run:async()=>{writes++;}},
    {id:'next',run:async()=>{writes++;}}
  ]}),/verified resume.*verif|verifyResume/i);
  assert.equal(writes,0);
});

test('verified resume trusts only exact durable action source intent evidence and stable online ID',async()=>{
  const state={status:'verified',intent_id:'intent-1',evidence_ref:'/proof.json'};
  const proof={...state,action:'flash',source_key:'pdd:123',online_product_id:'9001'};
  for(const patch of [{status:'pending'},{action:'discount'},{source_key:'pdd:456'},{intent_id:'other'},{evidence_ref:'/other.json'},{online_product_id:'9002'}]){
    const executor=make();let writes=0;
    await assert.rejects(executor.run({stage:'flash_sale',context:{sourceKey:'pdd:123',onlineId:'9001'},resume:{save:state},steps:[
      {id:'save',effect:{action:'flash',verifyResume:async()=>({...proof,...patch}),begin:async()=>{writes++;},observe:async()=>{writes++;}},run:async()=>{writes++;}},
      {id:'next',run:async()=>{writes++;}}
    ]}),/resume.*mismatch|verified resume/i);
    assert.equal(writes,0);
  }
});

test('correct verified resume reuses durable proof with zero business mutation',async()=>{
  const executor=make();let writes=0,verifications=0;
  const state={status:'verified',intent_id:'intent-1',evidence_ref:'/proof.json'};
  const proof={...state,action:'flash',source_key:'pdd:123',online_product_id:'9001'};
  const result=await executor.run({stage:'flash_sale',context:{sourceKey:'pdd:123',onlineId:'9001'},resume:{save:state},steps:[
    {id:'save',effect:{action:'flash',verifyResume:async(s,{context,step})=>{verifications++;assert.equal(s,state);assert.equal(context.sourceKey,'pdd:123');assert.equal(step.id,'save');return proof;},begin:async()=>{writes++;},observe:async()=>{writes++;}},run:async()=>{writes++;}}
  ]});
  assert.equal(writes,0);assert.equal(verifications,1);assert.equal(result.steps[0].status,'already_verified');assert.equal(result.results.save.source_key,'pdd:123');
});

test('timing partitions real calls, checkpoints and callback wall time without adding nested intervals',async()=>{
  let clock=0;
  const executor=make({now:()=>clock,call:async()=>{clock+=100;return {ok:true};},onCheckpoint:async()=>{clock+=10;}});
  const result=await executor.run({stage:'listing',steps:[{id:'read',run:async({runner})=>{
    clock+=20;await runner.step('read',{}, {expect:async()=>{clock+=30;return true;}});clock+=40;
  },check:async()=>{clock+=50;return true;}}]});
  assert.equal(result.metrics.elapsed_seconds,.29);
  assert.equal(result.metrics.tool_envelope_seconds,.13);
  assert.deepEqual(result.metrics.segment_seconds,{tool_call:.1,checkpoint:.05,step_callback:.14,executor_control:0});
  assert.equal(result.metrics.confirmed_wait_seconds,null);
  assert.equal(result.timing.clock_status,'monotonic');
  assert.equal(result.timing.inter_run_gap,null);
  assert.equal(result.timing.intervals.filter(x=>x.kind==='tool_call').length,1);
  assert.equal(result.events.find(x=>x.event==='tool_finished').checkpoint_timing.elapsed_seconds,.01);
  assert.equal(result.timing.segments.reduce((sum,x)=>sum+Math.round(x.elapsed_seconds*1000),0),290);
});

test('failed checkpoint timing remains separate from a failure-expanded legacy tool envelope',async()=>{
  let clock=0,next=false,failure;
  const executor=make({now:()=>clock,call:async()=>{clock+=5;return {ok:true};},onCheckpoint:async event=>{
    clock+=7;if(event.event==='tool_finished')throw Error('checkpoint rejected');
  }});
  await assert.rejects(executor.run({stage:'listing',steps:[{id:'read',run:({runner})=>runner.step('read',{})},{id:'next',run:async()=>{next=true;}}]}),error=>{failure=error;return /checkpoint rejected/.test(error.message);});
  assert.equal(next,false);
  assert.equal(failure.report.metrics.elapsed_seconds,.033);
  assert.equal(failure.report.metrics.tool_envelope_seconds,.012);
  assert.equal(failure.report.metrics.checkpoint_seconds,.028);
  assert.deepEqual(failure.report.metrics.segment_seconds,{tool_call:.005,checkpoint:.028,step_callback:0,executor_control:0});
  assert.equal(failure.report.timing.intervals.filter(x=>x.kind==='tool_call').length,1);
  assert.equal(failure.report.events.filter(x=>x.checkpoint_timing?.status==='failed').length,2);
});

test('a thrown tool call keeps its actual failed duration and blocks the next step',async()=>{
  let clock=0,next=false,failure;
  const executor=make({now:()=>clock,call:async()=>{clock+=25;throw Error('transport failed');},onCheckpoint:async()=>{clock+=7;}});
  await assert.rejects(executor.run({stage:'listing',steps:[{id:'read',run:({runner})=>runner.step('read',{})},{id:'next',run:async()=>{next=true;}}]}),error=>{failure=error;return /transport failed/.test(error.message);});
  assert.equal(next,false);
  assert.deepEqual(failure.report.metrics.segment_seconds,{tool_call:.025,checkpoint:.021,step_callback:0,executor_control:0});
  assert.equal(failure.report.timing.intervals.find(x=>x.kind==='tool_call').status,'failed');
});

test('completed intervals ride the next existing checkpoint without adding logging calls',async()=>{
  let clock=0;const persisted=[];
  const executor=make({now:()=>clock,onCheckpoint:async event=>{persisted.push(JSON.parse(JSON.stringify(event)));clock+=7;}});
  const result=await executor.run({stage:'listing',steps:[{id:'local',run:async()=>{clock+=10;}}]});
  assert.equal(persisted.length,4);
  assert.equal(result.metrics.checkpoint_call_count,4);
  assert.equal(persisted.find(x=>x.event==='step_started').completed_timing_intervals[0].phase,'stage_started');
  assert.equal(persisted.find(x=>x.event==='step_finished').completed_timing_intervals.find(x=>x.kind==='step_callback').elapsed_seconds,.01);
  assert.equal(persisted.find(x=>x.event==='stage_finished').completed_timing_intervals[0].phase,'step_finished');
  assert.equal(result.events.at(-1).checkpoint_timing.elapsed_seconds,.007);
});

test('consecutive runs keep the observed gap unknown except explicit non-additive work annotations',async()=>{
  let clock=0;const executor=make({now:()=>clock});
  const first=await executor.run({stage:'listing',steps:[{id:'one',run:async()=>{clock+=10;}}]});
  clock=1010;
  const result=await executor.run({stage:'listing',steps:[],workSegments:[
    {category:'quality',started_at:'1970-01-01T00:00:00.110Z',finished_at:'1970-01-01T00:00:00.610Z',evidence_ref:'/quality.json'},
    {category:'review',started_at:'1970-01-01T00:00:00.210Z',finished_at:'1970-01-01T00:00:00.410Z'},
    {category:'handoff',started_at:'1970-01-01T00:00:00.610Z',finished_at:'1970-01-01T00:00:00.810Z'}
  ]});
  assert.equal(first.finished_at,'1970-01-01T00:00:00.010Z');
  assert.equal(result.metrics.elapsed_seconds,0);
  assert.equal(result.metrics.observed_inter_run_gap_seconds,1);
  assert.equal(result.metrics.unclassified_inter_run_gap_seconds,.3);
  assert.equal(result.timing.inter_run_gap.annotated_work_seconds,.7);
  assert.equal(result.timing.inter_run_gap.previous_stage,'listing');
  assert.equal(result.timing.inter_run_gap.attribution,'caller_annotation_only');
  assert.deepEqual(result.timing.inter_run_gap.segments.find(x=>x.categories?.length===2).categories,['quality','review']);
  assert.equal(result.timing.work_segments[0].evidence_ref,'/quality.json');
  assert.equal(result.events[0].inter_run_gap.elapsed_seconds,1);
  assert.equal(result.metrics.confirmed_wait_seconds,null);
  clock+=500;
  const next=await executor.run({stage:'listing',steps:[]});
  assert.equal(next.metrics.observed_inter_run_gap_seconds,.5);
  assert.equal(next.metrics.unclassified_inter_run_gap_seconds,.5);
  assert.equal(next.timing.inter_run_gap.annotated_work_seconds,0);
});

test('clock rollback inside a run keeps observed boundaries but makes new duration partition unknown',async()=>{
  let clock=100;
  const executor=make({now:()=>clock});
  const result=await executor.run({stage:'listing',steps:[{id:'rollback',run:async()=>{clock=50;}}]});
  assert.equal(result.status,'completed');
  assert.equal(result.timing.clock_status,'rollback_observed');
  assert.ok(result.timing.clock_anomalies.length>0);
  assert.equal(result.metrics.segment_seconds,null);
  assert.deepEqual(result.timing.segments,[]);
  assert.equal(result.metrics.confirmed_wait_seconds,null);
  assert.equal(result.finished_at,'1970-01-01T00:00:00.050Z');
});

test('clock rollback between runs does not invent a negative or zero inter-run gap',async()=>{
  let clock=0;const executor=make({now:()=>clock});
  await executor.run({stage:'listing',steps:[{id:'one',run:async()=>{clock=100;}}]});
  clock=50;
  const result=await executor.run({stage:'review',steps:[{id:'two',run:async()=>{clock=60;}}]});
  assert.equal(result.timing.inter_run_gap.status,'clock_rollback');
  assert.equal(result.metrics.observed_inter_run_gap_seconds,null);
  assert.equal(result.metrics.unclassified_inter_run_gap_seconds,null);
  assert.equal(result.timing.clock_status,'monotonic');
  assert.equal(result.metrics.segment_seconds.step_callback,.01);
});

test('external work annotations reject unknown categories, reversed time and unobserved future before execution',async()=>{
  let writes=0,checkpoints=0;const executor=make({now:()=>100,onCheckpoint:async()=>{checkpoints++;}});
  for(const workSegments of [
    [{category:'model',started_at:'1970-01-01T00:00:00.000Z',finished_at:'1970-01-01T00:00:00.050Z'}],
    [{category:'quality',started_at:'1970-01-01T00:00:00.090Z',finished_at:'1970-01-01T00:00:00.050Z'}],
    [{category:'review',started_at:'1970-01-01T00:00:00.000Z',finished_at:'1970-01-01T00:00:00.101Z'}],
    [{category:'review',started_at:'1970-01-01T00:00:00.000',finished_at:'1970-01-01T00:00:00.050'}]
  ])await assert.rejects(executor.run({stage:'listing',workSegments,steps:[{id:'write',run:async()=>{writes++;}}]}),/work segment/i);
  assert.equal(writes,0);assert.equal(checkpoints,0);assert.equal(executor.blocked,null);
});

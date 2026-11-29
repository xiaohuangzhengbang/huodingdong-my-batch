import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { copyFileSync,mkdirSync,mkdtempSync,readFileSync,readdirSync,writeFileSync,existsSync,rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join,resolve } from 'node:path';
import { runInNewContext } from 'node:vm';
import { VerifiedDataSchemas } from '../src/schema.mjs';
import { decodeCheckpoint } from '../src/checkpoint-codec.mjs';

const cli=resolve('bin/executor.mjs');
const run=(...args)=>spawnSync(process.execPath,[cli,...args],{encoding:'utf8',timeout:10000});
function fixture(t){const dir=mkdtempSync(join(tmpdir(),'executor-cli-'));t.after(()=>rmSync(dir,{recursive:true,force:true}));return dir;}
const task=()=>({batch_id:'single-test',scope:{country:'MY',store:'AutoRide.-MY',multi_country:false,max_products:1},source:{platform:'pdd',product_id:'611347738122'},authorization:{collect:true,claim:true,publish:true,discount:true,flash:true,source_ref:'/authorization.json'},parent_task_ref:null,pending_source_keys:[],pending_source_refs:[]});
const plan=()=>({source_key:'pdd:611347738122',draft_id:'1151538140675944448',country:'MY',store:'AutoRide.-MY',multi_country:false,title:'Blue car drying towel',paragraphs:['One towel'],images:Array.from({length:5},(_,i)=>'https://example.com/'+i+'.jpg'),enabled_sku_labels:['Royal Blue'],logistics:{weight_kg:.45,dimensions_cm:[30,22,5],estimated:true,authorization_source_key:'pdd:611347738122'}});
const claim=()=>({action:'claim',source_key:'pdd:611347738122',observed_at:'2026-11-10T06:30:19.543Z',evidence_ref:'/evidence/claim-row.json',data:{draft_id:'1151538140675944448',country:'MY',store:'AutoRide.-MY',reporting_only:'must not enter strict data'}});

test('summary reads an existing batch result once without changing its records or inventing missing counts',t=>{
 const dir=fixture(t),path=join(dir,'result.json');
 const value={batch_id:'completed-batch',online_verified_count:1,publication_submissions:0,metrics:{elapsed_seconds:420,online_query_segment_seconds:18},records:[{source_key:'pdd:123',online_product_id:'456',online_status:'ACTIVATE',audit_status:'APPROVED'},{source_key:'pdd:789',online_product_id:null,online_status:null,audit_status:null}]};
 writeFileSync(path,JSON.stringify(value));const before=readFileSync(path,'utf8'),r=run('summary','--input',path);
 assert.equal(r.status,0,r.stderr);const summary=JSON.parse(r.stdout);
 assert.equal(summary.recorded_products,2);assert.equal(summary.verified_online_count,1);assert.equal(summary.publication_submissions,0);
 assert.deepEqual(summary.unresolved_source_keys,['pdd:789']);assert.equal(summary.collection_submissions,null);
 assert.equal(summary.metrics.elapsed_seconds,420);assert.equal(readFileSync(path,'utf8'),before);assert.deepEqual(readdirSync(dir),['result.json']);
});

test('emit produces self-contained tool-host factory without executing browser actions',async()=>{
  const result=run('emit');assert.equal(result.status,0,result.stderr);
  const api=runInNewContext(result.stdout);assert.equal(typeof api.helpers.planCampaign,'function');assert.equal(typeof api.controls.fillFields,'function');
  assert.equal(typeof api.createToolHost,'function');
  let calls=0;const executor=api.createExecutor({call:async()=>{calls++;return {ok:true};}});assert.equal(typeof api.createStages(executor).runCampaign,'function');
  assert.equal(typeof api.createSourceStages,'function');
  const source=api.createSourceStages(executor);assert.equal(typeof source.runCollection,'function');assert.equal(typeof source.runClaim,'function');assert.equal(typeof source.readErpExactRow,'function');
  assert.equal(typeof api.createQueryBarrier,'function');const barrier=api.createQueryBarrier({path:'/api/product/collect/getPage',filters:[{selector:'#source',value:'611347738122'}]});assert.equal(typeof barrier.capture,'function');assert.equal(typeof barrier.wait,'function');
  await executor.run({stage:'readonly',steps:[{id:'check',run:async()=>true}]});assert.equal(calls,0);
});

test('emit connects bulk listing and publication reconciliation to the existing factories',async()=>{
 const result=run('emit');assert.equal(result.status,0,result.stderr);const api=runInNewContext(result.stdout);
 assert.equal(typeof api.createListingBulkHelpers,'function');assert.equal(typeof api.createPublicationReconciler,'function');
 let calls=0;const executor=api.createExecutor({call:async()=>{calls++;throw Error('No business call allowed');}});
 assert.equal(typeof api.createListingBulkHelpers().applyMyPriceTemplate,'function');
 const reconciler=api.createPublicationReconciler(executor);
 const proof=reconciler.normalize({sourceKey:'pdd:123',draftId:'456',intentId:'old',readback:{source_key:'pdd:123',draft_id:'456',intent_id:'old',country:'MY',store:'AutoRide.-MY',observed_at:'2026-11-11T08:00:00Z',request_and_render_verified:true,evidence_ref:'/proof.json',rows:[]}});
 assert.equal(proof.status,'unknown');assert.equal(calls,0);
});

test('validate checks task and edit plan without writing or modifying files',t=>{
  const dir=fixture(t),taskFile=join(dir,'task.json'),planFile=join(dir,'plan.json');writeFileSync(taskFile,JSON.stringify(task()));writeFileSync(planFile,JSON.stringify(plan()));
  const before=[readFileSync(taskFile,'utf8'),readFileSync(planFile,'utf8'),readdirSync(dir).sort()];
  const result=run('validate','--task',taskFile,'--edit-plan',planFile);assert.equal(result.status,0,result.stderr);assert.equal(JSON.parse(result.stdout).edit_plan_validated,true);
  assert.deepEqual([readFileSync(taskFile,'utf8'),readFileSync(planFile,'utf8'),readdirSync(dir).sort()],before);
});

test('validate rejects source mismatch and missing quality fields without mutation',t=>{
  const dir=fixture(t),taskFile=join(dir,'task.json'),planFile=join(dir,'plan.json');writeFileSync(taskFile,JSON.stringify(task()));
  writeFileSync(planFile,JSON.stringify({...plan(),source_key:'pdd:123',logistics:{...plan().logistics,authorization_source_key:'pdd:123'}}));
  assert.notEqual(run('validate','--task',taskFile,'--edit-plan',planFile).status,0);
  writeFileSync(planFile,JSON.stringify({...plan(),images:[]}));assert.notEqual(run('validate','--task',taskFile,'--edit-plan',planFile).status,0);
  assert.deepEqual(readdirSync(dir).sort(),['plan.json','task.json']);
});

test('receipt writes strict valid JSON and leaves reporting-only fields outside data',t=>{
  const dir=fixture(t),input=join(dir,'input.json'),out=join(dir,'receipt.json');writeFileSync(input,JSON.stringify(claim()));
  const result=run('receipt','--input',input,'--out',out);assert.equal(result.status,0,result.stderr);const receipt=JSON.parse(readFileSync(out,'utf8'));
  assert.equal(receipt.status,'verified');assert.deepEqual(VerifiedDataSchemas.claim.parse(receipt.data),{draft_id:'1151538140675944448',country:'MY',store:'AutoRide.-MY'});
  assert.equal(JSON.parse(readFileSync(input,'utf8')).data.reporting_only,'must not enter strict data');
});

test('receipt refuses existing output and never overwrites evidence',t=>{
  const dir=fixture(t),input=join(dir,'input.json'),out=join(dir,'receipt.json');writeFileSync(input,JSON.stringify(claim()));writeFileSync(out,'original evidence');
  const result=run('receipt','--input',input,'--out',out);assert.notEqual(result.status,0);assert.equal(readFileSync(out,'utf8'),'original evidence');
});

test('invalid receipt cannot create output or output directories',t=>{
  const dir=fixture(t),input=join(dir,'input.json'),target=join(dir,'new','receipt.json');writeFileSync(input,JSON.stringify({...claim(),data:{toast:'成功'}}));
  const result=run('receipt','--input',input,'--out',target);assert.notEqual(result.status,0);assert.equal(existsSync(join(dir,'new')),false);
});

test('checkpoint appends separate valid JSONL records without echoing record contents',t=>{
  const dir=fixture(t),file=join(dir,'events.jsonl');
  for(const event of ['stage_started','step_finished']){const record={stage:'listing',event,at:'2026-11-10T06:30:19.543Z',tool:{name:'click',tool_elapsed_ms:500},note:'private work note'};const result=run('checkpoint','--file',file,'--json',JSON.stringify(record));assert.equal(result.status,0,result.stderr);assert.equal(result.stdout.includes('private work note'),false);}
  const rows=readFileSync(file,'utf8').trim().split('\n').map(x=>JSON.parse(x));assert.deepEqual(rows.map(r=>r.event),['stage_started','step_finished']);
});

test('checkpoint requires absolute path and typed stage/event/at before writing',t=>{
  const dir=fixture(t),file=join(dir,'events.jsonl'),good={stage:'listing',event:'step',at:'2026-11-10T06:30:19.543Z'};
  assert.notEqual(run('checkpoint','--file','relative.jsonl','--json',JSON.stringify(good)).status,0);
  for(const record of [[],{...good,stage:2},{...good,event:''},{...good,at:'bad'},null])assert.notEqual(run('checkpoint','--file',file,'--json',JSON.stringify(record)).status,0);
  assert.equal(existsSync(file),false);
});

test('checkpoint refuses nested credential/header and raw MCP response payloads',t=>{
  const dir=fixture(t),file=join(dir,'events.jsonl'),good={stage:'listing',event:'step',at:'2026-11-10T06:30:19.543Z'};
  for(const extra of [{details:{Cookie:'never'}},{tool:{responseHeaders:{'set-cookie':'never'}}},{password:'never'},{raw_tool_output:'never'},{result:{content:[{type:'text',text:'raw tool output'}]}},{image:{type:'image',data:'base64'}}]){
    const result=run('checkpoint','--file',file,'--json',JSON.stringify({...good,...extra}));assert.notEqual(result.status,0);assert.equal(result.stderr.includes('never'),false);
  }assert.equal(existsSync(file),false);
});

test('unknown options and duplicate options fail without side effects',t=>{
  const dir=fixture(t),file=join(dir,'events.jsonl');
  for(const args of [['emit','--unexpected','x'],['validate','--task','x','--task','y'],['checkpoint','--file',file,'--missing'],['other']])assert.notEqual(run(...args).status,0);
  assert.deepEqual(readdirSync(dir),[]);
});

test('malformed checkpoint JSON is not echoed in parse errors',t=>{
  const dir=fixture(t),file=join(dir,'events.jsonl');
  const result=run('checkpoint','--file',file,'--json','private-value');
  assert.notEqual(result.status,0);assert.equal(result.stderr.includes('private-value'),false);assert.equal(existsSync(file),false);
});

test('checkpoint command boots with only its shared codec and no browser or business modules',t=>{
  const dir=fixture(t),bin=join(dir,'bin'),src=join(dir,'src');mkdirSync(bin);mkdirSync(src);
  const isolatedCli=join(bin,'executor.mjs');copyFileSync(cli,isolatedCli);copyFileSync(resolve('src/checkpoint-codec.mjs'),join(src,'checkpoint-codec.mjs'));
  const file=join(dir,'events.jsonl'),record={stage:'readonly',event:'checkpoint',at:'2026-11-10T06:30:19.543Z'};
  const result=spawnSync(process.execPath,[isolatedCli,'checkpoint','--file',file,'--json',JSON.stringify(record)],{encoding:'utf8',timeout:10000});
  assert.equal(result.status,0,result.stderr);assert.deepEqual(JSON.parse(readFileSync(file,'utf8')),record);
});

test('emitted factory can persist node_repl checkpoints without module globals',async t=>{
  const dir=fixture(t),emitted=run('emit');assert.equal(emitted.status,0,emitted.stderr);const api=runInNewContext(emitted.stdout);
  const record={stage:'readonly',event:'serialized_fast_checkpoint',at:'2026-11-10T06:30:19.543Z',note:'中文 😀 `literal` $(literal)'};
  const call=async(name,args)=>{
    assert.equal(name,'mcp__node_repl__js');const content=[];
    const execute=Object.getPrototypeOf(async function(){}).constructor('nodeRepl',args.code);
    await execute({write:value=>content.push({type:'text',text:String(value)})});return {content};
  };
  const host=api.createToolHost({call,workspace:dir,statePath:join(dir,'state.json'),evidenceDir:join(dir,'evidence'),sourceKey:'pdd:123',checkpointTransport:'node_repl'});
  await host.checkpoint(record);assert.deepEqual(JSON.parse(readFileSync(join(dir,'evidence','executor-events.jsonl'),'utf8')),record);
});

test('shared serializable checkpoint codec enforces the256KiB UTF8 limit including Unicode',()=>{
  const serialized=runInNewContext('('+decodeCheckpoint.toString()+')');
  for(const decode of [decodeCheckpoint,serialized]){
    for(const note of ['ASCII','中文','😀']){
      const base=JSON.stringify({stage:'readonly',event:'checkpoint',at:'2026-11-10T06:30:19.543Z',note});
      const exact=base+' '.repeat(262144-Buffer.byteLength(base));assert.equal(decode(exact).note,note);
      for(const extra of [' ','中','😀','\ud800'])assert.throws(()=>decode(exact+extra),/256KiB/i);
    }
  }
});

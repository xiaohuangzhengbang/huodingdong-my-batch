import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtempSync,mkdirSync,writeFileSync,readFileSync,existsSync,symlinkSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {spawnSync} from 'node:child_process';
import {createRun,recordMaterials,recordQualification,saveRun,loadRun} from '../src/engine.mjs';
import {createToolHost} from '../src/tool-host.mjs';
import {createStageExecutor} from '../src/stage-executor.mjs';
import fs from 'node:fs';
import {syncBuiltinESMExports} from 'node:module';
const sourceKey='pdd:123',observed='2026-11-10T09:00:00Z';
function workspaceFixture(t){
 const workspace=mkdtempSync(join(tmpdir(),"tool-host ' $(touch PWN) `touch PWN2` "));t.after(()=>rmSync(workspace,{recursive:true,force:true}));
 symlinkSync(fileURLToPath(new URL('..',import.meta.url)),join(workspace,'automation-runtime'),process.platform==='win32'?'junction':'dir');
 const evidenceDir=join(workspace,'run','evidence');mkdirSync(evidenceDir,{recursive:true});
 const statePath=join(workspace,'run','runtime-state.json');
 const calls=[];const call=async(name,args)=>{assert.equal(name,'exec_command');calls.push(args.cmd);const r=spawnSync(args.cmd,{shell:args.shell??true,cwd:args.workdir,encoding:'utf8',timeout:10000});if(r.error)throw r.error;return {exit_code:r.status,output:r.stdout+r.stderr};};
 return {workspace,evidenceDir,statePath,call,calls,options:{call,workspace,statePath,evidenceDir,sourceKey}};
}
function fixture(t){
 const common=workspaceFixture(t),{workspace,evidenceDir,statePath}=common;
 const file=(name,data={fixture:true})=>{const p=join(evidenceDir,name);writeFileSync(p,JSON.stringify(data));return p;};
 const proof=file('proof.json'),source=file('source.json',{platform:'pdd',goodsId:'123'});
 const parent=file('parent.json',{scope:{listing_country:'MY',store_name:'AutoRide.-MY',multi_country_sales:false,publication_limit:50},products:[]});
 const task={batch_id:'test',scope:{country:'MY',store:'AutoRide.-MY',multi_country:false,max_products:1},source:{platform:'pdd',product_id:'123'},authorization:{collect:true,claim:true,publish:true,discount:true,flash:true,source_ref:proof},parent_task_ref:parent,pending_source_keys:[],pending_source_refs:[]};
 const run=createRun(task);recordMaterials(run,{source_key:sourceKey,observed_at:observed,evidence_ref:proof,source_ref:source,manifest_ref:file('manifest.json'),main_images:5,detail_images:0,videos:0,download_failures:[],gallery_coverage_verified:true});
 recordQualification(run,{source_key:sourceKey,observed_at:observed,evidence_ref:proof,sku:{label:'1 cloth',unit_count:1,complete:true,cost_cny:10,price_basis:'group-buy',conditions_verified:true},logistics:{weight_kg:.1,estimated:false,provenance_ref:proof,estimate_authorization:null},images:{clean_main_image_refs:Array.from({length:5},(_,i)=>file('i'+i+'.jpg')),distinct_content_verified:true,matching_clean_verified:true,visual_review_ref:proof}});saveRun(run,statePath);
 return {...common,proof};
}
const success=f=>({status:'verified',observed_at:observed,data:{collected:true,record_id:null,source_platform:'pdd',source_product_id:'123',collection_status:'success',row_evidence_ref:f.proof},actual_proof:{source_key:sourceKey,evidence_type:'stable_id_terminal_readback',row:'货源ID123 采集成功'}});
const checkpointEvent=(extra={})=>({stage:'listing',event:'step_finished',at:observed,...extra});

test('finalize writes one durable report and refuses overwriting the same completed run',async t=>{
 const f=workspaceFixture(t),host=createToolHost(f.options);
 const report={stage:'listing',mode:'validate',status:'validated',started_at:observed,finished_at:observed,steps:[],results:{read_current_listing:{draft_id:'456'}},events:[],metrics:{elapsed_seconds:0},tool_records:[],timing:{}};
 const saved=await host.finalize(report);
 assert.equal(JSON.parse(readFileSync(saved.path,'utf8')).results.read_current_listing.draft_id,'456');
 await assert.rejects(host.finalize(report),/already|exist/i);
});
function nodeReplFixture(t){
 const f=workspaceFixture(t),nodeCalls=[];
 const call=async(name,args)=>{
  nodeCalls.push({name,args});assert.equal(name,'mcp__node_repl__js');const content=[];
  const execute=Object.getPrototypeOf(async function(){}).constructor('nodeRepl',args.code);
  await execute({write:value=>content.push({type:'text',text:String(value)})});return {content};
 };
 return {...f,nodeCalls,options:{...f.options,call,checkpointTransport:'node_repl'}};
}

test('node_repl finalize persists the real executor report in one tool call without a shell',async t=>{
 const f=nodeReplFixture(t),host=createToolHost(f.options);
 const report={stage:'listing',status:'validated',started_at:observed,metrics:{elapsed_seconds:1},steps:[],results:{baseline:{source_key:'pdd:123'}}};
 const saved=await host.finalize(report);
 assert.deepEqual(JSON.parse(readFileSync(saved.path,'utf8')),report);
 assert.equal(f.nodeCalls.length,1);assert.equal(f.nodeCalls[0].name,'mcp__node_repl__js');
});

test('finalize references checkpoint events instead of retransmitting them past the tool input limit',async t=>{
 const f=nodeReplFixture(t),events=Array.from({length:8},(_,i)=>checkpointEvent({note:String(i)+'x'.repeat(9000)}));
 const call=async(name,args)=>{if(args.code.length>64000)throw Error('Tool input exceeds 64000 characters');return f.options.call(name,args);};
 const host=createToolHost({...f.options,call});for(const event of events)await host.checkpoint(event);
 const report={stage:'listing',status:'validated',started_at:observed,metrics:{elapsed_seconds:1},steps:[],results:{},events};
 const saved=await host.finalize(report),parsed=JSON.parse(readFileSync(saved.path,'utf8'));
 assert.equal(parsed.events,undefined);assert.equal(parsed.event_count,8);
 assert.equal(readFileSync(parsed.events_ref,'utf8').trim().split('\n').length,8);
});

test('100-tool batch closes once below the tool limit by referencing durable tool and timing details',async t=>{
 const f=nodeReplFixture(t);let reads=0;
 const call=async(name,args)=>{if(args.code.length>64000)throw Error('Tool input exceeds 64000 characters');return f.options.call(name,args);};
 const host=createToolHost({...f.options,call});
 const executor=createStageExecutor({call:async()=>{reads++;return {ok:true};},onCheckpoint:host.checkpoint,onReport:host.finalize});
 const r=await executor.run({stage:'listing',mode:'validate',steps:[{id:'existing_results',run:async({runner})=>{for(let i=0;i<100;i++)await runner.step('read_existing_result',{index:i});return {evidence_ref:'/already-saved-results.json'};}}]});
 const saved=JSON.parse(readFileSync(r.delivery.evidence_ref,'utf8'));
 assert.equal(reads,100);assert.equal(saved.metrics.tool_call_count,100);
 assert.equal(saved.tool_records,undefined);assert.equal(saved.tool_records_ref,saved.events_ref);
 assert.equal(saved.timing.intervals,undefined);assert.equal(saved.timing.segments,undefined);
 assert.equal(saved.timing.intervals_ref,saved.events_ref);assert.equal(saved.timing.tail_intervals.at(-1).phase,'stage_finished');
 assert.equal(r.tool_records.length,100);assert.ok(r.timing.intervals.length>100);
});
test('serializable factory returns checkpoint and durable effect without module closure',()=>{
 const factory=Function('return ('+createToolHost.toString()+')')(),options={call:async()=>{},workspace:'/project',statePath:'/project/run/state.json',evidenceDir:'/project/run/evidence',sourceKey};
 const host=factory(options);assert.equal(typeof host.checkpoint,'function');assert.equal(typeof host.effect,'function');
 assert.throws(()=>factory({...options,checkpointTransport:'node_repl'}),/shared checkpoint codec/i);
});
test('checkpoint shell quoting preserves literal injection characters and actual JSON lines',async t=>{
 const f=fixture(t),host=createToolHost(f.options),event={stage:'listing',event:'step_finished',at:observed,note:"a' $(touch PWN3) `touch PWN4`\nline"};await host.checkpoint(event);assert.deepEqual(JSON.parse(readFileSync(join(f.evidenceDir,'executor-events.jsonl'),'utf8')),event);for(const name of ['PWN','PWN2','PWN3','PWN4'])assert.equal(existsSync(join(f.workspace,name)),false);
});
test('begin persists exact intent and observe writes unique strict receipt then advances runtime',async t=>{
 const f=fixture(t),host=createToolHost(f.options),effect=host.effect('ingest');const intent=await effect.begin();assert.equal(loadRun(f.statePath).effects[0].intent_id,intent.intent_id);const receipt=await effect.observe(success(f),{intent});assert.equal(receipt.status,'verified');assert.equal(loadRun(f.statePath).effects[0].status,'verified');assert.ok(existsSync(receipt.evidence_ref));assert.ok(existsSync(receipt.receipt_ref));assert.equal(JSON.parse(readFileSync(receipt.evidence_ref)).actual_proof.source_key,sourceKey);
});
test('normalized source-row proof is stored as the receipt evidence reference',async t=>{
 const f=fixture(t),effect=createToolHost(f.options).effect('ingest'),intent=await effect.begin();
 const value=success(f);
 delete value.data.row_evidence_ref;
 const receipt=await effect.observe(value,{intent});
 const saved=loadRun(f.statePath).effects[0].receipt;
 assert.equal(saved.data.row_evidence_ref,receipt.evidence_ref);
 assert.equal(JSON.parse(readFileSync(receipt.evidence_ref)).actual_proof.row,value.actual_proof.row);
});
test('unknown payload stays unknown and a later begin cannot submit again',async t=>{
 const f=fixture(t),host=createToolHost(f.options),effect=host.effect('ingest'),intent=await effect.begin();const receipt=await effect.observe({toast:'成功',success_count:1},{intent});assert.equal(receipt.status,'unknown');assert.equal(loadRun(f.statePath).effects[0].status,'unknown');await assert.rejects(effect.begin(),/unresolved|pending|intent|action/i);
});
test('verified payload without actual terminal proof fails before writing evidence or observing',async t=>{
 const f=fixture(t),host=createToolHost(f.options),effect=host.effect('ingest'),intent=await effect.begin(),value=success(f);delete value.actual_proof;const before=f.calls.length;await assert.rejects(effect.observe(value,{intent}),/proof/i);assert.equal(f.calls.length,before);assert.equal(loadRun(f.statePath).effects[0].status,'submitting');
});
test('raw evidence and strict receipt outputs never overwrite an existing observation',async t=>{
 const f=fixture(t),host=createToolHost(f.options),effect=host.effect('ingest'),intent=await effect.begin(),value=success(f);const first=await effect.observe(value,{intent});const before=readFileSync(first.evidence_ref,'utf8');await assert.rejects(effect.observe(value,{intent}),/already|verified|observation|intent/i);assert.equal(readFileSync(first.evidence_ref,'utf8'),before);
});
test('stale intent ID cannot attach a receipt to the current pending mutation',async t=>{
 const f=fixture(t),host=createToolHost(f.options),effect=host.effect('ingest'),intent=await effect.begin();
 await assert.rejects(effect.observe(success(f),{intent:{...intent,intent_id:'stale-intent'}}),/intent.*mismatch/i);
 assert.equal(loadRun(f.statePath).effects[0].status,'submitting');
});
test('nonzero and ok:false local command responses stop before dependent calls',async()=>{
 for(const response of [{exit_code:1,output:'{"ok":false,"error":"denied"}'},{exit_code:0,output:'{"ok":false,"error":"validation failed"}'}]){let calls=0;const host=createToolHost({call:async()=>{calls++;return response;},workspace:'/p',statePath:'/p/state.json',evidenceDir:'/p/evidence',sourceKey});await assert.rejects(host.effect('ingest').begin(),/denied|validation failed/);assert.equal(calls,1);}
});
test('publish requires review evidence before issuing begin command and invalid scope is rejected',async()=>{
 let calls=0;const host=createToolHost({call:async()=>{calls++;},workspace:'/p',statePath:'/p/state.json',evidenceDir:'/p/evidence',sourceKey});await assert.rejects(host.effect('publish').begin(),/review/i);assert.equal(calls,0);assert.throws(()=>host.effect('toString'),/action/i);assert.throws(()=>createToolHost({call:async()=>{},workspace:'/p',statePath:'/else/state',evidenceDir:'/p/evidence',sourceKey}),/workspace/i);
});

test('verified resume validates only current persisted effect without business mutation',async t=>{
 const f=fixture(t),host=createToolHost(f.options),effect=host.effect('ingest'),intent=await effect.begin(),receipt=await effect.observe(success(f),{intent});
 const fresh=createToolHost(f.options),before=f.calls.length,persistedBefore=readFileSync(f.statePath,'utf8');
 const proof=await fresh.effect('ingest').verifyResume({...receipt,status:'verified'},{context:{sourceKey}});
 assert.equal(proof.action,'ingest');assert.equal(proof.source_key,sourceKey);assert.equal(proof.intent_id,intent.intent_id);assert.equal(proof.evidence_ref,receipt.evidence_ref);
 assert.equal(f.calls.length,before+1);assert.equal(readFileSync(f.statePath,'utf8'),persistedBefore);
});

test('verified resume rejects changed phase source intent evidence and online ID',async t=>{
 const f=fixture(t),host=createToolHost(f.options),effect=host.effect('ingest'),intent=await effect.begin(),receipt=await effect.observe(success(f),{intent});
 const state={...receipt,status:'verified',action:'ingest',source_key:sourceKey};
 for(const [action,patch,context] of [['claim',{},{}],['ingest',{source_key:'pdd:456'},{}],['ingest',{intent_id:'other'},{}],['ingest',{evidence_ref:'/wrong.json'},{}],['ingest',{}, {sourceKey:'pdd:456'}],['ingest',{}, {onlineId:'999'}]]){
  await assert.rejects(createToolHost(f.options).effect(action).verifyResume({...state,...patch},{context}),/resume.*mismatch|verified resume/i);
 }
 const run=loadRun(f.statePath);assert.equal(run.effects.length,1);assert.equal(run.effects[0].status,'verified');
});

test('Windows absolute paths normalize separators and reject drive-relative or workspace escapes',()=>{
 const options={call:async()=>{},workspace:'C:\\Project\\workspace',statePath:'c:/project/workspace/run/../state.json',evidenceDir:'C:/Project/workspace/evidence',sourceKey};
 assert.equal(typeof createToolHost(options).checkpoint,'function');
 for(const statePath of ['C:state.json','\\state.json','D:/Project/workspace/state.json','C:/Project/workspace-evil/state.json','C:/Project/workspace/../state.json'])assert.throws(()=>createToolHost({...options,statePath}),/absolute|workspace/i);
 assert.equal(typeof createToolHost({...options,workspace:'C:/',statePath:'C:/state.json',evidenceDir:'C:/evidence'}).checkpoint,'function');
});

test('Windows PowerShell7 checkpoint preserves Unicode JSON and literal shell metacharacters',{skip:process.platform!=='win32'},async t=>{
 const f=workspaceFixture(t),host=createToolHost(f.options),event={stage:'listing',event:'step_finished',at:observed,note:'中文 "quotes" \'single\' $(New-Item PWN3) `n %PATH% C:\\素材\\尾部\\\nsecond line 😀'};
 await host.checkpoint(event);
 assert.deepEqual(JSON.parse(readFileSync(join(f.evidenceDir,'executor-events.jsonl'),'utf8')),event);
 assert.equal(existsSync(join(f.workspace,'PWN3')),false);
});

test('Windows PowerShell7 retains a failing CLI exit code and never continues a durable action',{skip:process.platform!=='win32'},async t=>{
 const f=workspaceFixture(t),host=createToolHost(f.options);
 await assert.rejects(host.effect('ingest').begin(),/ENOENT|no such file|cannot find/i);
 assert.equal(f.calls.length,1);
 assert.equal(existsSync(f.statePath),false);
});

for(const [name,quote] of [['left','\u2018'],['right','\u2019']])test('Windows smart quote '+name+' stays literal and never executes an embedded sentinel',{skip:process.platform!=='win32'},async t=>{
 const f=workspaceFixture(t),outputs=[],sentinel='SMART_QUOTE_'+name.toUpperCase()+'_SENTINEL';
 const call=async(name,args)=>{const result=await f.call(name,args);outputs.push(result.output);return result;};
 const host=createToolHost({...f.options,call}),event={stage:'migration_preflight',event:'smart_quote_check',at:observed,note:'中文 "ASCII quotes" \'apostrophe\' '+quote+'; Write-Output '+sentinel+'; # $(literal) `literal` %PATH% 😀'};
 let failure;try{await host.checkpoint(event);}catch(error){failure=error;}
 assert.equal(outputs.some(output=>output.split(/\r?\n/).includes(sentinel)),false,'PowerShell executed the sentinel embedded in checkpoint data');
 if(failure)throw failure;
 assert.deepEqual(JSON.parse(readFileSync(join(f.evidenceDir,'executor-events.jsonl'),'utf8')),event);
});

test('node_repl checkpoints append real JSONL with Unicode and injection characters without a shell',async t=>{
 const f=nodeReplFixture(t),host=createToolHost(f.options),event=checkpointEvent({note:'中文 "quote" \'single\' ‘smart’ 😀 $(touch PWN3) `touch PWN4` ${literal}\nsecond line'});
 await host.checkpoint(event);await host.checkpoint({...event,event:'stage_finished'});
 const rows=readFileSync(join(f.evidenceDir,'executor-events.jsonl'),'utf8').trim().split('\n').map(JSON.parse);
 assert.deepEqual(rows,[event,{...event,event:'stage_finished'}]);assert.equal(f.nodeCalls.length,2);
 assert.equal(existsSync(join(f.workspace,'PWN3')),false);assert.equal(existsSync(join(f.workspace,'PWN4')),false);
});

test('node_repl invalid checkpoint records are rejected before any tool call or file creation',async t=>{
 const f=nodeReplFixture(t),host=createToolHost(f.options);
 for(const record of [null,[],checkpointEvent({stage:''}),checkpointEvent({at:'bad'}),checkpointEvent({details:{Cookie:'secret'}}),checkpointEvent({raw_tool_output:'secret'}),checkpointEvent({payload:{content:[{type:'text',text:'secret'}]}}),checkpointEvent({payload:{type:'image',data:'secret'}}),checkpointEvent({note:'中'.repeat(90000)})])
  await assert.rejects(host.checkpoint(record),/Checkpoint|Credential|Raw/i);
 assert.equal(f.nodeCalls.length,0);assert.equal(existsSync(join(f.evidenceDir,'executor-events.jsonl')),false);
});

test('node_repl configuration cannot replace the shared credential validation',async t=>{
 const f=nodeReplFixture(t),host=createToolHost({...f.options,checkpointCodec:()=>{}});
 await assert.rejects(host.checkpoint(checkpointEvent({details:{Authorization:'secret'}})),/Credential/i);
 assert.equal(f.nodeCalls.length,0);assert.equal(existsSync(join(f.evidenceDir,'executor-events.jsonl')),false);
});

test('node_repl acknowledgement must confirm exact file ok and appended without fallback',async t=>{
 const f=workspaceFixture(t),file=join(f.evidenceDir,'executor-events.jsonl').replace(/\\/g,'/');
 for(const response of [
  {content:[{type:'text',text:JSON.stringify({ok:true,file:file+'-wrong',appended:true})}]},
  {content:[{type:'text',text:JSON.stringify({ok:false,file,appended:true})}]},
  {content:[{type:'text',text:JSON.stringify({ok:true,file,appended:false})}]},
  {isError:true,content:[{type:'text',text:'Error: denied'}]},
  {content:[{type:'text',text:'unknown result'}]}
 ]){
  let calls=0;const host=createToolHost({...f.options,checkpointTransport:'node_repl',call:async(name)=>{calls++;assert.equal(name,'mcp__node_repl__js');return response;}});
  await assert.rejects(host.checkpoint(checkpointEvent()),/acknowledgement|checkpoint|denied/i);assert.equal(calls,1);
 }
 assert.equal(existsSync(file),false);
});

test('node_repl durable write failure blocks the stage before browser work',async t=>{
 const f=nodeReplFixture(t),host=createToolHost(f.options);mkdirSync(join(f.evidenceDir,'executor-events.jsonl'));
 let browserCalls=0;const executor=createStageExecutor({call:async()=>{browserCalls++;return {ok:true};},onCheckpoint:host.checkpoint});
 await assert.rejects(executor.run({stage:'listing',steps:[{id:'read',run:({runner})=>runner.step('browser_read',{})}]}),/EISDIR|EPERM|EACCES|directory|permission/i);
 assert.equal(browserCalls,0);assert.equal(f.nodeCalls.length,1);assert.ok(executor.blocked);
});

test('node_repl fsync failure never acknowledges or permits the next browser step',async t=>{
 const f=nodeReplFixture(t),host=createToolHost(f.options),original=fs.fsyncSync;
 let syncCalls=0,browserCalls=0;
 const executor=createStageExecutor({call:async()=>{browserCalls++;return {ok:true};},onCheckpoint:host.checkpoint});
 try{
  fs.fsyncSync=()=>{syncCalls++;throw Error('EIO checkpoint fsync failed');};syncBuiltinESMExports();
  await assert.rejects(executor.run({stage:'listing',steps:[{id:'read',run:({runner})=>runner.step('browser_read',{})}]}),/fsync failed/i);
 }finally{fs.fsyncSync=original;syncBuiltinESMExports();}
 assert.equal(syncCalls,1);assert.equal(browserCalls,0);assert.equal(f.nodeCalls.length,1);assert.ok(executor.blocked);
});

test('unknown checkpoint transport fails before local or browser calls',()=>{
 assert.throws(()=>createToolHost({call:async()=>{},workspace:'/p',statePath:'/p/state.json',evidenceDir:'/p/evidence',sourceKey,checkpointTransport:'other'}),/transport/i);
});

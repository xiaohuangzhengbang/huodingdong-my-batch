import {decodeCheckpoint} from './checkpoint-codec.mjs';

// Self-contained bridge for the existing tool host. It creates no browser
// connection and accepts only already-normalized business observations.
export function createToolHost({call,workspace,statePath,evidenceDir,sourceKey,writeEvidence,checkpointTransport='cli'}={}) {
  const fail=message=>{throw Error(message);};
  if(typeof call!=='function'||writeEvidence!==undefined&&typeof writeEvidence!=='function')fail('Existing call bridge and optional writer must be functions');
  if(!['cli','node_repl'].includes(checkpointTransport))fail('Checkpoint transport must be cli or node_repl');
  const codec=checkpointTransport==='node_repl'&&typeof decodeCheckpoint==='function'?decodeCheckpoint:null;
  if(checkpointTransport==='node_repl'&&typeof codec!=='function')fail('Node REPL checkpoint requires the shared checkpoint codec');
  const absolute=value=>{
    if(typeof value!=='string'||value.includes('\0'))fail('Absolute local path required');
    const drive=/^[A-Za-z]:[\\/]/.test(value)?value.slice(0,2).toUpperCase():'';
    if(!drive&&!value.startsWith('/'))fail('Absolute local path required');
    if(drive)value=value.slice(2).replace(/\\/g,'/');
    const parts=[];for(const part of value.split('/')){if(!part||part==='.')continue;if(part==='..')parts.pop();else parts.push(part);}return drive+'/'+parts.join('/');
  };
  workspace=absolute(workspace);statePath=absolute(statePath);evidenceDir=absolute(evidenceDir);
  const windows=/^[A-Z]:\//.test(workspace);
  const comparable=value=>windows?value.toLowerCase():value;
  const prefix=workspace.endsWith('/')?workspace:workspace+'/';
  const inside=value=>windows===/^[A-Z]:\//.test(value)&&(workspace==='/'||comparable(value).startsWith(comparable(prefix)));
  if(!inside(statePath)||!inside(evidenceDir))fail('State and evidence paths must remain in workspace');
  if(typeof sourceKey!=='string'||!/^(pdd|1688):\d{1,32}$/.test(sourceKey))fail('Explicit source key required');
  const quote=value=>"'"+String(value).replace(/'/g,"'\"'\"'")+"'";
  const cli=prefix+'automation-runtime/bin/';
  const actions=new Set(['ingest','claim','save','publish','discount','flash']);
  const observedStates=new Map();let sequence=0;
  async function command(argv) {
    // PowerShell also treats smart quotes as delimiters. Keep argv entirely
    // ASCII in the script, then reconstruct strings as data before invocation.
    const argvJson=JSON.stringify(argv).replace(/[\u007f-\uffff]/g,c=>'\\u'+c.charCodeAt(0).toString(16).padStart(4,'0')).replace(/'/g,"''");
    const cmd=windows?"if($PSVersionTable.PSVersion -lt [version]'7.3'){throw 'PowerShell 7.3 or newer required'}; $PSNativeCommandArgumentPassing='Standard'; $runtimeArgv=ConvertFrom-Json -InputObject '"+argvJson+"'; $runtimeExecutable=$runtimeArgv[0]; $runtimeArguments=@($runtimeArgv | Select-Object -Skip 1); & $runtimeExecutable @runtimeArguments; exit $LASTEXITCODE":argv.map(quote).join(' ');
    const result=await call('exec_command',{cmd,workdir:workspace,max_output_tokens:1800,...(windows?{shell:'pwsh'}:{})});
    let parsed;try{parsed=JSON.parse(result?.output??'');}catch{}
    if(result?.isError||result?.exit_code!==0)fail(String(parsed?.error??'Local command failed or has not completed').slice(0,500));
    if(!parsed||parsed.ok!==true)fail(String(parsed?.error??'Local command returned invalid JSON status').slice(0,500));
    return parsed;
  }
  async function writeNew(path,value) {
    if(writeEvidence){
      const written=await writeEvidence({path,value});
      if(written!==path&&written?.path!==path)fail('Evidence writer must confirm the exact new path');
      return path;
    }
    if(checkpointTransport==='node_repl'){
      const code='{const reportFs=await import("node:fs"),reportPath=await import("node:path");const target='+JSON.stringify(path)+',value='+JSON.stringify(value)+';reportFs.mkdirSync(reportPath.dirname(target),{recursive:true});const fd=reportFs.openSync(target,"wx",0o600);try{reportFs.writeFileSync(fd,JSON.stringify(value,null,2)+"\\n","utf8");reportFs.fsyncSync(fd);}finally{reportFs.closeSync(fd);}if(JSON.stringify(JSON.parse(reportFs.readFileSync(target,"utf8")))!==JSON.stringify(value))throw Error("Evidence readback mismatch");nodeRepl.write(JSON.stringify({ok:true,path:target}));}';
      const result=await call('mcp__node_repl__js',{code,title:'Persisting executor result'});
      let ack;try{ack=JSON.parse((result?.content??[]).filter(x=>x?.type==='text').map(x=>x.text).join('\n'));}catch{}
      if(result?.isError||result?.ok===false||result?.exit_code!==undefined&&result.exit_code!==0||ack?.ok!==true||ack.path!==path)fail('Evidence write acknowledgement mismatch or failure');
      return path;
    }
    const script="const fs=require('node:fs'),p=require('node:path');const target=process.argv[1],value=JSON.parse(process.argv[2]);fs.mkdirSync(p.dirname(target),{recursive:true});const fd=fs.openSync(target,'wx',0o600);try{fs.writeFileSync(fd,JSON.stringify(value,null,2)+'\\n','utf8');fs.fsyncSync(fd);}finally{fs.closeSync(fd);}const saved=JSON.parse(fs.readFileSync(target,'utf8'));if(JSON.stringify(saved)!==JSON.stringify(value))throw Error('Evidence readback mismatch');console.log(JSON.stringify({ok:true,path:target}));";
    const result=await command(['node','-e',script,path,JSON.stringify(value)]);
    if(result.path!==path)fail('Evidence path readback mismatch');return path;
  }
  async function checkpoint(event) {
    const file=evidenceDir+'/executor-events.jsonl',json=JSON.stringify(event);
    if(checkpointTransport==='cli')return command(['node',cli+'executor.mjs','checkpoint','--file',file,'--json',json]);
    codec(json);
    const code='{\nconst checkpointFs=await import("node:fs"),checkpointPath=await import("node:path");\nconst checkpointFile='+JSON.stringify(file)+';\nconst checkpointRecord=('+codec.toString()+')('+JSON.stringify(json)+');\ncheckpointFs.mkdirSync(checkpointPath.dirname(checkpointFile),{recursive:true});\nconst checkpointFd=checkpointFs.openSync(checkpointFile,"a",0o600);\ntry{checkpointFs.writeFileSync(checkpointFd,JSON.stringify(checkpointRecord)+"\\n","utf8");checkpointFs.fsyncSync(checkpointFd);}finally{checkpointFs.closeSync(checkpointFd);}\nnodeRepl.write(JSON.stringify({ok:true,file:checkpointFile,appended:true}));\n}';
    const result=await call('mcp__node_repl__js',{code,title:'Persisting executor checkpoint'});
    let ack;try{ack=JSON.parse((result?.content??[]).filter(x=>x?.type==='text').map(x=>x.text).join('\n'));}catch{}
    if(result?.isError||result?.ok===false||result?.exit_code!==undefined&&result.exit_code!==0||ack?.ok!==true||ack.file!==file||ack.appended!==true)fail('Node REPL checkpoint acknowledgement mismatch or failure');
    return ack;
  }
  function effect(action,{reviewRef,reconcile}={}) {
    if(!actions.has(action))fail('Unsupported business action');
    if(reconcile!==undefined&&typeof reconcile!=='function')fail('Reconcile must be an explicit readback function');
    if(reviewRef!==undefined)reviewRef=absolute(reviewRef);
    return {
      action,
      ...(reconcile?{reconcile}:{}),
      async verifyResume(state,{context={}}={}) {
        if(state?.status!=='verified'||typeof state.intent_id!=='string'||!state.intent_id||typeof state.evidence_ref!=='string'||!state.evidence_ref)fail('Verified resume requires original durable intent and evidence');
        // workflow status loads and validates the persisted receipt and all
        // referenced files. Only its current last effect may be reused here.
        const current=await command(['node',cli+'workflow.mjs','status','--state',statePath]),last=current.last_effect;
        if(last?.status!=='verified'||last.action!==action||last.intent_id!==state.intent_id||last.evidence_ref!==state.evidence_ref||current.ids?.source_key!==sourceKey)fail('Verified resume persisted action/source/intent/evidence mismatch');
        if(state.action!==undefined&&state.action!==action||state.source_key!==undefined&&state.source_key!==sourceKey||context.sourceKey!==undefined&&context.sourceKey!==sourceKey||context.onlineId!==undefined&&context.onlineId!==current.ids.online_product_id)fail('Verified resume requested source/phase/stable ID mismatch');
        return {status:'verified',action,source_key:sourceKey,intent_id:last.intent_id,evidence_ref:last.evidence_ref,online_product_id:current.ids.online_product_id??null,draft_id:current.ids.draft_id??null};
      },
      async begin() {
        if(action==='publish'&&!reviewRef)fail('Publish requires current listing review evidence');
        const args=['node',cli+'workflow.mjs','begin','--state',statePath,'--action',action];
        if(action==='publish')args.push('--evidence',reviewRef);
        const result=await command(args),intentId=result.intent?.intent_id??result.intent_id;
        if(typeof intentId!=='string'||!intentId||result.intent?.action!==action||result.intent.source_key!==sourceKey||result.ids?.source_key!==sourceKey)fail('Durable begin did not confirm the exact persisted action and source intent');
        return {...result,intent_id:intentId};
      },
      async observe(value,{intent}={}) {
        const intentId=intent?.intent_id??intent?.intent?.intent_id;
        if(typeof intentId!=='string'||!/^[A-Za-z0-9_-]{1,160}$/.test(intentId))fail('Observation requires original durable intent ID');
        if(observedStates.get(intentId)==='verified')fail('Intent observation already verified; do not repeat');
        if(value?.source_key!==undefined&&value.source_key!==sourceKey)fail('Observation source identity mismatch');
        const status=['verified','pending','unknown','failed'].includes(value?.status)?value.status:'unknown';
        let data=value?.data??null;
        if(status==='verified'){
          const proof=value.actual_proof;
          if(!proof||proof.source_key!==sourceKey||proof.evidence_type!=='stable_id_terminal_readback'||!data||typeof data!=='object'||Array.isArray(data))fail('Verified observation requires explicit stable-ID terminal proof and normalized data');
        }else if(status==='unknown'&&!['pending','unknown','failed'].includes(value?.status))data=null;
        const observedAt=value?.observed_at??new Date().toISOString();
        if(typeof observedAt!=='string'||!Number.isFinite(Date.parse(observedAt)))fail('Actual observation timestamp required');
        const current=await command(['node',cli+'workflow.mjs','status','--state',statePath]);
        if(current.ids?.source_key!==sourceKey||current.last_effect?.intent_id!==intentId||current.last_effect.action!==action)fail('Original durable intent identity mismatch');
        if(current.last_effect.status==='verified')fail('Intent observation already verified; do not repeat');
        const token=intentId+'-'+Date.parse(observedAt)+'-'+(++sequence);
        const rawPath=evidenceDir+'/'+token+'.evidence.json',inputPath=evidenceDir+'/'+token+'.input.json',receiptPath=evidenceDir+'/'+token+'.receipt.json';
        if(action==='ingest'&&status==='verified'&&data.row_evidence_ref===undefined&&value.actual_proof.row)
          data={...data,row_evidence_ref:rawPath};
        await writeNew(rawPath,{...(value&&typeof value==='object'&&!Array.isArray(value)?value:{}),action,intent_id:intentId,source_key:sourceKey,observed_at:observedAt,status,data});
        const input={action,source_key:sourceKey,observed_at:observedAt,evidence_ref:rawPath,status,data};
        await writeNew(inputPath,input);
        const generated=await command(['node',cli+'executor.mjs','receipt','--input',inputPath,'--out',receiptPath]);
        if(absolute(generated.out)!==receiptPath||generated.status!==status)fail('Strict receipt output mismatch');
        const observed=await command(['node',cli+'workflow.mjs','observe','--state',statePath,'--action',action,'--evidence',receiptPath]);
        if(observed.last_effect?.intent_id!==intentId||observed.last_effect.action!==action||observed.last_effect.status!==status||observed.last_effect.evidence_ref!==rawPath)fail('Persisted observation did not match intent, action, status and exact evidence');
        observedStates.set(intentId,status);
        return {status,evidence_ref:rawPath,receipt_ref:receiptPath,intent_id:intentId};
      }
    };
  }
  const reported=new Set();
  async function finalize(report){
    if(!report||!['validated','completed','awaiting_reconciliation','failed'].includes(report.status)||typeof report.stage!=='string'||!/^[a-z_]+$/.test(report.stage)||typeof report.started_at!=='string'||!Number.isFinite(Date.parse(report.started_at))||!report.metrics||!Array.isArray(report.steps))fail('Completed executor report required');
    const key=report.stage+'-'+Date.parse(report.started_at);if(reported.has(key))fail('Final report already attempted');reported.add(key);
    const path=evidenceDir+'/'+key+'.report.json';
    // The acknowledged JSONL already contains events, tool records and completed
    // intervals. Keep only their references and the not-yet-checkpointed tail.
    let stored=report;
    if(report.events?.length&&!report.events.some(e=>e.checkpoint_timing?.status==='failed')){
      const log=evidenceDir+'/executor-events.jsonl',loggedIntervals=report.events.reduce((n,e)=>n+(e.completed_timing_intervals?.length??0),0);
      const {intervals,segments,...timing}=report.timing??{};
      stored={...report,events:undefined,event_count:report.events.length,events_ref:log,uncheckpointed_events:report.events.filter(e=>e.event==='stage_failed'),tool_records:undefined,tool_records_ref:log,
        ...(report.timing?{timing:{...timing,intervals_ref:log,tail_intervals:intervals?.slice(loggedIntervals)??[]}}:{})};
    }
    await writeNew(path,stored);return {path,status:report.status};
  }
  return {checkpoint,effect,finalize};
}

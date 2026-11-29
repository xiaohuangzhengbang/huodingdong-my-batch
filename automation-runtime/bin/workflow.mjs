#!/usr/bin/env node
import { readFileSync, existsSync, mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { createRun, loadRun, saveRun, selectSource, getNextAction, recordMaterials, recordQualification, beginAction, observeAction, authorizeBatchStage, reviewIngestFailure } from '../src/engine.mjs';

try {
  const [command,...argv]=process.argv.slice(2);const args={};
  for(let i=0;i<argv.length;i+=2){if(!argv[i].startsWith('--')||argv[i+1]===undefined||argv[i+1].startsWith('--'))throw new Error('Arguments must be --key value pairs');const key=argv[i].slice(2);if(Object.hasOwn(args,key))throw new Error('Duplicate argument: '+key);args[key]=argv[i+1];}
  const commands={init:['task','state'],status:['state','now'],'select-source':['state','source','platform','product-id'],qualify:['state','evidence'],materials:['state','evidence'],begin:['state','action','evidence','now','timeout-ms'],observe:['state','action','evidence'],'authorize-batch-stage':['state','action','evidence'],'review-ingest-failure':['state','evidence','now']};
  if(!commands[command])throw new Error('Command must be init|status|select-source|qualify|materials|begin|observe|authorize-batch-stage|review-ingest-failure');
  for(const key of Object.keys(args))if(!commands[command].includes(key))throw new Error('Unknown argument: '+key);
  if(!args.state)throw new Error('--state is required');const statePath=resolve(args.state);
  const read=path=>{if(!path)throw new Error('Missing JSON input path');return JSON.parse(readFileSync(resolve(path),'utf8'));};
  let run;let intent=null;
  if(command==='init'){
    if(existsSync(statePath))throw new Error('State already exists; init will not overwrite it');
    run=createRun(read(args.task));mkdirSync(dirname(statePath),{recursive:true});saveRun(run,statePath);
  }else{
    run=loadRun(statePath);
    if(command==='select-source')selectSource(run,args.source?read(args.source):{platform:args.platform,product_id:args['product-id']});
    if(command==='qualify')recordQualification(run,read(args.evidence));
    if(command==='materials')recordMaterials(run,read(args.evidence));
    if(command==='begin')intent=beginAction(run,args.action,{now:args.now,timeout_ms:args['timeout-ms']===undefined?180000:Number(args['timeout-ms']),evidence:args.evidence?read(args.evidence):undefined});
    if(command==='observe')observeAction(run,args.action,read(args.evidence));
    if(command==='authorize-batch-stage')authorizeBatchStage(run,args.action,{evidence_ref:args.evidence});
    if(command==='review-ingest-failure')reviewIngestFailure(run,{evidence_ref:args.evidence,now:args.now});
  }
  const last=run.effects.at(-1);
  const intentSummary=intent?{intent_id:intent.intent_id,source_key:intent.source_key,action:intent.action,status:intent.status,attempt:intent.attempt,started_at:intent.started_at,deadline:intent.deadline}:null;
  console.log(JSON.stringify({ok:true,batch_id:run.task.batch_id,revision:run.revision,state_ref:statePath,...getNextAction(run,args.now),intent:intentSummary,
    last_effect:last?{intent_id:last.intent_id,action:last.action,status:last.status,evidence_ref:last.receipt?.evidence_ref??null}:null}));
}catch(error){console.error(JSON.stringify({ok:false,error:error.message}));process.exitCode=1;}

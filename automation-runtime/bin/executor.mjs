#!/usr/bin/env node
import { closeSync,fsyncSync,mkdirSync,openSync,readFileSync,writeFileSync } from 'node:fs';
import { dirname,isAbsolute,resolve } from 'node:path';

// Local artifact/validation commands only. No browser connection is created here.
const commandOptions={emit:[],summary:['input'],validate:['task','edit-plan'],receipt:['input','out'],checkpoint:['file','json']};
const required={emit:[],summary:['input'],validate:['task'],receipt:['input','out'],checkpoint:['file','json']};
const readJson=path=>JSON.parse(readFileSync(resolve(path),'utf8'));
function writeNewJson(path,value){
  const target=resolve(path);mkdirSync(dirname(target),{recursive:true});
  const fd=openSync(target,'wx',0o600);
  try{writeFileSync(fd,JSON.stringify(value,null,2)+'\n','utf8');fsyncSync(fd);}finally{closeSync(fd);}
  return target;
}

try{
  const [command,...argv]=process.argv.slice(2);if(!Object.hasOwn(commandOptions,command))throw Error('Command must be emit|summary|validate|receipt|checkpoint');
  const args=Object.create(null);
  for(let i=0;i<argv.length;i+=2){
    const key=argv[i]?.startsWith('--')?argv[i].slice(2):null;
    if(!key||argv[i+1]===undefined||argv[i+1].startsWith('--'))throw Error('Arguments must be --key value pairs');
    if(!commandOptions[command].includes(key))throw Error('Unknown option: '+key);
    if(Object.hasOwn(args,key))throw Error('Duplicate option: '+key);args[key]=argv[i+1];
  }
  for(const key of required[command])if(!args[key])throw Error('--'+key+' is required');
  if(command==='emit'){
    const [{createBrowserHelpers},{createControlAdapters},{createStageExecutor},{createErpStages},{createSourceStages},{createQueryBarrier},{createToolHost},{decodeCheckpoint},{createListingBulkHelpers},{createPublicationReconciler},{checkBatchDrafts}]=await Promise.all([
      import('../src/browser-steps.mjs'),import('../src/control-adapters.mjs'),import('../src/stage-executor.mjs'),import('../src/erp-stages.mjs'),import('../src/source-stages.mjs'),import('../src/query-barrier.mjs'),import('../src/tool-host.mjs'),import('../src/checkpoint-codec.mjs'),import('../src/listing-bulk-helpers.mjs'),import('../src/receipts.mjs'),import('../src/batch-draft-check.mjs')
    ]);
    process.stdout.write(`(() => {\nconst createBrowserHelpers = (${createBrowserHelpers.toString()});\nconst createControlAdapters = (${createControlAdapters.toString()});\nconst createStageExecutor = (${createStageExecutor.toString()});\nconst createErpStages = (${createErpStages.toString()});\nconst createSourceStages = (${createSourceStages.toString()});\nconst createQueryBarrier = (${createQueryBarrier.toString()});\nconst decodeCheckpoint = (${decodeCheckpoint.toString()});\nconst createToolHost = (${createToolHost.toString()});\nconst createListingBulkHelpers = (${createListingBulkHelpers.toString()});\nconst createPublicationReconciler = (${createPublicationReconciler.toString()});\nconst checkBatchDrafts = (${checkBatchDrafts.toString()});\nconst h=createBrowserHelpers();const c=createControlAdapters(h);\nreturn {helpers:h,controls:c,checkBatchDrafts,createExecutor:options=>createStageExecutor({...options,helpers:h}),createStages:executor=>createErpStages({helpers:h,controls:c,executor,readConfiguration:(runner,options)=>createListingBulkHelpers({helpers:h,controls:c}).readConfiguration(runner,options),applyPricing:(runner,options)=>createListingBulkHelpers({helpers:h,controls:c,queryBarrier:o=>createQueryBarrier({...o,helpers:h})}).applyMyPriceTemplate(runner,options)}),createSourceStages:executor=>createSourceStages({helpers:h,controls:c,executor}),createQueryBarrier:options=>createQueryBarrier({...options,helpers:h}),createListingBulkHelpers:()=>createListingBulkHelpers({helpers:h,controls:c,queryBarrier:o=>createQueryBarrier({...o,helpers:h})}),createPublicationReconciler:(executor,options={})=>createPublicationReconciler({...options,executor}),createToolHost};\n})()\n`);
  }else if(command==='summary'){
    const result=readJson(args.input);
    if(typeof result.batch_id!=='string'||!Array.isArray(result.records)||!result.metrics)throw Error('Existing batch result with records and metrics required');
    console.log(JSON.stringify({ok:true,batch_id:result.batch_id,result_ref:resolve(args.input),recorded_products:result.records.length,verified_online_count:result.online_verified_count??null,
      publication_submissions:result.publication_submissions??null,collection_submissions:result.collection_submissions??null,promotions_submitted:result.promotions_submitted??null,
      unresolved_source_keys:result.records.filter(r=>r.online_status!=='ACTIVATE'||r.audit_status!=='APPROVED').map(r=>r.source_key),metrics:result.metrics}));
  }else if(command==='validate'){
    const {parseTask}=await import('../src/schema.mjs');
    const task=parseTask(readJson(args.task));let plan=null;
    if(args['edit-plan']){
      const [{createBrowserHelpers},{createErpStages}]=await Promise.all([import('../src/browser-steps.mjs'),import('../src/erp-stages.mjs')]);
      const stages=createErpStages({helpers:createBrowserHelpers(),controls:null,executor:null});
      plan=stages.validateEditPlan(readJson(args['edit-plan']));
      if(!task.source||plan.source_key!==task.source.platform+':'+task.source.product_id)throw Error('Edit plan source must match task source');
    }
    console.log(JSON.stringify({ok:true,batch_id:task.batch_id,task_validated:true,edit_plan_validated:plan!==null,browser_actions:0}));
  }else if(command==='receipt'){
    // Validate completely before creating directories or an output file.
    const {buildReceipt}=await import('../src/receipts.mjs');
    const receipt=buildReceipt(readJson(args.input));const out=writeNewJson(args.out,receipt);
    console.log(JSON.stringify({ok:true,out,status:receipt.status}));
  }else{
    if(!isAbsolute(args.file))throw Error('Checkpoint file must be an absolute path');
    const {decodeCheckpoint}=await import('../src/checkpoint-codec.mjs');
    const record=decodeCheckpoint(args.json),file=resolve(args.file);mkdirSync(dirname(file),{recursive:true});
    const fd=openSync(file,'a',0o600);try{writeFileSync(fd,JSON.stringify(record)+'\n','utf8');fsyncSync(fd);}finally{closeSync(fd);}
    console.log(JSON.stringify({ok:true,file,appended:true}));
  }
}catch(error){console.error(JSON.stringify({ok:false,error:String(error?.message??error).slice(0,1000)}));process.exitCode=1;}

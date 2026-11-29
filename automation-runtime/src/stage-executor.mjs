// Dependency-injected and self-contained so the existing tool host can serialize it.
// This executes supplied fixed functions; it never evaluates task strings or creates a connection.
export function createStageExecutor({call,onCheckpoint=async()=>{},onReport=null,now=()=>Date.now(),helpers}={}) {
  if(typeof call!=='function'||typeof onCheckpoint!=='function'||typeof now!=='function')throw Error('call, onCheckpoint and now must be functions');
  if(onReport!==null&&typeof onReport!=='function')throw Error('onReport must be a function');
  if(helpers?.createCheckedRunner!==undefined&&typeof helpers.createCheckedRunner!=='function')throw Error('helpers.createCheckedRunner must be a function');
  let busy=false,blocked=null,activeClock=null,previousRun=null;
  const clock=()=>{
    const value=Number(new Date(now()));if(!Number.isFinite(value))throw Error('Invalid executor clock');
    if(activeClock){if(value<activeClock.last)activeClock.anomalies.push({previous_at:iso(activeClock.last),observed_at:iso(value)});activeClock.last=value;}
    return value;
  };
  const iso=value=>new Date(value).toISOString();
  const message=error=>String(error?.message??error).slice(0,500);
  const assertOpen=()=>{if(blocked)throw Error('Executor blocked: '+blocked);};
  function toolError(value,seen=new Set()) {
    if(!value||typeof value!=='object'||seen.has(value))return null;
    seen.add(value);
    const texts=[value.text,value.output,...(Array.isArray(value.content)?value.content.filter(x=>x?.type==='text').map(x=>x.text):[])].filter(x=>typeof x==='string');
    for(const text of texts){
      const error=/(?:^|\n)\s*((?:Error\b|Script failed\b)[\s\S]*)/i.exec(text);if(error)return error[1].slice(0,250);
      const json=text.match(/```json\s*([\s\S]*?)\s*```/)?.[1]??text;let parsed;try{parsed=JSON.parse(json);}catch{}
      const nested=toolError(parsed,seen);if(nested)return nested;
    }
    if(value.error&&typeof value.error==='object')for(const key of ['reason','message'])if(typeof value.error[key]==='string')return value.error[key].slice(0,250);
    const nested=toolError(value.structuredContent,seen);if(nested)return nested;
    if(value.isError===true||value.ok===false||(value.exit_code!==undefined&&value.exit_code!==null&&Number(value.exit_code)!==0))return 'Tool reported failure';
    return null;
  }
  function fallbackRunner(invoke,onRecord) {
    let failed=null,running=false;const records=[];
    return {records,get blocked(){return failed;},async step(name,args,{expect}={}){
      if(failed)throw Error('Runner blocked: '+failed);
      if(running){failed='Concurrent browser steps are forbidden';throw Error(failed);}running=true;
      const start=clock();let end=null,record;
      try{
        const value=await invoke(name,args);end=clock();if(failed)throw Error(failed);
        const error=toolError(value);if(error)throw Error(error);
        if(expect&&await expect(value)!==true)throw Error('Expected feedback missing or incorrect');
        record={name,started_at:iso(start),finished_at:iso(clock()),tool_elapsed_ms:end-start,status:'checked',business_outcome:'unknown'};records.push(record);await onRecord(record);return value;
      }catch(error){
        failed=message(error);const next={name,started_at:iso(start),finished_at:iso(clock()),tool_elapsed_ms:(end??clock())-start,status:'failed',business_outcome:'unknown',error:failed};
        if(record)Object.assign(record,next);else{record=next;records.push(record);}
        try{await onRecord(record);}catch{}throw error;
      }finally{running=false;}
    }};
  }
  function unionMs(records,start,end) {
    const spans=records.map(r=>[Math.max(start,Date.parse(r.started_at)),Math.min(end,Date.parse(r.finished_at))]).filter(([a,b])=>Number.isFinite(a)&&Number.isFinite(b)&&b>=a).sort((a,b)=>a[0]-b[0]);
    let total=0,last=null;for(const [a,b]of spans){if(last&&a<=last[1])last[1]=Math.max(last[1],b);else{if(last)total+=last[1]-last[0];last=[a,b];}}if(last)total+=last[1]-last[0];return total;
  }
  function normalizeWork(segments,observedAt) {
    if(!Array.isArray(segments))throw Error('Work segments must be an array');
    const timestamp=value=>typeof value==='string'&&/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?(?:Z|[+-]\d{2}:\d{2})$/.test(value)?Date.parse(value):NaN;
    return segments.map(segment=>{
      const start=timestamp(segment?.started_at),end=timestamp(segment?.finished_at);
      if(!['quality','content','review','handoff','interruption'].includes(segment?.category)||!Number.isFinite(start)||!Number.isFinite(end)||end<start||end>observedAt)throw Error('Work segment requires explicit category and ordered, already observed timestamps');
      if(segment.evidence_ref!==undefined&&(typeof segment.evidence_ref!=='string'||!segment.evidence_ref.trim()))throw Error('Work segment evidence reference must be nonempty');
      return {kind:'external_work',category:segment.category,started_at:iso(start),finished_at:iso(end),attribution:'caller_annotation',...(segment.evidence_ref===undefined?{}:{evidence_ref:segment.evidence_ref})};
    });
  }
  // Partition observed wall intervals, not CPU time. Nested callbacks/tools/hooks count once.
  function partition(intervals,start,end,fallback='executor_control') {
    const priority=['checkpoint','tool_call','external_work','step_callback'];
    const spans=intervals.map(interval=>({...interval,a:Math.max(start,Date.parse(interval.started_at)),b:Math.min(end,Date.parse(interval.finished_at))})).filter(x=>Number.isFinite(x.a)&&Number.isFinite(x.b)&&x.b>x.a);
    const edges=[...new Set([start,end,...spans.flatMap(x=>[x.a,x.b])])].sort((a,b)=>a-b),segments=[];
    for(let i=1;i<edges.length;i++){
      const a=edges[i-1],b=edges[i];if(b<=a)continue;
      const covering=spans.filter(x=>x.a<=a&&x.b>=b),kind=priority.find(candidate=>covering.some(x=>x.kind===candidate))??fallback;
      const selected=covering.filter(x=>x.kind===kind),categories=kind==='external_work'?[...new Set(selected.map(x=>x.category))].sort():null;
      const segment={kind,step_id:selected[0]?.step_id??null,started_at:iso(a),finished_at:iso(b),elapsed_seconds:(b-a)/1000,...(categories?{categories}:{})};
      const last=segments.at(-1);
      if(last&&last.kind===kind&&last.step_id===segment.step_id&&JSON.stringify(last.categories)===JSON.stringify(categories??undefined)&&last.finished_at===segment.started_at){last.finished_at=segment.finished_at;last.elapsed_seconds=(b-Date.parse(last.started_at))/1000;}
      else segments.push(segment);
    }
    return segments;
  }
  function observedGap(previous,started,work) {
    if(!previous)return null;
    const gap={previous_stage:previous.stage,started_at:iso(previous.end),finished_at:iso(started),elapsed_seconds:null,status:'clock_rollback',attribution:'caller_annotation_only',annotated_work_seconds:null,unclassified_seconds:null,segments:[]};
    if(started<previous.end)return gap;
    gap.elapsed_seconds=(started-previous.end)/1000;gap.segments=partition(work,previous.end,started,'unclassified');
    const annotatedMs=gap.segments.filter(x=>x.kind==='external_work').reduce((sum,x)=>sum+Date.parse(x.finished_at)-Date.parse(x.started_at),0);
    gap.annotated_work_seconds=annotatedMs/1000;gap.unclassified_seconds=(started-previous.end-annotatedMs)/1000;
    gap.status=annotatedMs===0?'unclassified':gap.unclassified_seconds>0?'partly_annotated':'annotated';return gap;
  }
  const api={get blocked(){return blocked;},get busy(){return busy;},async run({stage,steps,context={},mode='execute',resume={},workSegments=[]}={}){
    assertOpen();if(busy){blocked='Concurrent stage runs are forbidden';throw Error(blocked);}
    if(typeof stage!=='string'||!stage.trim()||!Array.isArray(steps)||!context||typeof context!=='object'||!['execute','validate'].includes(mode))throw Error('Valid stage, steps, context and mode required');
    const ids=new Set();
    for(const step of steps){
      if(!step||typeof step.id!=='string'||!step.id.trim()||typeof step.run!=='function')throw Error('Each fixed step needs an id and run function');
      if(ids.has(step.id))throw Error('Duplicate step id: '+step.id);ids.add(step.id);
      if(step.check!==undefined&&typeof step.check!=='function')throw Error('Step check must be a function');
      if(step.effect&&(!step.effect.action||typeof step.effect.begin!=='function'||typeof step.effect.observe!=='function'))throw Error('Effect action, durable begin and observe callbacks required');
    }
    const started=clock(),work=normalizeWork(workSegments,started),gap=observedGap(previousRun,started,work),events=[],records=[],toolRecords=[],intervals=[],results=Object.create(null);
    activeClock={last:started,anomalies:[]};busy=true;let currentStep=null,status='running',checkpointCalls=0,checkpointMs=0,persistedIntervalIndex=0,reportAttempted=false;
    const timed=async(kind,phase,fn)=>{
      const start=clock();let outcome='returned';
      try{return await fn();}catch(error){outcome='failed';throw error;}
      finally{const end=clock();intervals.push({kind,phase,step_id:currentStep,started_at:iso(start),finished_at:iso(end),elapsed_seconds:end>=start?(end-start)/1000:null,status:outcome});}
    };
    const checkpoint=async(event,extra={})=>{
      // Carry completed intervals on the next existing checkpoint; never add a logging call.
      const record={event,stage,step_id:currentStep,at:iso(clock()),...extra,completed_timing_intervals:intervals.slice(persistedIntervalIndex)};persistedIntervalIndex=intervals.length;events.push(record);
      const hookStarted=clock();checkpointCalls++;
      let hookStatus='returned';
      try{await onCheckpoint(record);}catch(error){hookStatus='failed';throw error;}
      finally{
        const end=clock();checkpointMs+=Math.max(0,end-hookStarted);
        const span={kind:'checkpoint',phase:event,step_id:currentStep,started_at:iso(hookStarted),finished_at:iso(end),elapsed_seconds:end>=hookStarted?(end-hookStarted)/1000:null,status:hookStatus};
        intervals.push(span);record.checkpoint_timing=span;
      }
      assertOpen();return record;
    };
    const onToolRecord=async record=>{
      const key=record.name+'|'+record.started_at;const index=toolRecords.findIndex(r=>r.name+'|'+r.started_at===key);
      if(index<0)toolRecords.push({...record});else toolRecords[index]={...record};
      await checkpoint('tool_finished',{tool:record});
    };
    const invoke=async(name,args)=>{assertOpen();return timed('tool_call',name,()=>call(name,args));};
    const runner=helpers?.createCheckedRunner?helpers.createCheckedRunner(invoke,{now,onRecord:onToolRecord}):fallbackRunner(invoke,onToolRecord);
    const report=()=>{
      const end=clock(),wall=Math.max(0,end-started),tool=unionMs(toolRecords,started,end);
      const valid=activeClock.anomalies.length===0,segments=valid?partition(intervals,started,end):[],segmentMs={tool_call:0,checkpoint:0,step_callback:0,executor_control:0};
      for(const segment of segments)segmentMs[segment.kind]+=Date.parse(segment.finished_at)-Date.parse(segment.started_at);
      const segmentSeconds=valid?Object.fromEntries(Object.entries(segmentMs).map(([kind,ms])=>[kind,ms/1000])):null;
      previousRun={stage,end};
      return {stage,mode,status,started_at:iso(started),finished_at:iso(end),steps:records,results,events,metrics:{elapsed_seconds:wall/1000,tool_envelope_seconds:tool/1000,unclassified_outside_tool_seconds:Math.max(0,wall-tool)/1000,confirmed_wait_seconds:null,tool_call_count:toolRecords.length,checkpoint_call_count:checkpointCalls,checkpoint_seconds:checkpointMs/1000,segment_seconds:segmentSeconds,observed_inter_run_gap_seconds:gap?.elapsed_seconds??null,unclassified_inter_run_gap_seconds:gap?.unclassified_seconds??null},tool_records:toolRecords,timing:{clock_status:valid?'monotonic':'rollback_observed',clock_anomalies:activeClock.anomalies,intervals,segments,inter_run_gap:gap,work_segments:work}};
    };
    const finish=async()=>{
      const value=report();if(onReport===null)return value;
      if(reportAttempted)throw Error('Final report persistence was already attempted');reportAttempted=true;
      const before=clock(),saved=await onReport(value),end=clock();assertOpen();
      value.delivery={status:'persisted',evidence_ref:typeof saved?.path==='string'?saved.path:null,started_at:iso(before),finished_at:iso(end),elapsed_seconds:Math.max(0,end-before)/1000,total_elapsed_seconds:Math.max(0,end-started)/1000};previousRun={stage,end};return value;
    };
    try{
      await checkpoint('stage_started',{mode,inter_run_gap:gap,work_segments:work});
      for(const step of steps){
        assertOpen();currentStep=step.id;const start=clock();let record={id:step.id,started_at:iso(start),finished_at:null,status:'running',business_outcome:'unknown'};records.push(record);
        await checkpoint('step_started',{effect_action:step.effect?.action??null});
        if(step.effect&&mode==='validate'){
          record.status='skipped_effect';record.finished_at=iso(clock());status='validated';await checkpoint('effect_barrier',{action:step.effect.action});break;
        }
        const state=(resume&&Object.hasOwn(resume,step.id)?resume[step.id]:null)??step.effect?.state??null;let intent=null,value,reconciled=false;
        if(step.effect){
          const effect=step.effect;
          if(state?.status==='verified'){
            if(typeof state.evidence_ref!=='string'||!state.evidence_ref||typeof state.intent_id!=='string'||!state.intent_id)throw Error('Verified resume requires durable intent and evidence reference');
            if(typeof effect.verifyResume!=='function')throw Error('Verified resume requires durable verifyResume callback');
            const proof=await timed('step_callback','effect_verify_resume',()=>effect.verifyResume(state,{context,step}));assertOpen();if(runner.blocked)throw Error(runner.blocked);
            if(!proof||proof.status!=='verified'||proof.action!==effect.action||typeof proof.source_key!=='string'||!/^(pdd|1688):\d{1,32}$/.test(proof.source_key)||proof.intent_id!==state.intent_id||proof.evidence_ref!==state.evidence_ref)throw Error('Verified resume durable proof mismatch');
            if(state.action!==undefined&&state.action!==proof.action||state.source_key!==undefined&&state.source_key!==proof.source_key||context.sourceKey!==undefined&&context.sourceKey!==proof.source_key||context.onlineId!==undefined&&context.onlineId!==proof.online_product_id)throw Error('Verified resume action/source/stable ID mismatch');
            record.status='already_verified';record.business_outcome='verified';record.finished_at=iso(clock());results[step.id]=proof;await checkpoint('step_finished',{status:record.status,business_outcome:'verified'});continue;
          }
          if(state&&state.status!=='not_started'){
            if(!['pending','submitting','unknown'].includes(state.status))throw Error('Effect state requires explicit review: '+state.status);
            if(typeof effect.reconcile!=='function')throw Error('Pending effect requires reconcile; original mutation will not run');
            reconciled=true;intent=state;record.reconciled=true;
            await checkpoint('effect_reconciling',{action:effect.action,intent_id:state.intent_id??null});
            value=await timed('step_callback','effect_reconcile',()=>effect.reconcile({runner,context,state,intent,step}));assertOpen();if(runner.blocked)throw Error(runner.blocked);
          }else{
            intent=await timed('step_callback','effect_begin',()=>effect.begin({context,step}));assertOpen();
            if(!intent||typeof intent!=='object'||typeof(intent.intent_id??intent.intent?.intent_id)!=='string'||!(intent.intent_id??intent.intent?.intent_id))throw Error('Durable begin must return persisted intent ID');
            await checkpoint('effect_intent_durable',{action:effect.action,intent_id:intent.intent_id??intent.intent.intent_id});
            value=await timed('step_callback','step_run',()=>step.run({runner,context,step,intent,mode}));assertOpen();if(runner.blocked)throw Error(runner.blocked);
          }
          if(step.check&&await timed('step_callback','step_check',()=>step.check(value,context))!==true)throw Error('Step check failed: '+step.id);
          const receipt=await timed('step_callback','effect_observe',()=>effect.observe(value,{context,step,intent,reconciled}));assertOpen();
          if(!receipt||!['verified','pending','submitted','submitting','unknown','failed'].includes(receipt.status))throw Error('Effect observe must return explicit receipt status');
          if(receipt.status==='verified'&&(typeof receipt.evidence_ref!=='string'||!receipt.evidence_ref))throw Error('Verified effect receipt requires evidence reference');
          results[step.id]=receipt;
          if(receipt.status!=='verified'){
            record.status=receipt.status==='failed'?'failed':'pending';record.finished_at=iso(clock());record.business_outcome=receipt.status==='failed'?'failed':'unknown';
            status=receipt.status==='failed'?'failed':'awaiting_reconciliation';await checkpoint('step_finished',{status:record.status,business_outcome:record.business_outcome});
            blocked=receipt.status==='failed'?'Confirmed effect failure requires review: '+effect.action:'Unresolved intent requires reconcile; no resubmission: '+effect.action;
            return await finish();
          }
          record.business_outcome='verified';record.status='verified';
        }else{
          value=await timed('step_callback','step_run',()=>step.run({runner,context,step,mode}));assertOpen();if(runner.blocked)throw Error(runner.blocked);
          if(step.check&&await timed('step_callback','step_check',()=>step.check(value,context))!==true)throw Error('Step check failed: '+step.id);
          results[step.id]=value;record.status='checked';
        }
        record.finished_at=iso(clock());record.elapsed_seconds=Math.max(0,clock()-start)/1000;
        await checkpoint('step_finished',{status:record.status,business_outcome:record.business_outcome});
      }
      currentStep=null;if(status==='running')status=mode==='validate'?'validated':'completed';await checkpoint('stage_finished',{status});return await finish();
    }catch(error){
      blocked??=message(error);status='failed';const last=records.at(-1);if(last&&last.status==='running'){last.status='failed';last.finished_at=iso(clock());last.error=message(error);}
      events.push({event:'stage_failed',stage,step_id:currentStep,at:iso(clock()),error:message(error)});
      const failure=error instanceof Error?error:new Error(message(error));failure.report=report();
      if(onReport!==null&&!reportAttempted){try{failure.report=await finish();}catch(persistError){failure.report_persistence_error=message(persistError);}}
      throw failure;
    }finally{busy=false;activeClock=null;}
  }};
  return api;
}

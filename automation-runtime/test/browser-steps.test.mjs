import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import vm from 'node:vm';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
const url=new URL('../src/browser-steps.mjs',import.meta.url);
const api=existsSync(url)?await import(url):{};
const h=api.createBrowserHelpers?.()??{};
const content=text=>({content:[{type:'text',text}]});
const value=data=>content('Script ran on page and returned:\n```json\n'+JSON.stringify(data)+'\n```');
const factory=name=>{assert.equal(typeof h[name],'function',`missing ${name}`);return h[name];};

test('browser helpers expose a reusable checked runner', async () => {
  const url=new URL('../src/browser-steps.mjs',import.meta.url);
  const api=existsSync(url)?await import(url):{};
  assert.equal(typeof api.createBrowserHelpers,'function','missing offline browser helper factory');
});

test('tool errors fail-stop before any dependent call and keep business outcome unknown',async()=>{
  for(const result of [{isError:true},content('Error: invalid uid'),content('Script failed\nWall time 0.1'),{ok:false},{exit_code:1},content('{"ok":false}'),value({ok:false})]){
    let calls=0,t=0;const records=[];
    const r=factory('createCheckedRunner')(async()=>{calls++;t+=7;return result;},{now:()=>t,onRecord:x=>records.push(x)});
    await assert.rejects(r.step('click',{}));
    await assert.rejects(r.step('save',{}),/blocked/i);
    assert.equal(calls,1);assert.equal(records[0].tool_elapsed_ms,7);assert.equal(records[0].business_outcome,'unknown');
  }
});
test('MCP isError retains the navigation failure in the throw and record before blocking later actions',async()=>{
  const message='Error: Navigation timeout of 10000 ms exceeded';
  let calls=0,expectedFeedbackCalls=0;const records=[];
  const r=factory('createCheckedRunner')(async()=>{calls++;return {isError:true,...content(message)};},{onRecord:x=>records.push(x)});
  await assert.rejects(r.step('new_page',{}, {expect:()=>{expectedFeedbackCalls++;return true;}}),{message});
  assert.equal(records[0].error,message);assert.equal(records[0].status,'failed');
  assert.equal(records[0].business_outcome,'unknown');
  await assert.rejects(r.step('publish',{}),/Runner blocked: Error: Navigation timeout/);
  assert.equal(calls,1);assert.equal(expectedFeedbackCalls,0);
});
test('tool diagnostics prefer error text, stay bounded and never inspect response headers',async()=>{
  const response={isError:true,error:{message:'less useful fallback'},...content('Error: Navigation timeout '+ 'x'.repeat(400))};
  Object.defineProperty(response,'headers',{enumerable:true,get(){throw Error('headers must not be read');}});
  const r=factory('createCheckedRunner')(async()=>response);
  await assert.rejects(r.step('new_page',{}),error=>{
    assert.match(error.message,/^Error: Navigation timeout /);
    assert.equal(error.message.length,250);return true;
  });
  assert.equal(r.records[0].error.length,250);
  assert.doesNotMatch(r.records[0].error,/fallback|headers/);
});
test('structured tool errors preserve one reason or message without serializing other response data',async()=>{
  for(const response of [{ok:false,error:{reason:'Navigation rejected',message:'secondary detail'}},{isError:true,error:{message:'Navigation unavailable'}}]){
    response.headers={authorization:'not diagnostic text'};
    const r=factory('createCheckedRunner')(async()=>response);
    const expected=response.error.reason??response.error.message;
    await assert.rejects(r.step('new_page',{}),{message:expected});
    assert.equal(r.records[0].error,expected);
  }
});
test('incorrect expected feedback blocks the runner while successful tool calls never certify business success',async()=>{
  const r=factory('createCheckedRunner')(async()=>value({value:'old'}));
  await assert.rejects(r.step('read',{}, {expect:x=>h.toolValue(x).value==='new'}),/feedback/);
  await assert.rejects(r.step('save',{}),/blocked/i);
  const ok=h.createCheckedRunner(async()=>value({value:'new'}));
  await ok.step('read',{}, {expect:x=>h.toolValue(x).value==='new'});
  assert.equal(ok.records[0].status,'checked');assert.equal(ok.records[0].business_outcome,'unknown');
});
test('read errors and thrown tool failures block later calls',async()=>{
  const r=factory('createCheckedRunner')(async()=>{throw Error('transport gone');});
  await assert.rejects(r.step('read',{}),/transport gone/);await assert.rejects(r.step('click',{}),/blocked/i);
});
function evaluate(source,document,extra={}) {return vm.runInNewContext('('+source+')()',{document,Date,getComputedStyle:()=>({visibility:'visible'}),...extra});}
const el=(text='',extra={})=>({innerText:text,textContent:text,getBoundingClientRect:()=>({height:10}),...extra});
test('compact campaign read preserves IDs and requested fields without returning whole page or unbounded rows',()=>{
  const doc={querySelectorAll:s=>s==='main'?[el('商品ID：123\n'+'x'.repeat(50000))]:s==='tr,.virtual-table-tr'?[el('商品ID：123 '+ 'x'.repeat(50000))]:s==='#price'?[el('',{value:'29.63'})]:[]};
  const x=evaluate(factory('campaignReadScript')({onlineId:'123',fields:{price:'#price'},maxChars:700}),doc);
  assert.deepEqual([...x.ids],['123']);assert.equal(x.fields.price,'29.63');assert.ok(JSON.stringify(x).length<=700);assert.equal(x.truncated,true);
});
test('stable wait observes real field values, rejects timeout and refuses waits above ten seconds',async()=>{
  let clock=0;
  const doc={querySelectorAll:()=>[el('',{get value(){return clock>=200?'new':'old';}})]};
  const extra={Date:{now:()=>clock},setTimeout:(f,ms)=>{clock+=ms;f();}};
  const x=await evaluate(factory('stableReadScript')({selector:'#time',expected:'new',timeoutMs:600}),doc,extra);
  assert.equal(x.value,'new');assert.ok(x.wait_ms>=300);assert.ok(clock<=600);
  clock=0;await assert.rejects(evaluate(h.stableReadScript({selector:'#time',expected:'never',timeoutMs:300}),doc,extra),/timeout/i);
  assert.throws(()=>h.stableReadScript({selector:'#time',expected:'x',timeoutMs:10001}),/10000/);
});
test('normal input helper uses native setter and normal input/change/blur events',()=>{
  const events=[];class Input{set value(v){this.actual=v;}get value(){return this.actual;}}
  const input=Object.assign(new Input(),el('',{tagName:'INPUT',focus:()=>events.push('focus'),blur:()=>events.push('blur'),dispatchEvent:e=>events.push(e.type)}));
  const x=evaluate(factory('normalInputScript')({selector:'#title',value:'new'}),{querySelectorAll:()=>[input]},{HTMLInputElement:Input,HTMLTextAreaElement:class{},Event:class{constructor(type){this.type=type;}}});
  assert.equal(x.value,'new');assert.deepEqual(events,['focus','beforeinput','input','change','blur']);
});
const now='2026-11-10T04:00:00Z';
test('campaign plan keeps MY time plus two minutes, three days and six calendar months',()=>{
  const flash=factory('planCampaign')({kind:'flash',now});assert.equal(flash.start,'2026-11-10 12:02:00');assert.equal(flash.end,'2026-11-13 12:02:00');
  assert.deepEqual(flash.order,['set_dates','add_products','set_discount','pre_save_read']);
  assert.equal(h.planCampaign({kind:'discount',now:'2026-08-31T04:00:00Z'}).end,'2027-02-28 12:02:00');
  assert.throws(()=>h.planCampaign({kind:'flash',now:'bad'}));assert.throws(()=>h.planCampaign({kind:'other',now}));
});
test('date shifts use start then end to the right and end then start to the left; invalid current dates are rejected',()=>{
  const plan=factory('planCampaign');
  assert.deepEqual(plan({kind:'flash',now,currentDates:['2026-11-10 11:00:00','2026-11-13 11:00:00']}).date_order,['start','end']);
  assert.deepEqual(plan({kind:'flash',now,currentDates:['2026-11-10 13:00:00','2026-11-13 13:00:00']}).date_order,['end','start']);
  assert.throws(()=>plan({kind:'flash',now,currentDates:['2026-02-30 12:00:00','2026-03-02 12:00:00']}));
});
test('pre-save rejects empty/changed/extra IDs, stale times, wrong price, discount, renewal and dates',()=>{
  const plan=factory('planCampaign')({kind:'flash',now});
  const observed={ids:['123'],fields:{store:'Tiktok / 马来西亚 / AutoRide.-MY',start:plan.start,end:plan.end,discount:'49',price:'29.63'},auto_renew:true,errors:[],truncated:false};
  const check=(o=observed,time=now)=>h.preSaveCampaign({plan,observed:o,onlineId:'123',price:'29.63',now:time});
  assert.equal(check().ready_to_save,true);assert.equal(check().business_outcome,'unknown');
  for(const ids of [[],['124'],['123','124'],['123','123']])assert.throws(()=>check({...observed,ids}));
  for(const fields of [{...observed.fields,price:'29.62'},{...observed.fields,discount:'48'},{...observed.fields,start:'2026-11-10 12:03:00'}])assert.throws(()=>check({...observed,fields}));
  for(const patch of [{auto_renew:false},{auto_renew:null},{truncated:true},{errors:['platform error']}])assert.throws(()=>check({...observed,...patch}));
  assert.throws(()=>check(observed,'2026-11-10T04:01:31Z'));
  const discount=h.planCampaign({kind:'discount',now});
  assert.equal(h.preSaveCampaign({plan:discount,observed:{...observed,fields:{...observed.fields,start:discount.start,end:discount.end,discount:'48'}},onlineId:'123',price:'29.63',now}).ready_to_save,true);
});
test('pre-save rejects unknown or different full target-store field',()=>{
  const plan=h.planCampaign({kind:'flash',now});
  for(const store of [undefined,null,'AutoRide.-MY','Tiktok / 马来西亚 / Other-MY'])assert.throws(()=>h.preSaveCampaign({plan,observed:{ids:['123'],fields:{store,start:plan.start,end:plan.end,discount:'49',price:'29.63'},auto_renew:true,errors:[],truncated:false},onlineId:'123',price:'29.63',now}));
});
function snapshot(time='12:00:01',broken=false){
  const lines=[`uid=v StaticText "${time}"`];let n=0;
  for(const count of [24,60,60])for(let v=0;v<count;v++)lines.push(`uid=c${n++} StaticText "${String(v).padStart(2,'0')}"`);
  if(broken)lines[2]='uid=c1 StaticText "42"';lines.push('uid=confirm button "确定"');return content(lines.join('\n'));
}
test('time adapter accepts observed provider text nodes without StaticText',async()=>{
  const clicks=[];const r=h.createCheckedRunner(async(name,args)=>{
    if(name.endsWith('take_snapshot'))return content(snapshot().content[0].text.replaceAll(' StaticText ', ' '));
    if(name.endsWith('evaluate_script'))return value({ok:true,value:args.function.includes('12:00:02')?'12:00:02':args.function.includes('"expected":true')});
    clicks.push(args.uid);return content('clicked');
  });
  await h.setObservedTime(r,{pageId:1,outerUid:'fresh',desired:'12:00:02'});assert.deepEqual(clicks,['fresh','c86','confirm']);
});
for(const [name,transform] of [
  ['duplicate viewer',s=>'uid=extra "12:00:01"\n'+s],
  ['duplicate option UID',s=>s.replace('uid=c1 StaticText', 'uid=c0 StaticText')],
  ['wrong option role',s=>s.replace('uid=c86 StaticText', 'uid=c86 button')],
  ['extra option',s=>s.replace('uid=confirm button', 'uid=extra StaticText "00"\nuid=confirm button')]
])test('time adapter rejects '+name+' before any option or confirmation click',async()=>{
  const clicks=[];const r=h.createCheckedRunner(async(name,args)=>{
    if(name.endsWith('take_snapshot'))return content(transform(snapshot().content[0].text));
    if(name.endsWith('evaluate_script'))return value({ok:true,value:args.function.includes('12:00:02')?'12:00:02':args.function.includes('"expected":true')});
    clicks.push(args.uid);return content('clicked');
  });
  await assert.rejects(h.setObservedTime(r,{pageId:1,outerUid:'fresh',desired:'12:00:02'}),/viewer|sequence|ambiguous|unique/i);
  assert.deepEqual(clicks,['fresh']);await assert.rejects(r.step('save',{}),/blocked/i);
});
test('time adapter validates fresh option groups, changes only required component, waits exact value and closes normally',async()=>{
  const calls=[];
  const r=factory('createCheckedRunner')(async(name,args)=>{calls.push([name,args]);if(name.endsWith('take_snapshot'))return snapshot();if(name.endsWith('evaluate_script'))return value({ok:true,value:args.function.includes('12:00:02')?'12:00:02':args.function.includes('"expected":true')});return content('Successfully clicked');});
  await h.setObservedTime(r,{pageId:1,outerUid:'fresh',desired:'12:00:02',componentOrder:['hour','minute','second']});
  assert.deepEqual(calls.filter(x=>x[0].endsWith('click')).map(x=>x[1].uid),['fresh','c86','confirm']);
  assert.equal(calls.filter(x=>x[0].endsWith('take_snapshot')).length,2);
});
test('range date popup closes by one optional observed outside click after confirmation',async()=>{
  const clicks=[];let open=false;
  const r=h.createCheckedRunner(async(name,args)=>{
    if(name.endsWith('take_snapshot'))return snapshot();
    if(name.endsWith('click')){clicks.push(args.uid);if(args.uid==='fresh')open=true;if(args.uid==='outside-title')open=false;return content('clicked');}
    if(args.function.includes('"property":"innerText"'))return value({ok:true,value:'12:00:02'});
    if(args.function.includes('"expected":false')&&open)return content('Error: Field wait timeout: time viewer still open');
    return value({ok:true,value:open});
  });
  await h.setObservedTime(r,{pageId:1,outerUid:'fresh',desired:'12:00:02',closeUid:'outside-title'});
  assert.deepEqual(clicks,['fresh','c86','confirm','outside-title']);
});
test('range popup remaining open without closeUid fails-stop without retrying confirmation',async()=>{
  const clicks=[];
  const r=h.createCheckedRunner(async(name,args)=>{
    if(name.endsWith('take_snapshot'))return snapshot();
    if(name.endsWith('click')){clicks.push(args.uid);return content('clicked');}
    if(args.function.includes('"property":"innerText"'))return value({ok:true,value:'12:00:02'});
    if(args.function.includes('"expected":false'))return content('Error: Field wait timeout: time viewer still open');
    return value({ok:true,value:true});
  });
  await assert.rejects(h.setObservedTime(r,{pageId:1,outerUid:'fresh',desired:'12:00:02'}),/still open/);
  await assert.rejects(r.step('save',{}),/blocked/i);
  assert.deepEqual(clicks,['fresh','c86','confirm']);
});
test('invalid closeUid is rejected before opening a time control',async()=>{
  let calls=0;const r=h.createCheckedRunner(async()=>{calls++;return content('clicked');});
  for(const closeUid of [null,'','   ',1,{},[]])await assert.rejects(h.setObservedTime(r,{pageId:1,outerUid:'fresh',desired:'12:00:02',closeUid}),/closeUid/);
  assert.equal(calls,0);
});
test('malformed time snapshot or failed opening blocks before any option/confirm click',async()=>{
  let clicks=0;const r=factory('createCheckedRunner')(async(name)=>name.endsWith('take_snapshot')?snapshot('12:00:01',true):name.endsWith('evaluate_script')?value({ok:true,value:true}):(clicks++,content('clicked')));
  await assert.rejects(h.setObservedTime(r,{pageId:1,outerUid:'fresh',desired:'12:00:02'}),/sequence/);
  await assert.rejects(r.step('click',{}),/blocked/i);assert.equal(clicks,1);
});
test('component click order never changes fixed hour-minute-second option column offsets',async()=>{
  const clicks=[];let reads=0;const r=h.createCheckedRunner(async(name,args)=>{
    if(name.endsWith('take_snapshot'))return snapshot();
    if(name.endsWith('evaluate_script'))return value({ok:true,value:[true,'13:02:03',false][reads++]});
    clicks.push(args.uid);return content('clicked');
  });
  await h.setObservedTime(r,{pageId:1,outerUid:'fresh',desired:'13:02:03',componentOrder:['second','minute','hour']});
  assert.deepEqual(clicks,['fresh','c87','c26','c13','confirm']);
});
test('invalid desired time is rejected before opening any control',async()=>{
  let calls=0;const r=h.createCheckedRunner(async()=>{calls++;return content('clicked');});
  await assert.rejects(h.setObservedTime(r,{pageId:1,outerUid:'fresh',desired:'25:00:00'}));
  assert.equal(calls,0);
});
test('each step retains its own timing record even at the same clock tick',async()=>{
  let n=0;const r=h.createCheckedRunner(async()=>++n===1?{}:{ok:false},{now:()=>0});
  await r.step('read',{});await assert.rejects(r.step('read',{}));
  assert.equal(r.records.length,2);assert.deepEqual(r.records.map(x=>x.status),['checked','failed']);
});
test('concurrent step rejection latches the runner and blocks the first result and later save',async()=>{
  let release,calls=0;const pending=new Promise(r=>release=r),r=h.createCheckedRunner(async()=>{calls++;return pending;});
  const first=r.step('read',{});await assert.rejects(r.step('click',{}),/Concurrent/);
  release({});await assert.rejects(first,/blocked/i);await assert.rejects(r.step('save',{}),/blocked/i);
  assert.equal(calls,1);assert.equal(r.records[0].business_outcome,'unknown');
});
test('CLI emit is complete self-contained source reusable in functions.exec without Node imports',()=>{
  const source=execFileSync(process.execPath,[fileURLToPath(new URL('../bin/browser-steps.mjs',import.meta.url)),'emit'],{encoding:'utf8'});
  const api=vm.runInNewContext(source);assert.equal(typeof api.createCheckedRunner,'function');assert.equal(api.planCampaign({kind:'flash',now}).start,'2026-11-10 12:02:00');
});

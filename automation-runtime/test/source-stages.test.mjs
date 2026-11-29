import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {existsSync} from 'node:fs';
import {createBrowserHelpers} from '../src/browser-steps.mjs';
import {createStageExecutor} from '../src/stage-executor.mjs';
const url=new URL('../src/source-stages.mjs',import.meta.url),api=existsSync(url)?await import(url):{};
const h=createBrowserHelpers();
const value=x=>({content:[{type:'text',text:'```json\n'+JSON.stringify(x)+'\n```'}]});
const visible=e=>Object.assign(e,{getBoundingClientRect:()=>({height:10})});
function harness({sourceUrl='https://mobile.yangkeduo.com/goods.html?goods_id=611347738122',existing=[],after=null,draftRows=[],filter=null,claimDialog=null,collectText='采集此商品',pluginTasks=[],pluginWarning=null,
 searchPrice, recoveredPrice=searchPrice, fromSearch=false, pageText='', searchCard=false, searchCardDelay=0}={}) {
 if(searchCard)sourceUrl+='&_oak_gallery='+encodeURIComponent('https://img.pddpic.com/test/sponge.jpeg');
 const events=[];let rows=existing,drafts=draftRows,collects=0,clock=0,sourceLocation=sourceUrl,currentPrice=searchPrice,searchOpenedAt=0;
 const searchEntry={key:'search',index:0,url:'https://mobile.yangkeduo.com/search_result.html?search_key=test'};
 const productEntry={key:'product',index:1,url:sourceUrl};
 const collect=visible({innerText:collectText,disabled:false,click(){collects++;events.push('collect');rows=after??rows;}});
 const clear=visible({innerText:'清除缓存',disabled:false,click(){events.push('clear-cache');currentPrice=recoveredPrice;}});
 const thumbnail=visible({currentSrc:'https://img.pddpic.com/test/sponge.jpeg?image',click(){events.push('open-search-result');sourceLocation=sourceUrl;}});
 const card=visible({querySelector:()=>thumbnail});
 const sourceDoc={title:'拼多多',body:{innerText:pageText},querySelectorAll:s=>s==='#collect'?[collect]:s==='#cache'?[clear]:
  s==='[data-uniqid]'&&searchCard&&clock-searchOpenedAt>=searchCardDelay?[card]:
  s==='button, [role="button"]'&&currentPrice?[visible({innerText:currentPrice})]:
  s==='.ant-modal-confirm-warning .ant-modal-confirm-content'&&collects&&pluginWarning?[visible({innerText:pluginWarning})]:[]};
 const erpDoc={querySelectorAll:s=>s==='tr'?rows:s==='#success'&&filter?[filter]:s==='.t-dialog'&&claimDialog?[claimDialog]:[]};
 const draftDoc={querySelectorAll:s=>s==='tr'?drafts:[]};
 const call=async(name,args)=>{events.push(name);if(name.endsWith('navigate_page')){assert.equal(args.pageId,1);events.push(args.type);sourceLocation=args.type==='back'?searchEntry.url:sourceUrl;if(args.type==='back')searchOpenedAt=clock;return value({});}if(name.endsWith('evaluate_script'))return value(await vm.runInNewContext('('+args.function+')()',{document:args.pageId===1?sourceDoc:args.pageId===3?draftDoc:erpDoc,location:{href:args.pageId===1?sourceLocation:args.pageId===3?'https://www.huodingdong.com/member/product/tiktok/publish':'https://www.huodingdong.com/member/product/collect'},URL,navigation:{currentEntry:sourceLocation===searchEntry.url?searchEntry:productEntry,entries:()=>fromSearch?[searchEntry,productEntry]:[productEntry]},localStorage:{getItem:()=>JSON.stringify(pluginTasks)},getComputedStyle:()=>({visibility:'visible'}),Date:class extends Date{constructor(...a){super(...(a.length?a:[clock]));}static now(){return clock;}},setTimeout:(f,ms)=>{clock+=ms;f();}}));return value({});};
 const executor=createStageExecutor({call,helpers:h});
 const controls={fillFields:async()=>{events.push('fill');},clickText:async()=>{events.push('query');}};
 assert.equal(typeof api.createSourceStages,'function','missing source stage factory');
 const stages=api.createSourceStages({helpers:h,controls,executor});
 const runner=h.createCheckedRunner(call);
 return {stages,runner,controls,events,setRows(next){rows=next;},setDraftRows(next){drafts=next;},get collects(){return collects;}};
}
function row({id='611347738122',urlId=id,status='',selected=false}={}) {
 const href='https://mobile.yangkeduo.com/goods.html?goods_id='+urlId;
 const anchor={href,innerText:'拼多多',getAttribute:()=>href};
 return visible({innerText:'洗车毛巾\n货源ID：'+id+'\n货源：\n拼多多\nCNY13.80\n采集时间：2026-11-10 13:32:49\n'+status,querySelectorAll:s=>s==='a'?[anchor]:s==='input[type="checkbox"]'?[{checked:selected,value:'1151537739151028224'}]:[],querySelector:s=>s==='input[type="checkbox"]'?{checked:selected,value:'1151537739151028224'}:null});
}
const queryBarrier={capture:async()=>({watermark:1}),wait:async()=>({completed:true,render_verified:true,evidence_ref:'/query-proof'})};
const base={sourcePageId:1,erpPageId:2,sourceKey:'pdd:611347738122',collectionControl:{selector:'#collect'},searchFields:[],queryText:'查询',rowSelector:'tr',queryBarrier};
const priceRecovery = { cacheControl: { selector: '#cache' }, deferCacheCleanup: true, canClearCache: () => true,
 effect: { begin: async () => ({ intent_id: 'test' }), observe: async () => ({ status: 'verified', evidence_ref: '/receipt' }) } };

test('recovers a stale search-origin price once in the original tab before collecting',async()=>{
 const x=harness({fromSearch:true,searchCard:true,searchCardDelay:250,searchPrice:'大促价 ¥ 2?.??',
  recoveredPrice:'首件 ¥ 28.00',after:[row({status:'采集成功'})]});
 const out=await x.stages.runCollection({...base,...priceRecovery});
 assert.equal(out.preflight_report.results.restore_search_price.status,'restored');
 assert.deepEqual(x.events.filter(e=>['back','clear-cache','forward','open-search-result','collect'].includes(e)),
  ['back','clear-cache','open-search-result','collect']);
});

test('native intake skips a bare detail URL and an App-only or delisted source before collecting',async()=>{
 const cases=[
  {options:{fromSearch:false},error:/原搜索/},
  {options:{fromSearch:true,pageText:'前往APP查看价格'},error:/App/},
  {options:{fromSearch:true,pageText:'商品已下架'},error:/已下架/}
 ];
 for(const {options,error} of cases){
  const x=harness({...options,searchPrice:'大促价 ¥ 2?.??'});
  await assert.rejects(x.stages.runCollection({...base,...priceRecovery,requireSearchOrigin:true}),error);
  assert.equal(x.collects,0);
  assert.ok(!x.events.includes('clear-cache'));
 }
});

test('leaves app-only prices and products without search history outside cache recovery',async()=>{
 for(const options of [{fromSearch:true,pageText:'前往APP查看价格'},{fromSearch:false}]){
  const x=harness({...options,searchPrice:'大促价 ¥ 2?.??',after:[row({status:'采集成功'})]});
  await x.stages.runCollection({...base,...priceRecovery});
  assert.ok(!x.events.includes('back'));
  assert.ok(!x.events.includes('clear-cache'));
 }
});

test('preserves pending collection work and does not submit a still-masked price',async()=>{
 const cases=[
  {options:{}, override:{}, error:/价格仍未显示/, visits:['back','clear-cache','forward','reload']},
  {options:{pluginTasks:[{status:0}]},override:{},error:/插件仍有待处理任务/,visits:['back','forward']},
  {options:{},override:{canClearCache:()=>false},error:/待对账/,visits:[]}
 ];
 for(const {options,override,error,visits} of cases){
  const x=harness({...options,fromSearch:true,searchPrice:'大促价 ¥ 2?.??'});
  await assert.rejects(x.stages.runCollection({...base,...priceRecovery,...override}),error);
  assert.deepEqual(x.events.filter(e=>['back','clear-cache','forward','reload','collect'].includes(e)),visits);
 }
});

test('price validation mode makes no cache changes',async()=>{
 const x=harness({fromSearch:true,searchPrice:'大促价 ¥ 2?.??'});
 const out=await x.stages.runCollection({...base,...priceRecovery,mode:'validate'});
 assert.equal(out.status,'validated');
 assert.ok(!x.events.includes('back'));
 assert.ok(!x.events.includes('clear-cache'));
});
test('records an explicit native PDD restriction once and skips repeated ERP polling',async()=>{
 const reason='您的账号已触发PDD反爬机制，无法采集该商品信息。';
 const x=harness({pluginWarning:reason});
 let observed;
 const result=await x.stages.runCollection({...base,queryAttempts:4,queryIntervalMs:0,cacheControl:{selector:'#cache'},effect:{
  begin:async()=>({intent_id:'test'}),observe:async v=>{observed=v;return {status:v.status,evidence_ref:'/receipt'};}
 }});
 assert.equal(result.status,'failed');
 assert.equal(observed.status,'failed');
 assert.equal(observed.data.reason,reason);
 assert.equal(x.collects,1);
 assert.equal(x.events.filter(event=>event==='query').length,1);
 assert.ok(!x.events.includes('clear-cache'));
});
test('clears the plugin cache once after the durable receipt and preserves pending tasks',async()=>{
 for(const [status,pluginTasks,shouldClear] of [['verified',[],true],['unknown',[],false],['verified',[{status:0}],false]]){
  const x=harness({after:[row({status:'采集成功'})],pluginTasks});
  await x.stages.runCollection({...base,cacheControl:{selector:'#cache'},effect:{
   begin:async()=>({intent_id:'test'}),observe:async()=>{x.events.push('receipt');return {status,evidence_ref:'/receipt'};}
  }});
  assert.equal(x.events.filter(event=>event==='clear-cache').length,Number(shouldClear));
  if(shouldClear)assert.ok(x.events.indexOf('receipt')<x.events.indexOf('clear-cache'));
 }
});
test('normal source query uses the existing observed batch-input adapter before its fresh-query barrier',async()=>{
 const x=harness();x.controls.fillFieldsObserved=async(_runner,o)=>{assert.equal(o.fields[0].value,'611347738122');x.events.push('observed-fill');};
 await x.stages.runCollection({...base,searchFields:[{uid:'current',selector:'#source',value:'611347738122'}],mode:'validate'});
 assert.ok(x.events.includes('observed-fill'));assert.ok(!x.events.includes('fill'));assert.ok(x.events.indexOf('observed-fill')<x.events.indexOf('query'));assert.equal(x.collects,0);
});
test('shared extension button class cannot authorize clear-cache or disable controls as collection',async()=>{for(const collectText of ['清除缓存','停用插件']){const x=harness({collectText});await assert.rejects(x.stages.runCollection({...base,mode:'validate'}),/collection.*text|采集此商品/i);assert.equal(x.collects,0);}});
test('ERP query requires an explicit fresh-query barrier before any source mutation',async()=>{
 const x=harness();let begins=0;
 await assert.rejects(x.stages.runCollection({...base,queryBarrier:undefined,effect:{begin:async()=>{begins++;return {intent_id:'one'};},observe:async()=>({status:'verified',evidence_ref:'/proof'})}}),/query.*barrier/i);
 assert.equal(begins,0);assert.equal(x.collects,0);
});
test('cached empty table cannot authorize collection before the current query completes',async()=>{
 const x=harness();let begins=0;
 const queryBarrier={capture:async(_r,{pageId,phase})=>{x.events.push('capture:'+phase);return {watermark:10,pageId};},wait:async(_r,{pageId,phase,before})=>{assert.equal(before.watermark,10);assert.equal(pageId,2);assert.ok(x.events.indexOf('capture:'+phase)<x.events.indexOf('query'));x.events.push('wait:'+phase);x.setRows([row()]);return {completed:true,render_verified:true,evidence_ref:'/fresh-query'};}};
 const out=await x.stages.runCollection({...base,queryBarrier,effect:{begin:async()=>{begins++;throw Error('must not submit');},observe:async()=>{throw Error('must not observe');}}});
 assert.equal(out.existing,true);assert.equal(out.collection.status,'unknown');assert.equal(begins,0);assert.equal(x.collects,0);
});
test('incomplete query barrier cannot become absence evidence or begin collection',async()=>{
 const x=harness();let begins=0;const queryBarrier={capture:async()=>({watermark:1}),wait:async()=>({completed:false})};
 await assert.rejects(x.stages.runCollection({...base,queryBarrier,effect:{begin:async()=>{begins++;return {intent_id:'one'};},observe:async()=>({status:'verified',evidence_ref:'/proof'})}}),/query.*complet/i);
 assert.equal(begins,0);assert.equal(x.collects,0);
});
test('HTTP query completion without verified rendered filter/table cannot authorize collection',async()=>{
 const x=harness();let begins=0;const queryBarrier={capture:async()=>({watermark:1}),wait:async()=>({completed:true,render_verified:false})};
 await assert.rejects(x.stages.runCollection({...base,queryBarrier,effect:{begin:async()=>{begins++;return {intent_id:'one'};},observe:async()=>({status:'verified',evidence_ref:'/proof'})}}),/render/i);assert.equal(begins,0);assert.equal(x.collects,0);
});
test('atomic query click is used once and its render proof is passed unchanged to wait',async()=>{
 const x=harness();const before={capture_id:'capture-1',watermark:10},clickProof={clicked:true,render_verified:true,loading_cycle_observed:true,capture_id:'capture-1'};let clicks=0;
 const queryBarrier={capture:async()=>before,click:async(_r,args)=>{assert.equal(args.before,before);assert.equal(args.sourceKey,base.sourceKey);assert.equal(args.phase,'collection_preflight');clicks++;return clickProof;},wait:async(_r,args)=>{assert.equal(args.before,before);assert.equal(args.clickProof,clickProof);return {completed:true,render_verified:true};}};
 const out=await x.stages.runCollection({...base,mode:'validate',queryBarrier});assert.equal(out.status,'validated');assert.equal(clicks,1);assert.equal(x.events.includes('query'),false);
});
test('collection checks again after an empty read and emits a stable record receipt without a second click',async()=>{
 const x=harness();let checks=0;
 const barrier={...queryBarrier,wait:async(_runner,{phase})=>{
  if(phase==='collection_verify'&&++checks===2)x.setRows([row({status:'采集成功'})]);
  return {completed:true,render_verified:true,request_id:101+checks};
 }};
 const report=await x.stages.runCollection({...base,queryBarrier:barrier,queryAttempts:2,queryIntervalMs:0,
  effect:{begin:async()=>({intent_id:'one'}),observe:async value=>{
   assert.equal(value.actual_proof.evidence_type,'stable_id_terminal_readback');
   assert.equal(value.actual_proof.query.request_id,103);
   assert.equal(value.data.record_id,'1151537739151028224');
   assert.equal(value.data.source_product_id,'611347738122');
   return {status:'verified',evidence_ref:'/collection-proof'};
  }}
 });
 assert.equal(report.status,'completed');
 assert.equal(checks,2);
 assert.equal(x.collects,1);
});
test('collection can reconcile the original click without a source tab or a new submission',async()=>{
 const x=harness({existing:[row({status:'采集成功'})]});
 const report=await x.stages.runCollection({...base,sourcePageId:null,
  resume:{submit_and_verify:{status:'unknown',intent_id:'original'}},
  effect:{begin:async()=>assert.fail('reconciliation cannot begin again'),observe:async(value,{intent})=>{
   assert.equal(intent.intent_id,'original');
   assert.equal(value.data.record_id,'1151537739151028224');
   return {status:'verified',evidence_ref:'/collection-proof'};
  }}
 });
 assert.equal(report.status,'completed');
 assert.equal(x.collects,0);
});
test('post-ingestion query also captures a new watermark and incomplete response stays unresolved',async()=>{
 const x=harness({after:[row({status:'采集成功'})]});let begins=0,observes=0;const phases=[];
 const queryBarrier={capture:async(_r,{phase})=>{phases.push('capture:'+phase);return {watermark:phases.length};},wait:async(_r,{phase})=>{phases.push('wait:'+phase);return {completed:phase==='collection_preflight',render_verified:true};}};
 await assert.rejects(x.stages.runCollection({...base,queryBarrier,effect:{begin:async()=>{begins++;return {intent_id:'one'};},observe:async()=>{observes++;return {status:'verified',evidence_ref:'/proof'};}}}),/query.*complet/i);
 assert.deepEqual(phases,['capture:collection_preflight','wait:collection_preflight','capture:collection_verify','wait:collection_verify']);assert.equal(begins,1);assert.equal(x.collects,1);assert.equal(observes,0);
});
test('source factory is serializable and reads only exact PDD canonical identity',async()=>{
 const x=harness();const out=await x.stages.readSourceIdentity(x.runner,{pageId:1,sourceKey:base.sourceKey,collectionControl:base.collectionControl});
 assert.equal(out.source_key,base.sourceKey);assert.equal(out.canonical_url,'https://mobile.yangkeduo.com/goods.html?goods_id=611347738122');
 const serialized=vm.runInNewContext('('+api.createSourceStages.toString()+')({helpers:h,controls:{},executor:{}})',{h});assert.equal(typeof serialized.readErpExactRow,'function');
});
test('wrong page source and non-PDD hosts stop before collection',async()=>{
 for(const sourceUrl of ['https://mobile.yangkeduo.com/goods.html?goods_id=611347738123','https://example.com/goods.html?goods_id=611347738122','https://detail.1688.com/offer/611347738122.html']){
  const x=harness({sourceUrl});await assert.rejects(x.stages.runCollection({...base,mode:'validate'}),/identity|PDD|source/i);assert.equal(x.collects,0);
 }
});
test('timestamp and absence of failure do not certify collection success',async()=>{
 const x=harness({existing:[row()]});const out=await x.stages.readErpExactRow(x.runner,{pageId:2,sourceKey:base.sourceKey});
 assert.equal(out.exists,true);assert.equal(out.status,'unknown');
});
const virtualRoot={getBoundingClientRect:()=>({top:532,bottom:833,left:0,right:800,height:301,width:800})};
function virtualRow(item,{top=600,bottom=720,left=0,right=800}={}){item.closest=s=>s==='.virtual-table-container'?virtualRoot:null;item.getBoundingClientRect=()=>({top,bottom,left,right,height:bottom-top,width:right-left});return item;}
test('parked recycle rows with nonzero height are not current ERP records',async()=>{
 const parked=virtualRow(row({status:'采集成功'}),{top:-9420,bottom:-9300});const x=harness({existing:[parked]});
 const out=await x.stages.readErpExactRow(x.runner,{pageId:2,sourceKey:base.sourceKey});assert.equal(out.exists,false);assert.equal(out.status,'not_found');
});
test('virtual rows require intersection but ordinary table rows keep normal visibility rules',async()=>{
 for(const entry of [virtualRow(row({status:'采集成功'}),{top:800,bottom:920}),Object.assign(row({status:'采集成功'}),{getBoundingClientRect:()=>({top:-9420,bottom:-9300,height:120})})]){
  const x=harness({existing:[entry]});assert.equal((await x.stages.readErpExactRow(x.runner,{pageId:2,sourceKey:base.sourceKey})).status,'verified');
 }
});
test('exact ID and source URL must both match; numeric prefixes never qualify',async()=>{
 const x=harness({existing:[row({id:'6113477381229'}),row({urlId:'611347738123'})]});const out=await x.stages.readErpExactRow(x.runner,{pageId:2,sourceKey:base.sourceKey});assert.equal(out.status,'identity_conflict');
});
test('explicit success or observed active success filter verifies exact collection row',async()=>{
 const a=harness({existing:[row({status:'采集成功'})]});assert.equal((await a.stages.readErpExactRow(a.runner,{pageId:2,sourceKey:base.sourceKey})).status,'verified');
 const b=harness({existing:[row()],filter:visible({checked:true})});assert.equal((await b.stages.readErpExactRow(b.runner,{pageId:2,sourceKey:base.sourceKey,successFilter:{selector:'#success',property:'checked',expected:true}})).status,'verified');
 const c=harness({existing:[row()],filter:visible({checked:false})});assert.equal((await c.stages.readErpExactRow(c.runner,{pageId:2,sourceKey:base.sourceKey,successFilter:{selector:'#success',property:'checked',expected:true}})).status,'unknown');
});
test('any existing unknown or successful row prevents a new durable submission',async()=>{
 for(const status of ['', '采集中','采集成功']){const x=harness({existing:[row({status})]});let begins=0;const out=await x.stages.runCollection({...base,effect:{begin:async()=>{begins++;return {intent_id:'one'};},observe:async()=>{throw Error('must not observe');}}});assert.equal(out.existing,true);assert.equal(begins,0);assert.equal(x.collects,0);}
});
test('excluded historical pending source never submits even when ERP row is absent',async()=>{
 const x=harness();await assert.rejects(x.stages.runCollection({...base,excludedSourceKeys:[base.sourceKey],effect:{begin:async()=>({intent_id:'one'}),observe:async()=>({status:'verified',evidence_ref:'/proof'})}}),/excluded|pending/i);assert.equal(x.collects,0);
});
test('new collection begins durably once and requires exact final business success',async()=>{
 const x=harness({after:[row({status:'采集成功'})]});let begins=0,observes=0;
 const out=await x.stages.runCollection({...base,effect:{begin:async()=>{begins++;x.events.push('begin');return {intent_id:'one'};},observe:async proof=>{observes++;assert.equal(proof.status,'verified');return {status:'verified',evidence_ref:'/proof'};}}});
 assert.equal(out.status,'completed');assert.equal(begins,1);assert.equal(observes,1);assert.equal(x.collects,1);assert.ok(x.events.indexOf('begin')<x.events.indexOf('collect'));assert.ok(out.metrics.elapsed_seconds>=0);
});
test('unresolved collection returns pending and cannot fall through to another collection',async()=>{
 const x=harness({after:[row()]});const out=await x.stages.runCollection({...base,timeoutMs:200,effect:{begin:async()=>({intent_id:'one'}),observe:async proof=>({status:proof.status==='verified'?'verified':'pending'})}});
 assert.equal(out.status,'awaiting_reconciliation');assert.equal(x.collects,1);
});
test('validate mode queries and reads but never begins or clicks collection',async()=>{
 const x=harness();let begins=0;const out=await x.stages.runCollection({...base,mode:'validate',effect:{begin:async()=>{begins++;},observe:async()=>{}}});assert.equal(out.status,'validated');assert.equal(begins,0);assert.equal(x.collects,0);
});
test('claim without observed dialog and selection controls is rejected before tools',async()=>{
 const x=harness();await assert.rejects(x.stages.runClaim({erpPageId:2,sourceKey:base.sourceKey,draftPageId:3,claimControls:{}}),/observed|claim controls/i);assert.equal(x.events.length,0);
});
const claimControls={dialogText:'认领',selectionSelector:'input[type="checkbox"]',storeInputsSelector:'input[type="checkbox"]',expectedStoreValue:'1139950232289726464',templateSelector:'#template',publishSwitchSelector:'[role="switch"]',confirmText:'确认',draftSearchFields:[]};
test('claim execute requires an independent draft page and explicit draft query barrier',async()=>{
 const x=harness();let begins=0;const effect={begin:async()=>{begins++;return {intent_id:'one'};},observe:async()=>({status:'verified',evidence_ref:'/proof'})};
 await assert.rejects(x.stages.runClaim({erpPageId:2,draftPageId:3,sourceKey:base.sourceKey,claimControls,queryBarrier,effect}),/draft.*barrier/i);
 await assert.rejects(x.stages.runClaim({erpPageId:2,draftPageId:2,sourceKey:base.sourceKey,claimControls,queryBarrier,draftQueryBarrier:queryBarrier,effect}),/independent|distinct/i);
 assert.equal(begins,0);assert.equal(x.events.length,0);
});
test('existing verified or unknown draft is reconciled before any new claim confirmation',async()=>{
 for(const status of ['AutoRide.-MY','']){
  let begins=0,claims=0;const sw={className:'t-switch t-size-m',getAttribute:()=>null};
  const dialog=visible({innerText:'认领',querySelectorAll:s=>s==='input[type="checkbox"]'?[{checked:true,value:'1139950232289726464'}]:s==='[role="switch"]'?[sw]:s==='button'?[visible({innerText:'确认',disabled:false,click(){claims++;}})]:[],querySelector:s=>s==='#template'?{value:'马来（专属）'}:null});
  const x=harness({existing:[row({status:'采集成功',selected:true})],draftRows:[row({status})],claimDialog:dialog});
  const draftQueryBarrier={capture:async()=>({watermark:1}),wait:async()=>({completed:true,render_verified:true})};
  const out=await x.stages.runClaim({erpPageId:2,draftPageId:3,sourceKey:base.sourceKey,claimControls,draftQueryBarrier,queryBarrier,effect:{begin:async()=>{begins++;return {intent_id:'one'};},observe:async()=>({status:'verified',evidence_ref:'/proof'})}});
  assert.equal(out.existing,true);assert.equal(out.status,status?'existing':'awaiting_reconciliation');assert.equal(begins,0);assert.equal(claims,0);
 }
});
test('draft preflight rejects unverified rendering or mismatched target-store before durable begin',async()=>{
 for(const proof of [{completed:true,render_verified:false},{completed:true,render_verified:true,store:'Other-MY'},{completed:true,render_verified:true,source_key:'pdd:123'}]){
  const x=harness();let begins=0;const draftQueryBarrier={capture:async()=>({watermark:1}),wait:async()=>proof};
  await assert.rejects(x.stages.runClaim({erpPageId:2,draftPageId:3,sourceKey:base.sourceKey,claimControls,draftQueryBarrier,effect:{begin:async()=>{begins++;return {intent_id:'one'};},observe:async()=>({status:'verified',evidence_ref:'/proof'})}}),/render|store|identity/i);assert.equal(begins,0);
 }
});
test('claim stops on a source whose exact row exists but collection success is unknown',async()=>{
 const x=harness({existing:[row({selected:true})]});let begins=0;
 await assert.rejects(x.stages.runClaim({erpPageId:2,draftPageId:3,sourceKey:base.sourceKey,claimControls,queryBarrier,draftQueryBarrier:queryBarrier,effect:{begin:async()=>{begins++;return {intent_id:'one'};},observe:async()=>({status:'verified',evidence_ref:'/proof'})}}),/source\/selection/);
 assert.equal(begins,0);
});
test('claim validation verifies observed off switch class without requiring submission callbacks',async()=>{
 const sw={className:'t-switch t-size-m',getAttribute:()=>null};
 const dialog=visible({innerText:'认领',querySelectorAll:s=>s==='input[type="checkbox"]'?[{checked:true,value:'1139950232289726464'}]:s==='[role="switch"]'?[sw]:s==='button'?[visible({innerText:'确认',disabled:false,click(){throw Error('must not submit');}})]:[],querySelector:s=>s==='#template'?{value:'马来（专属）'}:null});
 const x=harness({existing:[row({status:'采集成功',selected:true})],claimDialog:dialog});
 const out=await x.stages.runClaim({erpPageId:2,draftPageId:3,sourceKey:base.sourceKey,claimControls,mode:'validate'});
 assert.equal(out.status,'validated');assert.equal(x.collects,0);
});
test('claim selection count excludes checked parked rows from the recycle pool',async()=>{
 const sw={className:'t-switch t-size-m',getAttribute:()=>null};
 const dialog=visible({innerText:'认领',querySelectorAll:s=>s==='input[type="checkbox"]'?[{checked:true,value:'1139950232289726464'}]:s==='[role="switch"]'?[sw]:s==='button'?[visible({innerText:'确认',disabled:false,click(){throw Error('must not submit');}})]:[],querySelector:s=>s==='#template'?{value:'马来（专属）'}:null});
 const active=virtualRow(row({status:'采集成功',selected:true}));const parked=virtualRow(row({id:'941064356734',status:'采集成功',selected:true}),{top:-9420,bottom:-9300});
 const x=harness({existing:[active,parked],claimDialog:dialog});
 const out=await x.stages.runClaim({erpPageId:2,draftPageId:3,sourceKey:base.sourceKey,claimControls,mode:'validate'});assert.equal(out.status,'validated');
});
test('claim draft lookup requires the same click-bounded fresh query barrier',async()=>{
 let claims=0,observes=0;const phases=[];const sw={className:'t-switch t-size-m',getAttribute:()=>null};
 const dialog=visible({innerText:'认领',querySelectorAll:s=>s==='input[type="checkbox"]'?[{checked:true,value:'1139950232289726464'}]:s==='[role="switch"]'?[sw]:s==='button'?[visible({innerText:'确认',disabled:false,click(){claims++;}})]:[],querySelector:s=>s==='#template'?{value:'马来（专属）'}:null});
 const x=harness({existing:[row({status:'采集成功',selected:true})],claimDialog:dialog});
 const queryBarrier={capture:async(_r,{pageId,phase})=>{assert.equal(claims,phase==='claim_draft_preflight'?0:1);assert.equal(pageId,3);phases.push('capture:'+phase);return {watermark:8};},wait:async(_r,{before,phase})=>{assert.equal(before.watermark,8);phases.push('wait:'+phase);return {completed:phase==='claim_draft_preflight',render_verified:true};}};
 await assert.rejects(x.stages.runClaim({erpPageId:2,draftPageId:3,sourceKey:base.sourceKey,claimControls,queryBarrier,draftQueryBarrier:queryBarrier,effect:{begin:async()=>({intent_id:'one'}),observe:async()=>{observes++;return {status:'verified',evidence_ref:'/proof'};}}}),/query.*complet/i);
 assert.deepEqual(phases,['capture:claim_draft_preflight','wait:claim_draft_preflight','capture:claim_draft_verify','wait:claim_draft_verify']);assert.equal(claims,1);assert.equal(observes,0);
});
test('fresh rendered absence permits one guarded claim and separate rendered exact-draft verification',async()=>{
 let claims=0,begins=0;const phases=[];const sw={className:'t-switch t-size-m',getAttribute:()=>null};
 const dialog=visible({innerText:'认领',querySelectorAll:s=>s==='input[type="checkbox"]'?[{checked:true,value:'1139950232289726464'}]:s==='[role="switch"]'?[sw]:s==='button'?[visible({innerText:'确认',disabled:false,click(){assert.equal(begins,1);claims++;}})]:[],querySelector:s=>s==='#template'?{value:'马来（专属）'}:null});
 const x=harness({existing:[row({status:'未认领',selected:true})],claimDialog:dialog});
 const draftQueryBarrier={capture:async(_r,{phase,sourceKey,store})=>{assert.equal(sourceKey,base.sourceKey);assert.equal(store,'AutoRide.-MY');phases.push('capture:'+phase);return {watermark:phases.length};},wait:async(_r,{phase})=>{phases.push('wait:'+phase);if(phase==='claim_draft_verify')x.setDraftRows([row({status:'AutoRide.-MY'})]);return {completed:true,render_verified:true,source_key:base.sourceKey,store:'AutoRide.-MY'};}};
 const out=await x.stages.runClaim({erpPageId:2,draftPageId:3,sourceKey:base.sourceKey,successText:'未认领',claimControls,draftQueryBarrier,effect:{begin:async()=>{begins++;return {intent_id:'one'};},observe:async proof=>{assert.equal(proof.status,'verified');assert.equal(proof.draft_id,'1151537739151028224');return {status:'verified',evidence_ref:'/draft-proof'};}}});
 assert.equal(out.status,'completed');assert.equal(claims,1);assert.equal(begins,1);assert.deepEqual(phases,['capture:claim_draft_preflight','wait:claim_draft_preflight','capture:claim_draft_verify','wait:claim_draft_verify']);
});

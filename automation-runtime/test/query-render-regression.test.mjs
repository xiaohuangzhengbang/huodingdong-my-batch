import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {createBrowserHelpers} from '../src/browser-steps.mjs';
import {createStageExecutor} from '../src/stage-executor.mjs';
import {createSourceStages} from '../src/source-stages.mjs';
import {createQueryBarrier} from '../src/query-barrier.mjs';

const render={rootSelector:'main .virtual-table-container',loadingSelector:'.t-loading__overlay',rowSelector:'.virtual-table-tr',emptySelector:'.table-empty-state__title',emptyText:'暂无符合条件的数据'};
function harness({finalRows=true,showLoading=true,withRender=true,requestStatus=200,parkedRows=false,tableOutsideViewport=false}={}){
 const h=createBrowserHelpers(),id='999329832374',sourceKey='pdd:'+id;
 let clock=0,requestCount=1,collects=0,begins=0,queryAt=null;
 const shift=tableOutsideViewport?-2000:0;
 const visible=x=>Object.assign(x,{getBoundingClientRect:()=>({height:120,width:500,top:600+shift,bottom:720+shift,left:200,right:700})});
 const loading=()=>showLoading&&queryAt!==null&&clock-queryAt<500;
 const ready=()=>queryAt!==null&&clock-queryAt>=500;
 const row=visible({innerText:'货源ID：'+id+'\n采集成功',querySelectorAll:s=>s==='a'?[{href:'https://mobile.yangkeduo.com/goods.html?goods_id='+id}]:[],querySelector:s=>s==='.virtual-table-td,td'?visible({innerText:id}):null});
 const parked=visible({innerText:'旧回收货源ID：123456\n采集成功',querySelector:s=>s==='.virtual-table-td,td'?visible({innerText:'old'}):null});
 parked.getBoundingClientRect=()=>({height:120,width:500,top:-9420,bottom:-9300,left:200,right:700});
 const header=visible({innerText:'商品信息',querySelector:()=>null});
 const empty=visible({innerText:render.emptyText}),overlay=visible({innerText:'加载中'});
 const rows=()=>ready()&&finalRows?[row]:[];
 const table=visible({get className(){return loading()?'t-loading__parent--relative':'';},querySelectorAll:s=>s===render.loadingSelector?(loading()?[overlay]:[]):s===render.rowSelector?[header,...rows(),...(parkedRows?[parked]:[])]:s===render.emptySelector?(rows().length?[]:[empty]):[]});
 table.getBoundingClientRect=()=>({height:301,width:800,top:532+shift,bottom:833+shift,left:100,right:900});
 const queryButton=visible({innerText:'查询',disabled:false,click(){queryAt=clock;requestCount++;}});
 const main=visible({querySelectorAll:s=>s==='button'?[queryButton]:[]});
 const sourceDoc={querySelectorAll:s=>s==='#collect'?[visible({innerText:'采集此商品',click(){collects++;}})]:[]};
 const erpDoc={querySelectorAll:s=>s==='#filter'?[visible({value:id,type:'text'})]:s==='tr'?rows():s===render.rootSelector?[table]:s==='main'?[main]:[]};
 const value=x=>({content:[{type:'text',text:'```json\n'+JSON.stringify(x)+'\n```'}]});
 const call=async(name,args)=>{
   if(name.endsWith('list_network_requests'))return {content:[{type:'text',text:'Showing 1-'+requestCount+' of '+requestCount+' (Page 1 of 1)\n'+Array.from({length:requestCount},(_,i)=>'reqid='+(i+1)+' POST https://www.huodingdong.com/api/product/collect/getPage ['+(i+1===requestCount&&requestCount>1?requestStatus:200)+']').join('\n')}]};
   if(name.endsWith('evaluate_script'))return value(await vm.runInNewContext('('+args.function+')()',{document:args.pageId===1?sourceDoc:erpDoc,location:args.pageId===1?{href:'https://mobile.yangkeduo.com/goods.html?goods_id='+id}:{href:'https://www.huodingdong.com/member/product/collect',origin:'https://www.huodingdong.com',pathname:'/member/product/collect'},URL,getComputedStyle:()=>({visibility:'visible'}),Date:class extends Date{constructor(...a){super(...(a.length?a:[clock]));}static now(){return clock;}},setTimeout:(f,ms)=>{clock+=ms;f();}}));
   throw Error('Unexpected tool '+name);
 };
 const executor=createStageExecutor({call,helpers:h});
 const queryBarrier=createQueryBarrier({helpers:h,path:'/api/product/collect/getPage',filters:[{selector:'#filter',value:id}],render:withRender?render:null,timeoutMs:1500,now:()=>clock,pause:async ms=>{clock+=ms;}});
 const runner=h.createCheckedRunner(call);
 const stages=createSourceStages({helpers:h,executor,controls:{fillFields:async()=>{},clickText:async()=>{queryButton.click();}}});
 const options={sourceKey,sourcePageId:1,erpPageId:2,collectionControl:{selector:'#collect'},searchFields:[],queryBarrier,timeoutMs:1000,effect:{begin:async()=>{begins++;return {intent_id:'one'};},observe:async()=>({status:'pending'})}};
 return {stages,options,queryBarrier,runner,queryButton,get clock(){return clock;},get collects(){return collects;},get begins(){return begins;}};
}

test('completed200 plus old empty table waits real500ms render and never recollects existing source',async()=>{
 const x=harness();const result=await x.stages.runCollection(x.options);
 assert.equal(result.existing,true);assert.equal(result.collection.status,'verified');
 assert.ok(x.clock>=500,'the response completion cannot bypass the delayed table render');
 assert.equal(x.collects,0);assert.equal(x.begins,0);
});

test('an actual loading cycle followed by stable explicit empty state is query-render proof',async()=>{
 const x=harness({finalRows:false});const before=await x.queryBarrier.capture(x.runner,{pageId:2,phase:'empty'});
 const clickProof=await x.queryBarrier.click(x.runner,{pageId:2,phase:'empty',before});
 const proof=await x.queryBarrier.wait(x.runner,{pageId:2,phase:'empty',before,clickProof});
 assert.equal(proof.completed,true);assert.equal(proof.render_verified,true);assert.equal(proof.loading_cycle_observed,true);assert.equal(proof.render.empty,true);assert.equal(proof.render.row_count,0);
 assert.equal(x.collects,0);assert.equal(x.begins,0);
});

test('old empty table without observed loading cycle stays unproven and cannot start collection',async()=>{
 const x=harness({finalRows:false,showLoading:false});await assert.rejects(x.stages.runCollection(x.options),/render.*cycle|loading.*cycle/i);
 assert.equal(x.collects,0);assert.equal(x.begins,0);
});

test('metadata-only barrier is diagnostic and cannot authorize collection',async()=>{
 const x=harness({withRender:false});await assert.rejects(x.stages.runCollection(x.options),/render/i);assert.equal(x.collects,0);assert.equal(x.begins,0);
});

test('render success cannot override a500 network response',async()=>{
 const x=harness({finalRows:false,requestStatus:500});await assert.rejects(x.stages.runCollection(x.options),/500/);assert.equal(x.collects,0);assert.equal(x.begins,0);
});

test('render proof from a different capture cannot be reused',async()=>{
 const x=harness({finalRows:false});const before=await x.queryBarrier.capture(x.runner,{pageId:2,phase:'empty'});
 const clickProof=await x.queryBarrier.click(x.runner,{pageId:2,phase:'empty',before});
 await assert.rejects(x.queryBarrier.wait(x.runner,{pageId:2,phase:'empty',before,clickProof:{...clickProof,capture_id:'different'}}),/proof.*match/i);
});

test('parked recycled rows with positive height do not contradict a real explicit empty state',async()=>{
 const x=harness({finalRows:false,parkedRows:true});const before=await x.queryBarrier.capture(x.runner,{pageId:2,phase:'empty'});
 assert.equal(before.render_baseline.empty,true);assert.equal(before.render_baseline.row_count,0);
 const clickProof=await x.queryBarrier.click(x.runner,{pageId:2,phase:'empty',before});const proof=await x.queryBarrier.wait(x.runner,{pageId:2,phase:'empty',before,clickProof});
 assert.equal(proof.render_verified,true);assert.equal(proof.render.empty,true);assert.equal(proof.render.row_count,0);
});

test('active rows are counted relative to the table even when the table is outside the viewport',async()=>{
 const x=harness({finalRows:true,parkedRows:true,tableOutsideViewport:true});const result=await x.stages.runCollection(x.options);
 assert.equal(result.existing,true);assert.equal(result.collection.status,'verified');assert.equal(x.collects,0);assert.equal(x.begins,0);
});

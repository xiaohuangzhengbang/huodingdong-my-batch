import test from 'node:test';
import assert from 'node:assert/strict';
import { runInNewContext } from 'node:vm';
import { createQueryBarrier } from '../src/query-barrier.mjs';
import { createBrowserHelpers } from '../src/browser-steps.mjs';

const h=createBrowserHelpers(),path='/api/product/collect/getPage';
const filters=[{selector:'#source',value:'611347738122'},{selector:'#all',property:'checked',value:true}];
const request=(id,status=200,p=path)=>({id,status,path:p});
function metadata(rows,pageIdx=0,pageSize=100){
  if(!rows.length)return '## Network requests\nNo requests found.';
  const count=rows.length,totalPages=Math.ceil(count/pageSize),from=pageIdx*pageSize,to=Math.min(from+pageSize,count);
  return '## Network requests\nShowing '+(from+1)+'-'+to+' of '+count+' (Page '+(pageIdx+1)+' of '+totalPages+').\n'+rows.slice(from,to).map(x=>'reqid='+x.id+' POST https://www.huodingdong.com'+x.path+' ['+x.status+']').join('\n');
}
const value=x=>({content:[{type:'text',text:'Script ran on page and returned:\n```json\n'+JSON.stringify(x)+'\n```'}]});
function harness(rounds,{error=false,timeoutMs=100,raw=null,metadataPageSize,factory=createQueryBarrier}={}){
  let clock=0,round=-1;const calls=[];const state={source:'611347738122',all:true};
  const visible=e=>({...e,getBoundingClientRect:()=>({height:20})});
  const label=visible({});
  const document={querySelectorAll:s=>s==='#source'?[visible({value:state.source,type:'text'})]:s==='#all'?[{checked:state.all,type:'radio',getBoundingClientRect:()=>({height:0}),closest:()=>label}]:s.includes('.t-message--error')&&error?[visible({innerText:'查询失败'})]:[]};
  const call=async(name,args)=>{
    calls.push({name,args});
    if(name.endsWith('list_network_requests')){
      if((args.pageIdx??0)===0)round++;
      const current=rounds[Math.min(round,rounds.length-1)];
      const pageIdx=args.pageIdx??0,pageSize=args.pageSize;
      return {content:[{type:'text',text:typeof raw==='function'?raw({rows:current,pageIdx,pageSize,round}):raw??metadata(current,pageIdx,pageSize)}]};
    }
    if(name.endsWith('evaluate_script'))return value(await runInNewContext('('+args.function+')()',{document,location:{origin:'https://www.huodingdong.com',pathname:'/member/product/collect'},getComputedStyle:()=>({visibility:'visible'}),Date}));
    throw Error('Unexpected tool: '+name);
  };
  const barrier=factory({helpers:h,path,filters,timeoutMs,metadataPageSize,now:()=>clock,pause:async ms=>{clock+=ms;}}),runner=h.createCheckedRunner(call);
  return {barrier,runner,state,calls};
}

test('old cached200 alone can never complete a new query',async()=>{
  const x=harness([[request(43)]]);const before=await x.barrier.capture(x.runner,{pageId:1});
  await assert.rejects(x.barrier.wait(x.runner,{pageId:1,before}),/timeout|fresh/i);
});

test('exactly one new matching200 plus stable filters proves observation only',async()=>{
  const x=harness([[request(43)],[request(43),request(44)]]);const before=await x.barrier.capture(x.runner,{pageId:1,phase:'preflight'});
  assert.equal(before.watermark,43);const proof=await x.barrier.wait(x.runner,{pageId:1,phase:'preflight',before});
  assert.deepEqual({completed:proof.completed,request_id:proof.request_id,path:proof.path,status:proof.status,filters_verified:proof.filters_verified,observation_only:proof.observation_only},{completed:true,request_id:44,path,status:200,filters_verified:true,observation_only:true});
  assert.equal(proof.render_verified,false,'network/filter observation alone must never prove a rendered table');
  assert.equal(Object.hasOwn(proof,'collected'),false);assert.equal(x.calls.some(c=>/get_network_request$/.test(c.name)),false);
});

test('capture waits existing matching pending completion before taking watermark',async()=>{
  const x=harness([[request(43,'pending')],[request(43)],[request(43),request(44)]]);const before=await x.barrier.capture(x.runner,{pageId:1});assert.equal(before.watermark,43);
  const proof=await x.barrier.wait(x.runner,{pageId:1,before});assert.equal(proof.request_id,44);
});

test('old pending which does not finish cannot authorize a click watermark',async()=>{
  const x=harness([[request(43,'pending')]]);await assert.rejects(x.barrier.capture(x.runner,{pageId:1}),/pending|timeout/i);
});

test('new unrelated path cannot satisfy current query',async()=>{
  const x=harness([[request(43)],[request(43),request(44,200,'/api/product/other')]]);const before=await x.barrier.capture(x.runner,{pageId:1});await assert.rejects(x.barrier.wait(x.runner,{pageId:1,before}),/timeout|fresh/i);
});

test('new500 is rejected and never treated as completed',async()=>{
  const x=harness([[request(43)],[request(43),request(44,500)]]);const before=await x.barrier.capture(x.runner,{pageId:1});await assert.rejects(x.barrier.wait(x.runner,{pageId:1,before}),/500/);
});

test('new pending is sampled until the same request becomes200',async()=>{
  const x=harness([[request(43)],[request(43),request(44,'pending')],[request(43),request(44)]]);const before=await x.barrier.capture(x.runner,{pageId:1});const proof=await x.barrier.wait(x.runner,{pageId:1,before});assert.equal(proof.request_id,44);
});

test('multiple new matching requests are ambiguous even if both return200',async()=>{
  const x=harness([[request(43)],[request(43),request(44),request(45)]]);const before=await x.barrier.capture(x.runner,{pageId:1});await assert.rejects(x.barrier.wait(x.runner,{pageId:1,before}),/multiple|ambiguous/i);
});

test('filter drift and visible UI errors reject otherwise valid200',async()=>{
  const x=harness([[request(43)],[request(43),request(44)]]);const before=await x.barrier.capture(x.runner,{pageId:1});x.state.source='other';await assert.rejects(x.barrier.wait(x.runner,{pageId:1,before}),/filter/i);
  const y=harness([[request(43)]],{error:true});await assert.rejects(y.barrier.capture(y.runner,{pageId:1}),/UI|error/i);
});

test('hidden all-status radio is read through its visible label',async()=>{
  const x=harness([[request(43)],[request(43),request(44)]]);const before=await x.barrier.capture(x.runner,{pageId:1});x.state.all=false;await assert.rejects(x.barrier.wait(x.runner,{pageId:1,before}),/filter/i);
});

test('missing pagination metadata and unrecognized response never produce a watermark',async()=>{
  for(const raw of ['','reqid=43 POST https://www.huodingdong.com'+path+' [200]','unknown metadata']){
    const x=harness([[request(43)]],{raw});await assert.rejects(x.barrier.capture(x.runner,{pageId:1}),/metadata|pagination/i);
  }
});

test('pagination reads the actual last page and cannot use first-page old200',async()=>{
  const initial=Array.from({length:101},(_,i)=>request(i+1,200,i===0?path:'/api/other'));
  const fresh=[...initial,request(102)];const x=harness([initial,fresh],{metadataPageSize:100});const before=await x.barrier.capture(x.runner,{pageId:1});assert.equal(before.watermark,101);
  const proof=await x.barrier.wait(x.runner,{pageId:1,before});assert.equal(proof.request_id,102);
  assert.ok(x.calls.filter(c=>c.name.endsWith('list_network_requests')).some(c=>c.args.pageIdx===1));
});

test('capture inspects pending matches on middle pages as well as newest metadata',async()=>{
  const initial=Array.from({length:205},(_,i)=>request(i+1,200,'/api/other'));initial[120]=request(121,'pending');
  const x=harness([initial],{metadataPageSize:100});await assert.rejects(x.barrier.capture(x.runner,{pageId:1}),/pending|timeout/i);
  assert.ok(x.calls.some(c=>c.args.pageIdx===1));assert.ok(x.calls.some(c=>c.args.pageIdx===2));
});

test('page mismatch, reset metadata and invalid config fail closed',async()=>{
  assert.throws(()=>createQueryBarrier({helpers:h,path,filters,timeoutMs:10001}),/timeout/i);
  assert.throws(()=>createQueryBarrier({helpers:h,path:'https://example.com',filters}),/path/i);
  const x=harness([[request(43)],[request(1)]]);const before=await x.barrier.capture(x.runner,{pageId:1});await assert.rejects(x.barrier.wait(x.runner,{pageId:1,before}),/reset|watermark|navigation/i);
  const y=harness([[request(43)]]);const mark=await y.barrier.capture(y.runner,{pageId:1});await assert.rejects(y.barrier.wait(y.runner,{pageId:2,before:mark}),/page/i);
});

test('query barrier factory serializes without module closure or Node globals',async()=>{
  const factory=runInNewContext('('+createQueryBarrier.toString()+')');
  const initial=Array.from({length:1001},(_,i)=>request(i+1,200,'/api/other'));
  const x=harness([initial,[...initial,request(1002)]],{factory});
  assert.equal(typeof x.barrier.click,'function');const before=await x.barrier.capture(x.runner,{pageId:1});
  const proof=await x.barrier.wait(x.runner,{pageId:1,before});assert.equal(proof.request_id,1002);
  assert.equal(x.calls.filter(c=>c.name.endsWith('list_network_requests')).length,4);
});

test('default full-history pages reduce950-row query metadata calls from20 to2 without changing proof',async()=>{
  const initial=Array.from({length:950},(_,i)=>request(i+1,200,'/api/product/translateHtml'));
  initial[120]=request(121);const fresh=[...initial,request(951)];
  for(const [options,wantCalls,wantPageSize]of [[{},2,1000],[{metadataPageSize:100},20,100]]){
    const x=harness([initial,fresh],options),before=await x.barrier.capture(x.runner,{pageId:1});
    assert.equal(before.watermark,950);assert.equal(before.total,950);
    const proof=await x.barrier.wait(x.runner,{pageId:1,before});assert.equal(proof.request_id,951);assert.equal(proof.observation_only,true);
    const metadataCalls=x.calls.filter(c=>c.name.endsWith('list_network_requests'));
    assert.equal(metadataCalls.length,wantCalls);assert.ok(metadataCalls.every(c=>c.args.pageSize===wantPageSize));
  }
});

test('default pages inspect a middle-page pending match beyond1000 history rows',async()=>{
  const initial=Array.from({length:2005},(_,i)=>request(i+1,200,'/api/product/translateHtml'));initial[1200]=request(1201,'pending');
  const x=harness([initial]);await assert.rejects(x.barrier.capture(x.runner,{pageId:1}),/pending|timeout/i);
  assert.ok(x.calls.some(c=>c.args.pageIdx===1));assert.ok(x.calls.some(c=>c.args.pageIdx===2));
});

test('default pages reject changed pagination and truncated metadata before creating a watermark',async()=>{
  const initial=Array.from({length:1001},(_,i)=>request(i+1,200,'/api/other'));
  for(const [raw,error]of [
    [({rows,pageIdx,pageSize})=>metadata(pageIdx?[...rows,request(1002)]:rows,pageIdx,pageSize),/pagination changed/i],
    [({rows,pageIdx,pageSize})=>{const text=metadata(rows,pageIdx,pageSize);return pageIdx?text.split('\n').slice(0,-1).join('\n'):text;},/incomplete/i]
  ]){
    const x=harness([initial],{raw});await assert.rejects(x.barrier.capture(x.runner,{pageId:1}),error);
  }
});

test('default pages reject duplicate IDs and cross-page request order errors',async()=>{
  const duplicate=Array.from({length:1001},(_,i)=>request(i+1,200,'/api/other'));duplicate[1000]=request(1000,200,'/api/other');
  const unordered=Array.from({length:1001},(_,i)=>request(i+1001,200,'/api/other'));unordered[1000]=request(1,200,'/api/other');
  for(const [rows,error]of [[duplicate,/incomplete|ambiguous/i],[unordered,/order.*ambiguous/i]]){
    const x=harness([rows]);await assert.rejects(x.barrier.capture(x.runner,{pageId:1}),error);
  }
});

test('metadata page size accepts the lower boundary and rejects invalid values before calling tools',async()=>{
  for(const metadataPageSize of [null,0,-1,1001,1.5,'100',NaN,Infinity])
    assert.throws(()=>createQueryBarrier({helpers:h,path,filters,metadataPageSize}),/page size/i);
  const x=harness([[request(1,200,'/api/other'),request(2)]],{metadataPageSize:1});
  const before=await x.barrier.capture(x.runner,{pageId:1});assert.equal(before.watermark,2);
  assert.equal(x.calls.filter(c=>c.name.endsWith('list_network_requests')).length,2);
});

test('partial render config is rejected rather than silently treating metadata as table completion',()=>{
  for(const render of [{},{rootSelector:'main'},{rootSelector:'main',loadingSelector:'.loading',rowSelector:'tr',emptySelector:'.empty',emptyText:''}])
    assert.throws(()=>createQueryBarrier({helpers:h,path,filters,render}),/render|empty/i);
});

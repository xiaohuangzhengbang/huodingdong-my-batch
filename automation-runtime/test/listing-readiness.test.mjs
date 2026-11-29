import test from 'node:test';
import assert from 'node:assert/strict';
import * as draftPreparation from '../src/recovered-draft-preparation.mjs';
import { createErpStages } from '../src/erp-stages.mjs';
import { createStageExecutor } from '../src/stage-executor.mjs';

test('fixed pricing application resolves current template and prices without requiring historical template metadata',async()=>{
 const f=fixture(),dom=domReadback(f),previous={document:globalThis.document,location:globalThis.location,getComputedStyle:globalThis.getComputedStyle};
 delete dom.spec.fields.price_template;const raw=dom.document.querySelectorAll;let price=67.52;
 dom.document.querySelectorAll=s=>s==='.sku-table'?[{getBoundingClientRect:()=>({height:100,top:0,bottom:100}),querySelectorAll:()=>[{getBoundingClientRect:()=>({height:20,top:20,bottom:40}),querySelectorAll:q=>q==='.price'?[{value:String(price),getBoundingClientRect:()=>({height:10})}]:raw('.sku-table')[0].querySelectorAll()[1].querySelectorAll(q)}]}]:raw(s);
 Object.assign(globalThis,{document:dom.document,location:{href:'https://erp.example/draft?id=456'},getComputedStyle:()=>({visibility:'visible'})});
 try{
  const executor=createStageExecutor({call:async(_,args)=>Function('return ('+args.function+')()')()});
  const application={draft_id:'456',observed_at:new Date().toISOString(),price_template:'跨境 马来西亚',template:'马来西亚',calculation_verified:true,calculation:{completed:true,request_id:7,path:'/api/product/priceTemplateConfig/calculatePriceByModel',status:200,filters_verified:true},rows:[{source_sku_id:'blue-1',label:'Blue - 1 Piece',value:70.25}],persisted:false};
  const api=createErpStages({helpers:{toolValue:x=>x},controls:{},executor,applyPricing:async()=>{price=70.25;return application;}});
  const r=await api.runListingCycle({pageId:1,identity:{source_key:'pdd:123',draft_id:'456'},readback:dom.spec,applyMyPricing:true,mode:'validate',stableMs:0});
  assert.equal(r.results.read_changed_listing.price_template,'跨境 马来西亚');assert.equal(r.results.read_changed_listing.sku_mapping[0].price_myr,70.25);
  assert.deepEqual(r.results.summarize_listing.observation_gaps,[]);assert.equal(r.results.summarize_listing.ready_to_publish,false);
  assert.equal(r.results.apply_my_price_template.persisted,false);
  application.rows[0].value=99;
  await assert.rejects(api.runListingCycle({pageId:1,identity:{source_key:'pdd:123',draft_id:'456'},readback:dom.spec,applyMyPricing:true,mode:'validate',stableMs:0}),/price differs from actual application/i);
 }finally{Object.assign(globalThis,previous);}
});

test('configuration readback resolves the actual enabled SKU warehouse without inventing an applied price template',async()=>{
 const f=fixture(),dom=domReadback(f),previous={document:globalThis.document,location:globalThis.location,getComputedStyle:globalThis.getComputedStyle};
 delete dom.spec.fields.price_template;delete dom.spec.fields.warehouse;
 Object.assign(globalThis,{document:dom.document,location:{href:'https://erp.example/draft?id=456'},getComputedStyle:()=>({visibility:'visible'})});
 try{
  const executor=createStageExecutor({call:async(_,args)=>Function('return ('+args.function+')()')()});
  const api=createErpStages({helpers:{toolValue:x=>x},controls:{},executor});
  const config={draft_id:'456',observed_at:new Date().toISOString(),warehouse_rows:[{label:'Blue - 1 Piece',name:'Actual warehouse',management:'手动管理',stock:1000}],price_template:null,price_template_status:'not_exposed_by_draft',available_price_templates:[{name:'Malaysia',scope_label:'Cross-border'}]};
  const r=await api.runListingCycle({pageId:1,identity:{source_key:'pdd:123',draft_id:'456'},readback:dom.spec,configurationReader:async()=>config,stableMs:0});
  const o=r.results.read_current_listing;
  assert.equal(o.warehouse,'Actual warehouse(手动管理)');assert.equal(o.price_template,null);
  assert.equal(o.configuration.price_template_status,'not_exposed_by_draft');
  assert.deepEqual(o.observation_gaps,['price_template_not_exposed']);assert.equal(o.ready_to_publish,false);
 }finally{Object.assign(globalThis,previous);}
});

test('fixed validate cycle reads one baseline and only logistics plus dependent SKU on delta',async()=>{
 const f=fixture(),dom=domReadback(f),previous={document:globalThis.document,location:globalThis.location,getComputedStyle:globalThis.getComputedStyle};
 const reads=[];let phase=0,calls=0;
 globalThis.document={querySelectorAll:s=>{reads.push({phase,s});return dom.document.querySelectorAll(s);}};
 globalThis.location={href:'https://erp.example/draft?id=456'};globalThis.getComputedStyle=()=>({visibility:'visible'});
 try{
  const executor=createStageExecutor({call:async(name,args)=>{assert.ok(name.endsWith('evaluate_script'));phase=++calls;return Function('return ('+args.function+')()')();}});
  const api=createErpStages({helpers:{toolValue:x=>x},controls:{},executor});
  const r=await api.runListingCycle({pageId:1,identity:{source_key:'pdd:123',draft_id:'456'},readback:dom.spec,changedFields:['logistics.weight_kg'],mode:'validate',stableMs:0});
  assert.equal(r.status,'validated');assert.equal(calls,2);
  assert.equal(r.results.read_current_listing.main_images.length,5);
  const delta=r.results.read_changed_listing;
  assert.deepEqual(delta.read_groups,['logistics','sku']);assert.equal(delta.logistics.weight_kg,.45);
  assert.equal(delta.sku_mapping[0].price_myr,67.52);assert.equal(delta.main_images,undefined);assert.equal(delta.paragraphs,undefined);
  assert.ok(!reads.some(x=>x.phase===2&&['.main-image','#description','#category'].includes(x.s)));
  assert.deepEqual(r.results.summarize_listing.invalidated_checks,['logistics','pricing']);
  assert.equal(r.results.summarize_listing.ready_to_publish,false);
 }finally{Object.assign(globalThis,previous);}
});

test('fixed validate cycle with no changes never re-reads the full form or edits it',async()=>{
 const f=fixture(),dom=domReadback(f),previous={document:globalThis.document,location:globalThis.location,getComputedStyle:globalThis.getComputedStyle};let calls=0;
 Object.assign(globalThis,{document:dom.document,location:{href:'https://erp.example/draft?id=456'},getComputedStyle:()=>({visibility:'visible'})});
 try{
  const executor=createStageExecutor({call:async(_,args)=>{calls++;return Function('return ('+args.function+')()')();}});
  const api=createErpStages({helpers:{toolValue:x=>x},controls:{fillFieldsObserved:()=>{throw Error('Validate cannot edit');}},executor});
  const r=await api.runListingCycle({pageId:1,identity:{source_key:'pdd:123',draft_id:'456'},readback:dom.spec,mode:'validate',stableMs:0});
  assert.equal(calls,1);assert.equal(r.results.summarize_listing.delta_reads,0);assert.equal(r.results.summarize_listing.full_reads,1);
  assert.equal(r.results.summarize_listing.ready_to_publish,false);
 }finally{Object.assign(globalThis,previous);}
});

test('fixed cycle rejects unknown delta fields and execute without reviewed plan before browser access',async()=>{
 const f=fixture(),dom=domReadback(f);let calls=0;
 const api=createErpStages({helpers:{toolValue:x=>x},controls:{},executor:createStageExecutor({call:async()=>{calls++;}})});
 for(const patch of [{changedFields:['whatever']},{mode:'execute'}])await assert.rejects(api.runListingCycle({pageId:1,identity:{source_key:'pdd:123',draft_id:'456'},readback:dom.spec,...patch}));
 assert.equal(calls,0);
});

test('unchanged description does not dispatch editing events or rebuild existing image nodes',async()=>{
 const f=fixture(),previous={document:globalThis.document,location:globalThis.location};let commands=0,events=0;
 const body={isContentEditable:true,textContent:f.plan.paragraphs.join(''),querySelectorAll:s=>s==='p'?[{textContent:f.plan.paragraphs[0],querySelector:()=>null}]:s==='img'?f.plan.images.map(src=>({getAttribute:()=>src})):[],focus(){},blur(){},dispatchEvent(){events++;return false;},ownerDocument:{execCommand(){commands++;return false;}}};
 Object.assign(globalThis,{document:{querySelectorAll:()=>[{contentDocument:{body}}]},location:{href:'https://erp.example/draft?id=456'}});
 try{
  const executor=createStageExecutor({call:async(_,a)=>Function('return ('+a.function+')()')()});
  const api=createErpStages({helpers:{toolValue:x=>x},controls:{},executor});
  const r=await api.runDraftFields({pageId:1,plan:f.plan,review:f.review,fields:[],descriptionSelector:'iframe',stableMs:0});
  assert.equal(r.results.replace_description.unchanged,true);assert.equal(commands,0);assert.equal(events,0);
 }finally{Object.assign(globalThis,previous);}
});

test('execute cycle reuses baseline and does not reread unchanged reviewed fields',async()=>{
 const f=fixture(),dom=domReadback(f),previous={document:globalThis.document,location:globalThis.location,getComputedStyle:globalThis.getComputedStyle};
 Object.assign(globalThis,{document:dom.document,location:{href:'https://erp.example/draft?id=456'},getComputedStyle:()=>({visibility:'visible'})});
 try{
  const executor=createStageExecutor({call:async(_,a)=>Function('return ('+a.function+')()')()});
  const api=createErpStages({helpers:{toolValue:x=>x},controls:{fillFieldsObserved:async()=>({unchanged:true})},executor});
  const r=await api.runListingCycle({pageId:1,identity:{source_key:'pdd:123',draft_id:'456'},readback:dom.spec,prepared:f.api.prepareListingPlan({plan:f.plan,review:f.review}),fields:[{uid:'title',selector:'#title',value:f.plan.title,plan_field:'title'}],mode:'execute',stableMs:0});
  assert.equal(r.results.summarize_listing.delta_reads,0);assert.deepEqual(r.results.summarize_listing.invalidated_checks,[]);assert.equal(r.results.summarize_listing.ready_to_publish,false);
 }finally{Object.assign(globalThis,previous);}
});

const checks=['category_attributes','title_description','images_visual','main_image_count_and_order','sku_enabled_and_image_binding','logistics','pricing','warehouse_stock','my_only'];
const clone=value=>JSON.parse(JSON.stringify(value));
function fixture(){
  const plan={source_key:'pdd:123',draft_id:'456',country:'MY',store:'AutoRide.-MY',multi_country:false,content_revision:3,title:'Blue cleaning towel',paragraphs:['One blue towel'],images:Array.from({length:5},(_,i)=>'https://images.example/'+i+'.jpg'),enabled_sku_labels:['Blue - 1 Piece'],logistics:{weight_kg:.45,dimensions_cm:[30,22,5],estimated:true,authorization_source_key:'pdd:123'}};
  plan.image_manifest=plan.images.map((url,i)=>({url,content_sha256:String(i+1).repeat(64)}));
  plan.sku_mapping=[{source_sku_id:'blue-1',label:'Blue - 1 Piece',image_url:plan.images[0]}];
  const review={source_key:plan.source_key,draft_id:plan.draft_id,content_revision:3,observed_at:'2026-11-11T06:00:00Z',evidence_ref:'/review.json',approved_plan:clone(plan),checks:Object.fromEntries(checks.slice(1,6).map(k=>[k,'verified'])),image_review:{items:clone(plan.image_manifest),distinct_content_verified:true,matching_clean_verified:true,promotional_content_absent:true,visual_review_ref:'/visual-review.json'}};
  const observed={source_key:plan.source_key,draft_id:plan.draft_id,content_revision:3,observed_at:'2026-11-11T06:05:00Z',country:'MY',store:'AutoRide.-MY',multi_country:false,title:plan.title,paragraphs:clone(plan.paragraphs),description_text:plan.paragraphs.join(''),description_images:clone(plan.images),main_images:plan.images.map(url=>({url,complete:true,natural_width:800,natural_height:800})),sku_mapping:plan.sku_mapping.map(s=>({...s,price_myr:67.52,stock:1000})),logistics:{weight_kg:.45,dimensions_cm:[30,22,5],saved_and_read_back:true,saved_readback_ref:'/saved-logistics.json'},currency:'MYR',price_template:'跨境 马来西亚',warehouse:'新仓(自营仓库)',errors:[],uploads_pending:false,truncated:false};
  const listingReview={source_key:plan.source_key,draft_id:plan.draft_id,content_revision:3,observed_at:observed.observed_at,evidence_ref:'/final-review.json',country:'MY',store:'AutoRide.-MY',multi_country:false,currency:'MYR',price_template:observed.price_template,warehouse:observed.warehouse,stock_per_sku:1000,enabled_sku_count:1,sku_prices_myr:[67.52],weight_saved_readback:true,checks:Object.fromEntries(checks.map(k=>[k,'verified'])),accepted_exceptions:[]};
  listingReview.category_attributes={category:'Car Cleaning Tools',material:'Microfiber'};observed.category_attributes=clone(listingReview.category_attributes);
  const api=createErpStages({helpers:{toolValue:x=>x},controls:{},executor:{run:async p=>p}});
  return {api,plan,review,observed,listingReview};
}

test('an edit review is checked before any existing draft editing step can run',async()=>{
  const f=fixture();let executions=0;
  const api=createErpStages({helpers:{},controls:{},executor:{run:async()=>{executions++;}}});
  await assert.rejects(api.runDraftFields({pageId:1,plan:f.plan,review:{...f.review,draft_id:'999'},fields:[]}),/review|binding/i);
  assert.equal(executions,0);
});

test('prepare freezes a reviewed copy and does not approve a subsequent caller mutation',()=>{
  const f=fixture();assert.equal(typeof f.api.prepareListingPlan,'function');
  const prepared=f.api.prepareListingPlan({plan:f.plan,review:f.review});
  assert.equal(Object.isFrozen(prepared.plan.sku_mapping[0]),true);
  f.plan.title='Changed later';assert.equal(prepared.plan.title,'Blue cleaning towel');
  assert.throws(()=>f.api.prepareListingPlan({plan:f.plan,review:f.review}),/review|changed|binding/i);
});

test('review binding invalidates changed source draft revision image order SKU mapping and logistics',()=>{
  const f=fixture();assert.equal(typeof f.api.prepareListingPlan,'function');
  for(const patch of [{source_key:'pdd:999'},{draft_id:'999'},{content_revision:4},{images:[...f.plan.images].reverse()},{sku_mapping:[{...f.plan.sku_mapping[0],source_sku_id:'blue-2'}]},{logistics:{...f.plan.logistics,weight_kg:.5}},{paragraphs:['Different description']}]){
    assert.throws(()=>f.api.prepareListingPlan({plan:{...f.plan,...patch},review:f.review}));
  }
});

test('different URLs cannot pass as five distinct image contents and unknown visual findings block preparation',()=>{
  const f=fixture();
  const duplicate=clone(f.plan);duplicate.image_manifest[1].content_sha256=duplicate.image_manifest[0].content_sha256;
  assert.throws(()=>f.api.prepareListingPlan({plan:duplicate,review:{...f.review,approved_plan:clone(duplicate),image_review:{...f.review.image_review,items:clone(duplicate.image_manifest)}}}),/distinct|content/i);
  for(const patch of [{promotional_content_absent:null},{matching_clean_verified:false},{distinct_content_verified:false},{items:f.review.image_review.items.slice(1)}])assert.throws(()=>f.api.prepareListingPlan({plan:f.plan,review:{...f.review,image_review:{...f.review.image_review,...patch}}}));
  assert.throws(()=>f.api.prepareListingPlan({plan:f.plan,review:{...f.review,checks:{...f.review.checks,images_visual:'not_checked'}}}));
});

test('approved SKU mapping must cover each selected label exactly and bind its reviewed image',()=>{
  const f=fixture();
  for(const sku_mapping of [[],[...f.plan.sku_mapping,...f.plan.sku_mapping],[{...f.plan.sku_mapping[0],label:'Unknown'}],[{...f.plan.sku_mapping[0],image_url:'https://images.example/unreviewed.jpg'}]])assert.throws(()=>f.api.prepareListingPlan({plan:{...f.plan,sku_mapping},review:{...f.review,approved_plan:{...f.review.approved_plan,sku_mapping}}}),/SKU|image/i);
});

test('final guard requires the exact prepared content and all nine final checks',()=>{
  const f=fixture(),prepared=f.api.prepareListingPlan({plan:f.plan,review:f.review});
  assert.equal(f.api.verifyListingReadback({prepared,observed:f.observed,listingReview:f.listingReview}).ready_to_publish,true);
  for(const key of checks)assert.throws(()=>f.api.verifyListingReadback({prepared,observed:f.observed,listingReview:{...f.listingReview,checks:{...f.listingReview.checks,[key]:'not_checked'}}}),/check|review/i);
  for(const patch of [{draft_id:'999'},{title:'Changed'},{paragraphs:['Changed']},{description_images:[]},{country:'TH'},{multi_country:true},{content_revision:4}])assert.throws(()=>f.api.verifyListingReadback({prepared,observed:{...f.observed,...patch},listingReview:f.listingReview}));
});

test('final guard rejects empty broken or still uploading main images including the first one',()=>{
  const f=fixture(),prepared=f.api.prepareListingPlan({plan:f.plan,review:f.review});
  for(const patch of [{main_images:[]},{main_images:f.observed.main_images.slice(1)},{main_images:f.observed.main_images.map((m,i)=>i===0?{...m,complete:false,natural_width:0}:m)},{uploads_pending:true},{errors:['Image upload failed']},{truncated:true}])assert.throws(()=>f.api.verifyListingReadback({prepared,observed:{...f.observed,...patch},listingReview:f.listingReview}),/image|upload|error|complete/i);
});

test('final guard rejects changed SKU image binding price count stock and unsaved logistics',()=>{
  const f=fixture(),prepared=f.api.prepareListingPlan({plan:f.plan,review:f.review});
  for(const patch of [{sku_mapping:[]},{sku_mapping:[{...f.observed.sku_mapping[0],source_sku_id:'new'}]},{sku_mapping:[{...f.observed.sku_mapping[0],image_url:f.plan.images[1]}]},{sku_mapping:[{...f.observed.sku_mapping[0],stock:0}]},{sku_mapping:[{...f.observed.sku_mapping[0],price_myr:0}]},{logistics:{...f.observed.logistics,saved_and_read_back:false}},{logistics:{...f.observed.logistics,saved_readback_ref:null}},{logistics:{...f.observed.logistics,weight_kg:.5}}])assert.throws(()=>f.api.verifyListingReadback({prepared,observed:{...f.observed,...patch},listingReview:f.listingReview}));
});

test('normal draft entry uses explicit observed text and native numeric control routing',async()=>{
  const f=fixture(),calls=[];
  const api=createErpStages({helpers:{toolValue:x=>x},controls:{fillFieldsObserved:async(_,o)=>(calls.push(o),{fields:o.fields})},executor:{run:async p=>{for(const s of p.steps)await s.run({runner:{step:async()=>({draft_id:'456'})},context:p.context});return p;}}});
  const fields=[{uid:'t',selector:'#title',value:f.plan.title,plan_field:'title'},{uid:'w',selector:'#weight',value:.45,numeric:true,plan_field:'logistics.weight_kg'}];
  const result=await api.runDraftFields({pageId:1,plan:f.plan,review:f.review,fields});
  assert.deepEqual(calls[0].fields.map(x=>x.inputMode),['dom','native']);
  assert.equal(result.context.listing_preparation.reviewed,true);assert.equal(result.context.listing_preparation.ready_to_publish,false);
});

test('legacy draft editing remains explicitly unapproved for publication',async()=>{
  const f=fixture(),result=await f.api.runDraftFields({pageId:1,plan:f.plan,fields:[],mode:'validate'});
  assert.equal(result.context.listing_preparation.reviewed,false);
  assert.equal(result.context.listing_preparation.ready_to_publish,false);
});

test('cancelled description beforeinput stops before any content replacement',async()=>{
  const f=fixture();let commands=0,fillCalls=0;const previous={document:globalThis.document,location:globalThis.location};
  const body={isContentEditable:true,innerText:'Original',querySelectorAll:()=>[],focus(){},blur(){},dispatchEvent:e=>e.type!=='beforeinput',ownerDocument:{execCommand(){commands++;return true;}}};
  globalThis.document={querySelectorAll:()=>[{contentDocument:{body}}]};globalThis.location={href:'https://erp.example/draft?id=456'};
  try{
    const executor=createStageExecutor({call:async(_,a)=>Function('return ('+a.function+')()')()});
    const fill=async()=>{fillCalls++;};
    const api=createErpStages({helpers:{toolValue:x=>x},controls:{fillFieldsObserved:fill,fillFields:fill},executor});
    await assert.rejects(api.runDraftFields({pageId:1,plan:f.plan,review:f.review,fields:[{uid:'t',selector:'#title',value:f.plan.title,plan_field:'title'}],descriptionSelector:'iframe'}),/beforeinput|cancel/i);
    assert.equal(commands,0);assert.equal(fillCalls,1);
  }finally{Object.assign(globalThis,previous);}
});

function domReadback(f){
  const values={source_key:f.plan.source_key,country:'MY',store:'AutoRide.-MY',multi_country:false,title:f.plan.title,weight_kg:.45,length_cm:30,width_cm:22,height_cm:5,currency:'MYR',price_template:f.observed.price_template,warehouse:f.observed.warehouse};
  const spec={fields:Object.fromEntries(Object.keys(values).map(k=>[k,{selector:'#'+k,property:k==='multi_country'?'checked':'value'}])),categoryAttributes:{category:{selector:'#category',property:'value'},material:{selector:'#material',property:'value'}},descriptionSelector:'#description',mainImagesSelector:'.main-image',errorSelector:'.error',uploadingSelector:'.uploading',sku:{tableSelector:'.sku-table',rowSelector:'.sku-row',enabled:{selector:'.enabled',property:'checked'},source_sku_id:{selector:'.sku-id',property:'value'},label:{selector:'.label',property:'value'},image_url:{selector:'.sku-img',attribute:'src'},price_myr:{selector:'.price',property:'value'},stock:{selector:'.stock',property:'value'},totalEnabled:{selector:'#enabled-count',property:'value'}}};
  const node=value=>({value:String(value),checked:value===true,getBoundingClientRect:()=>({height:10}),getAttribute:()=>String(value)});
  const body={textContent:f.plan.paragraphs.join(''),querySelectorAll:s=>s==='p'?[{textContent:f.plan.paragraphs[0],querySelector:()=>null}]:s==='img'?f.plan.images.map(src=>({complete:true,naturalWidth:800,naturalHeight:800,getAttribute:()=>src})):[]};
  const skuValues={'.enabled':true,'.sku-id':'blue-1','.label':'Blue - 1 Piece','.sku-img':f.plan.images[0],'.price':67.52,'.stock':1000};
  const row={getBoundingClientRect:()=>({height:20,top:20,bottom:40}),querySelectorAll:s=>Object.hasOwn(skuValues,s)?[node(skuValues[s])]:[]};
  const parked={...row,getBoundingClientRect:()=>({height:20,top:-100,bottom:-80})},table={getBoundingClientRect:()=>({height:100,top:0,bottom:100}),querySelectorAll:()=>[parked,row]};
  const document={querySelectorAll:s=>s==='#description'?[{contentDocument:{body}}]:s==='.main-image'?f.observed.main_images.map(m=>({src:m.url,complete:m.complete,naturalWidth:m.natural_width,naturalHeight:m.natural_height,getAttribute:()=>m.url})):s==='.sku-table'?[table]:s==='.sku-row'?[parked,row]:s==='#enabled-count'?[node(1)]:s==='#category'?[node('Car Cleaning Tools')]:s==='#material'?[node('Microfiber')]:s.startsWith('#')&&Object.hasOwn(values,s.slice(1))?[node(values[s.slice(1)])]:[]};
  const savedLogistics={source_key:f.plan.source_key,draft_id:f.plan.draft_id,observed_at:'2026-11-11T06:04:00Z',evidence_ref:'/saved-logistics.json',weight_kg:.45,dimensions_cm:[30,22,5],saved_and_read_back:true};
  return {spec,document,savedLogistics};
}

test('fixed listing preflight reads current DOM and validates without any submit step',async()=>{
  const f=fixture(),dom=domReadback(f),previous={document:globalThis.document,location:globalThis.location,getComputedStyle:globalThis.getComputedStyle};
  globalThis.document=dom.document;globalThis.location={href:'https://erp.example/draft?id=456'};globalThis.getComputedStyle=()=>({visibility:'visible'});
  let calls=0;
  try{
    const executor=createStageExecutor({call:async(name,a)=>{assert.ok(name.endsWith('evaluate_script'));calls++;return Function('return ('+a.function+')()')();}});
    const api=createErpStages({helpers:{toolValue:x=>x},controls:{},executor});
    const result=await api.runListingPreflight({pageId:1,prepared:f.api.prepareListingPlan({plan:f.plan,review:f.review}),readback:dom.spec,savedLogistics:dom.savedLogistics,listingReview:{...f.listingReview,observed_at:'2099-01-01T00:00:00Z'},timeoutMs:100,stableMs:0});
    assert.equal(result.mode,'validate');assert.equal(result.results.pre_publish_guard.ready_to_publish,true);
    assert.equal(result.results.read_current_listing.main_images.length,5);assert.equal(calls,1);
    assert.equal(result.steps.some(s=>s.effect),false);
  }finally{Object.assign(globalThis,previous);}
});

test('listing preflight rejects missing live observation controls and mismatched saved logistics before any browser access',async()=>{
  const f=fixture(),dom=domReadback(f),prepared=f.api.prepareListingPlan({plan:f.plan,review:f.review});
  for(const patch of [{readback:{...dom.spec,mainImagesSelector:null}},{savedLogistics:{...dom.savedLogistics,draft_id:'999'}},{savedLogistics:{...dom.savedLogistics,weight_kg:.5}}])await assert.rejects(f.api.runListingPreflight({pageId:1,prepared,readback:dom.spec,savedLogistics:dom.savedLogistics,listingReview:f.listingReview,...patch}),/readback|control|logistic/i);
});

test('description content reverted by the normal input handler cannot pass a tool return as persistence',async()=>{
  const f=fixture(),previous={document:globalThis.document,location:globalThis.location};let inserted=false;
  const body={isContentEditable:true,focus(){},blur(){},dispatchEvent(e){if(e.type==='input')inserted=false;return true;},querySelectorAll:s=>s==='p'?[{textContent:inserted?f.plan.paragraphs[0]:'Old content',querySelector:()=>null}]:s==='img'&&inserted?f.plan.images.map(src=>({getAttribute:()=>src})):[],ownerDocument:{execCommand(command){if(command==='insertHTML')inserted=true;return true;}}};
  globalThis.document={querySelectorAll:()=>[{contentDocument:{body}}]};globalThis.location={href:'https://erp.example/draft?id=456'};
  try{
    const executor=createStageExecutor({call:async(_,a)=>Function('return ('+a.function+')()')()});
    const api=createErpStages({helpers:{toolValue:x=>x},controls:{},executor});
    await assert.rejects(api.runDraftFields({pageId:1,plan:f.plan,review:f.review,fields:[],descriptionSelector:'iframe',timeoutMs:20,stableMs:0}),/persist/i);
  }finally{Object.assign(globalThis,previous);}
});

test('unchanged final review may precede a fresh readback but changed category approval is invalidated',()=>{
  const f=fixture(),prepared=f.api.prepareListingPlan({plan:f.plan,review:f.review});
  assert.equal(f.api.verifyListingReadback({prepared,observed:{...f.observed,observed_at:'2026-11-11T06:06:00Z'},listingReview:f.listingReview}).ready_to_publish,true);
  assert.throws(()=>f.api.verifyListingReadback({prepared,observed:{...f.observed,category_attributes:{...f.observed.category_attributes,material:'Leather'}},listingReview:f.listingReview}),/category|attribute/i);
  assert.throws(()=>f.api.verifyListingReadback({prepared,observed:f.observed,listingReview:{...f.listingReview,category_attributes:null}}),/category|attribute/i);
  for(const value of [null,'',undefined]){
    const category_attributes={category:'Car Cleaning Tools',material:value};
    assert.throws(()=>f.api.verifyListingReadback({prepared,observed:{...f.observed,category_attributes},listingReview:{...f.listingReview,category_attributes}}),/category|attribute/i);
  }
});

test('unreviewed text outside the description paragraphs blocks final readiness',()=>{
  const f=fixture(),prepared=f.api.prepareListingPlan({plan:f.plan,review:f.review});
  assert.throws(()=>f.api.verifyListingReadback({prepared,observed:{...f.observed,description_text:f.observed.description_text+' Extra promotion'},listingReview:f.listingReview}),/description|content/i);
});

test('description replacement escapes content and reads stable full content after the normal events',async()=>{
  const f=fixture(),previous={document:globalThis.document,location:globalThis.location};let html,inserted=false;
  f.plan.paragraphs=['One <blue> & "soft" towel'];f.review.approved_plan=clone(f.plan);
  const body={isContentEditable:true,get textContent(){return inserted?f.plan.paragraphs.join(''):'';},focus(){},blur(){},dispatchEvent:()=>true,querySelectorAll:s=>s==='p'&&inserted?[{textContent:f.plan.paragraphs[0],querySelector:()=>null}]:s==='img'&&inserted?f.plan.images.map(src=>({getAttribute:()=>src})):[],ownerDocument:{execCommand(command,_,value){if(command==='insertHTML'){html=value;inserted=true;}return true;}}};
  globalThis.document={querySelectorAll:()=>[{contentDocument:{body}}]};globalThis.location={href:'https://erp.example/draft?id=456'};
  try{
    const executor=createStageExecutor({call:async(_,a)=>Function('return ('+a.function+')()')()});
    const api=createErpStages({helpers:{toolValue:x=>x},controls:{},executor});
    const result=await api.runDraftFields({pageId:1,plan:f.plan,review:f.review,fields:[],descriptionSelector:'iframe',timeoutMs:50,stableMs:0});
    assert.equal(result.results.replace_description.stable_readback,true);assert.ok(html.includes('&lt;blue&gt; &amp; &quot;soft&quot;'));assert.equal(result.results.replace_description.images.length,5);
  }finally{Object.assign(globalThis,previous);}
});

test('serialized normal factory exposes the same reviewed preflight and guard contract',()=>{
  const f=fixture(),factory=Function('return ('+createErpStages.toString()+')')();
  const api=factory({helpers:{toolValue:x=>x},controls:{},executor:{run:async p=>p}}),prepared=api.prepareListingPlan({plan:f.plan,review:f.review});
  assert.equal(api.verifyListingReadback({prepared,observed:f.observed,listingReview:f.listingReview}).ready_to_publish,true);
  assert.equal(typeof api.runListingPreflight,'function');
});

test('reviewed draft fields reject missing unknown object prototype and mismatched bindings before any executor access',async()=>{
  const f=fixture();let executions=0;
  const api=createErpStages({helpers:{},controls:{},executor:{run:async()=>{executions++;}}});
  for(const field of [
    {value:f.plan.title},
    {plan_field:'title',value:'Different title'},
    {plan_field:'paragraphs',value:f.plan.paragraphs},
    {plan_field:'logistics',value:f.plan.logistics},
    {plan_field:'__proto__.toString',value:'bad'},
    {plan_field:'constructor.prototype',value:'bad'},
    {plan_field:'source_key',value:f.plan.source_key},
    {plan_field:'sku_mapping.1.label',value:'Missing SKU'},
    {plan_field:'logistics.weight_kg',value:'',numeric:true},
    {plan_field:'logistics.weight_kg',value:'Infinity',numeric:true},
    {plan_field:'logistics.weight_kg',value:.5,numeric:true},
    {plan_field:'logistics.weight_kg',value:.45},
  ])await assert.rejects(api.runDraftFields({pageId:1,plan:f.plan,review:f.review,fields:[{uid:'x',selector:'#observed',...field}]}),/plan|binding|numeric/i);
  assert.equal(executions,0);
});

test('reviewed field bindings accept only matching primitive plan values while raw legacy fields remain compatible',async()=>{
  const f=fixture(),prepared=f.api.prepareListingPlan({plan:f.plan,review:f.review});
  const fields=[{uid:'t',selector:'#title',plan_field:'title',value:f.plan.title},{uid:'w',selector:'#weight',plan_field:'logistics.weight_kg',value:'0.450',numeric:true},{uid:'d',selector:'#width',plan_field:'logistics.dimensions_cm.1',value:22,numeric:true},{uid:'s',selector:'#sku',plan_field:'sku_mapping.0.label',value:f.plan.sku_mapping[0].label}];
  const result=await f.api.runDraftFields({pageId:1,prepared,fields,mode:'validate'});
  assert.equal(result.context.listing_preparation.reviewed,true);
  const legacy=await f.api.runDraftFields({pageId:1,plan:f.plan,fields:[{uid:'t',selector:'#title',value:'Legacy caller value'}],mode:'validate'});
  assert.equal(legacy.context.listing_preparation.reviewed,false);
});


test('reviewed main and description images are separate manifests without forcing identical URLs',()=>{
 const f=fixture(),original=f.plan.images[0],translated='https://images.example/translated-main.jpg';
 f.plan.main_images=[translated,...f.plan.images.slice(1)];f.plan.description_images=[...f.plan.images];
 f.plan.image_manifest.push({url:translated,content_sha256:'a'.repeat(64)});
 f.review.approved_plan=clone(f.plan);f.review.image_review.items=clone(f.plan.image_manifest);
 const prepared=f.api.prepareListingPlan({plan:f.plan,review:f.review});
 const observed={...f.observed,main_images:f.plan.main_images.map(url=>({url,complete:true,natural_width:800,natural_height:800})),description_images:f.plan.description_images,description_image_status:f.plan.description_images.map(url=>({url,complete:true,natural_width:800,natural_height:800}))};
 assert.equal(f.api.verifyListingReadback({prepared,observed,listingReview:f.listingReview}).ready_to_publish,true);
 assert.equal(observed.description_images[0],original);assert.notEqual(observed.main_images[0].url,original);
 assert.throws(()=>f.api.verifyListingReadback({prepared,observed:{...observed,description_images:f.plan.main_images},listingReview:f.listingReview}),/description|image/i);
 const unreviewed=clone(f.plan);unreviewed.description_images[0]='https://images.example/not-reviewed.jpg';
 assert.throws(()=>f.api.prepareListingPlan({plan:unreviewed,review:{...f.review,approved_plan:clone(unreviewed)}}),/manifest|review|image/i);
});

test('read-only snapshot adapts source URL combined store currency and real div switches without approving missing evidence',async()=>{
 const f=fixture(),dom=domReadback(f),previous={document:globalThis.document,location:globalThis.location,getComputedStyle:globalThis.getComputedStyle};
 const original=dom.document.querySelectorAll.bind(dom.document);
 const raw=value=>({value,getBoundingClientRect:()=>({height:10}),getAttribute:n=>n==='class'?value:null});
 const switchNode=enabled=>({getBoundingClientRect:()=>({height:10}),getAttribute:n=>n==='class'?'t-switch t-size-m'+(enabled?' t-is-checked':''):null});
 const table=original('.sku-table')[0],originalRows=table.querySelectorAll.bind(table);
 table.querySelectorAll=selector=>originalRows(selector).map(row=>({...row,querySelectorAll:s=>s==='.enabled'?[switchNode(true)]:row.querySelectorAll(s)}));
 dom.document.querySelectorAll=s=>s==='#source-link'?[raw('https://mobile.yangkeduo.com/goods.html?goods_id=123')]:s==='#store-path'?[raw('Tiktok / 马来西亚 / AutoRide.-MY')]:s==='#currency-label'?[raw('马来西亚林吉特')]:s==='#multi-switch'?[switchNode(false)]:original(s);
 const readback=clone(dom.spec);
 readback.fields.source_key={selector:'#source-link',property:'value',transform:{kind:'source_key_from_url',platform:'pdd'}};
 readback.fields.country={selector:'#store-path',property:'value',transform:{kind:'store_path',part:'country'}};
 readback.fields.store={selector:'#store-path',property:'value',transform:{kind:'store_path',part:'store'}};
 readback.fields.currency={selector:'#currency-label',property:'value',transform:{kind:'currency_label'}};
 readback.fields.multi_country={selector:'#multi-switch',attribute:'class',transform:{kind:'boolean_class',checked_class:'t-is-checked'}};
 readback.sku.enabled={selector:'.enabled',attribute:'class',transform:{kind:'boolean_class',checked_class:'t-is-checked'}};
 delete readback.fields.price_template;delete readback.fields.warehouse;delete readback.sku.source_sku_id;
 globalThis.document=dom.document;globalThis.location={href:'https://erp.example/draft?id=456'};globalThis.getComputedStyle=()=>({visibility:'visible'});
 let calls=0;
 try{
  const executor=createStageExecutor({call:async(name,a)=>{assert.ok(name.endsWith('evaluate_script'));calls++;return Function('return ('+a.function+')()')();}}),api=createErpStages({helpers:{toolValue:x=>x},controls:{},executor});
  const report=await api.runListingSnapshot({pageId:1,identity:{source_key:'pdd:123',draft_id:'456'},readback,timeoutMs:100,stableMs:0});
  const observed=report.results.read_current_listing;
  assert.equal(calls,1);assert.equal(report.mode,'validate');assert.equal(observed.source_key,'pdd:123');assert.equal(observed.country,'MY');assert.equal(observed.store,'AutoRide.-MY');assert.equal(observed.currency,'MYR');assert.equal(observed.multi_country,false);
  assert.equal(observed.sku_mapping.length,1);assert.equal(observed.sku_mapping[0].source_sku_id,null);assert.equal(observed.price_template,null);assert.equal(observed.warehouse,null);
  assert.ok(observed.observation_gaps.includes('price_template'));assert.ok(observed.observation_gaps.includes('warehouse'));assert.ok(observed.observation_gaps.includes('sku_mapping.0.source_sku_id'));
  assert.equal(observed.ready_to_publish,false);assert.equal(observed.business_outcome,'unknown');
 }finally{Object.assign(globalThis,previous);}
});

function detailFixture(f){
 const response={type:'SUCCESS',code:'200',bean:{id:f.plan.draft_id,sourceInfo:{sourcePlatformCode:'pdd',sourceId:'123',sourceLink:'https://mobile.yangkeduo.com/goods.html?goods_id=123'},platformInfo:{region:'MY',shopName:'AutoRide.-MY'},itemInfo:{itemName:f.plan.title,weight:.45,dimension:{packageLength:'30',packageWidth:'22',packageHeight:'5'},image:{imageUrlList:clone(f.plan.images)},tierVariation:[{name:'Option',optionList:[{option:'Blue - 1 Piece',image:{imageUrl:f.plan.images[0]}}]}],model:[{modelId:'',sourceModelId:'0',sourceModelName:'蓝色单件',modelName:'Blue - 1 Piece',modelStatus:'1',tierIndex:[0],priceInfo:[{currency:'MYR',originalPrice:67.52,currentPrice:6.7,sourceCurrentPrice:6.7,sourceCurrency:'CNY'}],stockInfo:[{stockLocationId:'warehouse-1',currentStock:1000}]}]}}};
 return {source_key:'pdd:123',draft_id:'456',observed_at:new Date().toISOString(),evidence_ref:'/detail-response.json',content_sha256:'a'.repeat(64),response};
}
test('detail projection binds the real sourceModelId zero and exact price field rather than using row indices or currentPrice',()=>{
 const f=fixture(),e=detailFixture(f),prepared=f.api.prepareDraftDetailEvidence(e);
 assert.equal(prepared.kind,'draft_detail_readback_v1');assert.equal(prepared.projection.sku_mapping[0].source_sku_id,'0');assert.equal(prepared.projection.sku_mapping[0].price_myr,67.52);assert.equal(prepared.projection.sku_mapping[0].price_field,'originalPrice');assert.equal(prepared.projection.sku_mapping[0].source_price,6.7);assert.equal(prepared.projection.price_template,null);assert.equal(prepared.projection.warehouse,null);assert.ok(Object.isFrozen(prepared.projection.sku_mapping[0]));
 for(const patch of [{source_key:'pdd:999'},{draft_id:'999'},{content_sha256:'wrong'},{evidence_ref:'relative.json'},{observed_at:null}])assert.throws(()=>f.api.prepareDraftDetailEvidence({...e,...patch}),/evidence|identity|detail|hash/i);
 const wrong=clone(e);wrong.response.bean.itemInfo.model[0].priceInfo[0].originalPrice=null;assert.throws(()=>f.api.prepareDraftDetailEvidence(wrong),/price|detail/i);
});

test('snapshot binds all option values and SKU price stock enabled facts before exposing source SKU IDs',async()=>{
 const f=fixture(),dom=domReadback(f),e=detailFixture(f),previous={document:globalThis.document,location:globalThis.location,getComputedStyle:globalThis.getComputedStyle};
 const original=dom.document.querySelectorAll.bind(dom.document),table=original('.sku-table')[0],oldRows=table.querySelectorAll.bind(table);
 let price='67.52',option='Blue - 1 Piece',enabled=true;
 const node=value=>({value,getBoundingClientRect:()=>({height:10}),getAttribute:()=>value});
 table.querySelectorAll=selector=>oldRows(selector).map(row=>({...row,querySelectorAll:s=>s==='.source-price'?[node('6.7')]:s==='.price'?[node(price)]:s==='.enabled'?[{...node(''),checked:enabled}]:row.querySelectorAll(s)}));
 dom.document.querySelectorAll=s=>s==='.option-input'?[node(option)]:s==='.option-image'?[node(f.plan.images[0])]:original(s);
 const readback=clone(dom.spec);delete readback.sku.source_sku_id;readback.sku.source_price={selector:'.source-price',property:'value'};readback.sku.optionGroups=[{selector:'.option-input',property:'value',imagesSelector:'.option-image'}];
 globalThis.document=dom.document;globalThis.location={href:'https://erp.example/draft?id=456'};globalThis.getComputedStyle=()=>({visibility:'visible'});
 const make=()=>createErpStages({helpers:{toolValue:x=>x},controls:{},executor:createStageExecutor({call:async(name,a)=>{assert.ok(name.endsWith('evaluate_script'));return Function('return ('+a.function+')()')();}})});
 try{
  let api=make(),detailEvidence=api.prepareDraftDetailEvidence(e),report=await api.runListingSnapshot({pageId:1,identity:{source_key:'pdd:123',draft_id:'456'},readback,detailEvidence,timeoutMs:100,stableMs:0});
  const observed=report.results.read_current_listing;assert.equal(observed.sku_mapping[0].source_sku_id,'0');assert.equal(observed.sku_mapping[0].label,'Blue - 1 Piece');assert.equal(observed.detail_evidence.content_sha256,e.content_sha256);assert.equal(observed.ready_to_publish,false);
  price='6.7';api=make();await assert.rejects(api.runListingSnapshot({pageId:1,identity:{source_key:'pdd:123',draft_id:'456'},readback,detailEvidence,timeoutMs:100,stableMs:0}),/SKU|detail|price/i);
  price='67.52';option='Unrelated option';api=make();await assert.rejects(api.runListingSnapshot({pageId:1,identity:{source_key:'pdd:123',draft_id:'456'},readback,detailEvidence,timeoutMs:100,stableMs:0}),/option|detail/i);
  option='Blue - 1 Piece';enabled=false;api=make();await assert.rejects(api.runListingSnapshot({pageId:1,identity:{source_key:'pdd:123',draft_id:'456'},readback,detailEvidence,timeoutMs:100,stableMs:0}),/SKU|detail|whitelist/i);
 }finally{Object.assign(globalThis,previous);}
});


test('snapshot rejects unknown transforms before browser calls and refuses foreign source URLs or unknown currency labels',async()=>{
 const f=fixture(),dom=domReadback(f);let calls=0;
 const make=()=>createErpStages({helpers:{toolValue:x=>x},controls:{},executor:createStageExecutor({call:async(name,a)=>{calls++;return Function('return ('+a.function+')()')();}})});
 for(const transform of [{kind:'evaluate',script:'return true'},{kind:'boolean_class',checked_class:'a b'},{kind:'store_path',part:'default'}]){
  const readback=clone(dom.spec);readback.fields.source_key.transform=transform;await assert.rejects(make().runListingSnapshot({pageId:1,identity:{source_key:'pdd:123',draft_id:'456'},readback}),/control/i);
 }
 assert.equal(calls,0);
 const previous={document:globalThis.document,location:globalThis.location,getComputedStyle:globalThis.getComputedStyle},original=dom.document.querySelectorAll.bind(dom.document);
 let source='https://foreign.example/goods.html?goods_id=123',currency='MYR';const node=value=>({value,getBoundingClientRect:()=>({height:10})});
 dom.document.querySelectorAll=s=>s==='#source-link'?[node(source)]:s==='#currency-label'?[node(currency)]:original(s);
 const readback=clone(dom.spec);readback.fields.source_key={selector:'#source-link',property:'value',transform:{kind:'source_key_from_url',platform:'pdd'}};readback.fields.currency={selector:'#currency-label',property:'value',transform:{kind:'currency_label'}};
 globalThis.document=dom.document;globalThis.location={href:'https://erp.example/draft?id=456'};globalThis.getComputedStyle=()=>({visibility:'visible'});
 try{
  await assert.rejects(make().runListingSnapshot({pageId:1,identity:{source_key:'pdd:123',draft_id:'456'},readback,stableMs:0}),/platform|source/i);
  source='https://mobile.yangkeduo.com/goods.html?goods_id=123';currency='Unknown money';await assert.rejects(make().runListingSnapshot({pageId:1,identity:{source_key:'pdd:123',draft_id:'456'},readback,stableMs:0}),/currency/i);
 }finally{Object.assign(globalThis,previous);}
});

test('detail binding refuses duplicate source IDs ambiguous row fingerprints and changed option images',async()=>{
 const f=fixture(),e=detailFixture(f),duplicate=clone(e);duplicate.response.bean.itemInfo.model.push(clone(duplicate.response.bean.itemInfo.model[0]));assert.throws(()=>f.api.prepareDraftDetailEvidence(duplicate),/SKU|mapping/i);
 const dom=domReadback(f),original=dom.document.querySelectorAll.bind(dom.document),table=original('.sku-table')[0],oldRows=table.querySelectorAll.bind(table),previous={document:globalThis.document,location:globalThis.location,getComputedStyle:globalThis.getComputedStyle};
 const node=value=>({value,getBoundingClientRect:()=>({height:10}),getAttribute:()=>value});let image=f.plan.images[1],options=['Blue - 1 Piece'],imageList=null;
 table.querySelectorAll=s=>oldRows(s).map(row=>({...row,querySelectorAll:k=>k==='.source-price'?[node('6.7')]:row.querySelectorAll(k)}));
 dom.document.querySelectorAll=s=>s==='.option-input'?options.map(node):s==='.option-image'?(imageList??[image]).map(node):original(s);
 const readback=clone(dom.spec);delete readback.sku.source_sku_id;readback.sku.source_price={selector:'.source-price',property:'value'};readback.sku.optionGroups=[{selector:'.option-input',property:'value',imagesSelector:'.option-image'}];
 globalThis.document=dom.document;globalThis.location={href:'https://erp.example/draft?id=456'};globalThis.getComputedStyle=()=>({visibility:'visible'});
 try{
  const make=()=>createErpStages({helpers:{toolValue:x=>x},controls:{},executor:createStageExecutor({call:async(_,a)=>Function('return ('+a.function+')()')()})});
  await assert.rejects(make().runListingSnapshot({pageId:1,identity:{source_key:'pdd:123',draft_id:'456'},readback,detailEvidence:f.api.prepareDraftDetailEvidence(e),stableMs:0}),/option|image/i);
  const ambiguous=clone(e),item=ambiguous.response.bean.itemInfo;item.tierVariation[0].optionList.push({option:'Same facts other SKU',image:{imageUrl:f.plan.images[0]}});item.model.push({...clone(item.model[0]),sourceModelId:'1',modelName:'Same facts other SKU',tierIndex:[1]});
  options=['Blue - 1 Piece','Same facts other SKU'];imageList=[f.plan.images[0],f.plan.images[0]];delete readback.sku.totalEnabled;
  const currentRows=table.querySelectorAll.bind(table);table.querySelectorAll=selector=>{const real=currentRows(selector).filter(row=>row.getBoundingClientRect().top>=0)[0];return [real,{...real,getBoundingClientRect:()=>({height:20,top:50,bottom:70})}];};
  await assert.rejects(make().runListingSnapshot({pageId:1,identity:{source_key:'pdd:123',draft_id:'456'},readback,detailEvidence:f.api.prepareDraftDetailEvidence(ambiguous),stableMs:0}),/unique|mapping/i);
 }finally{Object.assign(globalThis,previous);}
});


test('tier association rejects swapped finance and switch groups even when all global option inputs and images still match',async()=>{
 const f=fixture(),dom=domReadback(f),e=detailFixture(f),item=e.response.bean.itemInfo;
 item.tierVariation[0].optionList.push({option:'Red - 1 Piece',image:{imageUrl:f.plan.images[1]}});item.model.push({...clone(item.model[0]),sourceModelId:'1',modelName:'Red - 1 Piece',tierIndex:[1],modelStatus:'0',priceInfo:[{currency:'MYR',originalPrice:77,currentPrice:8,sourceCurrentPrice:8,sourceCurrency:'CNY'}]});
 const previous={document:globalThis.document,location:globalThis.location,getComputedStyle:globalThis.getComputedStyle},original=dom.document.querySelectorAll.bind(dom.document),table=original('.sku-table')[0];let swapped=true;
 const node=value=>({value,innerText:String(value),getBoundingClientRect:()=>({height:10}),getAttribute:()=>String(value)}),row=(index)=>({getBoundingClientRect:()=>({height:20,top:10+index*25,bottom:30+index*25}),querySelectorAll:selector=>{const financial=swapped?1-index:index,values={'.label':index===0?'蓝色 - 1件':'红色 - 1件','.price':financial===0?67.52:77,'.source-price':financial===0?6.7:8,'.stock':1000};return selector==='.enabled'?[{...node(''),checked:financial===0}]:Object.hasOwn(values,selector)?[node(values[selector])]:[];}});
 table.querySelectorAll=()=>[row(0),row(1)];dom.document.querySelectorAll=selector=>selector==='.option-input'?['Blue - 1 Piece','Red - 1 Piece'].map(node):selector==='.option-image'?f.plan.images.slice(0,2).map(node):selector==='.option-display'?['蓝色 - 1件','红色 - 1件'].map(node):original(selector);
 const readback=clone(dom.spec);delete readback.sku.source_sku_id;delete readback.sku.image_url;readback.sku.source_price={selector:'.source-price',property:'value'};readback.sku.label={selector:'.label',property:'innerText'};readback.sku.rowOptionLabels=[{selector:'.label',property:'innerText'}];readback.sku.optionGroups=[{selector:'.option-input',property:'value',imagesSelector:'.option-image',displayLabelsSelector:'.option-display'}];
 globalThis.document=dom.document;globalThis.location={href:'https://erp.example/draft?id=456'};globalThis.getComputedStyle=()=>({visibility:'visible'});
 const make=()=>createErpStages({helpers:{toolValue:x=>x},controls:{},executor:createStageExecutor({call:async(_,a)=>Function('return ('+a.function+')()')()})});
 try{
  const detailEvidence=f.api.prepareDraftDetailEvidence(e);await assert.rejects(make().runListingSnapshot({pageId:1,identity:{source_key:'pdd:123',draft_id:'456'},readback,detailEvidence,stableMs:0}),/SKU|tier|detail|price/i);
  swapped=false;const result=await make().runListingSnapshot({pageId:1,identity:{source_key:'pdd:123',draft_id:'456'},readback,detailEvidence,stableMs:0});assert.equal(result.results.read_current_listing.detail_verification.options_and_all_sku_rows,true);assert.equal(result.results.read_current_listing.sku_mapping[0].source_sku_id,'0');assert.equal(result.results.read_current_listing.sku_mapping[0].display_label,'蓝色 - 1件');
  delete readback.sku.rowOptionLabels;delete readback.sku.optionGroups[0].displayLabelsSelector;
  const unresolved=await make().runListingSnapshot({pageId:1,identity:{source_key:'pdd:123',draft_id:'456'},readback,detailEvidence,stableMs:0});assert.equal(unresolved.results.read_current_listing.detail_verification.options_and_all_sku_rows,false);assert.equal(unresolved.results.read_current_listing.sku_mapping[0].source_sku_id,null);assert.ok(unresolved.results.read_current_listing.observation_gaps.includes('detail.row_option_association'));
 }finally{Object.assign(globalThis,previous);}
});


test('an independently reviewed description image must have its own readable decode proof before final readiness',()=>{
 const f=fixture(),url='https://images.example/description-only.jpg';f.plan.description_images=[url];f.plan.image_manifest.push({url,content_sha256:'b'.repeat(64)});f.review.approved_plan=clone(f.plan);f.review.image_review.items=clone(f.plan.image_manifest);
 const prepared=f.api.prepareListingPlan({plan:f.plan,review:f.review}),observed={...f.observed,description_images:[url]};
 for(const description_image_status of [undefined,[],[{url,complete:false,natural_width:0,natural_height:0}],[{url,complete:true,natural_width:800,natural_height:0}],[{url:'https://images.example/unreviewed.jpg',complete:true,natural_width:800,natural_height:800}]])assert.throws(()=>f.api.verifyListingReadback({prepared,observed:{...observed,description_image_status},listingReview:f.listingReview}),/description|image|readable/i);
 assert.equal(f.api.verifyListingReadback({prepared,observed:{...observed,description_image_status:[{url,complete:true,natural_width:800,natural_height:800}]},listingReview:f.listingReview}).ready_to_publish,true);
});


test('normal strict preflight accepts the observed div/options/detail adapter but still requires complete configuration and all nine checks',async()=>{
 const f=fixture(),dom=domReadback(f),e=detailFixture(f),previous={document:globalThis.document,location:globalThis.location,getComputedStyle:globalThis.getComputedStyle};
 f.plan.sku_mapping[0].source_sku_id='0';f.review.approved_plan=clone(f.plan);
 const original=dom.document.querySelectorAll.bind(dom.document),table=original('.sku-table')[0],oldRows=table.querySelectorAll.bind(table),node=value=>({value,innerText:String(value),getBoundingClientRect:()=>({height:10}),getAttribute:()=>String(value)}),switchNode=enabled=>({...node(''),getAttribute:n=>n==='class'?'t-switch t-size-m'+(enabled?' t-is-checked':''):null});
 table.querySelectorAll=selector=>oldRows(selector).map(row=>({...row,querySelectorAll:s=>s==='.enabled'?[switchNode(true)]:s==='.source-price'?[node('6.7')]:s==='.label'?[node('蓝色 - 1件')]:row.querySelectorAll(s)}));
 dom.document.querySelectorAll=s=>s==='.option-input'?[node('Blue - 1 Piece')]:s==='.option-image'?[node(f.plan.images[0])]:s==='.option-display'?[node('蓝色 - 1件')]:s==='#multi-switch'?[switchNode(false)]:original(s);
 const readback=clone(dom.spec);delete readback.sku.source_sku_id;delete readback.sku.totalEnabled;delete readback.sku.image_url;
 readback.sku.enabled={selector:'.enabled',attribute:'class',transform:{kind:'boolean_class',checked_class:'t-is-checked'}};readback.fields.multi_country={selector:'#multi-switch',attribute:'class',transform:{kind:'boolean_class',checked_class:'t-is-checked'}};
 readback.sku.source_price={selector:'.source-price',property:'value'};readback.sku.label={selector:'.label',property:'innerText'};readback.sku.rowOptionLabels=[{selector:'.label',property:'innerText'}];readback.sku.optionGroups=[{selector:'.option-input',property:'value',imagesSelector:'.option-image',displayLabelsSelector:'.option-display'}];
 globalThis.document=dom.document;globalThis.location={href:'https://erp.example/draft?id=456'};globalThis.getComputedStyle=()=>({visibility:'visible'});let calls=0;
 const make=()=>createErpStages({helpers:{toolValue:x=>x},controls:{},executor:createStageExecutor({call:async(name,a)=>{assert.ok(name.endsWith('evaluate_script'));calls++;return Function('return ('+a.function+')()')();}})});
 try{
  const api=make(),prepared=api.prepareListingPlan({plan:f.plan,review:f.review}),detailEvidence=api.prepareDraftDetailEvidence(e),args={pageId:1,prepared,readback,savedLogistics:dom.savedLogistics,listingReview:f.listingReview,detailEvidence,timeoutMs:100,stableMs:0};
  const result=await api.runListingPreflight(args);assert.equal(result.results.pre_publish_guard.ready_to_publish,true);assert.equal(result.results.read_current_listing.sku_mapping[0].source_sku_id,'0');assert.equal(result.results.read_current_listing.detail_verification.options_and_all_sku_rows,true);assert.equal(calls,1);assert.equal(result.mode,'validate');
  const missing=clone(readback);delete missing.fields.price_template;delete missing.fields.warehouse;await assert.rejects(make().runListingPreflight({...args,readback:missing}),/unresolved.*price_template|configuration|observation gaps/i);
  await assert.rejects(make().runListingPreflight({...args,listingReview:{...f.listingReview,checks:{...f.listingReview.checks,images_visual:'not_checked'}}}),/check|review/i);
  const unbound=clone(readback);delete unbound.sku.rowOptionLabels;delete unbound.sku.optionGroups[0].displayLabelsSelector;await assert.rejects(make().runListingPreflight({...args,readback:unbound}),/detail|association|observation gaps/i);
 }finally{Object.assign(globalThis,previous);}
});
test('fresh draft preparation binds every recommended enabled SKU and rejects a missing variant', () => {
  const content = { draft_id: '700', logistics: { weight_kg: 0.18 }, source_skus: [
    { source_sku_id: '101', recommended: true, specs: [{ value: 'Blue' }] },
    { source_sku_id: '0_4', recommended: true, specs: [{ value: 'Grey' }] }
  ] };
  const model = [{ modelStatus: 1, modelName: 'Blue', sourceModelId: '101' },
    { modelStatus: 1, modelName: 'Grey', sourceModelId: '0_4' }];
  const raw = { bean: { id: '700', itemInfo: { model, weight: 0.2,
    dimension: { packageLength: 12, packageWidth: 8, packageHeight: 4 } } } };
  const result = draftPreparation.nativeDraftPreparation(content, raw);
  assert.deepEqual(result.skuMapping.map(row => row.source_sku_id), ['101', '0_4']);
  assert.equal(result.needsLogisticsSave, true);
  assert.deepEqual(result.logistics, { weight_kg: 0.18, dimensions_cm: [12, 8, 4] });
  model.pop();
  assert.throws(() => draftPreparation.nativeDraftPreparation(content, raw), /SKU coverage/);
});

test('five colour options keep distinct Malay names and their original source SKU and cost after save', () => {
  const colors = ['绿色', '浅蓝', '咖色', '蓝色', '黄色'];
  const labels = colors.map(color => '加厚长绒擦洗手套：大量起泡省清洁液+双面使用-' + color);
  const expected = ['Hijau', 'Biru Muda', 'Coklat', 'Biru', 'Kuning'];
  const model = labels.map((modelName, index) => ({ modelName, sourceModelName: modelName, modelStatus: '1', tierIndex: [index],
    sourceModelId: String(index), priceInfo: [{ currency: 'MYR', sourceCurrency: 'CNY', sourceOriginalPrice: 5.8 }] }));
  const raw = { bean: { id: '700', itemInfo: { model, weight: 0.18,
    tierVariation: [{ name: '颜色', optionList: labels.map(option => ({ option })) }],
    dimension: { packageLength: 12, packageWidth: 8, packageHeight: 4 } } } };
  const content = { draft_id: '700', logistics: { weight_kg: 0.18 }, source_skus: model.map(sku => ({
    source_sku_id: null, recommended: true, cost_cny: 5.8, specs: [{ dimension: '颜色', value: sku.modelName }]
  })) };

  const prepared = draftPreparation.nativeDraftPreparation(content, raw);
  assert.deepEqual(prepared.optionChanges.map(row => [row.tier, row.index, row.label]),
    [[0, 0, 'Hijau'], [0, 1, 'Biru Muda'], [0, 2, 'Coklat'], [0, 3, 'Biru'], [0, 4, 'Kuning']]);
  assert.deepEqual(prepared.skuMapping.map(row => [row.source_sku_id, row.label, row.cost_cny]),
    [['0', 'Hijau', 5.8], ['1', 'Biru Muda', 5.8], ['2', 'Coklat', 5.8], ['3', 'Biru', 5.8], ['4', 'Kuning', 5.8]]);
  assert.deepEqual(raw.bean.itemInfo.tierVariation[0].optionList.map(row => row.option), labels);

  raw.bean.itemInfo.tierVariation[0].optionList.forEach((option, i) => { option.option = expected[i]; });
  model.forEach((sku, i) => { sku.modelName = expected[i]; });
  const resumed = draftPreparation.nativeDraftPreparation(content, raw);
  assert.deepEqual(resumed.optionChanges, []);
  assert.deepEqual(resumed.skuMapping, prepared.skuMapping);

  const reviewed = { ...content, sku_option_labels: [
    { dimension: '颜色', source_value: labels[1], label: 'Biru' }
  ] };
  assert.throws(() => draftPreparation.nativeDraftPreparation(reviewed, raw), /duplicate.*option/i);
});

test('unavailable variants are addressed by their new option labels after native renames', () => {
  const raw = { bean: { id: '701', itemInfo: {
    model: [
      { modelName: '蓝色', modelStatus: '1', tierIndex: [0], sourceModelId: '0' },
      { modelName: '浅灰色', modelStatus: '0', tierIndex: [1], sourceModelId: '1' }
    ],
    tierVariation: [{ name: '颜色', optionList: [{ option: '蓝色' }, { option: '浅灰色' }] }],
    dimension: { packageLength: 12, packageWidth: 8, packageHeight: 4 } } } };
  const content = { draft_id: '701', logistics: { weight_kg: 0.18 }, source_skus: [
    { source_sku_id: '0', recommended: true, specs: [{ dimension: '颜色', value: '蓝色' }] },
    { source_sku_id: '1', recommended: false, specs: [{ dimension: '颜色', value: '浅灰色' }] }
  ], sku_option_labels: [{ dimension: '颜色', source_value: '浅灰色', label: 'Kelabu Muda' }] };

  const result = draftPreparation.nativeDraftPreparation(content, raw);
  assert.deepEqual(result.unavailable, [['Kelabu Muda']]);
  assert.deepEqual(result.skuMapping.map(row => row.source_sku_id), ['0']);
});

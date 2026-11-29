import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {existsSync} from 'node:fs';
import {createBrowserHelpers} from '../src/browser-steps.mjs';
const file=new URL('../src/control-adapters.mjs',import.meta.url);
const api=existsSync(file)?await import(file):{};
const h=createBrowserHelpers();
const make=()=>{assert.equal(typeof api.createControlAdapters,'function','missing control adapter factory');return api.createControlAdapters(h);};
const value=x=>({content:[{type:'text',text:'```json\n'+JSON.stringify(x)+'\n```'}]});
const content=x=>({content:[{type:'text',text:x}]});
const visible=e=>Object.assign(e,{getBoundingClientRect:()=>({height:10}),getClientRects:()=>[1]});
function harness(document,{native=()=>content('ok'),snapshot=()=>content(''),platform='Win32',platformData=null}={}){
 let clock=0;const calls=[];
 const context={document,navigator:{platform,...(platformData?{userAgentData:{platform:platformData}}:{})},getComputedStyle:()=>({visibility:'visible'}),Date:class extends Date{static now(){return clock;}},setTimeout:(fn,ms)=>{clock+=ms;fn();}};
 const runner=h.createCheckedRunner(async(name,args)=>{
  calls.push({name,args});
  if(name.endsWith('evaluate_script'))return value(await vm.runInNewContext('('+args.function+')()',context));
  if(name.endsWith('take_snapshot'))return snapshot();
  return native(name,args);
 });
 return {runner,calls};
}
test('control factory survives serialization and exposes fixed adapters',()=>{
 const a=make();for(const k of ['fillFields','waitDialog','selectCascade','clickText','setDateRange'])assert.equal(typeof a[k],'function');
 const b=vm.runInNewContext('('+api.createControlAdapters.toString()+')(h)',{h});assert.equal(typeof b.fillFields,'function');
});
test('a checked inner radio still activates the TDesign label and verifies the rendered mode',async()=>{
 const selector='main input[type="radio"][value="DIRECT_DISCOUNT"]';
 let rendered=false,labelClicks=0;
 const label=visible({classList:{contains:name=>name==='t-is-checked'&&rendered},click(){labelClicks++;rendered=true;}});
 const input={value:'DIRECT_DISCOUNT',checked:true,disabled:false,closest:()=>label,click(){assert.fail('The inner input cannot select the application mode');}};
 const {runner}=harness({querySelectorAll:css=>css===selector?[input]:[]});
 const result=await make().selectRadio(runner,{pageId:1,selector});
 assert.equal(labelClicks,1);
 assert.deepEqual(result,{value:'DIRECT_DISCOUNT',checked:true});
});
test('the store cascade selects a verified translated platform label and checks the canonical field value',async()=>{
 const input=visible({value:'',disabled:false,click(){}});
 const platform=visible({innerText:'抖音',getAttribute:()=>null,classList:{contains:()=>false},click(){input.value='Tiktok';}});
 const menu=visible({querySelectorAll:()=>[platform]});
 const panel=visible({querySelectorAll:()=>[menu]});
 const {runner}=harness({querySelectorAll:selector=>selector==='#shop'?[input]:[panel]});
 await make().selectCascade(runner,{pageId:1,selector:'#shop',labels:['Tiktok'],expected:'Tiktok',expandWith:'menu_hover',aliases:{Tiktok:['抖音']},timeoutMs:250});
 assert.equal(input.value,'Tiktok');
});
test('numeric field is natively cleared before batched filling and blurred before normalized readback',async()=>{
 const a=make(),events=[];let selected=false;
 const input=visible({value:'1',tagName:'INPUT',disabled:false,readOnly:false,type:'text',focus(){doc.activeElement=this;events.push('focus');},setSelectionRange(){events.push('dom-select');},blur(){events.push('blur');this.value=String(Number(this.value));}});
 const doc={querySelectorAll:s=>s==='#weight'?[input]:[]};
 const x=harness(doc,{native:(name,args)=>{if(name.endsWith('click')){assert.equal(args.uid,'current-weight');events.push('click');}if(name.endsWith('press_key')){if(args.key==='Control+A'){selected=true;events.push('select-all');}else{assert.equal(selected,true);assert.equal(args.key,'Backspace');input.value='';events.push('clear');}}if(name.endsWith('fill_form')){assert.equal(input.value,'');input.value=args.elements[0].value;events.push('fill');}return content('ok');}});
 const out=await a.fillFields(x.runner,{pageId:1,fields:[{uid:'current-weight',selector:'#weight',value:'0.45',numeric:true}]});
 assert.equal(out.fields[0].value,'0.45');assert.deepEqual(events,['focus','click','select-all','clear','fill','blur']);
});
test('multiple inputs use one fill_form call after normal clearing',async()=>{
 const a=make();let focused;
 const inputs=['#a','#b'].map((s,i)=>visible({value:'old',tagName:'INPUT',focus(){focused=i;doc.activeElement=this;},setSelectionRange(){},blur(){}}));
 const doc={querySelectorAll:s=>s==='#a'?[inputs[0]]:s==='#b'?[inputs[1]]:[]};
 const x=harness(doc,{native:(name,args)=>{if(name.endsWith('press_key')&&args.key==='Backspace')inputs[focused].value='';if(name.endsWith('fill_form'))args.elements.forEach((v,i)=>inputs[i].value=v.value);return content('ok');}});
 await a.fillFields(x.runner,{pageId:1,fields:[{uid:'a',selector:'#a',value:'new-a'},{uid:'b',selector:'#b',value:'new-b'}]});
 assert.equal(x.calls.filter(c=>c.name.endsWith('fill_form')).length,1);
});
function formattedPriceField({platform='Win32',platformData=null,selectAllWorks=true,selectAllError=false,clickFocusWorks=true}={}) {
 const events=[];
 const input=visible({value:'32.80',tagName:'INPUT',disabled:false,readOnly:false,type:'text',selectionStart:5,selectionEnd:5,
  focus(){doc.activeElement=this;this.selectionStart=this.selectionEnd=this.value.length;},
  // The observed formatting/focus behavior overwrites a DOM-created selection.
  setSelectionRange(_start,end){this.selectionStart=this.selectionEnd=end;events.push('dom-selection-reset');},
  blur(){events.push('blur');this.value=Number(this.value).toFixed(2);}
 });
 const doc={querySelectorAll:s=>s==='#source-price'?[input]:[]};
 const x=harness(doc,{platform,platformData,native:(name,args)=>{
  if(name.endsWith('click')){assert.equal(args.uid,'source-price');if(clickFocusWorks)input.focus();else doc.activeElement={};events.push('click');}
  if(name.endsWith('press_key')){
   events.push(args.key);
   if(args.key==='Control+A'||args.key==='Meta+A'){
    if(selectAllError)return {isError:true,content:[{type:'text',text:'Error: Native select-all denied'}]};
    if(selectAllWorks){input.selectionStart=0;input.selectionEnd=input.value.length;}
   }
   if(args.key==='Backspace'){
    const start=input.selectionStart===input.selectionEnd?Math.max(0,input.selectionStart-1):input.selectionStart;
    input.value=input.value.slice(0,start)+input.value.slice(input.selectionEnd);input.selectionStart=input.selectionEnd=start;
   }
  }
  if(name.endsWith('fill_form')){assert.equal(input.value,'','native deletion must empty the formatted field before filling');assert.equal(args.elements.length,1);input.value=args.elements[0].value;events.push('fill');}
  return content('ok');
 }});
 return {...x,input,events};
}
for(const [platform,key] of [['Win32','Control+A'],['MacIntel','Meta+A'],['Linux x86_64','Control+A']])test('formatted field survives DOM selection reset using native select-all on '+platform,async()=>{
 const a=make(),x=formattedPriceField({platform});
 const out=await a.fillFields(x.runner,{pageId:1,fields:[{uid:'source-price',selector:'#source-price',value:'9.90',numeric:true}],timeoutMs:250});
 assert.equal(x.input.value,'9.90');assert.equal(out.fields[0].value,'9.90');
 assert.deepEqual(x.events,['click',key,'Backspace','fill','blur']);
});
test('formatted field prefers the observed browser UA platform over the legacy platform',async()=>{
 const a=make(),x=formattedPriceField({platform:'Win32',platformData:'macOS'});
 await a.fillFields(x.runner,{pageId:1,fields:[{uid:'source-price',selector:'#source-price',value:'9.90',numeric:true}],timeoutMs:250});
 assert.deepEqual(x.events,['click','Meta+A','Backspace','fill','blur']);
});
test('native select-all failure stops before deletion or filling and blocks later writes',async()=>{
 const a=make(),x=formattedPriceField({selectAllError:true});
 await assert.rejects(a.fillFields(x.runner,{pageId:1,fields:[{uid:'source-price',selector:'#source-price',value:'9.90',numeric:true}],timeoutMs:250}),/Native select-all denied/);
 assert.equal(x.input.value,'32.80');assert.equal(x.events.includes('Backspace'),false);assert.equal(x.events.includes('fill'),false);
 await assert.rejects(x.runner.step('publish',{}),/blocked/i);
});
test('native click focus mismatch stops before select-all, deletion or filling',async()=>{
 const a=make(),x=formattedPriceField({clickFocusWorks:false});
 await assert.rejects(a.fillFields(x.runner,{pageId:1,fields:[{uid:'source-price',selector:'#source-price',value:'9.90',numeric:true}],timeoutMs:250}),/focus mismatch/i);
 assert.equal(x.input.value,'32.80');assert.deepEqual(x.events,['click']);
 await assert.rejects(x.runner.step('publish',{}),/blocked/i);
});
test('ignored native select-all still fails the original empty-value guard before filling',async()=>{
 const a=make(),x=formattedPriceField({selectAllWorks:false});
 await assert.rejects(a.fillFields(x.runner,{pageId:1,fields:[{uid:'source-price',selector:'#source-price',value:'9.90',numeric:true}],timeoutMs:250}),/Native clear timeout/);
 assert.equal(x.input.value,'32.8');assert.equal(x.events.includes('fill'),false);
 await assert.rejects(x.runner.step('publish',{}),/blocked/i);
});
test('unobserved browser keyboard platform stops before native mutations',async()=>{
 const a=make(),x=formattedPriceField({platform:''});
 await assert.rejects(a.fillFields(x.runner,{pageId:1,fields:[{uid:'source-price',selector:'#source-price',value:'9.90',numeric:true}],timeoutMs:250}),/keyboard platform/i);
 assert.equal(x.input.value,'32.80');assert.equal(x.calls.some(c=>c.name.endsWith('click')||c.name.endsWith('press_key')||c.name.endsWith('fill_form')),false);
});
test('wrong final input value fail-stops the runner before later writes',async()=>{
 const a=make();const input=visible({value:'1',tagName:'INPUT',focus(){doc.activeElement=this;},setSelectionRange(){},blur(){this.value='1';}});
 const doc={querySelectorAll:()=>[input]};
 const x=harness(doc,{native:(name,args)=>{if(name.endsWith('press_key')&&args.key==='Backspace')input.value='';return content('ok');}});
 await assert.rejects(a.fillFields(x.runner,{pageId:1,fields:[{uid:'a',selector:'#a',value:'0.45',numeric:true}],timeoutMs:250}),/timeout|readback/i);
 await assert.rejects(x.runner.step('publish',{}),/blocked/i);
});
test('ambiguous/disabled inputs stop before native mutations',async()=>{
 const a=make();const input=visible({value:'old',tagName:'INPUT',disabled:true});
 for(const list of [[input],[input,input]]){const x=harness({querySelectorAll:()=>list});await assert.rejects(a.fillFields(x.runner,{pageId:1,fields:[{uid:'a',selector:'#a',value:'x'}]}));assert.equal(x.calls.some(c=>c.name.endsWith('press_key')||c.name.endsWith('fill_form')),false);}
});
test('dialog waits for actual required controls rather than a cached title',async()=>{
 const a=make();let reads=0;
 const dialog=visible({innerText:'添加产品',querySelector:s=>s==='#ready'&&reads>2?{}:null});
 const x=harness({querySelectorAll:()=>{reads++;return [dialog];}});
 const out=await a.waitDialog(x.runner,{pageId:1,text:'添加产品',readySelector:'#ready',stableMs:100,timeoutMs:600});
 assert.equal(out.visible,true);assert.ok(reads>2);
});
test('dialog hidden waits and failures never click another control',async()=>{
 const a=make(),dialog=visible({innerText:'添加产品'});const x=harness({querySelectorAll:()=>[dialog]});
 await assert.rejects(a.waitDialog(x.runner,{pageId:1,text:'添加产品',visible:false,timeoutMs:200}),/timeout/);assert.equal(x.calls.length,1);
});
test('exact text click rejects ambiguous and disabled controls',async()=>{
 const a=make();const button=visible({innerText:'保存',disabled:true,click(){throw Error('must not click');}});
 const root=visible({querySelectorAll:()=>[button]});const x=harness({querySelectorAll:()=>[root]});
 await assert.rejects(a.clickText(x.runner,{pageId:1,text:'保存'}),/disabled|unavailable/i);
 const y=harness({querySelectorAll:()=>[visible({querySelectorAll:()=>[button,button]})]});await assert.rejects(a.clickText(y.runner,{pageId:1,text:'保存'}),/ambiguous/i);
});
test('invalid dates and reversed date ranges are rejected before any tool',async()=>{
 const a=make(),x=harness({querySelectorAll:()=>[]});
 for(const dates of [['2026-02-30 12:00:00','2026-03-03 12:00:00'],['2026-11-13 12:00:00','2026-11-10 12:00:00'],['bad','bad']])await assert.rejects(a.setDateRange(x.runner,{pageId:1,dates}));
 assert.equal(x.calls.length,0);
});
function calendar(initial=['2026-11-10 12:15:00','2026-11-13 12:15:00'],o={}) {
 const dates=initial.map(value=>visible({value,disabled:!!o.disabledInput,readOnly:false,tagName:'INPUT'}));let active=-1,panel=o.initialPanel?{year:2026,month:11,day:10,time:['12','15','00']}:null;const events=[];
 const value=()=>[panel.year,String(panel.month).padStart(2,'0'),String(panel.day).padStart(2,'0')].join('-')+' '+panel.time.join(':');
 const update=()=>{dates[active].value=value();};
 const root=visible({className:o.single?'t-date-picker__panel':'t-date-range-picker__panel',closest:()=>root,querySelector:s=>s==='.t-date-picker__panel-time-viewer'?visible({get innerText(){return o.staleText?'00:00:00':panel.time.join(':');}}):null,querySelectorAll(s){
  if(s==='input'||s==='.t-date-picker__header-controller input')return [{value:panel.month+' 月'},{value:String(panel.year)}];
  const arrow=direction=>visible({disabled:false,querySelector:()=>({getAttribute:()=> 't-icon-chevron-'+direction}),click(){events.push('month-'+direction);panel.month+=direction==='right'?1:-1;if(panel.month===13){panel.month=1;panel.year++;}if(panel.month===0){panel.month=12;panel.year--;}}});
  if(s==='button')return [arrow('left'),arrow('right')];
  if(s==='.t-pagination-mini__next')return [arrow('right')];
  if(s==='.t-pagination-mini__prev')return [arrow('left')];
  if(s==='td[type="current-month"]')return Array.from({length:new Date(Date.UTC(panel.year,panel.month,0)).getUTCDate()},(_,i)=>({innerText:o.staleText?'1':String(i+1),className:o.disabledDay===i+1?'t-is-disabled':'',getAttribute:()=>null,click(){panel.day=i+1;update();events.push('day-'+(i+1));}}));
  if(s==='ul.t-time-picker__panel-body-scroll'||s==='.t-time-picker__panel-body-scroll')return [24,60,60].map((len,col)=>{const children=Array.from({length:len},(_,i)=>({innerText:String(i).padStart(2,'0'),get className(){return (Number(panel.time[col])===i?'t-is-current ':'')+(o.disabledTime===col+':'+i?'t-is-disabled':'');},getAttribute:()=>null,scrollIntoView(){this.scrolled=true;events.push('scroll-'+col+'-'+i);},click(){assert.equal(this.scrolled,true,'offscreen time option must scroll first');if(o.ignoreTime!==col)panel.time[col]=String(i).padStart(2,'0');if(!o.inputTimeStale)update();events.push('time-'+col+'-'+i);}}));return {children,querySelector:s=>s==='.t-is-current'?children.find(e=>e.className.includes('t-is-current')):null};});
  return [];
 }});
 const document={querySelectorAll:s=>s==='input[placeholder="请选择日期"]'||s==='main input[placeholder="请选择日期"]'?dates:s==='.t-popup__content'||s==='.t-date-picker__panel-content'||s==='.t-date-range-picker__panel,.t-date-picker__panel'?(panel?(o.duplicatePanels?[root,root]:[root]):[]):s==='.t-date-picker__panel-time-viewer'?(panel?[visible({})]:[]):[]};
 const heading=()=>`uid=outside ${o.headingRole??'StaticText'} "基本信息"`+(o.duplicateHeading?'\nuid=other "基本信息"':'');
 const x=harness(document,{snapshot:()=>content(panel?'uid=confirm button "确定"'+(o.confirmDisabled?' disabled':'')+'\n'+heading():'uid=start textbox "请选择日期"\nuid=end textbox "请选择日期"\n'+heading()),native:(name,args)=>{
  if(name.endsWith('click')){
   if(args.uid==='start'||args.uid==='end'){active=args.uid==='start'?0:1;const [ymd,time]=(dates[active].value||initial[active]).split(' '),[year,month,day]=ymd.split('-').map(Number);panel={year,month,day,time:time.split(':')};if(!o.noFocus)document.activeElement=dates[active];events.push('open-'+args.uid);}
   if(args.uid==='confirm'){dates[active].value=o.badCommit?'2026-11-10 00:00:00':value();if(o.clearOther&&active===0)dates[1].value='';events.push('confirm');if(o.single)panel=null;}
   if(args.uid==='outside'){if(!o.staysOpen)panel=null;events.push('outside');}
  }return content('ok');
 }});
 return {...x,events,dates};
}
test('calendar crosses six months and year using normal arrows, scrolls time items and closes natively',async()=>{
 const a=make(),x=calendar();
 const out=await a.setDateRange(x.runner,{pageId:1,dates:['2026-11-10 12:02:03','2027-05-10 12:02:03']});
 assert.deepEqual([...out.dates],['2026-11-10 12:02:03','2027-05-10 12:02:03']);
 assert.equal(x.events.filter(e=>e==='month-right').length,6);assert.equal(x.events.filter(e=>e==='confirm').length,2);assert.equal(x.events.filter(e=>e==='outside').length,2);
 assert.deepEqual(x.events.filter(e=>e.startsWith('open-')),['open-end','open-start']);
});
test('right-moving three-day range sets start before end and waits for both exact values',async()=>{
 const a=make(),x=calendar(['2026-11-10 12:00:00','2026-11-13 12:00:00']);
 await a.setDateRange(x.runner,{pageId:1,dates:['2026-11-10 12:02:03','2026-11-13 12:02:03']});
 assert.deepEqual(x.events.filter(e=>e.startsWith('open-')),['open-start','open-end']);
});
test('unchanged dates are read back without reopening or confirming the form',async()=>{
 const a=make(),x=calendar();await a.setDateRange(x.runner,{pageId:1,dates:['2026-11-10 12:15:00','2026-11-13 12:15:00']});assert.deepEqual(x.events,[]);
});
test('unchanged dates with an initially open popup fail-stop without reopening, confirming or saving',async()=>{
 const a=make(),x=calendar(undefined,{initialPanel:true});
 await assert.rejects(a.setDateRange(x.runner,{pageId:1,dates:['2026-11-10 12:15:00','2026-11-13 12:15:00'],timeoutMs:300}),/Date readback timeout/);
 assert.deepEqual(x.events,[]);await assert.rejects(x.runner.step('save',{}),/blocked/i);
});
test('unexpected long calendar navigation fail-stops before day selection or confirmation',async()=>{
 const a=make(),x=calendar();
 await assert.rejects(a.setDateRange(x.runner,{pageId:1,dates:['2028-11-10 12:02:03','2028-11-13 12:02:03']}),/12months/);
 await assert.rejects(x.runner.step('publish',{}),/blocked/);
 assert.equal(x.events.includes('confirm'),false);
});
for(const single of [false,true])test('observed '+(single?'single':'range')+' calendar trusts real values and selected cells despite stale translated text',async()=>{
 const a=make(),x=calendar(undefined,{single,staleText:true,headingRole:''});
 const out=await a.setDateRange(x.runner,{pageId:1,dates:['2026-11-10 12:02:03','2027-05-10 12:02:03'],timeoutMs:400});
 assert.deepEqual([...out.dates],['2026-11-10 12:02:03','2027-05-10 12:02:03']);
 assert.equal(x.events.filter(e=>e==='confirm').length,2);assert.equal(x.events.filter(e=>e==='outside').length,2);
});
test('date changes refresh the other field before skipping an initially equal end date',async()=>{
 const a=make(),x=calendar(['2026-11-10 12:00:00','2026-11-13 12:02:03'],{clearOther:true});
 await a.setDateRange(x.runner,{pageId:1,dates:['2026-11-10 12:02:03','2026-11-13 12:02:03'],timeoutMs:400});
 assert.deepEqual(x.dates.map(e=>e.value),['2026-11-10 12:02:03','2026-11-13 12:02:03']);assert.ok(x.events.includes('open-end'));
});
test('disabled observed date fields stop before any native date click',async()=>{
 const a=make(),x=calendar(undefined,{disabledInput:true});
 await assert.rejects(a.setDateRange(x.runner,{pageId:1,dates:['2026-11-10 12:02:03','2026-11-13 12:02:03'],timeoutMs:300}),/disabled|unavailable|focus/i);
 assert.equal(x.events.some(e=>e.startsWith('open-')),false);await assert.rejects(x.runner.step('save',{}),/blocked/i);
});
for(const [options,reason] of [[{confirmDisabled:true},/confirmation.*unavailable/i],[{duplicateHeading:true},/text control.*ambiguous/i]])test('date adapter refuses disabled confirmation or duplicate outside title '+JSON.stringify(options),async()=>{
 const a=make(),x=calendar(undefined,options);
 await assert.rejects(a.setDateRange(x.runner,{pageId:1,dates:['2026-11-10 12:02:03','2026-11-13 12:02:03'],timeoutMs:300}),reason);
 assert.equal(x.events.includes('confirm'),false);await assert.rejects(x.runner.step('save',{}),/blocked/i);
});
for(const [name,options,reason] of [
 ['native focus missing',{noFocus:true},/focus/i],['two visible panels',{duplicatePanels:true},/ambiguous/i],
 ['disabled day',{disabledDay:13},/day.*unavailable/i],['disabled time',{disabledTime:'1:2'},/time.*unavailable/i],
 ['selected time ignored',{ignoreTime:1},/time.*timeout/i],['input differs from selected time',{inputTimeStale:true},/time.*timeout/i],
 ['wrong committed full date',{badCommit:true},/date.*timeout|committed.*date/i],['panel remains open',{staysOpen:true},/timeout/i],
 ['outside title has wrong role',{headingRole:'button'},/text control.*missing|text control.*ambiguous/i]
])test('date adapter stops dependent writes when '+name,async()=>{
 const a=make(),x=calendar(undefined,options);
 await assert.rejects(a.setDateRange(x.runner,{pageId:1,dates:['2026-11-10 12:02:03','2026-11-13 12:02:03'],timeoutMs:300}),reason);
 await assert.rejects(x.runner.step('save',{}),/blocked/i);
 if(options.noFocus||options.duplicatePanels||options.disabledDay||options.disabledTime||options.ignoreTime!==undefined||options.inputTimeStale)assert.equal(x.events.includes('confirm'),false);
});
test('cascader hovers current non-leaf options and clicks only the selected leaf',async()=>{
 const a=make(),events=[];let depth=0;const names=['Tiktok','马来西亚','AutoRide.-MY'];
 const input=visible({value:'',disabled:false,click(){depth=1;events.push('open');}});
 const menus=()=>Array.from({length:depth},(_,i)=>visible({querySelectorAll:()=>[visible({children:[],innerText:names[i]})]}));
 const x=harness({querySelectorAll:s=>s==='#shop'?[input]:s==='.t-cascader__menu'?menus():[]},{snapshot:()=>content(names.slice(0,depth).map((v,i)=>`uid=option-${i} StaticText "${v}"`).join('\n')),native:(name,args)=>{events.push(name.split('__').at(-1)+':'+args.uid);if(name.endsWith('hover'))depth++;if(name.endsWith('click'))input.value=names.join(' / ');return content('ok');}});
 await a.selectCascade(x.runner,{pageId:1,selector:'#shop',labels:names,expected:names.join(' / ')});
 assert.deepEqual(events,['open','hover:option-0','hover:option-1','click:option-2']);
});
test('cascader accepts provider text nodes without StaticText',async()=>{
 const a=make();let depth=0;const names=['Tiktok','马来西亚','AutoRide.-MY'];
 const input=visible({value:'',disabled:false,click(){depth=1;}}),menus=()=>Array.from({length:depth},(_,i)=>visible({querySelectorAll:()=>[visible({children:[],innerText:names[i]})]}));
 const x=harness({querySelectorAll:s=>s==='#shop'?[input]:s==='.t-cascader__menu'?menus():[]},{snapshot:()=>content(names.slice(0,depth).map((v,i)=>`uid=option-${i} "${v}"`).join('\n')),native:(name)=>{if(name.endsWith('hover'))depth++;if(name.endsWith('click'))input.value=names.join(' / ');return content('ok');}});
 await a.selectCascade(x.runner,{pageId:1,selector:'#shop',labels:names,expected:'Tiktok / 马来西亚 / AutoRide.-MY'});assert.equal(input.value,'Tiktok / 马来西亚 / AutoRide.-MY');
});
for(const line of ['uid=1 StaticText "Tiktok"\nuid=2 "Tiktok"','uid=1 button "Tiktok"'])test('cascader rejects duplicate or wrong-role snapshot text: '+line,async()=>{
 const a=make(),input=visible({disabled:false,click(){}}),menu=visible({querySelectorAll:()=>[visible({children:[],innerText:'Tiktok'})]});
 const x=harness({querySelectorAll:s=>s==='#shop'?[input]:s==='.t-cascader__menu'?[menu]:[]},{snapshot:()=>content(line)});
 await assert.rejects(a.selectCascade(x.runner,{pageId:1,selector:'#shop',labels:['Tiktok'],expected:'Tiktok'}),/missing|ambiguous/i);
 assert.equal(x.calls.some(c=>c.name.endsWith('hover')||c.name.endsWith('__click')),false);await assert.rejects(x.runner.step('save',{}),/blocked/i);
});

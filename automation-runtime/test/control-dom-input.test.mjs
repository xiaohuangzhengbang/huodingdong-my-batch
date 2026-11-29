import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {createBrowserHelpers} from '../src/browser-steps.mjs';
import {createControlAdapters} from '../src/control-adapters.mjs';

const h=createBrowserHelpers();
const json=value=>({content:[{type:'text',text:'```json\n'+JSON.stringify(value)+'\n```'}]});
function domFixture(specs=[{}],{errors=[],observed=false,responseOverride}={}) {
 let clock=0;const calls=[],events=[],doc={activeElement:null};
 class Input extends EventTarget {
  constructor(spec,i){super();Object.assign(this,{tagName:'INPUT',type:'text',disabled:false,readOnly:false,hidden:false,validity:{valid:true},height:10,visibility:'visible',actual:'old',selector:'#field'+i,uid:'uid-'+i},spec);}
  get value(){return this.actual;}
  set value(v){this.actual=String(v);events.push([this.selector,'set',String(v)]);}
  getBoundingClientRect(){return {height:this.height};}
  focus(){doc.activeElement=this;events.push([this.selector,'focus']);}
  blur(){events.push([this.selector,'blur']);this.onBlur?.();doc.activeElement=null;}
  dispatchEvent(e){events.push([this.selector,e.type]);return super.dispatchEvent(e);}
  getAttribute(name){return name==='aria-disabled'&&this.ariaDisabled?'true':null;}
 }
 class Textarea extends Input {constructor(spec,i){super(spec,i);this.tagName='TEXTAREA';}}
 Object.defineProperty(Textarea.prototype,'value',Object.getOwnPropertyDescriptor(Input.prototype,'value'));
 class InputEvent extends Event {constructor(type,options){super(type,options);this.inputType=options.inputType;this.data=options.data;}}
 const fields=specs.map((s,i)=>new (s.tagName==='TEXTAREA'?Textarea:Input)(s,i));
 doc.querySelectorAll=selector=>selector==='.t-message--error,.t-form__status,.t-alert--error'?errors:fields.filter(f=>f.selector===selector);
 const context={document:doc,navigator:{platform:'Win32'},HTMLInputElement:Input,HTMLTextAreaElement:Textarea,Event,InputEvent,getComputedStyle:e=>({visibility:e.visibility??'visible'}),Date:class extends Date{static now(){return clock;}},setTimeout:(fn,ms)=>{clock+=ms;fn();}};
 const runner=h.createCheckedRunner(async(name,args)=>{
  calls.push({name,args});
  if(name.endsWith('evaluate_script')){const fn=vm.runInNewContext('('+args.function+')',context),out=await fn(...(args.args??[]).map(uid=>fields.find(f=>f.uid===uid)));return responseOverride?.(out,calls)??json(out);}
  assert.ok(observed,'DOM batch must only use evaluate_script');
  if(name.endsWith('click')){const field=fields.find(f=>f.uid===args.uid);assert.ok(field);field.focus();}
  else if(name.endsWith('press_key')){assert.ok(doc.activeElement);if(args.key==='Backspace')doc.activeElement.value='';}
  else if(name.endsWith('fill_form'))for(const target of args.elements){const field=fields.find(f=>f.uid===target.uid);field.value=target.value;field.nativeFilled=true;}
  else assert.fail('Unexpected native tool: '+name);
  return json({ok:true});
 });
 return {fields,events,calls,doc,runner,controls:createControlAdapters(h)};
}
const fill=(f,fields=[{selector:'#field0',value:'new'}],options={})=>f.controls.fillFieldsDom(f.runner,{pageId:1,fields,timeoutMs:250,...options});

test('optional DOM batch uses two tool calls and public setters with normal cancellable input/change/blur events',async()=>{
 const f=domFixture([{}, {tagName:'TEXTAREA'}]);let formValue;
 f.fields[0].addEventListener('beforeinput',e=>{assert.equal(e.cancelable,true);assert.equal(e.bubbles,true);assert.equal(e.data,'new');assert.equal(e.inputType,'insertReplacementText');});
 f.fields[0].addEventListener('input',()=>{formValue=f.fields[0].value;});
 const out=await fill(f,[{selector:'#field0',value:'new'},{selector:'#field1',value:'description'}]);
 assert.equal(formValue,'new');assert.equal(f.calls.length,2);assert.equal(out.fields.length,2);assert.deepEqual(f.fields.map(x=>x.value),['new','description']);
 assert.deepEqual(f.events.slice(0,6),[['#field0','focus'],['#field0','beforeinput'],['#field0','set','new'],['#field0','input'],['#field0','change'],['#field0','blur']]);
});
test('DOM batch adapter remains available through the existing serialized factories',()=>{
 const create=vm.runInNewContext('('+createControlAdapters.toString()+')');assert.equal(typeof create(h).fillFieldsDom,'function');assert.equal(typeof create(h).fillFields,'function');
});
test('DOM batch resolves index among visible matches and accepts normal numeric formatting on blur',async()=>{
 const f=domFixture([{selector:'.price',height:0},{selector:'.price'},{selector:'.price',onBlur(){this.actual=Number(this.actual).toFixed(2);}}]);
 const out=await fill(f,[{selector:'.price',index:1,value:'9.9',numeric:true}]);assert.equal(out.fields[0].value,'9.90');assert.deepEqual(f.fields.map(x=>x.value),['old','old','9.90']);
});
for(const [name,spec]of [['readonly',{readOnly:true}],['disabled',{disabled:true}],['hidden type',{type:'hidden'}],['invisible',{height:0}],['hidden CSS',{visibility:'hidden'}],['aria-disabled',{ariaDisabled:true}]])test('DOM batch preflight rejects '+name+' before any field mutation',async()=>{
 const f=domFixture([{},spec]);await assert.rejects(fill(f,[{selector:'#field0',value:'changed'},{selector:'#field1',value:'bad'}]),/editable|disabled|missing|unique|visible|input/i);assert.deepEqual(f.fields.map(x=>x.value),['old','old']);assert.equal(f.events.length,0);
});
test('DOM batch rejects ambiguous selectors and duplicate actual controls before mutation',async()=>{
 const f=domFixture([{selector:'.same'},{selector:'.same'}]);await assert.rejects(fill(f,[{selector:'.same',value:'bad'}]),/unique|ambiguous/i);assert.equal(f.events.length,0);
 const g=domFixture();await assert.rejects(fill(g,[{selector:'#field0',value:'a'},{selector:'#field0',index:0,value:'b'}]),/duplicate/i);assert.equal(g.events.length,0);
});
test('DOM batch validates numeric values and indexes before calling any tool',async()=>{
 for(const value of ['1e2','-1','1.2.3','', '9'.repeat(400)]){const f=domFixture();await assert.rejects(fill(f,[{selector:'#field0',value,numeric:true}]),/numeric/i);assert.equal(f.calls.length,0);}
 for(const index of [-1,0.5,null]){const f=domFixture();await assert.rejects(fill(f,[{selector:'#field0',index,value:'x'}]),/index|selector|field/i);assert.equal(f.calls.length,0);}
});
test('cancelled beforeinput leaves the field unchanged, stops later fields and blocks subsequent runner writes',async()=>{
 const f=domFixture([{},{}]);f.fields[0].addEventListener('beforeinput',e=>e.preventDefault());await assert.rejects(fill(f,[{selector:'#field0',value:'bad'},{selector:'#field1',value:'later'}]),/cancel|beforeinput/i);
 assert.deepEqual(f.fields.map(x=>x.value),['old','old']);assert.equal(f.calls.length,1);assert.equal(f.events.some(x=>x[1]==='input'||x[1]==='change'),false);await assert.rejects(f.runner.step('publish',{}),/blocked/i);
});
test('DOM batch refuses a field made readonly by beforeinput before invoking its setter',async()=>{
 const f=domFixture();f.fields[0].addEventListener('beforeinput',()=>{f.fields[0].readOnly=true;});await assert.rejects(fill(f),/editable|changed/i);assert.equal(f.fields[0].value,'old');
});
test('DOM batch uses the native public value setter rather than a framework own-property override',async()=>{
 const f=domFixture();Object.defineProperty(f.fields[0],'value',{get(){return this.actual;},set(){throw Error('framework override must not replace native setter');}});await fill(f);assert.equal(f.fields[0].value,'new');
});
test('DOM batch stable readback rejects a blur-normalized wrong value and stops further writes',async()=>{
 const f=domFixture([{onBlur(){this.actual='rejected';}}]);await assert.rejects(fill(f),/readback.*timeout/i);assert.equal(f.calls.length,2);await assert.rejects(f.runner.step('publish',{}),/blocked/i);
});
test('DOM batch readback preserves native validity and visible form validation failures',async()=>{
 const f=domFixture();f.fields[0].addEventListener('input',()=>{f.fields[0].validity={valid:false};});await assert.rejects(fill(f),/valid/i);assert.equal(f.calls.length,2);
 const errors=[],g=domFixture([{}],{errors});g.fields[0].addEventListener('change',()=>errors.push({innerText:'Invalid price',getBoundingClientRect:()=>({height:10})}));await assert.rejects(fill(g),/Invalid price|validation/i);
});

const observedFill=(f,fields=f.fields.map((field,i)=>({uid:field.uid,selector:field.selector,value:'new-'+i,inputMode:'dom'})),options={})=>f.controls.fillFieldsObserved(f.runner,{pageId:1,fields,timeoutMs:250,...options});
test('observed input adapter is available through serialized factories',()=>{
 const create=vm.runInNewContext('('+createControlAdapters.toString()+')');assert.equal(typeof create(h).fillFieldsObserved,'function');
});
test('observed mixed inputs select native numeric before text DOM and finish with full stable validation',async()=>{
 const f=domFixture([{actual:'32.80',onBlur(){this.actual=this.nativeFilled?Number(this.actual).toFixed(2):'32.80';}}, {}, {tagName:'TEXTAREA'}],{observed:true});
 const fields=[{uid:'uid-0',selector:'#field0',value:'9.9',numeric:true,inputMode:'native'},{uid:'uid-1',selector:'#field1',value:'title',inputMode:'dom'},{uid:'uid-2',selector:'#field2',value:'description',inputMode:'dom'}];
 const out=await observedFill(f,fields);
 assert.deepEqual(f.fields.map(x=>x.value),['9.90','title','description']);assert.equal(out.fields.length,3);
 assert.equal(f.calls.length,11,'one full preflight, eight native calls, one DOM write, one full readback');
 assert.deepEqual(f.calls[0].args.args,['uid-0','uid-1','uid-2']);assert.deepEqual(f.calls.at(-1).args.args,['uid-0','uid-1','uid-2']);
 assert.ok(f.calls.findIndex(c=>c.name.endsWith('fill_form'))<f.calls.findIndex(c=>c.name.endsWith('evaluate_script')&&c.args.function.includes('insertReplacementText')));
});
test('observed text group uses three calls and derives DOM mode only for nonnumeric fields',async()=>{
 const f=domFixture([{},{}],{observed:true});await observedFill(f,[{uid:'uid-0',selector:'#field0',value:'a'},{uid:'uid-1',selector:'#field1',value:'b'}]);
 assert.equal(f.calls.length,3);assert.ok(f.calls.every(c=>c.name.endsWith('evaluate_script')));
});
test('observed full preflight rejects a later readonly field before numeric clear or text edits',async()=>{
 const f=domFixture([{}, {readOnly:true}],{observed:true});await assert.rejects(observedFill(f,[{uid:'uid-0',selector:'#field0',value:'1',numeric:true},{uid:'uid-1',selector:'#field1',value:'x'}]),/editable|disabled|unavailable/i);
 assert.equal(f.calls.length,1);assert.equal(f.events.length,0);await assert.rejects(f.runner.step('publish',{}),/blocked/i);
});
test('observed full preflight rejects UID and selector mismatch before any mutation',async()=>{
 const f=domFixture([{},{}],{observed:true});await assert.rejects(observedFill(f,[{uid:'uid-1',selector:'#field0',value:'x'}]),/UID.*mismatch/i);
 assert.equal(f.events.length,0);assert.equal(f.calls.length,1);await assert.rejects(f.runner.step('publish',{}),/blocked/i);
});
test('observed full preflight rejects duplicate actual controls even with different UIDs',async()=>{
 const f=domFixture([{}],{observed:true});await assert.rejects(observedFill(f,[{uid:'uid-0',selector:'#field0',value:'a'},{uid:'other',selector:'#field0',index:0,value:'b'}]),/duplicate|UID.*mismatch/i);
 assert.equal(f.events.length,0);
});
test('observed unchanged inputs skip editing while checking final validation and current UID binding',async()=>{
 const f=domFixture([{actual:'9.90'}, {actual:'title'}],{observed:true});await observedFill(f,[{uid:'uid-0',selector:'#field0',value:'9.9',numeric:true},{uid:'uid-1',selector:'#field1',value:'title'}]);
 assert.equal(f.calls.length,2);assert.equal(f.events.length,0);
 const invalid=domFixture([{actual:'title',validity:{valid:false}}],{observed:true});await assert.rejects(observedFill(invalid,[{uid:'uid-0',selector:'#field0',value:'title'}]),/validation/i);
 assert.equal(invalid.events.length,0);await assert.rejects(invalid.runner.step('publish',{}),/blocked/i);
});
test('observed numeric DOM mode and invalid inputs are rejected before tools',async()=>{
 for(const field of [{numeric:true,inputMode:'dom',value:'1'},{numeric:true,value:'9'.repeat(400)},{inputMode:'guess',value:'x'},{value:{bad:true}},{value:'x',uid:''}]){
  const f=domFixture([{}],{observed:true});await assert.rejects(observedFill(f,[{uid:'uid-0',selector:'#field0',...field}]),/native|mode|numeric|value|UID|field/i);assert.equal(f.calls.length,0);
 }
});
test('observed DOM blur rollback and cancelled events fail-stop without a native retry',async()=>{
 const f=domFixture([{onBlur(){this.actual='old';}}],{observed:true});await assert.rejects(observedFill(f),/readback.*timeout/i);assert.equal(f.calls.length,3);assert.ok(f.calls.every(c=>c.name.endsWith('evaluate_script')));await assert.rejects(f.runner.step('publish',{}),/blocked/i);
 const g=domFixture([{},{}],{observed:true});g.fields[0].addEventListener('beforeinput',e=>e.preventDefault());await assert.rejects(observedFill(g),/cancel/i);assert.equal(g.calls.length,2);assert.equal(g.fields[1].value,'old');await assert.rejects(g.runner.step('publish',{}),/blocked/i);
});
test('observed native blur rollback blocks the uniform final verification',async()=>{
 const f=domFixture([{onBlur(){this.actual='32.80';}}],{observed:true});await assert.rejects(observedFill(f,[{uid:'uid-0',selector:'#field0',value:'9.9',numeric:true}]),/readback.*timeout/i);await assert.rejects(f.runner.step('publish',{}),/blocked/i);
});
test('observed native events replacing a later DOM control stop before its setter',async()=>{
 const f=domFixture([{},{}],{observed:true});const old=f.fields[1];f.fields[0].onBlur=()=>{f.fields[1]=new old.constructor({uid:'replacement'},1);};
 await assert.rejects(observedFill(f,[{uid:'uid-0',selector:'#field0',value:'1',numeric:true},{uid:'uid-1',selector:'#field1',value:'wrong-target'}]),/UID.*mismatch/i);
 assert.equal(f.fields[1].value,'old');assert.equal(f.events.some(e=>e[0]==='#field1'&&e[1]==='set'),false);await assert.rejects(f.runner.step('publish',{}),/blocked/i);
});
test('observed native error stops before later DOM group and does not try a different strategy',async()=>{
 const f=domFixture([{},{}],{observed:true});f.fields[0].focus=function(){f.doc.activeElement=this;this.disabled=true;};
 await assert.rejects(observedFill(f,[{uid:'uid-0',selector:'#field0',value:'1',numeric:true},{uid:'uid-1',selector:'#field1',value:'later'}]),/unavailable|disabled/i);
 assert.equal(f.fields[1].value,'old');assert.equal(f.events.length,0);await assert.rejects(f.runner.step('publish',{}),/blocked/i);
});
for(const brokenCall of [1,2,3])test('observed malformed feedback at step '+brokenCall+' blocks every later write',async()=>{
 const f=domFixture([{}],{observed:true,responseOverride:(_out,calls)=>calls.length===brokenCall?json({unrelated:true}):undefined});
 await assert.rejects(observedFill(f),/feedback/i);assert.equal(f.calls.length,brokenCall);await assert.rejects(f.runner.step('publish',{}),/blocked/i);
});

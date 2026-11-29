import test from 'node:test';
import assert from 'node:assert/strict';
import {existsSync} from 'node:fs';
import vm from 'node:vm';
import {createBrowserHelpers} from '../src/browser-steps.mjs';
import {createControlAdapters} from '../src/control-adapters.mjs';
import {createQueryBarrier} from '../src/query-barrier.mjs';
const file=new URL('../src/listing-bulk-helpers.mjs',import.meta.url),api=existsSync(file)?await import(file):{},h=createBrowserHelpers();
const make=()=>{assert.equal(typeof api.createListingBulkHelpers,'function');return api.createListingBulkHelpers({helpers:h,controls:createControlAdapters(h),queryBarrier:o=>createQueryBarrier({...o,helpers:h})});};
function fixture({stock='27',prices=['12.30','18.50'],calculatedPrices,pricingRequest,option='跨境 马来西亚',override='',allChecked=true,warehouseInputBlank=false,allLabel='全部SKU',delayedModes=false,formulaFields=0,confirmLabel='确定',initialMode='closed',closeAnimation=false,closingAnomaly=null,twoDimensional=false}={}) {
 const events=[],calls=[],queued=[],replacedDropdowns=[];let mode=initialMode,clock=0,front=false,selected=false;
 const visible=e=>Object.assign(e,{getBoundingClientRect:()=>({height:20}),getAttribute:()=>null});
 const element=(text,click=()=>{})=>visible({innerText:text,disabled:false,click(){events.push(text);click();},querySelectorAll:()=>[]});
 const textInput=value=>visible({tagName:'INPUT',type:'text',value,disabled:false,readOnly:false,focus(){doc.activeElement=this;},blur(){},getAttribute:()=>null});
 const innerInput=textInput(stock),currency=Object.assign(textInput(''),{readOnly:true}),amount=textInput(override);
 let template=Object.assign(textInput(''),{readOnly:true}),warehouseInput=Object.assign(textInput(''),{readOnly:true});
 const formulas=Array.from({length:formulaFields},()=>Object.assign(textInput('disabled formula'),{disabled:true}));
 const priceValues=prices.map(textInput),stockValues=prices.map(()=>textInput('0'));
 const innerConfirm=element(confirmLabel,()=>{outerAmount.value=innerInput.value;if(closeAnimation){mode='stock-closing';queued.push(()=>{mode='stock-outer';});}else mode='stock-outer';});
 const outerAmount=textInput('');outerAmount.placeholder='请输入';
 const outerConfirm=element(confirmLabel,()=>{mode='closed';for(const input of stockValues)input.value=outerAmount.value;});
 let calculationRequests=0;
 const priceConfirm=element(confirmLabel,()=>{mode='closed';calculationRequests++;if(calculatedPrices)queued.push(()=>calculatedPrices.forEach((p,i)=>priceValues[i].value=String(p)));});
 const nativeAll={checked:allChecked,value:'all'};
 const allRadio=element(allLabel);allRadio.querySelector=()=>nativeAll;
 const wireDropdowns=()=>{warehouseInput.click=()=>{events.push('warehouse-dropdown');mode='warehouse-options';};template.click=()=>{events.push('template-dropdown');mode='price-options';};};wireDropdowns();
 const delayed=kind=>{if(!delayedModes)return;const old=kind==='stock'?warehouseInput:template;old.disabled=true;replacedDropdowns.push(old);queued.push(()=>{if(kind==='stock')warehouseInput=Object.assign(textInput(''),{readOnly:true});else template=Object.assign(textInput(''),{readOnly:true});wireDropdowns();});};
 const stockLabel=element('仓库设置库存',()=>delayed('stock')),templateLabel=element('使用定价模板',()=>delayed('price'));
 const warehouseOption=element('鑫标(手动管理)',()=>{warehouseInput.value=warehouseInputBlank?'':'鑫标(手动管理)';mode='stock-outer';});
 const priceOption=element(option,()=>{template.value=option;mode='price';});
 const innerOpen=element('批量',()=>{mode='stock-inner';});
 const outer=element('批量修改库存 仓库设置库存 鑫标(手动管理)');
 outer.querySelectorAll=s=>s==='label'?[stockLabel]:s==='input[readonly]'?[warehouseInput]:s==='a'?[innerOpen]:s==='button'?[outerConfirm]:s==='input[placeholder="请输入"]'?[outerAmount]:[];
 const inner=element('批量修改库存');inner.querySelectorAll=s=>s==='input[type="text"]'?[innerInput]:s==='button'?[innerConfirm]:[];
 const priceDialog=element('批量修改本地展示价 使用定价模板 全部SKU');
 priceDialog.querySelectorAll=s=>s==='label'?[templateLabel,allRadio]:s==='input[type="text"]'?[template,...formulas,currency,amount]:s==='input[readonly]'?[template,currency]:s==='input[type="radio"]'?[nativeAll]:s==='button'?[priceConfirm]:[];
 const stockHeader=element('库存'),priceHeader=element('本地展示价');stockHeader.querySelectorAll=s=>s==='a'?[element('批量',()=>{mode='stock-outer';})]:[];priceHeader.querySelectorAll=s=>s==='a'?[element('批量',()=>{mode='price';})]:[];
 const dimensionA=Object.assign(element('Black'),{rowSpan:2}),groupHeader=Object.assign(element('SKU'),{colSpan:2});
 const rows=prices.map((_,i)=>{const stockCell=element(''),priceCell=element(''),label=element(twoDimensional?['Small','Large'][i]:'SKU '+i);stockCell.querySelectorAll=s=>s==='input'?[stockValues[i]]:[];priceCell.querySelectorAll=s=>s==='input'?[priceValues[i]]:[];const row=element('SKU '+i);row.cells=twoDimensional?[...(i===0?[dimensionA]:[]),label,stockCell,priceCell]:[label,stockCell,priceCell];row.querySelectorAll=s=>s==='td'?row.cells:[];row.querySelector=s=>s==='input'?stockValues[i]:s==='.t-switch.t-is-checked'&&pricingRequest?.model[i]?.modelStatus==='1'?row:null;return row;});
 const headerRows=twoDimensional?[{cells:[groupHeader,Object.assign(stockHeader,{rowSpan:2}),Object.assign(priceHeader,{rowSpan:2})]},{cells:[element('Color'),element('Size')]}]:[{cells:[element('SKU'),stockHeader,priceHeader]}];for(const row of headerRows)visible(row);
 const table=element('sku table');table.querySelectorAll=s=>s==='thead th'?headerRows.flatMap(row=>row.cells):s==='thead tr'?headerRows:s==='tbody tr'?rows:[];table.querySelector=s=>s==='input'?innerInput:null;
 const dialogs=()=>mode==='stock-closing'?closingAnomaly==='third'?[outer,inner,element('Unrelated')]:closingAnomaly==='foreign'?[outer,element('Unrelated')]:[outer,inner]:mode==='stock-inner'?[outer,inner]:['stock-outer','warehouse-options'].includes(mode)?[outer]:['price','price-options'].includes(mode)?[priceDialog]:[];
 const sourceInput=textInput('https://mobile.yangkeduo.com/goods.html?goods_id=123');
 const doc={activeElement:null,querySelectorAll:s=>s==='#productBase input[placeholder="货源链接"]'?[sourceInput]:s==='main table'?[table]:s==='.t-dialog'?dialogs():s==='.t-select-option'?mode==='warehouse-options'?[warehouseOption]:mode==='price-options'?[priceOption]:[]:s==='.t-dialog input[type="text"]:not([readonly]):not([disabled])'?mode==='stock-inner'?[outerAmount,innerInput]:mode==='stock-outer'?[outerAmount]:[]:[]};
 const context={document:doc,location:{href:'https://erp.example/draft/edit?id=401',origin:'https://erp.example',pathname:'/draft/edit'},URL,navigator:{platform:'Win32'},getComputedStyle:()=>({visibility:'visible'}),Date:class extends Date{static now(){return clock;}},setTimeout:(fn,ms)=>{clock+=ms;for(const pending of queued.splice(0))pending();fn();}};
 const runner=h.createCheckedRunner(async(name,args)=>{
  calls.push({name,args});
  if(name.endsWith('list_network_requests'))return {content:[{type:'text',text:calculationRequests?'Showing 1-1 of 1 (Page 1 of 1).\nreqid=1 POST https://erp.example/api/product/priceTemplateConfig/calculatePriceByModel [200]':'No requests found.'}]};
  if(name.endsWith('get_network_request'))return {content:[{type:'text',text:(pricingRequest?'### Request Body\n'+JSON.stringify(pricingRequest)+'\n':'')+'### Response Body\n'+JSON.stringify({type:'SUCCESS',code:'200',bean:Object.fromEntries((calculatedPrices??prices).map((p,i)=>[twoDimensional?['Black,Small','Black,Large'][i]:'SKU '+i,Number(p)]))})}]};
  if(name.endsWith('evaluate_script')){context.uidArgs=(args.args??[]).map(uid=>{assert.equal(uid,'current-stock');return innerInput;});return {structuredContent:await vm.runInNewContext('('+args.function+')(...uidArgs)',context)};}
  if(name.endsWith('select_page')){front=args.bringToFront===true;events.push('front');return {};}
  if(name.endsWith('click')){assert.equal(front,true);assert.equal(args.uid,'current-stock');innerInput.focus();return {};}
  if(name.endsWith('press_key')){if(args.key==='Control+A')selected=true;else if(args.key==='Backspace'){assert.equal(selected,true);innerInput.value='';}return {};}
  if(name.endsWith('fill_form')){assert.equal(front,true);assert.equal(innerInput.value,'');assert.equal(args.elements[0].uid,'current-stock');innerInput.value+=args.elements[0].value;return {};}
  throw Error('Unexpected native tool: '+name);
 });
 return {runner,events,calls,innerInput,outerAmount,warehouseInput,template,amount,currency,priceValues,stockValues,doc,replacedDropdowns,get mode(){return mode;}};
}
test('listing bulk candidate is a serializable helper without changing existing factories',()=>{
 const a=make();assert.equal(typeof a.prepareStock,'function');assert.equal(typeof a.fillAndConfirmStock,'function');assert.equal(typeof a.applyMyPriceTemplate,'function');const factory=vm.runInNewContext('('+api.createListingBulkHelpers.toString()+')');assert.equal(typeof factory({helpers:h,controls:createControlAdapters(h)}).prepareStock,'function');
});

test('pricing waits for this calculation response and matching DOM values instead of accepting old nonzero prices',async()=>{
 const x=fixture({calculatedPrices:[25.12,31.45]}),result=await make().applyMyPriceTemplate(x.runner,{pageId:3,draftId:'401'});
 assert.deepEqual(Array.from(result.sku_prices_myr),[25.12,31.45]);assert.equal(result.price_template,'跨境 马来西亚');
 assert.equal(result.calculation_verified,true);assert.equal(result.persisted,false);assert.equal(result.calculation.request_id,1);
});
test('fresh pricing checks the original group cost submitted for enabled variants', async () => {
 const model = [
  { modelName: 'SKU 0', modelStatus: '1', priceInfo: [{ currency: 'MYR', sourceCurrency: 'CNY', sourceOriginalPrice: 14.66, sourceCurrentPrice: 5.66 }] },
  { modelName: 'SKU 1', modelStatus: '0' }
 ];
 const pricingRequest = { toCurrency: 'MYR', purchasePrice: '', model };
 const options = { pageId: 3, draftId: '401', skuMapping: [{ source_sku_id: '0', label: 'SKU 0', cost_cny: 14.66 }] };
 const verified = await make().applyMyPriceTemplate(fixture({ pricingRequest }).runner, options);
 assert.deepEqual(Array.from(verified.rows, row => row.source_sku_id), ['0']);
 options.skuMapping[0].cost_cny = 5.66;
 await assert.rejects(make().applyMyPriceTemplate(fixture({ pricingRequest }).runner, options), /unverified group cost/);
});
test('stock normal controls use the observed warehouse then clear before filling 1000',async()=>{
 const x=fixture(),a=make();const ready=await a.prepareStock(x.runner,{pageId:3,draftId:'401'});assert.equal(ready.stock_input.value,'27');assert.equal(x.mode,'stock-inner');
 const result=await a.fillAndConfirmStock(x.runner,{pageId:3,draftId:'401',stockInputUid:'current-stock'});assert.deepEqual(x.stockValues.map(v=>v.value),['1000','1000']);assert.equal(x.mode,'closed');assert.equal(result.persisted,false);assert.equal(result.sku_count,2);assert.ok(x.events.indexOf('front')<x.events.indexOf('确定'));
});
test('stock requires a fresh observed UID before any fill or confirmation',async()=>{
 const x=fixture(),a=make();await a.prepareStock(x.runner,{pageId:3,draftId:'401'});await assert.rejects(a.fillAndConfirmStock(x.runner,{pageId:3,draftId:'401'}),/UID|observed/i);assert.equal(x.innerInput.value,'27');assert.equal(x.events.includes('确定'),false);
});
test('warehouse span text remains valid when the native select input value is empty',async()=>{
 const x=fixture({stock:'',warehouseInputBlank:true}),a=make();await a.prepareStock(x.runner,{pageId:3,draftId:'401'});assert.equal(x.warehouseInput.value,'');const result=await a.fillAndConfirmStock(x.runner,{pageId:3,draftId:'401',stockInputUid:'current-stock'});assert.equal(result.stock,1000);assert.equal(result.persisted,false);
});
test('all SKU radio uses the observed native all value even with translated labels',async()=>{
 const x=fixture({allLabel:'All SKUs'}),a=make();const result=await a.applyMyPriceTemplate(x.runner,{pageId:3,draftId:'401'});assert.equal(result.all_skus,true);
});
for(const option of ['跨境 马来西亚','边境 马来西亚'])test('MY template accepts observed translation '+option+' and preserves source costs',async()=>{
 const x=fixture({option}),a=make();const result=await a.applyMyPriceTemplate(x.runner,{pageId:3,draftId:'401'});assert.equal(x.template.value,option);assert.equal(x.amount.value,'');assert.equal(x.currency.value,'');assert.deepEqual(Array.from(result.sku_prices_myr),[12.3,18.5]);assert.equal(result.persisted,false);assert.equal(x.calls.some(c=>c.name.endsWith('fill_form')),false);
});
test('price refuses nonempty source overrides before confirmation',async()=>{
 const x=fixture({override:'9.90'}),a=make();await assert.rejects(a.applyMyPriceTemplate(x.runner,{pageId:3,draftId:'401'}),/override|cost|empty/i);assert.equal(x.events.includes('确定'),false);assert.equal(x.amount.value,'9.90');
});
test('price refuses a subset SKU selection before confirmation',async()=>{
 const x=fixture({allChecked:false}),a=make();await assert.rejects(a.applyMyPriceTemplate(x.runner,{pageId:3,draftId:'401'}),/SKU|all/i);assert.equal(x.events.includes('确定'),false);
});
test('price readback rejects any zero SKU price and never claims persistence',async()=>{
 const x=fixture({prices:['12.30','0']}),a=make();await assert.rejects(a.applyMyPriceTemplate(x.runner,{pageId:3,draftId:'401'}),/price|positive/i);assert.equal(x.calls.some(c=>/save|publish|begin|observe/.test(c.name)),false);
});
test('wrong draft ID stops before opening a bulk control',async()=>{
 const x=fixture(),a=make();await assert.rejects(a.prepareStock(x.runner,{pageId:3,draftId:'999'}),/draft|identity/i);assert.equal(x.events.length,0);
});
test('mode changes wait for a fresh enabled dropdown after Vue replaces the disabled node',async()=>{
 const x=fixture({delayedModes:true}),a=make();await a.prepareStock(x.runner,{pageId:3,draftId:'401'});await a.fillAndConfirmStock(x.runner,{pageId:3,draftId:'401',stockInputUid:'current-stock'});await a.applyMyPriceTemplate(x.runner,{pageId:3,draftId:'401'});assert.equal(x.replacedDropdowns.length,2);assert.ok(x.replacedDropdowns.every(e=>e.disabled));assert.equal(x.events.filter(e=>e==='warehouse-dropdown').length,1);assert.equal(x.events.filter(e=>e==='template-dropdown').length,1);
});
test('pricing ignores disabled formula inputs and accepts the translated confirmation alias',async()=>{
 const x=fixture({formulaFields:6,confirmLabel:'确认'}),a=make();const result=await a.applyMyPriceTemplate(x.runner,{pageId:3,draftId:'401'});assert.equal(result.source_overrides_empty,true);assert.deepEqual(Array.from(result.sku_prices_myr),[12.3,18.5]);assert.equal(x.events.filter(e=>e==='确认').length,1);
});
test('stock can resume the already selected outer mode without reopening or toggling it',async()=>{
 const x=fixture({initialMode:'stock-outer'}),a=make();assert.equal(typeof a.resumeStock,'function');const result=await a.resumeStock(x.runner,{pageId:3,draftId:'401'});assert.equal(result.requires_current_snapshot_uid,true);assert.equal(x.mode,'stock-inner');assert.equal(x.events.includes('仓库设置库存'),false);assert.equal(x.events.filter(e=>e==='批量').length,1);
});
test('after the observed inner confirmation stock waits for the two-to-one closing animation',async()=>{
 const x=fixture({closeAnimation:true}),a=make();await a.prepareStock(x.runner,{pageId:3,draftId:'401'});const result=await a.fillAndConfirmStock(x.runner,{pageId:3,draftId:'401',stockInputUid:'current-stock'});assert.equal(result.stock,1000);assert.equal(x.events.filter(e=>e==='确定').length,2);assert.equal(x.calls.filter(c=>c.name.endsWith('fill_form')).length,1);
});
for(const closingAnomaly of ['third','foreign'])test('stock transition refuses '+closingAnomaly+' dialogs without confirming the outer dialog',async()=>{
 const x=fixture({closeAnimation:true,closingAnomaly}),a=make();await a.prepareStock(x.runner,{pageId:3,draftId:'401'});await assert.rejects(a.fillAndConfirmStock(x.runner,{pageId:3,draftId:'401',stockInputUid:'current-stock'}),/dialog|inventory|stock/i);assert.equal(x.events.filter(e=>e==='确定').length,1);assert.deepEqual(x.stockValues.map(v=>v.value),['0','0']);
});
test('two-dimensional SKU readback expands rowSpan and header colSpan instead of physical cell indexes',async()=>{
 const x=fixture({twoDimensional:true}),a=make();await a.prepareStock(x.runner,{pageId:3,draftId:'401'});const stock=await a.fillAndConfirmStock(x.runner,{pageId:3,draftId:'401',stockInputUid:'current-stock'});assert.equal(stock.sku_count,2);assert.deepEqual(Array.from(stock.rows,r=>r.value),[1000,1000]);const price=await a.applyMyPriceTemplate(x.runner,{pageId:3,draftId:'401'});assert.deepEqual(Array.from(price.sku_prices_myr),[12.3,18.5]);
});
test('two-dimensional SKU grid still rejects a zero price in the second physical row',async()=>{
 const x=fixture({twoDimensional:true,prices:['12.30','0']}),a=make();await assert.rejects(a.applyMyPriceTemplate(x.runner,{pageId:3,draftId:'401'}),/positive|price/i);
});

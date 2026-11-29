// Reusable normal-control steps exposed by the existing executor emit factory.
// The caller owns SKU/image checks, durable save/reload, publication and receipts.
// Serialize this factory with the existing helpers/controls; it opens no browser.
export function createListingBulkHelpers({helpers:h,controls:c,queryBarrier}={}) {
  if(typeof h?.toolValue!=='function'||typeof c?.fillFields!=='function')throw Error('Existing browser helpers and control adapters required');
  const tool=name=>'mcp__chrome_devtools__'+name;
  async function listingPage(o) {
    if(new URL(location.href).searchParams.get('id')!==o.draftId)throw Error('Current draft identity mismatch');
    const visible=e=>e.getBoundingClientRect().height>0&&getComputedStyle(e).visibility!=='hidden';
    const all=(selector,root=document)=>[...root.querySelectorAll(selector)].filter(visible);
    const one=(values,label)=>{if(values.length!==1)throw Error('Missing or ambiguous '+label);return values[0];};
    const click=e=>{if(e.disabled||e.getAttribute?.('aria-disabled')==='true')throw Error('Observed control disabled');e.click();};
    const wait=async(test,label)=>{const started=Date.now();while(true){const value=test();if(value)return value;if(Date.now()-started>=5000)throw Error(label+' timeout');await new Promise(r=>setTimeout(r,75));}};
    const dialogs=()=>all('.t-dialog');
    const dialog=async(text,count=1)=>wait(()=>{const ds=dialogs();if(ds.length>count)throw Error('Ambiguous visible bulk dialogs');return ds.length===count&&ds.every(d=>d.innerText.includes(text))?ds.at(-1):false;},'Observed bulk dialog');
    const outerAfterInnerConfirmation=async()=>{
      let since=null,candidate=null;
      return wait(()=>{const ds=dialogs();if(ds.length>2||ds.some(d=>!d.innerText.includes('批量修改库存')))throw Error('Unexpected dialog during confirmed stock transition');if(ds.length!==1){since=null;candidate=null;return false;}if(candidate!==ds[0]){candidate=ds[0];since=Date.now();}return Date.now()-since>=100?candidate:false;},'Confirmed stock inner close');
    };
    const stockSelector='.t-dialog input[type="text"]:not([readonly]):not([disabled])';
    const table=()=>one(all('main table').filter(t=>t.querySelector('input')&&all('thead th',t).some(x=>x.innerText.includes('库存'))&&all('thead th',t).some(x=>x.innerText.includes('本地展示价'))),'SKU table');
    const header=(t,label)=>one(all('thead th',t).filter(x=>x.innerText.includes(label)),'SKU '+label+' column');
    const bulk=(t,label)=>click(one(all('a',header(t,label)).filter(x=>x.innerText.trim()==='批量'),'bulk link'));
    const confirm=d=>click(one(all('button',d).filter(x=>/^(确定|确认)$/.test(x.innerText.trim())),'current dialog confirmation'));
    const openEnabledDropdown=async text=>{
      const field=await wait(()=>{const ds=dialogs();if(ds.length>1)throw Error('Ambiguous visible bulk dialogs');const d=ds[0];if(!d?.innerText.includes(text))return false;const current=all('input[readonly]',d)[0];return current&&!current.disabled&&current.getAttribute?.('aria-disabled')!=='true'?current:false;},'Enabled observed dropdown');
      click(field);return {opened:true};
    };
    const warehouse=()=>{const text=dialogs()[0]?.innerText??'';if(!text.includes('鑫标')||!text.includes('手动管理'))throw Error('Observed manual warehouse mismatch');return '鑫标(手动管理)';};
    const stockField=d=>{const field=all('input[type="text"]',d).find(e=>!e.disabled&&!e.readOnly);if(!field)throw Error('Observed editable stock input missing');const index=all(stockSelector).indexOf(field);if(index<0)throw Error('Observed stock selector mismatch');return {selector:stockSelector,index,value:String(field.value)};};
    const expandGrid=rows=>{
      const grid=[];
      rows.forEach((row,r)=>{grid[r]??=[];let column=0;const cells=row.cells?[...row.cells].filter(visible):all('th,td',row);
        for(const cell of cells){while(grid[r][column])column++;const height=cell.rowSpan===0?rows.length-r:Number(cell.rowSpan??1),width=Number(cell.colSpan??1);if(!Number.isInteger(height)||height<1||r+height>rows.length||!Number.isInteger(width)||width<1||width>1000)throw Error('Invalid SKU table span');for(let y=r;y<r+height;y++){grid[y]??=[];for(let x=column;x<column+width;x++){if(grid[y][x])throw Error('Overlapping SKU table span');grid[y][x]=cell;}}column+=width;}
      });return grid;
    };
    const skuRead=kind=>{
      const t=table(),heading=expandGrid(all('thead tr',t)).at(-1),target=header(t,kind==='stock'?'库存':'本地展示价');
      if(!heading)throw Error('SKU header grid missing');const columns=heading.flatMap((cell,i)=>cell===target?[i]:[]);if(columns.length!==1)throw Error('Ambiguous SKU logical column');const index=columns[0];
      const rows=all('tbody tr',t),body=expandGrid(rows),readable=rows.flatMap((row,i)=>row.querySelector('input')&&
        (!o.enabledOnly||row.querySelector('.t-switch.t-is-checked'))?[i]:[]);if(!readable.length)throw Error('SKU rows missing');
      return readable.map(i=>{const cells=body[i],cell=cells?.[index];if(!cell||cells.length!==heading.length)throw Error('SKU logical column mapping changed');const field=one(all('input',cell),'SKU '+kind+' input'),raw=String(field.value),value=Number(raw);if(raw.trim()===''||!Number.isFinite(value)||(kind==='stock'?value!==1000:value<=0))throw Error(kind==='stock'?'SKU stock must read 1000':'Every SKU price must be positive');return {row:i,label:cells.slice(0,index).map(c=>c.innerText.trim()).filter(Boolean).join(kind==='price'?',':' / '),value};});
    };
    if(o.op==='read-configuration') {
      if(dialogs().length)throw Error('Close the existing dialog before configuration readback');
      const cancel=d=>click(one(all('button',d).filter(x=>x.innerText.trim()==='取消'),'read-only dialog cancel'));
      let current=null,warehouse_rows,available_price_templates;
      try{
        const enabledRows=all('tbody tr',table()).filter(row=>row.querySelector('.t-switch.t-is-checked'));
        const enabledIcons=enabledRows.flatMap(row=>all('.icon-setting',row));
        const icon=one((enabledIcons.length?enabledIcons:all('#productSale .sku-table tbody tr td:nth-child(5) .icon-setting')).slice(0,1),'existing SKU warehouse control');
        click(icon.closest('.t-input__suffix'));current=await dialog('仓库及库存设置');
        warehouse_rows=await wait(()=>{
          const rows=all('tbody tr',current);if(!rows.length)return false;
          return rows.map(row=>{
            const names=all('.product-warehouse-label',row),tags=all('.product-warehouse-tag span[title]',row);
            const warehouseCell=names[0]?.closest?.('td');
            const stocks=warehouseCell?.nextElementSibling
              ? all('input',warehouseCell.nextElementSibling) : all('td:nth-child(3) input',row);
            if(names.length!==1||tags.length!==1||stocks.length!==1)throw Error('Warehouse row has multiple or unreadable stock locations');
            const name=names[0].innerText.trim(),management=tags[0].getAttribute('title'),value=String(stocks[0].value);
            if(!name||!management||!/^\d+$/.test(value))throw Error('Warehouse row is not loaded');
            const columns=warehouseCell ? [...row.cells].slice(0,[...row.cells].indexOf(warehouseCell)) : [row.cells[0]];
            return {label:columns.map(cell=>cell.innerText.trim()).filter(Boolean).join(','),name,management,stock:Number(value)};
          });
        },'Warehouse names and stocks');
      }finally{if(current)cancel(current);}
      await wait(()=>!dialogs().length,'Warehouse read-only dialog close');current=null;
      try{
        bulk(table(),'本地展示价');current=await dialog('使用定价模板');
        const radio=one(all('input[type="radio"]',current).filter(x=>x.value==='usePriceTemplate'),'template inspection mode');
        click(radio.closest('label'));
        const selector=await wait(()=>{const x=all('input[readonly]',current).find(x=>!x.disabled&&x.getAttribute('placeholder')==='请选择');return x||false;},'Enabled template selector');
        click(selector);
        available_price_templates=await wait(()=>{const options=all('.t-select-option').filter(x=>x.querySelector('.pricing-option'));return options.length?options.map(x=>({name:x.getAttribute('title'),scope_label:x.querySelector('.t-tag span[title]')?.getAttribute('title')??null})):false;},'Pricing template options');
      }finally{if(current)cancel(current);}
      await wait(()=>!dialogs().length,'Pricing read-only dialog close');
      return {draft_id:o.draftId,observed_at:new Date().toISOString(),warehouse_rows,price_template:null,price_template_status:'not_exposed_by_draft',available_price_templates,persisted:false,business_outcome:'unknown'};
    }
    if(o.op==='open-stock'||o.op==='open-price') {
      if(dialogs().length)throw Error('Existing visible dialog must be resolved first');bulk(table(),o.op==='open-stock'?'库存':'本地展示价');return {opened:true};
    }
    if(o.op==='stock-mode') {const d=await dialog('批量修改库存');click(one(all('label',d).filter(x=>x.innerText.includes('仓库设置库存')),'warehouse stock mode'));return openEnabledDropdown('批量修改库存');}
    if(o.op==='stock-dropdown')return openEnabledDropdown('批量修改库存');
    if(o.op==='warehouse-option') {const options=await wait(()=>{const found=all('.t-select-option').filter(x=>x.innerText.includes('鑫标')&&x.innerText.includes('手动管理'));if(found.length>1)throw Error('Ambiguous warehouse option');return found.length?found:false;},'Warehouse option');click(options[0]);return {selected:true};}
    if(o.op==='open-stock-inner') {const d=await dialog('批量修改库存');warehouse();click(one(all('a',d).filter(x=>x.innerText.trim()==='批量'),'inner stock bulk link'));return {opened:true};}
    if(o.op==='stock-input') {const d=await dialog('批量修改库存',2);return {stock_input:stockField(d)};}
    if(o.op==='stock-inner-confirm') {const d=await dialog('批量修改库存',2);if(Number(stockField(d).value)!==1000)throw Error('Inner stock did not read 1000');confirm(d);return {confirmed:true};}
    if(o.op==='stock-outer-confirm') {const d=await outerAfterInnerConfirmation();const input=one(all('input[placeholder="请输入"]',d),'outer stock amount');if(String(input.value).trim()===''||Number(input.value)!==1000)throw Error('Outer stock did not read 1000');const selected=warehouse();confirm(d);return {warehouse:selected,stock:1000};}
    if(o.op==='price-context'){const source=one(all('#productBase input[placeholder="货源链接"]'),'current source input');return {source_url:source.value};}
    if(o.op==='stock-read'||o.op==='price-read') {
      await wait(()=>!dialogs().length,'Bulk dialog close');
      const rows=await wait(()=>{
        const rows=skuRead(o.op==='stock-read'?'stock':'price');if(!o.expectedPrices)return rows;
        for(const row of rows){const alias=o.skuMapping?.filter(x=>x.label===row.label||x.display_label===row.label)??[];if(alias.length>1)throw Error('Ambiguous applied pricing SKU');const label=alias[0]?.label??row.label;if(!Object.hasOwn(o.expectedPrices,label))throw Error('Calculation did not return this SKU');if(row.value!==o.expectedPrices[label])return false;row.label=label;if(alias[0])row.source_sku_id=alias[0].source_sku_id;}
        return rows;
      },'Calculated SKU prices rendered');
      return {observed_at:new Date().toISOString(),draft_id:o.draftId,sku_count:rows.length,rows};
    }
    if(o.op==='price-mode') {const d=await dialog('使用定价模板');click(one(all('label',d).filter(x=>x.innerText.includes('使用定价模板')),'pricing template mode'));return openEnabledDropdown('使用定价模板');}
    if(o.op==='price-option') {const options=await wait(()=>{const found=all('.t-select-option').filter(x=>x.innerText.includes('马来西亚')&&/跨境|边境/.test(x.innerText));if(found.length>1)throw Error('Ambiguous MY pricing template');return found.length?found:false;},'MY pricing option');click(options[0]);return {selected:true};}
    if(o.op==='price-confirm') {
      const d=await dialog('使用定价模板'),inputs=all('input[type="text"]',d).filter(x=>!x.disabled),template=inputs.find(x=>x.readOnly);
      if(!template||!String(template.value).includes('马来西亚'))throw Error('MY pricing template readback mismatch');
      const overrides=inputs.filter(x=>x!==template);if(overrides.length!==2||overrides.some(x=>String(x.value).trim()!==''))throw Error('Source currency/amount cost overrides must remain empty');
      const radio=one([...d.querySelectorAll('input[type="radio"]')].filter(x=>x.value==='all'),'all SKU radio');
      if(radio?.checked!==true)throw Error('All SKU radio must be checked before applying price');
      const selected=String(template.value);confirm(d);return {template:selected,source_overrides_empty:true,all_skus:true};
    }
    throw Error('Unknown listing bulk operation');
  }
  function validate(runner,o) {if(typeof runner?.step!=='function'||!Number.isInteger(o?.pageId)||o.pageId<0||typeof o.draftId!=='string'||!/^\d{1,32}$/.test(o.draftId))throw Error('Existing runner, page and exact draft ID required');}
  const page=async(runner,o,op,extra={})=>h.toolValue(await runner.step(tool('evaluate_script'),{pageId:o.pageId,function:'() => ('+listingPage.toString()+')('+JSON.stringify({op,draftId:o.draftId,...extra})+')',waitForStableDom:false}));
  async function prepareStock(runner,o) {
    validate(runner,o);for(const op of ['open-stock','stock-mode','warehouse-option','open-stock-inner'])await page(runner,o,op);
    return {...await page(runner,o,'stock-input'),draft_id:o.draftId,requires_current_snapshot_uid:true,persisted:false,business_outcome:'unknown'};
  }
  async function resumeStock(runner,o) {
    validate(runner,o);for(const op of ['stock-dropdown','warehouse-option','open-stock-inner'])await page(runner,o,op);
    return {...await page(runner,o,'stock-input'),draft_id:o.draftId,requires_current_snapshot_uid:true,persisted:false,business_outcome:'unknown'};
  }
  async function fillAndConfirmStock(runner,o) {
    validate(runner,o);if(typeof o.stockInputUid!=='string'||!o.stockInputUid.trim())throw Error('Current observed stock input UID required');
    await runner.step(tool('select_page'),{pageId:o.pageId,bringToFront:true});
    const current=await page(runner,o,'stock-input');
    await (c.fillFieldsObserved??c.fillFields)(runner,{pageId:o.pageId,fields:[{...current.stock_input,uid:o.stockInputUid,value:'1000',numeric:true,inputMode:'native'}]});
    const inner=await page(runner,o,'stock-inner-confirm');if(inner?.confirmed!==true)throw Error('Stock inner confirmation evidence missing');
    const outer=await page(runner,o,'stock-outer-confirm'),readback=await page(runner,o,'stock-read');
    return {...readback,...outer,persisted:false,business_outcome:'unknown'};
  }
  async function applyMyPriceTemplate(runner,o) {
    validate(runner,o);if(typeof queryBarrier!=='function')throw Error('Existing calculation query barrier required');
    for(const op of ['open-price','price-mode','price-option'])await page(runner,o,op);
    const current=await page(runner,o,'price-context');
    const barrier=queryBarrier({path:'/api/product/priceTemplateConfig/calculatePriceByModel',filters:[{selector:'#productBase input[placeholder="货源链接"]',value:current.source_url}],timeoutMs:10000});
    const before=await barrier.capture(runner,{pageId:o.pageId,phase:'apply_my_price_template'});
    const selected=await page(runner,o,'price-confirm');
    const calculation=await barrier.wait(runner,{pageId:o.pageId,phase:'apply_my_price_template',before});
    const response=await runner.step(tool('get_network_request'),{pageId:o.pageId,reqid:calculation.request_id});
    const transcript=(response.content??[]).filter(x=>x.type==='text').map(x=>x.text).join('\n');
    const body=transcript.split('### Response Body')[1]?.trim();
    let result;try{result=JSON.parse(body);}catch{throw Error('Complete pricing calculation response required');}
    if(result.type!=='SUCCESS'||String(result.code)!=='200'||!result.bean||typeof result.bean!=='object'||!Object.keys(result.bean).length||Object.values(result.bean).some(v=>typeof v!=='number'||!Number.isFinite(v)||v<=0))throw Error('Pricing calculation failed or returned non-positive prices');
    const enabledOnly=o.skuMapping?.some(row=>row.cost_cny!=null)===true;
    if(enabledOnly){
      const request=JSON.parse(transcript.split('### Request Body')[1]?.split(/\n### /)[0]?.trim()??'null');
      if(request?.toCurrency!=='MYR'||!Array.isArray(request.model)||request.purchasePrice!==''||
        request.model.filter(row=>String(row.modelStatus)==='1').length!==o.skuMapping.length)throw Error('MY calculation request does not match enabled SKU scope');
      for(const sku of o.skuMapping){
        const matches=request.model.filter(row=>row.modelName===sku.label&&String(row.modelStatus)==='1');
        const price=matches[0]?.priceInfo?.find(row=>row.currency==='MYR');
        if(matches.length!==1||price?.sourceCurrency!=='CNY'||
          Number(price.sourceOriginalPrice??price.sourceCurrentPrice)!==sku.cost_cny)throw Error('MY template calculation used an unverified group cost for '+sku.label);
      }
    }
    const readback=await page(runner,o,'price-read',{expectedPrices:result.bean,skuMapping:o.skuMapping,enabledOnly});
    const count=enabledOnly?o.skuMapping.length:Object.keys(result.bean).length;
    if(readback.sku_count!==count||enabledOnly&&new Set(readback.rows.map(row=>row.source_sku_id)).size!==count)throw Error('Calculation and rendered SKU sets differ');
    return {...readback,...selected,price_template:'跨境 马来西亚',calculation,calculation_verified:true,sku_prices_myr:readback.rows.map(x=>x.value),persisted:false,business_outcome:'unknown'};
  }
  async function readConfiguration(runner,o){validate(runner,o);return page(runner,o,'read-configuration');}
  return {prepareStock,resumeStock,fillAndConfirmStock,applyMyPriceTemplate,readConfiguration};
}

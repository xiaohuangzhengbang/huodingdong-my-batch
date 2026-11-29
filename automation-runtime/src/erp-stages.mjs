// Fixed normal-control paths. All browser tools are supplied by the existing bridge.
export function createErpStages({helpers:h,controls:c,executor,readConfiguration,applyPricing}) {
  const fail=m=>{throw Error(m);};
  const id=v=>typeof v==='string'&&/^\d{1,32}$/.test(v);
  const tool=n=>'mcp__chrome_devtools__'+n;
  const text=r=>(r.content??[]).filter(x=>x.type==='text').map(x=>x.text).join('\n');
  const page=async(r,pageId,fn,arg)=>h.toolValue(await r.step(tool('evaluate_script'),{pageId,function:`() => (${fn.toString()})(${JSON.stringify(arg??null)})`,waitForStableDom:false}));
  function verifyRenewal(result){if(result?.enabled!==true||result.selected_malaysia_store!==true)fail('Existing auto-renew MY setting is not verified');return result;}
  function verifyCampaignTerminal({observed:o,onlineId,kind,expectedPrice,plan,name}){
    const f=o?.fields??{};const price=v=>/^\d+(\.\d{1,2})?$/.test(String(v))?Math.round(Number(v)*100):null;
    if(o?.truncated!==false||!Array.isArray(o.errors)||o.errors.length||o.status!=='成功'||o.auto_renew!==true)fail('Incomplete campaign terminal evidence');
    if(!Array.isArray(o.ids)||o.ids.length!==1||o.ids[0]!==onlineId)fail('Final campaign whitelist mismatch');
    if(f.store!=='Tiktok / 马来西亚 / AutoRide.-MY'||f.name!==name||f.start!==plan.start||f.end!==plan.end)fail('Final campaign store/name/schedule mismatch');
    if(String(f.discount)!==String(kind==='flash'?49:48)||price(f.price)===null||price(f.price)!==price(expectedPrice))fail('Final campaign discount/price mismatch');
    return o;
  }
  function inspectCampaign() {
    const v=e=>e.getBoundingClientRect().height>0&&getComputedStyle(e).visibility!=='hidden';
    return {observed_at:new Date().toISOString(),url:location.href,store:[...document.querySelectorAll('input[placeholder="请选择店铺"]')].find(v)?.value??null,name:[...document.querySelectorAll('input[placeholder="请输入活动名称"]')].find(v)?.value??null,dates:[...document.querySelectorAll('input[placeholder="请选择日期"]')].filter(v).map(e=>e.value)};
  }
  async function uidFor(r,pageId,placeholder,{last=false}={}) {
    const snapshot=await r.step(tool('take_snapshot'),{pageId});
    const lines=text(snapshot).split('\n').filter(x=>x.includes('textbox "'+placeholder+'"')&&!x.includes('disabled'));
    if(!lines.length||(!last&&lines.length!==1))fail('Current editable field is missing or ambiguous: '+placeholder);
    return (last?lines.at(-1):lines[0]).match(/uid=(\S+)/)[1];
  }
  async function fill(r,pageId,placeholder,value,{last=false,numeric=false}={}) {
    const uid=await uidFor(r,pageId,placeholder,{last});
    return c.fillFields(r,{pageId,fields:[{uid,selector:(last?'.t-dialog ':'')+'input[placeholder="'+placeholder+'"]',index:0,value:String(value),numeric}]});
  }
  async function checkRenewal(r,pageId) {
    await c.clickText(r,{pageId,text:'自动延续活动',root:'main'});
    await c.waitDialog(r,{pageId,text:'自动延续活动',visible:true,requiredText:['已选店铺']});
    const result=await page(r,pageId,async()=>{
      const start=Date.now();let since=null,last;
      while(Date.now()-start<5000){
        const d=[...document.querySelectorAll('.t-dialog')].find(e=>e.getBoundingClientRect().height>0&&e.innerText.includes('自动延续活动'));
        if(!d)throw Error('Auto-renew dialog closed before readback');
        const switches=[...d.querySelectorAll('.auto-continue-dialog__switch-control .t-switch,[role="switch"]')];if(switches.length!==1)throw Error('Unique master auto-renew switch required');
        const selectedText=d.innerText.split('已选店铺')[1]?.split('取消')[0]??'';
        last={observed_at:new Date().toISOString(),enabled:switches[0].getAttribute('aria-checked')==='true'||switches[0].checked===true||switches[0].classList.contains('t-is-checked'),selected_malaysia_store:selectedText.includes('AutoRide.-MY'),text:d.innerText.slice(0,1500)};
        if(last.enabled&&last.selected_malaysia_store){since??=Date.now();if(Date.now()-since>=200)return last;}else since=null;
        await new Promise(r=>setTimeout(r,75));
      }return last;
    });
    await c.clickText(r,{pageId,text:'取消',root:'.t-dialog'});
    await c.waitDialog(r,{pageId,text:'自动延续活动',visible:false});
    return verifyRenewal(result);
  }
  async function addExact(r,pageId,kind,onlineId,{probe=false,searchById=false}={}) {
    await c.clickText(r,{pageId,text:'添加商品',root:'main'});
    await c.waitDialog(r,{pageId,text:'添加产品',visible:true,requiredText:['隐藏已参与']});
    if(searchById){
      const placeholder=await page(r,pageId,()=>{
        const dialog=[...document.querySelectorAll('.t-dialog')].find(e=>e.getBoundingClientRect().height>0&&e.innerText.includes('添加产品'));
        const fields=[...dialog.querySelectorAll('input[placeholder]')].filter(e=>!e.disabled&&!e.readOnly&&e.getBoundingClientRect().height>0&&/商品\s*(ID|编号)/i.test(e.placeholder));
        return fields.length===1?fields[0].placeholder:null;
      });
      if(placeholder)await c.fillFieldsDom(r,{pageId,fields:[{selector:'.t-dialog input[placeholder='+JSON.stringify(placeholder)+']',value:onlineId}]});
    }
    await page(r,pageId,async({kind,click})=>{
      const visible=e=>e.getBoundingClientRect().height>0&&getComputedStyle(e).visibility!=='hidden';
      const d=[...document.querySelectorAll('.t-dialog')].find(e=>visible(e)&&e.innerText.includes('添加产品'));
      const wanted=[['隐藏已参与限时秒杀的产品',kind==='flash'],['隐藏已参与单品折扣的产品',kind==='discount'],['隐藏参与本次活动的产品',false]];
      for(const [label,want] of wanted){const l=[...d.querySelectorAll('label')].find(e=>e.innerText.trim()===label);if(!l?.querySelector('input'))throw Error('Observed campaign filter missing');if(l.querySelector('input').checked!==want)l.click();}
      await new Promise(r=>setTimeout(r,100));
      if(click){const query=[...d.querySelectorAll('button')].find(e=>e.innerText.trim()==='查询');if(!query||query.disabled)throw Error('Query disabled');query.click();}
      return true;
    },{kind,click:!searchById});
    let requestId=null;
    if(searchById){
      const requests=async()=>text(await r.step(tool('list_network_requests'),{pageId,resourceTypes:['xhr','fetch'],pageSize:1000}))
        .split('\n').flatMap(line=>{
          const row=/reqid=(\d+)\s+[A-Z]+\s+https:\/\/www\.huodingdong\.com\/api\/product\/shop\/getPage(?:\?\S*)?\s+\[([^\]]+)\]\s*$/.exec(line);
          return row?[{id:Number(row[1]),status:row[2]}]:[];
        });
      const before=Math.max(0,...(await requests()).map(row=>row.id));
      await c.clickText(r,{pageId,text:'查询',root:'.t-dialog'});
      for(let attempt=0;attempt<12&&!requestId;attempt++){
        requestId=(await requests()).findLast(row=>row.id>before&&row.status==='200')?.id??null;
        if(!requestId)await new Promise(resolve=>setTimeout(resolve,125));
      }
      if(!requestId)fail('Fresh promotion candidate query was not observed');
    }
    const candidate=await page(r,pageId,async({onlineId,probe})=>{
      const start=Date.now();let seen=null,stable=null;
      while(Date.now()-start<10000){
        const d=[...document.querySelectorAll('.t-dialog')].find(e=>e.getBoundingClientRect().height>0&&e.innerText.includes('添加产品'));
        const rows=d?[...d.querySelectorAll('tr')].filter(e=>
          e.getBoundingClientRect().height>0&&[...e.innerText.matchAll(/(?:^|\n)商品(?:ID|编号)[：:]\s*(\d+)/gi)].some(x=>x[1]===onlineId)):[];
        if(rows.length>1)throw Error('Candidate identity ambiguous');
        const row=rows[0],b=row&&[...row.querySelectorAll('button')].find(e=>e.innerText.trim()==='添加');
        const loading=d?.querySelector('.t-loading__overlay')?.getBoundingClientRect().height>0;
        if(b&&!b.disabled&&!loading){const value=row.innerText;if(value!==seen){seen=value;stable=Date.now();}if(Date.now()-stable>=150){const proof={observed_at:new Date().toISOString(),row:value,online_product_id:onlineId};if(!probe)b.click();return proof;}}
        else{seen=null;stable=null;}
        await new Promise(r=>setTimeout(r,100));
      }throw Error('Exact promotion candidate unavailable; no other product added');
    },{onlineId,probe});
    await c.clickText(r,{pageId,text:probe?'取消':'确认',root:'.t-dialog'});
    await c.waitDialog(r,{pageId,text:'添加产品',visible:false});
    return requestId?{...candidate,request_id:requestId,request_and_render_verified:true}:candidate;
  }
  async function setDiscount(r,pageId,kind) {
    const applyText='应用至全部';
    const direct='.t-form-item__discountRate input.t-input__inner';
    const unified='.t-form-item__unifiedDisCount input.t-input__inner';
    await c.clickText(r,{pageId,text:kind==='flash'?'批量编辑秒杀价':'批量编辑折扣价',root:'main',
      aliases:kind==='flash'?{'批量编辑秒杀价':['批量编辑杀秒价']}:undefined});
    await c.waitDialog(r,{pageId,text:applyText,readySelector:direct+','+unified});
    const {percentageSelector,needsRadio}=await page(r,pageId,({direct,unified,applyText})=>{
      const visible=e=>e.getBoundingClientRect().height>0&&getComputedStyle(e).visibility!=='hidden';
      const d=[...document.querySelectorAll('.t-dialog')].find(e=>visible(e)&&[...e.querySelectorAll('button')]
        .some(button=>visible(button)&&button.innerText.trim()===applyText));
      const fields=[direct,unified].filter(selector=>d?.querySelector(selector));
      if(fields.length!==1)throw Error('Bulk percentage control is missing or ambiguous: '+(d?.innerText.slice(0,200)??''));
      const limit=[...d.querySelectorAll('label')].find(e=>/价.*不.*低于/.test(e.innerText));if(limit?.querySelector('input')?.checked)limit.click();
      return {percentageSelector:fields[0],needsRadio:fields[0]===unified};
    },{direct,unified,applyText});
    if(needsRadio)await c.selectRadio(r,{pageId,selector:'.t-dialog .t-form-item__unifiedDisCount input[type="radio"][value="2"]'});
    const selector='.t-dialog '+percentageSelector;
    const inputs=text(await r.step(tool('take_snapshot'),{pageId})).split('\n')
      .flatMap(line=>line.match(/^\s*uid=(\S+)\s+(?:textbox|spinbutton)\b/)?.[1]??[]);
    if(!inputs.length)throw Error('Bulk percentage input is missing from the current snapshot');
    const {index}=h.toolValue(await r.step(tool('evaluate_script'),{pageId,args:inputs,function:`(...nodes) => {
      const matches=[...document.querySelectorAll(${JSON.stringify(selector)})].filter(input=>
        input.getBoundingClientRect().height>0&&getComputedStyle(input).visibility!=='hidden');
      if(matches.length!==1)throw Error('Expected one visible bulk percentage input');
      return {index:nodes.indexOf(matches[0])};
    }`,waitForStableDom:false}));
    if(!inputs[index])throw Error('Bulk percentage input does not match a current editable control');
    const readback=await c.fillFieldsObserved(r,{pageId,fields:[{uid:inputs[index],selector,
      value:kind==='flash'?49:48,numeric:true}]});
    await c.clickText(r,{pageId,text:applyText,root:'.t-dialog'});
    await c.waitDialog(r,{pageId,text:applyText,visible:false});
    return readback;
  }
  async function terminalCampaign(r,pageId,{name,onlineId,kind,expectedPrice,plan}) {
    const list=await page(r,pageId,async({name})=>{
      const start=Date.now();while(Date.now()-start<10000){
        const rows=[...document.querySelectorAll('tr')].filter(e=>e.innerText.split('\n').some(t=>t.trim()===name));
        if(rows.length>1)throw Error('Campaign name ambiguous; reconcile only');
        if(rows.length===1){const row=rows[0],campaignId=row.innerText.match(/ID:\s*(\d+)/)?.[1];const edit=[...row.querySelectorAll('button')].find(e=>e.innerText.trim()==='编辑');if(campaignId&&edit&&!edit.disabled){const proof={campaign_id:campaignId,list_row:row.innerText,observed_at:new Date().toISOString()};edit.click();return proof;}}
        await new Promise(r=>setTimeout(r,100));
      }throw Error('Campaign list receipt not yet verified; do not resubmit');
    },{name});
    const product=await page(r,pageId,async({onlineId,kind})=>{
      const start=Date.now();while(Date.now()-start<10000){
        const rows=[...document.querySelectorAll('tr,.virtual-table-tr')].filter(e=>[...e.innerText.matchAll(/商品ID[：:]\s*(\d+)/g)].some(x=>x[1]===onlineId));
        const row=rows.find(e=>e.innerText.includes('更新状态：'));
        if(row){const status=row.innerText.match(/更新状态：\s*([^\n]+)/)?.[1]?.trim();if(status==='成功')return {observed_at:new Date().toISOString(),url:location.href,row:row.innerText,inputs:[...row.querySelectorAll('input')].map(e=>({placeholder:e.placeholder,value:e.value})),status};if(status&&/失败|错误/.test(status))throw Error('Campaign product rejected: '+row.innerText.slice(-800));}
        await new Promise(r=>setTimeout(r,100));
      }throw Error('Campaign per-product final state pending; do not resubmit');
    },{onlineId,kind});
    const fields={store:'input[placeholder="请选择店铺"]',name:'input[placeholder="请输入活动名称"]',start:{selector:'input[placeholder="请选择日期"]',index:0},end:{selector:'input[placeholder="请选择日期"]',index:1},discount:'input[placeholder="请输入折扣"]',price:kind==='flash'?'input[placeholder="请输入秒杀价"]':'.virtual-table-tr .virtual-table-td:nth-child(5)'};
    const observed=h.toolValue(await r.step(tool('evaluate_script'),{pageId,function:h.campaignReadScript({onlineId,fields}),waitForStableDom:false}));observed.status=product.status;observed.auto_renew=list.list_row.includes('自动延续');
    verifyCampaignTerminal({observed,onlineId,kind,expectedPrice,plan,name});
    return {...list,...product,online_product_id:onlineId,kind,final_readback:observed};
  }
  async function runCampaign(o) {
    if(!o||!Number.isInteger(o.pageId)||!['discount','flash'].includes(o.kind)||!id(o.onlineId)||!Number.isFinite(o.listPrice)||o.listPrice<=0||typeof o.name!=='string'||!o.name.trim())fail('Invalid single-product campaign plan');
    if(o.mode!=='validate'&&(!o.effect||typeof o.effect.begin!=='function'||typeof o.effect.observe!=='function'))fail('Durable campaign begin/observe callbacks required');
    const context={...o.context,onlineId:o.onlineId,kind:o.kind};
    if(o.resume&&Object.hasOwn(o.resume,'submit_and_verify'))return executor.run({stage:o.kind==='flash'?'flash_sale':'product_discount',steps:[{id:'submit_and_verify',effect:{...o.effect,action:o.kind},run:()=>fail('Recovery must not rerun campaign mutation')}],context,mode:o.mode??'execute',resume:o.resume});
    const steps=[{id:'read_campaign',run:async({runner,context})=>context.baseline=await page(runner,o.pageId,inspectCampaign)},
      {id:'check_existing_renewal',run:async({runner,context})=>context.renewal=await checkRenewal(runner,o.pageId)}];
    if(o.mode==='validate')return executor.run({stage:o.kind==='flash'?'flash_sale':'product_discount',steps,context,mode:'validate'});
    steps.push(
      {id:'select_store',run:async({runner,context})=>{if(context.baseline.store!=='Tiktok / 马来西亚 / AutoRide.-MY')await c.selectCascade(runner,{pageId:o.pageId,selector:'input[placeholder="请选择店铺"]',labels:['Tiktok','马来西亚','AutoRide.-MY'],expected:'Tiktok / 马来西亚 / AutoRide.-MY'});}},
      {id:'set_name',run:({runner})=>fill(runner,o.pageId,'请输入活动名称',o.name)},
      {id:'set_dates',run:async({runner,context})=>{const b=await page(runner,o.pageId,inspectCampaign);context.plan=h.planCampaign({kind:o.kind,now:new Date().toISOString(),currentDates:b.dates.length===2&&b.dates.every(Boolean)?b.dates:null});await c.setDateRange(runner,{pageId:o.pageId,dates:[context.plan.start,context.plan.end]});return context.plan;}},
      {id:'add_exact_product',run:async({runner,context})=>context.candidate=await addExact(runner,o.pageId,o.kind,o.onlineId)},
      {id:'set_discount',run:({runner})=>setDiscount(runner,o.pageId,o.kind)},
      {id:'pre_save_guard',run:async({runner,context})=>{
        const fields={store:'input[placeholder="请选择店铺"]',name:'input[placeholder="请输入活动名称"]',start:{selector:'input[placeholder="请选择日期"]',index:0},end:{selector:'input[placeholder="请选择日期"]',index:1},discount:'input[placeholder="请输入折扣"]',price:o.kind==='flash'?'input[placeholder="请输入秒杀价"]':'.virtual-table-tr .virtual-table-td:nth-child(5)'};
        const observed=h.toolValue(await runner.step(tool('evaluate_script'),{pageId:o.pageId,function:h.campaignReadScript({onlineId:o.onlineId,fields}),waitForStableDom:false}));observed.auto_renew=context.renewal.enabled&&context.renewal.selected_malaysia_store;
        context.price=(Math.round((o.listPrice*(o.kind==='flash'?51:52)/100+Number.EPSILON)*100)/100).toFixed(2);context.pre_save=observed;
        return h.preSaveCampaign({plan:context.plan,observed,onlineId:o.onlineId,price:context.price,now:new Date().toISOString()});
      }},
      {id:'submit_and_verify',effect:{...o.effect,action:o.kind},run:async({runner,context})=>{if(!context.pre_save)fail('Missing pre-save proof');await c.clickText(runner,{pageId:o.pageId,text:'保存',root:'main'});return terminalCampaign(runner,o.pageId,{name:o.name,onlineId:o.onlineId,kind:o.kind,expectedPrice:context.price,plan:context.plan});}}
    );
    return executor.run({stage:o.kind==='flash'?'flash_sale':'product_discount',steps,context,mode:o.mode??'execute',resume:o.resume});
  }
  const mainImages=p=>p.main_images??p.images;
  const descriptionImages=p=>p.description_images??p.images;
  function validateEditPlan(p) {
    if(!p||!/^pdd:\d+$|^1688:\d+$/.test(p.source_key)||!id(p.draft_id)||p.country!=='MY'||p.store!=='AutoRide.-MY'||p.multi_country!==false)fail('Invalid MY draft identity');
    if(!Array.isArray(mainImages(p))||mainImages(p).length<5||new Set(mainImages(p)).size!==mainImages(p).length||mainImages(p).some(x=>!/^https?:\/\//.test(x)))fail('At least five distinct approved images required');
    if(!Array.isArray(descriptionImages(p))||new Set(descriptionImages(p)).size!==descriptionImages(p).length||descriptionImages(p).some(x=>!/^https?:\/\//.test(x)))fail('Approved description image list required');
    if(typeof p.title!=='string'||!p.title.trim()||!Array.isArray(p.paragraphs)||!p.paragraphs.length||p.paragraphs.some(x=>typeof x!=='string')||!Array.isArray(p.enabled_sku_labels)||!p.enabled_sku_labels.length||new Set(p.enabled_sku_labels).size!==p.enabled_sku_labels.length)fail('Complete title/body/unique source SKU selection required');
    const l=p.logistics;if(!l||!Number.isFinite(l.weight_kg)||l.weight_kg<=0||!Array.isArray(l.dimensions_cm)||l.dimensions_cm.length!==3||l.dimensions_cm.some(x=>!Number.isFinite(x)||x<=0))fail('Valid logistics required');
    if(l.estimated&&l.authorization_source_key!==p.source_key)fail('Product-specific weight authorization required');
    return p;
  }
  const listingChecks=['category_attributes','title_description','images_visual','main_image_count_and_order','sku_enabled_and_image_binding','logistics','pricing','warehouse_stock','my_only'];
  const editChecks=['title_description','images_visual','main_image_count_and_order','sku_enabled_and_image_binding','logistics'];
  const ref=v=>typeof v==='string'&&(/^[A-Za-z]:[\\/]/.test(v)||v.startsWith('/'));
  const timestamp=v=>typeof v==='string'&&Number.isFinite(Date.parse(v));
  const canonical=v=>JSON.stringify(v,(_,x)=>x&&typeof x==='object'&&!Array.isArray(x)?Object.fromEntries(Object.keys(x).sort().map(k=>[k,x[k]])):x);
  const same=(a,b)=>canonical(a)===canonical(b);
  function freezeCopy(value){const copy=JSON.parse(JSON.stringify(value));const freeze=v=>{if(v&&typeof v==='object'){Object.values(v).forEach(freeze);Object.freeze(v);}return v;};return freeze(copy);}
  function prepareListingPlan({plan:p,review:r}={}) {
    validateEditPlan(p);
    if(!Number.isInteger(p.content_revision)||p.content_revision<0)fail('Reviewed content revision required');
    if(!r||r.source_key!==p.source_key||r.draft_id!==p.draft_id||r.content_revision!==p.content_revision||!ref(r.evidence_ref)||!timestamp(r.observed_at)||!same(r.approved_plan,p))fail('Edit review binding changed or incomplete');
    if(editChecks.some(k=>r.checks?.[k]!=='verified'))fail('Editing quality review is incomplete');
    const manifest=p.image_manifest,visual=r.image_review;
    if(!Array.isArray(manifest)||manifest.length<mainImages(p).length||manifest.some(x=>!x||!/^https?:\/\//.test(x.url)||!/^([a-f0-9]{64})$/.test(x.content_sha256))||new Set(manifest.map(x=>x.url)).size!==manifest.length||![...mainImages(p),...descriptionImages(p)].every(url=>manifest.some(x=>x.url===url)))fail('Complete image content manifest required');
    const mainHashes=mainImages(p).map(url=>manifest.find(x=>x.url===url).content_sha256);
    if(new Set(mainHashes).size!==mainHashes.length)fail('Main images must have distinct content hashes');
    if(!visual||!same(visual.items,manifest)||visual.distinct_content_verified!==true||visual.matching_clean_verified!==true||visual.promotional_content_absent!==true||!ref(visual.visual_review_ref))fail('Exact image visual review including the first main image required');
    const skus=p.sku_mapping;
    if(!Array.isArray(skus)||skus.length!==p.enabled_sku_labels.length||skus.some(x=>!x||typeof x.source_sku_id!=='string'||!x.source_sku_id.trim()||!p.enabled_sku_labels.includes(x.label)||!manifest.some(m=>m.url===x.image_url))||new Set(skus.map(x=>x.source_sku_id)).size!==skus.length||new Set(skus.map(x=>x.label)).size!==skus.length)fail('Exact source SKU mapping and reviewed image binding required');
    return freezeCopy({plan:p,review:r});
  }
  function verifyListingReadback({prepared,observed:o,listingReview:r}={}) {
    const {plan:p,review:editReview}=prepareListingPlan(prepared);
    if(!o||!r||r.source_key!==p.source_key||r.draft_id!==p.draft_id||r.content_revision!==p.content_revision||!timestamp(r.observed_at)||!ref(r.evidence_ref)||!timestamp(o.observed_at)||Date.parse(o.observed_at)<Date.parse(editReview.observed_at)||Date.parse(r.observed_at)<Date.parse(editReview.observed_at))fail('Final listing review binding or observation order mismatch');
    for(const k of listingChecks)if(r.checks?.[k]!=='verified'&&!(r.checks?.[k]==='accepted_exception'&&r.accepted_exceptions?.some(e=>e.check===k&&e.source_key===p.source_key&&ref(e.authorization_ref))))fail('Final quality check unverified: '+k);
    for(const key of ['source_key','draft_id','content_revision','country','store','multi_country','title','paragraphs'])if(!same(o[key],p[key]))fail('Current listing content changed: '+key);
    if(!r.category_attributes||typeof r.category_attributes!=='object'||Array.isArray(r.category_attributes)||!Object.keys(r.category_attributes).length||Object.values(r.category_attributes).some(v=>!(typeof v==='string'&&v.trim()||typeof v==='boolean'||typeof v==='number'&&Number.isFinite(v)))||!same(o.category_attributes,r.category_attributes)||p.category_attributes!==undefined&&!same(o.category_attributes,p.category_attributes))fail('Current category attributes differ from their final review');
    if(o.truncated!==false||!Array.isArray(o.errors)||o.errors.length||o.uploads_pending!==false)fail('Incomplete listing readback, upload pending or form error');
    if(o.description_text!==p.paragraphs.join(''))fail('Current description full text changed outside reviewed paragraphs');
    if(!Array.isArray(o.main_images)||!same(o.main_images.map(x=>x.url),mainImages(p))||o.main_images.some(x=>x.complete!==true||!Number.isFinite(x.natural_width)||x.natural_width<=0||!Number.isFinite(x.natural_height)||x.natural_height<=0)||!same(o.description_images,descriptionImages(p)))fail('Current main/description images incomplete, unreadable or changed');
    const descriptionStatus=o.description_image_status??(p.description_images===undefined?o.main_images:undefined);
    if(!Array.isArray(descriptionStatus)||!same(descriptionStatus.map(x=>x.url),descriptionImages(p))||descriptionStatus.some(x=>x.complete!==true||!Number.isFinite(x.natural_width)||x.natural_width<=0||!Number.isFinite(x.natural_height)||x.natural_height<=0))fail('Current description images incomplete, unreadable or changed');
    if(!Array.isArray(o.sku_mapping)||o.sku_mapping.length!==p.sku_mapping.length||!same(o.sku_mapping.map(({source_sku_id,label,image_url})=>({source_sku_id,label,image_url})),p.sku_mapping))fail('Current enabled source SKU/image mapping changed');
    if(r.country!=='MY'||r.store!=='AutoRide.-MY'||r.multi_country!==false||r.currency!=='MYR'||o.currency!=='MYR'||typeof r.price_template!=='string'||!r.price_template.trim()||o.price_template!==r.price_template||typeof r.warehouse!=='string'||!r.warehouse.trim()||o.warehouse!==r.warehouse||r.stock_per_sku!==1000||r.enabled_sku_count!==p.sku_mapping.length||!Array.isArray(r.sku_prices_myr)||!same(r.sku_prices_myr,o.sku_mapping.map(x=>x.price_myr))||o.sku_mapping.some(x=>!Number.isFinite(x.price_myr)||x.price_myr<=0||x.stock!==1000))fail('Final pricing, warehouse or stock review mismatch');
    if(r.weight_saved_readback!==true||o.logistics?.saved_and_read_back!==true||!ref(o.logistics.saved_readback_ref)||o.logistics.weight_kg!==p.logistics.weight_kg||!same(o.logistics.dimensions_cm,p.logistics.dimensions_cm))fail('Saved logistics readback missing or changed');
    return {ready_to_publish:true,business_outcome:'unknown',source_key:p.source_key,draft_id:p.draft_id,content_revision:p.content_revision,checks:[...listingChecks]};
  }
  function prepareDraftDetailEvidence(e) {
    if(!e||!/^pdd:\d+$|^1688:\d+$/.test(e.source_key)||!id(e.draft_id)||!timestamp(e.observed_at)||!ref(e.evidence_ref)||!/^[a-f0-9]{64}$/.test(e.content_sha256??''))fail('Complete draft detail evidence identity, time, file and content hash required');
    const raw=e.response,b=raw?.bean,source=b?.sourceInfo,platform=b?.platformInfo,item=b?.itemInfo;
    if(raw?.type!=='SUCCESS'||String(raw.code)!=='200'||!b||b.id!==e.draft_id||source?.sourcePlatformCode+':'+source?.sourceId!==e.source_key||platform?.region!=='MY'||platform?.shopName!=='AutoRide.-MY'||!item)fail('Draft detail response identity mismatch');
    const numeric=(v,name,{zero=false}={})=>{if(!(typeof v==='number'&&Number.isFinite(v)||typeof v==='string'&&/^\d+(\.\d+)?$/.test(v))||!Number.isFinite(Number(v))||(zero?Number(v)<0:Number(v)<=0))fail('Invalid draft detail '+name);return Number(v);};
    const dimension=item.dimension,logistics={weight_kg:numeric(item.weight,'weight'),dimensions_cm:['packageLength','packageWidth','packageHeight'].map(k=>numeric(dimension?.[k],'dimension'))};
    if(typeof item.itemName!=='string'||!item.itemName.trim()||!Array.isArray(item.image?.imageUrlList)||item.image.imageUrlList.some(url=>typeof url!=='string'||!/^https?:\/\//.test(url))||!Array.isArray(item.tierVariation)||!item.tierVariation.length||!Array.isArray(item.model)||!item.model.length)fail('Incomplete draft detail content');
    const option_groups=item.tierVariation.map(t=>{if(typeof t.name!=='string'||!Array.isArray(t.optionList)||!t.optionList.length||t.optionList.some(o=>typeof o.option!=='string'||!o.option.trim()))fail('Invalid draft detail option group');return {name:t.name,options:t.optionList.map(o=>({label:o.option,image_url:typeof o.image?.imageUrl==='string'&&o.image.imageUrl?o.image.imageUrl:null}))};});
    const seen=new Set(),sku_mapping=item.model.map(m=>{
      if(typeof m.sourceModelId!=='string'||!m.sourceModelId.trim()||seen.has(m.sourceModelId)||!['0','1'].includes(String(m.modelStatus))||!Array.isArray(m.tierIndex)||m.tierIndex.length!==option_groups.length||m.tierIndex.some((i,n)=>!Number.isInteger(i)||i<0||i>=option_groups[n].options.length)||typeof m.modelName!=='string'||!m.modelName.trim())fail('Invalid draft detail source SKU mapping');seen.add(m.sourceModelId);
      const prices=m.priceInfo?.filter(p=>p.currency==='MYR');if(prices?.length!==1||!Array.isArray(m.stockInfo)||m.stockInfo.length!==1)fail('Ambiguous draft detail price or warehouse stock');
      const price=prices[0],stock=m.stockInfo[0],option_labels=m.tierIndex.map((i,n)=>option_groups[n].options[i].label),images=m.tierIndex.map((i,n)=>option_groups[n].options[i].image_url).filter(Boolean);
      if(typeof stock.stockLocationId!=='string'||!stock.stockLocationId.trim())fail('Draft detail stock location missing');
      const quantity=numeric(stock.currentStock,'stock',{zero:true});if(!Number.isInteger(quantity))fail('Draft detail stock must be integral');
      return {source_sku_id:m.sourceModelId,source_sku_name:typeof m.sourceModelName==='string'?m.sourceModelName:null,tier_index:[...m.tierIndex],option_labels,label:m.modelName,image_url:images[0]??null,enabled:String(m.modelStatus)==='1',price_myr:numeric(price.originalPrice,'MY originalPrice'),price_field:'originalPrice',source_price:numeric(price.sourceCurrentPrice,'sourceCurrentPrice',{zero:true}),source_original_price:price.sourceOriginalPrice==null?null:numeric(price.sourceOriginalPrice,'sourceOriginalPrice',{zero:true}),source_currency:price.sourceCurrency??null,stock:quantity,stock_location_id:stock.stockLocationId};
    });
    return freezeCopy({kind:'draft_detail_readback_v1',source_key:e.source_key,draft_id:e.draft_id,observed_at:e.observed_at,evidence_ref:e.evidence_ref,content_sha256:e.content_sha256,projection:{country:platform.region,store:platform.shopName,title:item.itemName,logistics,main_images:[...item.image.imageUrlList],option_groups,sku_mapping,price_template:null,warehouse:null}});
  }
  function validateListingControls(s,{snapshot=false}={}) {
    const transform=t=>t===undefined||t&&typeof t==='object'&&(
      t.kind==='source_key_from_url'&&['pdd','1688'].includes(t.platform)||
      t.kind==='store_path'&&['country','store'].includes(t.part)||
      t.kind==='currency_label'||t.kind==='boolean_class'&&typeof t.checked_class==='string'&&/^[A-Za-z_][A-Za-z0-9_-]*$/.test(t.checked_class));
    const spec=x=>x&&typeof x.selector==='string'&&x.selector.trim()&&(x.index===undefined||Number.isInteger(x.index)&&x.index>=0)&&((['value','innerText','textContent','checked'].includes(x.property)&&x.attribute===undefined)||(typeof x.attribute==='string'&&x.attribute.trim()&&x.property===undefined))&&transform(x.transform);
    const names=['source_key','country','store','multi_country','title','weight_kg','length_cm','width_cm','height_cm','currency',...snapshot?[]:['price_template','warehouse']];
    if(!s||names.some(k=>!spec(s.fields?.[k]))||!s.categoryAttributes||!Object.keys(s.categoryAttributes).length||Object.values(s.categoryAttributes).some(x=>!spec(x))||['descriptionSelector','mainImagesSelector','errorSelector','uploadingSelector'].some(k=>typeof s[k]!=='string'||!s[k].trim())||['tableSelector','rowSelector'].some(k=>typeof s.sku?.[k]!=='string'||!s.sku[k].trim())||['enabled','label','price_myr','stock',...snapshot?[]:['image_url','source_sku_id','totalEnabled']].some(k=>!spec(s.sku[k])))fail('Complete current listing readback control configuration required');
    for(const k of ['price_template','warehouse'])if(s.fields[k]!==undefined&&!spec(s.fields[k]))fail('Invalid optional listing field control');
    for(const k of ['source_sku_id','totalEnabled','source_price','image_url'])if(s.sku[k]!==undefined&&!spec(s.sku[k]))fail('Invalid optional SKU control');
    if(s.sku.optionGroups!==undefined&&(!Array.isArray(s.sku.optionGroups)||!s.sku.optionGroups.length||s.sku.optionGroups.some(g=>!spec(g)||g.index!==undefined||g.property!=='value'||g.transform!==undefined||typeof g.imagesSelector!=='string'||!g.imagesSelector.trim())))fail('Complete actual SKU option-group controls required');
    if(s.sku.rowOptionLabels!==undefined&&(!Array.isArray(s.sku.rowOptionLabels)||!s.sku.rowOptionLabels.length||s.sku.rowOptionLabels.some(x=>!spec(x))))fail('Actual per-tier row option label controls required');
    for(const group of s.sku.optionGroups??[])if(group.displayLabelsSelector!==undefined&&(typeof group.displayLabelsSelector!=='string'||!group.displayLabelsSelector.trim()||group.displayLabelsProperty!==undefined&&!['innerText','textContent','value'].includes(group.displayLabelsProperty)))fail('Actual option-card display label controls required');
    return s;
  }
  async function readListingPage({controls:s,contentRevision,timeoutMs,stableMs,snapshot=false,identity,detailEvidence,readGroups=null,configurationReadback=null,pricingApplication=null,allowUnsavedPricing=false}) {
    const groups=readGroups??['content','images','category','logistics','sku','configuration'],wants=g=>groups.includes(g);
    const identityFields=['source_key','country','store','multi_country'];
    const selectedField=k=>identityFields.includes(k)||wants('content')&&k==='title'||wants('logistics')&&['weight_kg','length_cm','width_cm','height_cm'].includes(k)||wants('sku')&&k==='currency'||wants('configuration')&&['price_template','warehouse'].includes(k);
    const visible=e=>e.getBoundingClientRect().height>0&&getComputedStyle(e).visibility!=='hidden';
    const transform=(value,t)=>{
      if(!t)return value;
      if(t.kind==='boolean_class'){if(typeof value!=='string')throw Error('Switch class value unavailable');return value.split(/\s+/).includes(t.checked_class);}
      if(t.kind==='currency_label'){const currencies={MYR:'MYR','马来西亚林吉特':'MYR','Malaysian Ringgit':'MYR'};if(!Object.hasOwn(currencies,String(value).trim()))throw Error('Unrecognized currency label');return currencies[String(value).trim()];}
      if(t.kind==='store_path'){const parts=String(value).split('/').map(x=>x.trim());if(parts.length!==3||parts[0].toLowerCase()!=='tiktok'||!parts[2])throw Error('Invalid combined target store');if(t.part==='store')return parts[2];if(!['MY','马来西亚','Malaysia'].includes(parts[1]))throw Error('Unrecognized store country');return 'MY';}
      if(t.kind==='source_key_from_url'){const url=new URL(String(value)),allowed=t.platform==='pdd'?['yangkeduo.com','pinduoduo.com']:['1688.com'];if(!['http:','https:'].includes(url.protocol)||!allowed.some(host=>url.hostname===host||url.hostname.endsWith('.'+host)))throw Error('Source URL platform mismatch');const id=t.platform==='pdd'?url.searchParams.get('goods_id'):url.pathname.match(/\/offer\/(\d+)\.html$/)?.[1];if(!/^\d+$/.test(id??''))throw Error('Source URL ID unavailable');return t.platform+':'+id;}
      throw Error('Unsupported listing field transform');
    };
    const read=(spec,root=document)=>{if(!spec)return null;const list=[...root.querySelectorAll(spec.selector)].filter(visible);if(spec.index===undefined&&list.length!==1)throw Error('Listing readback field missing or ambiguous: '+spec.selector);const e=list[spec.index??0];if(!e||e.isConnected===false)throw Error('Listing readback field unavailable');return transform(spec.attribute?e.getAttribute(spec.attribute):e[spec.property],spec.transform);};
    const number=x=>{if(typeof x==='number'&&Number.isFinite(x))return x;if(typeof x!=='string'||!x.trim()||!/^\d+(\.\d+)?$/.test(x.trim()))throw Error('Nonempty numeric listing readback required');return Number(x);};
    const start=Date.now();let since=null,last;
    while(true){
      const gaps=[],f=Object.fromEntries(Object.entries(s.fields).filter(([k])=>selectedField(k)).map(([k,spec])=>[k,read(spec)]));
      if(wants('configuration'))for(const key of ['price_template','warehouse'])if(!Object.hasOwn(f,key)){f[key]=null;gaps.push(key);}
      let body=null;if(wants('content')||wants('images')){const frames=[...document.querySelectorAll(s.descriptionSelector)];if(frames.length!==1||!frames[0].contentDocument?.body)throw Error('Description readback frame unavailable or ambiguous');body=frames[0].contentDocument.body;}
      let enabled=[],allSkuRows=[],total=null,detailVerified=false;
      if(wants('sku')){
      const tables=[...document.querySelectorAll(s.sku.tableSelector)].filter(visible);if(tables.length!==1)throw Error('Current SKU table missing or ambiguous');const table=tables[0],bounds=table.getBoundingClientRect();
      const rows=[...table.querySelectorAll(s.sku.rowSelector)].filter(visible).filter(row=>{const box=row.getBoundingClientRect();return box.bottom>bounds.top&&box.top<bounds.bottom;});
      const liveRows=rows.map(row=>{const state=read(s.sku.enabled,row);if(typeof state!=='boolean')throw Error('SKU enabled state must be a boolean');return {enabled:state,source_sku_id:read(s.sku.source_sku_id,row),label:String(read(s.sku.label,row)),image_url:read(s.sku.image_url,row),price_myr:number(read(s.sku.price_myr,row)),source_price:s.sku.source_price?number(read(s.sku.source_price,row)):null,stock:number(read(s.sku.stock,row)),row_option_labels:s.sku.rowOptionLabels?s.sku.rowOptionLabels.map(spec=>String(read(spec,row)).trim()):null};});
      allSkuRows=liveRows;
      enabled=liveRows.filter(row=>row.enabled);total=s.sku.totalEnabled?number(read(s.sku.totalEnabled)):null;
      if(total===null&&!detailEvidence)gaps.push('sku.totalEnabled');else if(total!==null&&total!==enabled.length)throw Error('Enabled SKU table incomplete; full rendered whitelist required');
      if(detailEvidence){
        const p=detailEvidence.projection;
        if(detailEvidence.source_key!==f.source_key||detailEvidence.draft_id!==new URL(location.href).searchParams.get('id')||p.country!==f.country||p.store!==f.store||wants('content')&&p.title!==f.title||wants('logistics')&&(p.logistics.weight_kg!==number(f.weight_kg)||JSON.stringify(p.logistics.dimensions_cm)!==JSON.stringify([number(f.length_cm),number(f.width_cm),number(f.height_cm)])))throw Error('Current draft fields differ from detail evidence');
        if(s.sku.optionGroups&&s.sku.source_price){
          if(s.sku.optionGroups.length!==p.option_groups.length)throw Error('Current option groups differ from detail evidence');
          const aliases=[],canonicalLabel=value=>value.normalize('NFKC').replace(/。/g,'.').trim();
          for(const [n,g]of s.sku.optionGroups.entries()){
            const optionInputs=[...document.querySelectorAll(g.selector)].filter(visible);
            const options=optionInputs.map(e=>String(e[g.property]));
            const images=g.imageCardsSelector
              ? [...document.querySelectorAll(g.imageCardsSelector)].filter(visible)
                .map(card=>card.querySelector(g.imagesSelector)?.getAttribute('src')??null)
              : [...document.querySelectorAll(g.imagesSelector)].filter(visible).map(e=>e.getAttribute('src'));
            const noImagePane=!images.length&&g.noImagePaneSelector&&optionInputs.every(input=>{
              const group=input.closest(g.noImagePaneSelector);
              return group&&!group.querySelector('.sku-image-pane');
            });
            if(JSON.stringify(options)!==JSON.stringify(p.option_groups[n].options.map(o=>o.label))||
              !noImagePane&&JSON.stringify(images)!==JSON.stringify(p.option_groups[n].options.map(o=>o.image_url)))throw Error('Current option values/images differ from detail evidence');
            const display=g.displayLabelsSelector?[...document.querySelectorAll(g.displayLabelsSelector)].filter(visible).map(e=>String(e[g.displayLabelsProperty??'innerText']??'').trim()):null;
            if(display&&(display.length!==options.length||display.some(label=>!label)||new Set(display).size!==display.length))throw Error('Option-card display labels missing or ambiguous');
            const map=new Map();for(const [index,label]of options.entries())for(const value of [label,...(display?[display[index]]:[])]){const alias=canonicalLabel(value);if(!alias||map.has(alias)&&map.get(alias)!==index)throw Error('Option-card label mapping is ambiguous');map.set(alias,index);}aliases.push(map);
          }
          if(liveRows.length!==p.sku_mapping.length)throw Error('Current SKU rows do not cover detail whitelist');
          const used=new Set(),bindings=[];let rowAssociations=true;
          for(const row of liveRows){
            const labels=row.row_option_labels??(p.option_groups.length===1?[row.label.trim()]:null);
            if(!labels||labels.length!==aliases.length){rowAssociations=false;continue;}
            const tier=labels.map((label,n)=>aliases[n].get(canonicalLabel(label))??
              (label&&s.sku.optionGroups[n].noImagePaneSelector&&p.option_groups[n].options.length===1?0:undefined));
            if(tier.some(index=>index===undefined)){rowAssociations=false;continue;}
            const matches=p.sku_mapping.filter(m=>JSON.stringify(m.tier_index)===JSON.stringify(tier));
            if(matches.length!==1||used.has(matches[0].source_sku_id))throw Error('Current row option mapping is not unique');const mapped=matches[0];used.add(mapped.source_sku_id);bindings.push({row,mapped});
          }
          if(rowAssociations&&bindings.length===liveRows.length){
            if(used.size!==p.sku_mapping.length)throw Error('Incomplete detail SKU mapping');
            for(const {row,mapped}of bindings){const applied=allowUnsavedPricing?pricingApplication?.rows.find(x=>x.source_sku_id===mapped.source_sku_id):null;const expectedPrice=applied?.value??mapped.price_myr;
              // ERP can render the source list price while the detail also carries the promotional price.
              const matchesSourcePrice=row.source_price===mapped.source_price||row.source_price===mapped.source_original_price;
              if(mapped.enabled!==row.enabled||expectedPrice!==row.price_myr||!matchesSourcePrice||mapped.stock!==row.stock||row.source_sku_id!==null&&String(row.source_sku_id)!==mapped.source_sku_id||row.image_url!==null&&row.image_url!==mapped.image_url)throw Error('Current tier SKU price, switch, stock or image differs from detail evidence');}
            for(const {row,mapped}of bindings){row.source_sku_id=mapped.source_sku_id;row.display_label=row.row_option_labels?.join(',')??row.label;row.label=mapped.label;row.image_url=mapped.image_url;row.tier_index=mapped.tier_index;row.stock_location_id=mapped.stock_location_id;}
            detailVerified=true;
          }else gaps.push('detail.row_option_association');
        }else gaps.push('detail.source_sku_mapping_controls');
      }}
      const result={observed_at:new Date().toISOString(),source_key:f.source_key,draft_id:new URL(location.href).searchParams.get('id'),content_revision:contentRevision??null,country:f.country,store:f.store,multi_country:f.multi_country,
        ...(wants('content')?{title:f.title,paragraphs:[...body.querySelectorAll('p')].filter(e=>!e.querySelector('img')).map(e=>e.textContent),description_text:body.textContent}:{}),
        ...(wants('content')||wants('images')?{description_images:[...body.querySelectorAll('img')].map(e=>e.getAttribute('src')),description_image_status:[...body.querySelectorAll('img')].map(e=>({url:e.getAttribute('src'),complete:e.complete===true,natural_width:e.naturalWidth,natural_height:e.naturalHeight}))}:{}),
        ...(wants('images')?{main_images:[...document.querySelectorAll(s.mainImagesSelector)].map(e=>({url:e.getAttribute('src'),complete:e.complete===true,natural_width:e.naturalWidth,natural_height:e.naturalHeight}))}:{}),
        ...(wants('sku')?{currency:f.currency,sku_mapping:enabled.map((row,i)=>{if(row.source_sku_id===null)gaps.push('sku_mapping.'+i+'.source_sku_id');if(row.image_url===null)gaps.push('sku_mapping.'+i+'.image_url');return {source_sku_id:row.source_sku_id===null?null:String(row.source_sku_id),label:row.label,image_url:row.image_url,price_myr:row.price_myr,stock:row.stock,...detailVerified?{display_label:row.display_label,tier_index:row.tier_index,source_price:row.source_price,stock_location_id:row.stock_location_id}: {}};})}:{}),
        ...(wants('logistics')?{logistics:{weight_kg:number(f.weight_kg),dimensions_cm:[number(f.length_cm),number(f.width_cm),number(f.height_cm)]}}:{}),
        ...(wants('category')?{category_attributes:Object.fromEntries(Object.entries(s.categoryAttributes).map(([k,spec])=>[k,read(spec)]))}:{}),
        ...(wants('configuration')?{price_template:f.price_template,warehouse:f.warehouse}:{}),
        errors:[...document.querySelectorAll(s.errorSelector)].filter(visible).map(e=>e.innerText?.trim()).filter(Boolean),uploads_pending:[...document.querySelectorAll(s.uploadingSelector)].some(visible),truncated:snapshot&&wants('sku')&&total===null&&!detailVerified?null:false};
      if(identity&&(result.source_key!==identity.source_key||result.draft_id!==identity.draft_id))throw Error('Current draft/source identity mismatch');
      if(wants('sku'))result.all_sku_mapping=allSkuRows.map(row=>({source_sku_id:row.source_sku_id,label:row.label,display_label:row.display_label??row.label,enabled:row.enabled,price_myr:row.price_myr,stock:row.stock}));
      if(configurationReadback&&wants('configuration')){
        if(configurationReadback.draft_id!==result.draft_id)throw Error('Configuration belongs to another draft');
        const mapped=result.sku_mapping?.map(sku=>{
          const matches=configurationReadback.warehouse_rows.filter(row=>row.label===sku.label||row.label===sku.display_label);
          if(matches.length!==1||matches[0].stock!==sku.stock)throw Error('Warehouse readback differs from current enabled SKU');
          return matches[0].name+'('+matches[0].management+')';
        })??[];
        if(mapped.length&&new Set(mapped).size===1){result.warehouse=mapped[0];const index=gaps.indexOf('warehouse');if(index>=0)gaps.splice(index,1);}
        result.configuration=configurationReadback;
        if(result.price_template===null&&configurationReadback.price_template_status==='not_exposed_by_draft'){
          const index=gaps.indexOf('price_template');if(index>=0)gaps[index]='price_template_not_exposed';
        }
      }
      if(pricingApplication&&wants('sku')){
        if(pricingApplication.draft_id!==result.draft_id||pricingApplication.price_template!=='跨境 马来西亚'||pricingApplication.calculation_verified!==true||pricingApplication.calculation?.completed!==true||pricingApplication.calculation.path!=='/api/product/priceTemplateConfig/calculatePriceByModel'||pricingApplication.calculation.status!==200||pricingApplication.calculation.filters_verified!==true)throw Error('Actual MY template application and calculation proof required');
        const pricedRows=pricingApplication.all_skus===false||pricingApplication.enabled_sku_readback===true
          ?allSkuRows.filter(row=>row.enabled):allSkuRows;
        if(pricingApplication.rows.length!==pricedRows.length)throw Error('Applied pricing SKU set differs from current pricing scope');
        for(const row of pricedRows){const matches=pricingApplication.rows.filter(x=>x.source_sku_id===row.source_sku_id&&x.label===row.label);if(matches.length!==1||matches[0].value!==row.price_myr)throw Error('Current SKU price differs from actual application readback');}
        result.price_template=pricingApplication.price_template;result.pricing_application=pricingApplication;
        result.configuration={...result.configuration,price_template:result.price_template,price_template_status:'applied_and_read_back'};
        for(const key of ['price_template','price_template_not_exposed']){const index=gaps.indexOf(key);if(index>=0)gaps.splice(index,1);}
      }
      if(detailEvidence){if(wants('images')&&JSON.stringify(result.main_images.map(m=>m.url))!==JSON.stringify(detailEvidence.projection.main_images))throw Error('Current main images differ from detail evidence');result.detail_evidence=readGroups?{evidence_ref:detailEvidence.evidence_ref,content_sha256:detailEvidence.content_sha256}:detailEvidence;result.detail_verification={identity_and_fields:wants('sku'),options_and_all_sku_rows:wants('sku')?detailVerified:null};}
      if(snapshot)Object.assign(result,{observation_gaps:gaps,business_outcome:'unknown',ready_to_publish:false});
      if(readGroups)Object.assign(result,{read_scope:'delta',read_groups:groups,complete:false,ready_to_publish:false});
      const {observed_at,...content}=result,key=JSON.stringify(content);
      if(key!==last){last=key;since=Date.now();}if(Date.now()-since>=stableMs)return result;
      if(Date.now()-start>=timeoutMs)throw Error('Listing readback did not stabilize');await new Promise(r=>setTimeout(r,Math.min(50,timeoutMs-(Date.now()-start))));
    }
  }
  const validatePreparedDetail=(e,identity)=>{if(e&&(e.kind!=='draft_detail_readback_v1'||e.source_key!==identity.source_key||e.draft_id!==identity.draft_id||!timestamp(e.observed_at)||!ref(e.evidence_ref)||!/^[a-f0-9]{64}$/.test(e.content_sha256??'')||!e.projection))fail('Bound draft detail readback evidence required');};
  async function runListingSnapshot({pageId,identity,readback,detailEvidence,context={},timeoutMs=5000,stableMs=100}={}) {
    if(!Number.isInteger(pageId)||!identity||!/^pdd:\d+$|^1688:\d+$/.test(identity.source_key)||!id(identity.draft_id)||!Number.isInteger(timeoutMs)||timeoutMs<1||timeoutMs>10000||!Number.isInteger(stableMs)||stableMs<0||stableMs>timeoutMs)fail('Read-only draft identity and bounded stable wait required');
    validateListingControls(readback,{snapshot:true});
    validatePreparedDetail(detailEvidence,identity);
    const steps=[{id:'read_current_listing',run:({runner})=>page(runner,pageId,readListingPage,{controls:freezeCopy(readback),identity:freezeCopy(identity),snapshot:true,detailEvidence:detailEvidence?freezeCopy(detailEvidence):null,timeoutMs,stableMs})}];
    return executor.run({stage:'listing',steps,context:{...context},mode:'validate'});
  }
  async function runListingPreflight({pageId,prepared,readback,savedLogistics,listingReview,detailEvidence,configurationReader,pricingApplication,context={},timeoutMs=5000,stableMs=100,mode='validate'}={}) {
    prepared=prepareListingPlan(prepared);validateListingControls(readback,{snapshot:!!detailEvidence});validatePreparedDetail(detailEvidence,prepared.plan);
    if(mode!=='validate'||!Number.isInteger(pageId)||!Number.isInteger(timeoutMs)||timeoutMs<1||timeoutMs>10000||!Number.isInteger(stableMs)||stableMs<0||stableMs>timeoutMs)fail('Listing preflight requires read-only validate mode and bounded stable wait');
    const p=prepared.plan,l=savedLogistics;
    if(!configurationReader&&readConfiguration&&(!readback.fields.price_template||!readback.fields.warehouse))configurationReader=runner=>readConfiguration(runner,{pageId,draftId:p.draft_id});
    if(!l||l.source_key!==p.source_key||l.draft_id!==p.draft_id||l.weight_kg!==p.logistics.weight_kg||!same(l.dimensions_cm,p.logistics.dimensions_cm)||l.saved_and_read_back!==true||!timestamp(l.observed_at)||!ref(l.evidence_ref))fail('Exact saved logistics readback proof required');
    readback=freezeCopy(readback);savedLogistics=freezeCopy(savedLogistics);listingReview=freezeCopy(listingReview);if(detailEvidence)detailEvidence=freezeCopy(detailEvidence);
    const steps=[...(configurationReader?[{id:'read_configuration',run:async({runner,context})=>context.listing_configuration=await configurationReader(runner)}]:[]),{id:'read_current_listing',run:async({runner,context})=>{
      const observed=await page(runner,pageId,readListingPage,{controls:readback,contentRevision:p.content_revision,identity:{source_key:p.source_key,draft_id:p.draft_id},snapshot:!!detailEvidence,detailEvidence,configurationReadback:context.listing_configuration,pricingApplication,timeoutMs,stableMs});
      if(detailEvidence&&(observed.detail_verification?.identity_and_fields!==true||observed.detail_verification?.options_and_all_sku_rows!==true||!Array.isArray(observed.observation_gaps)||observed.observation_gaps.length))fail('Strict listing preflight has unresolved observation gaps or detail association: '+(observed.observation_gaps??['detail_verification']).join(', '));
      if(Date.parse(observed.observed_at)<Date.parse(savedLogistics.observed_at)||observed.logistics.weight_kg!==savedLogistics.weight_kg||!same(observed.logistics.dimensions_cm,savedLogistics.dimensions_cm))fail('Current logistics differs from saved readback');
      observed.logistics={...observed.logistics,saved_and_read_back:true,saved_readback_ref:savedLogistics.evidence_ref};context.listing_observed=observed;return observed;
    }},{id:'pre_publish_guard',run:({context})=>verifyListingReadback({prepared,observed:context.listing_observed,listingReview})}];
    return executor.run({stage:'listing',steps,context:{...context},mode:'validate'});
  }
  async function replaceDescription({selector,paragraphs,images,timeoutMs,stableMs}) {
    const body=()=>{const editors=[...document.querySelectorAll(selector)].map(frame=>frame.contentDocument?.body).filter(e=>e?.isContentEditable&&e.isConnected!==false);if(editors.length>1)throw Error('Current description frame ambiguous');return editors[0];};
    const ready=Date.now()+timeoutMs;let target=body();
    while(!target&&Date.now()<ready){await new Promise(r=>setTimeout(r,50));target=body();}
    if(!target)throw Error('Description body not editable');
    const escape=s=>s.replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
    const html=paragraphs.map(p=>'<p>'+escape(p)+'</p>').join('')+images.map(src=>'<p><img src="'+escape(src)+'"></p>').join('');
    const current=()=>({paragraphs:[...target.querySelectorAll('p')].filter(e=>!e.querySelector('img')).map(e=>e.textContent),text:target.textContent,images:[...target.querySelectorAll('img')].map(e=>e.getAttribute('src'))});
    const matches=x=>JSON.stringify(x.paragraphs)===JSON.stringify(paragraphs)&&x.text===paragraphs.join('')&&JSON.stringify(x.images)===JSON.stringify(images);
    if(matches(current())){const start=Date.now();while(true){if(body()!==target||!matches(current()))throw Error('Unchanged description drifted');if(Date.now()-start>=stableMs)return {observed_at:new Date().toISOString(),...current(),stable_readback:true,unchanged:true};await new Promise(r=>setTimeout(r,Math.min(50,stableMs-(Date.now()-start))));}}
    target.focus();
    const before=typeof InputEvent==='function'?new InputEvent('beforeinput',{bubbles:true,cancelable:true,inputType:'insertReplacementText',data:paragraphs.join('\n')}):new Event('beforeinput',{bubbles:true,cancelable:true});
    if(target.dispatchEvent(before)===false||before.defaultPrevented)throw Error('Description beforeinput cancelled');
    if(body()!==target)throw Error('Description body changed before replacement');
    if(target.ownerDocument.execCommand('selectAll',false)!==true||target.ownerDocument.execCommand('insertHTML',false,html)!==true)throw Error('Description edit command rejected');
    target.dispatchEvent(new Event('input',{bubbles:true}));target.dispatchEvent(new Event('change',{bubbles:true}));target.blur();
    const start=Date.now();let since=null,last;
    while(true){
      if(body()!==target)throw Error('Description body replaced during readback');
      const result={paragraphs:[...target.querySelectorAll('p')].filter(e=>!e.querySelector('img')).map(e=>e.textContent),text:target.textContent,images:[...target.querySelectorAll('img')].map(e=>e.getAttribute('src'))};
      const key=JSON.stringify(result),ok=JSON.stringify(result.paragraphs)===JSON.stringify(paragraphs)&&result.text===paragraphs.join('')&&JSON.stringify(result.images)===JSON.stringify(images);
      if(ok){if(key!==last){last=key;since=Date.now();}if(Date.now()-since>=stableMs)return {observed_at:new Date().toISOString(),...result,stable_readback:true};}else{since=null;last=null;}
      if(Date.now()-start>=timeoutMs)throw Error('Description content did not persist after normal events');
      await new Promise(r=>setTimeout(r,Math.min(50,timeoutMs-(Date.now()-start))));
    }
  }
  function draftFieldSpec({pageId,plan,review,prepared,fields,descriptionSelector,mode='execute',context={},timeoutMs=5000,stableMs=100}) {
    if(prepared){prepared=prepareListingPlan(prepared);if(plan&&!same(plan,prepared.plan)||review&&!same(review,prepared.review))fail('Prepared edit plan/review changed');plan=prepared.plan;}
    else if(review)prepared=prepareListingPlan({plan,review});
    validateEditPlan(plan);plan=freezeCopy(plan);
    if(!Number.isInteger(timeoutMs)||timeoutMs<1||timeoutMs>10000||!Number.isInteger(stableMs)||stableMs<0||stableMs>timeoutMs)fail('Invalid description stable wait');
    if(!Array.isArray(fields))fail('Observed field controls required');
    if(prepared)for(const f of fields){
      const path=f?.plan_field;
      if(typeof path!=='string'||!/^(title|logistics\.weight_kg|logistics\.dimensions_cm\.[012]|sku_mapping\.(?:0|[1-9]\d*)\.(?:label|image_url)|category_attributes\.[A-Za-z_][A-Za-z0-9_-]*)$/.test(path))fail('Reviewed field needs an allowed primitive plan binding');
      let expected=plan;for(const key of path.split('.')){if(['__proto__','prototype','constructor'].includes(key)||!expected||typeof expected!=='object'||!Object.hasOwn(expected,key))fail('Unknown or unsafe plan field binding');expected=expected[key];}
      if(!['string','number','boolean'].includes(typeof expected)||typeof expected==='number'&&!Number.isFinite(expected)||!['string','number','boolean'].includes(typeof f.value)||typeof f.value==='number'&&!Number.isFinite(f.value))fail('Plan field binding must refer to a finite primitive value');
      if(typeof expected==='number'){if(f.numeric!==true||!/^\d+(\.\d+)?$/.test(String(f.value))||!Number.isFinite(Number(f.value))||Number(f.value)!==expected)fail('Reviewed numeric field differs from the frozen plan');}
      else if(f.numeric===true||String(f.value)!==String(expected))fail('Reviewed field value differs from the frozen plan binding');
    }
    fields=freezeCopy(fields.map(f=>({...f,inputMode:f.numeric?'native':f.inputMode??'dom'})));
    context={...context,listing_preparation:{reviewed:!!prepared,ready_to_publish:false,content_revision:plan.content_revision??null}};
    const steps=[{id:'verify_draft_identity',run:async({runner})=>page(runner,pageId,({draft_id})=>{if(new URL(location.href).searchParams.get('id')!==draft_id)throw Error('Draft ID changed');return {observed_at:new Date().toISOString(),draft_id};},{draft_id:plan.draft_id})}];
    if(mode!=='validate'){
      if(fields.length)steps.push({id:'fill_observed_fields',run:({runner})=>c.fillFieldsObserved(runner,{pageId,fields,timeoutMs,stableMs})});
      if(descriptionSelector)steps.push({id:'replace_description',run:({runner})=>page(runner,pageId,replaceDescription,{selector:descriptionSelector,paragraphs:plan.paragraphs,images:descriptionImages(plan),timeoutMs,stableMs})});
    }
    return {stage:'listing',steps,context,mode};
  }
  async function runDraftFields(options) {return executor.run(draftFieldSpec(options));}
  function deltaPlan(fields) {
    if(!Array.isArray(fields)||fields.length>100||fields.some(x=>typeof x!=='string'))fail('Explicit changed field list required');
    const groups=new Set(),checks=new Set();
    for(const field of fields){
      if(/^(title|paragraphs|description_images)$/.test(field)){groups.add('content');checks.add('title_description');if(field==='description_images'){checks.add('images_visual');groups.add('images');}}
      else if(/^(images|main_images)$/.test(field)){groups.add('images');for(const k of ['images_visual','main_image_count_and_order','sku_enabled_and_image_binding'])checks.add(k);groups.add('sku');}
      else if(/^logistics(?:\.(weight_kg|dimensions_cm(?:\.[012])?))?$/.test(field)){groups.add('logistics');groups.add('sku');checks.add('logistics');checks.add('pricing');}
      else if(/^category_attributes(?:\.[A-Za-z_][A-Za-z0-9_]*)?$/.test(field)){groups.add('category');groups.add('sku');for(const k of ['category_attributes','sku_enabled_and_image_binding','pricing'])checks.add(k);}
      else if(/^(sku_mapping(?:\.(?:0|[1-9]\d*)\.(?:label|image_url|price_myr|stock))?|enabled_sku_labels)$/.test(field)){groups.add('sku');for(const k of ['sku_enabled_and_image_binding','pricing','warehouse_stock'])checks.add(k);}
      else if(/^(price_template|warehouse|country|store|multi_country)$/.test(field)){groups.add('configuration');groups.add('sku');for(const k of ['pricing','warehouse_stock','my_only'])checks.add(k);}
      else fail('Unknown changed listing field: '+field);
    }
    return {groups:['content','images','category','logistics','sku','configuration'].filter(g=>groups.has(g)),checks:listingChecks.filter(k=>checks.has(k))};
  }
  async function runListingCycle({pageId,identity,readback,detailEvidence,configurationReader,applyMyPricing=false,prepared,fields=[],descriptionSelector,changedFields=[],mode='validate',context={},timeoutMs=5000,stableMs=100}={}) {
    if(!Number.isInteger(pageId)||!identity||!/^pdd:\d+$|^1688:\d+$/.test(identity.source_key)||!id(identity.draft_id)||!['validate','execute'].includes(mode)||!Number.isInteger(timeoutMs)||timeoutMs<1||timeoutMs>10000||!Number.isInteger(stableMs)||stableMs<0||stableMs>timeoutMs)fail('Fixed listing identity, mode and bounded wait required');
    validateListingControls(readback,{snapshot:true});validatePreparedDetail(detailEvidence,identity);
    if(!configurationReader&&readConfiguration&&(!readback.fields.price_template||!readback.fields.warehouse))configurationReader=runner=>readConfiguration(runner,{pageId,draftId:identity.draft_id});
    if(configurationReader!==undefined&&typeof configurationReader!=='function')fail('Configuration reader must use the existing normal controls');
    if(applyMyPricing&&typeof applyPricing!=='function')fail('Existing MY pricing application helper required');
    let edit=null;const requestedChanges=freezeCopy(changedFields);deltaPlan(changedFields);
    if(mode==='execute'){
      prepared=prepareListingPlan(prepared);if(prepared.plan.source_key!==identity.source_key||prepared.plan.draft_id!==identity.draft_id)fail('Fixed edit identity differs from reviewed plan');
      edit=draftFieldSpec({pageId,prepared,fields,descriptionSelector,mode,timeoutMs,stableMs});
      deltaPlan(fields.map(f=>f.plan_field));
    }else if(fields.length||descriptionSelector)fail('Validate cycle cannot carry editing controls');
    const controls=freezeCopy(readback),boundIdentity=freezeCopy(identity),detail=detailEvidence?freezeCopy(detailEvidence):null;
    const args={controls,identity:boundIdentity,detailEvidence:detail,snapshot:true,contentRevision:prepared?.plan.content_revision,timeoutMs,stableMs};
    const steps=[...(configurationReader?[{id:'read_configuration',run:async({runner,context})=>context.listing_configuration=await configurationReader(runner)}]:[]),{id:'read_current_listing',run:async({runner,context})=>{
      const baseline=await page(runner,pageId,readListingPage,{...args,configurationReadback:context.listing_configuration});if(baseline.country!=='MY'||baseline.store!=='AutoRide.-MY'||baseline.multi_country!==false||baseline.errors.length||baseline.uploads_pending)fail('Fixed listing baseline has wrong store, form error or pending upload');
      const actual=[...requestedChanges];
      if(edit){
        for(const field of fields){let current=baseline;for(const key of field.plan_field.split('.'))current=current?.[key];if(field.numeric?Number(current)!==Number(field.value):current!==field.value)actual.push(field.plan_field);}
        if(descriptionSelector){if(!same(baseline.paragraphs,prepared.plan.paragraphs)||baseline.description_text!==prepared.plan.paragraphs.join(''))actual.push('paragraphs');if(!same(baseline.description_images,descriptionImages(prepared.plan)))actual.push('description_images');}
      }
      context.cycle_changes=[...new Set(actual)];context.cycle_delta=deltaPlan(context.cycle_changes);
      context.listing_baseline=baseline;return baseline;
    }},...(edit?.steps.filter(s=>s.id!=='verify_draft_identity')??[]),...(applyMyPricing?[{id:'apply_my_price_template',run:async({runner,context})=>{
      if(context.cycle_changes.some(x=>x.startsWith('logistics')))fail('Save logistics and reload its actual detail before applying pricing');
      const mapping=context.listing_baseline.all_sku_mapping;if(!mapping?.length||mapping.some(x=>!x.source_sku_id))fail('Complete current source SKU mapping required for pricing');
      context.pricing_application=await applyPricing(runner,{pageId,draftId:identity.draft_id,skuMapping:mapping});
      context.cycle_changes=[...new Set([...context.cycle_changes,'price_template'])];context.cycle_delta=deltaPlan(context.cycle_changes);return context.pricing_application;
    }}]:[]),{id:'read_changed_listing',run:async({runner,context})=>{
      const delta=context.cycle_delta;if(!delta.groups.length)return {read_scope:'delta',read_groups:[],no_changes:true,ready_to_publish:false};
      // An unsaved edit must not keep borrowing source-SKU facts from the old response.
      // Final preflight still requires a newly saved detail binding and all nine checks.
      const configurationReadback=context.pricing_application?context.listing_configuration:configurationReader&&delta.groups.includes('configuration')?await configurationReader(runner):null;
      const observed=await page(runner,pageId,readListingPage,{...args,detailEvidence:edit?null:detail,readGroups:delta.groups,configurationReadback,pricingApplication:context.pricing_application,allowUnsavedPricing:!!context.pricing_application});
      if(observed.country!=='MY'||observed.store!=='AutoRide.-MY'||observed.multi_country!==false||observed.errors.length||observed.uploads_pending)fail('Fixed listing delta has wrong store, form error or pending upload');
      context.listing_delta=observed;return observed;
    }},{id:'summarize_listing',run:({context})=>({source_key:identity.source_key,draft_id:identity.draft_id,mode,full_reads:1,delta_reads:context.cycle_delta.groups.length?1:0,changed_fields:context.cycle_changes,invalidated_checks:context.cycle_delta.checks,baseline_observed_at:context.listing_baseline.observed_at,delta_observed_at:context.listing_delta?.observed_at??null,observation_gaps:[...new Set([...context.listing_baseline.observation_gaps.filter(x=>!context.pricing_application||!['price_template','price_template_not_exposed','warehouse'].includes(x)),...context.listing_delta?.observation_gaps??[]])],price_template:context.pricing_application?.price_template??null,pricing_persisted:context.pricing_application?false:null,ready_to_publish:false,business_outcome:'unknown'})}];
    return executor.run({stage:'listing',steps,context:{...context},mode});
  }
  async function runObservedStage({stage,steps,context={},mode='execute',resume}) {
    if(!['selection_collection','listing','product_discount','flash_sale'].includes(stage))fail('Unknown workflow stage');
    return executor.run({stage,steps,context,mode,resume});
  }
  return {runCampaign,runDraftFields,runListingCycle,validateEditPlan,prepareListingPlan,verifyListingReadback,runListingPreflight,runListingSnapshot,prepareDraftDetailEvidence,runObservedStage,verifyRenewal,verifyCampaignTerminal,
    campaignControls:{read:(r,pageId)=>page(r,pageId,inspectCampaign),fill,checkRenewal,addExact,setDiscount}};
}

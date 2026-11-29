// Dependency-free factory: CLI emit serializes this entire closure for functions.exec.
export function createBrowserHelpers() {
  const fail=message=>{throw new Error(message);};
  const texts=r=>(r?.content??[]).filter(x=>x.type==='text').map(x=>x.text).join('\n');
  function snapshotTextNodes(r) {
    return texts(r).split('\n').map(line=>line.match(/^\s*uid=(\S+)\s+(?:StaticText\s+)?("(?:\\.|[^"\\])*")\s*$/)).filter(Boolean).map(x=>({uid:x[1],text:JSON.parse(x[2])}));
  }
  function toolValue(r) {
    if(r?.structuredContent!==undefined)return r.structuredContent;
    const text=texts(r),json=text.match(/```json\s*([\s\S]*?)\s*```/)?.[1]??text;
    try{return JSON.parse(json);}catch{return r;}
  }
  function toolError(value,seen=new Set()) {
    if(!value||typeof value!=='object'||seen.has(value))return null;
    seen.add(value);
    // Inspect diagnostic fields only; never enumerate the full response or headers.
    const diagnosticText=[value.text,value.output,...(Array.isArray(value.content)?value.content.filter(x=>x?.type==='text').map(x=>x.text):[])].filter(x=>typeof x==='string');
    for(const text of diagnosticText){
      const match=/(?:^|\n)\s*((?:Error\b|Script failed\b)[\s\S]*)/i.exec(text);
      if(match)return match[1].slice(0,250);
    }
    const error=value.error;
    if(error&&typeof error==='object')for(const key of ['reason','message'])if(typeof error[key]==='string'&&error[key].trim())return error[key].slice(0,250);
    let fallback=null;
    for(const text of diagnosticText){
      const json=text.match(/```json\s*([\s\S]*?)\s*```/)?.[1]??text;
      let parsed;try{parsed=JSON.parse(json);}catch{}
      const e=toolError(parsed,seen);if(e&&e!=='Tool reported failure')return e;if(e)fallback=e;
    }
    const nested=toolError(value.structuredContent,seen);
    if(nested&&nested!=='Tool reported failure')return nested;
    if(value.isError===true||value.ok===false||(value.exit_code!==undefined&&value.exit_code!==null&&Number(value.exit_code)!==0))return 'Tool reported failure';
    return nested??fallback;
  }
  function createCheckedRunner(call,{now=()=>Date.now(),onRecord=()=>{}}={}) {
    if(typeof call!=='function')fail('Existing tool call function required');
    let blocked=null,busy=false;const records=[];
    return {records,get blocked(){return blocked;},async step(name,args,{expect}={}){
      if(blocked)fail('Runner blocked: '+blocked);if(busy){blocked='Concurrent browser steps are forbidden';fail(blocked);}busy=true;
      const started=Number(new Date(now()));let toolEnd=null,record,result,recorded=false;
      try{
        result=await call(name,args);toolEnd=Number(new Date(now()));
        if(blocked)fail('Runner blocked: '+blocked);
        const error=toolError(result);if(error)fail(error);
        if(expect&&await expect(result)!==true)fail('Expected feedback missing or incorrect');
        record={name,started_at:new Date(started).toISOString(),finished_at:new Date(now()).toISOString(),tool_elapsed_ms:toolEnd-started,status:'checked',business_outcome:'unknown'};
        records.push(record);recorded=true;await onRecord(record);return result;
      }catch(error){
        blocked=error.message;
        record={name,started_at:new Date(started).toISOString(),finished_at:new Date(now()).toISOString(),tool_elapsed_ms:(toolEnd??Number(new Date(now())))-started,status:'failed',business_outcome:'unknown',error:blocked};
        if(!recorded)records.push(record);
        else Object.assign(records.at(-1),record);
        try{await onRecord(record);}catch{}throw error;
      }finally{busy=false;}
    }};
  }
  function campaignPage({onlineId,fields,maxChars}) {
    const visible=e=>e.getBoundingClientRect().height>0&&getComputedStyle(e).visibility!=='hidden';
    const roots=[...document.querySelectorAll('main')],body=roots.map(e=>e.innerText).join('\n');
    const allIds=[...new Set([...body.matchAll(/商品ID[：:]\s*(\d+)/g)].map(x=>x[1]))];
    const result={observed_at:new Date().toISOString(),ids:allIds.slice(0,10),fields:{},rows:[],errors:[],truncated:allIds.length>10};
    for(const [name,spec]of Object.entries(fields)){
      const selector=typeof spec==='string'?spec:spec.selector,index=typeof spec==='string'?0:spec.index??0;
      const elements=[...document.querySelectorAll(selector)].filter(visible),e=elements[index];
      result.fields[name]=e?(e.type==='checkbox'?e.checked:String(e.value??e.innerText??'').slice(0,160)):null;
    }
    const rows=[...document.querySelectorAll('tr,.virtual-table-tr')].filter(visible).filter(e=>!onlineId||new RegExp('商品ID[：:]\\s*'+onlineId+'(?!\\d)').test(e.innerText));
    result.rows=rows.slice(0,2).map(e=>e.innerText.slice(0,1000));
    result.errors=[...document.querySelectorAll('.t-message--error,.t-form__status')].filter(visible).map(e=>e.innerText.slice(0,200)).filter(Boolean).slice(0,3);
    if(rows.length>2||rows.some(e=>e.innerText.length>1000))result.truncated=true;
    while(JSON.stringify(result).length>maxChars){result.truncated=true;if(result.rows.length)result.rows.pop();else if(Object.keys(result.fields).length)delete result.fields[Object.keys(result.fields).at(-1)];else if(result.errors.length)result.errors.pop();else break;}
    return result;
  }
  function campaignReadScript({onlineId=null,fields={store:'input[placeholder="请选择店铺"]',name:'input[placeholder="请输入活动名称"]',start:{selector:'input[placeholder="请选择日期"]',index:0},end:{selector:'input[placeholder="请选择日期"]',index:1},discount:'input[placeholder="请输入折扣"]',price:'input[placeholder="请输入售价"]'},maxChars=3000}={}) {
    if(onlineId!==null&&!/^\d{1,32}$/.test(onlineId))fail('Invalid online ID');
    if(!Number.isInteger(maxChars)||maxChars<512||maxChars>10000||Object.keys(fields).length>12)fail('Read budget must be 512..10000 characters and at most 12 fields');
    return `() => (${campaignPage.toString()})(${JSON.stringify({onlineId,fields,maxChars})})`;
  }
  function stablePage({selector,property,expected,timeoutMs,stableMs}) {
    return (async()=>{
      const start=Date.now();let stableAt=null,last;
      while(true){
        const elements=[...document.querySelectorAll(selector)].filter(e=>e.getBoundingClientRect().height>0&&getComputedStyle(e).visibility!=='hidden');
        if(elements.length>1)throw Error('Ambiguous visible field');
        last=property==='visible'?elements.length===1:elements[0]?.[property]??null;
        if(last===expected){stableAt??=Date.now();if(Date.now()-stableAt>=stableMs)return {ok:true,value:last,wait_ms:Date.now()-start};}else stableAt=null;
        if(Date.now()-start>=timeoutMs)throw Error('Field wait timeout: '+selector);
        await new Promise(r=>setTimeout(r,Math.min(100,timeoutMs-(Date.now()-start))));
      }
    })();
  }
  function stableReadScript({selector,property='value',expected,timeoutMs=5000,stableMs=100}) {
    if(typeof selector!=='string'||!selector||!['value','innerText','textContent','visible'].includes(property)||expected===undefined)fail('Observed selector/property/expected required');
    if(!Number.isInteger(timeoutMs)||timeoutMs<1||timeoutMs>10000||!Number.isInteger(stableMs)||stableMs<0||stableMs>timeoutMs)fail('Wait bounds must be 1..10000ms');
    return `() => (${stablePage.toString()})(${JSON.stringify({selector,property,expected,timeoutMs,stableMs})})`;
  }
  function normalInputPage({fields,single}) {
    const field=s=>{const all=[...document.querySelectorAll(s.selector)].filter(e=>e.getBoundingClientRect().height>0&&getComputedStyle(e).visibility!=='hidden');if(s.index===undefined&&all.length!==1)throw Error('Editable input must be unique');const e=all[s.index??0];if(!e)throw Error('Observed visible input missing');if(e.isConnected===false||e.disabled||e.readOnly||e.hidden||e.matches?.(':disabled')||e.getAttribute?.('aria-disabled')==='true'||!['INPUT','TEXTAREA'].includes(e.tagName)||['hidden','checkbox','radio','file','button','image','reset','submit'].includes(e.type))throw Error('Observed input not editable');return e;};
    // Resolve the entire observed group before changing any control. The setter is
    // the public DOM value setter; framework stores and private state are untouched.
    const elements=fields.map(field);if(new Set(elements).size!==elements.length)throw Error('Duplicate observed input');
    for(const [i,s]of fields.entries()){
      const e=elements[i];if(field(s)!==e)throw Error('Observed input changed during batch');e.focus();if(field(s)!==e)throw Error('Observed input changed during focus');
      const options={bubbles:true,cancelable:true,inputType:'insertReplacementText',data:s.value};
      const before=typeof InputEvent==='function'?new InputEvent('beforeinput',options):new Event('beforeinput',options);
      if(e.dispatchEvent(before)===false||before.defaultPrevented)throw Error('Observed input beforeinput cancelled');
      if(field(s)!==e)throw Error('Observed input changed during beforeinput');
      const proto=e.tagName==='TEXTAREA'?HTMLTextAreaElement.prototype:HTMLInputElement.prototype;
      Object.getOwnPropertyDescriptor(proto,'value').set.call(e,s.value);
      e.dispatchEvent(typeof InputEvent==='function'?new InputEvent('input',{bubbles:true,inputType:'insertReplacementText',data:s.value}):new Event('input',{bubbles:true}));
      e.dispatchEvent(new Event('change',{bubbles:true}));e.blur();
    }
    return single?{value:elements[0].value}:{fields:fields.map((s,i)=>({selector:s.selector,index:s.index??null,value:elements[i].value}))};
  }
  function normalInputScript({selector,value,index,numeric,fields}) {
    const single=fields===undefined,list=single?[{selector,value,index,numeric}]:fields;
    if(!Array.isArray(list)||!list.length||list.length>200)fail('Observed fields required');
    const observed=list.map(f=>{if(!f||typeof f.selector!=='string'||!f.selector||!['string','number'].includes(typeof f.value)||f.index!==undefined&&(!Number.isInteger(f.index)||f.index<0)||f.numeric!==undefined&&typeof f.numeric!=='boolean')fail('Observed selector, value and valid field index required');const value=String(f.value);if(f.numeric&&(!/^\d+(\.\d+)?$/.test(value)||!Number.isFinite(Number(value))))fail('Invalid numeric input');return {selector:f.selector,value,...(f.index===undefined?{}:{index:f.index})};});
    return `() => (${normalInputPage.toString()})(${JSON.stringify({fields:observed,single})})`;
  }
  const format=ms=>new Date(ms+8*3600000).toISOString().slice(0,19).replace('T',' ');
  function epoch(value){if(typeof value==='string'&&!/(Z|[+-]\d{2}:\d{2})$/.test(value))fail('Now needs explicit timezone');const n=Number(new Date(value));if(!Number.isFinite(n))fail('Invalid time');return n;}
  function localEpoch(value){if(typeof value!=='string'||!/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(value))fail('Invalid local date');const ms=Date.parse(value.replace(' ','T')+'+08:00');if(!Number.isFinite(ms)||format(ms)!==value)fail('Invalid calendar date');return ms;}
  function endTime(start,kind){
    if(kind==='flash')return start+3*86400000;
    const d=new Date(start+8*3600000),day=d.getUTCDate();d.setUTCDate(1);d.setUTCMonth(d.getUTCMonth()+6);
    const last=new Date(Date.UTC(d.getUTCFullYear(),d.getUTCMonth()+1,0)).getUTCDate();d.setUTCDate(Math.min(day,last));return d.getTime()-8*3600000;
  }
  function planCampaign({kind,now,currentDates=null}) {
    if(!['flash','discount'].includes(kind))fail('Campaign kind must be flash or discount');
    const captured=epoch(now),start=Math.floor(captured/1000)*1000+120000,end=endTime(start,kind);let left=false;
    if(currentDates!==null){if(!Array.isArray(currentDates)||currentDates.length!==2)fail('Two current dates required');const [a,b]=currentDates.map(localEpoch);if(b<=a)fail('Current dates are reversed');left=start<a||(start===a&&end<b);}
    return {kind,captured_at:new Date(captured).toISOString(),timezone:'Asia/Kuala_Lumpur',start:format(start),end:format(end),discount_off_pct:kind==='flash'?49:48,date_order:left?['end','start']:['start','end'],order:['set_dates','add_products','set_discount','pre_save_read']};
  }
  function preSaveCampaign({plan,observed,onlineId,price,now}) {
    if(typeof onlineId!=='string'||!/^\d{1,32}$/.test(onlineId))fail('Invalid exact online ID');
    const expected=planCampaign({kind:plan.kind,now:plan.captured_at});
    if(plan.start!==expected.start||plan.end!==expected.end||plan.discount_off_pct!==expected.discount_off_pct)fail('Changed schedule plan');
    const f=observed.fields??{},money=v=>{if(!/^\d+(\.\d{1,2})?$/.test(String(v))||Number(v)<=0)fail('Invalid price');return Math.round(Number(v)*100);};
    if(observed.truncated!==false||!Array.isArray(observed.errors)||observed.errors.length)fail('Incomplete or erroneous campaign read');
    if(f.store!=='Tiktok / 马来西亚 / AutoRide.-MY')fail('Exact target-store readback required');
    if(!Array.isArray(observed.ids)||observed.ids.length!==1||observed.ids[0]!==onlineId)fail('Campaign whitelist mismatch');
    if(String(f.discount)!==String(expected.discount_off_pct)||money(f.price)!==money(price))fail('Campaign discount/price mismatch');
    if((observed.auto_renew??f.auto_renew)!==true)fail('Auto-renew must be verified true');
    if(f.start!==plan.start||f.end!==plan.end||localEpoch(f.start)-epoch(now)<30000)fail('Campaign dates changed or start is stale');
    return {ready_to_save:true,business_outcome:'unknown',order:expected.order};
  }
  async function setObservedTime(runner,{pageId,outerUid,desired,componentOrder=['hour','minute','second'],closeUid}) {
    // All parsing happens inside expectations, so parser errors also latch fail-stop.
    const tool=n=>'mcp__chrome_devtools__'+n,viewer='.t-date-picker__panel-time-viewer';
    if(typeof outerUid!=='string'||!outerUid||!/^([01]\d|2[0-3]):[0-5]\d:[0-5]\d$/.test(desired))fail('Valid current outer UID and HH:mm:ss required');
    if(!Array.isArray(componentOrder)||componentOrder.length!==3||new Set(componentOrder).size!==3||componentOrder.some(x=>!['hour','minute','second'].includes(x)))fail('Invalid component order');
    if(closeUid!==undefined&&(typeof closeUid!=='string'||!closeUid.trim()))fail('closeUid must be a nonempty observed outside UID');
    await runner.step(tool('click'),{pageId,uid:outerUid});
    const wait=async(property,expected)=>runner.step(tool('evaluate_script'),{pageId,function:stableReadScript({selector:viewer,property,expected}),waitForStableDom:false},{expect:r=>{const v=toolValue(r);return v.ok===true&&v.value===expected;}});
    await wait('visible',true);let current,cells;
    await runner.step(tool('take_snapshot'),{pageId},{expect:r=>{
      const nodes=snapshotTextNodes(r),viewers=nodes.filter(x=>/^([01]\d|2[0-3]):[0-5]\d:[0-5]\d$/.test(x.text));if(viewers.length!==1)fail('Missing or ambiguous current time viewer');
      const i=nodes.indexOf(viewers[0]);current=viewers[0].text.split(':');cells=nodes.slice(i+1).filter(x=>/^\d{1,2}$/.test(x.text)).map(x=>[null,x.uid,x.text]);
      if(cells.length!==144||new Set([viewers[0].uid,...cells.map(x=>x[1])]).size!==145)fail('Time option sequence must have unique observed UIDs');
      let offset=0;for(const count of [24,60,60]){for(let n=0;n<count;n++)if(Number(cells[offset+n]?.[2])!==n)fail('Time option sequence mismatch');offset+=count;}
      return true;
    }});
    const target=desired.split(':'),index={hour:0,minute:1,second:2},offset={hour:0,minute:24,second:84};
    for(const component of componentOrder){const i=index[component];if(current[i]!==target[i])await runner.step(tool('click'),{pageId,uid:cells[offset[component]+Number(target[i])][1]});}
    await wait('innerText',desired);let confirm;
    await runner.step(tool('take_snapshot'),{pageId},{expect:r=>{const buttons=texts(r).split('\n').map(x=>x.match(/uid=(\S+) button "确定"\s*$/)).filter(Boolean);if(buttons.length!==1)fail('Ambiguous date confirmation');confirm=buttons[0][1];return true;}});
    await runner.step(tool('click'),{pageId,uid:confirm});
    if(closeUid!==undefined)await runner.step(tool('click'),{pageId,uid:closeUid});
    await wait('visible',false);
    return {desired,main_dates_readback_required:true,business_outcome:'unknown'};
  }
  return {createCheckedRunner,toolValue,snapshotTextNodes,campaignReadScript,stableReadScript,normalInputScript,planCampaign,preSaveCampaign,setObservedTime};
}
export const {createCheckedRunner,toolValue,snapshotTextNodes,campaignReadScript,stableReadScript,normalInputScript,planCampaign,preSaveCampaign,setObservedTime}=createBrowserHelpers();

// A response-metadata observation barrier, not an ingestion/business success proof.
// The factory is self-contained for the existing tool host and creates no connection.
export function createQueryBarrier({helpers:h,path,filters,render=null,timeoutMs=5000,metadataPageSize=1000,now=()=>Date.now(),pause=ms=>new Promise(r=>setTimeout(r,ms))}={}) {
  const fail=m=>{throw Error(m);};
  if(typeof h?.toolValue!=='function')fail('Existing browser helpers required');
  if(typeof path!=='string'||!/^\/[A-Za-z0-9_./-]+$/.test(path))fail('Observed request path required');
  if(!Number.isInteger(timeoutMs)||timeoutMs<100||timeoutMs>10000)fail('Query timeout must be100..10000ms');
  if(!Number.isInteger(metadataPageSize)||metadataPageSize<1||metadataPageSize>1000)fail('Metadata page size must be an integer1..1000');
  if(!Array.isArray(filters)||!filters.length||filters.length>12||filters.some(f=>!f||typeof f.selector!=='string'||!f.selector||!['value','checked'].includes(f.property??'value')||f.index!==undefined&&(!Number.isInteger(f.index)||f.index<0)||f.value===undefined))fail('Observed query filters required');
  if(typeof now!=='function'||typeof pause!=='function')fail('Query clock and pause must be functions');
  if(render!==null&&(!render||['rootSelector','loadingSelector','rowSelector','emptySelector','emptyText'].some(k=>typeof render[k]!=='string'||!render[k].trim())))fail('Observed table render selectors and explicit empty text required');
  const expected=filters.map(f=>({selector:f.selector,index:f.index??null,property:f.property??'value',value:f.value}));
  const renderConfig=render===null?null:Object.fromEntries(['rootSelector','loadingSelector','rowSelector','emptySelector','emptyText'].map(k=>[k,render[k]]));
  let captureSequence=0;
  const clock=()=>{const n=Number(new Date(now()));if(!Number.isFinite(n))fail('Invalid query clock');return n;};
  const text=r=>(r?.content??[]).filter(x=>x?.type==='text').map(x=>x.text).join('\n');
  const metadataTool='mcp__chrome_devtools__list_network_requests';
  function parseMetadata(result,pageIdx){
    const output=text(result);
    if(/(?:^|\n)\s*No (?:network )?requests(?: found| to display)?\.?\s*(?:\n|$)/i.test(output))return {total:0,pages:1,page:0,rows:[]};
    const header=output.match(/Showing\s+(\d+)\s*-\s*(\d+)\s+of\s+(\d+)\s*\(Page\s+(\d+)\s+of\s+(\d+)\)/i);
    if(!header)fail('Network pagination metadata missing or unrecognized');
    const [from,to,total,page,pages]=header.slice(1).map(Number);
    if(![from,to,total,page,pages].every(Number.isSafeInteger)||total<1||pages!==Math.ceil(total/metadataPageSize)||page!==pageIdx+1||from!==pageIdx*metadataPageSize+1||to!==Math.min((pageIdx+1)*metadataPageSize,total))fail('Network pagination metadata is inconsistent');
    const lines=output.split('\n').map(x=>x.trim()).filter(x=>/^(?:[-*]\s*)?reqid=/.test(x));
    if(lines.length!==to-from+1)fail('Network request metadata page is incomplete');
    const rows=lines.map(line=>{
      const m=line.match(/^(?:[-*]\s*)?reqid=(\d+)\s+([A-Z]+)\s+(\S+)\s+\[([^\]]+)\]\s*$/i);if(!m)fail('Network request metadata is unrecognized');
      const id=Number(m[1]);if(!Number.isSafeInteger(id)||id<1)fail('Network request ID is invalid');
      const url=m[3].match(/^(https?):\/\/([^/?#]+)(\/[^?#]*)?(?:[?#].*)?$/i);
      const status=/^\d{3}$/.test(m[4])?Number(m[4]):m[4].toLowerCase();
      return {id,origin:url?url[1].toLowerCase()+'://'+url[2].toLowerCase():null,path:url?url[3]??'/':null,status};
    });
    for(let i=1;i<rows.length;i++)if(rows[i].id<=rows[i-1].id)fail('Network request metadata order is ambiguous');
    return {total,pages,page:page-1,rows};
  }
  async function snapshot(runner,pageId,start){
    const read=async pageIdx=>{
      if(clock()-start>timeoutMs)fail('Query metadata observation timeout');
      return parseMetadata(await runner.step(metadataTool,{pageId,resourceTypes:['xhr','fetch'],pageSize:metadataPageSize,pageIdx}),pageIdx);
    };
    const first=await read(0),rows=[...first.rows];
    for(let pageIdx=1;pageIdx<first.pages;pageIdx++){
      const next=await read(pageIdx);if(next.total!==first.total||next.pages!==first.pages)fail('Network pagination changed during observation; reconcile query');rows.push(...next.rows);
    }
    if(rows.length!==first.total||new Set(rows.map(x=>x.id)).size!==rows.length)fail('Network metadata snapshot incomplete or ambiguous');
    for(let i=1;i<rows.length;i++)if(rows[i].id<=rows[i-1].id)fail('Network pagination request order is ambiguous');
    return {rows,total:first.total,watermark:rows.at(-1)?.id??0};
  }
  async function verifyFilters(runner,pageId){
    const script=`() => {const filters=${JSON.stringify(expected)};const visible=e=>!!e&&e.getBoundingClientRect().height>0&&getComputedStyle(e).visibility!=='hidden';for(const f of filters){const all=[...document.querySelectorAll(f.selector)].filter(e=>visible(e)||(f.property==='checked'&&visible(e.closest?.('label'))));if(f.index===null&&all.length!==1)throw Error('Query filter is missing or ambiguous');const e=all[f.index??0];if(!e||e.type==='password')throw Error('Query filter unavailable');const actual=e[f.property];if(actual!==f.value)throw Error('Query filter changed');}const errors=[...document.querySelectorAll('.t-message--error,.t-form__status,.t-alert--error')].filter(visible).map(e=>e.innerText.trim()).filter(Boolean);if(errors.length)throw Error('Visible UI query error');return {filters_verified:true,page_origin:location.origin,page_path:location.pathname};}`;
    const result=h.toolValue(await runner.step('mcp__chrome_devtools__evaluate_script',{pageId,function:script,waitForStableDom:false}));
    if(result?.filters_verified!==true||typeof result.page_origin!=='string'||typeof result.page_path!=='string')fail('Query filter verification metadata missing');
    return result;
  }
  const matching=(state,origin)=>state.rows.filter(r=>r.path===path&&r.origin===origin);
  const pauseOrFail=async(start,reason)=>{const remaining=timeoutMs-(clock()-start);if(remaining<=0)fail(reason+' timeout');await pause(Math.min(50,remaining));};
  function checkPage(pageId){if(!Number.isInteger(pageId)||pageId<1)fail('Explicit query page ID required');}
  async function renderPage(o) {
    const visible=e=>!!e&&e.getBoundingClientRect().height>0&&getComputedStyle(e).visibility!=='hidden';
    const start=Date.now();let sawLoading=false,last=null,stableAt=null,observer=null;
    const tableRoots=[...document.querySelectorAll(o.render.rootSelector)].filter(visible);
    if(tableRoots.length!==1)throw Error('Query render root missing or ambiguous');
    const root=tableRoots[0],hasLoadingClass=value=>String(value??'').split(/\s+/).includes('t-loading__parent--relative');
    const inspect=()=>{
      if(!visible(root))throw Error('Query render root became hidden');
      for(const f of o.filters){
        const all=[...document.querySelectorAll(f.selector)].filter(e=>visible(e)||(f.property==='checked'&&visible(e.closest?.('label'))));
        if(f.index===null&&all.length!==1)throw Error('Query filter is missing or ambiguous');const e=all[f.index??0];
        if(!e||e.type==='password'||e[f.property]!==f.value)throw Error('Query filter changed during render');
      }
      const errors=[...document.querySelectorAll('.t-message--error,.t-form__status,.t-alert--error')].filter(visible).map(e=>e.innerText.trim()).filter(Boolean);
      if(errors.length)throw Error('Visible UI query error during render');
      const loading=hasLoadingClass(root.className)||[...root.querySelectorAll(o.render.loadingSelector)].some(visible);
      if(loading)sawLoading=true;
      // Virtual recycling keeps positive-height old rows parked at translateY(-9999px).
      // Count data rows intersecting this table, independently of the browser viewport.
      const intersectsTable=e=>{
        const a=e.getBoundingClientRect(),b=root.getBoundingClientRect();
        if(['top','bottom','left','right'].some(k=>!Number.isFinite(a[k])||!Number.isFinite(b[k])))throw Error('Query data-row geometry is not observable');
        return a.bottom>b.top&&a.top<b.bottom&&a.right>b.left&&a.left<b.right;
      };
      const rows=[...root.querySelectorAll(o.render.rowSelector)].filter(e=>visible(e)&&e.querySelector('.virtual-table-td,td')&&intersectsTable(e));
      const empties=[...root.querySelectorAll(o.render.emptySelector)].filter(visible).filter(e=>e.innerText.trim()===o.render.emptyText);
      const empty=rows.length===0&&empties.length===1,ready=!loading&&((rows.length>0&&empties.length===0)||empty);
      const fingerprint=JSON.stringify({loading,rows:rows.map(e=>e.innerText.replace(/\s+/g,' ').trim()),empty,empty_count:empties.length});
      return {loading,ready,empty,row_count:rows.length,fingerprint};
    };
    try{
      const initial=inspect();
      if(o.click){
        if(initial.loading)throw Error('Query table already loading before click');
        if(typeof MutationObserver==='function'){
          observer=new MutationObserver(records=>{
            if(records.some(r=>r.target===root&&r.attributeName==='class'&&hasLoadingClass(r.oldValue)))sawLoading=true;
            if(hasLoadingClass(root.className)||[...root.querySelectorAll(o.render.loadingSelector)].some(visible))sawLoading=true;
          });
          observer.observe(root,{subtree:true,attributes:true,attributeOldValue:true,childList:true,characterData:true});
        }
        const containers=[...document.querySelectorAll(o.click.root)].filter(visible);if(containers.length!==1)throw Error('Query button root missing or ambiguous');
        const buttons=[...containers[0].querySelectorAll(o.click.selector??'button')].filter(e=>visible(e)&&
          (o.click.selector||e.innerText.trim()===o.click.text)&&!e.disabled&&e.getAttribute?.('aria-disabled')!=='true'&&!e.classList?.contains('t-is-disabled'));
        if(buttons.length!==1)throw Error('Query button missing or ambiguous');buttons[0].click();
      }
      while(true){
        const state=inspect();
        if(state.ready&&(!o.requireCycle||sawLoading)){
          if(state.fingerprint!==last){last=state.fingerprint;stableAt=Date.now();}
          if(Date.now()-stableAt>=100)return {render_verified:true,loading_cycle_observed:sawLoading,row_count:state.row_count,empty:state.empty,loading:false,stable_ms:Date.now()-stableAt};
        }else{last=null;stableAt=null;}
        if(Date.now()-start>=o.timeoutMs)throw Error(o.requireCycle&&!sawLoading?'Query render loading cycle not observed; current empty table is unproven':'Query result render timeout');
        await new Promise(r=>setTimeout(r,Math.min(25,o.timeoutMs-(Date.now()-start))));
      }
    }finally{observer?.disconnect();}
  }
  async function observeRender(runner,pageId,{requireCycle=false,click=null,timeout=timeoutMs}={}) {
    if(!renderConfig)return {render_verified:false,loading_cycle_observed:false};
    if(timeout<1)fail('Query result render timeout');
    const args={render:renderConfig,filters:expected,requireCycle,click,timeoutMs:Math.min(timeoutMs,timeout)};
    const result=h.toolValue(await runner.step('mcp__chrome_devtools__evaluate_script',{pageId,function:'() => ('+renderPage.toString()+')('+JSON.stringify(args)+')',waitForStableDom:false}));
    if(result?.render_verified!==true||result.loading!==false||!Number.isInteger(result.row_count)||typeof result.empty!=='boolean'||!(result.row_count>0||result.empty))fail('Current table render is not verified');
    return result;
  }
  function verifyBefore(before,pageId,phase){
    if(!before||before.pageId!==pageId||before.path!==path||before.phase!==phase||!Number.isSafeInteger(before.watermark)||before.watermark<0||!Number.isSafeInteger(before.total)||before.total<0||before.filters_verified!==true)fail('Matching query page/path watermark required');
  }
  async function capture(runner,{pageId,phase=null}={}){
    checkPage(pageId);const start=clock(),ui=await verifyFilters(runner,pageId);
    while(true){
      const state=await snapshot(runner,pageId,start),old=matching(state,ui.page_origin);
      if(old.some(r=>r.status!=='pending'&&typeof r.status!=='number'&&!String(r.status).startsWith('failed')))fail('Existing query request metadata status is unknown');
      if(!old.some(r=>r.status==='pending')){
        const render_baseline=await observeRender(runner,pageId,{timeout:timeoutMs-(clock()-start)});
        return {pageId,phase,path,capture_id:String(++captureSequence)+':'+String(clock()),watermark:state.watermark,total:state.total,page_origin:ui.page_origin,page_path:ui.page_path,captured_at:new Date(clock()).toISOString(),filters_verified:true,render_baseline,observation_only:true};
      }
      await pauseOrFail(start,'Existing query pending completion');
    }
  }
  async function click(runner,{pageId,phase=null,before,text='查询',root='main',selector}={}){
    checkPage(pageId);verifyBefore(before,pageId,phase);
    if(typeof root!=='string'||!root||(selector===undefined?(typeof text!=='string'||!text.trim()):
        (typeof selector!=='string'||!selector.trim())))fail('Observed query button text/root required');
    if(!renderConfig)fail('Query click render tracking requires render configuration');
    const proof=await observeRender(runner,pageId,{requireCycle:true,click:{text,root,selector}});
    return {...proof,clicked:true,pageId,phase,path,capture_id:before.capture_id,before_watermark:before.watermark,observation_only:true};
  }
  async function wait(runner,{pageId,phase=null,before,clickProof=null}={}){
    checkPage(pageId);
    verifyBefore(before,pageId,phase);
    const start=clock();
    let cycle=null;
    if(renderConfig){
      if(clickProof){
        if(clickProof.clicked!==true||clickProof.render_verified!==true||clickProof.loading_cycle_observed!==true||clickProof.pageId!==pageId||clickProof.phase!==phase||clickProof.path!==path||clickProof.capture_id!==before.capture_id||clickProof.before_watermark!==before.watermark)fail('Query render click proof does not match this capture');
        cycle=clickProof;
      }else cycle=await observeRender(runner,pageId,{requireCycle:true});
    }
    while(true){
      const state=await snapshot(runner,pageId,start);
      if(state.watermark<before.watermark||state.total<before.total)fail('Network navigation/reset invalidated query watermark');
      const fresh=matching(state,before.page_origin).filter(r=>r.id>before.watermark);
      if(fresh.length>1)fail('Multiple new matching query requests are ambiguous');
      if(fresh.length===1&&fresh[0].status!=='pending'){
        if(fresh[0].status!==200)fail('New query response status is '+String(fresh[0].status));
        const ui=await verifyFilters(runner,pageId);
        if(ui.page_origin!==before.page_origin||ui.page_path!==before.page_path)fail('Page navigation changed during query observation');
        const rendered=await observeRender(runner,pageId,{timeout:timeoutMs-(clock()-start)});
        return {completed:true,request_id:fresh[0].id,path,status:200,filters_verified:true,render_verified:rendered.render_verified===true,loading_cycle_observed:cycle?.loading_cycle_observed===true,render:renderConfig?rendered:null,observation_only:true,observed_at:new Date(clock()).toISOString()};
      }
      await pauseOrFail(start,'Fresh query response');
    }
  }
  return {capture,click,wait};
}

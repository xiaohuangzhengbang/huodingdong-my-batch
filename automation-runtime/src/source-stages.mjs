// PDD source and ERP ingestion paths use only the caller's existing normal-control bridge.
export function createSourceStages({helpers:h,controls:c,executor}) {
  const fail=m=>{throw Error(m);};
  const key=v=>{if(typeof v!=='string'||!/^pdd:\d{1,32}$/.test(v))fail('Only explicit PDD source identity is supported');return v.slice(4);};
  const tool=n=>'mcp__chrome_devtools__'+n;
  function renderedRow(e) {
    const r=e.getBoundingClientRect();if(!(r.height>0)||getComputedStyle(e).visibility==='hidden')return false;
    const root=e.closest?.('.virtual-table-container');if(!root)return true;
    const v=root.getBoundingClientRect();if(!(v.height>0)||getComputedStyle(root).visibility==='hidden')return false;
    const edges=[r.top,r.bottom,r.left,r.right,v.top,v.bottom,v.left,v.right];
    return edges.every(Number.isFinite)&&r.bottom>v.top&&r.top<v.bottom&&r.right>v.left&&r.left<v.right;
  }
  // Inline the same predicate into page context; recycled rows can retain a height while parked offscreen.
  const page=async(r,pageId,fn,arg)=>h.toolValue(await r.step(tool('evaluate_script'),{pageId,function:'() => {const renderedRow=('+renderedRow.toString()+');return ('+fn.toString()+')('+JSON.stringify(arg)+');}',waitForStableDom:false}));
  const bounded=n=>{if(!Number.isInteger(n)||n<100||n>10000)fail('Observation timeout must be100..10000ms');return n;};
  function sourcePage({sourceKey,selector,click=false,inspectPrice=false,requireSearchOrigin=false}) {
    const expected=sourceKey.slice(4),url=new URL(location.href);
    if(url.protocol!=='https:'||url.hostname!=='mobile.yangkeduo.com'||url.pathname!=='/goods.html'||url.searchParams.get('goods_id')!==expected)throw Error('PDD source identity mismatch');
    let control=null;
    if(selector){const controls=[...document.querySelectorAll(selector)].filter(e=>e.getBoundingClientRect().height>0&&getComputedStyle(e).visibility!=='hidden');if(controls.length!==1||controls[0].disabled||controls[0].getAttribute?.('aria-disabled')==='true')throw Error('Observed source collection control missing, ambiguous or disabled');if(controls[0].innerText?.trim()!=='采集此商品')throw Error('Collection control text must be 采集此商品');control=controls[0];}
    const result = {observed_at:new Date().toISOString(),source_key:sourceKey,source_platform:'pdd',source_product_id:expected,canonical_url:'https://mobile.yangkeduo.com/goods.html?goods_id='+expected,collection_control_observed:!!control,clicked:click};
    if (inspectPrice || requireSearchOrigin) {
      const pageText = document.body?.innerText ?? '';
      const restricted = document.title === '安全验证' || /前往\s*APP\s*查看价格|拼多多安全验证|账号已触发PDD反爬机制/i.test(pageText);
      const delisted = pageText.includes('商品已下架');
      const navigation = globalThis.navigation;
      const current = navigation?.currentEntry;
      const previous = current && navigation.entries().find(entry => entry.index === current.index - 1);
      const prior = previous?.url && new URL(previous.url);
      if (prior?.origin === url.origin && prior.pathname === '/search_result.html' && previous.key) {
        const gallery = url.searchParams.get('_oak_gallery');
        result.search = { entryKey: previous.key, imagePath: gallery?.startsWith('https://') ? new URL(gallery).pathname : null };
      }
      const amount = [...document.querySelectorAll('button, [role="button"]')]
        .filter(element => element.getBoundingClientRect().height > 0 && getComputedStyle(element).visibility !== 'hidden')
        .map(element => /^(?:首件|大促价|拼单价)?[¥￥]([\d?？]+(?:\.[\d?？]+)?)$/.exec(element.innerText.replace(/\s+/g, '')))
        .find(Boolean)?.[1];
      const masked = /[?？]/.test(amount ?? '');
      result.price = { status: delisted ? 'delisted' : restricted ? 'restricted' : masked ? 'masked' :
        Number(amount) > 0 ? 'numeric' : 'not_observed' };
      if (requireSearchOrigin) {
        if (delisted) throw Error('拼多多货源已下架，暂缓采集');
        if (restricted) throw Error('拼多多货源要求在 App 查看价格或完成验证，暂缓采集');
        if (!result.search) throw Error('货源页缺少原搜索结果入口，暂缓采集');
        if (click && masked) throw Error('拼多多货源价格仍未显示，暂缓采集');
      }
    }
    if(click){if(!control)throw Error('Observed collection control required');control.click();}
    return result;
  }
  async function clickSearchResult({searchKey,searchEntryKey,imagePath}) {
    const deadline = Date.now() + 4000;
    while (true) {
      const url = new URL(location.href);
      const sameSearch = searchEntryKey ? globalThis.navigation?.currentEntry?.key === searchEntryKey :
        url.searchParams.get('search_key') === searchKey;
      if (url.origin !== 'https://mobile.yangkeduo.com' || url.pathname !== '/search_result.html' || !sameSearch ||
          document.title === '安全验证' || (document.body?.innerText ?? '').includes('拼多多安全验证')) {
        throw Error('原搜索结果页需要核实');
      }
      const matches = [...new Set([...document.querySelectorAll('[data-uniqid]')].map(card => card.querySelector('img')))]
        .filter(image => image?.getBoundingClientRect().height > 0 && getComputedStyle(image).visibility !== 'hidden' &&
          [image.currentSrc, image.src, image.getAttribute?.('data-src')].some(src => src &&
            new URL(src, url).pathname === imagePath));
      if (matches.length === 1) {
        const image = matches[0];
        image.scrollIntoView?.({ block: 'center', behavior: 'instant' });
        if (image.isConnected !== false) {
          image.click();
          return true;
        }
      }
      if (matches.length > 1 || Date.now() >= deadline) return false;
      await new Promise(resolve => setTimeout(resolve, 125));
    }
  }
  function clearPluginCache({sourceKey,selector,searchEntryKey}) {
    const url = new URL(location.href);
    const expected = searchEntryKey
      ? url.pathname === '/search_result.html' && globalThis.navigation?.currentEntry?.key === searchEntryKey
      : url.pathname === '/goods.html' && url.searchParams.get('goods_id') === sourceKey.slice(4);
    if (url.origin !== 'https://mobile.yangkeduo.com' || !expected) throw Error('PDD source changed before cache cleanup');
    if (searchEntryKey && (document.title === '安全验证' || /拼多多安全验证|账号已触发PDD反爬机制/.test(document.body?.innerText ?? ''))) {
      return { status: 'skipped', reason: 'source_restricted' };
    }
    const active = JSON.parse(localStorage.getItem('HDD_COLLECT_TASKS') ?? '[]');
    if (!Array.isArray(active) || active.some(task => task.status === 0)) {
      return { status: 'skipped', reason: 'plugin_has_pending_tasks' };
    }
    const controls = [...document.querySelectorAll(selector)].filter(e =>
      e.getBoundingClientRect().height > 0 && getComputedStyle(e).visibility !== 'hidden' &&
      e.innerText.trim() === '清除缓存');
    if (controls.length !== 1 || controls[0].disabled) throw Error('Plugin cache control unavailable or ambiguous');
    controls[0].click();
    return { status: 'clicked', source_key: sourceKey, observed_at: new Date().toISOString() };
  }
  function readPluginRefusal({sourceKey}) {
    const url = new URL(location.href);
    if (url.origin !== 'https://mobile.yangkeduo.com' || url.pathname !== '/goods.html' ||
        url.searchParams.get('goods_id') !== sourceKey.slice(4)) return null;
    const reason = '您的账号已触发PDD反爬机制，无法采集该商品信息。';
    const refused = [...document.querySelectorAll('.ant-modal-confirm-warning .ant-modal-confirm-content')].some(e =>
      e.getBoundingClientRect().height > 0 && getComputedStyle(e).visibility !== 'hidden' && e.innerText.trim().startsWith(reason));
    return refused ? { source_key: sourceKey, observed_at: new Date().toISOString(), status: 'failed',
      data: { code: 'pdd_collection_restricted', reason } } : null;
  }
  async function erpPage({sourceKey,rowSelector,successText,successFilter,timeoutMs,terminal,phase,selectionSelector}) {
    const wanted=sourceKey.slice(4),visible=renderedRow;
    const inspect=()=>{
      const rows=[...document.querySelectorAll(rowSelector)].filter(visible).filter(row=>[...row.innerText.matchAll(/货源ID[：:]\s*(\d+)/g)].some(m=>m[1]===wanted));
      if(rows.length>1)throw Error('Exact source row ambiguous; reconcile duplicates');
      const result={observed_at:new Date().toISOString(),source_key:sourceKey,exists:rows.length===1,status:'not_found',row:null,success_filter_active:null};
      if(!rows.length)return result;
      const row=rows[0],ids=[...new Set([...row.innerText.matchAll(/货源ID[：:]\s*(\d+)/g)].map(m=>m[1]))];
      const links=[...row.querySelectorAll('a')].map(a=>{try{const u=new URL(a.href);return u.protocol==='https:'&&u.hostname==='mobile.yangkeduo.com'&&u.pathname==='/goods.html'?u:null;}catch{return null;}}).filter(Boolean);
      const sourceIds=[...new Set(links.map(u=>u.searchParams.get('goods_id')))];
      const raw=row.innerText;result.row={text:raw.slice(0,2000).replace(/\b1[3-9]\d{9}\b/g,'[account omitted]'),source_ids:ids,source_link_ids:sourceIds,canonical_source_url:sourceIds.length===1?'https://mobile.yangkeduo.com/goods.html?goods_id='+sourceIds[0]:null,selected:selectionSelector?row.querySelector(selectionSelector)?.checked??null:null,checkbox_value:row.querySelector('input[type="checkbox"]')?.value??null,truncated:raw.length>2000};
      if(ids.length!==1||ids[0]!==wanted||sourceIds.length!==1||sourceIds[0]!==wanted){result.status='identity_conflict';return result;}
      if(/采集失败|采集错误|认领失败/.test(raw)){result.status='failed';return result;}
      if(/采集中|采集任务执行中|认领中/.test(raw)){result.status='pending';return result;}
      if(successFilter){const selected=[...document.querySelectorAll(successFilter.selector)].filter(visible);if(selected.length>1)throw Error('Success filter ambiguous');const e=selected[0],actual=e?(successFilter.property.startsWith('aria-')?e.getAttribute(successFilter.property):e[successFilter.property]):null;result.success_filter_active=actual===successFilter.expected;}
      const explicit=successText?raw.split('\n').some(line=>line.trim()===successText):raw.split('\n').some(line=>line.trim()==='采集成功');
      if(phase==='claim'){
        const storeLine=raw.split('\n').some(line=>line.trim()==='AutoRide.-MY');
        const draft=row.querySelector('input[type="checkbox"]')?.value;
        result.draft_id=typeof draft==='string'&&/^\d{1,32}$/.test(draft)?draft:null;
        result.status=storeLine&&result.draft_id&&!result.row.truncated?'verified':'unknown';
      }else result.status=!result.row.truncated&&(explicit||result.success_filter_active===true)?'verified':'unknown';
      return result;
    };
    const start=Date.now();let last=null,since=null,latest;
    while(true){latest=inspect();const fingerprint=JSON.stringify({...latest,observed_at:null});if(fingerprint!==last){last=fingerprint;since=Date.now();}
      if(Date.now()-since>=100&&(!terminal||['verified','failed','identity_conflict'].includes(latest.status)))return latest;
      if(Date.now()-start>=timeoutMs)return latest;
      await new Promise(r=>setTimeout(r,Math.min(75,timeoutMs-(Date.now()-start))));
    }
  }
  async function readSourceIdentity(runner,{pageId,sourceKey,collectionControl=null,inspectPrice=false,requireSearchOrigin=false}) {
    key(sourceKey);if(collectionControl!==null&&(typeof collectionControl.selector!=='string'||!collectionControl.selector))fail('Observed collection selector required');
    return page(runner,pageId,sourcePage,{sourceKey,selector:collectionControl?.selector??null,inspectPrice,requireSearchOrigin});
  }
  async function readErpExactRow(runner,{pageId,sourceKey,rowSelector='tr',successText=null,successFilter=null,timeoutMs=5000,terminal=false,phase='collection',selectionSelector=null}) {
    key(sourceKey);bounded(timeoutMs);if(typeof rowSelector!=='string'||!rowSelector||!['collection','claim'].includes(phase))fail('Observed ERP source row selector required');
    if(successText!==null&&(typeof successText!=='string'||!successText.trim()))fail('Observed explicit success text required');
    if(successFilter&&(!successFilter.selector||!['checked','value','aria-selected','aria-checked'].includes(successFilter.property)||successFilter.expected===undefined))fail('Observed success filter selector/property/expected required');
    return page(runner,pageId,erpPage,{sourceKey,rowSelector,successText,successFilter,timeoutMs,terminal,phase,selectionSelector});
  }
  const requireEffect=o=>{if(o.mode!=='validate'&&(!o.effect||typeof o.effect.begin!=='function'||typeof o.effect.observe!=='function'))fail('Durable begin/observe callbacks required');};
  const merged=(first,last)=>{
    const total=(Date.parse(last.finished_at)-Date.parse(first.started_at))/1000;
    return {...last,started_at:first.started_at,steps:[...first.steps,...last.steps],events:[...first.events,...last.events],results:{...first.results,...last.results},tool_records:[...first.tool_records,...last.tool_records],preflight_report:first,metrics:{elapsed_seconds:total,tool_envelope_seconds:first.metrics.tool_envelope_seconds+last.metrics.tool_envelope_seconds,unclassified_outside_tool_seconds:Math.max(0,total-first.metrics.tool_envelope_seconds-last.metrics.tool_envelope_seconds),confirmed_wait_seconds:null,tool_call_count:first.metrics.tool_call_count+last.metrics.tool_call_count}};
  };
  const requireQueryBarrier=barrier=>{if(!barrier||typeof barrier.capture!=='function'||typeof barrier.wait!=='function')fail('Fresh ERP query barrier capture/wait required');};
  async function query(runner,{pageId,fields,text='查询',root='main',queryBarrier,phase,sourceKey=null,store=null}) {
    requireQueryBarrier(queryBarrier);
    if(fields.length)await (c.fillFieldsObserved??c.fillFields)(runner,{pageId,fields});
    // A stable old table is never evidence that this click's query has completed.
    const before=await queryBarrier.capture(runner,{pageId,phase,sourceKey,store});
    if(before===undefined||before===null)fail('ERP query barrier capture must return a query watermark');
    const clickProof=typeof queryBarrier.click==='function'?await queryBarrier.click(runner,{pageId,text,root,phase,before,sourceKey,store}):await c.clickText(runner,{pageId,text,root});
    const proof=await queryBarrier.wait(runner,{pageId,phase,before,clickProof,sourceKey,store});
    if(!proof||proof.completed!==true)fail('Current ERP query completion not verified; no absence inference');
    if(proof.render_verified!==true)fail('Current ERP query rendered filter/table not verified; no absence inference');
    if(sourceKey!==null&&proof.source_key!==undefined&&proof.source_key!==sourceKey)fail('Current query source identity mismatch');
    if(store!==null&&proof.store!==undefined&&proof.store!==store)fail('Current query target-store mismatch');
    if(proof.evidence_ref!==undefined&&(typeof proof.evidence_ref!=='string'||!proof.evidence_ref))fail('ERP query completion evidence reference invalid');
    return {completed:true,render_verified:true,phase,evidence_ref:proof.evidence_ref??null,
      request_id:proof.request_id??null};
  }

  async function readOutcome(runner, o, action, queryOptions, rowOptions, readCurrent = async () => ({
    queryProof: await query(runner, queryOptions), result: await readErpExactRow(runner, rowOptions)
  }), readRefusal) {
    let result, queryProof;
    const attempts = o.queryAttempts ?? 1;
    const interval = o.queryIntervalMs ?? 2000;
    if (!Number.isInteger(attempts) || attempts < 1 || attempts > 6 ||
        !Number.isInteger(interval) || interval < 0 || interval > 5000) fail('Invalid ERP observation budget');
    for (let i = 0; i < attempts; i++) {
      if (i && interval) await new Promise(resolve => setTimeout(resolve, interval));
      const refusal = await readRefusal?.();
      if (refusal) return refusal;
      ({ queryProof, result } = await readCurrent());
      if (['verified', 'failed', 'identity_conflict'].includes(result.status)) break;
    }
    if (result.status !== 'verified') {
      const reason = result.status === 'failed'
        ? result.row?.text.split('\n').find(line => /采集失败|采集异常|处理失败/.test(line))?.trim()
        : null;
      return { ...result, query: queryProof, row_status: result.status,
        status: reason ? 'failed' : result.status === 'pending' ? 'pending' : 'unknown',
        ...(reason ? { data: { reason } } : {}) };
    }
    const data = action === 'ingest' ? {
      collected: true, source_platform: 'pdd', source_product_id: key(o.sourceKey), collection_status: 'success',
      record_id: /^\d{1,32}$/.test(result.row.checkbox_value ?? '') ? result.row.checkbox_value : null
    } : { draft_id: result.draft_id, country: 'MY', store: queryOptions.store };
    return { ...result, data, actual_proof: {
      evidence_type: 'stable_id_terminal_readback', source_key: o.sourceKey, row: result.row, query: queryProof,
      ...(o.context?.collected_sku_readback ? { collected_sku_readback: o.context.collected_sku_readback } : {})
    } };
  }

  const clearCollectionCache = (runner, { sourcePageId, sourceKey, cacheControl, searchEntryKey }) =>
    page(runner,sourcePageId,clearPluginCache,{sourceKey,selector:cacheControl.selector,searchEntryKey});
  const openSearchResult = (runner, {pageId,searchKey,searchEntryKey,imagePath}) =>
    page(runner,pageId,clickSearchResult,{searchKey,searchEntryKey,imagePath});

  async function restoreSearchPrice(runner, options, source, search) {
    if (!await options.canClearCache()) fail('本批有采集待对账，暂缓清除插件缓存');
    await runner.step(tool('navigate_page'), { pageId: source.pageId, type: 'back', timeout: 12000 });
    const cleared = await clearCollectionCache(runner, { ...options, searchEntryKey: search.entryKey });
    if (cleared.reason === 'source_restricted') fail('原搜索页要求验证，已暂停价格恢复');
    if (cleared.status !== 'clicked') {
      await runner.step(tool('navigate_page'), { pageId: source.pageId, type: 'forward', timeout: 12000 });
      fail('插件仍有待处理任务，暂缓清除缓存');
    }
    const imagePath = options.searchImagePath ?? search.imagePath;
    const opened = imagePath && await openSearchResult(runner, {pageId:source.pageId,searchEntryKey:search.entryKey,imagePath});
    if (!opened) {
      await runner.step(tool('navigate_page'), { pageId: source.pageId, type: 'forward', timeout: 12000 });
      const returned = await readSourceIdentity(runner, source);
      if (['restricted','delisted'].includes(returned.price.status)) fail('货源页面受限，已暂停价格恢复');
      await runner.step(tool('navigate_page'), { pageId: source.pageId, type: 'reload', timeout: 12000 });
    }
    const after = await readSourceIdentity(runner, source);
    if (after.price.status !== 'numeric') fail('清理插件缓存后原货源价格仍未显示');
    return { status: 'restored', source_key: after.source_key, observed_at: after.observed_at };
  }

  async function runCollection(o) {
    key(o?.sourceKey);
    const resuming=o.resume&&Object.hasOwn(o.resume,'submit_and_verify');
    if(!resuming&&(o.excludedSourceKeys??[]).includes(o.sourceKey))fail('Historical pending source excluded: reconcile only');
    if((!o.withErpQuery&&!Number.isInteger(o.erpPageId))||!Array.isArray(o.searchFields)||
      !resuming&&(!Number.isInteger(o.sourcePageId)||!o.collectionControl?.selector))fail('Observed source, ERP and collection controls required');requireEffect(o);
    const context={...o.context,sourceKey:o.sourceKey};
    const rowOptions={pageId:o.erpPageId,sourceKey:o.sourceKey,rowSelector:o.rowSelector??'tr',successText:o.successText??null,successFilter:o.successFilter??null,timeoutMs:o.timeoutMs??5000};
    const queryOptions={pageId:o.erpPageId,fields:o.searchFields,text:o.queryText??'查询',root:o.queryRoot??'main',queryBarrier:o.queryBarrier,sourceKey:o.sourceKey};
    const readCurrent = (runner, phase) => {
      const read = async ({ pageId, queryBarrier }) => ({
        queryProof: await query(runner,{...queryOptions,pageId,queryBarrier,phase}),
        result: await readErpExactRow(runner,{...rowOptions,pageId})
      });
      return o.withErpQuery ? o.withErpQuery(runner,read) : read(queryOptions);
    };
    const verify=runner=>readOutcome(runner,o,'ingest',queryOptions,rowOptions,()=>readCurrent(runner,'collection_verify'),
      resuming ? undefined : () => page(runner,o.sourcePageId,readPluginRefusal,{sourceKey:o.sourceKey}));
    const effect={...o.effect,action:'ingest',reconcile:o.effect?.reconcile??(({runner})=>verify(runner))};
    if(resuming)return executor.run({stage:'selection_collection',context,mode:o.mode??'execute',resume:o.resume,steps:[{id:'submit_and_verify',effect,run:()=>fail('Recovery must reconcile, never repeat source collection')}]});
    if(!o.withErpQuery)requireQueryBarrier(o.queryBarrier);
    const inspectPrice = o.mode !== 'validate' && Boolean(o.cacheControl?.selector) && typeof o.canClearCache === 'function';
    const requireSearchOrigin = o.mode !== 'validate' && o.requireSearchOrigin === true;
    const source = { pageId: o.sourcePageId, sourceKey: o.sourceKey, collectionControl: o.collectionControl, inspectPrice, requireSearchOrigin };
    const checks = [
      {id:'verify_source_identity',run:async({runner})=>context.source=await readSourceIdentity(runner,source)},
      {id:'query_existing_erp_source',run:async({runner})=>{
        const { queryProof, result } = await readCurrent(runner,'collection_preflight');
        context.existing = result;
        return { ...result, query: queryProof };
      }}
    ];
    if (inspectPrice) checks.push({id:'restore_search_price',run:async({runner})=>{
      const {price,search} = context.source;
      if (context.existing.exists || price.status !== 'masked' || !search) return null;
      return restoreSearchPrice(runner, o, source, search);
    }});
    const preflight=await executor.run({stage:'selection_collection',mode:o.mode??'execute',context,steps:checks});
    if(context.existing.exists)return {...preflight,status:context.existing.status==='verified'?'existing':'awaiting_reconciliation',existing:true,collection:context.existing};
    if(o.mode==='validate')return {...preflight,status:'validated',existing:false,collection:context.existing};
    await o.beforeSubmit?.();
    const steps=[{id:'submit_and_verify',effect,run:async({runner})=>{
      await page(runner,o.sourcePageId,sourcePage,{sourceKey:o.sourceKey,selector:o.collectionControl.selector,click:true,requireSearchOrigin});
      return verify(runner);
    }}];
    if (!o.deferCacheCleanup && o.cacheControl?.selector) steps.push({ id:'clear_verified_collection_cache',run:({runner})=>clearCollectionCache(runner,o) });
    const submitted=await executor.run({stage:'selection_collection',mode:'execute',context,steps});
    return merged(preflight,submitted);
  }
  function claimGuardPage(o) {
    const visible=e=>e.getBoundingClientRect().height>0&&getComputedStyle(e).visibility!=='hidden';
    const bulk = o.expectedSelectedCount !== undefined;
    const dialogs=[...document.querySelectorAll('.t-dialog')].filter(e=>visible(e)&&
      (bulk ? e.innerText.split('\n')[0].trim() === o.dialogText : e.innerText.includes(o.dialogText)));if(dialogs.length!==1)throw Error('Observed claim dialog missing or ambiguous');const d=dialogs[0];
    const stores=[...d.querySelectorAll(o.storeInputsSelector)].filter(e=>e.checked).map(e=>String(e.value));if(stores.length!==1||stores[0]!==o.expectedStoreValue)throw Error('Claim must select only the exact MY store');
    const template=d.querySelector(o.templateSelector)?.value;if(template!=='马来（专属）')throw Error('Claim MY template not verified');
    const switches=[...d.querySelectorAll(o.publishSwitchSelector)];if(switches.length!==1)throw Error('Claim publish switch missing or ambiguous');const s=switches[0],checked=s.getAttribute?.('aria-checked'),classes=String(s.className).split(/\s+/);const knownOff=classes.includes('t-switch')&&!classes.includes('t-is-checked');if(!(checked==='false'||checked===null&&(s.checked===false||s.checked===undefined&&knownOff)))throw Error('Claim and publish must be explicitly false');
    let selectedCount;
    if (bulk) {
      const toolbar = document.querySelector('main .claim-batch-actions');
      selectedCount = Number(toolbar?.parentElement.innerText.match(/已选\s*(\d+)\s*\//)?.[1]);
      if (selectedCount !== o.expectedSelectedCount) throw Error('Exact bulk claim selection count changed');
    }
    const confirm=[...d.querySelectorAll('button')].filter(e=>visible(e)&&e.innerText.trim()===o.confirmText &&
      (!bulk || e.closest('.t-dialog') === d));if(confirm.length!==1||confirm[0].disabled)throw Error('Observed claim confirmation unavailable');
    if(o.click)confirm[0].click();
    return {observed_at:new Date().toISOString(),store_values:stores,template,claim_and_publish:false,clicked:o.click===true,
      ...(bulk && { selected_count: selectedCount })};
  }
  const checkClaimDialog = (runner, { pageId, ...config }) => page(runner, pageId, claimGuardPage, config);
  async function runClaim(o) {
    key(o?.sourceKey);const config=o.claimControls;
    if(!config||['dialogText','selectionSelector','storeInputsSelector','expectedStoreValue','templateSelector','publishSwitchSelector','confirmText'].some(k=>typeof config[k]!=='string'||!config[k])||!Array.isArray(config.draftSearchFields)||!Number.isInteger(o.erpPageId)||!Number.isInteger(o.draftPageId))fail('Observed claim controls, exact selection and draft query controls required');
    if(config.expectedStoreValue!=='1139950232289726464')fail('Claim store must be existing AutoRide.-MY ERP store');
    requireEffect(o);const context={...o.context,sourceKey:o.sourceKey};
    const queryOptions={pageId:o.draftPageId,fields:config.draftSearchFields,text:config.draftQueryText??'查询',
      root:config.draftQueryRoot??'main',queryBarrier:o.draftQueryBarrier,sourceKey:o.sourceKey,store:'AutoRide.-MY'};
    const rowOptions={pageId:o.draftPageId,sourceKey:o.sourceKey,rowSelector:config.draftRowSelector??'tr',
      phase:'claim',timeoutMs:o.timeoutMs??5000};
    const verify=runner=>readOutcome(runner,o,'claim',{...queryOptions,phase:'claim_draft_verify'},rowOptions);
    const effect={...o.effect,action:'claim',reconcile:o.effect?.reconcile??(({runner})=>verify(runner))};
    if(o.resume&&Object.hasOwn(o.resume,'submit_and_verify'))return executor.run({stage:'selection_collection',context,mode:o.mode??'execute',resume:o.resume,steps:[{id:'submit_and_verify',effect,run:()=>fail('Recovery must reconcile, never repeat claim')}]});
    let preflight=null;
    if(o.mode!=='validate'){
      if(o.erpPageId===o.draftPageId)fail('Claim requires an independent draft page to check duplicates without replacing the open claim form');
      if(!o.draftQueryBarrier)fail('Fresh draft query barrier required before claim confirmation');
      requireQueryBarrier(o.draftQueryBarrier);
      preflight=await executor.run({stage:'selection_collection',mode:'execute',context,steps:[
        {id:'query_existing_my_draft',run:({runner})=>query(runner,{...queryOptions,phase:'claim_draft_preflight'})},
        {id:'read_existing_my_draft',run:async({runner})=>context.existingDraft=await readErpExactRow(runner,rowOptions)}
      ]});
      if(context.existingDraft.exists)return {...preflight,status:context.existingDraft.status==='verified'?'existing':'awaiting_reconciliation',existing:true,draft:context.existingDraft};
    }
    const steps=[
      {id:'verify_exact_claim_selection',run:async({runner})=>{
        const source=await readErpExactRow(runner,{pageId:o.erpPageId,sourceKey:o.sourceKey,rowSelector:config.rowSelector??'tr',selectionSelector:config.selectionSelector,successText:o.successText??null,successFilter:o.successFilter??null});
        if(!source.exists||source.status!=='verified'||source.row?.selected!==true)fail('Exact ERP claim source/selection not verified');
        const selected=await page(runner,o.erpPageId,({rowSelector,selectionSelector})=>[...document.querySelectorAll(rowSelector)].filter(renderedRow).filter(e=>e.querySelector(selectionSelector)?.checked===true).length,{rowSelector:config.rowSelector??'tr',selectionSelector:config.selectionSelector});if(selected!==1)fail('Claim selection must contain only this source');return source;
      }},
      {id:'verify_claim_dialog',run:({runner})=>page(runner,o.erpPageId,claimGuardPage,{...config,click:false})}
    ];
    if(o.mode!=='validate')steps.push({id:'submit_and_verify',effect,run:async({runner})=>{
        await page(runner,o.erpPageId,claimGuardPage,{...config,click:true});
        return verify(runner);
      }});
    const report=await executor.run({stage:'selection_collection',mode:o.mode??'execute',context,steps});
    return preflight?merged(preflight,report):report;
  }
  return {readSourceIdentity,readErpExactRow,runCollection,runClaim,clearCollectionCache,openSearchResult,checkClaimDialog};
}

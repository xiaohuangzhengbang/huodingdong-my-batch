// All operations use the existing checked tool runner and actual visible controls.
// This factory has no module dependencies so the executor can serialize it.
export function createControlAdapters(h) {
  if(!h?.toolValue||!h?.stableReadScript)throw Error('Browser helpers required');
  const tool=name=>'mcp__chrome_devtools__'+name;
  const texts=r=>(r?.content??[]).filter(x=>x.type==='text').map(x=>x.text).join('\n');
  const textUid=(r,label)=>{const nodes=h.snapshotTextNodes(r).filter(x=>x.text===label);if(nodes.length!==1)throw Error('Current text control missing or ambiguous: '+label);return nodes[0].uid;};
  const bounded=n=>{if(!Number.isInteger(n)||n<1||n>10000)throw Error('Wait must be 1..10000ms');return n;};
  async function controlPage(o,boundNodes=[]) {
    const visible=e=>e.getBoundingClientRect().height>0&&getComputedStyle(e).visibility!=='hidden';
    const all=(selector,root=document)=>[...root.querySelectorAll(selector)].filter(visible);
    const matchesLabel=(item,label)=>{
      const text=item.innerText.trim();
      return text===label||o.aliases?.[label]?.includes(text);
    };
    const cascadeMenus=label=>{
      const panels=all('.t-cascader__popup .t-cascader__panel').map(panel=>all('.t-cascader__menu',panel))
        .filter(menus=>menus[0]&&all('.t-cascader__item',menus[0]).some(item=>matchesLabel(item,label)));
      if(panels.length>1)throw Error('Ambiguous active cascade panel: '+label);
      return panels[0]??[];
    };
    const field=spec=>{const list=all(spec.selector);if(spec.index===undefined&&list.length!==1)throw Error('Ambiguous visible input');const e=list[spec.index??0];if(!e)throw Error('Observed input missing');if(o.requireUid){const bindings=o.fields??[o.field],index=bindings.findIndex(s=>s.uid===spec.uid);if(index<0||boundNodes[index]!==e)throw Error('Observed input UID/selector mismatch');}return e;};
    const editable=e=>{if(e.isConnected===false||e.disabled||e.readOnly||e.hidden||e.matches?.(':disabled')||e.getAttribute?.('aria-disabled')==='true'||!['INPUT','TEXTAREA'].includes(e.tagName)||['hidden','checkbox','radio','file','button','image','reset','submit'].includes(e.type))throw Error('Observed input unavailable or disabled');};
    const matches=(value,spec)=>spec.numeric?value.trim()!==''&&Number(value)===Number(spec.value):value===String(spec.value);
    const wait=async(test,message)=>{const start=Date.now();let since=null,last;while(true){const x=test();const key=JSON.stringify(x);if(x){if(key!==last){since=Date.now();last=key;}if(Date.now()-since>=(o.stableMs??100))return x;}else{since=null;last=null;}if(Date.now()-start>=(o.timeoutMs??5000))throw Error(message+' timeout');await new Promise(r=>setTimeout(r,Math.min(75,(o.timeoutMs??5000)-(Date.now()-start))));}};
    if(o.op==='inputPreflight') {
      const elements=o.fields.map(s=>{const e=field(s);editable(e);if(s.inputMode==='dom'&&e.tagName==='INPUT'&&!['','text','search','email','url','tel'].includes(e.type??''))throw Error('Observed non-text input requires native mode');return e;});
      if(new Set(elements).size!==elements.length)throw Error('Duplicate observed input');
      return {fields:o.fields.map((s,i)=>({selector:s.selector,index:s.index??null,value:String(elements[i].value),changed:!matches(String(elements[i].value),s)}))};
    }
    if(o.op==='focus') {
      const e=field(o.field);editable(e);
      const platform=globalThis.navigator?.userAgentData?.platform||globalThis.navigator?.platform;
      const selectAllKey=typeof platform==='string'?(/^Mac/i.test(platform)?'Meta+A':/^(Win|Linux|X11|CrOS|Chrome OS|Chromium OS)/i.test(platform)?'Control+A':null):null;
      if(!selectAllKey)throw Error('Observed browser keyboard platform unavailable');
      e.focus();return {value:e.value,select_all_key:selectAllKey};
    }
    if(o.op==='focused') {const e=field(o.field);editable(e);if(document.activeElement!==e)throw Error('Native input focus mismatch');return {focused:true};}
    if(o.op==='empty') {const e=field(o.field);return wait(()=>e.value===''?{empty:true}:false,'Native clear');}
    if(o.op==='blur') {for(const s of o.fields)field(s).blur();return {blurred:true};}
    if(o.op==='inputReadback')return wait(()=>{const fields=o.fields.map(s=>{const e=field(s);if(o.checkValidation){editable(e);if(e.validity?.valid===false)throw Error('Observed input validation failed');}return {selector:s.selector,index:s.index??null,value:String(e.value)};});if(o.checkValidation){const errors=all('.t-message--error,.t-form__status,.t-alert--error').map(e=>e.innerText?.trim()).filter(Boolean);if(errors.length)throw Error('Visible form validation error: '+errors.join('; '));}return fields.every((f,i)=>matches(f.value,o.fields[i]))?{fields}:false;},'Input readback');
    if(o.op==='dialog')return wait(()=>{const list=all('.t-dialog').filter(e=>e.innerText.includes(o.text));if(list.length>1)throw Error('Ambiguous visible dialog');if(!o.visible)return list.length?false:{visible:false};const d=list[0];if(!d)return false;if(o.readySelector&&!d.querySelector(o.readySelector))return false;if(o.requiredText.some(t=>!d.innerText.includes(t)))return false;return {visible:true,text:d.innerText.slice(0,600)};},'Dialog');
    if(o.op==='selectRadio'){
      const control=()=>{
        const inputs=[...document.querySelectorAll(o.selector)].filter(input=>{
          const label=input.closest('label');
          return label&&visible(label)&&!input.disabled;
        });
        if(inputs.length>1)throw Error('Ambiguous visible radio: '+o.selector);
        return inputs[0];
      };
      const rendered=input=>input?.checked===true&&input.closest('label').classList.contains('t-is-checked');
      await wait(()=>control()?{available:true}:false,'Editable radio');
      const input=control();
      // TRadio handles the change on the label. The inner input stops the click from bubbling.
      if(!rendered(input))input.closest('label').click();
      return wait(()=>{const current=control();return rendered(current)?{value:current.value,checked:true}:false;},'Radio mode readback');
    }
    if(o.op==='clickText') {const roots=all(o.root);if(roots.length!==1)throw Error('Ambiguous visible control root');const list=all(o.kind,roots[0]).filter(e=>o.exact?matchesLabel(e,o.text):e.innerText.includes(o.text));if(list.length!==1)throw Error('Ambiguous visible text control: '+o.text+' ('+list.length+' matches)');const e=list[0];if(e.disabled||e.getAttribute?.('aria-disabled')==='true')throw Error('Observed control disabled');e.click();return {clicked:true,text:e.innerText.trim()};}
    if(o.op==='openCascade'){const e=field({selector:o.selector});if(e.disabled)throw Error('Cascade unavailable');e.click();return {opened:true};}
    if(o.op==='cascadeReady')return wait(()=>{const menus=all('.t-cascader__menu');if(menus.length<o.depth)return false;const menu=menus[o.depth-1];return all('*',menu).some(e=>e.children.length===0&&e.innerText?.trim()===o.label)?{ready:true,depth:o.depth}:false;},'Cascade menu');
    if(o.op==='selectCascadePath'){
      const input=()=>field({selector:o.selector});
      const menus=()=>cascadeMenus(o.labels[0]);
      const sleep=()=>new Promise(resolve=>setTimeout(resolve,75));
      const deadline=Date.now()+o.timeoutMs;
      let nextIndex=0,opens=0,lastOpen=0;
      while(Date.now()<deadline&&nextIndex<o.labels.length){
        if(!menus().length&&opens<2&&Date.now()-lastOpen>=650){
          const trigger=input();
          if(trigger.disabled)throw Error('Cascade unavailable');
          trigger.click();
          opens++;
          lastOpen=Date.now();
          nextIndex=0;
          await sleep();
        }
        const menu=menus()[nextIndex],label=o.labels[nextIndex];
        const options=menu?all('.t-cascader__item',menu).filter(item=>matchesLabel(item,label)):[];
        if(options.length>1)throw Error('Ambiguous current cascade option: '+label);
        const option=options[0];
        if(option){
          if(option.getAttribute('aria-disabled')==='true'||option.classList.contains('t-is-disabled'))throw Error('Current cascade option is disabled: '+label);
          nextIndex++;
          if(nextIndex===o.labels.length){option.click();break;}
          option.dispatchEvent(new MouseEvent('mouseover',{bubbles:true}));
          option.dispatchEvent(new MouseEvent('mouseenter'));
        }
        await sleep();
      }
      if(nextIndex!==o.labels.length)throw Error('Current cascade option unavailable: '+o.labels[nextIndex]);
      return {selected:o.labels.at(-1)};
    }
    const popup=()=>{const list=all('.t-date-picker__panel-content');if(list.length>1)throw Error('Ambiguous date popup');return list[0];};
    const dateFields=()=>{const list=all('main input[placeholder="请选择日期"]');if(list.length!==2)throw Error('Two visible date fields required');return list;};
    const monthValue=()=>{const p=popup();if(!p)throw Error('Date popup missing');const values=[...p.querySelectorAll('.t-date-picker__header-controller input')].map(e=>String(e.value));if(values.length!==2||!/^\d{1,2}\s*月?$/.test(values[0])||!/^\d{4}$/.test(values[1]))throw Error('Observed calendar month/year missing');const m=Number(values[0].match(/\d+/)[0]),y=Number(values[1]);if(m<1||m>12||y<1)throw Error('Calendar month invalid');return {year:y,month:m,key:y+'-'+m};};
    if(o.op==='dates'){const fields=dateFields();if(o.index!==undefined&&fields[o.index].value!==o.desired&&fields[o.index].disabled)throw Error('Observed date input disabled');return {dates:fields.map(e=>e.value)};}
    if(o.op==='month'){const e=dateFields()[o.index];if(e.disabled||document.activeElement!==e)throw Error('Native date input focus required');return wait(()=>{if(!popup())return false;const m=monthValue();if(Math.abs((o.targetYear-m.year)*12+o.targetMonth-m.month)>12)throw Error('Calendar navigation exceeds12months');return m;},'Date panel');}
    if(o.op==='shiftMonth'){const p=popup(),before=monthValue().key;const candidates=all(o.direction==='right'?'.t-pagination-mini__next':'.t-pagination-mini__prev',p).filter(e=>!e.disabled&&e.getAttribute?.('aria-disabled')!=='true');if(candidates.length!==1)throw Error('Observed month arrow ambiguous');candidates[0].click();return wait(()=>{const m=monthValue();return m.key!==before?m:false;},'Calendar month');}
    if(o.op==='day'){const p=popup(),m=monthValue();if(m.year!==o.year||m.month!==o.month)throw Error('Calendar month changed');const cells=[...p.querySelectorAll('td[type="current-month"]')],cell=cells[o.day-1];if(cells.length!==new Date(Date.UTC(o.year,o.month,0)).getUTCDate()||!cell||String(cell.className).includes('disabled')||cell.getAttribute?.('aria-disabled')==='true')throw Error('Target calendar day unavailable');cell.click();return wait(()=>dateFields()[o.index].value.slice(0,10)===o.date?{selected_day:o.day}:false,'Selected date');}
    if(o.op==='time') {
      const field=dateFields()[o.index],target=o.desired.split(':'),read=()=>{const match=String(field.value).match(/^\d{4}-\d{2}-\d{2} ((?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d)$/);if(!match)throw Error('Invalid current date time value');return match[1].split(':');};
      const lists=()=>{const p=popup();if(!p)throw Error('Date popup missing');const columns=[...p.querySelectorAll('.t-time-picker__panel-body-scroll')];if(columns.length!==3||columns.some((c,i)=>c.children.length!==[24,60,60][i]))throw Error('Time option columns mismatch');return columns;};
      const selected=i=>{const cells=[...lists()[i].children],picked=cells.filter(e=>String(e.className).split(/\s+/).includes('t-is-current'));if(picked.length!==1)throw Error('Selected time cell missing or ambiguous');return String(cells.indexOf(picked[0])).padStart(2,'0');};
      const current=read(),changed=[0,1,2].filter(i=>current[i]!==target[i]);changed.sort((a,b)=>(Number(target[a])>=Number(current[a]))-(Number(target[b])>=Number(current[b]))||a-b);
      for(const i of changed){const li=lists()[i].children[Number(target[i])];if(!li||String(li.className).includes('disabled')||li.getAttribute?.('aria-disabled')==='true')throw Error('Target time unavailable');li.scrollIntoView({block:'center'});li.click();await wait(()=>selected(i)===target[i]&&read()[i]===target[i]?{component:i,value:target[i]}:false,'Time component');}
      return wait(()=>[0,1,2].every(i=>selected(i)===target[i])&&read().join(':')===o.desired?{time:o.desired}:false,'Full time');
    }
    if(o.op==='dateReadback')return wait(()=>{const dates=dateFields().map(e=>e.value),closed=!all('.t-date-range-picker__panel,.t-date-picker__panel').length;return (!o.closed||closed)&&(o.index!==undefined?dates[o.index]===o.desired:dates.every((v,i)=>v===o.dates[i]))?{dates,panels_closed:closed}:false;},'Date readback');
    throw Error('Unknown control operation');
  }
  const page=(runner,pageId,options,expect)=>runner.step(tool('evaluate_script'),{pageId,function:'(...boundNodes) => ('+controlPage.toString()+')('+JSON.stringify(options)+',boundNodes)',...(options.requireUid?{args:(options.fields??[options.field]).map(f=>f.uid)}:{}),waitForStableDom:false},{expect});
  const result=async p=>h.toolValue(await p);
  const inputFeedback=(r,fields,{preflight=false,matchValue=false}={})=>{
    const out=h.toolValue(r);return Array.isArray(out?.fields)&&out.fields.length===fields.length&&out.fields.every((v,i)=>{
      const s=fields[i],same=s.numeric?String(v?.value).trim()!==''&&Number(v?.value)===Number(s.value):v?.value===s.value;
      return v?.selector===s.selector&&v?.index===(s.index??null)&&typeof v?.value==='string'&&(!preflight||typeof v.changed==='boolean'&&v.changed===!same)&&(!matchValue||same);
    });
  };
  function writeObservedDom(fields,boundNodes,write) {
    // Native focus/blur events can replace a later text input. Recheck the UID
    // binding in the same script task as the public setter, before any DOM edit.
    for(const [i,s]of fields.entries()){
      const list=[...document.querySelectorAll(s.selector)].filter(e=>e.getBoundingClientRect().height>0&&getComputedStyle(e).visibility!=='hidden');
      if(s.index===undefined&&list.length!==1)throw Error('Ambiguous visible input');
      if(!list[s.index??0]||boundNodes[i]!==list[s.index??0])throw Error('Observed input UID/selector mismatch');
    }
    return write();
  }
  async function fillNativeFields(runner,{pageId,fields,timeoutMs,requireUid=false}) {
    for(const f of fields){const prepared=await result(page(runner,pageId,{op:'focus',field:f,requireUid},requireUid?r=>{const v=h.toolValue(r);return typeof v?.value==='string'&&['Control+A','Meta+A'].includes(v.select_all_key);}:undefined));await runner.step(tool('click'),{pageId,uid:f.uid});await page(runner,pageId,{op:'focused',field:f,requireUid},requireUid?r=>h.toolValue(r)?.focused===true:undefined);await runner.step(tool('press_key'),{pageId,key:prepared.select_all_key});await runner.step(tool('press_key'),{pageId,key:'Backspace'});await page(runner,pageId,{op:'empty',field:f,timeoutMs,requireUid},requireUid?r=>h.toolValue(r)?.empty===true:undefined);}
    await runner.step(tool('fill_form'),{pageId,elements:fields.map(f=>({uid:f.uid,value:String(f.value)}))});
    await page(runner,pageId,{op:'blur',fields,requireUid},requireUid?r=>h.toolValue(r)?.blurred===true:undefined);
  }
  async function fillFields(runner,{pageId,fields,timeoutMs=5000}) {
    bounded(timeoutMs);if(!Array.isArray(fields)||!fields.length||fields.length>200)throw Error('Observed fields required');
    const seen=new Set();for(const f of fields){if(typeof f.uid!=='string'||!f.uid||typeof f.selector!=='string'||!f.selector||f.value===undefined||f.value===null||f.index!==undefined&&(!Number.isInteger(f.index)||f.index<0))throw Error('Current UID, observed selector and value required');if(seen.has(f.uid))throw Error('Duplicate input UID');seen.add(f.uid);if(f.numeric&&!/^\d+(\.\d+)?$/.test(String(f.value)))throw Error('Invalid numeric input');}
    await fillNativeFields(runner,{pageId,fields,timeoutMs});return result(page(runner,pageId,{op:'inputReadback',fields,timeoutMs}));
  }
  async function fillFieldsObserved(runner,{pageId,fields,timeoutMs=5000,stableMs=100}) {
    bounded(timeoutMs);if(!Number.isInteger(stableMs)||stableMs<0||stableMs>timeoutMs)throw Error('Invalid input stable wait');
    if(!Array.isArray(fields)||!fields.length||fields.length>200)throw Error('Observed fields required');
    const seen=new Set(),observed=fields.map(f=>{
      if(!f||typeof f.uid!=='string'||!f.uid.trim()||typeof f.selector!=='string'||!f.selector.trim()||!['string','number'].includes(typeof f.value)||f.index!==undefined&&(!Number.isInteger(f.index)||f.index<0)||f.numeric!==undefined&&typeof f.numeric!=='boolean')throw Error('Current UID, observed selector, value and valid field index required');
      if(seen.has(f.uid))throw Error('Duplicate input UID');seen.add(f.uid);
      const inputMode=f.inputMode??(f.numeric?'native':'dom'),value=String(f.value);
      if(!['native','dom'].includes(inputMode))throw Error('Observed input mode must be native or dom');
      if(f.numeric&&inputMode!=='native')throw Error('Numeric inputs require native mode');
      if(f.numeric&&(!/^\d+(\.\d+)?$/.test(value)||!Number.isFinite(Number(value))))throw Error('Invalid numeric input');
      return {...f,value,inputMode};
    });
    if(observed.some(f=>f.inputMode==='dom')&&typeof h.normalInputScript!=='function')throw Error('Normal input helper required');
    const baseline=await result(page(runner,pageId,{op:'inputPreflight',fields:observed,requireUid:true},r=>inputFeedback(r,observed,{preflight:true})));
    const changed=observed.filter((f,i)=>baseline.fields[i].changed),native=changed.filter(f=>f.inputMode==='native'),dom=changed.filter(f=>f.inputMode==='dom');
    // Select the known strategy before writing. A failed control never retries by
    // another route; the checked runner blocks every later dependent operation.
    if(native.length)await fillNativeFields(runner,{pageId,fields:native,timeoutMs,requireUid:true});
    if(dom.length)await result(runner.step(tool('evaluate_script'),{pageId,function:'(...boundNodes) => ('+writeObservedDom.toString()+')('+JSON.stringify(dom)+',boundNodes,('+h.normalInputScript({fields:dom})+'))',args:dom.map(f=>f.uid),waitForStableDom:false},{expect:r=>inputFeedback(r,dom)}));
    return result(page(runner,pageId,{op:'inputReadback',fields:observed,timeoutMs,stableMs,checkValidation:true,requireUid:true},r=>inputFeedback(r,observed,{matchValue:true})));
  }
  async function fillFieldsDom(runner,{pageId,fields,timeoutMs=5000,stableMs=100}) {
    bounded(timeoutMs);if(!Number.isInteger(stableMs)||stableMs<0||stableMs>timeoutMs)throw Error('Invalid input stable wait');if(typeof h.normalInputScript!=='function')throw Error('Normal input helper required');
    const script=h.normalInputScript({fields});
    await result(runner.step(tool('evaluate_script'),{pageId,function:script,waitForStableDom:false}));
    return result(page(runner,pageId,{op:'inputReadback',fields,timeoutMs,stableMs,checkValidation:true}));
  }
  async function waitDialog(runner,{pageId,text,visible=true,timeoutMs=5000,stableMs=150,readySelector=null,requiredText=[]}) {
    bounded(timeoutMs);if(typeof text!=='string'||!text||typeof visible!=='boolean'||!Number.isInteger(stableMs)||stableMs<0||stableMs>timeoutMs||!Array.isArray(requiredText)||requiredText.some(t=>typeof t!=='string')||readySelector!==null&&typeof readySelector!=='string')throw Error('Dialog observation required');
    return result(page(runner,pageId,{op:'dialog',text,visible,timeoutMs,stableMs,readySelector,requiredText}));
  }
  async function selectRadio(runner,{pageId,selector,timeoutMs=5000}) {
    bounded(timeoutMs);
    if(typeof selector!=='string'||!selector)throw Error('Observed radio selector required');
    return result(page(runner,pageId,{op:'selectRadio',selector,timeoutMs}));
  }
  async function clickText(runner,{pageId,text,root='main',kind='button',exact=true,aliases}) {
    if(typeof text!=='string'||!text||typeof root!=='string'||!['button','label','a'].includes(kind)||typeof exact!=='boolean')throw Error('Observed text control required');
    return result(page(runner,pageId,{op:'clickText',text,root,kind,exact,aliases}));
  }
  async function selectCascade(runner,{pageId,selector,labels,expected,expandWith='hover',aliases,timeoutMs=5000}) {
    bounded(timeoutMs);if(typeof selector!=='string'||!selector||!Array.isArray(labels)||!labels.length||labels.length>5||labels.some(x=>typeof x!=='string'||!x)||typeof expected!=='string'||!['hover','click','menu_hover'].includes(expandWith))throw Error('Observed cascade path required');
    if(expandWith==='menu_hover'){
      await page(runner,pageId,{op:'selectCascadePath',selector,labels,aliases,timeoutMs});
      return result(runner.step(tool('evaluate_script'),{pageId,function:h.stableReadScript({selector,expected,timeoutMs}),waitForStableDom:false}));
    }
    await page(runner,pageId,{op:'openCascade',selector});
    for(let i=0;i<labels.length;i++){
      await page(runner,pageId,{op:'cascadeReady',depth:i+1,label:labels[i],timeoutMs});let uid;
      await runner.step(tool('take_snapshot'),{pageId},{expect:r=>{uid=textUid(r,labels[i]);return true;}});
      await runner.step(tool(i<labels.length-1?expandWith:'click'),{pageId,uid});
    }
    return result(runner.step(tool('evaluate_script'),{pageId,function:h.stableReadScript({selector,expected,timeoutMs}),waitForStableDom:false}));
  }
  function validateDate(v){if(typeof v!=='string'||!/^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(v))throw Error('Full local date required');const n=Date.parse(v.replace(' ','T')+'+08:00');if(!Number.isFinite(n)||new Date(n+8*3600000).toISOString().slice(0,19).replace('T',' ')!==v)throw Error('Invalid local calendar date');return n;}
  async function setDateRange(runner,{pageId,dates,timeoutMs=5000}) {
    bounded(timeoutMs);if(!Array.isArray(dates)||dates.length!==2)throw Error('Two target dates required');const [start,end]=dates.map(validateDate);if(end<=start)throw Error('Date range reversed');
    const current=await result(page(runner,pageId,{op:'dates'}));const currentStart=current.dates[0]?validateDate(current.dates[0]):null;
    const order=currentStart!==null&&start<currentStart?[1,0]:[0,1];
    for(const index of order){
      const fresh=await result(page(runner,pageId,{op:'dates',index,desired:dates[index]}));if(fresh.dates[index]===dates[index])continue;
      let outerUid;
      await runner.step(tool('take_snapshot'),{pageId},{expect:r=>{const fields=texts(r).split('\n').map(l=>l.match(/^\s*uid=(\S+)\s+textbox "请选择日期"(?:\s+.*)?$/)).filter(Boolean);if(fields.length!==2||new Set(fields.map(x=>x[1])).size!==2)throw Error('Current date snapshot ambiguous');outerUid=fields[index][1];textUid(r,'基本信息');return true;}});
      await runner.step(tool('click'),{pageId,uid:outerUid});
      const [year,month,day]=dates[index].slice(0,10).split('-').map(Number);let shown=await result(page(runner,pageId,{op:'month',index,targetYear:year,targetMonth:month,timeoutMs}));const shift=(year-shown.year)*12+month-shown.month;
      for(let n=0;n<Math.abs(shift);n++)shown=await result(page(runner,pageId,{op:'shiftMonth',direction:shift>0?'right':'left',timeoutMs}));
      await page(runner,pageId,{op:'day',index,year,month,day,date:dates[index].slice(0,10),timeoutMs});await page(runner,pageId,{op:'time',index,desired:dates[index].slice(-8),timeoutMs});
      let confirmUid;
      await runner.step(tool('take_snapshot'),{pageId},{expect:r=>{const buttons=texts(r).split('\n').map(l=>l.match(/^\s*uid=(\S+)\s+button "确定"\s*$/)).filter(Boolean);if(buttons.length!==1)throw Error('Current date confirmation ambiguous or unavailable');confirmUid=buttons[0][1];return true;}});
      await runner.step(tool('click'),{pageId,uid:confirmUid});let closeUid;
      await runner.step(tool('take_snapshot'),{pageId},{expect:r=>{closeUid=textUid(r,'基本信息');return true;}});
      await runner.step(tool('click'),{pageId,uid:closeUid});
      await page(runner,pageId,{op:'dateReadback',index,desired:dates[index],closed:true,timeoutMs});
    }
    return result(page(runner,pageId,{op:'dateReadback',dates,closed:true,timeoutMs}));
  }
  return {fillFields,fillFieldsObserved,fillFieldsDom,waitDialog,selectRadio,selectCascade,clickText,setDateRange};
}

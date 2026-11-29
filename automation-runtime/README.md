# MY 单件持久执行器

Node22 ESM，XState5.33.4、Zod4.6.7（MIT）。只维护事实、阶段和外部写入意图，不启动浏览器、不请求ERP、不调用插件。浏览器写手仍使用已有授权的正常控件和素材工具。

```sh
npm --prefix automation-runtime ci
npm --prefix automation-runtime test
```

运行依赖的版本和完整性校验值由 `package-lock.json` 固定。安装与测试命令从仓库根目录运行。

## 建立实际记录

新任务另存 `runs/<新batch_id>/runtime-task.json`。下面是单件运行时的结构示例。授权路径指向本批授权记录，父任务路径指向本机批次文件。实际写入前需要有效授权和货源信息。

```json
{
  "batch_id": "2026-11-10-MY-runtime-one-01",
  "scope": {"country":"MY","store":"AutoRide.-MY","multi_country":false,"max_products":1},
  "source": null,
  "authorization": {
    "collect":true,"claim":true,"publish":true,"discount":true,"flash":true,
    "source_ref":"C:/workspace/huodingdong-my-batch/runs/example/authorization.json"
  },
  "parent_task_ref":"C:/workspace/huodingdong-my-batch/runs/example/task.json",
  "pending_source_keys":["pdd:100000000001"],
  "pending_source_refs":[
    "C:/workspace/huodingdong-my-batch/runs/example/evidence/pending-sources.json"
  ]
}
```

```sh
node automation-runtime/bin/workflow.mjs init --task /绝对路径/runtime-task.json --state /绝对路径/runtime-state.json
node automation-runtime/bin/workflow.mjs status --state /绝对路径/runtime-state.json
node automation-runtime/bin/workflow.mjs select-source --state /绝对路径/runtime-state.json --platform pdd --product-id 1025752580620
node automation-runtime/bin/workflow.mjs materials --state /绝对路径/runtime-state.json --evidence /绝对路径/materials.json
node automation-runtime/bin/workflow.mjs qualify --state /绝对路径/runtime-state.json --evidence /绝对路径/qualification.json
```

以上CLI从项目根目录调用。`select-source --source /绝对路径/source-choice.json`也可，文件内容是 `{"platform":"pdd","product_id":"字符串ID"}`。输入ID始终为数字字符串。示例ID仅用于说明，实际必须替换成页面核验ID。源选定后有素材、资格或intent便锁定。

## 两份独立前置证据

货叮咚拼多多原生批次在 ERP 入库核验后，用 SKU 和物流资格进入认领。原生认领继承采集记录的原图、详情图和 SKU 图，素材回执与下方资格的 `images` 字段可延后。五张主图、视觉审核及 SKU 图片绑定在发布预检核对。其他入口继续按各自的素材和资格要求执行。

所有`*_ref`和主图路径必须是存在的本地文件。运行器校验结构、文件存在和稳定ID；它不能代替写手的实际图片审核和页面回读。事实不足时保持null，不提交不完整资格回执，status将保持blocked。

materials.json（原有插件source.json必须包含匹配的platform和字符串goodsId/source_product_id/offerId）：

```json
{
  "source_key":"pdd:1025752580620","observed_at":"2026-11-10T12:00:00+08:00",
  "evidence_ref":"/绝对路径/material-readback.json",
  "source_ref":"/绝对路径/source.json","manifest_ref":"/绝对路径/assets-manifest.json",
  "main_images":5,"detail_images":0,"videos":0,
  "download_failures":[],"gallery_coverage_verified":true
}
```

qualification.json：

```json
{
  "source_key":"pdd:1025752580620","observed_at":"2026-11-10T12:00:00+08:00",
  "evidence_ref":"/绝对路径/product-baseline.json",
  "sku":{"label":"实际完整规格组合","unit_count":2,"complete":true,"cost_cny":20,
    "price_basis":"已核验可满足条件的拼单报价，2件完整套装","conditions_verified":true},
  "logistics":{"weight_kg":0.3,"estimated":false,"provenance_ref":"/绝对路径/package-weight.json","estimate_authorization":null},
  "images":{"clean_main_image_refs":["/绝对路径/1.jpg","/绝对路径/2.jpg","/绝对路径/3.jpg","/绝对路径/4.jpg","/绝对路径/5.jpg"],
    "distinct_content_verified":true,"matching_clean_verified":true,"visual_review_ref":"/绝对路径/visual-review.json"}
}
```

允许有条件报价与多件套，不额外要求单购价、MOQ=1或未公开的源SKU ID。估重必须有本商品授权：`estimate_authorization:{"source_key":"pdd:...","instruction_ref":"/实际授权文件","authorized_weight_kg":0.2}`，且值与weight_kg相同；旧两件0.20kg授权不能套用新商品。

## 每次写入先begin，结果后observe

```sh
node automation-runtime/bin/workflow.mjs begin --state /绝对路径/runtime-state.json --action ingest
# 仅在上条成功返回intent后，由现有浏览器工具执行一次正常采集控件。
node automation-runtime/bin/workflow.mjs observe --state /绝对路径/runtime-state.json --action ingest --evidence /绝对路径/ingest-receipt.json
```

begin支持`--timeout-ms 180000`及确定的`--now ISO时间`，默认当前时间。它先同步锁定、CAS检查、临时文件fsync、原子rename和目录fsync，再返回intent。尚未绑定state的库调用不能begin。重启pending/submitting/unknown只给`action:"reconcile"`；180秒后显示unknown，不自动失败或重复提交。没有反馈使用下面真实未知回执：

```json
{"source_key":"pdd:1025752580620","observed_at":"2026-11-10T12:03:00+08:00","evidence_ref":"/绝对路径/unknown-readback.json","status":"unknown","data":null}
```

核验成功回执共同外层为下列结构。**只在本次页面/表格确实显示对应终态后填写verified，示例不构成业务成功事实。**

```json
{
  "source_key":"pdd:1025752580620","observed_at":"2026-11-10T12:04:00+08:00",
  "evidence_ref":"/绝对路径/erp-exact-source-readback.json","status":"verified",
  "data":{"collected":true,"record_id":null,"source_platform":"pdd","source_product_id":"1025752580620",
    "collection_status":"success","row_evidence_ref":"/绝对路径/erp-success-row.json"}
}
```

record_id只有页面未公开时可null；平台+货源ID+采集成功终态+实际行证据均必需。toast、提交数、submitted/processing不能作为成功data。`data`使用严格字段，原始大表/错误保存在evidence_ref。

其后顺序是claim→可选save→publish→discount→flash；每次均begin后浏览器写入，再observe。以下是各成功回执的data，继续使用上述共同外层和实际evidence_ref：

```json
{"draft_id":"4001","country":"MY","store":"AutoRide.-MY"}
```

```json
{"draft_id":"4001","saved_fields":["logistics.weight_kg"],"readback_verified":true}
```

物流修改要先用save记持久保存回读，再应用定价模板。publish的begin还需`--evidence /绝对路径/listing-review.json`：

```json
{
  "source_key":"pdd:1025752580620","observed_at":"2026-11-10T12:10:00+08:00","evidence_ref":"/绝对路径/final-draft-readback.json",
  "draft_id":"4001","country":"MY","store":"AutoRide.-MY","multi_country":false,"currency":"MYR",
  "price_template":"跨境 马来西亚","warehouse":"鑫标(手动管理)","stock_per_sku":1000,
  "enabled_sku_count":1,"sku_prices_myr":[40],"weight_saved_readback":true,
  "checks":{"category_attributes":"verified","title_description":"verified","images_visual":"verified",
    "main_image_count_and_order":"verified","sku_enabled_and_image_binding":"verified","logistics":"verified",
    "pricing":"verified","warehouse_stock":"verified","my_only":"verified"},"accepted_exceptions":[]
}
```

例外必须逐检查填`accepted_exception`并提供`accepted_exceptions:[{"check":"对应检查名","source_key":"本商品主键","authorization_ref":"实际指定例外授权文件"}]`，不能用旧商品例外通过新商品。物流保存及定价等值必须来自实际回读。

publish成功data：

```json
{"draft_id":"4001","online_product_id":"9007199254740993123","audit_status":"APPROVED","online_status":"ACTIVATE","promotion_eligible":true}
```

以上APPROVED仅用于页面或正式回读确实给出该审核状态的情况。若审核字段未单独公开，必须保留null；不能用“在售中”推断出APPROVED。替代分支须同时具备：当前选中“在售中”列表内该唯一商品的实际行证据，以及同一唯一ID真实出现在目标店铺促销候选中的独立证据，才允许填写以下data：

```json
{
  "draft_id":"4001","online_product_id":"1738472803709650774",
  "audit_status":null,"audit_status_observation":"not_exposed",
  "online_status":"ACTIVE","online_status_text":"在售中","promotion_eligible":true,
  "promotion_candidate_ref":"/绝对路径/exact-product-promotion-candidate.json",
  "online_row_evidence_ref":"/绝对路径/exact-product-on-sale-row.json"
}
```

ACTIVE在该分支明确对应界面“在售中”；原始文字保留在online_status_text。两个引用必须是不同且实际存在的文件，分别记录商品ID、目标MY店铺、观察时间和实际页面/行状态。审核中、尚未检查、仅发布任务成功、未查到该唯一ID候选，均不能使用该分支；缺证据保持pending/unknown回执，不能先填promotion_eligible=true。严格source/draft/online映射及其余上架检查仍适用。

discount成功data：

```json
{
  "campaign_id":"5001","online_product_ids":["9007199254740993123"],"discount_off_pct":48,
  "duration":{"value":6,"unit":"calendar_month"},"auto_renew":true,"country":"MY","store":"AutoRide.-MY",
  "submitted_ids":["9007199254740993123"],"success_ids":["9007199254740993123"],"pending_ids":[],"failures":[],
  "result_status":"verified","row_evidence_ref":"/绝对路径/discount-product-final-row.json"
}
```

flash形状相同，实际campaign_id另填，discount_off_pct=49，duration={value:3,unit:"day"}。三个ID数组必须精确匹配本次唯一已核验在线ID；任何pending/failure不能混入verified。活动配置、候选列表或活动保存toast不代表逐商品成功。

明确平台失败用外层`status:"failed",data:{"reason":"平台错误原文"}`。本版本不提供自动或手动重投命令：failed保留审查状态；pending只能对账。确认安全恢复策略前不擅自绕开。允许后续只读observe同一intent的新终态证据。

## 持久化与边界

- init拒绝覆盖已有state；其他更新按revision CAS，同一state文件`.lock`互斥。崩溃遗留锁不自动清除；先确认没有活进程及未知外部写入，再人工恢复。
- 每次init/restore/status/begin重新只读父批和显式链接pilot/诊断，校验pending排除集完整，并用唯一在线ID与发布中source计算剩余名额。源415477671068不能重新选入/重采。parent=null可建档但预算未知，外部写入blocked。
- 一个state只容纳一个商品。不得并行新建多个state来绕过试跑或父批额度；跨state的调度仍由项目规定的单一总控/浏览器写手负责。
- XState无invoke、定时提交或网络effect；恢复时用证据ledger重建状态，拒绝快照与ID映射不一致。素材、入库、认领、在线和活动分别验收。
- 保存原始证据文件，不伪造成功，不把结构校验当内容事实校验。引用文件修改/删除会使恢复校验拒绝；更换商品应另建审计清楚的新任务。
- 耗时保存真实intent起点、绝对deadline和终态observed_at；不可分离等待保持null。测试耗时不代表实际ERP/50件业务提速。

库API为`createRun/loadRun/getNextAction/selectSource/recordMaterials/recordQualification/beginAction/observeAction/saveRun`。先`saveRun`绑定状态文件，后续变更自动原子落盘；begin返回即表示intent已保存，不表示任何外部写入已执行或成功。

## 浏览器步骤辅助（离线验证）

`src/browser-steps.mjs` 不连接浏览器、不保存活动。CLI输出完整自包含工厂表达式，可在下一次 `functions.exec` 中以 `eval(source)` 复用；只向它注入原有、已授权的 MCP 工具。

```sh
node automation-runtime/bin/browser-steps.mjs emit
cd automation-runtime
node --test
```

以下为 `functions.exec` 中的调用方式；`source` 是上条 CLI 的完整输出，不必逐次重新输出或改写 helper：

```js
const h=eval(source);
const runner=h.createCheckedRunner((name,args)=>tools[name](args),{
  onRecord:record=>text(record)
});
const result=await runner.step('mcp__chrome_devtools__evaluate_script',{
  pageId:1,waitForStableDom:false,
  function:h.campaignReadScript({onlineId:'1738472803709650774',maxChars:3000})
},{expect:r=>Array.isArray(h.toolValue(r).ids)});
text(h.toolValue(result));
```

`step(name,args,{expect})` 在 `isError`、文本 `Error`/`Script failed`、结构化 `ok:false`、非零 `exit_code`、异常或预期反馈不成立时立即抛错，并阻止该 runner 后续步骤。记录每步起止与实际工具调用耗时；工具返回正常也只记 `business_outcome:"unknown"`。缺少必需反馈时调用方应提供精确 `expect`，不能把一次点击当业务成功。

`campaignReadScript({onlineId,fields,maxChars})` 只返回字段、精确ID、最多两条短行和可见错误；`fields` 可覆盖为已观察到的选择器，或 `{selector,index}`。默认字段为店铺、活动名、起止日期、折扣、售价；自动延续应来自其真实控件/独立配置回读，不能用默认值补真。`truncated:true` 不能通过保存前检查。`stableReadScript({selector,property,expected,timeoutMs,stableMs})` 对实际字段连续稳定值作有界等待，100ms检查，最长10秒，不读取Cookie/存储；`property` 可为 `value/innerText/textContent/visible`。`normalInputScript({selector,value})` 仅生成正常input/change/blur控件代码，要求控件唯一可见可编辑。

`controls.fillFieldsDom(runner,{pageId,fields,timeoutMs=5000,stableMs=100})` is an optional public-DOM input path. Each field uses an observed `selector`, optional visible-match `index`, `value`, and optional `numeric:true`; UIDs are not required. It reuses `normalInputScript({fields})`, preflights the entire group, writes through the native public value setter with cancellable `beforeinput` and normal `input/change/blur` events in one evaluate call, then performs a separate stable DOM readback. Ambiguous, hidden, disabled, readonly, cancelled, invalid, or mismatched controls fail without continuing to save/publish. The default `fillFields` native keyboard path is unchanged. Passing readback only confirms current controls; callers still need a real save and reload before asserting persistence.

本批真实页面验证的适用范围：英文标题、规格名和规格选项可使用 `fillFieldsDom`；TDesign 的重量及长、宽、高四个数字物流字段在完整 DOM 填写组中触发 `input/change/blur` 后回退为原值（1 kg、40×10×2），稳定读回超时正确阻断了保存和发布。当前业务使用“文本 `fillFieldsDom` + 数字原 `fillFields` native”的混合输入，已由总控对多件商品完成实际保存及 reload 回读核验。`numeric:true` 仅用于数字格式及读回等值检查；普通 DOM 测试通过不代表该 TDesign 数字组件兼容。后续不得根据 DOM 填写返回或本地测试推定数字组件已接收，也不得绕过读回失败继续保存或发布。

新正常入口 `controls.fillFieldsObserved(runner,{pageId,fields,timeoutMs,stableMs})` 已将上述已知策略固化：每个字段提供当前 `uid/selector/value`（可选可见匹配 `index`）；`numeric:true` 必走 native，文本默认 DOM，也可显式 `inputMode:'native'|'dom'`。整组先使用工具 UID 参数验证实际元素对应，原生步骤若导致后续 DOM 元素被替换，写入前再次拒绝；已相等字段只读检查，全部字段最终稳定回读与表单 validation。`numeric:true + inputMode:'dom'` 提前拒绝；任何错误后均不切换路线重试。纯文本一组离线固定3次工具调用，全已相等2次；这是调用数回归，不能作为真实平台耗时承诺。旧低层接口保留供已有调用方兼容。

### 审核后的固定编辑与发布前检查

`stages.prepareListingPlan({plan,review})` 返回冻结副本。除旧 `validateEditPlan` 字段外，新计划需要 `content_revision`、按主图顺序的 `image_manifest:[{url,content_sha256,content_ref}]`、以及 `sku_mapping:[{source_sku_id,label,image_url}]`。`review` 必须绑定 source/draft/revision、整份 `approved_plan`、编辑前检查，以及覆盖完整清单的 `image_review:{items,distinct_content_verified,matching_clean_verified,promotional_content_absent,visual_review_ref}`。`evidence_ref`、`observed_at` 均指真实审核；这些结论来自人工或已完成的视觉审核，不由哈希替代。不同URL的相同哈希不能充当不同主图。

`stages.runDraftFields({pageId,prepared,fields,descriptionSelector,...})` 在执行器开始前验证每个 `field.plan_field` 的值。白名单为标题、具体物流数值、具体 SKU 标签/图片及明确类别属性，不能改写稳定 ID 或套用另一版本。正文会尊重取消事件，并稳定检查所有正文文本及图片；单纯编辑成功仍不是保存成功。旧 `plan` 编辑返回 `reviewed:false / ready_to_publish:false`。

`stages.runListingPreflight({pageId,prepared,readback,savedLogistics,listingReview,mode:'validate'})` 只读，不含保存/发布。`readback` 是当前页面已观察的字段 selector/property/attribute、iframe、主图、错误/上传标记、类别属性及完整 SKU 表配置；虚拟表需要表格范围和启用总数。`savedLogistics` 必须是独立保存后回读证据：`{source_key,draft_id,weight_kg,dimensions_cm,saved_and_read_back:true,observed_at,evidence_ref}`。前置 guard 不会凭输入框非空填成已保存。

最终审核沿用 `ListingReviewSchema` 的 MY/价格模板/仓库/1000库存/九项检查，并增加 `content_revision`、非空的 `category_attributes`。观察快照包含真实 `description_text`、paragraphs、完整主图可读状态和 SKU 映射、物流、价格、错误等。将通过 guard 的 `prepared/observed` 放入终审的 `content_binding`，保存真实终审文件后才交给原有 `host.effect('publish',{reviewRef})`。engine 强制所有新发布意图包含上述 content_binding，再复用同一 guard，重新读取本地图片 bytes、独立物流证据并绑定引用文件哈希；估重沿用 qualification 中该商品授权的具体 kg。历史意图只读兼容，不自动改批次记录或提高发布额度。

### 真实页面字段和无提交复验

MY草稿的组合店铺、来源链接、币种与div开关使用显式白名单转换，不读取Vue私有状态。示例字段分别使用 `transform:{kind:'source_key_from_url',platform:'pdd'}`、`{kind:'store_path',part:'country'|'store'}`、`{kind:'currency_label'}`、`{kind:'boolean_class',checked_class:'t-is-checked'}`。未识别值直接阻断，不能用默认MY/false补真。

`engine.readDraftDetailEvidence({source_key,draft_id,observed_at,evidence_ref})` 只读原始 `getDetail` 响应文件，计算真实SHA256并调用同一 `prepareDraftDetailEvidence` 投影。原响应应来自这次正常页面加载的请求，文件不保存请求头或Cookie。MY本地售价在当前ERP模型取 `priceInfo.originalPrice`，`currentPrice` 在已观察草稿中仍为货源数值，不能混用。来源SKU保留真实字符串ID，包括 `"0"`。

`stages.runListingSnapshot({pageId,identity,readback,detailEvidence,timeoutMs,stableMs})` 是现有执行器的只读观察入口，不需要制造完整审核。结果在 `report.results.read_current_listing`；始终 `ready_to_publish:false`。完整规格输入值、图卡图片与显示标签核对后，按每行规格标签找到tierIndex，再核对对应详情的价格、货源价、开关、库存和来源ID。使用 `sku.rowOptionLabels` 和 `sku.optionGroups[].displayLabelsSelector` 处理Chrome翻译后的显示标签，不按财务值集合或行号反推身份。未完整渲染、歧义或不匹配时不能宣称SKU关联通过。

主图与正文分别绑定 `plan.main_images`、`plan.description_images`，旧计划各自回退 `plan.images`。完整manifest须覆盖两套清单及SKU图片，保留本地bytes哈希和人工视觉审核。独立正文图还必须有 `description_image_status` 的实际解码状态和尺寸，不能借另一张主图的加载结果。

模板/仓库名称未在当前页面或真实响应提供时保留null和 `observation_gaps`；stockLocationId不能猜成仓库名字。诊断snapshot通过不释放发布权限，正式preflight继续要求完整当前审核、独立物流保存回读、定价/仓库证据和九项质量检查。绑定了detail的发布意图还会重读文件、重算哈希和投影，复核稳定ID、价格库存及时间，拒绝改造过的投影。

无提交复验可以在明确没有自动保存的验证页临时编辑，必须监控产品写请求并重载丢弃临时变化，再比对服务端完整草稿数据；不操作原来可能有未保存编辑的标签页。验证码/拒绝访问保持原限制；图片下载成功也不代表ERP服务器到平台的multipart上传成功。

### 对账原发布意图

`api.createPublicationReconciler(executor).reconcile({sourceKey,draftId,intentId,state,read,effect})` 只接受已有 `pending/submitting/unknown` 意图。`read` 使用已配置的查询/渲染屏障和真实稳定ID读取，返回 `{source_key,draft_id,intent_id,country:'MY',store:'AutoRide.-MY',observed_at,evidence_ref,request_and_render_verified:true,rows}`；最多一个精确匹配行。`effect` 使用原有 `host.effect('publish')`，固定路径只调用 read/observe，绝不 begin 或原发布动作。

行 `status:'failed'` 需要实际 code/reason；`processing` 明确记录平台在途；`online` 需要真实 online_product_id、ACTIVE/ACTIVATE 和独立在线行证据。线上已核验、促销资格明确为 false 时保持 pending 并标为 `online_awaiting_promotion`；资格字段缺失、null 或格式错误时保留 `promotion_eligible:null` 和 `online_promotion_qualification_unknown`。两者均保留在线事实及 `platform_request_pending:false`；缺行保持 unknown/null，不能推断失败或无在途。只有独立促销候选证据及原审核状态合同齐备才 verified；未公开审核不得推断 APPROVED。`normalize(...)` 也可单独产生供 `buildReceipt` 使用的严格观察。已确认 failed 不能被下一次 unknown 观察覆盖，仍需明确复核才能考虑重试，本轮没有增加自动重试或绕过批次上限的入口。

### 分段计时与保留结果

原 metrics 保持兼容；新 `metrics.segment_seconds` 的 `tool_call/checkpoint/step_callback/executor_control` 按真实边界分成互斥壁钟区间。回调时间不等于CPU；不能将这些值与旧的重叠 envelope 再相加。同实例相邻 `run` 另记 `timing.inter_run_gap`，不计入当前 run 的 elapsed。`workSegments` 可显式注记 quality/content/review/handoff/interruption 的已发生绝对时间，属于 `caller_annotation`，不自动变成核验事实或平台等待。时钟回拨保留原始边界，新分段结果为 null。

完成段必须保留最终 report：中间区间搭下一次既有 checkpoint 持久化，最后 checkpoint 自身耗时只在返回 report 中。修复期间只做离线测试，不重放已完成批次；恢复真实业务必须有新的继续指令。更多现场约束见 `FIXED-EXECUTOR.md`。

`planCampaign({kind:"flash"|"discount",now,currentDates})` 纯计算MY北京时间+2分钟及3天/6日历月；月底按目标月最后一天截取。当前时间须带时区，`currentDates` 为已回读的两个 `YYYY-MM-DD HH:mm:ss`。右移先start后end、左移先end后start；始终先时段、后商品和折扣。

`setObservedTime(runner,{pageId,outerUid,desired:"12:46:56",componentOrder:["hour","minute","second"]})` 固化正常时间控件操作：当前快照UID打开面板，等待可见，读取当前完整时间，严格验证24+60+60选项序列，仅点击变化项，等待完整目标值稳定，从新快照取唯一“确定”并点击，等面板关闭。选项UID不跨面板复用。它只调整时分秒；日期选择和最终主表单起止日期回读仍由调用方承担，绝不点击活动“保存”。

`preSaveCampaign({plan,observed,onlineId,price,now})` 接受紧凑读取结果及明确核验的 `observed.auto_renew:true`，要求非截断、无错误、完整店铺字段严格为 `Tiktok / 马来西亚 / AutoRide.-MY`、仅一个指定在线ID、准确48/49及售价、准确起止日期、至少30秒余量。通过仅返回 `ready_to_save:true`，不提交控件，也不证明活动或商品成功。现有图片、SKU、物流、在线资格和逐商品终态检查仍全部适用。

TDD记录：首次工厂缺失断言RED；13项主要回归RED→GREEN；追加错误时间不打开控件、同一时钟tick独立记录、固定UI列与点击顺序分离、完整店铺核验、并发失败锁均先RED再修正。全套结果见本次执行输出。本地fixture与自包含源码eval已验证；时间写入及完整业务速度未实测，不据此承诺单件或50件耗时。

## 已确认采集额度失败的显式复核

仅原始 `ingest` 回执为 `failed`、平台错误码为字符串 `201010` 且平台/商品 ID 一致时，允许本地复核。命令追加复核账本并保留原 intent、receipt 和 observations；命令本身不提交 ERP。

```sh
node automation-runtime/bin/workflow.mjs review-ingest-failure --state /absolute/runtime-state.json --evidence /absolute/review.json
node automation-runtime/bin/workflow.mjs status --state /absolute/runtime-state.json
```

复核输入由 `IngestFailureReviewSchema` 校验：`kind` 固定为 `reviewed_ingest_failure_retry`；需绑定 `source_key`、`failed_intent_id`、原失败证据 ref/hash、原父任务 ref/hash/batch_id、`collect:true` 和当前 MY 十件范围，以及继续指令、额度恢复、fresh dedup 的 ref/hash。`quota_restored:true` 和 dedup 摘要是审核断言，不能替代原始证据。

原始 dedup 使用现有查询执行器结果数组。目标 ID 必须有 collection/draft/online 各一条，路径分别为 `/api/product/collect/getPage`、`/api/product/draft/getPage`、`/api/product/shop/getPage`；查询、筛选、loading 周期及实际渲染均须完成，实际行数为 0、空态为 true。三条观测均晚于原失败及额度恢复，且审批和 begin 时每条都在十五分钟内；摘要 `dedup.observed_at` 必须等于三条的最新观测时间。

复核通过后的唯一下一步为 ingest。现有 `begin`/tool host 才消费一次复核，生成新的 intent ID、递增 attempt，并记录 `retry_of_intent_id` 与 `failure_review` 的 ID/ref/hash。pending、unknown、submitting、verified、其他动作和重复审批均拒绝；不会自动重放业务提交。

父任务哈希在复核和新 begin 前必须一致。消费后允许父任务普通进度更新，但原复核和相关证据哈希、完整原失败 effect 哈希、十件范围与 source/state 映射仍校验。过期复核会阻止 begin；应先取得新的有效证据并处理过期授权，不能编辑状态或 init 重置。
# 四阶段批次入口与本地验收

从项目根目录在 PowerShell 中执行。运行时要求 Node.js 22 或更新版本。使用本地 Chrome 工具时，Node.js 22 需至少为 22.12。本地接入已登录 Chrome 使用 Chrome 144 或更新版本，并在 `chrome://inspect/#remote-debugging` 开启 Chrome 的远程调试入口。首次连接或 Chrome 实际断开后，按原 Chrome 弹窗授权。CLI 使用该 Chrome 当前的网络配置。

Apple 芯片 Mac 可用同一批次脚本和 [三个桌面入口](../README.md#apple-芯片-mac)。Clash/Mihomo 在 Mac 使用 `external-controller-unix`。连接出现 `DevToolsActivePort` 权限错误时，在系统设置的「隐私与安全性」→「文件与文件夹」检查启动终端对 Chrome 的访问权限。

```powershell
npm --prefix automation-runtime ci
npm --prefix automation-runtime run setup:chrome
```

Chrome 工具单独安装到 `automation-runtime/.tools/`。入口读取已安装包声明的可执行文件，因此命令可跨机器复用。`--chrome-local` 通过 Chrome DevTools 自带的本机进程连接原 Chrome。同一任务文件的暂停、续跑和代码修复复用这条连接。四阶段核验完成后释放调试连接，Chrome 保持打开。`--chrome-tool-entry` 可指定另行安装的入口。两个选项和 `--chrome-external` 互斥。`--browser-port` 仅用于已有且明确配置的本机回环调试端口。

同一 Chrome 已由另一个已暂停的任务授权并接通时，可加 `--chrome-session-task <该任务的task.json>`，继续使用同一条本机连接。业务账本和操作范围仍取自 `--task`。引用的连接必须仍在运行，当前批次结束时会保留它。

只检查连接或提前释放本批连接时，使用同一个任务文件。`check` 的 `pid` 和 `reused` 可核对两次命令是否命中同一连接进程。`--chrome-log-file` 在连接进程启动时生效，续跑沿用原日志。

```powershell
node automation-runtime/bin/batch.mjs --task $task --chrome-local --chrome-session check
node automation-runtime/bin/batch.mjs --task $task --chrome-local --chrome-session release
```

批次入口为 `node automation-runtime/bin/batch.mjs`。准备好现有任务文件及其引用的本地证据。四阶段依次为选品采集、商品上架、商品折扣和限时秒杀。以下命令用于只读验收。

```powershell
$task = 'runs/<batch_id>/task.json'
$checkpoint = 'runs/<batch_id>/evidence/page-verification.json'

# 空批次从选品开始，使用任务里的搜索规则，在本机写入候选商品
$clash = Join-Path $env:APPDATA 'io.github.clash-verge-rev.clash-verge-rev/clash-verge.yaml'
node automation-runtime/bin/batch.mjs --task $task --select-sources --chrome-local --clash-config $clash

# 本地账本投影
node automation-runtime/bin/batch.mjs --task $task --offline

# 仅检查入库到认领的资格和待补字段
node automation-runtime/bin/batch.mjs --task $task --offline --through selection_collection

# 首次读真实页面，在第 2 页结束后退出
node automation-runtime/bin/batch.mjs --task $task --chrome-local --verify-pages $checkpoint --pause-page-after listing

# 复用同一任务与检查点，从第 3 页继续
node automation-runtime/bin/batch.mjs --task $task --chrome-local --verify-pages $checkpoint
```

逐件回执使用 `--report`。按货源 ID 关联采集记录、草稿、发布意图、在线商品、逐 SKU 及活动回执。保留原批次开始时间、结束时间和总耗时。有原发布记录时也列出 ERP 排队与发布耗时。此命令读取本地已存证据。

```powershell
$evidence = 'runs/<batch_id>/acceptance/sku-readback'
node automation-runtime/bin/batch.mjs --task $task --report
node automation-runtime/bin/batch.mjs --task $task --chrome-local --clash-config $clash --live-sku-audit --audit-evidence-dir $evidence
```

`--live-sku-audit` 从已登录 Chrome 回读真实在线详情，按货源 SKU 和平台 SKU 核对规格、MYR 原价及库存。已经在售但明细缺失或有差异的商品保留在线 ID，账本标记 `online_sku_check_required`。其余商品继续核验，活动仍须整批通过后才能进入。验收证据可用 `--audit-evidence-dir` 单独保存。

### 四阶段执行和续跑

用现有同店铺任务开一个空的 10 件 MY 批次。脚本沿用拼单价、选品词和 Chrome 引用，加载历史货源 ID 去重。新任务从首次选品开始计时。已有的任务、授权、活动与计时留在原批次。

```powershell
$sourceTask = 'runs/上一批/task.json'
$task = 'runs/新批次/task.json'
node automation-runtime/bin/batch.mjs --init --task $task --from-task $sourceTask
```

已有连接属于较早批次时，在开批命令加 `--chrome-session-task $anchorTask`。创建的任务保存相对引用，随后命令的 `--chrome-local` 沿用该连接。原连接关闭时，会提示会话不可用。

新批次获授权时，可在开批命令用 `--authorize 'collect,claim_drafts,publish_products,save_product_discount,save_flash_sale' --instruction '本批授权原文或引用'` 一次填入已授予的具体动作，也可在启动前填写任务现有 `authorization` 字段。

使用已登录并安装货叮咚采集插件的原 Chrome，以及已有的国内直连配置。用同一个命令启动和续跑。

```powershell
$task = 'runs/<batch_id>/task.json'
$copy = 'runs/<batch_id>/content-copy.json'
$clash = Join-Path $env:APPDATA 'io.github.clash-verge-rev.clash-verge-rev/clash-verge.yaml'
node automation-runtime/bin/batch.mjs --task $task --run --select-sources --through flash_sale --chrome-local --clash-config $clash --content-copy $copy
```

1. 插件采集整批的原始商品和 SKU。脚本自动补读原 ERP 采集记录和货源页，逐 SKU 核对单件拼单价、包裹毛重及实发数量。资料齐全时一次认领，并回读 10 个 MY 草稿 ID。商品级包裹重量使用已核验的启用规格中的最大值。
2. 上架接本轮核验的草稿 ID。应用已审核文案及有文件哈希的审核图，核对规格图和货源价格，保存物流并回读，使用“跨境 马来西亚”模板算价，核对“鑫标(手动管理)”和逐 SKU 库存 1000。发布前查全状态和历史记录，发布后回读在线 ID 和促销资格。
3. 10 件在线及资格核验通过后，创建同一场 48% OFF、6 个自然月、自动延续的单品折扣，回读活动 ID、售价和逐件终态。
4. 折扣 10 件都核验成功后，创建同一场 49% OFF、3 天、自动延续的限时秒杀。两个阶段每场只有一次保存。保存后结果未知时按原检查点查活动，续跑使用原始批次计时。

`content-copy.json` 的 `batch_id` 与任务一致，`products` 按货源商品 ID 存放 `title`、`paragraphs` 和 `media_review_ref`。文案及审图可人工或用 AI 辅助，结果可供脚本执行和续跑。引用路径相对文案文件。审核文件含 `source_key`、`observed_at`、`matching_clean_verified`、`promotional_content_absent`、`main_images` 和 `sku_images`。按使用顺序提供至少五张相异主图。每张图有 `url`、`content_ref`、`content_sha256`，规格图另带原 `source_sku_id`。同一选项共用一张规格图时，各 SKU 应填写同一个图 URL。图片文件路径相对审核文件。

对共用长前缀、只在末尾区分颜色的选项，脚本在 ERP 草稿里使用简短、各不相同的马来语颜色名。其他需要简写的规格可在对应商品的 `sku_option_labels` 里提供 `{"dimension":"款式","source_value":"货源原始选项","label":"短规格名"}`。脚本按原货源规格定位现有输入框，保存后回读规格名、货源 SKU 和模板价。件数、尺寸、款式等购买区别应保留在审核后的规格名里。

遇到人工扫码或缺少原始凭据时，脚本输出阶段、商品 ID 和待补字段。续跑会复用已核验的采集、认领、保存、发布和活动回执。最终结果的 `execution.stages` 提供逐件结果及证据路径，`execution.batch_elapsed_seconds` 记录原选品开始到最终活动核验和账本收尾的墙钟时间。

选品从 `products: []` 开始。`source_selection.pdd_queries` 的每条规则包含 `keyword` 和 `title_groups`，组间都要命中，每组命中任一词即可。每个搜索词按页面排序最多选一件。脚本从搜索卡片进入详情确认货源 ID，按 `diagnostic_pending_source_keys` 和本批已选货源去重，写入 `products` 以及 `evidence/pdd-source-selection.json`。页面展示价只记录为提示，完整 SKU 成本和物流沿用后续预检。

带 `--select-sources` 的同一命令可复用选品检查点。已授权执行采集的任务可加 `--run --through selection_collection`，凑齐候选后用同一 Chrome 连接继续标准流程。

入库后的拼多多认领预检由同一入口执行。脚本按批次、货源 ID、采集记录 ID 和完整规格核对已有的单件拼单价及包装证据。它优先使用同一规格的已核实包裹毛重，再使用同一批次和采集记录下获批的估重。缺项集中写在 `claim_preflight.missing`，赠品数量不明确时须有该规格的数量回读。

商品的 `evidence_refs.pdd_sku_readback` 可直接指向批次 SKU 核价记录。已有 `preclaim_materials_and_packaging` 的批次沿用其中的 `previous_sku_price_readback`。包装回读使用同一规格下 `packaging.status=verified`、`shipping_gross_kg` 及 `reference`，估重沿用 `authorized_sku_weight_estimates`。活动款的实发件数填写在核价记录的该规格 `shipment_quantity` 和 `shipment_quantity_evidence_ref`。

`--offline` 只检查账本。原生 Chrome 的 `--run --through selection_collection` 会把通过的资格写进原检查点。整批都满足条件时执行一次认领并逐件回读草稿 ID，当前预检未齐时同一命令可继续读取原批次。

`--read-source-preflight` 用现有 Chrome 回读本批原采集记录和对应货源页。ERP 回读全规格 CNY 采购价，拼多多页面回读明确显示的拼单价、包裹重量和实发件数。脚本按同一规格匹配两边数据，已核实的原报价可与新读到的 ERP 价格复核。多规格的重量和实发件数须对应具体规格，两处明示数据冲突时列为待核。

回执保存在批次的 `evidence/claim-native-source-readback.json`，原批次开始时间沿用。已入库是这一模式的前提，ERP 编辑页回读后关闭。国内直连优先核对实际连接，空闲时可核对 Clash 已生效的优先规则。续跑复用已成功的两侧回执，重读失败的页面。货源资料变化时，在带回读参数的命令上加 `--resume pdd:<货源ID>`，复核该商品。

检查点目录需已存在，首次复测使用新文件名。暂停退出码为 `75`，全部完成为 `0`。每页通过后独立写入检查点，任务文件内容由 SHA-256 绑定。续跑返回 `resumed`（沿用页数）及 `complete`。四页已齐时同一命令直接回读检查点。需要测试 Chrome 新连接时，请使用新文件名。可选 `--chrome-log-file` 保存本机诊断。

页面验收检查登录后的目标页面和可见控件。现有账本投影提供商品成功及失败记录。真实采集、上架和促销是另行授权的执行模式，依赖实际任务授权、批次适配器和业务回执。四阶段页面验证可使用同一入口脱离 AI 独立执行。

项目可从 GitHub 检出源码、锁文件、使用说明和测试。真实批次、截图、网络回执、浏览器工具安装目录和货叮咚插件保存在各自的电脑。

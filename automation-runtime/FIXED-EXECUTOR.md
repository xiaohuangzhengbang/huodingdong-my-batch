# 固定执行器

2026-11-10用户纠正：总控必须按当前任务指定的整批N件调度，本批为10件；01全批完成后才能进入02，02整批核验后进入03，再进入04。现有单商品actor只承载当前阶段的商品状态，不构成逐件贯穿四阶段的调度授权。旧单件完整试跑已停止；不得依据单商品actor的合法下一步跳过批次交接。

`node bin/executor.mjs emit` 输出现有工具宿主可加载的自包含工厂。它不新建浏览器连接。正常路径组合 `createToolHost`、`createExecutor`、`createSourceStages`、`createStages` 与 `controls`；工具调用由当前已授权桥接注入。

Windows 本地盘符路径由 `createToolHost` 规范化并检查工作区边界；整组 argv 编成仅 ASCII 的 JSON 字面量（非 ASCII 字符统一为 `\uXXXX`），再由 PowerShell 7.3+ 的 `pwsh` 使用 `ConvertFrom-Json` 还原为数组，以 `Standard` 模式调用原生命令，保留 JSON、中文、ASCII/智能引号及 shell 特殊字符的原值。POSIX 路径继续使用原有 shell 转义。状态文件及锁仍执行文件 `fsync`、CAS 与原子 `rename`；Windows 不支持 Node 目录 `fsync`，因此跳过该单独步骤，断电时目录元数据持久性不具备 POSIX 目录同步的额外保证。其他写盘、文件同步和重命名错误继续抛出并停止执行。

## 必需约束

- `onCheckpoint` 使用tool-host持久化，写失败即停止。业务effect必须durable begin，随后按稳定ID终态observe；未知不重投。
- 恢复verified需要verifyResume核对持久化action/source/intent/evidence与在线ID；不能仅传一个证据路径。
- collect/getPage等查询使用queryBarrier：配置已观察的path、筛选和render选择器，capture后调用barrier.click一次，再wait；网络返回和当前表格渲染都满足才允许判断不存在。
- 当前ERP采集箱render配置：rootSelector=`main .virtual-table-container`，loadingSelector=`.t-loading__overlay`，rowSelector=`.virtual-table-tr`，emptySelector=`.table-empty-state__title`，emptyText=`暂无符合条件的数据`。虚拟回收池行按与表格root相交判断，不能用高度非零充当前数据。
- 当前PDD采集按钮观察为`button.hdd_collect-button_HPXqD[type="primary"]`；同类名还用于清缓存/停用等按钮，代码必须核文字`采集此商品`。页面改版后重新观察，不猜定位。
- runClaim execute需要独立草稿页和draftQueryBarrier；先查目标MY/source的既有草稿，存在则复用或对账，不重复认领。
- runDraftFields负责按预先整理计划填写当前字段/正文；类别、图片成图、SKU绑定、物流持久化后定价、仓库库存及在线/促销资格仍按固定流程检查。语义质量判断不是非空字段检查。
- runCampaign正常链固定为读取配置、核自动延续、选店/名称、校时、加精确ID、设置原折扣、临保存守卫、一次提交与终态复核。validate仅做已定义无提交检查，不证明真实四阶段完成。

## 2026-11-11 真实页面适配修复

- 组合身份/币种和div开关走观察控件的白名单转换；不使用Vue私有状态或伪造DOM。现有工厂提供 `prepareDraftDetailEvidence`、`runListingSnapshot`，由 `engine.readDraftDetailEvidence` 绑定实际响应文件及哈希。
- SKU必须先将当前行与已核对的规格选项/图卡关联得到tierIndex，再验证启停、售价、货源价、库存和sourceModelId；不能用财务值或行号推身份。当前MY售价字段为originalPrice。
- main_images与description_images分别审核，完整manifest覆盖；独立正文图必须单独证明加载完成及真实尺寸。旧images仅作兼容回退。
- snapshot不冒充审核或发布准备；缺模板/仓库保留null+gap。正常preflight与发布意图仍执行原完整质量/授权/物流/内容文件守卫，detail绑定必须与原始响应文件重投影一致。
- 本轮不采集、不保存、不发布、不改runs。真实无提交复验在专用页完成后重载，并核对后台草稿与本批文件哈希；DOM图像正常和本机可下载，不能证明ERP服务器multipart上传正常。

## 2026-11-11 离线固化与返工守卫

本轮只修改本地执行器和离线测试，保留已暂停批次的全部结果；没有采集、保存草稿、发布、修线上图或创建促销。恢复业务必须有新的继续指令。遇到当前适配器不支持的控件或无法确认的失败，记录现场并停链，先离线修复和回归，不在上架过程中临时改执行器继续试。

- 正常采集查询与商品编辑入口使用 `fillFieldsObserved`：同组 UID/selector 先验证，文本走公开 DOM 输入事件，数字走原生输入；策略由字段提前声明，取消事件、重渲染换控件、值回退和错误反馈均停链，不在失败后切换策略重试。
- 先 `prepareListingPlan({plan,review})` 冻结审核后的图片/SKU/正文/物流与版本。图片清单 `image_manifest` 必须记录实际不同内容的哈希和本地 `content_ref`，审核覆盖首图；人工视觉结论未知就阻断。reviewed 编辑字段必须带 `plan_field`，值与冻结计划逐项一致才能填写。旧 raw plan 仅保留编辑兼容，不代表已审或可发布。
- 保存物流并独立回读后，先应用 MY 定价，再用 `runListingPreflight` 只读最终快照。完整图片、正文、类别属性、启用 SKU 和图片绑定、价格库存、MY 单店及九项检查必须与审核匹配。主图为空/破图、上传中或报错、规格变化、物流未持久化都阻断提交。
- 新发布审核必须带 `content_binding:{prepared,observed}`，持久化意图再次执行同一个 guard；核验本地图片 bytes、独立物流证据 JSON 和估重具体授权 kg，并保存 `review_integrity`。恢复时复核引用文件哈希，不能继续套用已变证据。历史 ledger 可只读恢复，不自动迁移/补真。
- `emit` 现已暴露 `createListingBulkHelpers()` 和 `createPublicationReconciler(executor)`。前者复用已观察的仓库/定价控件，仍不声明保存成功；后者只对账原 pending 意图，不创建新意图、不重投。
- 发布对账分别记录 `platform_processing`、`online_awaiting_promotion`、`online_promotion_qualification_unknown`、`failed_requires_review`、`not_observed`。已在线且资格明确为 false 与资格未知分开记录，未知保留 null，均不能进入03；查不到记录保持 unknown；确认失败保留原平台原因且不可用 unknown 覆盖。失败重试仍须单独审核授权，不自动释放原批次额度。
- 每个连续执行段保留最终 report。`metrics.segment_seconds` 是互斥的工具/日志/回调/控制壁钟分段；同 executor 的相邻 run 记录 gap。显式工作注记仅表示调用方声明，未分类时间不归为平台或模型。最后 checkpoint 自身耗时只在最终 report，JSONL 需与 report 合用；不得丢弃 report 后声称完整计时。

上述只通过离线行为及序列化回归，不代表新版本真实 ERP 页面或整批提速已验收。当前页面配置缺失、视觉材料未审或失败恢复条件不足时，应在任何新业务提交前停住。

## 2026-11-11 工具开销修正

本机既有 `mcp__node_repl__js` 能访问实际工作目录时，总控使用日志快路径。先重新 `emit` 加载当前工厂，并用独立本地检查点验证路径、工具回执及文件回读；不为自检创建业务提交意图。

```js
const host = api.createToolHost({
  call, workspace, statePath, evidenceDir, sourceKey,
  checkpointTransport: 'node_repl'
});
const executor = api.createExecutor({call, onCheckpoint: host.checkpoint});
```

该选项只改变 checkpoint 的传输：每条仍校验、追加 JSONL、文件 `fsync` 并等待精确 ACK。`begin/observe/verifyResume` 仍走原 CLI、严格回执和 CAS。Node 工具、回执或写盘失败立即停止，不自动切回 CLI 或重放业务。未验证或没有此工具的设备显式保留 `checkpointTransport:'cli'`；不能携带旧设备路径、会话或端口。

`queryBarrier` 默认 `metadataPageSize:1000`，完整扫描全部元数据页，并保留旧 pending、本轮唯一请求、分页完整性、loading、筛选和稳定渲染校验。已观察到工具不支持该容量时可显式配置 `100` 并建立新的只读基线，不改成末页采样或仅看 HTTP 200。

日期统一调用 `controls.setDateRange`：兼容已观察的 range/single 面板及有无 `StaticText` 的快照；以 header/input 实际值和选中 cell 为真值，原生打开、确认和关闭，最后核对两个完整日期及面板关闭。保留图片视觉检查、完整规格与原生清空逻辑。

范围、授权、素材和编辑计划齐备后，按商品或活动的完整语义段交给原执行器连续执行；总控在质量判断、异常或阶段交接处接手，不在每个普通字段之间重新发现工具或临时重写链路。离线素材/文案审核可并行，浏览器仍只有一个写手。促销仍按“公共配置 → 实时北京时间+2分钟 → 精确ID → 原定折扣 → 全量价格/时间余量检查 → 一次保存 → 原意图对账”；时间、选货或价格改变后重做依赖检查。

新增 `metrics.checkpoint_call_count/checkpoint_seconds` 量测实际等待日志 hook 的次数及耗时，包含失败写入。它是独立诊断值：失败工具的原有 envelope 可能覆盖失败 checkpoint，二者不可直接相加；`unclassified_outside_tool_seconds` 保持原含义，`confirmed_wait_seconds` 仍未知时填 `null`。

本次证据在 `benchmarks/results/20261111-speed-v1/report.json`。真实日志传输自检和离线控件/分页回归不代表新的10件整批速度验收；已完成批次不得为了测速重新采集、发布或保存活动。`TaskSchema/runCampaign` 的单件限制保留，整批阶段顺序和父批数量保持原要求。

## 2026-11-16 固定读取、有限等待与自动收尾

正常编辑准备统一使用 `stages.runListingCycle`，复用原字段适配和执行器，在一个连续执行段中完成：完整基线一次 → 已审核的字段/正文编辑（仅 execute）→ 变化字段及依赖回读 → 紧凑结果。`mode` 默认 `validate`；该模式拒绝编辑控件，不保存、不发布，也不创建业务意图。无变化时不再调用第二次表单读取。一次读取内部仍有稳定性采样，不能把工具调用次数说成 DOM 只采样一次。

```js
const host = api.createToolHost({
  call, workspace, statePath, evidenceDir, sourceKey,
  checkpointTransport: 'node_repl'
});
const executor = api.createExecutor({
  call, onCheckpoint: host.checkpoint, onReport: host.finalize
});
const stages = api.createStages(executor);
const report = await stages.runListingCycle({
  pageId, identity, readback, detailEvidence,
  mode: 'validate', changedFields: []
});
```

`identity/readback/detailEvidence` 使用当前草稿及已观察的控件配置。`changedFields` 是明确需要回读的业务字段路径，不是已经发生修改或质量合格的证明；未知路径在浏览器调用前拒绝。物流变化回读物流及 SKU 价格，类目变化回读类目及 SKU，图片变化回读图片及 SKU 绑定。每次增量均重新读取来源/草稿/店铺/国家、多国开关及当前错误、上传状态；结果标记 `read_scope:'delta',complete:false,ready_to_publish:false`，不得当完整预发布证据。

`execute` 必须提供原有 `prepareListingPlan` 冻结审核及 `fields[].plan_field`，沿用 `fillFieldsObserved` 的原生数值/公开 DOM 文本事件。已有值不重填；正文内容、完整文本及图片列表一致时只稳定回读，不触发编辑事件、重建图节点。实际修改后使依赖质量检查失效；未保存的增量不借用旧详情的 SKU 身份。**保存物流、应用定价、重新取得保存后的详情证据及原有 `runListingPreflight` 全部质量守卫仍必需**，固定准备入口不提供保存或发布捷径。恢复先读紧凑 runtime status；pending/unknown 只对账，业务执行期间不修代码。

发布对账复用 `api.createPublicationReconciler(executor).reconcile`，立即读取一轮；仅当真实观察明确 `platform_request_pending:true` 时继续，默认最多180秒、间隔2秒，并受91轮硬上限约束。可用 `wait:{timeoutMs,intervalMs}` 下调边界，不能超过180秒或把间隔设置为100毫秒以下。失败、未知/无记录或已在线即停止；促销资格未知不算平台仍在处理。不 begin、不重投，只对原意图 observe 一次。每一轮 read 仍须提供实际请求和表格渲染、稳定 ID 的证据，等待时间不能替代证据。此策略只固定只读核对，不授权本轮发布或促销。

`onReport:host.finalize` 在最终 checkpoint 后自动写一份 report（包含首次基线、结果与计时汇总），使用新文件、fsync 和回读，不覆盖旧报告。已持久化事件、工具记录和完成的计时间隔引用同目录 `executor-events.jsonl`，不在报告中重复传输；末次 checkpoint 后尚未入日志的间隔保留在 `timing.tail_intervals`，未经过 checkpoint 的失败事件单独保留。完整间隔可按 JSONL 中 `completed_timing_intervals` 的顺序加上 tail 恢复，工具记录来自 `tool_finished.tool`；派生分段无需再次复制。检查点写入曾失败时保留原始明细，不能把未落盘数据当成已有引用。内存中的 report 不变，供当次流程继续使用。

工具或写盘失败即停止，既不回退另一传输，也不重跑业务。Node REPL 日志模式也用于报告落盘。`report.metrics` 是执行段截至最后 checkpoint 的耗时；返回的 `report.delivery` 单独记录报告落盘时段和包含收尾的 `total_elapsed_seconds`，持久化的原 report 无法提前知道自身写完耗时，汇总必须保留返回的 delivery。失败报告同样尝试一次落盘，写入失败不会再次调用 writer。

批次结果已经生成后，用现有 CLI 一次汇总并交接：

```sh
node automation-runtime/bin/executor.mjs summary --input <已有批次结果.json>
```

该命令只读取既有结果，输出数量、异常来源 ID、原始耗时及结果引用；不访问浏览器、不更新账本，不把旧结果说成新的实时查询。无异常且证据未变化时，到此结束常规收尾，不再逐个重读 runtime、展开原始网络响应或手工重写摘要；需要排障时才沿引用查明细。报告故障只补存已有结果，不重新执行业务动作。

无提交页面验证只能证明控件读取、依赖回读、自动收尾与后端草稿未改变；不能作为真实发布速度或整批提速验收。历史独立重试结果仍需按稳定 ID 对账，旧 runtime 显示 pending 不能触发重发。

名称读取：工厂的 `createStages` 已将现有 `createListingBulkHelpers().readConfiguration` 接入 `runListingCycle` 和 `runListingPreflight`。普通控件配置缺少仓库或定价模板时，打开现有 SKU 的“仓库及库存设置”和批量价格窗口读取，均以“取消”关闭；不点击确认、不应用价格、不保存草稿。仓库按当前启用 SKU 名称及库存逐项关联，读取实际 `.product-warehouse-label` 和管理方式标签，不读空的 readonly input。配置组发生变化时重新读取相应配置，其他增量不额外打开窗口。

2026-11-16 用户明确后续统一使用“跨境 马来西亚”，不再追查历史模板。定价固定步骤为：物流已保存并回读 → `runListingCycle({...,applyMyPricing:true})` → 保存实际应用回执及逐 SKU 价格 → 后续获准保存后再取得最新详情进入完整预发布核验。未保存的物流变化会提示先完成物流保存，不提前套价。

定价复用 `applyMyPriceTemplate` 的原生模板选择、全部 SKU 范围和空成本覆盖规则。先用现有 query barrier 捕获本轮 `/priceTemplateConfig/calculatePriceByModel` 返回，再确认业务返回 SUCCESS，并等待页面每个 SKU 的价格与本轮计算结果一致；不能只看旧价格非零。回执包含规范模板名、原选择文本、计算 request ID、source SKU ID 和实际价格。读回以真实应用回执解析 `price_template`，不再要求历史模板名称；价格或 SKU 不符仍失败。

`mode:'validate',applyMyPricing:true` 表示用户明确授权的页面临时套价检查，会修改当前表单值但不保存，不是纯只读快照。结果始终 `persisted:false / ready_to_publish:false`；验证后重载丢弃临时值并核对后台草稿。默认 `applyMyPricing:false` 不触发定价操作。单纯查看配置仍区分候选与应用：`available_price_templates` 不是应用证明，历史缺值无需追查或回填。`runListingPreflight` 接收这次实际 `pricingApplication` 回执，与保存后最新详情、当前 SKU 和价格一起核对；不因移除历史追查而跳过保存、物流或其他质量检查。

## CLI

### 批次运行前的国内直连检查

启动网页执行前，在实际用于执行的浏览器和代理配置中核对拼多多（`pinduoduo.com`、`yangkeduo.com`、`pddpic.com`）及货叮咚（`huodingdong.com`）命中 `DIRECT`。规则放在会匹配这些域名的代理或兜底规则之前。若商品图片使用已观察到的货叮咚素材域名，也核对该域名的实际连接路由。

在同一个浏览器会话打开货叮咚商品发布页和本批拼多多货源页，核对页面可达及货叮咚登录状态。以代理连接日志显示对应请求走 `DIRECT` 作为实际路由证据。命令行 HTTP 成功、配置文件存在规则或返回 Fake IP 都不能单独证明浏览器实际走国内直连。路由或页面未核实前，保留本批记录，暂停网页写入。

批次入口可加 `--clash-config <Clash 生成的 clash-verge.yaml>`，通过现有 Windows 控制器管道读取当前连接并去掉无关详情。结果区分 `direct`、`mixed_or_non_direct`、`unobserved` 和 `unavailable`。这是域名级的活动连接快照，无法单独证明连接属于指定浏览器标签页。未启用控制器或连接已结束时，结果保留为未知。

批次只读入口（从项目根目录运行）：

```powershell
node automation-runtime/bin/batch.mjs --task runs/2026-11-16-MY-batch10-03/task.json
node automation-runtime/bin/batch.mjs --task runs/2026-11-16-MY-batch10-03/task.json --hold pdd:1016567995691
```

`--through` 可选 `selection_collection`、`listing`（默认）、`product_discount` 或 `flash_sale`。入口读取批次及当前阶段的逐件运行状态，展示原始计时、授权、待对账意图和现有上架阻塞。可重复使用 `--hold` 标记本次暂缓处理的商品。去掉该参数重新运行即可重新纳入查看，暂缓标记不改变批次范围或阶段交接条件。

不带执行或线上核验选项时，命令只显示账本和本地运行状态。

### 四阶段总入口

原生上架用一次整批全状态查重，按每件草稿保留发布意图。提交阶段完成后按原意图集中查询发布记录，用同一次商品编号查询读取多个在线 ID。平台仍在处理时，整批共用一次最长 180 秒的等待。在线详情以货源 SKU ID 对应平台 SKU ID，保留规格名、原价和库存。规格缺失、映射不明确或回读失败时保留在线 ID，待处理项继续对账。

核对已完成批次时使用下面的只读入口。脚本读取发布前草稿回执、全状态列表和现有在线规格，并在批次证据目录写入报告。返回码 2 表示已完成核对且存在规格差异。

```powershell
node automation-runtime/bin/batch.mjs --task runs/<批次ID>/task.json --chrome-local --live-sku-audit
```

已登录的 Chrome 可用同一入口并行执行拼多多原生采集。脚本先打开首个待采商品页。出现安全验证时，将该页置于前台等待本人扫码。确认首个货源详情和采集按钮可用后，再并行打开其余商品页。扫码等待默认 180 秒，超时后可在完成验证后用同一任务续跑。

拼多多商品从实际搜索结果进入。可复用有原搜索历史的商品标签页。需要重新开页时，商品 `identity.pdd_search` 保存已观察的 `url`（搜索结果页地址）和 `image_path`（对应商品结果卡片的主图路径）。脚本点击唯一匹配的卡片，并核对打开后的货源 ID。

普通价格出现问号时，脚本先查重，再退回原搜索页点击一次货叮咚「清除缓存」，优先重新点原商品卡片。无法唯一定位卡片时，通过原浏览记录回到同一件商品，刷新一次再核对价格。有采集待对账或插件仍在处理时保留缓存。扫码及 App 查看提示按平台页面处理。详情页价格恢复只用于确认页面可读，成本仍按实际 SKU 的拼单价核对。

脚本按货源 ID 核对采集箱，合格的页面在同一轮触发插件，ERP 查询共用一个页面。以采集箱对应记录回执结账，插件报告受限时记录失败。共享缓存等待本轮回执核对后统一清理。认领前补齐全 SKU 拼单价、包装和主图审核资料。

`--run --through selection_collection` 通过整批资格检查后，从采集箱按货源 ID 和入库记录 ID 勾选本批待认领记录。先查 MY 草稿，再使用工具栏的「认领」和「马来（专属）」模板，保持「认领并发布」关闭。确认前为整组选中项持久化认领意图。确认后只按原意图回读 MY 草稿，未核验的记录在续跑时继续对账。

`--preview-batch-claim --chrome-local --clash-config <配置路径>` 可以用完整已入库批次验证选中范围、目标店铺、模板和开关。预览会关闭表单并输出资料资格缺口，无需为验证补写包装重量。

```powershell
node automation-runtime/bin/batch.mjs --task runs/<批次ID>/task.json --run --through selection_collection --chrome-local --clash-config <Clash配置路径>
```

无 AI 的本地验收入口：

```powershell
node automation-runtime/bin/batch.mjs --task runs/2026-11-16-MY-batch10-03/task.json --decisions runs/2026-11-16-MY-batch10-03/listing-decisions.json --offline
```

`--offline` 默认检查四个阶段，禁止连接 Chrome、加载线上执行参数或触发提交。输出包含每阶段状态及 `execution.resume` 停点。需要用已有终态回执结上架账本时加 `--close-listing`。结账用 ERP 原始回执绑定商品、店铺和草稿 ID，历史上架完成时间与本次记账时间分别保存。相同回执再次结账不重写账本。已存在终态失败的商品保留失败状态，整批停在上架，促销阶段未进入。

恢复执行用相同任务文件和批次决定文件。线上模式按下文指定的接入模块启动同一命令。已核验项跳过，待定写操作先走对账，终态失败只有已有的明确重试授权和修正证据才可进入新提交。对已结清的这批，仅可使用上述离线命令复核；毛巾失败不自动重试。

#### 已验收的 Chrome 外部连接

真实页面不提交验收用同一个入口的 `--verify-pages <检查点文件>`，同时选择现有
`--chrome-external <中继目录>` 或 `--chrome-tool-entry <本地 MCP 入口>`。
该模式仅访问采集箱、在线商品、折扣列表及秒杀列表，读取可见控件。它与
`--run`、保存和发布选项互斥。`--pause-page-after listing` 在完成上架页面观测并
写入检查点后退出。移除该选项再次运行，以同一任务文件和检查点续跑；外部连接每次使用
新的中继目录。完成后再次运行会直接返回同一份观测结果，无需连接浏览器。

会话托管执行优先复用用户已授权、已登录的 Chrome 外部连接。把该连接的 `mcp__chrome_devtools__*` 调用传入现有 `emit` 工厂、`createToolHost` 和批次适配器。开跑先列页，再按货叮咚页面地址及草稿 ID 定位，不固定临时页号。外部连接能列页、读取正确店铺时，沿同一连接完成预检、发布及对账；不因另起 CLI 的 `list_pages` 超时而弃用它。独立 CLI 接入单独验收，不与外部连接的业务结果混记。

首次真实发布验收为本批喷壶 `pdd:1008375256475`。发布前复查在线六状态、按发布历史中的 `productId` 去重并确认国内直连，再以九项预检创建意图。同一意图下原生发布一次，在线页回读 `ACTIVATE / APPROVED` 与真实在线商品 ID。重跑从账本进入 `reconcile`，不再创建发布意图。发布历史查询框的 `targetItemId` 是平台在线商品 ID，不能用它查询 ERP 草稿。提交意图命令只返回摘要，完整证据保存在状态文件。

`--apply-content --content-copy <批次文案> --chrome-tool-entry <入口> --clash-config <配置>` 在已登录 Chrome 中逐件读取草稿，通过原生网络图片控件补入缺图、移除重复和计划外图片并按审核顺序排列，再应用文案并保存后回读。需要翻译的封面先取得本批审核过的译图绑定。已核验内容直接跳过。图片无法精确对应或保存结果未知时保留具体原因，继续处理同批其他商品。这一步只保存草稿。

`batch.mjs --task <批次账本> --inputs` 展示独立执行入口实际读取的字段。店铺常量来自账本 `scope/defaults`，商品规格、报价、物流和素材引用来自同一账本的商品记录。调度把解析后的输入传给店铺接入模块。页面选择和业务字段使用不同配置层，发布前的实时去重与回执继续由执行器核验。草稿已存在或字段已保存不能替代 `content_ref` 对应的可执行内容计划与审核。

`batch.mjs --task <批次账本> --run --through flash_sale --adapter <本地接入模块> --clash-config <配置>` 按已核验回执串联四个阶段。已完成的整批阶段跳过，暂缓商品仍计入本阶段剩余项。未决提交与新执行分开传给接入模块，未核验齐之前不会进入下一阶段。没有接入模块时只核对账本，遇到待执行阶段退出码为 2。

使用已安装的 Chrome DevTools MCP 入口文件时，传 `--chrome-tool-entry <chrome-devtools-mcp.js>`。批次命令通过 Chrome 的自动连接功能复用当前 Chrome。打开草稿页和「在售中」页，选择「货源ID」筛选，再用 `--live-drafts --live-active` 同次核对两个表。结果只覆盖所选「在售中」列表，不推断审核中、需要关注或历史发布记录。该功能不执行保存或发布。

同时传 `--run --adapter <本地接入模块> --chrome-tool-entry <入口文件>` 时，接入模块默认导出 `{ workspace, prepare, reconcile }`。命令负责连接已登录 Chrome，适配模块提供实际页面计划和原提交对账。执行阶段仍以直连观察与原账本授权为准。

如已登录的浏览器提供本机 Chrome 调试端口，可加 `--browser-port <端口>`，从当前已打开的货叮咚草稿页读取 AutoRide.-MY 可见行，并与批次货源 ID 对照。未在可见行观察到的 ID 仍需完整查询。入口不会启动浏览器、读取登录凭据或点击提交。加 `--accept` 时，当前实现返回退出码 2，表示实际四阶段执行尚未接通。

跨进程保留处理选择时，将输出中的 `decisions` 对象存为单独的 JSON，再传 `--decisions <文件>`。对象只需包含对应批次的 `batch_id` 和 `hold` 商品 ID 数组。使用 `--resume <货源ID>` 可在本次结果取消暂缓，更新后的选择仍从输出的 `decisions` 取得。取消暂缓仅恢复到待处理队列，原有异常和待核提交仍需核对。

```sh
node bin/executor.mjs validate --task /absolute/task.json
node bin/workflow.mjs status --state /absolute/runtime-state.json
node --test
```

严格回执用`receipt --input PATH --out PATH`创建，已存在文件不覆盖；checkpoint追加JSONL并fsync。原始证据与runtime字段白名单分别保存，不将活动报告附加字段塞入严格data。

## 已授权父批次的促销阶段投影

当单商品任务原先把促销委托保留给总控（`discount/flash=false`），但原父批次已有对应用户授权时，使用受控入口衔接，不手改runtime或重新init：

```sh
node bin/workflow.mjs authorize-batch-stage --state /absolute/item/runtime-state.json --action discount --evidence /absolute/discount-projection.json
```

只接受`discount`或`flash`。这是当前10件MY批次已有授权的投影，不是通用授权开关，不扩大父批，也不改变单商品TaskSchema和runCampaign的N=1限制。命令不开始effect、不访问浏览器、不保存活动；单次只在现有CAS/update事务中打开本item对应一个阶段，并追加`task.batch_stage_authorizations`绑定账本。其他授权、scope、identity和effect链保留。重复本阶段投影明确拒绝且不增加revision；失败写盘不部分修改内存run或状态文件。

投影JSON必须包含：

| 字段 | 要求 |
|---|---|
| `kind` | `batch_stage_authorization_projection` |
| `batch_id / parent_ref / parent_sha256` | 原父批ID、绝对文件路径和投影时父文件字节SHA256；必须与item原`parent_task_ref`及`authorization.source_ref`同一文件 |
| `action / target_count / observed_at` | `discount`或`flash`、当前固定10件、真实ISO观察时间 |
| `mappings` | 恰好10个不同的`source_key/draft_id/online_product_id/state_ref`；必须与父批active products、planned_source_keys及每个实际loadRun一致 |
| 每个mapping的终态绑定 | `terminal_intent_id / terminal_evidence_ref / terminal_evidence_sha256`，分别绑定所需最后verified effect的真实intent、原始终态证据绝对路径及字节SHA256 |
| `stage_gate_refs` | 当前只接受一个上游阶段gate：`[{"ref":"/absolute/stage-gate.json","sha256":"64位小写SHA256"}]` |

折扣投影要求全10实际runtime为`online_ready`，最后publish均verified、在线ID及促销资格相符；父listing completed且online/资格均10。上游stage02 gate必须是父`stages.listing.result_ref`指向的同一文件，须有`batch_id/observed_at/parent_target=10/online_count=10/promotion_eligible_count=10`，以及完整`runtime_statuses[10]`，逐项包含`source_key/draft_id/online_product_id/state_ref/state=online_ready/last_intent_id`。命令会真实load每个状态、验证其回执和所引用原始终态证据，非空路径或声明count不足以放行。父`campaigns.kind=product_discount`必须为`scope_mode=explicit_ids`、精确白名单10ID、48% OFF、6 calendar_month、auto_renew=true。

秒杀投影要求全10实际runtime为`discount_ready`，最后discount均verified且共享同一个真实campaignID；父discount阶段完成10件（读取`stages.discount`，无此键才读`stages.product_discount`）。父`campaigns.kind=product_discount`的campaign_id及result.submitted_ids/success_ids须覆盖完整10ID，pending_ids/failures均空，verified_at有效，result.evidence_ref须指向本次上游stage03 gate。该gate除完整runtime_statuses（state=discount_ready）外须有`discount_success_count=10/campaign_id/success_ids`。父flash_sale策略仍为精确10ID、49% OFF、3 day、auto_renew=true。

`parent_sha256`仅冻结**投影当时**的授权快照；为同一gate依次投10个item时，父文件须保持不变。不会永久要求父task字节不变：后续正常活动名称、schedule、result或timing更新不阻止load/observe。新的阶段begin前会复核当前父批scope、active映射、对应用户授权与原定折扣/时长/自动延续、上游结果引用等稳定绑定，并重新load全部10个peer，确认原终态intent/回执/identity仍有效。允许peer已有同阶段submitting/pending/unknown/verified后续effect，因此全10投影后可依次begin全10；不允许peer越阶段或已确认失败。跨阶段、撤销授权、改范围、更换上游gate或更改固定策略会fail-stop。未来flash必须在03全批成功后制作新的投影gate及新父文件hash；不能用discount投影提前打开flash。

gate不绑定所有runtime文件的整体hash或revision：逐item投影会正常增加各自revision，但不改变已核验的终态effect及稳定ID。原始终态证据和上游gate仍逐文件hash绑定。此入口未验证10件统一活动UI适配，也不允许将一件商品连续跑完后再处理下一件。

2026-11-10：175项回归及现场无提交控件/查询渲染检查通过。原单件完整四阶段试跑已被用户的整批阶段顺序取代；现有结果不证明50件全流程提速。

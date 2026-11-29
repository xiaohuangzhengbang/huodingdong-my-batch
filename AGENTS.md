# AI 接手说明

本项目用 `automation-runtime/bin/batch.mjs` 管理货叮咚 ERP 的 MY 批次，顺序是选品采集、集中上架、商品折扣、限时秒杀。桌面入口使用 10 件批次。先确认本次任务、目标店铺、商品范围、运行模式和用户已授予的权限。

## 从哪里开始

1. 在仓库根目录运行 `git status --short --branch`，确认分支和现有改动。安装、Chrome 配置和 Apple 芯片 Mac 的三个入口见 [README.md](README.md)。
2. 使用 [固定流程.md](固定流程.md) 确定阶段交接和核验规则。 [任务模板.json](任务模板.json) 用于初始化。已有批次以本机 `runs/<batch_id>/task.json`、检查点和回执为准。
3. 接手前先读账本。指定批次用 `--task ... --report`，最近一次桌面批次用 `--operator report`。两个命令都只读本地文件。参数和集中执行示例见 [运行手册](automation-runtime/README.md)。

```sh
node automation-runtime/bin/batch.mjs --task "runs/<batch_id>/task.json" --report
node automation-runtime/bin/batch.mjs --operator report
```

`<batch_id>` 替换为本机实际批次号。桌面入口默认读取 `runs/operator-settings.json`。指定其他配置时加 `--operator-config`，并在整个批次沿用同一配置路径。

GitHub 检出可用于开发、测试和阅读说明。真实页面需要执行机器上的已登录 Chrome、本机直连和货叮咚插件。Windows 从 Clash/Mihomo 的命名管道读取直连状态，Mac 用 `external-controller-unix`。Chrome 首次授权、重新登录或平台扫码需要账号使用者处理。

## 做一次不提交验收

先按 [Mac 首装说明](README.md#apple-芯片-mac) 配好本机环境。另建 `runs/acceptance/operator-settings.json`，设置 `mode` 为 `verify`，从验收配置目录填写实际的 `seed_task` 和 `clash_config`。使用单独的配置路径可保留现有运营批次的记录。

```sh
node automation-runtime/bin/batch.mjs --operator start --operator-config runs/acceptance/operator-settings.json --pause-page-after listing
node automation-runtime/bin/batch.mjs --operator resume --operator-config runs/acceptance/operator-settings.json
node automation-runtime/bin/batch.mjs --operator report --operator-config runs/acceptance/operator-settings.json
```

第一条在第 2 页保存检查点并以 `75` 退出。第二条沿用同一批次，从折扣页继续。最后应看到 `4/4`。用 `page-verification.json` 核对已访问的页面，在 `operator-execution.json` 检查 `page_verification`、`domestic_network` 和 `chrome_session`。用这些回执报告页面验收结果。业务完成须有实际商品和活动回执。

## 执行与续跑

- 本次获准执行真实业务时，沿用现有授权流程。桌面配置的 `execute` 模式需要 `instruction`。已有批次通过「继续上次」沿用记录的模式和检查点。新批次按实际授权开批。
- 按整批推进。先完成认领确认，再发布并核验在线 SKU。整批 SKU 核验通过后执行折扣，折扣核验后执行秒杀。保留旧批次、旧商品和已有活动的回执。
- 保存或提交结果不明确时，保留原意图及原在线 ID，先按证据对账。已在售商品缺少 SKU 证据时保留 `online_sku_check_required` 状态，继续核验其余商品。
- 开工前读取本批实际证据。缺货源、包装、文案或审图时，列出具体缺项和相关商品。上架阶段读取本批 `content-copy.json` 和其引用的图片审核证据。 [字段和执行示例](automation-runtime/README.md#四阶段执行和续跑)
- 汇报时按回执给出批次号、通过数量、待核项、原在线 ID、活动 ID 和原批次耗时。权限、验证或网络导致暂停时，说明卡在哪一步和恢复所需条件。

## 维护与交付

- 保留同一个 `batch.mjs` 入口。复用现有账本、Chrome 会话和页面执行器。 [执行器接口与回执约定](automation-runtime/FIXED-EXECUTOR.md)
- 改动后按范围验证。代码回归可在仓库根目录运行 `npm --prefix automation-runtime ci` 和 `npm --prefix automation-runtime test`。在目标 Mac 首次部署时用它自己的 Chrome 和直连配置做不提交验收。
- 提交前检查暂存区。真实批次、本机配置、凭据、浏览器会话、原始网络回执、截图和插件包保存在各自的电脑。推送范围依本次用户授权。

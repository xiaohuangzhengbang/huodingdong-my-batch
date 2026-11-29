# 货叮咚 ERP 四阶段批次工具

用同一个 Node.js CLI 管理四阶段批次。支持离线读取批次账本，通过已登录的 Chrome 检查真实页面，以及从检查点继续页面验收。

## AI 接手

交给其他 AI 时，提供要处理的批次或任务，并让它先读 [AGENTS.md](AGENTS.md)。

## 安装与使用

使用 Node.js 22.12 或更新版本。本地 Chrome 连接要求 Chrome 144 或更新版本。从仓库根目录执行以下命令。

```powershell
npm --prefix automation-runtime ci
npm --prefix automation-runtime test
npm --prefix automation-runtime run setup:chrome
```

- [固定流程和四阶段规则](固定流程.md)
- [安装、本地 Chrome、四阶段入口和续跑命令](automation-runtime/README.md#四阶段批次入口与本地验收)
- [执行器接口与回执约定](automation-runtime/FIXED-EXECUTOR.md)

首次部署时，把 [任务模板](任务模板.json) 复制为本地 `runs/shop-template/task.json`，填入 MY 店铺 ID、平台店铺 ID、批次数量 10 和选品规则。用该种子任务执行 `--chrome-local --chrome-session check` 接通本机已登录并安装采集插件的 Chrome，再把种子任务传给 `--init --from-task`。

真实任务、商品和店铺回执放在本地的 `runs/`。页面验收只检查登录后的页面与控件。业务提交使用已获授权的批次执行模式。

## Apple 芯片 Mac

初次安装 Node.js 24 LTS 的 Apple 芯片版本和 Chrome 144 或更新版本。用 Chrome 的默认运营配置安装货叮咚采集插件，登录拼多多和货叮咚，并在 `chrome://inspect/#remote-debugging` 开启本机调试。首次连接时在 Chrome 中点「允许」，之后三个入口共享本机 Chrome 会话。

从仓库根目录安装依赖并准备本机运营配置。

```sh
npm --prefix automation-runtime ci
npm --prefix automation-runtime run setup:chrome
mkdir -p runs/shop-template
cp -n 任务模板.json runs/shop-template/task.json
cp -n macOS/operator-settings.example.json runs/operator-settings.json
```

在种子任务填入固定 MY 店铺的 `scope.store_id`、`scope.platform_id`、`scope.requested_count`（10）和 `source_selection.pdd_queries`。同一店铺迁移时，可把原有货源去重清单填到 `diagnostic_pending_source_keys`。

`runs/operator-settings.json` 的 `clash_config` 指向本机 Clash/Mihomo 实际使用的配置。Mac 读取配置里的 `external-controller-unix`，Windows 沿用命名管道。脚本只查询本机运行中的控制器，拼多多和货叮咚按原规则核对国内直连。文件路径可含空格，设置里的相对路径以该 JSON 所在目录为准。

用 `git clone` 获取仓库可保留脚本的可执行权限。在访达打开仓库的 `macOS` 文件夹，双击对应入口。

| 入口 | 操作 |
| --- | --- |
| 开始新一批 | 按本机种子任务创建新的 10 件批次 |
| 继续上次 | 接续同一个批次的检查点和原 Chrome 会话，已完成时显示回执 |
| 查看结果 | 读本机回执、待核商品及活动 ID |

示例配置的 `mode` 为 `verify`，只验收四个已登录页面。完成后，只有在已授权本机按固定 MY 规则运行时，才将 `mode` 改为 `execute` 并在 `instruction` 写入授权原文或引用，再用「开始新一批」。上次是验收批次时，「继续上次」沿用该批次的验收模式。

上架阶段仍从本批目录读取审核好的 `content-copy.json`。采集、核价、包装证据和活动规则沿用 [四阶段执行说明](automation-runtime/README.md#四阶段执行和续跑)。

Windows 已完成店铺实跑验收。Apple 芯片 Mac 首装使用验收模式，确认本机直连、插件和 Chrome 授权后开始本地批次。Windows 批次的证据和检查点保存在原机器。

# 货叮咚 ERP 四阶段批次工具

在 Windows 上用同一个 Node.js CLI 管理四阶段批次。支持离线读取批次账本，通过已登录的 Chrome 检查真实页面，以及从检查点继续页面验收。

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

## 平台状态

Windows 已验证。Apple 芯片 Mac 接入还需适配 Clash/Mihomo 的 Unix socket 直连检查，并在该机验证 Chrome 授权、采集插件和断点续跑。Windows 批次的检查点引用本机证据路径，换机时从新的本地批次开始。

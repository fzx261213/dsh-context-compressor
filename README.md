# Token slip（dsh-token-slip）v0.1.1

DSH Go 手机原生插件。**一个包同时提供原生状态面板、自然语言设置和自造压缩引擎**，安装后 App「已安装」里只有一条 `Token slip`。

## 一个包，两个入口

- `dsh-token-slip`（主入口 `lib/index.js`）：DSH Go 原生桥，注册只读面板和发送前口令。
- `dsh-token-slip/engine`（子入口 `lib/engine.js`）：`TokenCompactorEngine`，在随包自带的 `token-slip` 预设的 compaction 组里加载；不需要安装 `dsh-flash-presets`。
- 两个入口共享同一份设置；引擎把真实测量写入 `$DSH_HOME/dsh-go/plugin-storage/_dsh-token-slip/engine-stats.json`。

`cordis.patch.yml` 包含顶层 insert 和独立的 `token-slip` 预设声明。该预设基于 `dsh-flash-presets@0.4.3` 的精简混合配置（MIT，LarryE135）改写，压缩器换成 Token slip，工具呈现使用 DSH 官方 PTC 注册表，不依赖 `dsh-flash-presets`。旧的独立 `dsh-token-compactor` 已合并进来并从 profile 移除。

## 面板

对话详情页「插件」页签或「全部功能」里打开，顶栏按键保持移除。面板没有滑块、确认框或可点按钮。

显示内容：

- 当前阈值与预剪起点（默认 25%，预剪 12.5%）
- 预计触发点、当前上下文占用
- 宿主自动压缩状态、当前压缩引擎
- 当前会话的引擎最近动作（预剪/摘要、前后 token、移除量和百分比）
- 全局累计移除量（估算值）
- 会话状态

App 支持 v2 的 `progress` 组件时，在顶部显示上下文占用进度条和阈值配色；不支持时自动退回纯文字/键值行。旧版“上次压缩回执”提示不再展示，底层回执字段保留兼容。

## 口令（整条消息严格匹配；夹在长句或问句里不触发）

- `把省流阈值调到 25%`（也接受 `把阈值调成 25%`、`请把省流阈值调到 25%`、全角 `％`）
- `开启省流` / `关闭省流`

命中后在发送前保存并提示，消息照常发送。阈值范围 10–95，越界只提示、不修改。发送前钩子需要 App 对插件授权一次；插件出错或超时一律放行消息。

## 压缩行为

- 继承官方 `BasicCompactionEngine`，自动开启压力压缩和上下文溢出恢复。
- 压力达到阈值一半（默认 12.5%）时，每个 pre-step 尝试一次工具结果预剪：只裁超预算的工具结果，不调用模型，也不改普通消息。
- 压力达到阈值（默认 25%）时交给 Basic 做摘要，保留 20K token；默认值沿用此前配置。
- 有活跃压缩锁时跳过预剪；关闭省流后不再执行压力触发和预剪，上下文溢出仍由 Basic 的恢复路径处理。
- 不新增模型工具、不改系统提示。

## 统计口径与 35% 目标

- `engine-stats.json` 只保存数字、时间和会话 ID，不保存摘要正文。
- 预剪：记录 `tokenMeter` 在预剪前后的读数差和修剪工具结果数。
- 摘要：记录早剪之后、摘要前后的读数差和折叠事件数。
- 这些数字是**会话表面 token 的减少量**，不等于账单净省：摘要调用本身也会消耗模型 token，网络/缓存计费也另算。真实净省要看受控 A/B 或一段时间的使用数据。
- **目前没有真实 A/B 验收；35% 是之前设定的目标，不是已证实承诺。**

## 图标

- `icon.png`：512×512，淡粉 `#F9E0F3` 底、深梅 `#552E4D` 的 T，和 DSH Go 的字母头像参考封面同一配色。
- `package.json` 顶层 `icon` 指向 `icon.png`，供 DSH 插件管理器和 DSH Go 插件列表显示；`dshGo.icon` 的 `bolt` 仍用于原生插槽的小图标。

## 安装 / 卸载

本机已安装版本：

```sh
dsh plugin --profile web add /root/.dsh/dsh-go/plugins/dsh-token-slip
dsh plugin --profile web remove dsh-token-slip
```

换一台手机或发给别人时，用下载包：

```sh
tar -xzf dsh-token-slip-0.1.1.tar.gz
dsh plugin --profile web add "$PWD/dsh-token-slip"
```

安装后请在 DSH 的预设列表里选择「Token slip 精简（v3.5）」；只有选中该预设的新会话才会加载自动预剪和摘要引擎。面板与阈值口令不需要切换预设也能用。不需要安装 `dsh-flash-presets`；它自带的精简预设可以继续保留，但 Token slip 的引擎不会覆盖它。

清单改了会自动重读；`lib/` 代码改了需要在 App 的「引擎」页重启引擎。装的是目录链接，插件目录不能删。

## 备份 / 回滚

- 合并前备份：`/sdcard/Download/DSH-Go/backups/2026-12-27/merge-token-slip/`，包含旧 `dsh-token-slip`、旧 `dsh-token-compactor`、profile 三个文件和合并前 dump。
- 更早备份：`/sdcard/Download/DSH-Go/backups/2026-12-27/dsh-before-token-compactor/`。
- 回滚到旧双插件时，恢复两个插件目录和 `profile-before/` 下的 `package.json`、`cordis.patch.yml`、`pnpm-lock.yaml`，再重装旧 `dsh-token-slip` 与 `dsh-token-compactor`。
- 已完成压缩是持久化事务，没有撤销接口；原始消息仍在会话日志中。

## 许可

MIT

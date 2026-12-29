# DSH 上下文压缩（dsh-context-compressor）v0.1.3

DSH Go 手机原生插件，同时支持普通 DSH Web / 桌面端。**不需要选择专用预设**：安装并启用后，Host 层的工具结果压缩、PTC 输出折叠、前缀缓存稳定器和提前压缩对所有会话生效。Web 核心不依赖 `dshGo` 服务；有 DSH Go 时额外提供原生面板和发送前口令，没有时普通 DSH Web / 桌面端仍可使用设置与统计页。

## 给 Agent 的仓库直装

把仓库链接交给 agent 即可：

**https://github.com/fzx261213/dsh-context-compressor**

可以直接复制这段：

> 请从这个仓库安装并启用 DSH 上下文压缩插件：https://github.com/fzx261213/dsh-context-compressor

标准 GitHub 环境：

```sh
dsh plugin --profile web add github:fzx261213/dsh-context-compressor
```

如果 `github.com` 或 git 访问超时（本机手机网络实测 `github.com` 超时、`codeload.github.com` 可用），改用仓库 tarball：

```sh
dsh plugin --profile web add 'https://codeload.github.com/fzx261213/dsh-context-compressor/tar.gz/refs/heads/main'
```

- 安装后检查：`dsh plugin --profile web list --depth 0` 应出现 `dsh-context-compressor@0.1.3`。
- `dsh plugin add` 会把包写入 profile 依赖和 `dsh.profile.bundles`；重启引擎或刷新 DSH Web 页面后使用。若你的 DSH 版本没有自动出现在启用列表，在插件管理中启用 `dsh-context-compressor` bundle（Agent 可调用 `plugin_manager` → `set_bundle`，`enabled: true`）。返回 `application: applied` 即已生效；若提示需要重启，按提示重启引擎。
- 更新：重新执行上面的安装命令；若版本没有前进，先执行 `dsh plugin --profile web remove dsh-context-compressor`，再重新安装。
- 卸载：`dsh plugin --profile web remove dsh-context-compressor`。

### 本机目录 / 离线安装

```sh
# 本机插件目录
dsh plugin --profile web add ./dsh-context-compressor

# v0.1.3 分发包（npm pack 生成的目录名为 package）
tar -xzf dsh-context-compressor-0.1.3.tgz
dsh plugin --profile web add "$PWD/package"
```

- 安装后不需要在对话模式里选择「DSH 上下文压缩」；现有的 standard、PTC、flash-lean 等预设照常使用。
- 普通 DSH Web / 桌面端不需要安装或启用 DSH Go。插件检测到 `webServer` 时注册设置 API，`dsh.client` 则提供设置页；两条路径都不要求 `dshGo` 服务存在。
- DSH Go 用户可以在 App 的插件管理里启用同一个包：有 `dshGo` 桥时保留原生面板和发送前口令；没有桥时只使用 Host 核心与 Web 设置。
- `lib/` 代码更新后需要重启 Host 引擎；`client.js` 更新后还需要刷新 DSH Web 页面，让模块加载器重新读取客户端模块。
- Host 压缩继续使用官方 `@deepseek-ai/dsh-compaction-basic`；不安装 `dsh-flash-presets` 也能单独工作。当前目标运行版本为 DSH 0.3.0-rc.2。

## 一个包，Host 全局生效

`cordis.patch.yml` 只声明 Host 级行，不再声明 `preset-token-slip`：

| 行 | 作用 |
|---|---|
| `dsh-context-compressor` | Host 核心；按宿主能力可选注册 DSH Go 原生面板/口令和 Web 设置 API，Client manifest 提供 Web 设置分区 |
| `token-slip-prompt-cache` | 前缀缓存稳定器，Host 级 |
| `token-slip-tool-output` | R1 工具结果准入压缩，Host 级 |
| `token-slip-ptc-slim` | R2 PTC `ToolOutputMap` 折叠，Host 级 |
| `tool-skill` 覆盖 | `catalogDescriptionMaxLength: 60` |

旧的 `./engine`（`TokenCompactorEngine`）入口仍保留在包内，供旧自定义预设兼容；**当前 bundle 不再加载它**。压缩由官方 Basic 引擎和提前压缩视图完成。

## Web 设置与共享存储

普通 DSH Web / 桌面端在「设置 → DSH 上下文压缩」中管理插件：

- 启用或停用提前与空闲自动压缩；该开关不改变宿主自身的自动压缩，也不改变 Host 层工具输出压缩和 PTC 折叠的配置。
- 设置提前压缩阈值（10–95，默认 15），或恢复默认值。阈值只决定插件何时尝试提前触发；调高不会推迟宿主原有的自动压缩。
- 查看累计减少 tokens、摘要次数、工具输出预剪次数，以及最近动作和时间。
- 手动压缩当前会话仍使用 DSH 自带的 `/compact` 命令。

设置和 DSH Go 原生面板共享同一份存储：

`$DSH_HOME/dsh-go/plugin-storage/_dsh-context-compressor/global.json`

具体是其中 `entries.settings` 的 `{ enabled, threshold, hintSeen }`。有 `dshGo` 桥时，写入走 `ctx.dshGo.storage`；普通 Web 没有 `dshGo` 时，直接原子写入同一个文件并保留 `v`、`pkg` 和其他 entries。统计来自同目录的 `engine-stats.json`。

Web API 为 `GET/POST /api/dsh-context-compressor`，由宿主认证保护，响应不缓存。GET 返回设置、公开统计和阈值范围；POST 只接受 JSON，支持 `setThreshold`、`setEnabled`、`resetThreshold`。公开统计不包含 `sessions` 或 `sessionId`。

## DSH Go 原生面板与口令

对话详情页「插件」页签或「全部功能」里打开。面板显示：

- 当前摘要阈值（默认 **15%**）、预计触发点和当前上下文占用
- 宿主自动压缩状态；当插件阈值更早时，会标注“插件提前至 15%”
- 当前压缩引擎（官方 Basic）
- 当前会话的最近摘要动作、前后 token 和净移除量
- 全局累计移除量与会话状态

阈值口令需要 App 授权发送前钩子；插件出错时不阻塞消息，消息照常发送。口令只匹配整条消息：

- `把省流阈值调到 15%`（也接受 `把阈值调成 15%`、`请把省流阈值调到 15%`、全角 `％`）
- `开启省流` / `关闭省流`

阈值范围 10–95；越界只提示、不修改。夹在长句或问句里不会触发。

## 压缩行为

### 提前压缩

- 在 `agent/pre-step` 里以 `prepend` 监听，调用官方 `BasicCompactionEngine.compactIfNeeded(agent, "pressure", signal)`。
- 通过 `Object.create` 创建一个继承视图来冻结覆盖 `thresholdRatio`，不改官方引擎的冻结配置；会话锁、摘要器、TokenMeter 和持久化仍由官方引擎负责。
- 默认阈值 15%。当插件阈值比宿主自动压缩更早时，先于下一步模型请求触发；宿主原本的自动压缩仍然保留。
- 普通 DSH Web / 桌面端没有 DSH Go 的 `turn.completed` 事件；插件在 Host 的 `session/event` 收到 `turn/end` 时执行同样的回合结束重置和空闲自动压缩调度。
- 跳过：插件未启用、会话暂停、当前有压缩在跑或已被抑制、模型路由切换、显式路由策略自带 `thresholdRatio/retainTokens/retainRatio`、存在活跃压缩锁的会话。
- 如果官方配置没有显式 `retainTokens`、而是用 `retainRatio`，且算出的尾保留超过 **20,000 tokens**，提前视图把尾保留封顶为 20k（Flash lean 本来就用 20k，标准默认 16% 会被收紧）。显式 `retainTokens` 和显式模型策略保持原样。
- 目标压力配置错误会被记住并在同一路由上跳过；其他压缩错误由 pre-step 捕获，不打断对话。

### R1 / R2 / 前缀缓存

- R1 在所有工具执行后的准入点做确定性压缩：JSON 去空白/表格化、重复结果折叠、超预算时用整行字典引用；默认不启用头尾有损截断，唯一行（包括中段答案行）保留。显式开启有损模式时会先经宿主 spill 保存原文。
- R1 默认预算 1600 token、保留率 0.8、按上下文压力自适应，跳过 `read`、`read_image`、`skill`、`ask_user_question`、子代理和 workflow 结果。
- R2 只把 `tools:sdk` 里的 `interface ToolOutputMap` 折成基于 `ToolArgsMap` 的 `unknown` 映射；参数类型、工具名和 `tools` 声明不变。标准原生工具的提示里没有这个映射，因此 R2 在标准基线上是 0 变更。
- 前缀缓存稳定器沿用此前移植实现；离线 harness 没有建模网络缓存命中或计费。

## 统计口径

`$DSH_HOME/dsh-go/plugin-storage/_dsh-context-compressor/engine-stats.json` 保存计数、时间、动作类型、最近动作和最多 64 个会话 ID，不保存摘要正文。Web API 经 `readPublicEngineStats` 只返回 `totals` 和 `last` 的公开字段，剥离 `sessions` 与 `sessionId`。

提前压缩的真实摘要会在 `compactRegion` 真正执行时用官方 TokenMeter 在前后各测一次，写入摘要次数与净移除量；没有压缩的步骤不会额外计量。R1/R2 的计数不在这个文件里。

这些是**会话表面 token 的减少量**，不等于账单净省：摘要调用、缓存价格、网络计费都不在其中。真实账单和真实模型质量需要 provider usage A/B。

## 离线实测（不是 provider 账单）

测量使用 `/root/workspace/token-slip-bench` 的 100 个固定场景、真实 DSH Session/TokenMeter/Basic 引擎/R1/R2 快照，以及确定性的本地假 LLM。假摘要会保留答案标记，因此成功率偏乐观；没有网络请求，没有 provider-reported usage。以下均为**估算 token 总量**。

| 基线 | 最终配置 | 基线 tokens | 最终 tokens | 节省 | 成功 | 严格胜出 |
|---|---|---:|---:|---:|---:|---:|
| Flash lean（25% 阈值、20k 尾保留） | R1+R2+15% 提前压缩 | 139,037,060 | 103,330,888 | **25.68%** | 100/100 | 100/100 |
| 标准（80% 阈值、16% 尾保留、90 个原生工具） | R1+R2+15% 提前压缩、隐式尾保留封顶 20k | 183,288,128 | 100,800,095 | **45.00%** | 100/100 | 88/100 |

标准基线补充：

- R1 单独为主臂时为 163,474,443 tokens（−10.81%，100/100 成功）。
- 不封顶 20k 尾保留、只用 15% 阈值时为 136,602,013 tokens（−25.47%，100/100 成功）。
- 不声称达到 50%：同一标准 harness 的最终结果是 45.00%。这个数字高于竞品公开参考 −42.5%，但对方是 294 次历史 DSH-Bench 截面、题目/版本/模型口径不同，**不能当作同套横比或产品优越证明**。公开材料中也没有对方的逐题原始日志。
- Flash 的 25.68% 是“在 Flash lean 之上再省”，不是相对标准的总节省。
- 两个基线都使用相同的 100 个合成场景定义；标准 fixture 取自真实 `standard` 会话 `session-bf4e2635-eaa9-4393-b730-1173e4aca070`，系统提示、8 条技能目录、3 条固定上下文和 90 个原生工具均来自该日志。harness 和原始结果文件不随插件包分发。

## 许可与来源

MIT。R1 核心改写自 `dsh-token-thrift`（MIT，AKAPatience）；R2 移植自 `@chsw/dsh-lazy-tools` 的 `ptc-slim`（MIT，Chsw-CC）；前缀缓存稳定器移植自 `dsh-flash-presets`（MIT，LarryE135）；压缩引擎使用官方 `@deepseek-ai/dsh-compaction-basic`。完整声明见 `THIRD_PARTY_NOTICES.md`。

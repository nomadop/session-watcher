# @nomadop/session-watcher-dsh

中文 | [English](README.en.md)

> 非官方社区插件，独立于 DeepSeek 维护，未经 DeepSeek 审核或认可。

在 DeepSeek Harness（DSH）里运行 [Session Watcher](https://github.com/nomadop/session-watcher)，为长程会话值守：当继续携带上下文比重建它更贵时，会话自己交接，清空上下文，在同一个会话里接着做同一个任务。历史留在会话日志里，agent 可以读回。它不在原地改写上下文。

## 安装

```bash
dsh plugin --profile web add @nomadop/session-watcher-dsh
```

`dsh web` 启动的是 `web` profile；请把插件加到你实际运行的 profile。需要 DSH 0.3.0-rc.1 或更高版本。

装好后，在 设置 → Session Watcher → 提醒与交接 里打开 **自动交接** 并保存。它默认关闭，因为每次判定都要额外调用一次模型；打开之后，收到提醒的会话自己判断是否交接并接着做下去。不打开时，插件观测，并在你下命令时交接。

本包自带 `sw_event_read` 工具，把调用方所在目录下某个会话的一个事件中的消息、工具调用与工具结果按原文读回；无需另外挂载。原始事件记录仍由 DSH 可选的原生 `session_event_read` 读取。

可选的 pi-ai 适配器入口 `@nomadop/session-watcher-dsh/pi-ai` 为 provider 的 prompt cache 标记最后一个 inner compaction carrier 的末尾，只有 profile 用它替换 Harness 的 `llm-pi-ai` 插件时才生效。挂载方式、设置页里的开关、官方 bundle 及其更新顺序见 [DSH 插件文档](https://nomadop.github.io/session-watcher/docs/dsh/)的「Marking the last carrier for the provider's cache」一节。

## 自动交接

**自动交接** 默认关闭，在 设置 → Session Watcher → 提醒与交接 里打开并保存。开启后，会话在下一个可检查的工作步骤上，对仍待处理的最新一条钱包提醒额外调用一次模型，判断是否交接；若交接，它替换旧上下文，在同一会话继续工作，不需要你输入命令。「定期校准测量」默认开启，会额外调用模型，可在同一页关掉；自动交接开启期间它保持开启。判定、交接和失败时的处置见 [DSH 插件文档](https://nomadop.github.io/session-watcher/docs/dsh/#automatic-handoff)。

![SW事件标签页：左侧是提醒、交接判定和交接，右侧是当前分段持有的文件](assets/monitor-handoff.webp)

这是一个开启了自动交接的会话。分段 #1 的提醒之后，交接判定的结论是进行交接，会话带着各档位保留的文件进入分段 #2；分段 #2 的下一次提醒之后，判定的结论是继续会话。右侧是当前分段持有的文件，每个文件标着它的档位和已归因的行。

## 交接并继续

1. 让 agent 使用 `sw-handoff` skill。它写好摘要和下一个任务，并返回一个 token；保留哪些文件和 skill 由当前档位决定，默认由定期校准打分。
2. 在 Web 输入框里输入 `/sw-continue`。它原地清空会话，并加载本会话准备的最新一份交接。
3. agent 直接从下一步继续，除非任务还留着一个待回答的问题。保留的文件按磁盘上的当前内容读取；摘要、最近的 lineage 标题和最新历史的笔记随交接一起回来。

![用 sw-handoff 准备交接，再用 /sw-continue 接着做任务](assets/handoff-loop.gif)

`/sw-load [token]` 则把交接加载进输入它的会话，不清空会话，并等你确认后再恢复工作。

清空不会丢掉历史。每一轮都留有记录，agent 可以按需翻页、搜索和查阅更早的会话。

![轮换：哪些内容跨重启带走，哪些留在 lineage 里](assets/lineage.png)

## 思路

会话的每次调用都要为它携带的上下文付租金，重启时则一次性付重建费。位置 `u` 说明哪种更便宜：甜点左侧重建费占主导，右侧租金占主导。账单溢价 `br` 衡量账单比在理想时机重启时高出多少，状态灯把它分成四个区（「渐深」和「偏深」只出现在甜点右侧），租金每累积到一定量，提醒时钟就走完一圈。

![Session Watcher 的模型：账单、位置曲线与读数](assets/model.png)

这条曲线是示意图，不是测量结果。想不安装就看到真实曲线，可以打开[在线演示](https://nomadop.github.io/session-watcher/demo)：它在独立 dashboard 上回放一个匿名会话，是 dashboard 回放，不是 DSH 界面。

为什么只给账单护栏、不报节省倍数，见[主 README](https://github.com/nomadop/session-watcher/blob/main/README.zh.md)。

## 输入框 dock

![在运行中的会话上打开的输入框 dock 弹层](assets/dock-popover.png)

输入框下方的小胶囊是 **dock**：一盏状态灯、账单溢价和提醒时钟。它的弹层把会话标在位置轨道上，并把上下文存量拆成重建基线和工作上下文。

## SW Meter 标签页

![会话中的 SW Meter 标签页](assets/sw-meter-tab.png)

对话视图里的 **SW Meter** 标签页（中文界面为「SW仪表」）显示位置图及其结论、携带租金柱、用量历史和上下文分桶。在分桶面板里给文件和 skill 选档，可以预览会话的位置；点击 **Apply** 才应用新档位。

## SW事件标签页

对话视图的「SW事件」（SW Events）按发生顺序列出提醒、交接判定、交接、压缩和资源校准。筛选和步号规则见 [SW Events 文档](https://nomadop.github.io/session-watcher/docs/dsh/#sw-events)。

## 会话内压缩

会话内压缩是实验功能。在 设置 → Session Watcher → 压缩（实验功能） 打开 **显示压缩选项** 并保存之后，新建会话的选项里会出现 **开启压缩** 开关；它按会话选择，只能在第一轮开始前决定。开启后，未封存的工作积累到足够的已完成步骤，Session Watcher 才在主步骤之前估算封存能省下多少，由压缩策略决定是否封存：已完成的工作段换成一条摘要，被替换的原始记录仍留在会话日志里，agent 可以用 `sw_event_read` 按事件读回原文。自动交接不依赖它。

![展开的一次压缩：每一步一行，左边是这一步来源的预览，右边是摘要对它的记录](assets/monitor-log.webp)

展开一次压缩，看到的是它的摘要：每一步一行，左边是这一步来源的预览，右边是摘要对它的记录。右侧的 **上下文** 页对比实际的上下文量与未压缩的估算，列出结算成本的构成，以及模型读回的内容：事件、被剪掉的文件行或技能。

![分段的压缩结算：回本页的盈亏分解与累计盈亏曲线](assets/monitor-settlement.webp)

**回本** 页把每个分段里压缩的节省和成本记在一起，召回也计价：纯召回请求单独计作成本，召回结果的驻留从节省里冲减。图中分段 #1 的结算以亏损收尾，分段 #2 的累计盈亏先落到零线以下，之后回本。单位是读价 token，按本会话的缓存写读价比折算，不是账单。

## 语法轮廓

按 R、S、B 档估算的文件按语法结构填充，这需要对应语言的语法，而插件本身不带语法。它们以可选 bundle 提供，JavaScript 与 JSX、TypeScript 与 TSX、Python 各一个；在 设置 → Session Watcher → 语法轮廓 里，经 owner 确认后按精确版本安装，并可开关。运行中的主机尚无某种语言的已验证语法（需其 bundle 已安装、开启并通过检查，仅保存了开关不算）时，R、S、B 从会话持有的该文件各行中按行序、从其中第一行取；你选的档位保持不变，Markdown 仍按标题分章节。升级也不会替你安装任何东西。涉及的包、该行显示的内容和语法文件未通过检查时的处理见 [DSH 插件文档](https://nomadop.github.io/session-watcher/docs/dsh/#syntax-outlines)。

## 数据与限制

- 插件读取它所加载进的 DSH 主机的会话事件日志，以及日志里提到的文件。它把状态写在 `~/.session-watcher` 下，与 Claude Code 插件共用；准备中的交接还会把它的轮次笔记作为工作文件放在系统临时目录。插件不上传任何内容，也没有遥测；agent 发给模型 provider 的内容是主机的常规流量，包括交接文本。
- dock 只观测。标签页可以应用资源档位和保存价格覆盖项；价格覆盖项会让主机上所有运行该模型的会话按新价格重新计价。两项操作都不改动对话本身。`/sw-continue` 和 `/sw-load` 会改动会话，且都只在 agent 空闲时运行。本会话没有准备交接，或其最新交接早于最近一次上下文重置时，`/sw-continue` 不会改动会话。
- 交接摘要由 agent 撰写，可能有遗漏。`/sw-load` 会等你确认它加载的状态；`/sw-continue` 不等确认就从下一步继续，所以请先读摘要。
- 标签页和 dock 支持 `dsh web`，DSH Desktop 外壳未经验证。命令只能在 Web 输入框里使用，不支持 ACP、headless 运行或 SDK。
- 读数刻画的是 prompt cache 下上下文的成本，不是对任务质量的评判，也不承诺节省费用。

## 链接

- [DSH 插件文档](https://nomadop.github.io/session-watcher/docs/dsh/)（英文）：插件该加到哪个 profile、标签页和 dock 显示什么，以及在两种主机之间往来的交接。
- [Guarantees](https://nomadop.github.io/session-watcher/docs/guarantees/)（英文）：各工具以及每种主机支持什么。
- [论文](https://doi.org/10.5281/zenodo.21236704)：*Context Is Inventory: A Rent-or-Buy Model for Prompt-Cached LLM Sessions*。
- [源码与 issue](https://github.com/nomadop/session-watcher)。

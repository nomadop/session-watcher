<div align="center">

# Session Watcher

**上下文是库存。**

为长程 agent 会话值守：到点交接，从不改写。<br>
支持 DeepSeek Harness 与 Claude Code。

</div>

<p align="center">
  <a href="https://doi.org/10.5281/zenodo.21236704"><img src="https://zenodo.org/badge/DOI/10.5281/zenodo.21236704.svg" alt="DOI"></a>
  <a href="LICENSE"><img src="https://img.shields.io/badge/License-MIT-yellow.svg" alt="License: MIT"></a>
</p>

<p align="center">
  <a href="https://nomadop.github.io/session-watcher/demo"><strong>在线演示</strong></a> ·
  <a href="https://nomadop.github.io/session-watcher/docs/">文档（英文）</a> ·
  <a href="https://doi.org/10.5281/zenodo.21236704">论文</a> ·
  <a href="llms.txt">llms.txt</a> ·
  <a href="README.md">English</a>
</p>

---

> 模型的下一步取决于它眼前有什么：所处的状态，和手里的证据。所以不论从长会话里拿走什么，会话都应该落在一个它本来就能到达的状态上，就像只是少读了一些。

长程编码 agent 会话面对一对死局：放任不管，每次调用都要把整个上下文再租一遍，prompt cache 租金越滚越大；原地压缩，摘要顶替了证据，模型开始对着转述而不是文件和日志干活。

Session Watcher 走的是第三条路。当继续携带上下文比重建它更贵时，会话自己交接，在干净的新上下文里接着做同一个任务，只带上下一步要用的文件和 skill。交接不会从会话日志里删掉任何东西：更早的轮次留在原址可查，已敲定的事项记入项目级主题目录，agent 按需翻阅、定位、精确检索。

交接链经得起长距离——在真实工作里可以连续跑上几十跳、跨越数周。何时交接来自把 prompt cache 当作库存来建模的成本模型，而不是窗口阈值；推导见[论文](https://doi.org/10.5281/zenodo.21236704)，并在上千份真实会话记录上做了测量。

<img src="dsh/assets/monitor-handoff.webp" alt="DSH 会话的 SW事件标签页：左侧是提醒、交接判定和交接，右侧是当前分段持有的文件" width="820">

这是一个开启了自动交接的 DSH 会话的事件日志。分段 #1 的提醒之后，交接判定的结论是进行交接，会话带着各档位保留的文件进入分段 #2；分段 #2 的下一次提醒之后，判定的结论是继续会话。右侧是当前分段持有的文件，每个文件标着它的档位和已归因的行。

## 快速开始

### DeepSeek Harness (DSH)

需要 DSH ≥ 0.3.0-rc.1。

```bash
dsh plugin --profile web add @nomadop/session-watcher-dsh
```

装好后在 设置 → Session Watcher → 提醒与交接 里打开 **自动交接**。其余内容见 [DSH README](dsh/README.md)：该加到哪个 profile、各个界面和限制。

### Claude Code

需要 Claude Code ≥ 2.1.336 与 Node.js ≥ 22.16。

```bash
claude plugin marketplace add nomadop/session-watcher
claude plugin install session-watcher@session-watcher
```

重启 Claude Code 后状态栏与工具即可用：用 `/sw-handoff` 和 `/sw-continue`（或 `/sw-load`）按命令交接，或在终端里通过 `/config session-watcher.autoHandoff=true` 打开 **Automatic handoff**。界面、命令和仅限终端使用的限制见 [Claude Code README](claude-code/README.md)。

> **默认的额外模型调用：** **自动交接**默认关闭，由你主动打开，因为每次判定都要额外调用一次模型。**定期校准测量**（`Calibrate measurement periodically`）在两个插件中都默认开启，用来按当前任务自动校准交接保留哪些文件，省去手动打分；它会定期发出额外的模型调用，不需要时可在设置页（DSH）或 `/config`（Claude Code）中关闭（自动交接开启期间保持开启）。

| 宿主 | 观测 | 按命令交接 | 自动交接 | 会话内压缩 |
|------|------|-----------|---------|-----------|
| [DeepSeek Harness](dsh/README.md) | ✅ | ✅ | ✅ | 实验功能 |
| [Claude Code](claude-code/README.md) | ✅ | ✅ | ✅ | — |
| pi | 下一个 | | | |

会话内压缩需要宿主开放原地替换活跃上下文的接口，目前仅在 DSH 上作为实验功能提供，下一个支持的是 pi。DSH 与 Claude Code 共用 `~/.session-watcher`，交接包可以在两个宿主之间互通。

## 它从不做什么

它从不在证据原来的位置放一份转述。

交接之后留下的东西，不顶替被拿走的东西。已封存工作的摘要是一份流水账，记的是发生过什么；交接单是一份索引，记的是东西在哪。证据留在原址，读回什么由模型决定：文件按磁盘上的当前内容读，更早的对话从会话日志里读。

| 做法 | 什么顶替了证据 |
|------|----------------|
| 摘要式压缩 | 一份摘要，代替被它替换的轮次来读 |
| 裁剪 | 工具输出原处的一个占位或指针 |
| Session Watcher | 没有。流水账和索引说明证据在哪，模型从那里读回 |

### 模型为什么会自己读回

上面的一切都押在一件事上：模型会不经提醒，自己去读它需要的东西。凡是从上下文里拿走东西的工具，都在押这一注。差别在于它把什么留在模型眼前。

顶替证据的摘要告诉模型「你已经知道了」，于是没有什么可找的。流水账和索引说的正相反：这件事发生过，它在那里，而你还没读。缺口就摆在纸面上，模型看得见的缺口，它才有可能选择去补。

读回也不是什么特殊动作。文件用模型一向读文件的工具从磁盘读；更早的轮次按地址从日志读，就像按路径读文件。没有什么记忆可供查询，只有更多可读的东西。

它也确实会自己读回，而且是在工作中途，不是交接之后的例行公事；开启会话内压缩时，DSH 的监视页会把它读回的内容列为[召回目标](dsh/README.md#会话内压缩)。它做不到的，是去找没有任何东西指向的内容。因此每次交接都会把本段敲定的事项注册进项目级主题目录（`history_topics`），配合精确日志搜索（`history_grep`）、模糊线索定位（`history_locate`）和按序读笔记（`history_notes`），让模型不背着旧记录也能找回更早会话定下的结论。

## 为什么不报节省倍数

没人管的长会话，多付的钱没有上限：每次调用都要把整个上下文再租一遍，而且租金越来越高。在该重启的时机附近则相反：成本曲线是平的，踩准那一刻值不了多少。

所以节省倍数量的是基线被放任失血了多久，不是工具本身。只要让基线会话漂得够久，任何工具都能报出任意大的倍数。而即使在最优时机，时机能撬动的也只是账单的 41.4%。

因此 Session Watcher 只承诺一道账单护栏：它盯着这条尾巴，开启自动交接后，会话会在租金失控之前重启。下一节是背后的模型。

## 它怎么知道何时

上下文是货架上的库存。每次调用都为会话携带的东西付租金；重启则一次性付重建费。所以问题从来不是「窗口满了没有」，而是「这些上下文还值不值得继续带着」。

<img src="dsh/assets/model.png" alt="模型：账单、位置曲线与读数" width="820">

这个模型是库存论里的经济订货批量，映射到 prompt cache 上。重启得早，重建费摊在太少的调用上；重启得晚，租金越堆越高。两者之间有一个甜点，长期每次调用的成本在那里最低，会话的位置说明它在甜点的哪一侧。

提醒是 ski-rental 式的：它按会话实际累积的租金走，不需要预测任务还要跑多久。

完整推导和测量见 [*Context Is Inventory: A Rent-or-Buy Model for Prompt-Cached LLM Sessions*](https://doi.org/10.5281/zenodo.21236704)。[在线演示](https://nomadop.github.io/session-watcher/demo)用这套测量回放一个匿名会话，无需安装。

<details>
<summary>界面上的读数（各项完整定义见 Concepts 页）</summary>

各项完整定义见 [Concepts 页](https://nomadop.github.io/session-watcher/docs/concepts/)。

| 读数 | 含义 |
|------|------|
| `L` | 会话携带的上下文存量，每次调用按缓存读价为它付租金。 |
| `B` | 重建基线：重启后必须重新读入的部分，按缓存写价一次性支付。 |
| `g` | 已归因资源解释不了的、平滑后的每次调用增长。 |
| `u` | 在重启间隔上的位置。`u = 1` 是甜点，长期每次调用成本最低：左侧重建费更重，右侧租金更重。 |
| `pp = (u − 1)² / (2u)` | 该位置上的时机溢价。 |
| `mf` | 账单里时机能撬动的份额。 |
| `br = mf × pp` | 账单溢价：账单比理想重启时机高出多少。状态灯读的是它。 |

</details>

## 用多少由你定

1. **自动交接。** 由它决定何时交接，会话自己接着跑。默认关闭，由你打开。
2. **按命令交接。** 由你决定何时交接；它带上下一个任务要用的东西。
3. **观测。** 一盏状态灯、账单溢价和提醒时钟，适合想看读数、自己判断的时候。
4. **会话内压缩。** 可选：在会话内封存已完成的工作，让每一段走得更远。被封存替换的原始记录留在会话日志里，可以按事件读回。目前在 DSH 上为实验功能，默认关闭，由你打开。

上面的表格列出各宿主支持哪些；截图和限制见各宿主的 README。

新增宿主的方式是在 `lib/harness/<agent>/` 下为它写一个 harness；现有的是 [`lib/harness/claude-code/`](lib/harness/claude-code/) 和 [`lib/harness/dsh/`](lib/harness/dsh/)，harness 要遵守的规则见 [CONTRIBUTING](CONTRIBUTING.md)。欢迎 PR。

## 接下来

- pi 作为下一个宿主。
- 摘要只是流水账，交接单只是索引。
- 每一层都能单独使用，会话内压缩脱离实验开关之后也一样。

## 隐私

- 没有远程遥测。
- 测量在本地读取会话记录和其中提到的文件，用来把工具输出归因到行。
- 交接内容和保留的文件文本随宿主平常的模型请求发送。你打开的功能可能发出额外的模型请求。
- 本地的聚合用量和交接记录存放在 `~/.session-watcher` 下。
- 遥测里不存任何会话正文或文件内容。
- 每次工具调用的文件归因随会话保存，内容是路径、行号、字符数和每行的哈希，以及发起调用的工具或命令的名称（shell 命令还包括其主要参数），不含文件内容。
- 删除 `~/.session-watcher` 会清除全部本地状态；例外是 DSH 会话已准备但尚未成功提交的 Turn Notes，它们在系统临时目录下。

## 引用

```bibtex
@unpublished{cheng2026context,
  author = {Longju Cheng},
  title  = {Context Is Inventory: A Rent-or-Buy Model for Prompt-Cached LLM Sessions},
  year   = 2026,
  doi    = {10.5281/zenodo.21236704},
  url    = {https://doi.org/10.5281/zenodo.21236704},
  note   = {Preprint}
}
```

## 许可

MIT

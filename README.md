# MiMo 风格记忆 · dsh-mimo-memory

面向 DeepSeek Harness 的独立长期记忆插件，仿照 [XiaomiMiMo/MiMo-Code](https://github.com/XiaomiMiMo/MiMo-Code) 的记忆架构：Markdown 分层记忆、SQLite FTS5/BM25 跨会话检索、MiMo 11 节会话检查点、上下文带回、Dream 记忆整合和 Distill 工作流提炼。

本插件只使用独立的记忆目录，默认在 `~/.dsh/mimo-memory`，首次使用为空库；可用配置 `root` 或环境变量 `DSH_MIMO_MEMORY_DIR` 指定别处。

## 功能

| 能力 | 用法 | 说明 |
| --- | --- | --- |
| 永久记忆 | `memory` 工具 | `search` / `read` / `write` / `delete`；直接读写独立记忆库中的 Markdown，删除前保留备份 |
| 语义分层 | `global/MEMORY.md`、`projects/<id>/MEMORY.md`、`sessions/<sid>/checkpoint.md`、`notes.md`、`tasks/<id>/progress.md` | `projects/<id>` 的 id 是工作区绝对路径 SHA-256 的前 12 位，与 MiMo-Code 一致 |
| 全文检索 | `memory(operation="search")`、`/mimo-memory search <词>` | SQLite FTS5 + BM25；沿用 MiMo 的 Han 单字隔离与 OR phrase 查询；保留相对分数下限 0.15；支持 scope/scopeId/type 过滤 |
| 会话检查点 | 自动；`mimo_memory_checkpoint` 或 `/mimo-memory checkpoint` | 独立的辅助模型调用生成 MiMo 风格 11 节 `checkpoint.md`；先校验后原子写入，旧文件备份在 `backups/checkpoints` |
| 项目记忆整理 | Dream 自动（默认关）；`mimo_memory_dream`、`/dream`、`/mimo-memory dream` | 通过 DSH `sessionQuery` 读取当前工作区窗口期真实会话（含截断后的普通工具结果），并参考只读全局记忆，用模型从原始证据整合项目 `MEMORY.md`；先用 `--dry-run` 预览 |
| 工作流提炼 | `mimo_memory_distill`、`/distill`、`/mimo-memory distill` | 从窗口期会话提炼重复工作流；报告写入 `.dsh-mimo/distill/`，新技能写入 DSH 原生 `<workspace>/.dsh/skills/<name>/SKILL.md`，不覆盖同名技能 |
| 自动上下文 | `agent/pre-step` 带回快照 | 新建/继续会话时按优先级和分节预算注入检查点、项目/全局记忆、笔记与当前会话任务进度；默认 10000 tokens，逐字未变不重复注入 |

### 记忆工作方式

- 只有新事实、决定、偏好、可复用经验或重要项目状态值得长期保存；不要把推测写成事实，不要保存密钥、令牌、密码或完整凭据。
- 先检索已有记忆再保存；优先更新/合并而不是堆积重复条目。
- 项目工作写 `projects`，跨项目偏好写 `global`。会话日常进展写当前会话 `notes`；子代理可写自己会话的 `tasks/<id>/*`，不要写进共享项目/全局记忆。
- 历史记忆可能过期：执行依赖记忆的任务前，用当前文件、命令或用户最新要求核对。

## 安装与状态

仓库地址：<https://github.com/wxp203/dsh-mimo-memory>。

已发布到 npm。

### DSH Desktop

1. 在侧栏打开 **插件**，点击 **添加插件**（或从下拉菜单选择 **安装第三方插件**）。
2. 输入包名 `dsh-mimo-memory`，按需选择安装源（npm 官方源或中国大陆镜像源），点击 **安装**。
3. 安装完成后点击 **立即启用**。如果关闭了对话框，可在 **已安装插件** 中打开该组合包的开关；如界面提示需要重启，请重启 DSH。

也可以在本地目录安装。先克隆仓库并安装依赖：

```powershell
git clone https://github.com/wxp203/dsh-mimo-memory.git
cd dsh-mimo-memory
pnpm install
```

然后在 **添加插件** 中填入该目录的绝对路径，点击 **安装** → **立即启用**；也可以调用 `plugin_manager install_bundle`，目标为该目录的绝对路径。以目录方式链接安装不会自动安装依赖，所以必须先执行 `pnpm install`。

> `desktop` profile 由 DSH Desktop 独占管理，CLI 会拒绝 `dsh plugin --profile desktop ...`，请在桌面应用的插件页安装。

### CLI 管理的 profile（例如 `web`）

通过 DSH CLI 从 npm 安装：

```powershell
dsh plugin --profile web add dsh-mimo-memory
```

也可以从 GitHub 源码安装：

```powershell
dsh plugin --profile web add github:wxp203/dsh-mimo-memory
```

### 本机状态

**已安装并激活。** 在用户明确要求安装后，已通过 `plugin_manager install_bundle` 将本目录链接进 `desktop` profile；插件行为 `include:mimo-memory` 状态为 `active`，安装返回 `application: applied`。DSH 已在真实运行中注册 4 个工具（`memory`、`mimo_memory_checkpoint`、`mimo_memory_dream`、`mimo_memory_distill`）和 3 个命令（`mimo-memory`、`dream`、`distill`），并首次创建独立空记忆库 `~/.dsh/mimo-memory`。

真实 DSH 验证已完成：`memory` 的 search/write/read 成功；写入项目记忆后 pre-step 快照自动重新注入；`mimo_memory_checkpoint` 使用真实会话模型生成并校验了 11 节检查点，随后再次自动注入更新后的快照。运行时注册明细在 `~/.dsh/mimo-memory/state/runtime.json`。其他 profile 可在 **插件 → 添加插件** 选择本目录，或调用 `plugin_manager install_bundle`，目标为绝对目录 `dsh-mimo-memory`。

本版是 Host-only 插件：提供原生工具与斜杠命令，**没有独立记忆管理页面**。用 `/mimo-memory status` 查看库路径、当前项目/会话 id、统计、自动任务状态与命令帮助。

## 收录声明

本项目授权 [DSH Plugin](https://dsh-plugin.org/) 收录本仓库，并在该站展示插件信息。

## 工具

### `memory`

参数：`operation`（`search` 默认、`read`、`write`、`delete`）、`query`、`scope`（`global`/`projects`/`sessions`）、`scopeId`、`key`、`type`、`limit`、`content`、`append`。

- `search`：`{"operation":"search","query":"关键词 示例"}`。多词为 OR + BM25；一个常见词命中可能是噪声。零结果时换更独特的词。正文中命中词以 `**...**` 标出。
- `read`：`{"operation":"read","scope":"projects","key":"MEMORY"}`；或给 `query` 读取最相近的一条。
- `write`：`{"operation":"write","scope":"projects","key":"MEMORY","content":"完整 Markdown"}`；`append` 追加。当前工作区/当前会话的 `scopeId` 可省略。写入前会检查 `disableWrite` 与主/子代理权限。
- `delete`：删除文件前写备份到 `backups/removed`，随后从索引移除。
- `key` 为不带 `.md` 的安全相对键；`MEMORY` 是项目/全局主记忆，`checkpoint`、`notes` 是会话键。**主会话**可写项目/全局记忆、notes、checkpoint 与自由键，但不能写 `sessions/<id>/tasks/*`；**子代理**只能写自己会话的 `tasks/<id>/*`，项目/全局记忆、笔记、检查点和其他会话只读。`disableWrite=true` 时所有写入/删除被拒绝，`search/read` 仍可用。

### `mimo_memory_checkpoint`

立即把**尚未检查点化**的当前会话增量整理为 11 节检查点，并可选更新项目记忆。仅在用户要求立即保存进度/收尾时调用。无新对话时不调用模型，直接报错提示；子代理会话禁止调用。

### `mimo_memory_dream`

参数 `windowDays`、`dryRun`。默认直接写入修改后的项目记忆（仅返回摘要与改动，不返回全文）；`dryRun:true` 返回预览且不写模板/项目记忆。需要 DSH `sessionQuery` 与当前会话模型路由。没有可读近期会话时跳过，不调用模型。全局记忆只作为只读参考，不会由 Dream 改写。

### `mimo_memory_distill`

参数 `windowDays`、`dryRun`。模型工具默认 **dryRun=true** 只出候选；显式 `dryRun:false` 才把最多 3 个通过校验且非重名的技能写入 DSH 原生工作区路径 `.dsh/skills/<name>/SKILL.md`，报告写 `.dsh-mimo/distill/<时间>-<项目id>/report.md`。DSH 挂载了 `dsh-skill-filesystem` 时这些新技能会被原生发现，无需额外注册；不会覆盖同名技能。

## 斜杠命令

| 命令 | 说明 |
| --- | --- |
| `/mimo-memory` 或 `/mimo-memory status` | 库路径、当前项目/会话、统计、自动任务状态、帮助 |
| `/mimo-memory search <关键词>` | 不经过模型，直接 BM25 搜索 |
| `/mimo-memory remember [--global] <内容>` | 直接追加一条已确认知识；默认写入当前项目 `## Discovered durable knowledge`，`--global` 写入 `global/MEMORY.md` |
| `/mimo-memory checkpoint` | 立即生成当前会话检查点 |
| `/mimo-memory dream [天数] [--dry-run]` | Dream 整合 |
| `/mimo-memory distill [天数] [--dry-run]` | 提炼技能提案并写报告（`--dry-run` 只预览） |
| `/dream [天数] [--dry-run]` | Dream 快捷命令 |
| `/distill [天数] [--dry-run]` | Distill 快捷命令；默认写入提案，`--dry-run` 只读预览 |

自动工具调用中 `mimo_memory_distill` 默认 dry-run，避免模型未经明确要求扩写技能文件。`/mimo-memory remember` 与 `/dream`/`/distill` 是用户显式命令。

## 自动机制

### 上下文快照

`agent/pre-step` 在实际调用模型前构建并注入 `source.kind="mimo-memory"` 的快照消息（不是普通用户输入）。顺序：当前会话检查点 → 项目记忆 → 全局记忆 → 会话笔记 → 当前会话任务进度 → 最近的项目/全局补充 `memory-*.md`。`snapshotTokenBudget` 是**估算上限**（默认 10000，CJK 按每字约 1 token、其它字符约 0.27 token 保守估算），分项上限 `snapshotCaps` 默认检查点 4500 / 项目 3000 / 全局 1200 / 笔记 700 / 任务 600。Markdown 检查点与记忆按“保留全部 `##` 标题和斜体说明、再分配正文预算”的分节感知方式截断（移植自 MiMo `budgeted-read.ts`）；全文仍在磁盘，可 `memory read`。

快照与 `session.deriveMessages()` 里最近一份可见快照逐字相同则不再注入；记忆文件变化（索引 revision 增长）或 DSH 压缩隐藏旧快照后会重新带回。快照只对主会话注入；子代理可调用 `memory` 但不会自动收到大段记忆。

### 自动检查点

在 `assistant/message`、`turn/end` 会话事件之后（回合进行中即可，不等 idle）以及 `agent/status` 变为 idle 时读取 `ctx.tokenMeter.contextPressure(session)`。仅主会话、有正压力的 `pressureTokens` 与 `contextWindow` 时触发；DSH 的会话队列、`runMaintenance` 和 compaction 不被接管，检查点由独立异步辅助调用写入，不占住主回答。默认阈值密度沿用 MiMo `defaultThresholdsFor`：

- `<25K`：不自动检查点
- `25K–200K`：20% / 40% / 60% / 80%
- `200K–500K`：每 10%
- `>500K`：每 5%（到 90%）

每个阈值在本会话的窗口/梯子未变时只触发一次；越过多个阈值只写一次，记录所有已覆盖阈值。阈值按 `contextWindow - reservedTokens` 封顶，`reservedTokens` 默认 13000。成功写完才推进 `checkpointSeq` 与 fired 阈值；失败/取消/不合法 JSON/漏节/输出截断都**不改写旧检查点、不推进水位**，冷却默认 60 秒后重试。DSH 成功完成压缩（`compaction/end` 无 error）后清空 fired 梯度，下一次 pre-step 会重新带入检查点。检查点在 `requestHeader`/模型路由可用时用当前会话模型；失败记录 `state/jobs.json.lastError` 并写警告日志，不阻塞主回答。

检查点模板包含 `Topic:` 规则和 MiMo 原版 11 节标题：Active intent、Next concrete action、Directives、Task tree、Current work、Files and code sections、Discovered knowledge、Errors and fixes、Live resources、Design decisions、Open notes。`Topic` 超 80 字符、缺节或乱序会被拒绝。

### Dream / Distill 自动

`dream.auto` 与 `distill.auto` 默认均为 **false**（与 MiMo 手动优先一致）。开启后，主会话 idle 时按 `state.projects[id].lastRunAt` 与 `intervalDays` 检查（默认 7 天 / 30 天），到期在后台运行；失败只写日志，不会改状态为已运行。`disableWrite=true` 时所有自动与手动写入均停用。

## 配置

在 profile 的 `cordis.patch.yml` 里按 bundle 行 id `mimo-memory` 覆盖 `config`。本插件没有依赖外部 schema 包，直接读取配置并用默认值归一化；无配置时全部默认值生效。

```yaml
- id: mimo-memory
  name: dsh-mimo-memory
  config:
    root: ''                    # 空=默认 ~/.dsh/mimo-memory（也可用 DSH_MIMO_MEMORY_DIR）
    disableWrite: false           # true=停写：拒绝写入/删除/检查点/Dream 写入/Distill 写入；仍可 search/read 与注入现有记忆
    snapshotTokenBudget: 10000
    snapshotCaps:
      checkpoint: 4500
      project: 3000
      global: 1200
      notes: 700
      tasks: 600
    snapshotTaskFiles: 3
    searchScoreFloor: 0.15
    reconcileOnSearch: true
    checkpoint:
      enabled: true
      thresholds: null          # null=按窗口自适应；[]=完全关闭自动检查点；也可写 ['20%', '100K', 80000]
      reservedTokens: 13000
      maxInputChars: 50000
      perEventChars: 1200
      timeoutMs: 180000
      retryCooldownMs: 60000
      maxTokens: 0              # 0=由模型提供方决定
    dream:
      auto: false
      intervalDays: 7
      windowDays: 7
      maxSessions: 8
      maxInputChars: 80000
      perEventChars: 1000
      maxOutputChars: 24000
      timeoutMs: 240000
      maxTokens: 0
    distill:
      auto: false
      intervalDays: 30
      windowDays: 30
      maxSessions: 12
      maxInputChars: 80000
      perEventChars: 900
      timeoutMs: 240000
      maxTokens: 0
```

`root` 为空时依次用 `DSH_MIMO_MEMORY_DIR`、`~/.dsh/mimo-memory`。修改配置后按 DSH 插件机制重载/重新启用本 bundle（`plugin_manager set_plugin` 或界面开关；不是重启整个应用所必需）。每次加载以新的配置初始化，运行中改动文件不会热改设置。

## 数据布局与安全

```
~/.dsh/mimo-memory/
  index.sqlite                 派生 FTS5 索引（可删除后由 Markdown 重建）
  global/MEMORY.md             跨项目偏好
  projects/<projectId>/MEMORY.md
  sessions/<sessionId>/checkpoint.md
  sessions/<sessionId>/notes.md
  sessions/<sessionId>/tasks/<taskId>/progress.md
  backups/{checkpoints,memory,removed}/...
  state/jobs.json              仅水位、阈值、最近任务摘要，不存记忆正文
```

- Markdown 是权威源；索引对每次磁盘改动按 `size-mtimeMs` 指纹懒对账（`reconcile`），新增/更新写入 FTS，删除文件从索引移除。
- 所有路径经 `safeId`/`safeKey` 和根目录边界检查；不跟随符号链接；只读写本插件配置的 `root` 内记忆。
- 所有 Markdown 写入为同目录临时文件 + rename 原子替换；写入失败不留下半写文件。Dream 改写项目记忆前备份完整旧文；检查点每次更新备份旧文（`backups/checkpoints`）。备份不参与索引。
- 记忆会发送给你在 DSH 配置的模型服务（快照注入主会话、Dream/Distill/检查点上下文生成）。不进行额外网络请求；没有遥测或远程存储。
- **写入边界（覆盖补强）**：`memory` 工具写入/删除先经过 `disableWrite` 与主/子代理权限检查；`mimo_memory_checkpoint/dream/distill` 仍禁止子代理调用。主会话不能写 `sessions/<id>/tasks/*`；子代理只能写自己会话的 `tasks/<id>/*`。这是插件工具层的保护；用户通过原生 `edit/write` 工具或外部程序直接写文件不经过本插件钩子。DSH 自身权限/沙箱仍是外层授权，MiMo 更完整的通用 write/edit 拦截并未复制。
- 模型输出只写入固定的记忆/检查点文件、DSH 原生 `.dsh/skills/<name>/SKILL.md`（仅 Distill 写入且不覆盖已有）与 `.dsh-mimo/distill` 报告路径；不执行模型给出的命令。

## 与 MiMo-Code 的对应与差异

**直接沿用 / 移植**（MIT，来源见 `vendor/mimo-code/SOURCE.md` 与 `THIRD_PARTY_NOTICES.md`）：

- `memory/search-text.ts`、`fts-query.ts` 的 Han 单字隔离、OR phrase、FTS 片段恢复；
- `memory/paths.ts` 的项目 id 算法、作用域目录、类型识别与路径安全；
- `session/checkpoint-validator.ts`、`checkpoint-templates.ts` 的 11 节检查点、Topic 规则与模板；
- `session/prune.ts` 的阈值密度与保留区封顶；
- `session/budgeted-read.ts` 的分节预算截断思路（移植 JS 版，加入 CJK 保守估算与硬总预算）；
- `agent/prompt/checkpoint-writer.txt`、`dream.txt`、`distill.txt` 的职责、证据原则、阶段与输出约束（原文件逐字保存在 `vendor/mimo-code/prompts/`；运行提示词因 JSON 封装和 DSH 工具接口做了改写）。

**DSH 适配差异（请按实际能力预期）**：

- **不是 MiMo 的 OpenCode 运行时**。检查点写入/ Dream / Distill 用 `ctx.llm.stream` 的独立辅助调用并自行校验写入，不启动带工具的 MiMo 子代理会话；因此模型不能在这些任务里读写任意外部轨迹数据库。
- Dream/Distill 用 DSH `sessionQuery` 的当前工作区近期真实会话，不读取也不创建 MiMo 的 `mimocode.db`。可选 `ctx.get('llm')`、`sessionQuery` 缺失时相应功能明确报错或跳过。
- **保留 DSH 原生压缩**：不替换或接管 DSH compaction；在压缩后及记忆 revision 变化时通过 `agent/pre-step` 带回预算化快照，没有 MiMo 的完整 `/context-limit` 重建流水线。
- **Dream/Distill 仍是单次辅助调用，而非带工具子代理**；不过 Dream/Distill 现已包含截断的普通工具结果证据、只读全局记忆，Distill 把新技能写到 DSH 原生 `.dsh/skills`（挂载文件系统技能提供者时自动发现），且不覆盖同名/已有，模型工具默认 dry-run。MiMo 的“子代理/命令”资产类型仍不支持。
- **写入边界仅覆盖插件工具与后台任务**，不等同于 MiMo 对所有通用 write/edit 工具的统一硬拦截；DSH 原生权限/沙箱仍是外层。
- 不索引 Claude Code `~/.claude/projects` 记忆；没有 MiMo 的 `/init`、`/prune` 等命令。
- 无独立客户端页面/记忆页；Host-only 工具与 `/mimo-memory` 等命令是本版入口。

## 开发与验证

需要 Node.js ≥24（`node:sqlite`/FTS5）及 DSH ≥ `0.3.0-rc.4`。零外部运行时依赖。

```powershell
cd dsh-mimo-memory
pnpm test
```

测试包括中文/英文检索、增量对账、路径穿越拒绝、11 节校验与失败保护、Dream 原始证据整合、Distill dry-run/原生路径写入、阈值规划、写入权限/停写、分节预算与任务进度快照、回合中自动检查点，以及用模拟宿主挂载插件验证工具/命令注册、快照唯一注入、自动阈值检查点与失败不推进水位。所有测试使用 `os.tmpdir()` 的隔离库；不会读写实际记忆目录。安装后的真实 DSH 验证见上文“安装与状态”。

## 许可

本项目 MIT；MiMo-Code 部分为 MIT（Copyright © 2026 MiMo Code, Xiaomi Corporation；Copyright © 2025 opencode），许可证原文见 `vendor/mimo-code/LICENSE` 与 `THIRD_PARTY_NOTICES.md`。

# MiMo 风格记忆

将 MiMo-Code 的持久记忆思路带入 DeepSeek Harness。当前 0.3.1 适配 DSH `0.4.0-rc.2`。本插件只使用独立的记忆目录，默认位于 `~/.dsh/mimo-memory`（可用配置 `root` 改动），从空库开始使用。

## 提供什么

- **分层 Markdown 记忆**：全局 `global/MEMORY.md`、项目 `projects/<id>/MEMORY.md`、会话 `sessions/<sid>/checkpoint.md`、`notes.md` 与 `tasks/<id>/progress.md`。项目 id 用工作区绝对路径 SHA-256 前 12 位。
- **界面配置**：在侧栏 **插件 → MiMo 风格记忆 → 设置** 中可视化配置自动整理、上下文快照与写入安全，包括 Dream/Distill 自动开关、间隔、回看天数和会话数，自动检查点、快照预算、搜索前对账与全局停写。表单支持草稿、保存/放弃、范围校验和中英文标签；保存通过 DSH 原生 settings/configEditor 写入当前 profile，上述热更新字段立即生效，无需重载。`root`、快照分节上限、模型超时等高级项仍在配置文件调整。
- **FTS5/BM25 检索与浏览**：`memory` 工具的 `search`（只检索 Markdown 正文，不索引文件名）支持中文单字切分、英文词、OR phrase、范围过滤、片段高亮；`list` 可按作用域、类型、键分页浏览路径与摘要预览；`read` 可按 key 读全文，或只给 query 读取最相近的一条。
- **受管备份与可逆恢复**：写入覆盖、删除、恢复覆盖前都会保留完整旧文；0.2.0 起每次备份同时写入定位元数据。`memory(operation="history")` 列出可恢复备份，`memory(operation="restore", backup="<id>")` 原子恢复到原位置，并先备份当前文件；内容一致时不改写。0.1.0 的旧备份没有定位信息，只原样保留，不猜测归属。写入、删除、恢复均受 `disableWrite` 和主/子代理权限边界保护；主会话不能直写 `sessions/<id>/tasks/*`，子代理只能写自己会话的 `tasks/<id>/*`。记忆路径、作用域目录、备份目录与快照遍历拒绝符号链接。
- **自动会话检查点**：回合中 `assistant/message`/`turn/end` 会话事件后或主会话 idle 时，provider 报告的上下文压力达到窗口阈值（MiMo 20/40/60/80% 或更大窗口的 10%/5% 梯度）即由独立模型调用更新 11 节检查点，不等待 idle、不占住主回答。先校验 `Topic`、节名与顺序，再原子写入；失败不覆盖旧检查点、不推进水位。`mimo_memory_checkpoint` 或 `/mimo-memory checkpoint` 可立即保存尚未写入的新增量。
- **上下文带回**：`agent/pre-step` 在模型实际发送前注入带自定义来源的记忆快照，顺序为检查点、项目记忆、全局记忆、会话笔记、当前会话任务进度、补充记忆；默认总预算 10000 tokens，分项上限检查点 4500 / 项目 3000 / 全局 1200 / 笔记 700 / 任务 600；Markdown 采用保留全部标题与斜体说明的分节感知截断，CJK 保守估算；逐字未变不重复注入，DSH 压缩后重新带回。DSH 自身 compaction 保持权威。
- **Dream**：`/dream` 或 `mimo_memory_dream` 用 DSH `sessionQuery` 回看当前工作区窗口期内真实会话（含截断后的普通工具结果证据）和只读全局记忆，将证据支持的规则/决定/持久知识合并到项目记忆，保留完整旧文备份；`--dry-run` 可预览且不写种子文件/记忆。
- **Distill**：`/distill` 或 `mimo_memory_distill` 提炼重复工作流，把报告写到 `.dsh-mimo/distill/`，新技能写到 DSH 原生 `.dsh/skills/<name>/SKILL.md`。模型工具默认 dry-run；不会覆盖同名/已有技能；DSH 挂载文件系统技能提供者时会自动发现新技能。
- **入口**：`/mimo-memory status` 查看库路径、当前项目/会话、统计与自动任务状态；`/mimo-memory search <词>` 直接搜索；`/mimo-memory remember [--global] <内容>` 直接追加知识；`/mimo-memory help` 列全部命令。工具与命令随插件重载自动清理。

## 自动任务默认值

- 自动检查点：**开启**（`checkpoint.enabled` 默认 true；上下文窗口 <25K 时不自动检查点；也可 `checkpoint.thresholds: []` 关闭）。
- 自动 Dream：**关闭**（`dream.auto`）；手动 `/dream`、`mimo_memory_dream`、`/mimo-memory dream` 可用。
- 自动 Distill：**关闭**（`distill.auto`）；手动入口同上。
- 自动任务使用当前会话模型，检查点/后台 Dream/Distill 为独立异步任务，不阻塞主回答；`disableWrite=true` 时所有自动与手动写入停用（仍可 search/list/read/history 与注入已有记忆）。失败只记录警告/`state/jobs.json.lastError`，不会伪造成功；Dream/Distill 的跳过与 `--dry-run` 预览不推进下次运行时间，只有完成真实非预览整理才更新。

## 与 MiMo-Code 的关系

已移植：MiMo 的 CJK unigram/FTS5 查询与片段恢复、路径/项目 id 算法、11 节检查点模板与校验规则、阈值密度与保留区规则、分节预算截断思路、检查点写入/Dream/Distill 的证据标准与角色提示。来源为 `XiaomiMiMo/MiMo-Code` commit `768055cd64b941c6ee24f792c2bf07d3cdb93f73`（MIT）；原文件与许可证保存在 `vendor/mimo-code/`，致谢见 `THIRD_PARTY_NOTICES.md`。

适配差异：检查点/Dream/Distill 仍用 DSH `llm.stream` 独立辅助调用与 JSON 封装，不运行 MiMo 的带工具子代理；Dream/Distill 用 DSH `sessionQuery`，不读取 MiMo `mimocode.db`；保留 DSH 原生 compaction，仅在压缩后及 revision 变化时通过 `agent/pre-step` 带回预算化快照；Distill 只生成技能文件（不再支持 MiMo 的子代理/命令资产类型），不覆盖已有；写入权限边界覆盖插件自身工具与任务，不拦截通过原生 `edit/write` 或外部程序直接改文件；没有独立 GUI 记忆页或 Claude Code 记忆索引。`list`、受管 `history`/`restore` 是 DSH 版的运维增强，不是 MiMo 原功能。

## 数据与隐私

记忆、备份与索引都在本机 `root` 下。模型生成所需内容会发送到你配置的 DSH 模型提供方；没有额外遥测。不要把密钥、口令、私钥或完整凭据保存进记忆。详见仓库 `README.md` 的配置与安全说明。

# dsh-memory-search

[English](README.en.md) | 简体中文

[安装](#安装) · [配置示例](cordis.patch.yml) · [召回逻辑](src/recall.js) · [测试](#测试) · [许可证](LICENSE)

Local-first hybrid memory retrieval for [DeepSeek Harness](https://github.com/deepseek-ai/deepseek-harness): Markdown notes, FTS5 keyword search and optional local embeddings.

把 Markdown 笔记变成可检索的 Agent 长期记忆。索引可重建，不训练、不微调底层模型。

## 设计与取舍 · Design decisions

- **Markdown 为唯一事实来源**：按文件 mtime / size 增量索引，可直接编辑、备份和版本管理。
- **混合检索**：应用层中文重叠 bigram + SQLite FTS5；可选 GGUF 本地向量；RRF 按排名融合，无需 SQLite 扩展。
- **无模型可用**：modelPath 留空时仅关键词检索，无远程嵌入 API；维度不匹配时放弃语义检索。
- **两个出口**：主动调用 memory_search 和自动系统提示召回，不写入对话记录。
- **可选可见性保护**：启用 sessionMap 后，群聊和访客仅检索 public.md，未知通道不召回；**未启用时不做密级过滤**。
- **切块迁移闸门**：规则变化需要显式 acceptSpecChange 才允许重算。

## 验证方式

运行 `npm test` 检查临时语料的切块、分词、关键词索引、插件契约及切块规则迁移；真实召回质量需用自己的标注语料评估。

## 同类方案与边界

此仓库是既有 Agent 记忆检索模块的独立抽取，功能范围较窄。可同时比较 [dsh-memory-evolve](https://github.com/csyangwen/dsh-memory-evolve)、[dsh-auto-memory](https://github.com/Aik358/dsh-auto-memory) 和 [dsh-memory](https://github.com/FuRongJun-1999/dsh-memory)。

## 安装

```bash
dsh plugin --profile web add github:JackZo400/dsh-memory-search
```

装完按下面的「配置」改一遍，再重启对应 profile。

**环境要求**：Node **≥ 22.5**（用的是内置 `node:sqlite`；实测 22.22 直接可用，会打一条
`ExperimentalWarning`，属正常）。想开向量检索才需要装 `node-llama-cpp` 并自己下一个 GGUF 模型
—— 它列在 `optionalDependencies` 里，装不上也不影响关键词检索。

## 配置

配置写在你的 profile patch 里（bundle patch 的 `insert` 段）：

```yaml
- insert:
    - id: memory-search
      name: dsh-memory-search
      config:
        dbPath: .dsh-memory/index.db    # 索引库落哪；相对路径按 dsh 的工作目录算
        roots:                          # 语料根目录：递归收集里面的 .md
          - ./memory
        modelPath: ''                   # GGUF 嵌入模型；留空 = 只跑关键词
        recall:
          enabled: true                 # 每轮自动召回
          limit: 4                      # 最多带几条
          budgetChars: 1600             # 注入的字符预算
          order: 130                    # 在系统提示里的排序位
        embedding:
          enabled: true
          threads: 6                    # CPU 线程数
          contextSize: 1024             # 上下文窗口（开大更吃内存）
          batchSize: 256
          queryInstruction: ''          # 见下
        search:
          candidatePool: 40             # 每路召回各取多少候选
          rrfK: 10                      # RRF 平滑常数
        exclude: ['**/.index/**', '**/node_modules/**']
        syncIntervalMs: 300000          # 多久扫一次新写的笔记
        acceptSpecChange: false         # 换切块规则才设 true（会重算全部向量）
```

几个容易踩的点：

- **`roots` 不配就是空索引**，日志会提醒你。
- **`modelPath` 留空**时插件只建关键词索引，`embedding.enabled` 开着也白开（不会报错）。
- **`queryInstruction`**：默认值是给 Qwen3-Embedding 用的指令前缀（它 instruction-aware，
  检索质量吃这个前缀）。**换别的嵌入模型（bge-m3、nomic 之类）建议在配置里显式清空**，
  不然前缀会污染语义。
- **换嵌入模型要删掉索引库重建** —— 向量维度不同，旧向量没法复用（代码会检测到维度不匹配，
  直接放弃语义那一路，不会给你算出垃圾结果）。

## 配置（语料怎么放）

没有固定结构，递归收 `.md`，两个建议：

1. **一条一事**（一个 bullet 一件事、段落之间空行）。切块是按「空行 / 列表项 / 标题」
   这些边界走的 —— 相邻的两件事被塞进同一块，检索精度会掉。
2. **事实文件别混进大量流水账**。语料里「日记里我正在讨论这件事」的段落会字面上更像查询，
   把真正的事实挤出前排。插件给 `public.md` / `personal.md` / `secret.md` 这类文件加了
   1.5 倍来源权重、给 `carryover/` 目录降了权，但语料结构还是你自己最清楚。

## 配置（密级，可选）

判据是**文件名**（放在哪个目录下都行）：

| 文件名 | 密级 | 谁能召回 |
| --- | --- | --- |
| `public.md` | `public` | 所有会话 |
| `personal.md` | `personal` | 只有 owner 会话 |
| `secret.md` | `secret` | 只有 owner 会话 |
| 其它任何文件 | `personal`（保守） | 只有 owner 会话 |

「谁是 owner」由可选的**通道映射**决定 —— 一个 JSON，把会话 key 映射到 session id：

```json
{ "c2c:1A2B3C": { "sessionId": "8f0c…" }, "group:123456": { "sessionId": "ab12…" } }
```

配上 `sessionMap` 之后：`group:`/`grp:` 开头的 key 判成 `group`（只给 public）、
在 `ownerIds` 里的判成 `owner`（全给）、其余判成 `guest`（只给 public）。
**判不出通道时不召回**（fail closed）—— 宁可少给，不可漏私事。

**不配 `sessionMap` 就不做任何过滤**，所有会话都当 owner —— 单人使用（不接群）的时候，
这才是你想要的默认。

## 工作原理

```
markdown 语料 ──scan──▶ 切块（按条目边界）──▶ SQLite
                                              ├── chunks（正文 + 向量 BLOB）
                                              └── chunks_fts（bigram token）
查询 ──┬── FTS5 MATCH ──▶ bm25 排名 ─┐
       └── embed ──────▶ 余弦排名 ──┴── RRF 融合 ──▶ 按来源加权 ──▶ 密级过滤 ──▶ top-k
```

- **RRF 融合**：不比较两路的分数（bm25 和余弦根本不是一个量纲），只比名次。
- **切块**：按空行 / 列表项 / markdown 标题切，条目超长才按长度硬切；保留起始行号，方便回原文。
- **增量**：每个文件记 mtime + size，只重切变过的；删掉的文件从索引里忘掉。
- **切块规范闸**：切块规则变了（`CHUNK_SIG`），默认**只记账不重切** ——
  要重切得设 `acceptSpecChange: true`（那一下会把全部向量重算）。
- **两个出口**：`memory_search` 工具返回原文片段 + 出处（不是摘要）；
  自动召回挂在 `system-prompt/assemble` 上，往系统提示里加一段 `memory-search`，
  **不写进对话记录**，所以不会污染上下文历史。

## 测试

```bash
node test/selftest.mjs         # 切块 / 分词 / 索引 / 检索（临时语料，无外部依赖）
node test/plugin-selftest.mjs  # 插件契约：工具注册、系统提示段、服务暴露、密级
node test/spec-guard.mjs       # 切块规范闸：改了规则不许偷偷重切
npm test                       # 上面三个一起
```

`test/recall-eval.mjs` 是**评测脚手架**，不是自检 —— 它对着你自己的索引库跑一批
「问句 → 期望命中的片段/文件」的题，报告 top-1 / top-3 / top-5 命中率：

```bash
node test/recall-eval.mjs --db .dsh-memory/index.db --corpus ./memory
```

题目要按你自己的语料改（文件头部有示例）。**这是这个插件最该动的地方** ——
召回质量跟语料结构强相关，我给的默认权重只在一类语料上验证过。

## 已知局限

- **切块规则是启发式的**（空行/列表/标题），对「一大段长文」的笔记不友好。
- **来源权重是硬编码的三条**，按文件名/目录匹配。语料结构差异大的话，得改 `src/recall.js`。
- **向量检索是全量扫描**（几百到几千块是毫秒级，上万块就该上专门的向量库了）。
- **中文分词只做 bigram**，没有词表 —— 专有名词查得准，语法层面的理解不做。
- **嵌入模型只在 Qwen3-Embedding-0.6B 上验证过**，换模型请留意 `queryInstruction` 和维度。

## License

MIT © 2026 JackZo400

---

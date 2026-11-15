# AI 会话记忆 · 设计与接口 v1.0

> 目标（用户 2026-11-12 截图）：像参考后台那样，有「会话记忆」列表（标题筛选 / 表格 / 分页）与详情（字段栅格 + 消息记录时间线），
> 并且 AI 助手的对话要真正落库、可审计（换设备/清缓存不丢）。

---

## 1. 一页结论

| 项 | 口径 |
|:---|:---|
| 存什么 | 会话壳（标题/用户/团队/部门/Agent/摘要/元数据）+ 消息（角色/内容/工具/来源/时间） |
| 谁写入 | AI 对话过程中由前端**幂等**同步（消息 id 唯一）；也可「同步本地会话」批量导入历史 |
| 唯一真源 | **服务端记忆 = 可审计档案**；浏览器 localStorage 仍是工作副本（实时聊天不受网络/后端影响） |
| 失败策略 | 同步超时 5s、失败静默，**绝不影响对话**；服务端写失败只记日志 |
| 权限 | 列表/详情/删除仅 admin；同步要求登录（user_id 取自当前账号，不信任前端传值） |
| 删除 | 单删/批删；同时清理本浏览器同 id 的本地会话，避免"删了又冒出来" |
| 界面 | `/admin/ai/memory`（AI管理 → 会话记忆）；详情弹窗 3 列字段栅格 + 消息时间线（用户/助手/工具） |

---

## 2. 数据模型（SQLite，与其它服务同库）

```sql
ai_conversations(
  id TEXT PK, title, user_id, team_id='default', dept, agent_id,
  summary, meta JSON, message_count INT, created_at, updated_at
)
ai_messages(
  id TEXT PK, conversation_id, seq INT, role(user|assistant|tool),
  content, tools JSON, source(model|kb|cache|error|aborted), created_at
)
```
- 消息按 `seq` 递增；`message_count` 由触发器式更新（每次 append 后重算）。
- 内容截断 20000 字符；**不存**密钥、不存工具原始请求体（只存工具名）。

---

## 3. 接口

| 方法 | 路径 | 说明 |
|:---|:---|:---|
| POST | `/api/v1/ai/conversations/sync` | 会话 upsert + 消息幂等追加（对话中调用） |
| GET | `/api/v1/ai/conversations?title=&page=&page_size=` | 列表（标题模糊 + 分页，updated_at 倒序） |
| GET | `/api/v1/ai/conversations/{id}` | 详情（会话 + 按 seq 排序的消息） |
| DELETE | `/api/v1/ai/conversations/{id}` | 单删（消息级联删） |
| POST | `/api/v1/ai/conversations/batch-delete` | 批删（≤500） |
| POST | `/api/v1/ai/conversations/import` | 导入本地历史（≤50 个会话，幂等） |
| GET | `/api/v1/ai/conversations/stats` | 概览（会话数/消息数） |

同步请求体：
```json
{"conversation_id":"chat-...", "title":"...", "agent_id":"...", "meta":{},
 "message":{"id":"turn-...","role":"user|assistant|tool","content":"...",
            "tools":["health.issues"],"source":"model","created_at":"YYYY-MM-DD HH:mm:ss"}}
```

---

## 4. 写入时机（前端 `useChatRunner`）

1. 用户消息落本地后 → 同步会话壳（标题：已有标题，否则首句前 18 字）+ user 消息；
2. 助手最终回答写完 → 同步 assistant 消息（**只同步最终文本**，流式半成品不写）；
3. 知识卡直答/缓存回答 → 同样同步（source=kb/cache）；
4. 失败/中断 → 同步错误文本（source=error/aborted），记忆里能如实看到"这次失败了"；
5. 同步全部 fire-and-forget，不阻塞 UI。

> 为什么只写最终文本：流式过程中每个 token 都写会把"半句话"存成历史，详情页会看到残句。

---

## 5. 界面

- 筛选：会话标题 + 查询 + 重置；
- 列表：序号 / 会话ID（可复制）/ 标题 / 消息数量 / 创建时间 / 更新时间 / 操作（查看、删除）；支持勾选批量删除、分页（10/20/50）；
- 详情：3 列字段栅格（会话ID、标题、用户ID、团队ID、部门、Agent、创建/更新时间、消息数量、摘要、元数据）
  + 消息记录时间线（彩色节点：用户蓝 / 助手绿 / 工具灰；时间、工具名、来源、内容；助手内容按 Markdown 渲染）；
- 入口：侧栏「AI管理 → 会话记忆」（菜单走 `nav_menus` 数据驱动，种子在 `backend/database/migrations/seed_ai_admin_menu.py`）。

---

## 6. 安全与边界

- 仅 admin 可查看全部会话；同步接口记录当前登录账号，不接受前端伪造 user_id；
- 消息内容截断 2 万字符；工具只存名字，不存入参/出参（避免把密钥写进记忆）；
- 本地会话删除会同步删服务端；服务端删除也会清理本浏览器同 id 会话（同一浏览器一致）；
- **已知边界**：不支持按用户/时间范围的高级检索；超长会话分页展示；仅存文本（图片附件只存文件名，正文本来也只有文件名）。

---

## 7. 验收

| 项 | 证据 |
|:---|:---|
| 真实对话自动入库 | E2E：新开会话问「模型列表在哪」→ 记忆页出现该会话，消息数 2 |
| 详情正确 | 字段栅格齐全；消息时间线含 用户/助手、时间、工具、来源 |
| 本地历史导入（幂等） | 点「同步本地会话」→ 旧会话出现；重复导入不重复计数 |
| 标题筛选 | 输入「旧会话」→ 只剩匹配项 |
| 删除 | 单删后列表消失，提示「已删除」 |
| 单测 | `pytest tests/test_agent_memory.py` 5 passed |
| 截图 | `ai-memory-list.png`、`ai-memory-detail.png` |

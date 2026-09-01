# 转交 A 电脑 · 双机协作说明（短版，可直接发微信/邮件）

> Web3D 项目两人并行开发：A = web 端 + 后台高斯技术；B = 手机端 + 手机端后台字段/数据。
> 统一远端：`origin` = gitee `kk357924266/web3D`，集成分支 `dev`。`github` 仅镜像，勿直推。

## 一、首次拿代码（二选一）
1. 干净克隆（推荐）：
   ```bash
   git clone https://gitee.com/kk357924266/web3D.git
   cd web3D && git checkout dev && git fetch origin
   ```
2. 若你之前是"拷贝的旧快照"：先 `git remote -v` 确认指向 gitee；更干净的做法是删掉旧目录重新 `clone`，再把改动复制进去再提交（比硬拷 `.git` 历史干净、不会覆盖 B 的提交）。

## 二、环境
按 `docs/04-开发文档/ENV_SETUP.md` 装 Node 20+ / Python 3.12 / Docker；
后端 `.env` 复制 `backend/.env.example` 填写，必填 `SECRET_KEY`（≥32 位）+ `LLM_KEY_ENCRYPTION_KEY`（固定值，否则重启后密文无法解密）。

## 三、日常提交（先拉后推，绝不覆盖 B）
```bash
git fetch origin
git checkout -b feature/web-gaussian     # 从最新 dev 起分支
# 改代码 → git add → commit
git rebase origin/dev                     # 接进 B 的手机端提交，在此解冲突
git push -u origin feature/web-gaussian   # 到 gitee 开 PR 合入 dev
```
⚠️ **禁止** `git push origin dev` 直接推（会覆盖 B 的提交）。仅对自己 feature 分支可用 `push --force-with-lease`。

## 四、与 B 的后端字段冲突约定（重点）
你(A)加高斯字段、B(手机端)加 `show_in_mobile` 等，都改同一批文件：
`backend/app/models/model.py`、`backend/app/schemas/model.py`、`backend/app/api/v1/models.py`
- 各加各的列、**互不重排**已有列顺序；
- 字段名先对一遍，别两边都加同义字段；
- DB migration 保持**单一 head**（后合者把对方 revision 作为 parent 合并）；
- 解冲突保留双方新增列，按模块整理，**勿整段覆盖另一方**。

## 五、机器相关文件（勿提交，已被 .gitignore 忽略）
`android/local.properties`、`*.iml`、`captures/`、`android/.gradle/`、`android/app/build/`（含 169M 的 apk）。
若 `local.properties` 已误跟踪：`git rm --cached mobile-apps/capacitor-app/android/local.properties`。

## 六、详细文档（仓库内，已随 dev 推送）
- `docs/04-开发文档/双机协作-Git接手指南.md` —— A 机照做手册（首次拿代码 / 日常提交 / 冲突约定 / 解冲突命令）
- `docs/04-开发文档/双机协作Git规范.md` —— 协作细则（分支模型 / 冲突高发区 / A 机旧快照特例）
- `docs/04-开发文档/ENV_SETUP.md` —— 环境搭建完整说明

> B 已推上 `dev` 的基线 commit：`a508fe4`（手机端字段 + 指引 H5 + 安卓清单 + 鸿蒙薄壳 + 协作规范）。你 `rebase origin/dev` 后会拿到这些。

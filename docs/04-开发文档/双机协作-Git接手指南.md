# 双机协作 Git 接手指南（交给 A 电脑）

> 角色：A 电脑 = web 端 + 后台高斯技术；B 电脑 = 手机端 + 手机端后台字段/数据。
> 统一远端：`origin` = gitee `kk357924266/web3D`；集成分支 = `dev`。`github` 仅镜像，勿直推。
> 配套规范：`docs/04-开发文档/双机协作Git规范.md`（细则）、`docs/04-开发文档/ENV_SETUP.md`（环境搭建）。

## 0. 你（A）当前基线
B 机已把手机端全部改动提交并推上 `dev`（commit `a508fe4`）。你 `rebase` 后会拿到：
- 后端 `model.py` / `schemas/model.py` / `api/v1/models.py` 新增 `show_in_mobile` 等手机端字段 + migration `backend/database/migrations/add_show_in_mobile_field.py`
- 手机端 H5 指引（`mobile-apps/capacitor-app/www/*`）、安卓清单（CAMERA/RECORD_AUDIO）、鸿蒙薄壳
- 协作规范文档 `docs/04-开发文档/双机协作Git规范.md`

## 1. 首次拿到代码（两种情形）
**情形 A：干净克隆（推荐）**
```bash
git clone https://gitee.com/kk357924266/web3D.git
cd web3D
git checkout dev
git fetch origin
```

**情形 B：你之前是"拷贝的旧快照"（无 / 旧 .git）**
- 若目录里 `.git` 是旧的：先 `git remote -v` 确认指向 gitee（不对就 `git remote set-url origin https://gitee.com/kk357924266/web3D.git`）。
- 更干净：删掉旧目录，`git clone` 一份新的，再把你的改动复制进去再提交（比硬拷 `.git` 历史干净、不会覆盖 B 的提交）。

## 2. 环境搭建
按 `docs/04-开发文档/ENV_SETUP.md` 装好 Node 20+ / Python 3.12 / Docker；
后端 `.env` 按 `backend/.env.example` 复制填写，必填 `SECRET_KEY`（≥32 位）与 `LLM_KEY_ENCRYPTION_KEY`（固定值，否则重启后密文无法解密）。

## 3. 日常开发 + 提交（先拉后推，绝不覆盖 B）
```bash
git fetch origin
git checkout -b feature/web-gaussian        # 从最新 dev 起分支
# ... 改代码 ...
git add <你的文件>
git commit -m "web: 高斯 xxx"
git fetch origin
git rebase origin/dev                        # 把 B 的手机端提交接进来，在此解冲突
git push -u origin feature/web-gaussian      # 到 gitee 开 PR 合入 dev
```
⚠️ **禁止** `git push origin dev` 直接推（会覆盖 B 的提交）。仅对自己 feature 分支可用 `push --force-with-lease`。

## 4. 与 B 的后端字段冲突约定（重点）
你(A)加高斯字段、B(手机端)加 `show_in_mobile` 等字段，都改同一批文件：
- `backend/app/models/model.py`
- `backend/app/schemas/model.py`
- `backend/app/api/v1/models.py`

约定：
1. **各加各的列，互不重排**已有列顺序（重排会产生大量无意义冲突）。
2. **字段名先对一遍**：别两边都加同义字段（如都加 `cover_image`）。
3. **DB migration 单一 head**：若用 Alembic / SQLAlchemy migration，后合者把对方的 revision 作为 parent 合并，不要出现两个平行 head。
4. 解冲突时保留双方新增列，按模块整理，**勿整段覆盖另一方**。

## 5. 机器相关文件（勿提交）
已被 `.gitignore` 忽略，正常 `git add` 不会带上：
- `android/local.properties`（SDK 路径每台不同）
- `*.iml` / `captures/` / `android/.gradle/`
- `android/app/build/`（含 169M 的 apk，已被 `build/` 忽略）

若 `local.properties` 已误跟踪：`git rm --cached mobile-apps/capacitor-app/android/local.properties`（仅移出索引，文件保留）。

> 注意：`backend/app/models/` 是代码包，**不会被** `models/` 忽略规则吞掉（已在 `.gitignore` 加 `!backend/app/models/` 排除），你在此目录下新建高斯字段文件会正常入库。

## 6. 解冲突命令
```bash
git mergetool                  # 或 IDE 三向合并
git rebase --continue          # rebase 中逐 commit 继续
git status                     # 随时看冲突文件
```

## 7. 子模块说明
`src/splat-transform` `src/supersplat` `src/supersplat-viewer` 是子模块。B 的提交未改动其指针（刻意，避免指向你拉不到的提交），你保持本地 `git submodule update --init` 对齐即可，勿各自漂移指针。

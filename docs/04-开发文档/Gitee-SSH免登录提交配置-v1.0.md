# Gitee SSH 免登录提交配置 v1.0

> 日期：2026-10-29
> 目标：向 `https://gitee.com/kk357924266/web3D.git` 提交时不再临时登录 / 不再受 OAuth token 过期影响。
> 范围：机器本地 SSH 配置 + git remote 配置；**不把账号密码、token 或私钥写入仓库**。

---

## 1. 当前状态

- Git remote 已存在：
  - fetch：`https://gitee.com/kk357924266/web3D.git`（公开读取）
  - push：`git@gitee-web3d:kk357924266/web3D.git`（SSH）
- 本机已生成专用 ED25519 key：
  - 私钥：`C:\Users\boston\.ssh\gitee_web3d_ed25519`（不要外发）
  - 公钥：`C:\Users\boston\.ssh\gitee_web3d_ed25519.pub`
- Gitee SSH host fingerprint 已校验：
  - `SHA256:+ULzij2u99B9eWYFTw1Q4ErYG/aepHLbu96PAUCoV88`（ED25519）
- Gitee 公钥已添加，SSH 认证成功：
  - `Hi liuxingyu(@kk357924266)! You've successfully authenticated...`
- 写权限已验证；`dev` 的实际推送被仓库容量限制阻塞（见 §6），
  `code-only` 分支已成功推送（见 §7）。

---

## 2. 一次性操作：把公钥加到 Gitee

打开仓库：

`https://gitee.com/kk357924266/web3D`

路径：

**仓库设置 / 管理 → 部署公钥管理 → 添加部署公钥**

粘贴以下公钥（这是公钥，可以公开）：

```text
ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAAIEBZm1oleEze8l679AZjeYcR3JoP7ZnkepokGiGL9fxi web3d-scene-composer@local
```

添加时勾选：

- **启用写权限**（否则只能拉取，不能 push）

如果这里只能加账户级 SSH key，也可以加到 Gitee 个人设置 → SSH 公钥；效果相同，但只建议在个人设备使用。

---

## 3. 添加后验证

在本机 PowerShell：

```powershell
ssh -T git@gitee-web3d
```

成功时应看到：

```text
Hi ...! You've successfully authenticated, but Gitee.com does not provide shell access.
```

然后验证 push 权限（不会真的推送）：

```powershell
cd D:\HBuilderProjects\web3D
git push --dry-run origin dev
```

看到 `Everything up-to-date` 或正常的待推送 ref 列表即成功。

---

## 4. 以后提交

```powershell
cd D:\HBuilderProjects\web3D
git add <files>
git commit -m "message"
git push origin dev
```

不需要再登录 Gitee，也不再依赖过期的 HTTPS OAuth token。

---

## 5. 安全边界

- 私钥只保存在本机 `C:\Users\boston\.ssh\gitee_web3d_ed25519`；
- 仓库中只写公钥，不写私钥/password/token；
- 这把 key 是 repo 专用，可在 Gitee「部署公钥管理」随时撤销；
- 如果 key 泄露，删除 Gitee 公钥并重新生成即可，不影响仓库历史。

---

## 6. 首次 push 结果（2026-10-29）

SSH 认证成功：

```text
Hi liuxingyu(@kk357924266)! You've successfully authenticated...
```

`git push --dry-run origin dev` 成功，说明写权限正常。

但实际 `git push origin dev` 被 Gitee 服务端拒绝：

```text
Repo size: 1784.445MB, exceeds quota 1024MB
You only have 3 push opportunities
Find the desired index: 5a9cae4f..., size: 170.287MB, exceeds quota 100MB
[remote rejected] dev -> dev (pre-receive hook declined)
```

### 结论

- 免登录 SSH 已经打通；
- 阻塞点不是账号/key，而是 **Gitee 仓库容量 1GB 配额 + 单文件 100MB 限制**；
- 远端 `origin/dev` 本身可达对象约 **1.05GB**，已经超过 1GB 配额；
- 本地领先 61 个 commit，总可达对象约 2.64GB；
- 本地大文件主要来自 `3adfe6d chore(dev): ...整合备份`：
  - 两个 debug APK，各 175.3MB；
  - 两个 DB 备份，各 97.9MB；
  - `tests/_pw/.profile` 浏览器缓存 20MB+ × 4；
  - 另有大量视频/全景图/PPT/构建产物。

### 可选处理

1. **升级 Gitee 仓库容量**（非破坏性，最快）；
2. **清理历史大文件后 force push**（需要先备份；会重写远端 `dev` 历史）；
3. **新建干净仓库**，只推当前源码快照（保留旧仓库归档）；
4. 用 Git LFS 迁移大文件（同样需要配额/历史迁移）。

在未确认前，不执行 history rewrite / force push。

---

## 7. code-only 分支（已成功推送）

按“只推送代码、不推送模型/海报大文件”的要求，已创建并推送：

```text
分支：code-only
commit：f5618db
文件数：2716
体积：37.7 MB
```

包含：

- `src/web-frontend/src`、`src/editor`、`src/splat-transform`
- `backend/app`、`backend/alembic`、`backend/scripts`、`backend/tests`
- `scripts`、测试代码、Markdown 文档
- 根配置/依赖锁文件

明确排除：

- `models/`、`backend/static/`、`backend/uploads/`
- APK、数据库备份、视频、全景图、海报图片
- `node_modules`、构建产物、浏览器缓存、测试截图/数据

分支地址：

`https://gitee.com/kk357924266/web3D/tree/code-only`

说明：`code-only` 是一个**独立的源码快照分支**（orphan snapshot），不是 `dev` 的历史延续；它用于验证代码推送链路和做代码备份，不会替代 `dev` 的完整历史。

以后更新 code-only：

```powershell
# 按需重新生成干净的代码快照后
git push origin code-only
```

`dev` 仍受 Gitee 1GB 容量限制，需升级容量或清理历史后才能推送。

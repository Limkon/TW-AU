# 本地验证器（Cloudflare Pages Advanced Mode）

本项目保留 Cloudflare Pages 控制台上传部署，同时支持云端账户与同步。构建包包含静态页面和 Cloudflare Pages Advanced Mode Worker：`_worker.js`。Pages 识别该文件后，在同一域名上运行 API Worker 并托管静态页面；浏览器不直接连接 KV，也不需要 Cloudflare API Token。

## 生成上传包

GitHub Actions 工作流 `.github/workflows/deploy-pages.yml` 会在推送到 `master` 或手动运行时：

1. 将 `index.html` 复制到 `dist/`。
2. 用 esbuild 将 `worker.js` 打包为 `dist/_worker.js`。
3. 生成可拖放上传的 `cloudflare-pages-package.zip`，并将 ZIP 与 `dist/` 作为 Artifact 发布。

在 GitHub 仓库 **Actions → Build Cloudflare Pages package → 对应运行记录 → Artifacts** 下载 Artifact。解压后把 `cloudflare-pages-package.zip` 解压，或直接上传 `dist/` 中的全部文件（`index.html`、`_worker.js`、`_headers`）到 Cloudflare Pages 控制台 **Upload assets**。不要只上传 `index.html`；缺少 `_worker.js` 时 API 会返回 404/405。

## 配置 KV

1. 在 Cloudflare 创建 KV namespace。
2. 打开 Pages 项目 **Settings → Functions → Bindings**，新增 KV namespace binding：**Variable name** 必须为 `AUTH_KV`，并选择刚创建的 namespace。
3. 保存后重新上传部署包。

第一次写入验证器数据时，Worker 会生成随机 AES-GCM 密钥，并将密钥保存在该 KV namespace 的 `system:encryption-key` 项中。数据按用户存入该 namespace。用户名、密码哈希和加密密钥也在 KV 中，因此能读取该 namespace 的运维人员可访问相关数据。登录会话使用由加密密钥派生的 HMAC 签名 HttpOnly Cookie，不为每次登录/请求创建或查询 KV session 记录；密钥会在 Worker isolate 内缓存，冷启动时读取一次。注销只清除当前浏览器 Cookie，已复制的旧凭证在过期前仍有效（最长 30 天）；需要立即撤销所有会话时轮换 KV 中的加密密钥会同时使现有加密数据不可读，因此不要轻易轮换。请备份 KV，避免首次初始化时多个并发写请求。

## 功能和安全说明

- 注册/登录在同一 Pages 域名的 Worker API 中处理，Cookie 使用 HttpOnly、Secure、SameSite=Strict；前端不持有 Cloudflare API Token。
- 用户验证器数据用 AES-GCM 加密后保存在 KV；不同登录用户的数据按用户名隔离。
- TOTP 账户增删改后同步至 KV。更换设备登录同一账号可读取同步数据。
- 密码至少 12 位；注册开放，公开部署前建议关闭公开注册并增加限流/邀请机制。
- 使用 HTTPS；当前只支持 TOTP（RFC 6238），不支持 HOTP。

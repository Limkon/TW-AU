# 本地验证器（Cloudflare 部署版）

支持 Cloudflare Workers（静态资源由 Workers Static Assets 提供）和 Cloudflare Pages Functions 风格的 API。用户账户通过用户名和密码登录；每个用户的数据独立保存于 KV，验证器密钥使用 AES-GCM 加密后写入 KV。密码使用 PBKDF2-SHA-256 哈希保存，登录会话由 HttpOnly、Secure、SameSite=Strict Cookie 识别。

## 部署到 Cloudflare Workers

1. 安装 Node.js 与 Wrangler：`npm install -g wrangler`，运行 `wrangler login`。
2. 在 Cloudflare 控制台或用 Wrangler 创建 KV namespace：`npx wrangler kv namespace create AUTH_KV`。
3. 将命令输出的 namespace ID 填入 `wrangler.toml` 的 `id` 字段。
4. 部署：`npx wrangler deploy`。首次需要保存验证器账户数据时，应用会用 Web Crypto 安全随机数生成 256 位 AES 密钥，并将其保存在 KV 的 `system:encryption-key` 项中。无需手动设置 `ENCRYPTION_KEY` secret。
5. **重要：** 密钥和加密数据都在同一个 KV namespace 中。这适合减少部署配置步骤，但不提供对拥有该 KV 读取权限的运维人员的隔离保护。请定期备份 KV；删除该密钥会导致账户密文无法解密。首次初始化时避免同时进行多个写入请求（KV 不提供原子创建）。

本地开发可运行 `npx wrangler dev`，然后在 Wrangler 输出的本地 HTTPS/HTTP 地址打开页面。使用 `wrangler dev --remote` 可测试远程 KV。

## 生成 Pages 部署包

`.github/workflows/deploy-pages.yml` 会在推送到 `master` 或手动触发时组装 Pages 输出目录，并生成 `cloudflare-pages-package.zip`。工作流**只生成包，不会直接部署**，无需在 GitHub 配置 Cloudflare API 凭据。

完成后到 GitHub 仓库 **Actions → Build Cloudflare Pages package → 对应运行记录 → Artifacts** 下载 `cloudflare-pages-deployment-...`。解压后可将 `cloudflare-pages-package.zip` 上传到 Cloudflare Pages，或使用目录版 `dist/` 通过 Wrangler 部署：`npx wrangler pages deploy dist --project-name <你的 Pages 项目名>`。Pages 项目只需配置 KV binding `AUTH_KV`；应用首次使用时会在 KV 中自动生成并保存随机加密密钥。

## Cloudflare Pages

本仓库的 `worker.js` 是 Workers 模块入口，使用 `wrangler.toml` 的 Workers Static Assets 配置可以一键部署到 Workers。若使用 Cloudflare Pages，仓库已包含 `functions/api/[[path]].js` 适配器：在 Pages 项目设置中将项目根目录设为构建输出目录（无需构建命令），配置 KV binding `AUTH_KV`，并添加 `ENCRYPTION_KEY` secret 与 `SESSION_DAYS` 环境变量。Pages 会自动部署 `functions/` 中的 Functions；`wrangler.toml` 的 Workers Static Assets 部署配置用于 Workers，不用于 Pages。

## 身份与数据说明

- 页面提供注册与登录；用户名需 3–64 位，密码至少 12 位。注册当前开放给任何访问站点的人，适合个人部署；如用于团队或公开服务，请先关闭公开注册，改为邀请/管理员创建账户，并配置 Cloudflare Turnstile、速率限制和审计。
- 账户数据按用户名隔离。验证器数据使用 AES-GCM 加密；随机加密密钥、用户名、密码哈希、会话元数据都保存在 KV 中。因此有权读取该 KV namespace 的人员也能取得密钥并解密账户数据。
- HTTPS 是必需的（会话 Cookie 设置 `Secure`）。生产环境只通过 Cloudflare HTTPS 域名访问。
- 登录态默认为 7 天，可在 `wrangler.toml` 调整 `SESSION_DAYS`（最大 30 天）。更换或丢失加密密钥会使已有账户密文无法读取。
- 此工具仅实现 TOTP（RFC 6238），不支持 HOTP。

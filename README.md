# Cloudflare Pages TOTP Authenticator

本项目是浏览器两步验证器，支持 TOTP（RFC 6238）、手动输入及浏览器二维码扫描，并将账户同步到 Cloudflare KV。Pages 控制台通过 Advanced Mode `_worker.js` 上传部署。

## Pages 拖放部署

GitHub Actions 工作流 `.github/workflows/deploy-pages.yml` 在推送到 `master` 或手动运行时生成包含 `index.html`、`_worker.js` 和 `_headers` 的 Artifact。下载并解压 `cloudflare-pages-package.zip`，把三个文件一起拖放到 Cloudflare Pages 的 **Upload assets**；不能只上传 HTML。

Pages 项目 **Settings → Functions → Bindings** 中绑定 KV namespace：变量名 `AUTH_KV`。在 **Settings → Variables and Secrets** 配置 `ALLOW_REGISTRATION`（默认关闭）：

- `false`：禁止新用户注册，但已有账户仍可登录。
- `true`：允许注册。建议只在创建初始账户时临时开启，注册后关闭并重新部署。

未配置该变量时后端默认拒绝注册。Wrangler 部署配置中的默认值也是 `false`。

## WebDAV 备份与恢复

登录后打开 **备份/恢复**，输入 WebDAV 目录 HTTPS 地址（程序会在目录下使用 `authenticator-backup.json`）或以 `.json` 结尾的完整文件地址、WebDAV 用户名/密码，以及至少 12 位的备份加密密码。备份在浏览器用 PBKDF2-SHA-256 + AES-GCM 加密后再经 Worker 上传；恢复时先下载，再在浏览器解密。WebDAV 服务必须支持 HTTPS、Basic Auth、PUT 和 GET，目标目录需事先存在。

勾选“自动备份账户变更”并成功执行一次备份后，WebDAV 地址、用户名、WebDAV 密码和备份密码会用应用 AES-GCM 密钥加密保存到 KV 的 `webdav:<用户名>` 项。后续登录会自动读取，账户变更后自动备份；无需换设备后重新输入。可在备份面板删除保存的设置。加密密钥也在同一个 KV namespace，因此拥有 namespace 读取权限的运维人员可取得密钥并解密这些设置。备份密码遗失后无法恢复 WebDAV 备份；请妥善保管凭据并使用可信的 WebDAV 服务。

## 数据与安全

账户数据按用户名隔离，在 KV 中使用 AES-GCM 加密；加密密钥自动随机生成并保存在同一 KV namespace。登录使用 HttpOnly、Secure、SameSite=Strict 签名 Cookie，不为每个会话创建 KV 项。登录账户添加/删除 TOTP 项后会同步写回 KV。TOTP 密钥属于敏感信息，建议备份并限制 KV namespace 的访问权限。

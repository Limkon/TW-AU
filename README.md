# Cloudflare Pages TOTP Authenticator

本项目是浏览器两步验证器，支持 TOTP（RFC 6238）、手动输入及浏览器二维码扫描，并将账户同步到 Cloudflare KV。Pages 控制台通过 Advanced Mode `_worker.js` 上传部署。

## 普通 Node.js 服务器部署

项目提供 Linux/systemd 一键安装脚本。服务器需预先安装 Node.js 20+，以 root 执行：

```sh
curl -fsSL https://raw.githubusercontent.com/Limkon/TW-AU/master/install.sh | sudo bash
```

脚本会下载当前 `master`、安装到 `/opt/tw-au`、创建专用系统用户、配置并启动 systemd 服务。重复执行可更新程序；已有 `/etc/tw-au.env` 配置不会被覆盖。生产环境仍需在前面配置 HTTPS 反向代理。

也可以不用 systemd 手动运行。项目提供无额外依赖的 Node.js 适配器，复用同一套登录、TOTP、WebDAV 和 API 逻辑。要求 Node.js 20 或更高版本：

```sh
ALLOW_REGISTRATION=false PORT=3000 npm start
```

默认监听 `0.0.0.0:3000`，在 `http://服务器:3000` 提供网页与 API。生产环境请配置 HTTPS 反向代理（会话 Cookie 使用 `Secure`），并确保代理正确转发请求。注册默认关闭；首次建号时临时设 `ALLOW_REGISTRATION=true`，注册后改回 `false` 并重启。可通过 `PORT`、`HOST`、`DATA_DIR` 环境变量指定端口、监听地址和数据目录。

Node 适配器用文件系统实现 KV：默认写入 `./data/kv/`，每个 KV 项以独立文件原子更新，可跨进程重启保留。请把该目录放在持久磁盘并纳入备份，限制系统用户权限；它包含密钥、用户资料和加密数据。建议只运行一个服务实例共享该目录；多实例/水平扩容时改用共享数据库或 Cloudflare KV。WebDAV 备份和浏览器功能与 Pages 版一致。

## Pages 拖放部署

GitHub Actions 工作流 `.github/workflows/deploy-pages.yml` 在推送到 `master` 或手动运行时生成包含 `index.html`、`_worker.js` 和 `_headers` 的 Artifact。下载并解压 `cloudflare-pages-package.zip`，把三个文件一起拖放到 Cloudflare Pages 的 **Upload assets**；不能只上传 HTML。

Pages 项目 **Settings → Functions → Bindings** 中绑定 KV namespace：变量名 `AUTH_KV`。在 **Settings → Variables and Secrets** 配置 `ALLOW_REGISTRATION`（默认关闭）：

- `false`：禁止新用户注册，但已有账户仍可登录。
- `true`：允许注册。建议只在创建初始账户时临时开启，注册后关闭并重新部署。

未配置该变量时后端默认拒绝注册。Wrangler 部署配置中的默认值也是 `false`。

## WebDAV 备份与恢复

登录后打开 **备份/恢复**，输入 WebDAV 目录 HTTPS 地址（程序会在目录下使用 `authenticator-backup.json`）或以 `.json` 结尾的完整文件地址、WebDAV 用户名/密码，以及至少 12 位的备份加密密码。备份在浏览器用 PBKDF2-SHA-256 + AES-GCM 加密后再经 Worker 上传；恢复时先下载，再在浏览器解密。WebDAV 服务必须支持 HTTPS、Basic Auth、PUT 和 GET，目标目录需事先存在。为避免认证后的 Worker 成为内网请求代理，部署前必须设置 `WEBDAV_ALLOWED_HOSTS`，值为逗号分隔的精确可信主机名（例如 `dav.example.com,dav2.example.net`，不含协议、路径或通配符）；未配置时 WebDAV 请求默认拒绝。Pages 在 **Settings → Variables and Secrets** 配置该变量；Node 部署在 `/etc/tw-au.env` 配置后重启服务。IP 字面地址、本机名及常见私有网络域名始终拒绝；仅将 DNS 由你信任并控制的 WebDAV 主机加入白名单。

勾选“自动备份账户变更”并成功执行一次备份后，WebDAV 地址、用户名、WebDAV 密码和备份密码会用应用 AES-GCM 密钥加密保存到 KV 的 `webdav:<用户名>` 项。后续登录会自动读取，账户变更后自动备份；无需换设备后重新输入。可在备份面板删除保存的设置。加密密钥也在同一个 KV namespace，因此拥有 namespace 读取权限的运维人员可取得密钥并解密这些设置。备份密码遗失后无法恢复 WebDAV 备份；请妥善保管凭据并使用可信的 WebDAV 服务。

## 页面防窥（非系统级防截屏）

页面默认覆盖全屏毛玻璃蒙板；在 1.5 秒内交替触发鼠标活动与键盘按键后，页面临时清晰显示 4 秒，持续交替操作可续时。窗口失焦或切到后台会立即重新遮挡，打印时也会隐藏内容。登录后页面另显示带用户名的浅色水印。这只能降低旁观和随手分享截图的风险。网页无法阻止操作系统、浏览器扩展、远程桌面或外部设备截取屏幕；验证码在页面处于前台时仍可被截图读取，请勿将其视为真正的 DRM/截屏阻断。

## 数据与安全

账户数据按用户名隔离，在 KV 中使用 AES-GCM 加密；加密密钥自动随机生成并保存在同一 KV namespace。登录使用 HttpOnly、Secure、SameSite=Strict 签名 Cookie，不为每个会话创建 KV 项；登录错误按客户端 IP 限制为每 15 分钟最多 10 次，超限返回 HTTP 429。Cloudflare KV 的分布式计数在并发请求下属于尽力限速，不能替代边缘 WAF/速率规则。登录账户添加/删除 TOTP 项后会同步写回 KV。TOTP 密钥属于敏感信息，建议备份并限制 KV namespace 的访问权限。

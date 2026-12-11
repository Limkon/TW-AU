# Cloudflare Pages TOTP Authenticator

本项目是浏览器两步验证器，支持 TOTP（RFC 6238）、手动输入及浏览器二维码扫描。账户通过同源 API 加密保存到部署配置的存储：Cloudflare Pages 使用 KV，普通 Node.js 部署使用服务器本地文件。Pages 控制台通过 Advanced Mode `_worker.js` 上传部署。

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

默认监听 `0.0.0.0:3000`，在 `http://服务器:3000` 提供网页与 API。生产环境请配置 HTTPS 反向代理（会话 Cookie 使用 `Secure`），并确保代理正确转发请求。首次部署且没有用户时，登录页会直接提供首个账户设置，不需要开启注册；首个用户名和密码需输入，密码必须确认两次。后续注册默认关闭；需额外开放注册时设置 `ALLOW_REGISTRATION=true`。可通过 `PORT`、`HOST`、`DATA_DIR` 环境变量指定端口、监听地址和数据目录。

Node 适配器使用文件系统实现存储接口：默认写入 `./data/kv/`，每个存储项以独立文件原子更新，可跨进程重启保留。请把该目录放在持久磁盘并纳入备份，限制系统用户权限；它包含密钥、用户资料和加密数据。建议只运行一个服务实例共享该目录；多实例/水平扩容时改用共享数据库或 Cloudflare KV。WebDAV 备份和浏览器功能与 Pages 版一致。

## Pages 拖放部署

GitHub Actions 工作流 `.github/workflows/deploy-pages.yml` 在推送到 `master` 或手动运行时生成包含 `index.html`、`_worker.js` 和 `_headers` 的 Artifact。下载并解压 `cloudflare-pages-package.zip`，把三个文件一起拖放到 Cloudflare Pages 的 **Upload assets**；不能只上传 HTML。

Pages 项目 **Settings → Functions → Bindings** 中绑定 KV namespace：变量名 `AUTH_KV`。首次部署且检测到没有用户时，登录页会直接提供首个账户设置，不需修改变量；用户名和密码需输入，密码必须确认两次。完成初始设置后，在 **Settings → Variables and Secrets** 配置 `ALLOW_REGISTRATION`（默认关闭）：

- `false`：禁止新用户注册，但已有账户仍可登录。
- `true`：允许初始账户之后的新用户注册；仅在确实需要时开启，使用后建议关闭并重新部署。

初始账户创建后，未配置该变量时后端默认拒绝后续注册。Wrangler 部署配置中的默认值也是 `false`。

## WebDAV 备份与恢复

登录后打开 **备份/恢复**，可设置一个或两个 WebDAV 目标；每个目标填写 HTTPS 目录地址（目录下使用 `authenticator-backup.json`）或以 `.json` 结尾的完整文件地址，以及各自的用户名/密码。两份备份共用一个至少 12 位的加密密码。备份在浏览器用 PBKDF2-SHA-256 + AES-GCM 加密后再经 Worker 上传；自动备份会尝试写入所有已配置目标，页面会报告部分失败；恢复时可选择任一目标。WebDAV 服务必须支持 HTTPS、Basic Auth、PUT 和 GET，目标目录需事先存在。WebDAV URL 必须使用 HTTPS，不能在 URL 中嵌入凭据；IP 字面地址、本机名及常见私有网络域名会被拒绝。双目标提供的是冗余，不会增强加密强度；建议选不同服务提供商，并妥善保管共同的备份密码。

勾选“自动备份账户变更”并成功执行一次备份后，所有 WebDAV 目标地址及各自凭据、共用备份密码会用应用 AES-GCM 密钥加密后保存到当前部署的应用存储中。Cloudflare Pages 部署将这些设置和密钥放在绑定的 KV namespace；Node.js 部署则写入本地数据目录。后续登录会自动读取，账户变更后自动备份；无需换浏览器重新输入。可在备份面板删除已保存的设置。拥有对应存储读取权限的运维人员也可取得应用密钥并解密这些设置。备份密码遗失后无法恢复 WebDAV 备份；请妥善保管凭据并使用可信的 WebDAV 服务。

## 页面防窥（非系统级防截屏）

每个账户的验证码默认隐藏；桌面端单击或触屏轻触对应账户卡片时，只显示该账户验证码 5 秒，随后自动隐藏。切换标签页或窗口失焦时也会立即隐藏。页面闲置 5 分钟后自动退出会话并要求重新登录；同一浏览器中的其他标签页也会同步锁定，刷新页面不会绕过锁定。网页无法阻止操作系统、浏览器扩展、远程桌面或外部设备截取屏幕；验证码在页面处于前台时仍可能被截图读取。

## 数据与安全

账户数据按用户名隔离，并使用 AES-GCM 加密；密钥保存在同一部署存储中。Cloudflare Pages 使用绑定的 KV namespace，Node.js 使用 `DATA_DIR` 指定的本地目录。登录使用 HttpOnly、Secure、SameSite=Strict 签名 Cookie，不为每个会话单独存储服务端记录；登录错误按客户端 IP 限制为每 15 分钟最多 10 次，超限返回 HTTP 429。Cloudflare KV 的分布式计数在并发请求下属于尽力限速，不能替代边缘 WAF/速率规则。登录账户添加 TOTP 项后会同步写回部署存储；删除单项或通过恢复备份移除已有账户，必须再次输入当前登录密码验证。TOTP 密钥属于敏感信息，建议备份数据目录或限制 KV namespace 的访问权限。

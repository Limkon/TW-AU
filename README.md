# Cloudflare Pages TOTP Authenticator

本项目是浏览器两步验证器，支持 TOTP（RFC 6238）、手动输入及浏览器二维码扫描。账户通过同源 API 加密保存到部署配置的存储：Cloudflare Pages 使用 KV，普通 Node.js 部署使用服务器本地文件。Pages 控制台通过 Advanced Mode `_worker.js` 上传部署。

## 普通 Node.js 服务器部署

项目提供 Linux 一键安装脚本。服务器需预先安装 Node.js 20+。有 root 权限时可安装为系统级 systemd 服务：

```sh
curl -fsSL https://raw.githubusercontent.com/Limkon/TW-AU/master/install.sh | sudo bash
```

没有 root 权限的普通账号可安装到自己的 home 目录，无需 sudo：

```sh
curl -fsSL https://raw.githubusercontent.com/Limkon/TW-AU/master/install.sh | bash -s -- --user
```

若使用 Alwaysdata 等托管面板管理 Node.js 网站，可在目标目录（例如 `/home/xio`）运行托管安装模式。它把项目文件和 `.tw-au.env` 配置文件直接放在当前目录，不创建 `~/.config` 目录，也不启动第二个后台进程；面板可用 `npm start` 启动：

```sh
curl -fsSL https://raw.githubusercontent.com/Limkon/TW-AU/master/install.sh | bash -s -- --user-managed
```

系统级模式安装到 `/opt/tw-au`，创建专用系统用户并使用 `/etc/tw-au.env`。`--user` 模式安装到 `~/.local/share/tw-au/app`，数据位于 `~/.local/state/tw-au/kv`，配置位于 `~/.config/tw-au.env`，权限仅限当前用户；Node 适配器启动时会优先读取应用目录中的 `.tw-au.env`，再回退到 `~/.config/tw-au.env`；仅补充运行环境中尚未设置的变量，因此托管面板可直接运行 `npm start`，无需手工复制密钥。平台注入的 `HOST` 和 `PORT` 优先保留。如果可用则创建并启动 `systemd --user` 服务，否则尝试以当前用户后台启动并写日志到状态目录。重复运行可更新程序，已有自定义配置会保留；安装脚本会把旧默认 HOST=127.0.0.1 和 PORT=3000 迁移为 0.0.0.0 和 8100。若服务器清理用户后台进程或不允许绑定端口，请使用主机商提供的 Node.js 应用管理器/进程管理器，并确认反向代理转发到配置的本机端口。

也可以不用 systemd 手动运行。项目提供无额外依赖的 Node.js 适配器，复用同一套登录、TOTP、备份存储源和 API 逻辑。要求 Node.js 20 或更高版本。首次使用时生成密钥和初始化令牌，将输出保存到仅管理员可读的环境文件；之后每次启动必须复用相同值：

```sh
node -e "console.log('ENCRYPTION_KEY='+require('node:crypto').randomBytes(32).toString('base64url'))"
node -e "console.log('INITIAL_ADMIN_TOKEN='+require('node:crypto').randomBytes(32).toString('base64url'))"
# 在受保护的环境文件中设置两条生成值，并设置 INITIAL_ADMIN_USERNAME=admin
ALLOW_REGISTRATION=false PORT=8100 npm start
```

默认监听 `0.0.0.0:8100`，即所有网卡；能否从外网访问还取决于主机商防火墙和安全组是否开放 8100。会话 Cookie 使用 `Secure`，生产环境应通过 HTTPS 反向代理访问，不建议直接以 HTTP 暴露公网。反向代理可转发到 `http://127.0.0.1:8100`。首次部署必须先配置 `ENCRYPTION_KEY`（32 字节随机密钥的 base64url 编码）、`INITIAL_ADMIN_USERNAME` 和 `INITIAL_ADMIN_TOKEN`（至少 32 个字符的随机令牌），登录页才会开放管理员初始化；初始用户名固定为配置值，创建账户时还需输入初始化令牌。密钥与令牌应作为环境变量/Secret 保存，不要提交到 Git。已有部署若 KV 中已存在 `system:encryption-key`，可暂不设置 `ENCRYPTION_KEY` 继续使用旧密钥；若设置，必须与现有密钥完全一致。密钥变更会使已加密账户和备份设置无法读取。首个管理员创建成功后，建议移除初始化令牌。后续注册默认关闭；需额外开放注册时设置 `ALLOW_REGISTRATION=true`。默认端口为 `8100`；已有安装如配置文件中仍是旧默认 `PORT=3000` 或 `HOST=127.0.0.1`，重新运行安装脚本会分别迁移到 `8100` 和 `0.0.0.0`，自定义值不会被改动。手动部署请自行将环境文件中的 `PORT` 改为 `8100` 并重启服务。也可通过 `PORT`、`HOST`、`DATA_DIR` 环境变量指定端口、监听地址和数据目录。Node.js 服务位于反向代理后时，可用 `TRUST_PROXY_IPS` 明确列出可信代理的 IP（逗号分隔）；只有 TCP 对端匹配时才采用 `X-Forwarded-For` 最右侧有效 IP。仅在应用端口无法被不可信来源直接访问、且代理会正确覆盖或追加该头时启用。默认不信任转发头。

Node 适配器使用文件系统实现存储接口：默认写入 `./data/kv/`，每个存储项以独立文件原子更新，可跨进程重启保留。请把该目录放在持久磁盘并纳入备份，限制系统用户权限；它包含密钥、用户资料和加密数据。建议只运行一个服务实例共享该目录；多实例/水平扩容时改用共享数据库或 Cloudflare KV。多类型备份存储源和浏览器功能与 Pages 版一致。

## Pages 拖放部署

GitHub Actions 工作流 `.github/workflows/deploy-pages.yml` 在推送到 `master` 或手动运行时生成包含 `index.html`、`_worker.js` 和 `_headers` 的 Artifact。下载并解压 `cloudflare-pages-package.zip`，把三个文件一起拖放到 Cloudflare Pages 的 **Upload assets**；不能只上传 HTML。

Pages 项目 **Settings → Functions → Bindings** 中绑定 KV namespace：变量名 `AUTH_KV`。全新部署还须在 **Settings → Variables and Secrets** 配置 `ENCRYPTION_KEY`（Secret）、`INITIAL_ADMIN_TOKEN`（Secret，至少 32 个随机字符）和 `INITIAL_ADMIN_USERNAME`（普通变量，例如 `admin`）。可用 `node -e "console.log(require('node:crypto').randomBytes(32).toString('base64url'))"` 生成随机值。保存后重新部署，再在登录页使用固定管理员用户名、初始化令牌和密码创建首个账户。创建成功后建议移除 `INITIAL_ADMIN_TOKEN`。已有部署若 KV 中已有 `system:encryption-key`，不必新设 `ENCRYPTION_KEY`；如果设置，必须与 KV 中现有密钥一致。之后在 **Settings → Variables and Secrets** 配置 `ALLOW_REGISTRATION`（默认关闭）：

- `false`：禁止新用户注册，但已有账户仍可登录。
- `true`：允许初始账户之后的新用户注册；仅在确实需要时开启，使用后建议关闭并重新部署。

初始账户创建后，未配置该变量时后端默认拒绝后续注册。Wrangler 部署配置中的默认值也是 `false`。

## 加密备份与存储源

登录后打开 **备份/恢复**，可添加任意数量的 WebDAV、S3 对象存储、Telegram Bot 或 Cloudflare R2 存储源；列表中可编辑、启用/停用或删除来源。S3 支持自定义 HTTPS Endpoint、Region、Bucket、对象前缀和访问密钥；Cloudflare R2 采用 S3 API 与 Account ID。WebDAV 使用 HTTPS 目录或 `.json` 文件地址及各自凭据；Telegram 使用 Bot Token 与 Chat ID。所有副本使用同一个至少 12 位的加密密码。备份在浏览器使用 PBKDF2-SHA-256 + AES-GCM 加密后上传；自动备份会尝试所有启用的来源并报告部分失败；恢复时可选择任一来源。WebDAV 地址、S3 Endpoint 必须是公网 HTTPS 地址，禁止嵌入 URL 凭据及 IP/本机/私有网络主机。Cloudflare R2 和兼容 S3 的对象存储依赖服务商支持标准 S3 SigV4、PUT/GET 和所需 Bucket 权限。多个来源提供冗余，不会增强加密强度；请妥善保管共同备份密码和存储凭据。

保存存储源并开启自动备份后，所有来源配置及凭据、共用备份密码会用应用 AES-GCM 密钥加密后保存到当前部署的应用存储中。Cloudflare Pages 部署将这些设置和密钥放在绑定的 KV namespace；Node.js 部署则写入本地数据目录。后续登录会自动读取，账户变更后自动备份；无需换浏览器重新输入。可在备份面板删除已保存的设置。拥有对应存储读取权限的运维人员也可取得应用密钥并解密这些设置。备份密码遗失后无法解密任何存储源中的备份；请妥善保管备份密码和各存储服务凭据。存储源数量不设应用级上限，实际可保存数量仍受部署平台的配置存储容量约束。

## 页面防窥（非系统级防截屏）

每个账户的验证码默认隐藏；桌面端单击或触屏轻触对应账户卡片时，只显示该账户验证码 5 秒，随后自动隐藏。切换标签页或窗口失焦时也会立即隐藏。页面闲置 5 分钟后自动退出会话并要求重新登录；同一浏览器中的其他标签页也会同步锁定，刷新页面不会绕过锁定。网页无法阻止操作系统、浏览器扩展、远程桌面或外部设备截取屏幕；验证码在页面处于前台时仍可能被截图读取。

## 数据与安全

账户数据按用户名隔离，并使用 AES-GCM 加密；推荐使用稳定的 `ENCRYPTION_KEY` 部署 Secret，兼容旧部署时也可从应用存储读取已有密钥。Cloudflare Pages 使用绑定的 KV namespace，Node.js 使用 `DATA_DIR` 指定的本地目录。登录使用 HttpOnly、Secure、SameSite=Strict 签名 Cookie，不为每个会话单独存储服务端记录；登录错误和注册请求分别按客户端 IP 限制为每 15 分钟最多 10 次，超限返回 HTTP 429。Cloudflare KV 的分布式计数在并发请求下属于尽力限速，不能替代边缘 WAF/速率规则。首次注册另受初始化令牌与固定管理员用户名约束。登录账户添加 TOTP 项后会同步写回部署存储；删除单项或通过恢复备份移除已有账户，必须再次输入当前登录密码验证。TOTP 密钥属于敏感信息，建议备份数据目录或限制 KV namespace 的访问权限。

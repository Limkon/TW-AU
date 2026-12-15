# Cloudflare Pages TOTP Authenticator

本项目是浏览器两步验证器，支持 TOTP（RFC 6238）、手动输入及浏览器二维码扫描。账户通过同源 API 加密保存到部署配置的存储：Cloudflare Pages 使用 KV，普通 Node.js 部署使用服务器本地文件。Pages 控制台通过 Advanced Mode `_worker.js` 上传部署。

## 普通 Node.js 服务器部署

项目提供 Linux 一键安装脚本。服务器需预先安装 Node.js 20+。有 root 权限时可安装为系统级 systemd 服务：

```sh
curl -fsSL https://raw.githubusercontent.com/Limkon/TW-AU/master/install.sh | sudo bash
```

没有 root 权限时，直接在希望放置项目文件的当前目录运行安装脚本即可；脚本会根据权限自动选用托管模式，不要求固定用户名或路径：

```sh
curl -fsSL https://raw.githubusercontent.com/Limkon/TW-AU/master/install.sh | bash
```

也可显式指定托管模式：

```sh
curl -fsSL https://raw.githubusercontent.com/Limkon/TW-AU/master/install.sh | bash -s -- --user-managed
```

例如在 `/home/xio` 执行，项目源码和 `.tw-au.env` 就放在 `/home/xio`；托管模式不创建 `~/.config`，也不启动第二个后台进程，面板直接运行 `npm start` 即可。持久数据保存在用户状态目录。若希望传统用户级后台服务安装到 XDG 目录，请使用 `--user-service`。
系统级模式安装到 `/opt/tw-au`，创建专用系统用户并使用 `/etc/tw-au.env`。传统 `--user-service` 模式安装到 `~/.local/share/tw-au/app`，使用 `~/.config/tw-au.env` 和 `~/.local/state/tw-au/kv`；Node 适配器会优先读取应用目录中的 `.tw-au.env`，再回退到 XDG 配置文件，并保留面板注入的 `HOST`、`PORT`。

也可以不用 systemd 手动运行。项目提供无额外依赖的 Node.js 适配器，复用同一套登录、TOTP、备份存储源和 API 逻辑。要求 Node.js 20 或更高版本。首次使用时生成密钥并保存到仅管理员可读的环境文件；之后每次启动必须复用相同密钥：

```sh
node -e "console.log('ENCRYPTION_KEY='+require('node:crypto').randomBytes(32).toString('base64url'))"
# 在受保护的环境文件中设置 ENCRYPTION_KEY；INITIAL_ADMIN_USERNAME 可选，用于预填用户名
ALLOW_REGISTRATION=false PORT=8100 npm start
```

默认监听 `0.0.0.0:8100`，即所有网卡；能否从外网访问还取决于主机商防火墙和安全组是否开放 8100。会话 Cookie 使用 `Secure`，生产环境应通过 HTTPS 反向代理访问，不建议直接以 HTTP 暴露公网。反向代理可转发到 `http://127.0.0.1:8100`。首次部署必须配置 `ENCRYPTION_KEY`（32 字节随机密钥的 base64url 编码）登录页才会开放管理员初始化。Node 安装脚本仍会在配置文件中生成 `INITIAL_ADMIN_TOKEN`（仅为兼容旧配置保留，当前首次注册不使用该令牌）。用户名可在页面自选，`INITIAL_ADMIN_USERNAME` 仅用于预填默认用户名。已有部署若 KV 中已存在 `system:encryption-key`，可暂不设置 `ENCRYPTION_KEY` 继续使用旧密钥；若设置，必须与现有密钥完全一致。密钥变更会使已加密账户和备份设置无法读取。后续注册默认关闭；需额外开放注册时设置 `ALLOW_REGISTRATION=true`。默认端口为 `8100`；已有安装如配置文件中仍是旧默认 `PORT=3000` 或 `HOST=127.0.0.1`，重新运行安装脚本会分别迁移到 `8100` 和 `0.0.0.0`，自定义值不会被改动。手动部署请自行将环境文件中的 `PORT` 改为 `8100` 并重启服务。也可通过 `PORT`、`HOST`、`DATA_DIR` 环境变量指定端口、监听地址和数据目录。Node.js 服务位于反向代理后时，可用 `TRUST_PROXY_IPS` 明确列出可信代理的 IP（逗号分隔）；只有 TCP 对端匹配时才采用 `X-Forwarded-For` 最右侧有效 IP。仅在应用端口无法被不可信来源直接访问、且代理会正确覆盖或追加该头时启用。默认不信任转发头。

Node 适配器使用文件系统实现存储接口：默认写入 `./data/kv/`，每个存储项以独立文件原子更新，可跨进程重启保留。请把该目录放在持久磁盘并纳入备份，限制系统用户权限；它包含密钥、用户资料和加密数据。建议只运行一个服务实例共享该目录；多实例/水平扩容时改用共享数据库或 Cloudflare KV。多类型备份存储源和浏览器功能与 Pages 版一致。

## Pages 拖放部署

GitHub Actions 工作流 `.github/workflows/deploy-pages.yml` 在推送到 `master` 或手动运行时生成包含 `index.html`、`_worker.js` 和 `_headers` 的 Artifact。下载并解压 `cloudflare-pages-package.zip`，把三个文件一起拖放到 Cloudflare Pages 的 **Upload assets**；不能只上传 HTML。

Pages 项目 **Settings → Functions → Bindings** 中绑定 KV namespace：变量名 `AUTH_KV`。全新部署还须在 **Settings → Variables and Secrets** 配置 `ENCRYPTION_KEY`（Secret）。保存后重新部署，在登录页自选用户名和密码创建首个账户；首次注册无需配置或输入初始化令牌。已有部署若 KV 中已有 `system:encryption-key`，不必新设 `ENCRYPTION_KEY`；如果设置，必须与 KV 中现有密钥一致。之后在 **Settings → Variables and Secrets** 配置 `ALLOW_REGISTRATION`（默认关闭）：

- `false`：禁止新用户注册，但已有账户仍可登录。
- `true`：允许初始账户之后的新用户注册；仅在确实需要时开启，使用后建议关闭并重新部署。

初始账户创建后，未配置该变量时后端默认拒绝后续注册。Wrangler 部署配置中的默认值也是 `false`。

## 加密备份与存储源

登录后打开 **备份/恢复**，可添加任意数量的 WebDAV、S3 对象存储、Telegram Bot 或 Cloudflare R2 存储源；列表中可编辑、启用/停用或删除来源。S3 支持自定义 HTTPS Endpoint、Region、Bucket、对象前缀和访问密钥；Cloudflare R2 采用 S3 API 与 Account ID。WebDAV 使用 HTTPS 目录或 `.json` 文件地址及各自凭据；Telegram 使用 Bot Token 与 Chat ID。所有副本使用同一个至少 12 位的加密密码。备份在浏览器使用 PBKDF2-SHA-256 + AES-GCM 加密后上传，也可加密下载为本地 JSON 文件；可从任一存储源或本地文件恢复。恢复/解密均需使用创建备份时相同的备份密码。自动备份会尝试所有启用的来源并报告部分失败。WebDAV 地址、S3 Endpoint 必须是公网 HTTPS 地址，禁止嵌入 URL 凭据及 IP/本机/私有网络主机。当前会拦截常见的私网主机名和 IP 字面量，但不会将自定义域名解析后固定到公网 IP；Node 部署不要让不可信用户配置存储源，并建议用防火墙限制应用出站网络。Cloudflare R2 和兼容 S3 的对象存储依赖服务商支持标准 S3 SigV4、PUT/GET 和所需 Bucket 权限。多个来源提供冗余，不会增强加密强度；请妥善保管共同备份密码和存储凭据。

WebDAV 每次备份先覆盖同一个临时 JSON 文件，回读并比对完整内容后，再通过 WebDAV `MOVE` 替换固定备份文件，并回读最终目标；同一页面内的自动与手动备份会排队执行，避免同时写临时文件。若上传或临时文件校验失败，旧文件不会被主动删除；若服务器明确拒绝 `MOVE`，程序只在临时文件校验成功后才降级为直接 `PUT`，并回读校验正式文件。降级 `PUT` 中断时，临时文件会保留，恢复流程会在正式文件无法解密时尝试临时文件。MOVE 请求结果不确定时需检查远端文件。此流程仍不能保证所有 WebDAV 实现的原子性；建议保留其他独立副本。

保存存储源并开启自动备份后，所有来源配置及凭据、共用备份密码会用应用 AES-GCM 密钥加密后保存到当前部署的应用存储中。Cloudflare Pages 部署将这些设置和密钥放在绑定的 KV namespace；Node.js 部署则写入本地数据目录。后续登录会自动读取，账户变更后自动备份；无需换浏览器重新输入。可在备份面板删除已保存的设置。拥有对应存储读取权限的运维人员也可取得应用密钥并解密这些设置。备份密码遗失后无法解密任何存储源中的备份；请妥善保管备份密码和各存储服务凭据。存储源数量不设应用级上限，实际可保存数量仍受部署平台的配置存储容量约束。

## 页面防窥（非系统级防截屏）

每个账户的验证码默认隐藏；桌面端单击或触屏轻触对应账户卡片时，只显示该账户验证码 5 秒，随后自动隐藏。切换标签页或窗口失焦时也会立即隐藏。页面连续 5 分钟无操作（包括关闭页面期间）后自动退出会话并要求重新登录；同一浏览器中的其他标签页也会同步锁定，刷新或重新打开页面不会绕过锁定。网页无法阻止操作系统、浏览器扩展、远程桌面或外部设备截取屏幕；验证码在页面处于前台时仍可能被截图读取。

## 数据与安全

账户数据按用户名隔离，并使用 AES-GCM 加密；推荐使用稳定的 `ENCRYPTION_KEY` 部署 Secret，兼容旧部署时也可从应用存储读取已有密钥。Cloudflare Pages 使用绑定的 KV namespace，Node.js 使用 `DATA_DIR` 指定的本地目录。登录使用 HttpOnly、Secure、SameSite=Strict 签名 Cookie，不为每个会话单独存储服务端记录；登录错误和注册请求分别按客户端 IP 限制为每 15 分钟最多 10 次，超限返回 HTTP 429。Cloudflare KV 的分布式计数在并发请求下属于尽力限速，不能替代边缘 WAF/速率规则。首次注册由第一个成功创建账户的人获得管理员权限，用户名由该用户自行选择；无需输入初始化令牌。应用在同一 Worker 实例内串行化首次注册；但 KV 不提供跨实例原子“只创建一次”操作，多实例/隔离同时处理首次注册仍可能产生竞态。生产环境应在首次设置时限制部署访问，直至账户创建完成。登录账户添加 TOTP 项后会同步写回部署存储；删除单项或通过恢复备份移除已有账户，必须再次输入当前登录密码验证。TOTP 密钥属于敏感信息，建议备份数据目录或限制 KV namespace 的访问权限。

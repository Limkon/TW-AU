#!/usr/bin/env bash
set -Eeuo pipefail

REPO="https://codeload.github.com/Limkon/TW-AU/tar.gz/refs/heads/master"
APP_DIR="/opt/tw-au"
STATE_DIR="/var/lib/tw-au"
SERVICE="tw-au"
ENV_FILE="/etc/tw-au.env"
SERVICE_FILE="/etc/systemd/system/tw-au.service"

fail() { echo "安装失败：$*" >&2; exit 1; }
[[ "$(uname -s)" == Linux ]] || fail "此脚本仅支持 Linux。"
[[ ${EUID:-$(id -u)} -eq 0 ]] || fail "请使用 sudo 运行：curl -fsSL https://raw.githubusercontent.com/Limkon/TW-AU/master/install.sh | sudo bash"
command -v node >/dev/null || fail "未检测到 Node.js。请先安装 Node.js 20 或更高版本。"
command -v curl >/dev/null || fail "缺少 curl。"
command -v tar >/dev/null || fail "缺少 tar。"
command -v systemctl >/dev/null || fail "系统未使用 systemd；请手动运行 node node-server.mjs。"

NODE_BIN="$(command -v node)"
NODE_MAJOR="$(node -p 'Number(process.versions.node.split(".")[0])')"
(( NODE_MAJOR >= 20 )) || fail "需要 Node.js 20 或更高版本；当前版本为 $(node --version)。"

TMP_DIR="$(mktemp -d)"
trap 'rm -rf "$TMP_DIR"' EXIT
mkdir -p "$TMP_DIR/source"
curl --fail --silent --show-error --location "$REPO" | tar -xz --strip-components=1 -C "$TMP_DIR/source"
[[ -f "$TMP_DIR/source/node-server.mjs" && -f "$TMP_DIR/source/worker.js" ]] || fail "下载的源码包不完整。"

if ! id -u "$SERVICE" >/dev/null 2>&1; then
  useradd --system --home-dir "$STATE_DIR" --shell /usr/sbin/nologin "$SERVICE"
fi
install -d -o root -g root -m 0755 "$APP_DIR"
cp -a "$TMP_DIR/source/." "$APP_DIR/"
chown -R root:root "$APP_DIR"
install -d -o "$SERVICE" -g "$SERVICE" -m 0700 "$STATE_DIR" "$STATE_DIR/kv"

if [[ ! -f "$ENV_FILE" ]]; then
  cat > "$ENV_FILE" <<'EOF'
HOST=127.0.0.1
PORT=3000
DATA_DIR=/var/lib/tw-au/kv
ALLOW_REGISTRATION=false
SESSION_DAYS=7
WEBDAV_ALLOWED_HOSTS=
EOF
  chmod 0600 "$ENV_FILE"
fi

cat > "$SERVICE_FILE" <<EOF
[Unit]
Description=TW-AU TOTP Authenticator
After=network.target

[Service]
Type=simple
User=$SERVICE
Group=$SERVICE
WorkingDirectory=$APP_DIR
EnvironmentFile=$ENV_FILE
ExecStart=$NODE_BIN $APP_DIR/node-server.mjs
Restart=on-failure
RestartSec=3
UMask=0077
NoNewPrivileges=true
PrivateTmp=true
ProtectSystem=strict
ProtectHome=true
ReadWritePaths=$STATE_DIR

[Install]
WantedBy=multi-user.target
EOF
chmod 0644 "$SERVICE_FILE"
systemctl daemon-reload
systemctl enable "$SERVICE"
if systemctl is-active --quiet "$SERVICE"; then
  systemctl restart "$SERVICE"
else
  systemctl start "$SERVICE"
fi

cat <<EOF
安装完成。
服务：systemctl status $SERVICE
本机地址：http://127.0.0.1:3000
持久数据：$STATE_DIR/kv
配置文件：$ENV_FILE

生产环境请在前面配置 HTTPS 反向代理（例如 Caddy/Nginx）并转发到 127.0.0.1:3000。
默认禁止注册；需创建账户时，在 $ENV_FILE 中临时设 ALLOW_REGISTRATION=true，执行 systemctl restart $SERVICE，注册后改回 false 并再次重启。
EOF

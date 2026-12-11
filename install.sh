#!/usr/bin/env bash
set -Eeuo pipefail
umask 077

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
  ENCRYPTION_KEY="$(node -e 'process.stdout.write(require("node:crypto").randomBytes(32).toString("base64url"))')"
  INITIAL_ADMIN_TOKEN="$(node -e 'process.stdout.write(require("node:crypto").randomBytes(32).toString("base64url"))')"
  cat > "$ENV_FILE" <<EOF
HOST=127.0.0.1
PORT=3000
DATA_DIR=/var/lib/tw-au/kv
ALLOW_REGISTRATION=false
SESSION_DAYS=7
INITIAL_ADMIN_USERNAME=admin
INITIAL_ADMIN_TOKEN=$INITIAL_ADMIN_TOKEN
ENCRYPTION_KEY=$ENCRYPTION_KEY
EOF
  chmod 0600 "$ENV_FILE"
fi

if ! grep -q '^INITIAL_ADMIN_USERNAME=' "$ENV_FILE"; then
  printf '\nINITIAL_ADMIN_USERNAME=admin\n' >> "$ENV_FILE"
fi
if ! grep -q '^INITIAL_ADMIN_TOKEN=' "$ENV_FILE"; then
  printf 'INITIAL_ADMIN_TOKEN=%s\n' "$(node -e 'process.stdout.write(require("node:crypto").randomBytes(32).toString("base64url"))')" >> "$ENV_FILE"
fi
if ! grep -q '^ENCRYPTION_KEY=' "$ENV_FILE"; then
  DATA_DIR_VALUE="$(sed -n 's/^DATA_DIR=//p' "$ENV_FILE" | tail -n 1)"
  DATA_DIR_VALUE="${DATA_DIR_VALUE:-$STATE_DIR/kv}"
  [[ "$DATA_DIR_VALUE" == /* ]] || DATA_DIR_VALUE="$APP_DIR/$DATA_DIR_VALUE"
  KEY_FILE="$(node -e 'process.stdout.write(Buffer.from("system:encryption-key").toString("base64url"))').json"
  if [[ ! -f "$DATA_DIR_VALUE/$KEY_FILE" ]]; then
    printf 'ENCRYPTION_KEY=%s\n' "$(node -e 'process.stdout.write(require("node:crypto").randomBytes(32).toString("base64url"))')" >> "$ENV_FILE"
  fi
fi
chmod 0600 "$ENV_FILE"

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
首次访问且尚无用户时，使用用户名 admin，并从 $ENV_FILE 读取 INITIAL_ADMIN_TOKEN 填入初始化令牌。后续如需开放其他用户注册，在 $ENV_FILE 中临时设 ALLOW_REGISTRATION=true，执行 systemctl restart $SERVICE；完成后改回 false 并再次重启。
EOF

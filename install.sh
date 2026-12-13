#!/usr/bin/env bash
set -Eeuo pipefail
umask 077

REPO="https://codeload.github.com/Limkon/TW-AU/tar.gz/refs/heads/master"
SERVICE="tw-au"
if [[ $# -gt 0 ]]; then MODE="$1"; elif [[ ${EUID:-$(id -u)} -eq 0 ]]; then MODE="--system"; else MODE="--user-managed"; fi
MANAGED_MODE=0
case "$MODE" in
  --user|--user-managed) MODE="--user"; MANAGED_MODE=1 ;;
  --user-service) MODE="--user" ;;
esac
fail() { echo "安装失败：$*" >&2; exit 1; }
[[ "$(uname -s)" == Linux ]] || fail "此脚本仅支持 Linux。"
command -v node >/dev/null || fail "未检测到 Node.js。请先安装 Node.js 20 或更高版本。"
command -v curl >/dev/null || fail "缺少 curl。"
command -v tar >/dev/null || fail "缺少 tar。"
NODE_BIN="$(command -v node)"
NODE_MAJOR="$(node -p 'Number(process.versions.node.split(".")[0])')"
(( NODE_MAJOR >= 20 )) || fail "需要 Node.js 20 或更高版本；当前版本为 $(node --version)。"

case "$MODE" in
  --system)
    [[ ${EUID:-$(id -u)} -eq 0 ]] || fail "系统级安装需要 root。无 root 权限可直接运行安装脚本，或指定 --user-managed。"
    command -v systemctl >/dev/null || fail "系统未使用 systemd；请使用 --user 模式。"
    APP_DIR="/opt/tw-au"; STATE_DIR="/var/lib/tw-au"; ENV_FILE="/etc/tw-au.env"; SERVICE_FILE="/etc/systemd/system/tw-au.service"
    ;;
  --user)
    [[ -n "${HOME:-}" && -d "$HOME" ]] || fail "无法确定当前用户的 HOME 目录。"
    if (( MANAGED_MODE )); then
      APP_DIR="$(pwd -P)"; STATE_DIR="${XDG_STATE_HOME:-$HOME/.local/state}/tw-au"; ENV_FILE="$APP_DIR/.tw-au.env"
    else
      APP_DIR="$HOME/.local/share/tw-au/app"; STATE_DIR="${XDG_STATE_HOME:-$HOME/.local/state}/tw-au"; ENV_FILE="${XDG_CONFIG_HOME:-$HOME/.config}/tw-au.env"
    fi
    SERVICE_FILE="${XDG_CONFIG_HOME:-$HOME/.config}/systemd/user/tw-au.service"
    ;;
  *) fail "用法：install.sh [--system|--user-managed|--user-service]（默认根据权限选择系统级或当前目录托管模式）" ;;
esac
printf '安装目标目录：%s\n' "$APP_DIR"

TMP_DIR="$(mktemp -d)"
trap 'rm -rf "$TMP_DIR"' EXIT
mkdir -p "$TMP_DIR/source"
curl --fail --silent --show-error --location "$REPO" | tar -xz --strip-components=1 -C "$TMP_DIR/source"
[[ -f "$TMP_DIR/source/node-server.mjs" && -f "$TMP_DIR/source/worker.js" ]] || fail "下载的源码包不完整。"

if [[ "$MODE" == "--system" ]]; then
  if ! id -u "$SERVICE" >/dev/null 2>&1; then useradd --system --home-dir "$STATE_DIR" --shell /usr/sbin/nologin "$SERVICE"; fi
  install -d -o root -g root -m 0755 "$APP_DIR"
  cp -a "$TMP_DIR/source/." "$APP_DIR/"
  chown -R root:root "$APP_DIR"
  install -d -o "$SERVICE" -g "$SERVICE" -m 0700 "$STATE_DIR" "$STATE_DIR/kv"
else
    mkdir -p "$APP_DIR" "$STATE_DIR/kv" "$(dirname "$ENV_FILE")"
    chmod 0700 "$STATE_DIR" "$STATE_DIR/kv"
    if (( ! MANAGED_MODE )); then mkdir -p "$(dirname "$SERVICE_FILE")"; chmod 0700 "$(dirname "$SERVICE_FILE")"; fi
    cp -R "$TMP_DIR/source/." "$APP_DIR/"
fi

if (( MANAGED_MODE )); then
  LEGACY_ENV_FILE="${XDG_CONFIG_HOME:-$HOME/.config}/tw-au.env"
  if [[ ! -f "$ENV_FILE" && -f "$LEGACY_ENV_FILE" ]]; then cp -p "$LEGACY_ENV_FILE" "$ENV_FILE"; fi
  if [[ -f "$ENV_FILE" && -f "$LEGACY_ENV_FILE" ]] && cmp -s "$ENV_FILE" "$LEGACY_ENV_FILE"; then rm -f "$LEGACY_ENV_FILE"; fi
  LEGACY_UNIT="${XDG_CONFIG_HOME:-$HOME/.config}/systemd/user/$SERVICE.service"
  if [[ -f "$LEGACY_UNIT" ]]; then
    if command -v systemctl >/dev/null && systemctl --user show-environment >/dev/null 2>&1; then systemctl --user disable --now "$SERVICE" >/dev/null 2>&1 || true; fi
    rm -f "$LEGACY_UNIT"
    rmdir "$(dirname "$LEGACY_UNIT")" "$(dirname "$(dirname "$LEGACY_UNIT")")" 2>/dev/null || true
  fi
  rmdir "${XDG_CONFIG_HOME:-$HOME/.config}" 2>/dev/null || true
fi
if [[ ! -f "$ENV_FILE" ]]; then
  ENCRYPTION_KEY="$(node -e 'process.stdout.write(require("node:crypto").randomBytes(32).toString("base64url"))')"
  INITIAL_ADMIN_TOKEN="$(node -e 'process.stdout.write(require("node:crypto").randomBytes(32).toString("base64url"))')"
  cat > "$ENV_FILE" <<EOF
HOST=0.0.0.0
PORT=8100
DATA_DIR=$STATE_DIR/kv
ALLOW_REGISTRATION=false
SESSION_DAYS=7
INITIAL_ADMIN_USERNAME=admin
INITIAL_ADMIN_TOKEN=$INITIAL_ADMIN_TOKEN
ENCRYPTION_KEY=$ENCRYPTION_KEY
EOF
  chmod 0600 "$ENV_FILE"
fi
[[ -w "$ENV_FILE" ]] || fail "配置文件不可写：$ENV_FILE"
# Migrate prior installer defaults while preserving any custom bind address or port.
if grep -qx 'PORT=3000' "$ENV_FILE"; then sed -i 's/^PORT=3000$/PORT=8100/' "$ENV_FILE"; fi
if grep -qx 'HOST=127.0.0.1' "$ENV_FILE"; then sed -i 's/^HOST=127\.0\.0\.1$/HOST=0.0.0.0/' "$ENV_FILE"; fi
if ! grep -q '^INITIAL_ADMIN_USERNAME=' "$ENV_FILE"; then printf '\nINITIAL_ADMIN_USERNAME=admin\n' >> "$ENV_FILE"; fi
if ! grep -q '^INITIAL_ADMIN_TOKEN=' "$ENV_FILE"; then printf 'INITIAL_ADMIN_TOKEN=%s\n' "$(node -e 'process.stdout.write(require("node:crypto").randomBytes(32).toString("base64url"))')" >> "$ENV_FILE"; fi
if ! grep -q '^ENCRYPTION_KEY=' "$ENV_FILE"; then
  DATA_DIR_VALUE="$(sed -n 's/^DATA_DIR=//p' "$ENV_FILE" | tail -n 1)"; DATA_DIR_VALUE="${DATA_DIR_VALUE:-$STATE_DIR/kv}"
  [[ "$DATA_DIR_VALUE" == /* ]] || DATA_DIR_VALUE="$APP_DIR/$DATA_DIR_VALUE"
  KEY_FILE="$(node -e 'process.stdout.write(Buffer.from("system:encryption-key").toString("base64url"))').json"
  if [[ ! -f "$DATA_DIR_VALUE/$KEY_FILE" ]]; then printf 'ENCRYPTION_KEY=%s\n' "$(node -e 'process.stdout.write(require("node:crypto").randomBytes(32).toString("base64url"))')" >> "$ENV_FILE"; fi
fi
chmod 0600 "$ENV_FILE"
INITIAL_ADMIN_TOKEN_VALUE="$(sed -n 's/^INITIAL_ADMIN_TOKEN=//p' "$ENV_FILE" | tail -n 1)"

if [[ "$MODE" == "--system" ]]; then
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
  systemctl daemon-reload; systemctl enable "$SERVICE"
  if systemctl is-active --quiet "$SERVICE"; then systemctl restart "$SERVICE"; else systemctl start "$SERVICE"; fi
  cat <<EOF
系统级安装完成。
服务：systemctl status $SERVICE
监听地址：0.0.0.0:8100（所有网卡）
持久数据：$STATE_DIR/kv
配置文件：$ENV_FILE
首个管理员用户名可在页面自选。
初始化令牌（请勿分享）：$INITIAL_ADMIN_TOKEN_VALUE
EOF
else
  if (( MANAGED_MODE )); then
    PID_FILE="$STATE_DIR/tw-au.pid"
    if [[ -f "$PID_FILE" ]]; then
      OLD_PID="$(cat "$PID_FILE")"
      if [[ "$OLD_PID" =~ ^[0-9]+$ ]] && kill -0 "$OLD_PID" 2>/dev/null && ps -p "$OLD_PID" -o args= | grep -q 'node-server.mjs'; then
        kill "$OLD_PID" || true
        echo "已停止安装器启动的后台服务（PID $OLD_PID），避免与托管平台重复占用端口。"
      fi
    fi
    cat <<EOF
托管平台安装完成（未启动独立后台进程）。
应用目录：$APP_DIR
持久数据：$STATE_DIR/kv
配置文件：$ENV_FILE
请在托管平台使用 npm start 启动；环境变量会从配置文件自动加载。
首个管理员用户名可在页面自选。
初始化令牌（请勿分享）：$INITIAL_ADMIN_TOKEN_VALUE
EOF
  else
    cat > "$SERVICE_FILE" <<EOF
[Unit]
Description=TW-AU TOTP Authenticator (user service)
After=network.target

[Service]
Type=simple
WorkingDirectory=$APP_DIR
EnvironmentFile=$ENV_FILE
ExecStart=$NODE_BIN $APP_DIR/node-server.mjs
Restart=on-failure
RestartSec=3
UMask=0077

[Install]
WantedBy=default.target
EOF
    chmod 0600 "$SERVICE_FILE"
    USER_SYSTEMD=0
    if command -v systemctl >/dev/null && systemctl --user show-environment >/dev/null 2>&1; then USER_SYSTEMD=1; fi
    if (( USER_SYSTEMD )); then
      systemctl --user daemon-reload
      systemctl --user enable --now "$SERVICE"
      echo "已用 systemd --user 启动：systemctl --user status $SERVICE"
    else
      PID_FILE="$STATE_DIR/tw-au.pid"
      if [[ -f "$PID_FILE" ]] && kill -0 "$(cat "$PID_FILE")" 2>/dev/null; then kill "$(cat "$PID_FILE")"; fi
      nohup bash -c 'set -a; . "$1"; cd "$4"; exec "$2" "$3"' _ "$ENV_FILE" "$NODE_BIN" "$APP_DIR/node-server.mjs" "$APP_DIR" >> "$STATE_DIR/tw-au.log" 2>&1 &
      echo $! > "$PID_FILE"
      echo "当前用户未启用 systemd 用户服务，已在后台启动（PID $(cat "$PID_FILE")）。日志：$STATE_DIR/tw-au.log"
      echo "停止服务：kill $(cat "$PID_FILE")；再次运行 --user 安装命令可更新并重启。"
    fi
    cat <<EOF
无 root 用户级安装完成。
应用：$APP_DIR
监听地址：0.0.0.0:8100（所有网卡）
持久数据：$STATE_DIR/kv
配置文件：$ENV_FILE
首个管理员用户名可在页面自选。
初始化令牌（请勿分享）：$INITIAL_ADMIN_TOKEN_VALUE
生产环境请让已有反向代理转发到 127.0.0.1:8100；如端口被占用，请编辑配置文件中的 PORT 后重新安装/重启。
EOF
  fi
fi

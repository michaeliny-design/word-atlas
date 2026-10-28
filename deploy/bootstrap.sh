#!/usr/bin/env bash
# 词光云端部署脚本：在全新 Ubuntu 22.04 上以 root 执行，幂等可重复运行。
# 完成：装 Node → 拉代码 → 构建前端 → 拉取 627MB 图鉴媒体 → systemd 常驻服务（80 端口）
set -euo pipefail

APP_DIR=/opt/word-atlas
NODE_VER=v22.14.0
PORT=80

log() { echo -e "\n=== $* ==="; }

[[ $EUID -eq 0 ]] || { echo "请以 root 运行：sudo bash deploy/bootstrap.sh"; exit 1; }

log "安装基础软件"
export DEBIAN_FRONTEND=noninteractive
apt-get update -y
apt-get install -y git curl xz-utils ca-certificates

log "确保 swap（小内存机器构建防 OOM）"
if [[ -z $(swapon --show) ]]; then
  fallocate -l 2G /swapfile
  chmod 600 /swapfile
  mkswap /swapfile
  swapon /swapfile
  grep -q '^/swapfile' /etc/fstab || echo '/swapfile none swap sw 0 0' >> /etc/fstab
fi
free -m | grep -i swap

log "准备 Node.js"
if ! command -v node >/dev/null 2>&1 || [[ "$(node -p 'Number(process.versions.node.split(".")[0])')" -lt 18 ]]; then
  cd /usr/local
  curl -fsSL --retry 3 -o node.tar.xz "https://cdn.npmmirror.com/binaries/node/$NODE_VER/node-$NODE_VER-linux-x64.tar.xz" \
    || curl -fsSL --retry 3 -o node.tar.xz "https://nodejs.org/dist/$NODE_VER/node-$NODE_VER-linux-x64.tar.xz"
  tar -xJf node.tar.xz --strip-components=1
  rm -f node.tar.xz
fi
node --version

log "拉取代码"
if [[ -d $APP_DIR/.git ]]; then
  git -C "$APP_DIR" pull --ff-only
else
  git clone https://gitee.com/hang2lin/word-atlas.git "$APP_DIR"
fi

log "安装依赖"
cd "$APP_DIR"
npm ci --registry=https://registry.npmmirror.com --no-audit --no-fund

log "拉取图鉴媒体（627MB，来自 jsDelivr CDN；须先于构建，vite 会把 public/ 拷入 dist）"
node deploy/fetch-media.mjs

log "构建前端"
npm run build

log "配置 systemd 常驻服务"
id -u atlas >/dev/null 2>&1 || useradd -r -m -d "$APP_DIR" -s /usr/sbin/nologin atlas
chown -R atlas:atlas "$APP_DIR"
cat >/etc/systemd/system/word-atlas.service <<EOF
[Unit]
Description=Word Atlas (词光)
After=network.target

[Service]
Type=simple
User=atlas
WorkingDirectory=$APP_DIR
Environment=PORT=$PORT HOST=0.0.0.0 NODE_ENV=production
AmbientCapabilities=CAP_NET_BIND_SERVICE
CapabilityBoundingSet=CAP_NET_BIND_SERVICE
ExecStart=$(command -v node) server/server.mjs
Restart=always
RestartSec=3

[Install]
WantedBy=multi-user.target
EOF
systemctl daemon-reload
systemctl enable --now word-atlas
sleep 2
systemctl --no-pager -l status word-atlas | head -6

IP=$(curl -fsS --max-time 5 https://ifconfig.me 2>/dev/null || hostname -I | awk '{print $1}')
echo
echo "部署完成。访问地址: http://$IP$([ "$PORT" = 80 ] || echo ":$PORT")"
echo "记得在火山引擎控制台的安全组里放行 TCP $PORT 端口。"
echo "创建管理员账号: cd $APP_DIR && sudo -u atlas npm run user -- add <用户名> <密码>"

#!/usr/bin/env bash
set -euo pipefail

TARGET="${1:-openwrt}"
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

echo "==> 檢查本機部署檔案..."
test -f "$SCRIPT_DIR/index.html"
test -d "$SCRIPT_DIR/owrt-ui"
test -f "$SCRIPT_DIR/backend/rpcd/ucode/owrt.uc"
test -f "$SCRIPT_DIR/backend/rpcd/ucode/owrt_docker.uc"
test -f "$SCRIPT_DIR/backend/rpcd/acl.d/owrt-ui.json"
test -f "$SCRIPT_DIR/backend/init.d/owrt-state"
test -f "$SCRIPT_DIR/backend/upgrade/owrt-ui"
test -f "$SCRIPT_DIR/backend/nginx/ubus.locations"

echo "==> 檢查並備份遠端 /www/index.html -> /www/index.luci.html（僅於備份不存在時建立）..."
ssh -o BatchMode=yes "$TARGET" '
if [ -f /www/index.html ] && [ ! -f /www/index.luci.html ]; then
  cp /www/index.html /www/index.luci.html
  echo "已建立原始備份 /www/index.luci.html"
else
  echo "備份 /www/index.luci.html 已存在，保留不覆蓋"
fi
'

echo "==> 原子同步 owrt-ui/、index.html 與 Tier-1 後端至 $TARGET ..."
COPYFILE_DISABLE=1 tar -C "$SCRIPT_DIR" -czf - index.html owrt-ui backend | ssh -o BatchMode=yes "$TARGET" '
set -e
rm -rf /www/owrt-ui.new
mkdir -p /www/owrt-ui.new
tar -xzf - -C /www/owrt-ui.new

rm -rf /www/owrt-ui
mv /www/owrt-ui.new/owrt-ui /www/owrt-ui
mv /www/owrt-ui.new/index.html /www/index.html

mkdir -p /usr/share/rpcd/ucode /usr/share/rpcd/acl.d /etc/init.d /etc/owrt /lib/upgrade/keep.d
cp /www/owrt-ui.new/backend/rpcd/ucode/owrt.uc /usr/share/rpcd/ucode/owrt.uc
cp /www/owrt-ui.new/backend/rpcd/ucode/owrt_docker.uc /usr/share/rpcd/ucode/owrt_docker.uc
cp /www/owrt-ui.new/backend/rpcd/acl.d/owrt-ui.json /usr/share/rpcd/acl.d/owrt-ui.json
cp /www/owrt-ui.new/backend/init.d/owrt-state /etc/init.d/owrt-state
cp /www/owrt-ui.new/backend/upgrade/owrt-ui /lib/upgrade/keep.d/owrt-ui

if [ ! -f /etc/nginx/conf.d/luci.locations ]; then
  mkdir -p /etc/nginx/conf.d
  cp /www/owrt-ui.new/backend/nginx/ubus.locations /etc/nginx/conf.d/ubus.locations
  echo "已安裝獨立 /etc/nginx/conf.d/ubus.locations"
else
  echo "偵測到 luci.locations 並存中，跳過安裝 ubus.locations（避免 /ubus 重複定義）"
fi

rm -rf /www/owrt-ui.new

find /www/owrt-ui -type d -exec chmod 755 {} +
find /www/owrt-ui -type f -exec chmod 644 {} +
chmod 644 /www/index.html
chmod 644 /usr/share/rpcd/ucode/owrt.uc /usr/share/rpcd/ucode/owrt_docker.uc /usr/share/rpcd/acl.d/owrt-ui.json /lib/upgrade/keep.d/owrt-ui
chmod 755 /etc/init.d/owrt-state
chown -R root:root /www/owrt-ui /www/index.html /usr/share/rpcd/ucode/owrt.uc /usr/share/rpcd/ucode/owrt_docker.uc /usr/share/rpcd/acl.d/owrt-ui.json /etc/init.d/owrt-state /lib/upgrade/keep.d/owrt-ui /etc/owrt

echo "==> 驗證 ucode 語法並重啟 rpcd..."
ucode -c /usr/share/rpcd/ucode/owrt.uc
ucode -c /usr/share/rpcd/ucode/owrt_docker.uc
/etc/init.d/owrt-state enable 2>/dev/null || true
/etc/init.d/rpcd restart
'

echo "==> 部署完成！"
echo "    新版 H5 控制台 (0-LuCI / 0-UCI): https://192.168.10.1/"

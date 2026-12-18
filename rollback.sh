#!/usr/bin/env bash
set -euo pipefail

TARGET="${1:-openwrt}"

echo "==> 還原 /www/index.luci.html -> /www/index.html ($TARGET)..."
ssh -o BatchMode=yes "$TARGET" '
set -e
if [ ! -f /www/index.luci.html ]; then
  echo "錯誤：找不到備份檔案 /www/index.luci.html" >&2
  exit 1
fi
cp /www/index.luci.html /www/index.html
chmod 644 /www/index.html
echo "已還原為預設跳轉至 LuCI (/cgi-bin/luci/)"
'

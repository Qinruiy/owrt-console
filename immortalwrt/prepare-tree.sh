#!/usr/bin/env bash
set -euo pipefail

if [ $# -lt 1 ]; then
  echo "Usage: $0 <immortalwrt_dir> [--skip-feeds]"
  exit 1
fi

OWRT_DIR="$(cd "$1" && pwd)"
SKIP_FEEDS=0
if [ "${2:-}" = "--skip-feeds" ]; then
  SKIP_FEEDS=1
fi

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "$SCRIPT_DIR/.." && pwd)"

echo "==> [1/6] Disabling LuCI feed in $OWRT_DIR/feeds.conf.default ..."
python3 - "$OWRT_DIR/feeds.conf.default" <<'PY'
import pathlib, re, sys
p = pathlib.Path(sys.argv[1])
txt = p.read_text()
txt = re.sub(r'^(src-git(?:-full)?\s+luci\s+.*)$', r'# \1', txt, flags=re.M)
p.write_text(txt)
PY

echo "==> [2/6] Removing LuCI packages from target/linux/qualcommax/Makefile ..."
python3 - "$OWRT_DIR/target/linux/qualcommax/Makefile" <<'PY'
import pathlib, re, sys
p = pathlib.Path(sys.argv[1])
txt = p.read_text()
for tok in ('luci-app-qca-ppe-qos', 'luci-i18n-qca-ppe-qos-zh-cn', 'luci'):
    txt = re.sub(rf'(?<!\S){re.escape(tok)}(?!\S)', '', txt)
txt = re.sub(r'[ \t]+\\\n', ' \\\n', txt)
p.write_text(txt)
PY

echo "==> [3/6] Updating Device/jdcloud_re-cs-02 in target/linux/qualcommax/image/ipq60xx.mk ..."
python3 - "$OWRT_DIR/target/linux/qualcommax/image/ipq60xx.mk" <<'PY'
import pathlib, re, sys
p = pathlib.Path(sys.argv[1])
txt = p.read_text()
pattern = r'(define Device/jdcloud_re-cs-02\b.*?endef)'
m = re.search(pattern, txt, flags=re.S)
if not m:
    sys.stderr.write("ERROR: Device/jdcloud_re-cs-02 not found in ipq60xx.mk\n")
    sys.exit(1)
block = m.group(1)
block = re.sub(r'\bluci-app-athena-led\b', 'athena-led', block)
block = re.sub(r'\bluci-i18n-athena-led-zh-cn\b', 'owrt-ui', block)
txt = txt[:m.start(1)] + block + txt[m.end(1):]
p.write_text(txt)
PY

echo "==> [4/6] Splitting standalone Zero-LuCI athena-led & removing luci-* packages ..."
ATHENA_SRC="$OWRT_DIR/package/emortal/luci-app-athena-led/root"
ATHENA_DST="$OWRT_DIR/package/emortal/athena-led"
if [ ! -d "$ATHENA_SRC" ]; then
  echo "ERROR: Missing $ATHENA_SRC"
  exit 1
fi
rm -rf "$ATHENA_DST"
mkdir -p "$ATHENA_DST/files/etc/config" "$ATHENA_DST/files/etc/init.d" "$ATHENA_DST/files/usr/sbin"
cp -a "$ATHENA_SRC/etc/config/athena_led" "$ATHENA_DST/files/etc/config/athena_led"
cp -a "$ATHENA_SRC/etc/init.d/athena_led" "$ATHENA_DST/files/etc/init.d/athena_led"
cp -a "$ATHENA_SRC/usr/sbin/athena-led" "$ATHENA_DST/files/usr/sbin/athena-led"
cp -a "$SCRIPT_DIR/package/athena-led/Makefile" "$ATHENA_DST/Makefile"

# Remove package/*/luci-* entries so make defconfig never searches for feeds/luci/luci.mk
find "$OWRT_DIR/package" -type d -name 'luci-*' -prune -exec rm -rf {} +

echo "==> [5/6] Installing package/owrt-ui & syncing H5/rpcd sources ..."
OWRT_PKG="$OWRT_DIR/package/owrt-ui"
rm -rf "$OWRT_PKG"
mkdir -p "$OWRT_PKG/src"
cp -a "$SCRIPT_DIR/package/owrt-ui/Makefile" "$OWRT_PKG/Makefile"
cp -a "$REPO_ROOT/index.html" "$OWRT_PKG/src/index.html"
cp -a "$REPO_ROOT/owrt-ui" "$OWRT_PKG/src/owrt-ui"
cp -a "$REPO_ROOT/backend" "$OWRT_PKG/src/backend"

if [ "$SKIP_FEEDS" -eq 1 ]; then
  echo "==> [6/6] --skip-feeds set; skipping feeds update/install and make defconfig."
  exit 0
fi

echo "==> [6/6] Updating feeds, applying defconfig, and verifying Zero-LuCI config ..."
cd "$OWRT_DIR"
./scripts/feeds update -a
./scripts/feeds install -a
cp -a "$SCRIPT_DIR/defconfig-jdcloud-re-cs-02.config" "$OWRT_DIR/.config"
make defconfig

if grep -qE '^CONFIG_PACKAGE_luci' "$OWRT_DIR/.config"; then
  echo "ERROR: Found enabled CONFIG_PACKAGE_luci* entry in .config!"
  grep -E '^CONFIG_PACKAGE_luci' "$OWRT_DIR/.config"
  exit 1
fi

if grep -qE '^CONFIG_PACKAGE_dropbear=y' "$OWRT_DIR/.config"; then
  echo "ERROR: dropbear is still enabled in .config!"
  exit 1
fi

for req in CONFIG_PACKAGE_owrt-ui=y CONFIG_PACKAGE_athena-led=y CONFIG_PACKAGE_uhttpd-mod-ubus=y CONFIG_PACKAGE_kmod-nss-wifi-drv=y CONFIG_PACKAGE_openssh-server=y; do
  if ! grep -q "^${req}$" "$OWRT_DIR/.config"; then
    echo "ERROR: Expected ${req} missing from resolved .config!"
    exit 1
  fi
done

echo "==> Tree preparation & Zero-LuCI defconfig verification complete."

#!/bin/sh
# Reference script to safely strip LuCI on a live ImmortalWRT router AFTER
# verifying Tier 1 OWRT Console (owrt.uc / owrt_docker.uc / owrt-ui.json).
#
# Defaults to DRY-RUN. Pass --apply to actually execute destructive changes.

set -eu

APPLY=0
if [ "${1:-}" = "--apply" ]; then
	APPLY=1
fi

run() {
	if [ "$APPLY" -eq 1 ]; then
		echo "[EXEC] $*"
		eval "$@"
	else
		echo "[DRY-RUN] $*"
	fi
}

echo "=== Step 1: Pre-flight check for OWRT Tier 1 backend ==="
for f in /usr/share/rpcd/ucode/owrt.uc /usr/share/rpcd/ucode/owrt_docker.uc /usr/share/rpcd/acl.d/owrt-ui.json /www/index.html; do
	if [ ! -f "$f" ]; then
		echo "ERROR: Missing $f — deploy OWRT Console first before stripping LuCI."
		exit 1
	fi
done

echo "=== Step 2: Backup non-UI files bundled inside luci-app-athena-led & luci-app-mosdns ==="
BACKUP_DIR="/etc/owrt/luci-preserve-backup"
run "mkdir -p '$BACKUP_DIR'"
for p in /usr/sbin/athena-led /etc/init.d/athena_led /etc/config/athena_led \
         /etc/init.d/mosdns /etc/config/mosdns /etc/mosdns /usr/share/mosdns; do
	if [ -e "$p" ]; then
		run "cp -a '$p' '$BACKUP_DIR/'"
	fi
done

echo "=== Step 3: Stop and disable uwsgi (LuCI WSGI server) ==="
run "/etc/init.d/uwsgi stop 2>/dev/null || true"
run "/etc/init.d/uwsgi disable 2>/dev/null || true"

echo "=== Step 4: Remove LuCI packages via apk (or opkg) ==="
if command -v apk >/dev/null 2>&1; then
	LUCI_PKGS="$(apk list -I 2>/dev/null | awk '{print $1}' | sed -E 's/-[0-9].*$//' | grep -E '^(luci|rpcd-mod-luci|rpcd-mod-rrdns|nginx-mod-luci|uwsgi-luci-support|liblucihttp|ucode-mod-html|ucode-mod-lua)' | tr '\n' ' ')"
	if [ -n "$LUCI_PKGS" ]; then
		run "apk del $LUCI_PKGS"
	fi
else
	echo "Unsupported package manager (expected apk)."
	exit 1
fi

echo "=== Step 5: Restore preserved non-UI service files if removed ==="
for item in athena-led athena_led mosdns; do
	if [ -e "$BACKUP_DIR/athena-led" ] && [ ! -e /usr/sbin/athena-led ]; then
		run "cp -a '$BACKUP_DIR/athena-led' /usr/sbin/athena-led"
	fi
	if [ -e "$BACKUP_DIR/athena_led" ] && [ ! -e /etc/init.d/athena_led ]; then
		[ -f "$BACKUP_DIR/athena_led" ] && run "cp -a '$BACKUP_DIR/athena_led' /etc/init.d/athena_led" || true
	fi
done
if [ -d "$BACKUP_DIR/mosdns" ] && [ ! -d /etc/mosdns ]; then
	run "cp -a '$BACKUP_DIR/mosdns' /etc/mosdns"
fi

echo "=== Step 6: Install standalone Nginx /ubus location (replaces luci.locations) ==="
if [ ! -f /etc/nginx/conf.d/luci.locations ]; then
	run "cat > /etc/nginx/conf.d/ubus.locations <<'EOF'
location /ubus {
	ubus_interpreter;
	ubus_socket_path /var/run/ubus/ubus.sock;
	ubus_parallel_req 4;
}
EOF"
fi

echo "=== Step 7: Validate Nginx & restart rpcd + nginx ==="
run "nginx -c /etc/nginx/uci.conf -t"
run "/etc/init.d/rpcd restart"
run "/etc/init.d/nginx restart"

if [ "$APPLY" -eq 0 ]; then
	echo ""
	echo "Dry-run complete. Re-run with '--apply' to execute on the router."
fi

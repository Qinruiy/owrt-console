# OWRT Console

Zero-LuCI / Zero-UCI HTML5 router management console and ImmortalWRT build system for **JDCloud RE-CS-02** (`qualcommax/ipq60xx`), built on top of [VIKINGYFY/immortalwrt](https://github.com/VIKINGYFY/immortalwrt) (`owrt` branch, Linux 6.18).

## Architecture

- **Zero-LuCI / Zero-UCI Control Plane (`owrt-ui` + `backend/`)**:
  - Pure vanilla HTML5 + ES Modules + bundled Geist fonts & Reicon SVGs (offline & PWA ready).
  - Direct JSON-RPC 2.0 over `/ubus` to native `netifd`, `iwinfo`, `hostapd.*`, `rc`, `log`, `system`, and standalone `ucode` `rpcd` backends (`owrt.sys`, `owrt.net`, `owrt.svc`, `owrt.docker`).
  - Persistent static DHCP leases (`/etc/owrt/dnsmasq-hosts.conf`), `nftables` port forwarding (`/etc/owrt/forwards.nft`), and sysupgrade retention (`/lib/upgrade/keep.d/owrt-ui`).
  - First-boot empty-password detection (`owrt.sys.auth_status`) with automatic setup modal, `uhttpd-mod-ubus` HTTPS setup, and OpenSSH password-auth readiness (`99-owrt-ui-openssh`).
- **Firmware Build System (`immortalwrt/` & `.github/workflows/`)**:
  - Strips `feeds/luci`, `luci-*`, Nginx, uWSGI, and `dropbear`; splits standalone `athena-led`; enables `ath11k-firmware-*-ddwrt`, `kmod-nss-wifi-drv`, `qca-ppe-qos`, `uhttpd-mod-ubus`, `openssh-server`, `dockerd`, `miniupnpd-nftables`, and `etherwake`.

## Usage

### GitHub Actions Build
Trigger **Build Zero-LuCI ImmortalWRT (JDCloud RE-CS-02)** from the **Actions** tab (also runs weekly via cron).

### Local Build (macOS Colima + Docker)
```bash
./immortalwrt/build-local.sh --prepare-only   # Verify tree & defconfig only
./immortalwrt/build-local.sh                  # Full build -> dist/
./immortalwrt/build-local.sh --clean          # Clean build_dir/tmp while keeping dl/
```

### Deploy Frontend & Backend to Live Router
```bash
./deploy.sh openwrt
```

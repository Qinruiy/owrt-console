include $(TOPDIR)/rules.mk

PKG_NAME:=owrt-ui
PKG_VERSION:=1.0.0
PKG_RELEASE:=1

PKG_LICENSE:=MIT

include $(INCLUDE_DIR)/package.mk

define Package/owrt-ui
  SECTION:=net
  CATEGORY:=Network
  SUBMENU:=Web Servers/Proxies
  TITLE:=OWRT Console (Zero-LuCI / Zero-UCI H5 UI + rpcd Backend)
  PKGARCH:=all
  DEPENDS:=+rpcd +rpcd-mod-iwinfo +rpcd-mod-ucode +ucode-mod-fs +ucode-mod-ubus +ucode-mod-socket
endef

define Package/owrt-ui/description
  Minimalist H5 router management console talking directly to native
  netifd, rpcd, iwinfo, and standalone ucode rpcd backends (owrt.uc /
  owrt_docker.uc) without any LuCI runtime or external UCI RPC dependency.
endef

define Build/Compile
endef

define Package/owrt-ui/install
	$(INSTALL_DIR) $(1)/www/owrt-ui
	$(INSTALL_DATA) $(CURDIR)/src/index.html $(1)/www/index.html
	$(CP) $(CURDIR)/src/owrt-ui/* $(1)/www/owrt-ui/

	$(INSTALL_DIR) $(1)/usr/share/rpcd/ucode
	$(INSTALL_DATA) $(CURDIR)/src/backend/rpcd/ucode/owrt.uc $(1)/usr/share/rpcd/ucode/owrt.uc
	$(INSTALL_DATA) $(CURDIR)/src/backend/rpcd/ucode/owrt_docker.uc $(1)/usr/share/rpcd/ucode/owrt_docker.uc

	$(INSTALL_DIR) $(1)/usr/share/rpcd/acl.d
	$(INSTALL_DATA) $(CURDIR)/src/backend/rpcd/acl.d/owrt-ui.json $(1)/usr/share/rpcd/acl.d/owrt-ui.json

	$(INSTALL_DIR) $(1)/etc/init.d
	$(INSTALL_BIN) $(CURDIR)/src/backend/init.d/owrt-state $(1)/etc/init.d/owrt-state

	$(INSTALL_DIR) $(1)/etc/uci-defaults
	$(INSTALL_BIN) $(CURDIR)/src/backend/uci-defaults/99-owrt-ui-uhttpd $(1)/etc/uci-defaults/99-owrt-ui-uhttpd
	$(INSTALL_BIN) $(CURDIR)/src/backend/uci-defaults/99-owrt-ui-openssh $(1)/etc/uci-defaults/99-owrt-ui-openssh

	$(INSTALL_DIR) $(1)/lib/upgrade/keep.d
	$(INSTALL_DATA) $(CURDIR)/src/backend/upgrade/owrt-ui $(1)/lib/upgrade/keep.d/owrt-ui

	$(INSTALL_DIR) $(1)/etc/nginx/conf.d
	$(INSTALL_DATA) $(CURDIR)/src/backend/nginx/ubus.locations $(1)/etc/nginx/conf.d/ubus.locations
endef

define Package/owrt-ui/postinst
#!/bin/sh
[ -n "$${IPKG_INSTROOT}" ] || {
	/etc/uci-defaults/99-owrt-ui-uhttpd 2>/dev/null || true
	/etc/uci-defaults/99-owrt-ui-openssh 2>/dev/null || true
	/etc/init.d/owrt-state enable 2>/dev/null || true
	/etc/init.d/rpcd restart 2>/dev/null || true
}
exit 0
endef

$(eval $(call BuildPackage,owrt-ui))

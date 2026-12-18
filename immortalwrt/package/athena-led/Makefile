include $(TOPDIR)/rules.mk

PKG_NAME:=athena-led
PKG_VERSION:=1.0
PKG_RELEASE:=20260610

include $(INCLUDE_DIR)/package.mk

define Package/athena-led
  SECTION:=utils
  CATEGORY:=Utilities
  TITLE:=JDCloud Athena LED Dot-Matrix Screen Daemon (Zero-LuCI)
  DEPENDS:=@aarch64
endef

define Package/athena-led/description
  Standalone athena-led daemon, init script, and default configuration
  split cleanly from luci-app-athena-led without any LuCI dependency.
endef

define Package/athena-led/conffiles
/etc/config/athena_led
endef

define Build/Compile
endef

define Package/athena-led/install
	$(INSTALL_DIR) $(1)/etc/config
	$(INSTALL_DATA) $(CURDIR)/files/etc/config/athena_led $(1)/etc/config/athena_led

	$(INSTALL_DIR) $(1)/etc/init.d
	$(INSTALL_BIN) $(CURDIR)/files/etc/init.d/athena_led $(1)/etc/init.d/athena_led

	$(INSTALL_DIR) $(1)/usr/sbin
	$(INSTALL_BIN) $(CURDIR)/files/usr/sbin/athena-led $(1)/usr/sbin/athena-led
endef

$(eval $(call BuildPackage,athena-led))

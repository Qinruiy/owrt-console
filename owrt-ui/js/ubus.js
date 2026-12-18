const NULL_SID = '00000000000000000000000000000000';
const SID_KEY = 'owrt_ubus_sid';
const USER_KEY = 'owrt_ubus_user';
const MAX_CONCURRENCY = 2;

const UBUS_ERRORS = {
  0: 'OK',
  1: '無效的指令',
  2: '無效的參數或登入失敗',
  3: '找不到呼叫方法',
  4: '找不到系統物件',
  5: '請求無資料',
  6: '權限不足或登入已過期',
  7: '請求逾時',
  8: '不支援的操作',
  9: '未知錯誤'
};

function createDemoBackend() {
  let demoEmptyPwd = new URLSearchParams(window.location.search).get('empty_pwd') === '1';
  const startTs = Math.floor(Date.now() / 1000) - 8740117;
  let rxBytes = 1995008217;
  let txBytes = 4384594117;
  let mosdnsRunning = false;
  let wirelessCfg = {
    radio0: { band: '5g', channel: '153', htmode: 'HE80', txpower: 30 },
    default_radio0: { section: 'default_radio0', device: 'radio0', ifname: 'phy0-ap0', ssid: 'OWRT-5G', encryption: 'psk2+ccmp', key: 'demo-passphrase', disabled: false },
    radio1: { band: '2g', channel: '11', htmode: 'HT20', txpower: 23 },
    default_radio1: { section: 'default_radio1', device: 'radio1', ifname: 'phy1-ap0', ssid: 'OWRT-2.4G', encryption: 'psk2+ccmp', key: 'demo-passphrase', disabled: false },
    radio3: { band: '5g', channel: '36', htmode: 'HE160', txpower: 27 },
    default_radio3: { section: 'default_radio3', device: 'radio3', ifname: 'phy3-ap0', ssid: 'OWRT-5G-Turbo', encryption: 'sae-mixed', key: 'demo-passphrase', disabled: false }
  };
  let containers = [
    {
      Id: 'eea58eb60761f8175d6a85917bbfb345',
      Names: ['/homeassistant'],
      Image: 'ghcr.io/home-assistant/home-assistant:stable',
      State: 'running',
      Status: 'Up 4 days',
      HostConfig: { NetworkMode: 'host' }
    },
    {
      Id: 'b72e6b741102a8d1f3e59b7c84120001',
      Names: ['/adguardhome'],
      Image: 'adguard/adguardhome:latest',
      State: 'exited',
      Status: 'Exited (0) 2 hours ago',
      HostConfig: { NetworkMode: 'bridge' }
    }
  ];
  let upnpRules = [
    { num: '1', proto: 'UDP', extport: 8567, intaddr: '192.168.10.239', intport: 8567, descr: 'vod-stream-01', expires: 570730, host_hint: 'Phone-01' },
    { num: '2', proto: 'UDP', extport: 41641, intaddr: '192.168.10.190', intport: 41641, descr: 'NAT-PMP 41641 UDP', expires: 5593, host_hint: 'Workstation-A' },
    { num: '3', proto: 'TCP', extport: 51413, intaddr: '192.168.10.229', intport: 51413, descr: 'BitTorrent Sync', expires: 43100, host_hint: 'Workstation-B' }
  ];
  let mosdnsLog = '2026-12-17T22:50:12+0800 INFO mosdns v5.3.4-6 initialized (demo)\n2026-12-17T22:51:03+0800 INFO lazy_cache warmed 428 entries';
  let staticLeases = [
    { id: 'lease_1', name: 'nas', mac: '02:00:00:00:01:01', ip: '192.168.10.171', leasetime: '12h' }
  ];
  let portForwards = [
    { id: 'fwd_1', name: 'NAS Web', proto: 'tcp', src_dport: '8443', dest_ip: '192.168.10.171', dest_port: '443', enabled: true }
  ];
  let ledCfg = {
    enable: true,
    seconds: 5,
    lightLevel: 5,
    option: 'date timeBlink temp',
    value: 'OWRT',
    tempFlag: '4'
  };
  let concordRunning = true;
  let concordProxies = {
    Proxy: { name: 'Proxy', type: 'Selector', now: 'Node-JP', all: ['Node-JP', 'HK-Relay', 'DIRECT'] },
    Media: { name: 'Media', type: 'Selector', now: 'HK-Relay', all: ['HK-Relay', 'Node-JP', 'DIRECT'] },
    'Node-JP': { name: 'Node-JP', type: 'AnyTLS', history: [{ delay: 38 }] },
    'HK-Relay': { name: 'HK-Relay', type: 'Shadowsocks', history: [{ delay: 24 }] }
  };
  let concordConns = [
    { id: '1869', upload: 10615, download: 13524, chains: ['DIRECT'], rule: 'RuleSet', rulePayload: 'direct', host: 'cdn.example.com', dstIp: '198.51.100.28', dstPort: '443', network: 'tcp' },
    { id: '1871', upload: 3725, download: 3092, chains: ['Node-JP', 'Proxy'], rule: 'RuleSet', rulePayload: 'proxy', host: 'api.example.org', dstIp: '203.0.113.42', dstPort: '443', network: 'tcp' }
  ];
  let rcServices = {
    concord: { start: 99, stop: 10, enabled: false, running: true },
    athena_led: { start: 99, stop: 99, enabled: true, running: true },
    dockerd: { start: 99, enabled: true, running: true },
    mosdns: { start: 75, enabled: true, running: false },
    miniupnpd: { start: 94, stop: 15, enabled: true, running: true },
    'ddns-go': { start: 99, enabled: true, running: false },
    samba4: { start: 98, stop: 5, enabled: false, running: false },
    dnsmasq: { start: 19, enabled: true, running: true },
    firewall: { start: 19, enabled: true, running: true }
  };

  return async function mockCall(object, method, args = {}) {
    await new Promise((r) => setTimeout(r, 45));
    const jitter = (min, max) => Math.floor(min + Math.random() * (max - min));
    rxBytes += jitter(180000, 3200000);
    txBytes += jitter(45000, 620000);

    if (object === 'session' && method === 'login') {
      return { ubus_rpc_session: 'demo-session-token', data: { username: args.username || 'root' } };
    }
    if (object === 'session' && method === 'access') {
      return { access: true };
    }

    if (object === 'system' && method === 'board') {
      return {
        kernel: '6.18.38',
        hostname: 'OWRT',
        model: 'JDCloud RE-CS-02',
        release: { distribution: 'ImmortalWRT', version: 'SNAPSHOT', revision: 'r0-30e2876', target: 'qualcommax/ipq60xx' }
      };
    }
    if (object === 'system' && method === 'info') {
      return {
        uptime: Math.floor(Date.now() / 1000) - startTs,
        load: [jitter(420, 1450), jitter(1800, 2688), jitter(2100, 2592)],
        memory: { total: 941359104, free: 42580800, shared: 290816, buffered: 1470752, available: 509444096, cached: 486623616 },
        root: { total: 1969920, free: 1841264, used: 128656, avail: 1841264 },
        swap: { total: 1073737728, free: 994373632 }
      };
    }
    if (object === 'system' && method === 'reboot') return {};

    if (object === 'owrt.sys') {
      if (method === 'overview') {
        const user = jitter(2, 14);
        const sys = jitter(1, 8);
        const total = Math.min(100, user + sys + jitter(2, 10));
        return {
          cpu: { total, user, sys, idle: 100 - total },
          temps: [
            { name: 'cpu_thermal', label: 'CPU', celsius: +(62 + Math.random() * 5).toFixed(1) },
            { name: 'ath11k_hwmon', label: 'Wi-Fi 1', celsius: 59.0 },
            { name: 'ath11k_hwmon', label: 'Wi-Fi 2', celsius: 62.0 },
            { name: 'ath11k_hwmon', label: 'Wi-Fi 3', celsius: 68.4 }
          ],
          online_users: 39,
          ports: [
            { device: 'wan', role: 'wan', label: 'WAN', carrier: true, speed: 1000, duplex: 'full' },
            { device: 'lan1', role: 'lan', label: 'LAN1', carrier: true, speed: 2500, duplex: 'full' },
            { device: 'lan2', role: 'lan', label: 'LAN2', carrier: true, speed: 1000, duplex: 'full' },
            { device: 'lan3', role: 'lan', label: 'LAN3', carrier: false, speed: 0, duplex: '' },
            { device: 'lan4', role: 'lan', label: 'LAN4', carrier: false, speed: 0, duplex: '' }
          ],
          mounts: [
            { device: 'overlayfs:/overlay', mount: '/', size: 2017198080, used: 132198400, avail: 1884999680, free: 1884999680 },
            { device: '/dev/mmcblk0p27', mount: '/opt', size: 119764156416, used: 10810429440, avail: 108953726976, free: 108953726976 }
          ]
        };
      }
      if (method === 'processes') {
        return {
          processes: [
            { pid: 29649, user: 'root', vsz: '38m', stat: 'S', command: '/opt/bin/concord run -d /etc/concord/home' },
            { pid: 6213, user: 'root', vsz: '142m', stat: 'Ssl', command: '/usr/bin/dockerd --config-file=/tmp/dockerd/daemon.json' },
            { pid: 4987, user: 'root', vsz: '12m', stat: 'S', command: 'nginx: master process /usr/sbin/nginx' },
            { pid: 31888, user: 'root', vsz: '4536', stat: 'S', command: '/sbin/rpcd -s /var/run/ubus/ubus.sock -t 30' }
          ]
        };
      }
      if (method === 'conntrack') {
        return {
          total: 2,
          entries: [
            { layer3: 'ipv4', proto: 'tcp', src: '192.168.10.226', sport: 51422, dst: '17.253.144.10', dport: 443, state: 'ESTABLISHED', bytes: 284120 },
            { layer3: 'ipv4', proto: 'udp', src: '192.168.10.207', sport: 43101, dst: '119.29.29.29', dport: 53, state: '', bytes: 4210 }
          ]
        };
      }
      if (method === 'auth_status') return { password_empty: demoEmptyPwd };
      if (method === 'set_password') {
        demoEmptyPwd = false;
        return { ok: true };
      }
    }

    if (object === 'owrt.net') {
      if (method === 'clients') {
        return {
          dhcp_leases: [
            { expires: 43065, hostname: 'iPhone', mac: '02:00:00:00:01:02', ip: '192.168.10.226' },
            { expires: 37813, hostname: 'Android-Phone', mac: '02:00:00:00:01:03', ip: '192.168.10.207' },
            { expires: 42899, hostname: 'Phone-01', mac: '02:00:00:00:01:04', ip: '192.168.10.239' },
            { expires: 36435, hostname: 'Workstation-B', mac: '02:00:00:00:01:05', ip: '192.168.10.229' },
            { expires: 31322, hostname: 'Phone-02', mac: '02:00:00:00:01:06', ip: '192.168.10.194' },
            { expires: 30402, hostname: 'Watch', mac: '02:00:00:00:01:07', ip: '192.168.10.180' },
            { expires: 41773, hostname: 'Smart-Speaker', mac: '02:00:00:00:01:08', ip: '192.168.10.159' }
          ],
          neighbors: [
            { ip: '192.168.10.190', mac: '02:00:00:00:01:09', dev: 'br-lan', state: 'REACHABLE' },
            { ip: '192.168.10.145', mac: '02:00:00:00:01:0A', dev: 'br-lan', state: 'STALE' }
          ],
          static_leases: staticLeases
        };
      }
      if (method === 'wol') {
        return { ok: true, code: 0, stdout: `Sent magic packet to ${args.mac} via ${args.iface || 'br-lan'}`, stderr: '' };
      }
      if (method === 'leases_list') return { leases: staticLeases };
      if (method === 'lease_set') {
        const mac = String(args.mac || '').toUpperCase();
        const existing = staticLeases.find((l) => (args.id && l.id === args.id) || l.mac === mac);
        if (existing) {
          Object.assign(existing, { name: args.name, mac, ip: args.ip, leasetime: args.leasetime || '12h' });
          return { ok: true, lease: existing };
        }
        const lease = { id: `lease_${Date.now().toString(36)}`, name: args.name, mac, ip: args.ip, leasetime: args.leasetime || '12h' };
        staticLeases.push(lease);
        return { ok: true, lease };
      }
      if (method === 'lease_delete') {
        staticLeases = staticLeases.filter((l) => l.id !== args.id);
        return { ok: true };
      }
      if (method === 'wifi_list') {
        return {
          radios: [
            {
              section: 'default_radio0',
              radioName: 'radio0',
              ifname: 'phy0-ap0',
              ssid: wirelessCfg.default_radio0.ssid,
              encryption: wirelessCfg.default_radio0.encryption,
              key: wirelessCfg.default_radio0.key,
              band: '5GHz',
              htmode: 'HE80',
              channel: wirelessCfg.radio0.channel,
              txpower: 24,
              disabled: wirelessCfg.default_radio0.disabled,
              up: !wirelessCfg.default_radio0.disabled
            },
            {
              section: 'default_radio1',
              radioName: 'radio1',
              ifname: 'phy1-ap0',
              ssid: wirelessCfg.default_radio1.ssid,
              encryption: wirelessCfg.default_radio1.encryption,
              key: wirelessCfg.default_radio1.key,
              band: '2.4GHz',
              htmode: 'HT20',
              channel: wirelessCfg.radio1.channel,
              txpower: 23,
              disabled: wirelessCfg.default_radio1.disabled,
              up: !wirelessCfg.default_radio1.disabled
            },
            {
              section: 'default_radio3',
              radioName: 'radio3',
              ifname: 'phy3-ap0',
              ssid: wirelessCfg.default_radio3.ssid,
              encryption: wirelessCfg.default_radio3.encryption,
              key: wirelessCfg.default_radio3.key,
              band: '5GHz',
              htmode: 'HE160',
              channel: wirelessCfg.radio3.channel,
              txpower: 24,
              disabled: wirelessCfg.default_radio3.disabled,
              up: !wirelessCfg.default_radio3.disabled
            }
          ]
        };
      }
      if (method === 'wifi_toggle') {
        if (wirelessCfg[args.section]) wirelessCfg[args.section].disabled = Boolean(args.disabled);
        return { ok: true };
      }
      if (method === 'wifi_set') {
        if (wirelessCfg[args.section]) {
          Object.assign(wirelessCfg[args.section], {
            ssid: args.ssid,
            encryption: args.encryption,
            ...(args.encryption !== 'none' ? { key: args.key } : {})
          });
        }
        if (args.radioName && wirelessCfg[args.radioName] && args.channel) {
          wirelessCfg[args.radioName].channel = args.channel;
        }
        return { ok: true };
      }
      if (method === 'forwards_list') return { rules: portForwards };
      if (method === 'forward_set') {
        const rule = {
          id: args.id || `fwd_${Date.now().toString(36)}`,
          name: args.name,
          proto: args.proto || 'tcp',
          src_dport: String(args.src_dport),
          dest_ip: args.dest_ip,
          dest_port: String(args.dest_port || args.src_dport),
          enabled: args.enabled !== false
        };
        portForwards.push(rule);
        return { ok: true, rules: portForwards };
      }
      if (method === 'forward_toggle') {
        portForwards = portForwards.map((r) => (r.id === args.id ? { ...r, enabled: Boolean(args.enabled) } : r));
        return { ok: true, rules: portForwards };
      }
      if (method === 'forward_delete') {
        portForwards = portForwards.filter((r) => r.id !== args.id);
        return { ok: true, rules: portForwards };
      }
      if (method === 'diag') {
        const host = args.target || '1.1.1.1';
        if (args.mode === 'ping') {
          return { ok: true, code: 0, stdout: `PING ${host} (${host}): 56 data bytes\n64 bytes from ${host}: seq=0 ttl=57 time=12.4 ms\n64 bytes from ${host}: seq=1 ttl=57 time=12.1 ms\n--- ${host} ping statistics ---\n2 packets transmitted, 2 packets received, 0% packet loss`, stderr: '' };
        }
        if (args.mode === 'nslookup') {
          return { ok: true, code: 0, stdout: `Server:\t\t127.0.0.1\nAddress:\t127.0.0.1:53\n\nName:\t${host}\nAddress: 1.1.1.1`, stderr: '' };
        }
        return { ok: true, code: 0, stdout: `traceroute to ${host}, 15 hops max\n 1  203.0.113.1  4.210 ms\n 2  * * *\n 3  ${host}  13.105 ms`, stderr: '' };
      }
    }

    if (object === 'network.wireless' && method === 'status') {
      return {
        radio0: {
          up: !wirelessCfg.default_radio0.disabled,
          config: wirelessCfg.radio0,
          interfaces: [{ section: 'default_radio0', ifname: 'phy0-ap0', config: wirelessCfg.default_radio0 }]
        },
        radio1: {
          up: !wirelessCfg.default_radio1.disabled,
          config: wirelessCfg.radio1,
          interfaces: [{ section: 'default_radio1', ifname: 'phy1-ap0', config: wirelessCfg.default_radio1 }]
        },
        radio3: {
          up: !wirelessCfg.default_radio3.disabled,
          config: wirelessCfg.radio3,
          interfaces: [{ section: 'default_radio3', ifname: 'phy3-ap0', config: wirelessCfg.default_radio3 }]
        }
      };
    }

    if (object.startsWith('network.interface.') && method === 'restart') {
      return {};
    }

    if (object === 'network.interface' && method === 'dump') {
      return {
        interface: [
          {
            interface: 'lan',
            up: true,
            uptime: 8740088,
            l3_device: 'br-lan',
            proto: 'static',
            device: 'br-lan',
            'ipv4-address': [{ address: '192.168.10.1', mask: 24 }]
          },
          { interface: 'wan', up: false, pending: true, proto: 'dhcp', device: 'wan' },
          {
            interface: 'wan6',
            up: true,
            uptime: 73335,
            l3_device: 'pppoe-wan6',
            proto: 'pppoe',
            device: 'wan',
            'ipv4-address': [{ address: '203.0.113.49', mask: 32, ptpaddress: '203.0.113.1' }],
            route: [{ target: '0.0.0.0', mask: 0, nexthop: '203.0.113.1' }],
            'dns-server': ['1.1.1.1', '8.8.8.8']
          }
        ]
      };
    }

    if (object === 'network.device' && method === 'status') {
      if (args.name === 'br-lan') {
        return { up: true, carrier: true, speed: '1000F', 'bridge-members': ['lan1', 'lan2', 'lan3', 'lan4', 'phy0-ap0', 'phy1-ap0', 'phy3-ap0'], statistics: { rx_bytes: 102576130051, tx_bytes: 944229407694 } };
      }
      if (args.name) {
        return { up: true, carrier: true, speed: '1000F', statistics: { rx_bytes: rxBytes, tx_bytes: txBytes } };
      }
      return {
        'pppoe-wan6': { up: true, carrier: true, speed: '1000F', statistics: { rx_bytes: rxBytes, tx_bytes: txBytes } },
        'br-lan': { up: true, carrier: true, speed: '1000F', statistics: { rx_bytes: 102576130051, tx_bytes: 944229407694 } },
        wan: { up: true, carrier: true, speed: '1000F', statistics: { rx_bytes: rxBytes, tx_bytes: txBytes } },
        lan1: { up: true, carrier: true, speed: '2500F', statistics: { rx_bytes: 0, tx_bytes: 0 } },
        lan2: { up: true, carrier: true, speed: '1000F', statistics: { rx_bytes: 0, tx_bytes: 0 } },
        lan3: { up: false, carrier: false, speed: '', statistics: { rx_bytes: 0, tx_bytes: 0 } },
        lan4: { up: false, carrier: false, speed: '', statistics: { rx_bytes: 0, tx_bytes: 0 } }
      };
    }

    if (object === 'iwinfo') {
      if (method === 'info') {
        if (args.device === 'phy0-ap0') return { ssid: wirelessCfg.default_radio0.ssid, channel: 149, frequency: 5745, txpower: 24, hwmode: 'ax', htmode: 'HE80' };
        if (args.device === 'phy1-ap0') return { ssid: wirelessCfg.default_radio1.ssid, channel: 11, frequency: 2462, txpower: 23, hwmode: 'n', htmode: 'HT20' };
        return { ssid: wirelessCfg.default_radio3.ssid, channel: 36, frequency: 5180, txpower: 24, hwmode: 'ax', htmode: 'HE160' };
      }
      if (method === 'assoclist') {
        if (args.device === 'phy0-ap0') {
          return {
            results: [
              { mac: '02:00:00:00:01:02', signal: -44, connected_time: 18420, rx: { rate: 1201000 }, tx: { rate: 1080000 } },
              { mac: '02:00:00:00:01:03', signal: -53, connected_time: 9210, rx: { rate: 866700 }, tx: { rate: 960000 } },
              { mac: '02:00:00:00:01:04', signal: -61, connected_time: 4320, rx: { rate: 648000 }, tx: { rate: 720000 } }
            ]
          };
        }
        if (args.device === 'phy1-ap0') {
          return {
            results: [
              { mac: '02:00:00:00:01:08', signal: -69, connected_time: 98400, rx: { rate: 144400 }, tx: { rate: 130000 } },
              { mac: '02:00:00:00:01:07', signal: -75, connected_time: 2100, rx: { rate: 72200 }, tx: { rate: 65000 } }
            ]
          };
        }
        return {
          results: [
            { mac: '02:00:00:00:01:06', signal: -49, connected_time: 15200, rx: { rate: 1441200 }, tx: { rate: 1201000 } }
          ]
        };
      }
      if (method === 'scan') {
        return {
          results: [
            { ssid: 'OWRT-5G', bssid: '02:00:00:00:02:01', channel: 149, signal: -34, encryption: { enabled: true, wpa: [2] } },
            { ssid: 'Neighbor-5G', bssid: '02:00:00:00:02:02', channel: 36, signal: -64, encryption: { enabled: true, wpa: [2, 3] } },
            { ssid: 'Guest-Net', bssid: '02:00:00:00:02:03', channel: 6, signal: -74, encryption: { enabled: true, wpa: [2] } }
          ]
        };
      }
    }

    if (object.startsWith('hostapd.') && method === 'del_client') {
      return {};
    }

    if (object === 'owrt.docker') {
      if (method === 'containers') return { ok: true, code: 200, containers };
      if (method === 'container_logs') {
        return { ok: true, code: 200, log: '2026-12-17 15:12:04 INFO Home Assistant Core initialized\n2026-12-17 15:12:08 INFO HTTP server listening on 8123' };
      }
      if (method === 'container_action') {
        containers = containers.map((c) => {
          if (c.Id !== args.id) return c;
          const nextRunning = args.action === 'start' || args.action === 'restart';
          return { ...c, State: nextRunning ? 'running' : 'exited', Status: nextRunning ? 'Up 1 second' : 'Exited (0) just now' };
        });
        return { ok: true, code: 204 };
      }
      if (method === 'images') {
        return {
          ok: true,
          code: 200,
          images: [
            { Id: 'sha256:b0e1ee82', RepoTags: ['ghcr.io/home-assistant/home-assistant:stable'], Size: 1682309120, Containers: 1 },
            { Id: 'sha256:a12f0044', RepoTags: ['adguard/adguardhome:latest'], Size: 72351744, Containers: 1 }
          ]
        };
      }
    }

    if (object === 'owrt.svc') {
      if (method === 'led_get') return ledCfg;
      if (method === 'led_toggle') {
        ledCfg.enable = Boolean(args.enable);
        return { ok: true, led: ledCfg };
      }
      if (method === 'led_set') {
        Object.assign(ledCfg, {
          lightLevel: args.lightLevel ?? ledCfg.lightLevel,
          seconds: args.seconds ?? ledCfg.seconds,
          option: args.option || ledCfg.option,
          value: args.value ?? ledCfg.value
        });
        return { ok: true, led: ledCfg };
      }
      if (method === 'mosdns_status') {
        return { version: 'v5.3.4-6', running: mosdnsRunning, enabled: true, listen_port: '5335', api_port: 9091, geoip: 'geoip-only-cn-private' };
      }
      if (method === 'mosdns_flush') return mosdnsRunning ? { ok: true } : { ok: false, error: 'MosDNS 服務尚未啟動' };
      if (method === 'mosdns_log') return { ok: true, log: mosdnsLog };
      if (method === 'mosdns_clean_log') { mosdnsLog = ''; return { ok: true }; }
      if (method === 'upnp_list') return { rules: upnpRules };
      if (method === 'upnp_delete') {
        upnpRules = upnpRules.filter((r) => r.num !== String(args.token));
        return { ok: true };
      }
    }

    if (object === 'concord') {
      if (method === 'status') {
        return {
          version: 'v0.1.0',
          running: concordRunning ? 1 : 0,
          rss_kb: concordRunning ? 37556 : 0,
          configs: JSON.stringify({ mode: 'rule', 'mixed-port': 7890 }),
          connections: concordConns.length
        };
      }
      if (method === 'proxy_action') {
        const a = args.arguments || {};
        if (a.action === 'list') return { proxies: concordProxies };
        if (a.action === 'select' && concordProxies[a.group]) {
          concordProxies[a.group].now = a.name;
          return { ok: true };
        }
        if (a.action === 'test_all') return { 'Node-JP': 36, 'HK-Relay': 22 };
      }
      if (method === 'conn_list') return { connections: concordConns };
      if (method === 'conn_close') {
        const a = args.arguments || {};
        concordConns = a.all ? [] : concordConns.filter((c) => c.id !== a.id);
        return { ok: true };
      }
      if (method === 'log_tail') {
        return { content: 'time="2026-12-17T23:20:01+08:00" level=info msg="[TCP] 192.168.10.226 --> api.example.org:443 match RuleSet(proxy) using Proxy[Node-JP]"' };
      }
      if (method === 'service') {
        const act = args.arguments?.action;
        concordRunning = act === 'start' || act === 'restart';
        rcServices.concord.running = concordRunning;
        return { ok: true };
      }
    }

    if (object === 'rc') {
      if (method === 'list') {
        if (!args.name) return rcServices;
        return rcServices[args.name] ? { [args.name]: rcServices[args.name] } : {};
      }
      if (method === 'init') {
        const s = rcServices[args.name];
        if (s) {
          if (args.action === 'start' || args.action === 'restart') s.running = true;
          if (args.action === 'stop') s.running = false;
          if (args.action === 'enable') s.enabled = true;
          if (args.action === 'disable') s.enabled = false;
        }
        if (args.name === 'mosdns') mosdnsRunning = Boolean(rcServices.mosdns.running);
        return { code: 0 };
      }
    }

    if (object === 'log' && method === 'read') {
      const now = Date.now();
      return {
        log: [
          { id: 1, priority: 30, time: now - 42000, msg: 'hostapd: phy0-ap0: AP-STA-CONNECTED 02:00:00:00:01:02' },
          { id: 2, priority: 38, time: now - 28000, msg: 'sshd-session[2023]: Accepted publickey for root from 192.168.10.170 port 50004' },
          { id: 3, priority: 29, time: now - 15000, msg: 'dnsmasq-dhcp[1]: DHCPACK(br-lan) 192.168.10.226 02:00:00:00:01:02 iPhone' },
          { id: 4, priority: 28, time: now - 6000, msg: 'pppd[4120]: LCP keepalive check passed on pppoe-wan6' },
          { id: 5, priority: 30, time: now - 1500, msg: 'rpcd: Session validated for root' }
        ]
      };
    }

    return {};
  };
}

class UbusClient {
  constructor() {
    this.sid = localStorage.getItem(SID_KEY) || sessionStorage.getItem(SID_KEY) || '';
    this.username = localStorage.getItem(USER_KEY) || sessionStorage.getItem(USER_KEY) || 'root';
    this.nextId = 1;
    this.active = 0;
    this.queue = [];
    this.onUnauthorized = null;
    this.demoBackend = null;
    this._verifyingPromise = null;
    this.isDemo = new URLSearchParams(window.location.search).get('demo') === '1';
  }

  _enqueue(fn) {
    return new Promise((resolve, reject) => {
      this.queue.push({ fn, resolve, reject });
      this._drain();
    });
  }

  _drain() {
    while (this.active < MAX_CONCURRENCY && this.queue.length > 0) {
      const task = this.queue.shift();
      this.active++;
      Promise.resolve()
        .then(task.fn)
        .then(task.resolve, task.reject)
        .finally(() => {
          this.active--;
          this._drain();
        });
    }
  }

  async call(object, method, args = {}, opts = {}) {
    if (this.isDemo) {
      if (!this.demoBackend) this.demoBackend = createDemoBackend();
      return this.demoBackend(object, method, args);
    }

    const sid = opts.sid || this.sid || NULL_SID;
    let deniedError = null;
    try {
      return await this._enqueue(async () => {
        const controller = new AbortController();
        const timeoutMs = opts.timeoutMs || 15000;
        const timer = setTimeout(() => controller.abort(), timeoutMs);
        let resp;
        try {
          resp = await fetch('/ubus', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            signal: controller.signal,
            body: JSON.stringify({
              jsonrpc: '2.0',
              id: this.nextId++,
              method: 'call',
              params: [sid, object, method, args]
            })
          });
        } catch (err) {
          if (err.name === 'AbortError') throw new Error('請求逾時，請檢查路由器連線');
          throw new Error('無法連線至路由器 (/ubus)');
        } finally {
          clearTimeout(timer);
        }

        if (!resp.ok) {
          throw new Error(`HTTP 錯誤 (${resp.status})`);
        }

        const json = await resp.json();
        if (json.error) {
          const err = new Error(json.error.message || `RPC 錯誤 (${json.error.code})`);
          if ((json.error.code === -32002 || json.error.code === -32000) && !opts.skipAuthRedirect) {
            err._accessDenied = true;
          }
          throw err;
        }

        const result = json.result;
        if (!Array.isArray(result)) {
          throw new Error('無效的 ubus 回應格式');
        }

        const [code, data] = result;
        if (code !== 0) {
          const err = new Error(UBUS_ERRORS[code] || `ubus 錯誤碼 ${code}`);
          err.ubusCode = code;
          if (code === 6 && !opts.skipAuthRedirect) {
            err._accessDenied = true;
          }
          throw err;
        }

        return data || {};
      });
    } catch (err) {
      deniedError = err;
      if (err._accessDenied) {
        await this._handleAccessDenied();
      }
      throw deniedError;
    }
  }

  async _verifySessionStillAlive() {
    if (!this.sid) return false;
    if (this._verifyingPromise) return this._verifyingPromise;
    this._verifyingPromise = (async () => {
      try {
        const res = await this.call(
          'session',
          'access',
          { scope: 'ubus', object: 'system', function: 'info' },
          { skipAuthRedirect: true, timeoutMs: 5000 }
        );
        return Boolean(res && res.access === true);
      } catch {
        return false;
      } finally {
        this._verifyingPromise = null;
      }
    })();
    return this._verifyingPromise;
  }

  async _handleAccessDenied() {
    const alive = await this._verifySessionStillAlive();
    if (!alive && this.sid) {
      this.clearSession();
      if (typeof this.onUnauthorized === 'function') this.onUnauthorized();
    }
  }

  async login(username, password, remember = true) {
    const data = await this.call(
      'session',
      'login',
      { username, password, timeout: 3600 },
      { sid: NULL_SID, skipAuthRedirect: true }
    );
    if (!data || !data.ubus_rpc_session) {
      throw new Error('登入失敗，未取得 Session');
    }
    this.sid = data.ubus_rpc_session;
    this.username = username;
    this.clearStorageOnly();
    const store = remember ? localStorage : sessionStorage;
    store.setItem(SID_KEY, this.sid);
    store.setItem(USER_KEY, username);
    return data;
  }

  async validateSession() {
    if (this.isDemo) return true;
    if (!this.sid) return false;
    try {
      const res = await this.call(
        'session',
        'access',
        { scope: 'ubus', object: 'system', function: 'board' },
        { skipAuthRedirect: true, timeoutMs: 6000 }
      );
      if (res && res.access === true) return true;
      this.clearSession();
      return false;
    } catch {
      this.clearSession();
      return false;
    }
  }

  async logout() {
    this.clearSession();
  }

  clearStorageOnly() {
    localStorage.removeItem(SID_KEY);
    localStorage.removeItem(USER_KEY);
    sessionStorage.removeItem(SID_KEY);
    sessionStorage.removeItem(USER_KEY);
  }

  clearSession() {
    this.sid = '';
    this.clearStorageOnly();
  }
}

export const ubus = new UbusClient();

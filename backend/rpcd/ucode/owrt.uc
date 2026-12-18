'use strict';

import {
	access,
	mkdir,
	opendir,
	popen,
	readfile,
	rename,
	stat,
	writefile
} from 'fs';
import { connect as ubus_connect } from 'ubus';
import { cursor as uci_cursor } from 'uci';

const OWRT_DIR = '/etc/owrt';
const STATE_PATH = '/etc/owrt/state.json';
const STATE_TMP = '/etc/owrt/state.json.tmp';
const DNSMASQ_HOSTS_PATH = '/etc/owrt/dnsmasq-hosts.conf';
const DNSMASQ_CONF_PATH = '/etc/dnsmasq.conf';
const FORWARDS_NFT_PATH = '/etc/owrt/forwards.nft';
const CPU_STAT_TMP = '/tmp/owrt-cpu-stat.json';

function shellquote(s) {
	return "'" + replace(`${s}`, "'", "'\\''") + "'";
}

function valid_mac(mac) {
	return type(mac) == 'string' && match(mac, /^([0-9A-Fa-f]{2}:){5}[0-9A-Fa-f]{2}$/) != null;
}

function valid_ipv4(ip) {
	if (type(ip) != 'string') return false;
	const m = match(ip, /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
	if (!m) return false;
	for (let i = 1; i <= 4; i++) {
		const n = int(m[i]);
		if (n < 0 || n > 255) return false;
	}
	return true;
}

function valid_hostname(name) {
	return type(name) == 'string' && match(name, /^[A-Za-z0-9._-]{1,63}$/) != null;
}

function valid_port_spec(spec) {
	const s = trim(`${spec}`);
	const m = match(s, /^(\d{1,5})(?:-(\d{1,5}))?$/);
	if (!m) return false;
	const p1 = int(m[1]);
	if (p1 < 1 || p1 > 65535) return false;
	if (m[2]) {
		const p2 = int(m[2]);
		if (p2 < p1 || p2 > 65535) return false;
	}
	return true;
}

function valid_iface(iface) {
	return type(iface) == 'string' && match(iface, /^[A-Za-z0-9_.:-]{1,32}$/) != null;
}

function ensure_owrt_dir() {
	if (!stat(OWRT_DIR)) {
		mkdir(OWRT_DIR, 493);
	}
}

function exec_capture(cmd) {
	const p = popen(cmd + ' 2>&1', 'r');
	if (!p) return { code: 126, stdout: 'failed to execute command' };
	const out = p.read('all') || '';
	const code = p.close();
	return { code: int(code), stdout: trim(out) };
}

function read_trimmed(path) {
	const raw = readfile(path);
	return raw == null ? null : trim(raw);
}

/*
 * Isolated internal UCI adapter for subsystems whose upstream daemons
 * (mac80211 netifd handler, athena_led init) still read /etc/config/*.
 * Never exposed over ubus; replaced directly when moving to Tier 3.
 */
function bootstrap_from_legacy_config() {
	const state = {
		version: 1,
		static_leases: [],
		port_forwards: [],
		wifi: {},
		athena_led: {
			enable: true,
			lightLevel: 5,
			seconds: 5,
			option: 'timeBlink',
			value: '',
			tempFlag: '4'
		}
	};

	try {
		const c = uci_cursor();
		let idx = 1;
		c.foreach('dhcp', 'host', (s) => {
			if (s.mac && s.ip) {
				push(state.static_leases, {
					id: `lease_${idx++}`,
					name: s.name || s.mac,
					mac: uc(s.mac),
					ip: s.ip,
					leasetime: s.leasetime || '12h'
				});
			}
		});

		let fidx = 1;
		c.foreach('firewall', 'redirect', (s) => {
			if (s.target != 'SNAT' && s.src_dport && s.dest_ip) {
				const proto = type(s.proto) == 'array' ? join(' ', s.proto) : (s.proto || 'tcp udp');
				push(state.port_forwards, {
					id: `fwd_${fidx++}`,
					name: s.name || `Rule ${fidx}`,
					proto: proto,
					src_dport: `${s.src_dport}`,
					dest_ip: s.dest_ip,
					dest_port: `${s.dest_port || s.src_dport}`,
					enabled: s.enabled != '0'
				});
			}
		});

		const led = c.get_all('athena_led', 'config');
		if (led) {
			state.athena_led = {
				enable: led.enable != '0',
				lightLevel: int(led.lightLevel ?? 5),
				seconds: int(led.seconds ?? 5),
				option: led.option || 'timeBlink',
				value: led.value || '',
				tempFlag: `${led.tempFlag || '4'}`
			};
		}
		c.unload();
	} catch (e) {
		// Fall back cleanly if legacy UCI configs are absent (Tier 3 / clean image)
	}

	return state;
}

function save_state(state) {
	ensure_owrt_dir();
	writefile(STATE_TMP, sprintf('%.2J\n', state));
	rename(STATE_TMP, STATE_PATH);
}

function load_state() {
	ensure_owrt_dir();
	const raw = readfile(STATE_PATH);
	if (raw != null) {
		try {
			const parsed = json(raw);
			if (type(parsed) == 'object') {
				parsed.version = parsed.version || 1;
				parsed.static_leases = parsed.static_leases || [];
				parsed.port_forwards = parsed.port_forwards || [];
				parsed.wifi = parsed.wifi || {};
				parsed.athena_led = parsed.athena_led || {
					enable: true,
					lightLevel: 5,
					seconds: 5,
					option: 'timeBlink',
					value: '',
					tempFlag: '4'
				};
				return parsed;
			}
		} catch (e) {
			// Re-bootstrap if state.json was corrupted
		}
	}

	const initial = bootstrap_from_legacy_config();
	save_state(initial);
	return initial;
}

function sync_dnsmasq_hosts(leases) {
	ensure_owrt_dir();
	const lines = ['# Managed by owrt.uc (zero-UCI static leases)'];
	for (let l in leases) {
		const lt = l.leasetime ? `,${l.leasetime}` : '';
		push(lines, `dhcp-host=${uc(l.mac)},${l.ip},${l.name}${lt}`);
	}
	writefile(DNSMASQ_HOSTS_PATH + '.tmp', join('\n', lines) + '\n');
	rename(DNSMASQ_HOSTS_PATH + '.tmp', DNSMASQ_HOSTS_PATH);

	const confLine = `conf-file=${DNSMASQ_HOSTS_PATH}`;
	const curConf = readfile(DNSMASQ_CONF_PATH) || '';
	if (index(curConf, confLine) == -1) {
		const sep = (length(curConf) > 0 && substr(curConf, -1) != '\n') ? '\n' : '';
		writefile(DNSMASQ_CONF_PATH, curConf + sep + confLine + '\n');
	}

	system(['/etc/init.d/dnsmasq', 'reload']);
}

function sync_port_forwards_nft(rules) {
	ensure_owrt_dir();
	const preRules = [];
	const fwdRules = [];

	for (let r in rules) {
		if (!r.enabled) continue;
		const protos = [];
		const pstr = lc(`${r.proto || 'tcp'}`);
		if (index(pstr, 'tcp') != -1) push(protos, 'tcp');
		if (index(pstr, 'udp') != -1) push(protos, 'udp');
		if (!length(protos)) push(protos, 'tcp');

		const ext = `${r.src_dport}`;
		const intp = `${r.dest_port || r.src_dport}`;

		for (let p in protos) {
			push(
				preRules,
				`\t\tiifname != "br-lan" iifname != "lo" ${p} dport ${ext} dnat ip to ${r.dest_ip}:${intp}`
			);
			push(
				fwdRules,
				`\t\tip daddr ${r.dest_ip} ${p} dport ${intp} accept`
			);
		}
	}

	const nftText = [
		'add table inet owrt_nat',
		'delete table inet owrt_nat',
		'table inet owrt_nat {',
		'\tchain prerouting {',
		'\t\ttype nat hook prerouting priority dstnat - 5; policy accept;',
		join('\n', preRules),
		'\t}',
		'\tchain forward {',
		'\t\ttype filter hook forward priority filter - 5; policy accept;',
		join('\n', fwdRules),
		'\t}',
		'}',
		''
	];

	writefile(FORWARDS_NFT_PATH + '.tmp', join('\n', nftText));
	rename(FORWARDS_NFT_PATH + '.tmp', FORWARDS_NFT_PATH);
	const rc = system(['/usr/sbin/nft', '-f', FORWARDS_NFT_PATH]);
	return rc === 0;
}

function internal_read_wireless() {
	const devices = {};
	const ifaces = [];
	try {
		const c = uci_cursor();
		c.foreach('wireless', 'wifi-device', (s) => {
			devices[s['.name']] = {
				name: s['.name'],
				band: s.band || '',
				channel: s.channel || 'auto',
				htmode: s.htmode || '',
				txpower: s.txpower || '',
				disabled: s.disabled == '1'
			};
		});
		c.foreach('wireless', 'wifi-iface', (s) => {
			push(ifaces, {
				section: s['.name'],
				device: s.device || '',
				ssid: s.ssid || '',
				encryption: s.encryption || 'none',
				key: s.key || '',
				disabled: s.disabled == '1'
			});
		});
		c.unload();
	} catch (e) {}
	return { devices, ifaces };
}

function internal_write_wireless_iface(section, radioName, values, channel) {
	const c = uci_cursor();
	for (let k, v in values) {
		c.set('wireless', section, k, v);
	}
	if (channel != null && channel != '' && radioName) {
		c.set('wireless', radioName, 'channel', `${channel}`);
	}
	c.commit('wireless');
	c.unload();

	const u = ubus_connect();
	let rc = -1;
	if (u) {
		const res = u.call('network.wireless', 'reconf', {});
		u.disconnect();
		if (res != null) rc = 0;
	}
	if (rc !== 0) {
		system(['/sbin/wifi', 'reload']);
	}
}

function internal_write_athena_led(led) {
	try {
		const c = uci_cursor();
		c.set('athena_led', 'config', 'enable', led.enable ? '1' : '0');
		c.set('athena_led', 'config', 'lightLevel', `${led.lightLevel}`);
		c.set('athena_led', 'config', 'seconds', `${led.seconds}`);
		c.set('athena_led', 'config', 'option', `${led.option || 'timeBlink'}`);
		c.set('athena_led', 'config', 'value', `${led.value || ''}`);
		c.commit('athena_led');
		c.unload();
	} catch (e) {}
	system(['/etc/init.d/athena_led', led.enable ? 'restart' : 'stop']);
}

function read_proc_cpu_sample() {
	const raw = readfile('/proc/stat');
	if (!raw) return null;
	const first = split(raw, '\n')[0] || '';
	const parts = split(trim(first), /\s+/);
	if (parts[0] != 'cpu' || length(parts) < 8) return null;

	const user = int(parts[1]) + int(parts[2]);
	const sys = int(parts[3]) + int(parts[6]) + int(parts[7]);
	const idle = int(parts[4]) + int(parts[5]);
	const total = user + sys + idle;
	return { user, sys, idle, total };
}

function get_cpu_percentages() {
	let prev = null;
	const cached = readfile(CPU_STAT_TMP);
	if (cached) {
		try { prev = json(cached); } catch (e) { prev = null; }
	}

	let cur = read_proc_cpu_sample();
	if (!cur) return { total: 0, user: 0, sys: 0, idle: 100 };

	if (!prev || cur.total <= prev.total) {
		prev = cur;
		system(['usleep', '120000']);
		cur = read_proc_cpu_sample() || cur;
	}

	writefile(CPU_STAT_TMP, sprintf('%J', cur));

	const dt = cur.total - prev.total;
	if (dt <= 0) return { total: 0, user: 0, sys: 0, idle: 100 };

	const userPct = int(((cur.user - prev.user) * 100 + dt / 2) / dt);
	const sysPct = int(((cur.sys - prev.sys) * 100 + dt / 2) / dt);
	const idlePct = int(((cur.idle - prev.idle) * 100 + dt / 2) / dt);
	const totalPct = 100 - idlePct;

	return {
		total: totalPct < 0 ? 0 : (totalPct > 100 ? 100 : totalPct),
		user: userPct < 0 ? 0 : (userPct > 100 ? 100 : userPct),
		sys: sysPct < 0 ? 0 : (sysPct > 100 ? 100 : sysPct),
		idle: idlePct < 0 ? 0 : (idlePct > 100 ? 100 : idlePct)
	};
}

function get_hwmon_temps() {
	const temps = [];
	let hasCpu = false;
	let wifiIdx = 0;

	const dir = opendir('/sys/class/hwmon');
	if (dir) {
		const entries = [];
		let entry;
		while ((entry = dir.read()) != null) {
			if (substr(entry, 0, 5) == 'hwmon') push(entries, entry);
		}
		dir.close();
		sort(entries);

		for (let h in entries) {
			const base = `/sys/class/hwmon/${h}`;
			const name = read_trimmed(`${base}/name`) || h;
			const rawTemp = read_trimmed(`${base}/temp1_input`);
			if (rawTemp == null) continue;
			const celsius = int(rawTemp) / 1000.0;

			if (name == 'cpu_thermal') {
				hasCpu = true;
				push(temps, { name, label: 'CPU', celsius });
			} else if (name == 'ath11k_hwmon' || index(name, 'wifi') != -1) {
				wifiIdx++;
				push(temps, { name, label: `Wi-Fi ${wifiIdx}`, celsius });
			}
		}
	}

	if (!hasCpu) {
		const tz = read_trimmed('/sys/class/thermal/thermal_zone0/temp');
		if (tz != null) {
			unshift(temps, { name: 'thermal_zone0', label: 'CPU', celsius: int(tz) / 1000.0 });
		}
	}

	return temps;
}

function count_online_arp() {
	const raw = readfile('/proc/net/arp');
	if (!raw) return 0;
	const lines = split(trim(raw), '\n');
	const seen = {};
	for (let i = 1; i < length(lines); i++) {
		const cols = split(trim(lines[i]), /\s+/);
		if (length(cols) < 4) continue;
		const flags = cols[2];
		const mac = uc(cols[3]);
		if (flags != '0x0' && mac != '00:00:00:00:00:00') {
			seen[mac] = true;
		}
	}
	return length(keys(seen));
}

function get_builtin_ports() {
	const ports = [];
	const raw = readfile('/etc/board.json');
	let board = {};
	if (raw) {
		try { board = json(raw); } catch (e) { board = {}; }
	}

	const wanDev = board.network?.wan?.device;
	if (wanDev) push(ports, { device: wanDev, role: 'wan', label: uc(wanDev) });
	for (let lanDev in (board.network?.lan?.ports || [])) {
		push(ports, { device: lanDev, role: 'lan', label: uc(lanDev) });
	}

	for (let p in ports) {
		const sysBase = `/sys/class/net/${p.device}`;
		const carrier = read_trimmed(`${sysBase}/carrier`);
		const speedRaw = read_trimmed(`${sysBase}/speed`);
		const duplex = read_trimmed(`${sysBase}/duplex`);
		const speed = speedRaw != null ? int(speedRaw) : 0;

		p.carrier = carrier == '1';
		p.speed = (p.carrier && speed > 0) ? speed : 0;
		p.duplex = (p.carrier && duplex && duplex != 'unknown') ? duplex : '';
	}

	return ports;
}

function get_mounts_df() {
	const mounts = [];
	const p = popen('df -kP 2>/dev/null', 'r');
	if (!p) return mounts;
	const out = p.read('all') || '';
	p.close();

	const lines = split(trim(out), '\n');
	for (let i = 1; i < length(lines); i++) {
		const cols = split(trim(lines[i]), /\s+/);
		if (length(cols) < 6) continue;
		const size = int(cols[1]) * 1024;
		const used = int(cols[2]) * 1024;
		const avail = int(cols[3]) * 1024;
		push(mounts, {
			device: cols[0],
			mount: cols[5],
			size,
			used,
			avail,
			free: avail
		});
	}
	return mounts;
}

function read_dhcp_leases() {
	const out = [];
	const raw = readfile('/tmp/dhcp.leases');
	if (!raw) return out;
	const now = time();
	for (let line in split(trim(raw), '\n')) {
		const cols = split(trim(line), /\s+/);
		if (length(cols) < 4) continue;
		const exp = int(cols[0]);
		push(out, {
			expires: exp > now ? exp - now : 0,
			mac: uc(cols[1]),
			ip: cols[2],
			hostname: cols[3] == '*' ? '' : cols[3]
		});
	}
	return out;
}

function read_neighbors() {
	const res = exec_capture('ip -j neigh 2>/dev/null');
	if (res.code === 0 && res.stdout) {
		try {
			const arr = json(res.stdout);
			if (type(arr) == 'array') {
				const out = [];
				for (let n in arr) {
					if (!n.lladdr || !n.dst) continue;
					push(out, {
						ip: n.dst,
						mac: uc(n.lladdr),
						dev: n.dev || '',
						state: join(',', n.state || [])
					});
				}
				return out;
			}
		} catch (e) {}
	}

	const out = [];
	const arp = readfile('/proc/net/arp');
	if (arp) {
		const lines = split(trim(arp), '\n');
		for (let i = 1; i < length(lines); i++) {
			const cols = split(replace(trim(lines[i]), /\s+/, ' '), ' ');
			if (length(cols) < 6) continue;
			const mac = uc(cols[3]);
			if (mac == '00:00:00:00:00:00') continue;
			push(out, {
				ip: cols[0],
				mac,
				dev: cols[5],
				state: cols[2] == '0x0' ? 'FAILED' : 'REACHABLE'
			});
		}
	}
	return out;
}

function read_mosdns_meta() {
	let apiPort = 9091;
	let logFile = '/var/log/mosdns.log';
	let listenPort = '5335';
	let geoip = 'geoip-only-cn-private';

	try {
		const c = uci_cursor();
		const m = c.get_all('mosdns', 'config');
		if (m) {
			if (m.listen_port_api) apiPort = int(m.listen_port_api);
			if (m.log_file) logFile = m.log_file;
			if (m.listen_port) listenPort = `${m.listen_port}`;
			if (m.geoip_type) geoip = m.geoip_type;
		}
		c.unload();
	} catch (e) {}

	return { apiPort, logFile, listenPort, geoip };
}

function is_root_password_empty() {
	const raw = readfile('/etc/shadow');
	if (!raw) return false;
	for (let line in split(raw, '\n')) {
		if (substr(line, 0, 5) == 'root:') {
			const parts = split(line, ':');
			const hash = parts[1] || '';
			return hash == '' || hash == '*' || hash == '!';
		}
	}
	return false;
}

const sysMethods = {
	overview: {
		call: function() {
			return {
				cpu: get_cpu_percentages(),
				temps: get_hwmon_temps(),
				online_users: count_online_arp(),
				ports: get_builtin_ports(),
				mounts: get_mounts_df()
			};
		}
	},

	processes: {
		call: function() {
			const p = popen('ps w 2>/dev/null', 'r');
			const list = [];
			if (p) {
				const out = p.read('all') || '';
				p.close();
				const lines = split(trim(out), '\n');
				for (let i = 1; i < length(lines); i++) {
					const m = match(trim(lines[i]), /^(\d+)\s+(\S+)\s+(\S+)\s+(\S+)\s+(.*)$/);
					if (!m) continue;
					push(list, {
						pid: int(m[1]),
						user: m[2],
						vsz: m[3],
						stat: m[4],
						command: m[5]
					});
				}
			}
			return { processes: list };
		}
	},

	conntrack: {
		args: { limit: 300 },
		call: function(req) {
			const limit = int(req.args?.limit || 300);
			const cap = limit > 0 && limit <= 1000 ? limit : 300;
			const raw = readfile('/proc/net/nf_conntrack') || '';
			const entries = [];
			let total = 0;

			for (let line in split(trim(raw), '\n')) {
				if (!line) continue;
				total++;
				if (length(entries) >= cap) continue;

				const head = match(line, /^(\S+)\s+\d+\s+(\S+)/);
				const srcM = match(line, /\bsrc=([0-9a-fA-F.:]+)/);
				const dstM = match(line, /\bdst=([0-9a-fA-F.:]+)/);
				const spM = match(line, /\bsport=(\d+)/);
				const dpM = match(line, /\bdport=(\d+)/);
				const bytesM = match(line, /\bbytes=(\d+)/);
				const stateM = match(line, /\b(ESTABLISHED|SYN_SENT|SYN_RECV|FIN_WAIT|TIME_WAIT|CLOSE|CLOSE_WAIT|LAST_ACK|LISTEN)\b/);

				push(entries, {
					layer3: head ? head[1] : 'ipv4',
					proto: head ? head[2] : 'ip',
					src: srcM ? srcM[1] : '',
					sport: spM ? int(spM[1]) : 0,
					dst: dstM ? dstM[1] : '',
					dport: dpM ? int(dpM[1]) : 0,
					state: stateM ? stateM[1] : '',
					bytes: bytesM ? int(bytesM[1]) : 0
				});
			}

			return { total, entries };
		}
	},

	auth_status: {
		call: function() {
			return { password_empty: is_root_password_empty() };
		}
	},

	set_password: {
		args: { username: '', password: '' },
		call: function(req) {
			const username = `${req.args?.username || ''}`;
			const password = `${req.args?.password || ''}`;

			if (username != 'root') {
				return { ok: false, error: '僅支援修改 root 管理員密碼' };
			}
			if (length(password) < 1 || match(password, /[\r\n\0]/)) {
				return { ok: false, error: '密碼格式無效' };
			}

			const p = popen('/bin/passwd root >/dev/null 2>&1', 'w');
			if (!p) return { ok: false, error: '無法執行 passwd' };
			p.write(password + '\n' + password + '\n');
			const rc = p.close();
			return { ok: rc === 0, error: rc === 0 ? null : '密碼更新失敗' };
		}
	}
};

const netMethods = {
	clients: {
		call: function() {
			const state = load_state();
			return {
				dhcp_leases: read_dhcp_leases(),
				neighbors: read_neighbors(),
				static_leases: state.static_leases
			};
		}
	},

	wol: {
		args: { mac: '', iface: '' },
		call: function(req) {
			const mac = `${req.args?.mac || ''}`;
			const iface = `${req.args?.iface || 'br-lan'}`;

			if (!valid_mac(mac)) return { ok: false, code: 1, stderr: 'invalid mac address' };
			if (!valid_iface(iface)) return { ok: false, code: 1, stderr: 'invalid interface' };
			if (!access('/usr/bin/etherwake', 'x')) return { ok: false, code: 127, stderr: 'etherwake not installed' };

			const res = exec_capture(`/usr/bin/etherwake -b -D -i ${shellquote(iface)} ${shellquote(mac)}`);
			return { ok: res.code === 0, code: res.code, stdout: res.stdout, stderr: res.code === 0 ? '' : res.stdout };
		}
	},

	leases_list: {
		call: function() {
			const state = load_state();
			return { leases: state.static_leases };
		}
	},

	lease_set: {
		args: { id: '', name: '', mac: '', ip: '', leasetime: '' },
		call: function(req) {
			const id = `${req.args?.id || ''}`;
			const name = trim(`${req.args?.name || ''}`);
			const mac = uc(trim(`${req.args?.mac || ''}`));
			const ip = trim(`${req.args?.ip || ''}`);
			const leasetime = trim(`${req.args?.leasetime || '12h'}`);

			if (!valid_hostname(name)) return { ok: false, error: '主機名稱格式無效' };
			if (!valid_mac(mac)) return { ok: false, error: 'MAC 地址格式無效' };
			if (!valid_ipv4(ip)) return { ok: false, error: 'IPv4 位址格式無效' };

			const state = load_state();
			let target = null;
			for (let item in state.static_leases) {
				if ((id && item.id == id) || uc(item.mac) == mac) {
					item.name = name;
					item.mac = mac;
					item.ip = ip;
					item.leasetime = leasetime;
					target = item;
					break;
				}
			}

			if (!target) {
				target = {
					id: `lease_${time()}_${length(state.static_leases) + 1}`,
					name,
					mac,
					ip,
					leasetime
				};
				push(state.static_leases, target);
			}

			save_state(state);
			sync_dnsmasq_hosts(state.static_leases);
			return { ok: true, lease: target };
		}
	},

	lease_delete: {
		args: { id: '' },
		call: function(req) {
			const id = `${req.args?.id || ''}`;
			if (!id) return { ok: false, error: '缺少綁定 ID' };

			const state = load_state();
			const next = [];
			let removed = false;
			for (let item in state.static_leases) {
				if (item.id == id) {
					removed = true;
					continue;
				}
				push(next, item);
			}

			state.static_leases = next;
			save_state(state);
			sync_dnsmasq_hosts(state.static_leases);
			return { ok: true, removed };
		}
	},

	wifi_list: {
		call: function() {
			const state = load_state();
			const wdata = internal_read_wireless();
			const devices = wdata.devices;
			const ifaces = wdata.ifaces;
			const u = ubus_connect();
			const status = u ? (u.call('network.wireless', 'status', {}) || {}) : {};
			if (u) u.disconnect();
			const out = [];

			for (let iface in ifaces) {
				const devCfg = devices[iface.device] || {};
				const stRadio = status[iface.device] || {};
				let rtIface = null;
				for (let ri in (stRadio.interfaces || [])) {
					if (ri.section == iface.section) {
						rtIface = ri;
						break;
					}
				}

				const ifname = rtIface?.ifname || '';
				let liveChannel = null;
				let liveTx = null;
				let liveHt = null;
				if (ifname && stRadio.up && access('/usr/bin/iwinfo', 'x')) {
					const iw = exec_capture(`/usr/bin/iwinfo ${shellquote(ifname)} info`);
					if (iw.code === 0 && iw.stdout) {
						const chM = match(iw.stdout, /Channel:\s+(\d+)/);
						const txM = match(iw.stdout, /Tx-Power:\s+(\d+)\s+dBm/);
						const htM = match(iw.stdout, /HT Mode:\s+(\S+)/);
						if (chM) liveChannel = chM[1];
						if (txM) liveTx = int(txM[1]);
						if (htM && htM[1] != 'NONE') liveHt = htM[1];
					}
				}

				const bandRaw = lc(devCfg.band || stRadio.config?.band || '');
				const override = state.wifi?.[iface.section] || {};

				push(out, {
					section: iface.section,
					radioName: iface.device,
					ifname,
					ssid: override.ssid || iface.ssid || '(未命名)',
					encryption: override.encryption || iface.encryption || 'none',
					key: override.key ?? iface.key ?? '',
					band: bandRaw == '2g' ? '2.4GHz' : '5GHz',
					htmode: liveHt || devCfg.htmode || stRadio.config?.htmode || '',
					channel: liveChannel || override.channel || devCfg.channel || 'auto',
					txpower: liveTx ?? devCfg.txpower ?? stRadio.config?.txpower ?? '--',
					disabled: iface.disabled,
					up: !!(stRadio.up && !iface.disabled && ifname)
				});
			}

			return { radios: out };
		}
	},

	wifi_toggle: {
		args: { section: '', disabled: false },
		call: function(req) {
			const section = `${req.args?.section || ''}`;
			const disabled = !!(req.args?.disabled);
			if (!match(section, /^[A-Za-z0-9_]+$/)) return { ok: false, error: '無效的無線介面名稱' };

			const state = load_state();
			state.wifi[section] = state.wifi[section] || {};
			state.wifi[section].disabled = disabled;
			save_state(state);

			internal_write_wireless_iface(section, null, { disabled: disabled ? '1' : '0' }, null);
			return { ok: true };
		}
	},

	wifi_set: {
		args: { section: '', radioName: '', ssid: '', encryption: '', key: '', channel: '' },
		call: function(req) {
			const section = `${req.args?.section || ''}`;
			const radioName = `${req.args?.radioName || ''}`;
			const ssid = trim(`${req.args?.ssid || ''}`);
			const encryption = `${req.args?.encryption || 'none'}`;
			const key = `${req.args?.key || ''}`;
			const channel = `${req.args?.channel || 'auto'}`;

			if (!match(section, /^[A-Za-z0-9_]+$/)) return { ok: false, error: '無效的介面名稱' };
			if (length(ssid) < 1 || length(ssid) > 32) return { ok: false, error: 'SSID 長度須為 1–32 字元' };
			if (!(encryption in ['none', 'psk2', 'psk2+ccmp', 'sae', 'sae-mixed'])) {
				return { ok: false, error: '不支援的加密方式' };
			}
			if (encryption != 'none' && length(key) < 8) {
				return { ok: false, error: '無線密碼至少 8 個字元' };
			}
			if (!match(channel, /^(auto|\d{1,3})$/)) return { ok: false, error: '無效的頻道' };

			const state = load_state();
			const prevWifi = state.wifi[section] || {};
			prevWifi.radio = radioName;
			prevWifi.ssid = ssid;
			prevWifi.encryption = encryption;
			prevWifi.channel = channel;
			state.wifi[section] = prevWifi;
			save_state(state);

			const vals = { ssid, encryption };
			if (encryption != 'none') vals.key = key;
			internal_write_wireless_iface(section, radioName, vals, channel);
			return { ok: true };
		}
	},

	forwards_list: {
		call: function() {
			const state = load_state();
			return { rules: state.port_forwards };
		}
	},

	forward_set: {
		args: { id: '', name: '', proto: '', src_dport: '', dest_ip: '', dest_port: '', enabled: true },
		call: function(req) {
			const id = `${req.args?.id || ''}`;
			const name = trim(`${req.args?.name || ''}`);
			const proto = lc(trim(`${req.args?.proto || 'tcp'}`));
			const src_dport = trim(`${req.args?.src_dport || ''}`);
			const dest_ip = trim(`${req.args?.dest_ip || ''}`);
			const dest_port = trim(`${req.args?.dest_port || src_dport}`);
			const enabled = req.args?.enabled !== false;

			if (!length(name) || length(name) > 48) return { ok: false, error: '規則名稱無效' };
			if (!(proto in ['tcp', 'udp', 'tcp udp', 'tcp+udp'])) return { ok: false, error: '協定無效' };
			if (!valid_port_spec(src_dport) || !valid_port_spec(dest_port)) return { ok: false, error: '連接埠範圍無效' };
			if (!valid_ipv4(dest_ip)) return { ok: false, error: '內部 IP 無效' };

			const normProto = proto == 'tcp+udp' ? 'tcp udp' : proto;
			const state = load_state();
			let found = false;
			for (let r in state.port_forwards) {
				if (id && r.id == id) {
					r.name = name;
					r.proto = normProto;
					r.src_dport = src_dport;
					r.dest_ip = dest_ip;
					r.dest_port = dest_port;
					r.enabled = enabled;
					found = true;
					break;
				}
			}
			if (!found) {
				push(state.port_forwards, {
					id: `fwd_${time()}_${length(state.port_forwards) + 1}`,
					name,
					proto: normProto,
					src_dport,
					dest_ip,
					dest_port,
					enabled
				});
			}

			save_state(state);
			const applied = sync_port_forwards_nft(state.port_forwards);
			return { ok: applied, rules: state.port_forwards };
		}
	},

	forward_toggle: {
		args: { id: '', enabled: true },
		call: function(req) {
			const id = `${req.args?.id || ''}`;
			const enabled = !!(req.args?.enabled);
			const state = load_state();
			for (let r in state.port_forwards) {
				if (r.id == id) {
					r.enabled = enabled;
					break;
				}
			}
			save_state(state);
			const applied = sync_port_forwards_nft(state.port_forwards);
			return { ok: applied, rules: state.port_forwards };
		}
	},

	forward_delete: {
		args: { id: '' },
		call: function(req) {
			const id = `${req.args?.id || ''}`;
			const state = load_state();
			const next = [];
			for (let r in state.port_forwards) {
				if (r.id != id) push(next, r);
			}
			state.port_forwards = next;
			save_state(state);
			const applied = sync_port_forwards_nft(state.port_forwards);
			return { ok: applied, rules: state.port_forwards };
		}
	},

	diag: {
		args: { mode: '', target: '' },
		call: function(req) {
			const mode = `${req.args?.mode || ''}`;
			const target = trim(`${req.args?.target || ''}`);

			if (!match(target, /^[A-Za-z0-9._:-]{1,253}$/)) {
				return { ok: false, code: 1, stdout: '', stderr: '目標格式無效' };
			}

			const qt = shellquote(target);
			let cmd = null;
			if (mode == 'ping') cmd = `/bin/ping -c 4 -W 2 ${qt}`;
			else if (mode == 'nslookup') cmd = `/usr/bin/nslookup ${qt}`;
			else if (mode == 'traceroute') cmd = `/bin/traceroute -q 1 -w 2 -m 15 ${qt}`;
			else return { ok: false, code: 1, stdout: '', stderr: '不支援的診斷模式' };

			const res = exec_capture(cmd);
			return {
				ok: res.code === 0,
				code: res.code,
				stdout: res.stdout,
				stderr: res.code === 0 ? '' : ''
			};
		}
	}
};

const svcMethods = {
	led_get: {
		call: function() {
			const state = load_state();
			return state.athena_led;
		}
	},

	led_toggle: {
		args: { enable: true },
		call: function(req) {
			const state = load_state();
			state.athena_led.enable = !!(req.args?.enable);
			save_state(state);
			internal_write_athena_led(state.athena_led);
			return { ok: true, led: state.athena_led };
		}
	},

	led_set: {
		args: { enable: true, lightLevel: 5, seconds: 5, option: '', value: '' },
		call: function(req) {
			const state = load_state();
			const lvl = int(req.args?.lightLevel ?? state.athena_led.lightLevel ?? 5);
			const sec = int(req.args?.seconds ?? state.athena_led.seconds ?? 5);
			const opt = trim(`${req.args?.option ?? state.athena_led.option ?? 'timeBlink'}`);
			const val = `${req.args?.value ?? state.athena_led.value ?? ''}`;

			state.athena_led = {
				enable: req.args?.enable !== undefined ? !!(req.args.enable) : state.athena_led.enable,
				lightLevel: lvl < 0 ? 0 : (lvl > 7 ? 7 : lvl),
				seconds: sec < 1 ? 1 : (sec > 30 ? 30 : sec),
				option: opt || 'timeBlink',
				value: substr(val, 0, 64),
				tempFlag: state.athena_led.tempFlag || '4'
			};

			save_state(state);
			internal_write_athena_led(state.athena_led);
			return { ok: true, led: state.athena_led };
		}
	},

	mosdns_status: {
		call: function() {
			const meta = read_mosdns_meta();
			const ver = exec_capture('mosdns version');
			const u = ubus_connect();
			const svcInfo = u ? (u.call('service', 'list', { name: 'mosdns' }) || {}) : {};
			if (u) u.disconnect();
			const instances = svcInfo.mosdns?.instances || {};
			let running = false;
			for (let k, inst in instances) {
				if (inst.running) {
					running = true;
					break;
				}
			}
			const enabled = system(['/etc/init.d/mosdns', 'enabled']) === 0;

			return {
				version: ver.code === 0 ? ver.stdout : '--',
				running,
				enabled,
				listen_port: meta.listenPort,
				api_port: meta.apiPort,
				geoip: meta.geoip,
				log_file: meta.logFile
			};
		}
	},

	mosdns_flush: {
		call: function() {
			const meta = read_mosdns_meta();
			const res = exec_capture(`curl -fsS --max-time 3 http://127.0.0.1:${meta.apiPort}/plugins/lazy_cache/flush`);
			if (res.code === 0) return { ok: true };
			return { ok: false, error: res.stdout || 'MosDNS 未啟動或 API 無法連線' };
		}
	},

	mosdns_log: {
		args: { lines: 150 },
		call: function(req) {
			const meta = read_mosdns_meta();
			if (!stat(meta.logFile)) return { ok: true, log: '' };
			const raw = readfile(meta.logFile) || '';
			const limit = int(req.args?.lines || 150);
			const all = split(raw, '\n');
			const start = length(all) > limit ? length(all) - limit : 0;
			return { ok: true, log: join('\n', slice(all, start)) };
		}
	},

	mosdns_clean_log: {
		call: function() {
			const meta = read_mosdns_meta();
			if (meta.logFile) {
				writefile(meta.logFile, '');
				return { ok: true };
			}
			return { ok: false, error: '找不到日誌路徑' };
		}
	},

	upnp_list: {
		call: function() {
			const leases = [];
			const rawLease = readfile('/var/run/miniupnpd.leases');
			if (rawLease) {
				const now = time();
				for (let line in split(trim(rawLease), '\n')) {
					const m = match(line, /^([A-Za-z]+):(\d+):([0-9.]+):(\d+):(\d+):(.*)$/);
					if (!m) continue;
					const expDiff = int(m[5]) - now;
					push(leases, {
						proto: uc(m[1]),
						extport: int(m[2]),
						intaddr: m[3],
						intport: int(m[4]),
						expires: expDiff > 0 ? expDiff : 0,
						descr: m[6]
					});
				}
			}

			const hints = {};
			for (let dl in read_dhcp_leases()) {
				if (dl.ip && dl.hostname) hints[dl.ip] = dl.hostname;
			}

			const rules = [];
			const nft = popen('/usr/sbin/nft list chain inet fw4 upnp_prerouting 2>/dev/null', 'r');
			if (nft) {
				let num = 1;
				let line;
				while ((line = nft.read('line')) != null) {
					const m = match(line, /@nh,72,8 (0x6|0x11) th dport (\d+) dnat ip to ([0-9.]+):(\d+)/);
					if (!m) continue;
					const proto = m[1] == '0x6' ? 'TCP' : 'UDP';
					const extport = int(m[2]);
					const intaddr = m[3];
					const intport = int(m[4]);
					let descr = '';
					let expires = 0;

					for (let l in leases) {
						if (l.proto == proto && l.extport == extport && l.intaddr == intaddr && l.intport == intport) {
							descr = l.descr;
							expires = l.expires;
							break;
						}
					}

					push(rules, {
						num: `${num}`,
						proto,
						extport,
						intaddr,
						intport,
						descr,
						expires,
						host_hint: hints[intaddr] || ''
					});
					num++;
				}
				nft.close();
			}

			return { rules };
		}
	},

	upnp_delete: {
		args: { token: '' },
		call: function(req) {
			const idx = int(req.args?.token || 0);
			const leasePath = '/var/run/miniupnpd.leases';
			if (idx <= 0 || !stat(leasePath)) {
				return { ok: false, error: '無效的規則編號' };
			}
			const raw = readfile(leasePath) || '';
			const lines = split(raw, '\n');
			if (idx > length(lines)) return { ok: false, error: '規則不存在' };

			const out = [];
			for (let i = 0; i < length(lines); i++) {
				if (i + 1 != idx && lines[i] != '') push(out, lines[i]);
			}
			writefile(leasePath, length(out) ? join('\n', out) + '\n' : '');
			system(['/etc/init.d/miniupnpd', 'restart']);
			return { ok: true };
		}
	}
};

return {
	'owrt.sys': sysMethods,
	'owrt.net': netMethods,
	'owrt.svc': svcMethods
};

import { ubus } from '../ubus.js';
import { icon } from '../icons.js';
import {
  escapeHtml,
  formatDuration,
  showToast,
  showConfirm,
  showSheet
} from '../utils.js';

const ENCRYPTION_OPTIONS = [
  { value: 'psk2+ccmp', label: 'WPA2-PSK' },
  { value: 'sae-mixed', label: 'WPA2 / WPA3' },
  { value: 'sae', label: 'WPA3-SAE' },
  { value: 'none', label: '開放' }
];

function formatEncLabel(enc = '') {
  if (enc === 'none' || !enc) return '開放';
  if (enc.includes('sae-mixed')) return 'WPA2 / WPA3';
  if (enc.includes('sae')) return 'WPA3';
  if (enc.includes('psk2')) return 'WPA2';
  return enc.toUpperCase();
}

function formatScanEnc(enc) {
  if (!enc || !enc.enabled) return '開放';
  if (Array.isArray(enc.wpa) && enc.wpa.length) return `WPA${enc.wpa.join('/')}`;
  return '加密';
}

async function fetchNetworkData() {
  const [ifaceDump, wifiRes, fwRes] = await Promise.all([
    ubus.call('network.interface', 'dump').catch(() => ({ interface: [] })),
    ubus.call('owrt.net', 'wifi_list').catch(() => ({ radios: [] })),
    ubus.call('owrt.net', 'forwards_list').catch(() => ({ rules: [] }))
  ]);

  const wifiList = Array.isArray(wifiRes.radios) ? wifiRes.radios : [];
  const assocCountByIfname = {};
  for (const w of wifiList) {
    if (w.up && w.ifname) {
      const assoc = await ubus.call('iwinfo', 'assoclist', { device: w.ifname }).catch(() => ({ results: [] }));
      assocCountByIfname[w.ifname] = (assoc.results || []).length;
    }
  }

  const wifiIfaces = wifiList.map((w) => ({
    section: w.section,
    radioName: w.radioName,
    ifname: w.ifname || '',
    ssid: w.ssid || '(未命名)',
    disabled: Boolean(w.disabled),
    encryption: w.encryption || 'none',
    key: w.key || '',
    band: w.band || '5GHz',
    htmode: w.htmode || '',
    channel: w.channel || 'auto',
    txpower: w.txpower ?? '--',
    up: Boolean(w.up),
    clients: w.ifname ? (assocCountByIfname[w.ifname] || 0) : 0
  }));

  const redirects = (fwRes.rules || []).map((r) => ({
    id: r.id,
    name: r.name || r.id,
    proto: String(r.proto || 'tcp').replace(/\s+/g, '+'),
    srcDport: r.src_dport || '--',
    destIp: r.dest_ip || '--',
    destPort: r.dest_port || r.src_dport || '--',
    enabled: r.enabled !== false
  }));

  const ifaces = ifaceDump.interface || [];
  const wanList = ifaces.filter((i) => /^wan/i.test(i.interface) && (i.up || !ifaces.some((x) => /^wan/i.test(x.interface) && x.up)));
  const lan = ifaces.find((i) => i.interface === 'lan');

  return { wanList, lan, wifiIfaces, redirects };
}

function openWifiEditor(wifi, onSaved) {
  const is2g = wifi.band === '2.4GHz';
  const channelOptions = is2g
    ? ['auto', '1', '6', '11']
    : ['auto', '36', '44', '149', '153', '161'];

  showSheet({
    title: wifi.ssid,
    bodyHtml: `
      <form id="wifi-edit-form" class="form-stack" style="margin-top:8px;">
        <div>
          <label class="field-label" for="w-ssid">SSID</label>
          <input id="w-ssid" class="input-field" value="${escapeHtml(wifi.ssid)}" maxlength="32" required />
        </div>

        <div>
          <label class="field-label" for="w-enc">加密方式</label>
          <select id="w-enc" class="input-field">
            ${ENCRYPTION_OPTIONS.map((o) => `<option value="${o.value}" ${wifi.encryption === o.value ? 'selected' : ''}>${escapeHtml(o.label)}</option>`).join('')}
          </select>
        </div>

        <div id="w-key-wrap" ${wifi.encryption === 'none' ? 'hidden' : ''}>
          <label class="field-label" for="w-key">密碼</label>
          <div class="input-wrap">
            <input id="w-key" class="input-field" type="password" value="${escapeHtml(wifi.key)}" style="padding-right:44px;" />
            <button type="button" class="icon-btn toggle-vis" id="w-key-vis" aria-label="顯示密碼">${icon('eye')}</button>
          </div>
        </div>

        <div>
          <label class="field-label" for="w-chan">頻道</label>
          <select id="w-chan" class="input-field">
            ${channelOptions.map((c) => `<option value="${c}" ${String(wifi.channel) === c ? 'selected' : ''}>${c === 'auto' ? 'Auto' : c}</option>`).join('')}
          </select>
        </div>

        <div class="modal-actions">
          <button type="button" class="btn-secondary" data-close-modal>取消</button>
          <button type="submit" id="w-save-btn" class="btn-primary">套用</button>
        </div>
      </form>
    `,
    onMount: (overlay, close) => {
      const encSelect = overlay.querySelector('#w-enc');
      const keyWrap = overlay.querySelector('#w-key-wrap');
      const keyInput = overlay.querySelector('#w-key');
      const visBtn = overlay.querySelector('#w-key-vis');

      encSelect.addEventListener('change', () => {
        keyWrap.hidden = encSelect.value === 'none';
      });
      visBtn.addEventListener('click', () => {
        const show = keyInput.type === 'password';
        keyInput.type = show ? 'text' : 'password';
        visBtn.innerHTML = icon(show ? 'eyeOff' : 'eye');
      });

      overlay.querySelector('#wifi-edit-form').addEventListener('submit', async (e) => {
        e.preventDefault();
        const ssid = overlay.querySelector('#w-ssid').value.trim();
        const encryption = encSelect.value;
        const key = keyInput.value;
        const channel = overlay.querySelector('#w-chan').value;

        if (!ssid) return showToast('請輸入 SSID', 'error');
        if (encryption !== 'none' && key.length < 8) {
          return showToast('密碼至少 8 個字元', 'error');
        }

        const btn = overlay.querySelector('#w-save-btn');
        btn.disabled = true;
        btn.textContent = '套用中…';
        try {
          const res = await ubus.call('owrt.net', 'wifi_set', {
            section: wifi.section,
            radioName: wifi.radioName,
            ssid,
            encryption,
            key: encryption !== 'none' ? key : '',
            channel
          });
          if (res.ok === false) throw new Error(res.error || '儲存失敗');
          showToast(`已更新 ${ssid}`, 'success');
          close();
          onSaved();
        } catch (err) {
          showToast(err.message || '儲存失敗', 'error');
          btn.disabled = false;
          btn.textContent = '套用';
        }
      });
    }
  });
}

async function openWifiScanSheet(wifi) {
  if (!wifi.ifname) return showToast('無線介面未啟動', 'error');
  showSheet({
    title: `頻道掃描 · ${wifi.band}`,
    bodyHtml: `<div class="boot-splash" style="min-height:180px;"><div class="boot-spinner"></div></div>`,
    onMount: async (overlay) => {
      const body = overlay.querySelector('.modal-body');
      try {
        const res = await ubus.call('iwinfo', 'scan', { device: wifi.ifname }, { timeoutMs: 20000 });
        const list = (res.results || []).sort((a, b) => (b.signal || -100) - (a.signal || -100));
        if (!list.length) {
          body.innerHTML = `<div class="empty-state">未掃描到周邊訊號</div>`;
          return;
        }
        body.innerHTML = `
          <div class="flat-list" style="max-height:55vh;overflow:auto;">
            ${list.map((r) => `
              <div class="flat-row" style="padding:8px 0;">
                <div style="min-width:0;">
                  <div class="flat-row-title" style="font-size:14px;">${escapeHtml(r.ssid || '(隱藏網路)')}</div>
                  <div class="flat-row-meta">
                    <span class="mono">${escapeHtml(r.bssid || '')}</span>
                    <span>CH ${escapeHtml(String(r.channel || '--'))}</span>
                    <span>${escapeHtml(formatScanEnc(r.encryption))}</span>
                  </div>
                </div>
                <span class="tag-accent tabular">${r.signal} dBm</span>
              </div>
            `).join('')}
          </div>
        `;
      } catch (err) {
        body.innerHTML = `<div class="empty-state">${escapeHtml(err.message || '掃描失敗')}</div>`;
      }
    }
  });
}

function openAddRedirectSheet(onSaved) {
  showSheet({
    title: '新增連接埠轉發',
    bodyHtml: `
      <form id="pf-form" class="form-stack" style="margin-top:8px;">
        <div>
          <label class="field-label" for="pf-name">名稱</label>
          <input id="pf-name" class="input-field" placeholder="NAS" required />
        </div>
        <div>
          <label class="field-label" for="pf-proto">協定</label>
          <select id="pf-proto" class="input-field">
            <option value="tcp">TCP</option>
            <option value="udp">UDP</option>
            <option value="tcp udp">TCP + UDP</option>
          </select>
        </div>
        <div>
          <label class="field-label" for="pf-ext">外部連接埠</label>
          <input id="pf-ext" class="input-field mono" type="number" min="1" max="65535" placeholder="8443" required />
        </div>
        <div>
          <label class="field-label" for="pf-ip">內部 IP</label>
          <input id="pf-ip" class="input-field mono" placeholder="192.168.10.100" required />
        </div>
        <div>
          <label class="field-label" for="pf-int">內部連接埠</label>
          <input id="pf-int" class="input-field mono" type="number" min="1" max="65535" placeholder="443" required />
        </div>
        <div class="modal-actions">
          <button type="button" class="btn-secondary" data-close-modal>取消</button>
          <button type="submit" id="pf-save" class="btn-primary">建立</button>
        </div>
      </form>
    `,
    onMount: (overlay, close) => {
      overlay.querySelector('#pf-form').addEventListener('submit', async (e) => {
        e.preventDefault();
        const name = overlay.querySelector('#pf-name').value.trim();
        const proto = overlay.querySelector('#pf-proto').value;
        const src_dport = overlay.querySelector('#pf-ext').value.trim();
        const dest_ip = overlay.querySelector('#pf-ip').value.trim();
        const dest_port = overlay.querySelector('#pf-int').value.trim();

        if (!/^(\d{1,3}\.){3}\d{1,3}$/.test(dest_ip)) {
          return showToast('內部 IP 格式無效', 'error');
        }

        const btn = overlay.querySelector('#pf-save');
        btn.disabled = true;
        btn.textContent = '套用中…';
        try {
          const res = await ubus.call('owrt.net', 'forward_set', {
            id: '',
            name,
            proto,
            src_dport,
            dest_ip,
            dest_port,
            enabled: true
          });
          if (res.ok === false) throw new Error(res.error || '建立失敗');
          showToast(`已建立 ${name}`, 'success');
          close();
          onSaved();
        } catch (err) {
          showToast(err.message || '建立失敗', 'error');
          btn.disabled = false;
          btn.textContent = '建立';
        }
      });
    }
  });
}

export async function renderNetwork(root, ctx) {
  root.innerHTML = `<div class="boot-splash" style="min-height:48vh;"><div class="boot-spinner"></div></div>`;
  const data = await fetchNetworkData();
  if (!ctx.isCurrent()) return;

  const lanIp = data.lan?.['ipv4-address']?.[0] ? `${data.lan['ipv4-address'][0].address}/${data.lan['ipv4-address'][0].mask}` : '192.168.10.1/24';

  root.innerHTML = `
    <section class="page-head intent-scope">
      <h1 class="page-title">${icon('wifi')}<span>網路與無線</span></h1>
      <div class="intent-actions">
        <button type="button" class="btn-secondary" id="btn-refresh-net">${icon('refresh')}<span>重新整理</span></button>
      </div>
    </section>

    <div id="sec-ifaces" class="bento-grid">
      ${data.wanList.map((wan) => {
        const ipv4 = wan['ipv4-address']?.[0]?.address || '--';
        const gw = wan['ipv4-address']?.[0]?.ptpaddress || wan.route?.[0]?.nexthop || '--';
        const dns = (wan['dns-server'] || []).join(', ') || '--';
        return `
          <article class="panel col-6 intent-scope">
            <div class="section-head">
              <h2 class="section-title">${icon('globe')}<span>${escapeHtml(wan.interface.toUpperCase())}</span></h2>
              <span class="${wan.up ? 'tag-accent' : 'tag-muted'}">${wan.up ? '已連線' : '待命'}</span>
            </div>

            <div class="kv-list">
              <div class="kv-item"><span class="k">協定</span><span class="v">${escapeHtml((wan.proto || '').toUpperCase())}</span></div>
              <div class="kv-item"><span class="k">裝置</span><span class="v mono">${escapeHtml(wan.l3_device || wan.device || '--')}</span></div>
              <div class="kv-item"><span class="k">IPv4</span><span class="v mono">${escapeHtml(ipv4)}</span></div>
              <div class="kv-item"><span class="k">閘道</span><span class="v mono">${escapeHtml(gw)}</span></div>
              <div class="kv-item"><span class="k">DNS</span><span class="v mono">${escapeHtml(dns)}</span></div>
              <div class="kv-item"><span class="k">時長</span><span class="v tabular">${wan.uptime ? formatDuration(wan.uptime) : '--'}</span></div>
            </div>

            <div class="intent-actions" style="margin-top:20px;">
              <button type="button" class="btn-secondary" style="width:100%;" data-restart-iface="${escapeHtml(wan.interface)}">
                ${icon('refresh')}
                <span>重新連線</span>
              </button>
            </div>
          </article>
        `;
      }).join('')}

      <article class="panel col-6">
        <div class="section-head">
          <h2 class="section-title">${icon('ethernet')}<span>LAN</span></h2>
          <span class="tag-accent">運行中</span>
        </div>

        <div class="kv-list">
          <div class="kv-item"><span class="k">裝置</span><span class="v mono">${escapeHtml(data.lan?.l3_device || 'br-lan')}</span></div>
          <div class="kv-item"><span class="k">子網路</span><span class="v mono">${escapeHtml(lanIp)}</span></div>
          <div class="kv-item"><span class="k">協定</span><span class="v">${escapeHtml((data.lan?.proto || 'static').toUpperCase())}</span></div>
          <div class="kv-item"><span class="k">時長</span><span class="v tabular">${data.lan?.uptime ? formatDuration(data.lan.uptime) : '--'}</span></div>
          <div class="kv-item"><span class="k">SSID</span><span class="v tabular">${data.wifiIfaces.length}</span></div>
        </div>
      </article>
    </div>

    <div id="sec-wifi" class="bento-grid" style="margin-top:24px;">
      ${data.wifiIfaces.map((w) => `
        <article class="panel col-4 intent-scope">
          <div class="section-head">
            <h2 class="section-title">${icon('wifi')}<span>${escapeHtml(w.ssid)}</span></h2>
            <button type="button" role="switch" class="ios-switch" data-wifi-toggle="${escapeHtml(w.section)}" aria-checked="${w.disabled ? 'false' : 'true'}" aria-label="${escapeHtml(w.ssid)}">
              <span class="thumb"></span>
            </button>
          </div>

          <div class="kv-list">
            <div class="kv-item"><span class="k">頻段</span><span class="v">${escapeHtml(w.band)} · ${escapeHtml(w.htmode || 'Wi-Fi')}</span></div>
            <div class="kv-item"><span class="k">頻道 / 功率</span><span class="v tabular">CH ${escapeHtml(String(w.channel))} · ${escapeHtml(String(w.txpower))} dBm</span></div>
            <div class="kv-item"><span class="k">加密</span><span class="v">${escapeHtml(formatEncLabel(w.encryption))}</span></div>
            <div class="kv-item"><span class="k">客戶端</span><span class="v tabular">${w.clients} 台</span></div>
            <div class="kv-item"><span class="k">狀態</span><span class="v" style="color:var(--${w.up ? 'accent' : 'text-secondary'});">${w.up ? '廣播中' : '已停用'}</span></div>
          </div>

          <div class="intent-actions" style="margin-top:20px;">
            <button type="button" class="btn-secondary" style="flex:1 1 0;" data-edit-wifi="${escapeHtml(w.section)}">
              ${icon('edit')}
              <span>編輯</span>
            </button>
            <button type="button" class="btn-secondary" style="flex:1 1 0;" data-scan-wifi="${escapeHtml(w.section)}">
              ${icon('radar')}
              <span>掃描</span>
            </button>
          </div>
        </article>
      `).join('')}
    </div>

    <div class="bento-grid" style="margin-top:24px;">
      <article id="sec-port-forward" class="panel col-6 intent-scope">
        <div class="section-head">
          <h2 class="section-title">${icon('route')}<span>連接埠轉發</span></h2>
          <div class="intent-actions">
            <button type="button" class="btn-secondary accent-text" id="btn-add-redirect">
              ${icon('plus')}
              <span>新增規則</span>
            </button>
          </div>
        </div>

        <div class="flat-list">
          ${data.redirects.length ? data.redirects.map((r) => `
            <div class="flat-row intent-scope">
              <div class="flat-row-main">
                ${icon('route')}
                <div style="min-width:0;">
                  <div class="flat-row-title" style="font-size:16px;">${escapeHtml(r.name)}</div>
                  <div class="flat-row-meta mono">
                    <span>${escapeHtml(r.proto.toUpperCase())}</span>
                    <span>:${escapeHtml(String(r.srcDport))} → ${escapeHtml(r.destIp)}:${escapeHtml(String(r.destPort))}</span>
                  </div>
                </div>
              </div>
              <div style="display:flex;align-items:center;gap:12px;">
                <div class="intent-actions">
                  <button type="button" class="icon-btn" data-del-redirect="${escapeHtml(r.id)}" data-del-name="${escapeHtml(r.name)}" aria-label="刪除轉發">
                    ${icon('trash')}
                  </button>
                </div>
                <button type="button" role="switch" class="ios-switch" data-toggle-redirect="${escapeHtml(r.id)}" aria-checked="${r.enabled ? 'true' : 'false'}" aria-label="${escapeHtml(r.name)}">
                  <span class="thumb"></span>
                </button>
              </div>
            </div>
          `).join('') : `<div class="empty-state">無連接埠轉發規則</div>`}
        </div>
      </article>

      <article id="sec-diag" class="panel col-6">
        <div class="section-head">
          <h2 class="section-title">${icon('radar')}<span>網路診斷</span></h2>
        </div>

        <div style="display:flex;flex-wrap:wrap;gap:12px;margin-bottom:16px;">
          <input id="diag-host" class="input-field mono" style="flex:1 1 200px;background:var(--bg-canvas);" value="223.5.5.5" placeholder="輸入網域或 IP" />
          <div style="display:flex;gap:8px;flex-wrap:wrap;">
            <button type="button" class="btn-secondary accent-text" data-diag="ping">${icon('radar')}<span>Ping</span></button>
            <button type="button" class="btn-secondary" data-diag="nslookup">${icon('search')}<span>NSLookup</span></button>
            <button type="button" class="btn-secondary" data-diag="traceroute">${icon('compass')}<span>Traceroute</span></button>
          </div>
        </div>

        <pre id="diag-output" class="log-viewer" style="min-height:180px;">輸入目標位址並執行診斷</pre>
      </article>
    </div>
  `;

  ctx.bindIntents();

  root.querySelector('#btn-refresh-net').addEventListener('click', () => renderNetwork(root, ctx));

  root.querySelectorAll('[data-restart-iface]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const iface = btn.dataset.restartIface;
      const ok = await showConfirm({
        title: `重新連線 ${iface.toUpperCase()}`,
        message: '將會短暫中斷外部網路數秒。',
        confirmText: '確定重連'
      });
      if (!ok) return;
      try {
        await ubus.call(`network.interface.${iface}`, 'restart');
        showToast(`已重連 ${iface}`, 'success');
        setTimeout(() => { if (ctx.isCurrent()) renderNetwork(root, ctx); }, 1800);
      } catch (err) {
        showToast(err.message || '操作失敗', 'error');
      }
    });
  });

  root.querySelectorAll('[data-wifi-toggle]').forEach((sw) => {
    sw.addEventListener('click', async (e) => {
      e.stopPropagation();
      const section = sw.dataset.wifiToggle;
      const wifi = data.wifiIfaces.find((x) => x.section === section);
      if (!wifi) return;
      const nextDisabled = !wifi.disabled;
      if (nextDisabled) {
        const ok = await showConfirm({
          title: `關閉 ${wifi.ssid}`,
          message: '若當前正使用此無線網路，關閉後將中斷連線。',
          confirmText: '關閉'
        });
        if (!ok) return;
      }
      sw.disabled = true;
      try {
        const res = await ubus.call('owrt.net', 'wifi_toggle', { section: wifi.section, disabled: nextDisabled });
        if (res.ok === false) throw new Error(res.error || '切換失敗');
        showToast(`${wifi.ssid} 已${nextDisabled ? '停用' : '啟用'}`, 'success');
        renderNetwork(root, ctx);
      } catch (err) {
        showToast(err.message || '切換失敗', 'error');
        sw.disabled = false;
      }
    });
  });

  root.querySelectorAll('[data-edit-wifi]').forEach((btn) => {
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      const wifi = data.wifiIfaces.find((x) => x.section === btn.dataset.editWifi);
      if (wifi) openWifiEditor(wifi, () => renderNetwork(root, ctx));
    });
  });

  root.querySelectorAll('[data-scan-wifi]').forEach((btn) => {
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      const wifi = data.wifiIfaces.find((x) => x.section === btn.dataset.scanWifi);
      if (wifi) openWifiScanSheet(wifi);
    });
  });

  root.querySelector('#btn-add-redirect').addEventListener('click', () => {
    openAddRedirectSheet(() => renderNetwork(root, ctx));
  });

  root.querySelectorAll('[data-toggle-redirect]').forEach((sw) => {
    sw.addEventListener('click', async (e) => {
      e.stopPropagation();
      const id = sw.dataset.toggleRedirect;
      const item = data.redirects.find((r) => r.id === id);
      if (!item) return;
      const next = !item.enabled;
      sw.disabled = true;
      try {
        const res = await ubus.call('owrt.net', 'forward_toggle', { id, enabled: next });
        if (res.ok === false) throw new Error(res.error || '更新失敗');
        showToast(`${item.name} 已${next ? '啟用' : '停用'}`, 'success');
        renderNetwork(root, ctx);
      } catch (err) {
        showToast(err.message || '更新失敗', 'error');
        sw.disabled = false;
      }
    });
  });

  root.querySelectorAll('[data-del-redirect]').forEach((btn) => {
    btn.addEventListener('click', async (e) => {
      e.stopPropagation();
      const id = btn.dataset.delRedirect;
      const name = btn.dataset.delName;
      const ok = await showConfirm({
        title: `刪除規則 ${name}`,
        message: '將會移除連接埠轉發並重載防火牆。',
        confirmText: '刪除'
      });
      if (!ok) return;
      try {
        const res = await ubus.call('owrt.net', 'forward_delete', { id });
        if (res.ok === false) throw new Error(res.error || '刪除失敗');
        showToast(`已刪除 ${name}`, 'success');
        renderNetwork(root, ctx);
      } catch (err) {
        showToast(err.message || '刪除失敗', 'error');
      }
    });
  });

  const diagOut = root.querySelector('#diag-output');
  root.querySelectorAll('[data-diag]').forEach((btn) => {
    btn.addEventListener('click', async () => {
      const host = root.querySelector('#diag-host').value.trim();
      if (!/^[a-zA-Z0-9.:_-]+$/.test(host)) {
        return showToast('目標格式無效', 'error');
      }
      const mode = btn.dataset.diag;
      diagOut.textContent = `執行 ${mode} ${host}…`;
      try {
        const res = await ubus.call('owrt.net', 'diag', { mode, target: host }, { timeoutMs: 25000 });
        diagOut.textContent = [res.stdout, res.stderr].filter(Boolean).join('\n') || '無輸出';
      } catch (err) {
        diagOut.textContent = err.message || '執行失敗';
      }
    });
  });
}

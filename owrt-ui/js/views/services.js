import { ubus } from '../ubus.js';
import { state } from '../state.js';
import { icon } from '../icons.js';
import {
  escapeHtml,
  formatBytes,
  formatDuration,
  formatLogTime,
  showToast,
  showConfirm,
  showSheet
} from '../utils.js';
import { applyTheme } from '../app.js';
import { openProcessesSheet, openConntrackSheet } from './dashboard.js';

const PRIORITY_SERVICES = [
  'concord',
  'athena_led',
  'dockerd',
  'mosdns',
  'miniupnpd',
  'ddns-go',
  'samba4',
  'gecoosac',
  'dnsmasq',
  'firewall'
];

function cleanDockerLogStream(raw = '') {
  return String(raw)
    .replace(/[\x00-\x08\x0B\x0C\x0E-\x1F\x7F]/g, '')
    .trim();
}

async function fetchServicesData() {
  const [
    dockerList,
    mosdnsInfo,
    upnpStatus,
    sysLogs,
    rcAll,
    concordStatus,
    concordProxies,
    ledInfo
  ] = await Promise.all([
    ubus.call('owrt.docker', 'containers', { all: true }).catch(() => ({ containers: [] })),
    ubus.call('owrt.svc', 'mosdns_status').catch(() => ({})),
    ubus.call('owrt.svc', 'upnp_list').catch(() => ({ rules: [] })),
    ubus.call('log', 'read', { lines: 120, stream: false, oneshot: true }).catch(() => ({ log: [] })),
    ubus.call('rc', 'list', {}).catch(() => ({})),
    ubus.call('concord', 'status').catch(() => null),
    ubus.call('concord', 'proxy_action', { arguments: { action: 'list' } }).catch(() => ({ proxies: {} })),
    ubus.call('owrt.svc', 'led_get').catch(() => ({}))
  ]);

  let concordMode = '--';
  try {
    const parsed = JSON.parse(concordStatus?.configs || '{}');
    concordMode = parsed.mode || '--';
  } catch {
    concordMode = '--';
  }

  const proxiesObj = concordProxies?.proxies || {};
  const selectorGroups = Object.values(proxiesObj).filter(
    (p) => p && (p.type === 'Selector' || p.type === 'URLTest' || p.type === 'Fallback') && Array.isArray(p.all)
  );

  const initServices = Object.entries(rcAll || {})
    .map(([name, info]) => ({
      name,
      enabled: Boolean(info?.enabled),
      running: Boolean(info?.running)
    }))
    .sort((a, b) => {
      const ia = PRIORITY_SERVICES.indexOf(a.name);
      const ib = PRIORITY_SERVICES.indexOf(b.name);
      if (ia !== -1 || ib !== -1) {
        return (ia === -1 ? 999 : ia) - (ib === -1 ? 999 : ib);
      }
      if (a.running !== b.running) return a.running ? -1 : 1;
      return a.name.localeCompare(b.name);
    });

  return {
    containers: Array.isArray(dockerList.containers) ? dockerList.containers : [],
    dockerRunning: Boolean(rcAll?.dockerd?.running),
    mosdns: {
      version: mosdnsInfo.version || '--',
      running: Boolean(mosdnsInfo.running ?? rcAll?.mosdns?.running),
      port: mosdnsInfo.listen_port || '5335',
      geoip: mosdnsInfo.geoip || '--'
    },
    concord: {
      available: Boolean(concordStatus),
      version: concordStatus?.version || '--',
      running: Boolean(concordStatus?.running),
      rssKb: Number(concordStatus?.rss_kb || 0),
      connections: Number(concordStatus?.connections || 0),
      mode: concordMode,
      groups: selectorGroups,
      proxiesMap: proxiesObj
    },
    led: {
      enable: Boolean(ledInfo.enable),
      lightLevel: ledInfo.lightLevel ?? 5,
      seconds: ledInfo.seconds ?? 5,
      option: ledInfo.option || 'timeBlink',
      value: ledInfo.value || '',
      tempFlag: ledInfo.tempFlag || '4'
    },
    initServices,
    upnpRules: Array.isArray(upnpStatus.rules) ? upnpStatus.rules : [],
    logs: Array.isArray(sysLogs.log) ? [...sysLogs.log].reverse() : []
  };
}

function openMosdnsLogSheet(logText) {
  showSheet({
    title: 'MosDNS 日誌',
    bodyHtml: `
      <div class="log-viewer" style="max-height:55vh;">${escapeHtml(logText || '無日誌').replace(/\n/g, '<br/>')}</div>
      <div class="modal-actions">
        <button type="button" class="btn-secondary" id="btn-clean-mosdns-log">${icon('trash')}<span>清空</span></button>
        <button type="button" class="btn-secondary" data-close-modal>關閉</button>
      </div>
    `,
    onMount: (overlay, close) => {
      overlay.querySelector('#btn-clean-mosdns-log').addEventListener('click', async () => {
        const res = await ubus.call('owrt.svc', 'mosdns_clean_log').catch((e) => ({ ok: false, error: e.message }));
        if (res.ok) {
          showToast('已清空', 'success');
          close();
        } else {
          showToast(res.error || '清空失敗', 'error');
        }
      });
    }
  });
}

function openConcordGroupSheet(group, proxiesMap, onChanged) {
  const isSelector = group.type === 'Selector';
  showSheet({
    title: group.name,
    bodyHtml: `
      <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:12px;">
        <span class="tag-muted">${escapeHtml(group.type)} · 目前 ${escapeHtml(group.now || '--')}</span>
        <button type="button" class="btn-secondary accent-text" id="btn-concord-test">${icon('bolt')}<span>測速</span></button>
      </div>
      <div id="concord-node-list" class="flat-list" style="max-height:52vh;overflow:auto;"></div>
    `,
    onMount: (overlay, close) => {
      const box = overlay.querySelector('#concord-node-list');
      const drawNodes = (delays = null) => {
        box.innerHTML = (group.all || []).map((name) => {
          const info = proxiesMap[name] || {};
          const histDelay = info.history?.length ? info.history[info.history.length - 1].delay : null;
          const delay = delays && delays[name] !== undefined ? delays[name] : histDelay;
          const active = group.now === name;
          return `
            <button type="button" class="flat-row" style="width:100%;padding:8px 0;text-align:left;" data-pick-node="${escapeHtml(name)}" ${!isSelector ? 'disabled' : ''}>
              <span style="font-size:14px;font-weight:${active ? '600' : '400'};color:var(--${active ? 'accent' : 'text-primary'});">${escapeHtml(name)}</span>
              <span class="tag-muted tabular">${delay > 0 ? `${delay} ms` : (delay === 0 ? '超時' : '--')}</span>
            </button>
          `;
        }).join('');

        if (isSelector) {
          box.querySelectorAll('[data-pick-node]').forEach((btn) => {
            btn.addEventListener('click', async () => {
              const name = btn.dataset.pickNode;
              try {
                const res = await ubus.call('concord', 'proxy_action', {
                  arguments: { action: 'select', group: group.name, name }
                });
                if (res.error) throw new Error(res.error);
                showToast(`已切換至 ${name}`, 'success');
                close();
                onChanged();
              } catch (err) {
                showToast(err.message || '切換失敗', 'error');
              }
            });
          });
        }
      };

      drawNodes();

      overlay.querySelector('#btn-concord-test').addEventListener('click', async (e) => {
        const btn = e.currentTarget;
        btn.disabled = true;
        try {
          const res = await ubus.call('concord', 'proxy_action', {
            arguments: { action: 'test_all', group: group.name, timeout: 4000 }
          }, { timeoutMs: 15000 });
          drawNodes(res || {});
          showToast('測速完成', 'success');
        } catch (err) {
          showToast(err.message || '測速失敗', 'error');
        } finally {
          btn.disabled = false;
        }
      });
    }
  });
}

async function openConcordConnsSheet() {
  try {
    const res = await ubus.call('concord', 'conn_list');
    const list = res.connections || [];
    showSheet({
      title: `代理連線 (${list.length})`,
      bodyHtml: `
        <div style="display:flex;justify-content:flex-end;margin-bottom:12px;">
          <button type="button" class="btn-secondary" id="btn-close-all-conns">全部斷開</button>
        </div>
        <div id="concord-conns-box" class="log-viewer" style="max-height:52vh;"></div>
      `,
      onMount: (overlay, close) => {
        const box = overlay.querySelector('#concord-conns-box');
        const renderList = (rows) => {
          box.innerHTML = rows.slice(0, 80).map((c) => `
            <div class="log-line" style="display:flex;justify-content:space-between;gap:8px;align-items:center;">
              <span style="min-width:0;overflow:hidden;text-overflow:ellipsis;">
                ${escapeHtml(c.host || c.dstIp)}:${escapeHtml(String(c.dstPort || ''))}
                <span style="color:var(--accent);margin-left:8px;">${escapeHtml((c.chains || [])[0] || '')}</span>
              </span>
              <button type="button" class="btn-secondary" style="padding:4px 8px;" data-close-cid="${escapeHtml(c.id)}">斷開</button>
            </div>
          `).join('') || '<div class="empty-state">無活動連線</div>';

          box.querySelectorAll('[data-close-cid]').forEach((btn) => {
            btn.addEventListener('click', async () => {
              await ubus.call('concord', 'conn_close', { arguments: { id: btn.dataset.closeCid } }).catch(() => {});
              const next = rows.filter((x) => x.id !== btn.dataset.closeCid);
              renderList(next);
            });
          });
        };
        renderList(list);

        overlay.querySelector('#btn-close-all-conns').addEventListener('click', async () => {
          await ubus.call('concord', 'conn_close', { arguments: { all: true } }).catch(() => {});
          showToast('已關閉全部連線', 'success');
          close();
        });
      }
    });
  } catch (err) {
    showToast(err.message || '讀取連線失敗', 'error');
  }
}

async function openConcordLogSheet() {
  try {
    const res = await ubus.call('concord', 'log_tail', { arguments: { lines: 80 } });
    showSheet({
      title: 'Concord 日誌',
      bodyHtml: `<div class="log-viewer" style="max-height:58vh;">${escapeHtml(res.content || '無日誌').replace(/\n/g, '<br/>')}</div>`
    });
  } catch (err) {
    showToast(err.message || '讀取日誌失敗', 'error');
  }
}

function openLedEditorSheet(led, onSaved) {
  const modes = [
    { key: 'date', label: '日期' },
    { key: 'time', label: '時間' },
    { key: 'timeBlink', label: '閃爍冒號時間' },
    { key: 'temp', label: '溫度' },
    { key: 'string', label: '自訂文字' }
  ];
  const currentModes = new Set(String(led.option || '').split(/\s+/).filter(Boolean));

  showSheet({
    title: 'LED 螢幕',
    bodyHtml: `
      <form id="led-form" class="form-stack" style="margin-top:8px;">
        <div>
          <label class="field-label" for="led-level">亮度 (0–7)</label>
          <select id="led-level" class="input-field">
            ${[0, 1, 2, 3, 4, 5, 6, 7].map((n) => `<option value="${n}" ${String(led.lightLevel) === String(n) ? 'selected' : ''}>${n}</option>`).join('')}
          </select>
        </div>
        <div>
          <label class="field-label" for="led-sec">輪播間隔 (秒)</label>
          <select id="led-sec" class="input-field">
            ${[1, 2, 3, 4, 5].map((n) => `<option value="${n}" ${String(led.seconds) === String(n) ? 'selected' : ''}>${n} 秒</option>`).join('')}
          </select>
        </div>
        <div>
          <span class="field-label">顯示內容</span>
          <div style="display:flex;flex-wrap:wrap;gap:8px;">
            ${modes.map((m) => `
              <button type="button" class="seg-pill ${currentModes.has(m.key) ? 'active' : ''}" data-led-mode="${m.key}" style="border:1px solid var(--border-subtle);">${escapeHtml(m.label)}</button>
            `).join('')}
          </div>
        </div>
        <div>
          <label class="field-label" for="led-str">自訂文字</label>
          <input id="led-str" class="input-field" value="${escapeHtml(led.value)}" maxlength="64" />
        </div>
        <div class="modal-actions">
          <button type="button" class="btn-secondary" data-close-modal>取消</button>
          <button type="submit" id="led-save" class="btn-primary">套用</button>
        </div>
      </form>
    `,
    onMount: (overlay, close) => {
      overlay.querySelectorAll('[data-led-mode]').forEach((btn) => {
        btn.addEventListener('click', () => {
          const k = btn.dataset.ledMode;
          if (currentModes.has(k) && currentModes.size > 1) currentModes.delete(k);
          else currentModes.add(k);
          btn.classList.toggle('active', currentModes.has(k));
        });
      });

      overlay.querySelector('#led-form').addEventListener('submit', async (e) => {
        e.preventDefault();
        const lightLevel = overlay.querySelector('#led-level').value;
        const seconds = overlay.querySelector('#led-sec').value;
        const value = overlay.querySelector('#led-str').value;
        const option = [...currentModes].join(' ') || 'timeBlink';

        const btn = overlay.querySelector('#led-save');
        btn.disabled = true;
        btn.textContent = '套用中…';
        try {
          const res = await ubus.call('owrt.svc', 'led_set', {
            enable: led.enable,
            lightLevel: Number(lightLevel),
            seconds: Number(seconds),
            option,
            value
          });
          if (res.ok === false) throw new Error(res.error || '更新失敗');
          showToast('已更新 LED 設定', 'success');
          close();
          onSaved();
        } catch (err) {
          showToast(err.message || '更新失敗', 'error');
          btn.disabled = false;
          btn.textContent = '套用';
        }
      });
    }
  });
}

async function openDockerLogsSheet(id, name) {
  showSheet({
    title: `日誌 · ${name}`,
    bodyHtml: `<div class="boot-splash" style="min-height:160px;"><div class="boot-spinner"></div></div>`,
    onMount: async (overlay) => {
      const body = overlay.querySelector('.modal-body');
      try {
        const res = await ubus.call('owrt.docker', 'container_logs', { id, tail: 80 });
        if (res.ok === false) throw new Error(res.error || '讀取失敗');
        const text = cleanDockerLogStream(res.log || '');
        body.innerHTML = `<div class="log-viewer" style="max-height:55vh;">${escapeHtml(text || '無日誌輸出').replace(/\n/g, '<br/>')}</div>`;
      } catch (err) {
        body.innerHTML = `<div class="empty-state">${escapeHtml(err.message || '讀取失敗')}</div>`;
      }
    }
  });
}

async function openDockerImagesSheet() {
  showSheet({
    title: 'Docker 映像檔',
    bodyHtml: `<div class="boot-splash" style="min-height:160px;"><div class="boot-spinner"></div></div>`,
    onMount: async (overlay) => {
      const body = overlay.querySelector('.modal-body');
      try {
        const res = await ubus.call('owrt.docker', 'images');
        if (res.ok === false) throw new Error(res.error || '讀取失敗');
        const imgs = Array.isArray(res.images) ? res.images : [];
        if (!imgs.length) {
          body.innerHTML = `<div class="empty-state">無本機映像檔</div>`;
          return;
        }
        body.innerHTML = `
          <div class="flat-list" style="max-height:55vh;overflow:auto;">
            ${imgs.map((img) => {
              const tag = (img.RepoTags && img.RepoTags[0]) || img.Id.slice(7, 19);
              return `
                <div class="flat-row" style="padding:8px 0;">
                  <div style="min-width:0;">
                    <div class="flat-row-title" style="font-size:14px;">${escapeHtml(tag)}</div>
                    <div class="flat-row-meta tabular">
                      <span>${formatBytes(img.Size || 0)}</span>
                      <span>${img.Containers > 0 ? `${img.Containers} 個容器使用中` : '未使用'}</span>
                    </div>
                  </div>
                </div>
              `;
            }).join('')}
          </div>
        `;
      } catch (err) {
        body.innerHTML = `<div class="empty-state">${escapeHtml(err.message || '讀取失敗')}</div>`;
      }
    }
  });
}

export function openPasswordSheet(opts = {}) {
  const firstSetup = Boolean(opts && opts.firstSetup);
  const onDismiss = typeof opts?.onDismiss === 'function' ? opts.onDismiss : null;
  let saved = false;

  showSheet({
    title: firstSetup ? '設定管理員密碼' : '修改管理員密碼',
    bodyHtml: `
      ${firstSetup ? '<p style="font-size:14px;color:var(--text-secondary);line-height:1.5;margin-bottom:12px;">尚未設定管理員密碼，設定後將同時保護控制台並啟用 SSH 登入。</p>' : ''}
      <form id="pwd-form" class="form-stack" style="margin-top:8px;">
        <div>
          <label class="field-label" for="pwd-new">新密碼</label>
          <input id="pwd-new" class="input-field" type="password" autocomplete="new-password" required />
        </div>
        <div>
          <label class="field-label" for="pwd-confirm">確認密碼</label>
          <input id="pwd-confirm" class="input-field" type="password" autocomplete="new-password" required />
        </div>
        <div class="modal-actions">
          <button type="button" class="btn-secondary" data-close-modal>${firstSetup ? '稍後設定' : '取消'}</button>
          <button type="submit" id="pwd-save" class="btn-primary">${firstSetup ? '設定密碼' : '更新密碼'}</button>
        </div>
      </form>
    `,
    onMount: (overlay, close) => {
      if (firstSetup && onDismiss) {
        overlay.addEventListener('click', (e) => {
          if (!saved && (e.target === overlay || e.target.closest('[data-close-modal]'))) {
            onDismiss();
          }
        });
      }

      overlay.querySelector('#pwd-form').addEventListener('submit', async (e) => {
        e.preventDefault();
        const p1 = overlay.querySelector('#pwd-new').value;
        const p2 = overlay.querySelector('#pwd-confirm').value;
        if (!p1) return showToast('請輸入新密碼', 'error');
        if (p1 !== p2) return showToast('兩次密碼不一致', 'error');

        const btn = overlay.querySelector('#pwd-save');
        btn.disabled = true;
        btn.textContent = '更新中…';
        try {
          const res = await ubus.call('owrt.sys', 'set_password', {
            username: ubus.username || 'root',
            password: p1
          });
          if (res.ok === false) throw new Error(res.error || '密碼更新失敗');
          saved = true;
          showToast(firstSetup ? '管理員密碼已設定' : '密碼已更新', 'success');
          close();
        } catch (err) {
          showToast(err.message || '密碼更新失敗', 'error');
          btn.disabled = false;
          btn.textContent = firstSetup ? '設定密碼' : '更新密碼';
        }
      });
    }
  });
}

export async function renderServices(root, ctx) {
  root.innerHTML = `<div class="boot-splash" style="min-height:48vh;"><div class="boot-spinner"></div></div>`;
  const data = await fetchServicesData();
  if (!ctx.isCurrent()) return;

  let logFilter = '';
  let svcFilter = '';

  const renderLogLines = () => {
    const logEl = root.querySelector('#sys-log-box');
    if (!logEl) return;
    const filtered = logFilter
      ? data.logs.filter((l) => (l.msg || '').toLowerCase().includes(logFilter.toLowerCase()))
      : data.logs;
    if (!filtered.length) {
      logEl.innerHTML = `<div class="empty-state">無符合日誌</div>`;
      return;
    }
    logEl.innerHTML = filtered.map((l) => {
      const msg = l.msg || '';
      return `<div class="log-line"><span class="log-time">${escapeHtml(formatLogTime(l.time))}</span>${escapeHtml(msg)}</div>`;
    }).join('');
  };

  const renderInitRows = () => {
    const box = root.querySelector('#init-svc-list');
    if (!box) return;
    const list = svcFilter
      ? data.initServices.filter((s) => s.name.toLowerCase().includes(svcFilter.toLowerCase()))
      : data.initServices;

    box.innerHTML = list.map((s) => `
      <div class="flat-row intent-scope">
        <div class="flat-row-main">
          ${icon('layers')}
          <div style="min-width:0;">
            <div class="flat-row-title mono" style="font-size:14px;">${escapeHtml(s.name)}</div>
            <div class="flat-row-meta">
              <span class="${s.running ? 'tag-accent' : 'tag-muted'}">${s.running ? '運行中' : '已停止'}</span>
              <span>${s.enabled ? '開機自啟' : '手動'}</span>
            </div>
          </div>
        </div>
        <div class="intent-actions">
          <button type="button" class="btn-secondary" data-rc-act="${s.enabled ? 'disable' : 'enable'}" data-rc-name="${escapeHtml(s.name)}">${s.enabled ? '停用自啟' : '開機自啟'}</button>
          ${s.running ? `
            <button type="button" class="btn-secondary" data-rc-act="restart" data-rc-name="${escapeHtml(s.name)}">${icon('refresh')}<span>重啟</span></button>
            <button type="button" class="btn-secondary" data-rc-act="stop" data-rc-name="${escapeHtml(s.name)}">${icon('stop')}<span>停止</span></button>
          ` : `
            <button type="button" class="btn-secondary accent-text" data-rc-act="start" data-rc-name="${escapeHtml(s.name)}">${icon('play')}<span>啟動</span></button>
          `}
        </div>
      </div>
    `).join('') || `<div class="empty-state">無符合服務</div>`;

    box.querySelectorAll('[data-rc-act]').forEach((btn) => {
      btn.addEventListener('click', async (e) => {
        e.stopPropagation();
        const name = btn.dataset.rcName;
        const action = btn.dataset.rcAct;
        btn.disabled = true;
        try {
          await ubus.call('rc', 'init', { name, action });
          showToast(`${name} 已執行 ${action}`, 'success');
          setTimeout(() => { if (ctx.isCurrent()) renderServices(root, ctx); }, 500);
        } catch (err) {
          showToast(err.message || '操作失敗', 'error');
          btn.disabled = false;
        }
      });
    });

    ctx.bindIntents();
  };

  root.innerHTML = `
    <section class="page-head intent-scope">
      <h1 class="page-title">${icon('server')}<span>服務與系統</span></h1>
      <div class="intent-actions">
        <button type="button" class="btn-secondary" id="btn-refresh-svc">${icon('refresh')}<span>重新整理</span></button>
      </div>
    </section>

    <div class="bento-grid">
      ${data.concord.available ? `
        <article id="sec-concord" class="panel col-12 intent-scope">
          <div class="section-head">
            <h2 class="section-title">${icon('shield')}<span>Concord · ${escapeHtml(data.concord.version)}</span></h2>
            <span class="${data.concord.running ? 'tag-accent' : 'tag-muted'}">${data.concord.running ? '運行中' : '已停止'}</span>
          </div>

          <div class="kv-list" style="margin-bottom:20px;">
            <div class="kv-item"><span class="k">模式</span><span class="v mono">${escapeHtml(data.concord.mode)}</span></div>
            <div class="kv-item"><span class="k">活動連線</span><span class="v tabular">${data.concord.connections}</span></div>
            <div class="kv-item"><span class="k">記憶體</span><span class="v tabular">${formatBytes(data.concord.rssKb * 1024)}</span></div>
          </div>

          ${data.concord.groups.length ? `
            <div class="flat-list" style="max-height:220px;overflow:auto;margin-bottom:16px;">
              ${data.concord.groups.map((g, idx) => `
                <button type="button" class="flat-row" style="width:100%;padding:8px 0;text-align:left;" data-concord-group="${idx}">
                  <span style="display:inline-flex;align-items:center;gap:8px;font-size:14px;font-weight:600;">${icon('route')}<span>${escapeHtml(g.name)}</span></span>
                  <span class="tag-accent" style="display:inline-flex;align-items:center;gap:4px;">${escapeHtml(g.now || '--')}${icon('chevronRight')}</span>
                </button>
              `).join('')}
            </div>
          ` : ''}

          <div class="intent-actions">
            <button type="button" class="btn-secondary accent-text" id="btn-concord-toggle">${icon(data.concord.running ? 'stop' : 'play')}<span>${data.concord.running ? '停止' : '啟動'}</span></button>
            <button type="button" class="btn-secondary" id="btn-concord-restart">${icon('refresh')}<span>重啟</span></button>
            <button type="button" class="btn-secondary" id="btn-concord-conns">${icon('swap')}<span>連線</span></button>
            <button type="button" class="btn-secondary" id="btn-concord-log">${icon('terminal')}<span>日誌</span></button>
          </div>
        </article>
      ` : ''}

      <article id="sec-led" class="panel col-6 intent-scope">
        <div class="section-head">
          <h2 class="section-title">${icon('bulb')}<span>LED 螢幕</span></h2>
          <button type="button" role="switch" class="ios-switch" id="led-toggle" aria-checked="${data.led.enable ? 'true' : 'false'}" aria-label="LED 螢幕開關">
            <span class="thumb"></span>
          </button>
        </div>

        <div class="kv-list" style="margin-bottom:20px;">
          <div class="kv-item"><span class="k">亮度</span><span class="v tabular">${escapeHtml(String(data.led.lightLevel))} / 7</span></div>
          <div class="kv-item"><span class="k">輪播間隔</span><span class="v tabular">${escapeHtml(String(data.led.seconds))} 秒</span></div>
          <div class="kv-item"><span class="k">模式</span><span class="v mono">${escapeHtml(data.led.option)}</span></div>
        </div>

        <div class="intent-actions">
          <button type="button" class="btn-secondary" style="width:100%;" id="btn-edit-led">${icon('edit')}<span>設定螢幕</span></button>
        </div>
      </article>

      <article id="sec-docker" class="panel col-6 intent-scope">
        <div class="section-head">
          <h2 class="section-title">${icon('docker')}<span>Docker</span></h2>
          <span class="${data.dockerRunning ? 'tag-accent' : 'tag-muted'}">${data.dockerRunning ? '運行中' : '已停止'}</span>
        </div>

        <div class="flat-list">
          ${data.containers.length ? data.containers.map((c) => {
            const name = (c.Names?.[0] || c.Id || '').replace(/^\//, '');
            const running = c.State === 'running';
            return `
              <div class="flat-row intent-scope">
                <div class="flat-row-main">
                  ${icon('docker')}
                  <div style="min-width:0;">
                    <div class="flat-row-title">${escapeHtml(name)}</div>
                    <div class="flat-row-meta">
                      <span class="${running ? 'tag-accent' : 'tag-muted'}">${running ? '運行中' : escapeHtml(c.State || '已停止')}</span>
                      <span>${escapeHtml(c.HostConfig?.NetworkMode || 'bridge')}</span>
                    </div>
                  </div>
                </div>
                <div class="intent-actions">
                  <button type="button" class="btn-secondary" data-docker-logs="${escapeHtml(c.Id)}" data-cname="${escapeHtml(name)}">${icon('terminal')}<span>日誌</span></button>
                  ${running ? `
                    <button type="button" class="btn-secondary" data-docker-act="restart" data-cid="${escapeHtml(c.Id)}">${icon('refresh')}<span>重啟</span></button>
                    <button type="button" class="btn-secondary" data-docker-act="stop" data-cid="${escapeHtml(c.Id)}">${icon('stop')}<span>停止</span></button>
                  ` : `
                    <button type="button" class="btn-secondary accent-text" data-docker-act="start" data-cid="${escapeHtml(c.Id)}">${icon('play')}<span>啟動</span></button>
                  `}
                </div>
              </div>
            `;
          }).join('') : `<div class="empty-state">無容器</div>`}
        </div>

        <div class="intent-actions" style="margin-top:20px;">
          <button type="button" class="btn-secondary" style="width:100%;" id="btn-docker-images">${icon('docker')}<span>映像檔</span></button>
        </div>
      </article>

      <article id="sec-mosdns" class="panel col-6 intent-scope">
        <div class="section-head">
          <h2 class="section-title">${icon('dns')}<span>MosDNS</span></h2>
          <span class="${data.mosdns.running ? 'tag-accent' : 'tag-muted'}">${data.mosdns.running ? '運行中' : '未啟動'}</span>
        </div>

        <div class="kv-list" style="margin-bottom:20px;">
          <div class="kv-item"><span class="k">版本</span><span class="v mono">${escapeHtml(data.mosdns.version)}</span></div>
          <div class="kv-item"><span class="k">監聽埠</span><span class="v mono">${escapeHtml(String(data.mosdns.port))}</span></div>
          <div class="kv-item"><span class="k">規則</span><span class="v mono">${escapeHtml(data.mosdns.geoip)}</span></div>
        </div>

        <div class="intent-actions">
          <button type="button" class="btn-secondary accent-text" id="btn-mosdns-toggle">
            ${icon(data.mosdns.running ? 'stop' : 'play')}
            <span>${data.mosdns.running ? '停止' : '啟動'}</span>
          </button>
          <button type="button" class="btn-secondary" id="btn-mosdns-flush">${icon('bolt')}<span>清快取</span></button>
          <button type="button" class="btn-secondary" id="btn-mosdns-log">${icon('terminal')}<span>日誌</span></button>
        </div>
      </article>

      <article id="sec-system" class="panel col-6 intent-scope">
        <div class="section-head">
          <h2 class="section-title">${icon('auto')}<span>系統</span></h2>
        </div>

        <div style="display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap;margin-bottom:20px;">
          <span style="font-size:14px;color:var(--text-secondary);">外觀</span>
          <div class="seg-pills">
            <button type="button" class="seg-pill ${state.themePref === 'light' ? 'active' : ''}" data-set-theme="light">${icon('sun')}<span>淺色</span></button>
            <button type="button" class="seg-pill ${state.themePref === 'dark' ? 'active' : ''}" data-set-theme="dark">${icon('moon')}<span>深色</span></button>
            <button type="button" class="seg-pill ${state.themePref === 'auto' ? 'active' : ''}" data-set-theme="auto">${icon('auto')}<span>自動</span></button>
          </div>
        </div>

        <div class="intent-actions">
          <button type="button" class="btn-secondary" id="btn-change-pwd">${icon('key')}<span>修改密碼</span></button>
          <button type="button" class="btn-secondary" id="btn-svc-procs">${icon('terminal')}<span>進程</span></button>
          <button type="button" class="btn-secondary" id="btn-svc-ct">${icon('swap')}<span>連線追蹤</span></button>
          <button type="button" class="btn-secondary accent-text" id="btn-reboot">${icon('power')}<span>重啟</span></button>
        </div>
      </article>

      <article id="sec-init" class="panel col-6">
        <div class="section-head">
          <h2 class="section-title">${icon('layers')}<span>系統服務</span></h2>
          <span class="section-value tabular">${data.initServices.length}</span>
        </div>

        <div class="search-box" style="max-width:none;margin-bottom:16px;">
          <span class="search-ico">${icon('search')}</span>
          <input id="svc-filter-input" class="input-field" type="search" placeholder="搜尋服務名稱" style="background:var(--bg-canvas);" />
        </div>

        <div id="init-svc-list" class="flat-list" style="max-height:360px;overflow:auto;"></div>
      </article>

      <article id="sec-upnp" class="panel col-6">
        <div class="section-head">
          <h2 class="section-title">${icon('plug')}<span>UPnP</span></h2>
          <span class="section-value tabular">${data.upnpRules.length} 筆</span>
        </div>

        <div class="flat-list" style="max-height:360px;overflow:auto;">
          ${data.upnpRules.length ? data.upnpRules.map((r) => `
            <div class="flat-row intent-scope">
              <div class="flat-row-main">
                ${icon('plug')}
                <div style="min-width:0;">
                  <div class="flat-row-title mono" style="font-size:14px;">${escapeHtml(r.proto)} :${escapeHtml(String(r.extport))} → ${escapeHtml(r.intaddr)}:${escapeHtml(String(r.intport))}</div>
                  <div class="flat-row-meta">
                    <span>${escapeHtml(r.host_hint || '--')}</span>
                    <span>${escapeHtml(r.descr || '--')}</span>
                    <span class="tabular">${formatDuration(r.expires || 0)}</span>
                  </div>
                </div>
              </div>
              <div class="intent-actions">
                <button type="button" class="icon-btn" data-del-upnp="${escapeHtml(String(r.num))}" aria-label="刪除規則">
                  ${icon('trash')}
                </button>
              </div>
            </div>
          `).join('') : `<div class="empty-state">無映射規則</div>`}
        </div>
      </article>

      <article id="sec-logs" class="panel col-12">
        <div class="section-head">
          <h2 class="section-title">${icon('terminal')}<span>系統日誌</span></h2>
          <span class="section-value tabular">${data.logs.length}</span>
        </div>

        <div class="search-box" style="max-width:none;margin-bottom:16px;">
          <span class="search-ico">${icon('search')}</span>
          <input id="log-filter-input" class="input-field" type="search" placeholder="篩選關鍵字" style="background:var(--bg-canvas);" />
        </div>

        <div id="sys-log-box" class="log-viewer"></div>
      </article>
    </div>
  `;

  renderLogLines();
  renderInitRows();

  root.querySelector('#btn-refresh-svc').addEventListener('click', () => renderServices(root, ctx));

  root.querySelector('#log-filter-input').addEventListener('input', (e) => {
    logFilter = e.target.value.trim();
    renderLogLines();
  });

  root.querySelector('#svc-filter-input').addEventListener('input', (e) => {
    svcFilter = e.target.value.trim();
    renderInitRows();
  });

  if (data.concord.available) {
    root.querySelectorAll('[data-concord-group]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const g = data.concord.groups[Number(btn.dataset.concordGroup)];
        if (g) openConcordGroupSheet(g, data.concord.proxiesMap, () => renderServices(root, ctx));
      });
    });

    root.querySelector('#btn-concord-toggle').addEventListener('click', async () => {
      const action = data.concord.running ? 'stop' : 'start';
      try {
        await ubus.call('concord', 'service', { arguments: { action } });
        showToast(`Concord 已${data.concord.running ? '停止' : '啟動'}`, 'success');
        setTimeout(() => { if (ctx.isCurrent()) renderServices(root, ctx); }, 800);
      } catch (err) {
        showToast(err.message || '操作失敗', 'error');
      }
    });

    root.querySelector('#btn-concord-restart').addEventListener('click', async () => {
      try {
        await ubus.call('concord', 'service', { arguments: { action: 'restart' } });
        showToast('Concord 已重啟', 'success');
        setTimeout(() => { if (ctx.isCurrent()) renderServices(root, ctx); }, 800);
      } catch (err) {
        showToast(err.message || '重啟失敗', 'error');
      }
    });

    root.querySelector('#btn-concord-conns').addEventListener('click', openConcordConnsSheet);
    root.querySelector('#btn-concord-log').addEventListener('click', openConcordLogSheet);
  }

  root.querySelector('#led-toggle').addEventListener('click', async (e) => {
    e.stopPropagation();
    const nextEnable = !data.led.enable;
    e.currentTarget.disabled = true;
    try {
      const res = await ubus.call('owrt.svc', 'led_toggle', { enable: nextEnable });
      if (res.ok === false) throw new Error(res.error || '切換失敗');
      showToast(`LED 已${nextEnable ? '開啟' : '關閉'}`, 'success');
      renderServices(root, ctx);
    } catch (err) {
      showToast(err.message || '切換失敗', 'error');
      e.currentTarget.disabled = false;
    }
  });

  root.querySelector('#btn-edit-led').addEventListener('click', () => {
    openLedEditorSheet(data.led, () => renderServices(root, ctx));
  });

  root.querySelector('#btn-docker-images').addEventListener('click', openDockerImagesSheet);

  root.querySelectorAll('[data-docker-logs]').forEach((btn) => {
    btn.addEventListener('click', (e) => {
      e.stopPropagation();
      openDockerLogsSheet(btn.dataset.dockerLogs, btn.dataset.cname);
    });
  });

  root.querySelectorAll('[data-docker-act]').forEach((btn) => {
    btn.addEventListener('click', async (e) => {
      e.stopPropagation();
      const act = btn.dataset.dockerAct;
      const id = btn.dataset.cid;
      btn.disabled = true;
      try {
        const res = await ubus.call('owrt.docker', 'container_action', { id, action: act });
        if (res.ok === false) throw new Error(res.error || '操作失敗');
        showToast(`已完成 ${act}`, 'success');
        renderServices(root, ctx);
      } catch (err) {
        showToast(err.message || '操作失敗', 'error');
        btn.disabled = false;
      }
    });
  });

  root.querySelector('#btn-mosdns-toggle').addEventListener('click', async () => {
    const action = data.mosdns.running ? 'stop' : 'start';
    try {
      await ubus.call('rc', 'init', { name: 'mosdns', action });
      showToast(`已${data.mosdns.running ? '停止' : '啟動'} MosDNS`, 'success');
      setTimeout(() => { if (ctx.isCurrent()) renderServices(root, ctx); }, 600);
    } catch (err) {
      showToast(err.message || '操作失敗', 'error');
    }
  });

  root.querySelector('#btn-mosdns-flush').addEventListener('click', async () => {
    try {
      const res = await ubus.call('owrt.svc', 'mosdns_flush');
      if (res.ok) showToast('已清除快取', 'success');
      else showToast(res.error || '無法清除', 'error');
    } catch (err) {
      showToast(err.message || '清除失敗', 'error');
    }
  });

  root.querySelector('#btn-mosdns-log').addEventListener('click', async () => {
    try {
      const res = await ubus.call('owrt.svc', 'mosdns_log', { lines: 150 });
      if (res.ok === false) return showToast(res.error || '讀取失敗', 'error');
      openMosdnsLogSheet(res.log || '');
    } catch (err) {
      showToast(err.message || '讀取失敗', 'error');
    }
  });

  root.querySelectorAll('[data-del-upnp]').forEach((btn) => {
    btn.addEventListener('click', async (e) => {
      e.stopPropagation();
      const num = btn.dataset.delUpnp;
      const ok = await showConfirm({
        title: `刪除規則 #${num}`,
        message: '將會移除映射並重載 miniupnpd。',
        confirmText: '刪除'
      });
      if (!ok) return;
      try {
        const res = await ubus.call('owrt.svc', 'upnp_delete', { token: num });
        if (res.ok === false) throw new Error(res.error || '刪除失敗');
        showToast(`已刪除 #${num}`, 'success');
        renderServices(root, ctx);
      } catch (err) {
        showToast(err.message || '刪除失敗', 'error');
      }
    });
  });

  root.querySelectorAll('[data-set-theme]').forEach((btn) => {
    btn.addEventListener('click', () => {
      applyTheme(btn.dataset.setTheme);
      root.querySelectorAll('[data-set-theme]').forEach((b) => b.classList.toggle('active', b === btn));
      showToast('已更新外觀', 'info', 1600);
    });
  });

  root.querySelector('#btn-change-pwd').addEventListener('click', () => openPasswordSheet());
  root.querySelector('#btn-svc-procs').addEventListener('click', openProcessesSheet);
  root.querySelector('#btn-svc-ct').addEventListener('click', openConntrackSheet);

  root.querySelector('#btn-reboot').addEventListener('click', async () => {
    const ok = await showConfirm({
      title: '重新啟動路由器',
      message: '全屋網路將中斷約 1–2 分鐘。',
      confirmText: '重新啟動'
    });
    if (!ok) return;
    try {
      await ubus.call('system', 'reboot');
      showToast('路由器正在重新啟動…', 'info', 8000);
    } catch (err) {
      showToast(err.message || '重啟失敗', 'error');
    }
  });
}

import { icon } from './icons.js';
import { escapeHtml } from './utils.js';

const MENU_TREE = [
  {
    id: 'overview',
    label: '總覽',
    icon: 'dashboard',
    children: [
      { label: '即時吞吐', icon: 'activity', tab: 'overview', section: 'sec-traffic' },
      { label: '處理器', icon: 'cpu', tab: 'overview', section: 'sec-cpu' },
      { label: '記憶體與儲存', icon: 'drive', tab: 'overview', section: 'sec-memory' },
      { label: '溫度', icon: 'thermometer', tab: 'overview', section: 'sec-temp' },
      { label: '實體網口', icon: 'ethernet', tab: 'overview', section: 'sec-ports' }
    ]
  },
  {
    id: 'devices',
    label: '裝置',
    icon: 'devices',
    children: [
      { label: '全部裝置', icon: 'devices', tab: 'devices', action: 'filter-all' },
      { label: 'Wi-Fi 裝置', icon: 'wifi', tab: 'devices', action: 'filter-wifi' },
      { label: '有線裝置', icon: 'ethernet', tab: 'devices', action: 'filter-wired' },
      { label: '靜態 IP 綁定', icon: 'lock', tab: 'devices', section: 'sec-static-leases' },
      { label: '手動喚醒', icon: 'bolt', tab: 'devices', action: 'open-wol' }
    ]
  },
  {
    id: 'network',
    label: '網路',
    icon: 'wifi',
    children: [
      { label: '網路介面', icon: 'globe', tab: 'network', section: 'sec-ifaces' },
      { label: '無線網路', icon: 'wifi', tab: 'network', section: 'sec-wifi' },
      { label: '連接埠轉發', icon: 'route', tab: 'network', section: 'sec-port-forward' },
      { label: '網路診斷', icon: 'radar', tab: 'network', section: 'sec-diag' }
    ]
  },
  {
    id: 'services',
    label: '服務',
    icon: 'server',
    children: [
      { label: 'Concord 代理', icon: 'shield', tab: 'services', section: 'sec-concord' },
      { label: 'LED 螢幕', icon: 'bulb', tab: 'services', section: 'sec-led' },
      { label: 'Docker 容器', icon: 'docker', tab: 'services', section: 'sec-docker' },
      { label: 'MosDNS', icon: 'dns', tab: 'services', section: 'sec-mosdns' },
      { label: 'UPnP 映射', icon: 'plug', tab: 'services', section: 'sec-upnp' },
      { label: '系統服務', icon: 'layers', tab: 'services', section: 'sec-init' },
      { label: '系統日誌', icon: 'terminal', tab: 'services', section: 'sec-logs' },
      { label: '系統設定', icon: 'auto', tab: 'services', section: 'sec-system' }
    ]
  }
];

const OPEN_DELAY = 120;
const CLOSE_DELAY = 240;
const SAFE_TRIANGLE_HOLD = 180;

function crossSign(p1, p2, p3) {
  return (p1.x - p3.x) * (p2.y - p3.y) - (p2.x - p3.x) * (p1.y - p3.y);
}

export function isPointInTriangle(pt, v1, v2, v3) {
  const d1 = crossSign(pt, v1, v2);
  const d2 = crossSign(pt, v2, v3);
  const d3 = crossSign(pt, v3, v1);
  const hasNeg = (d1 < 0) || (d2 < 0) || (d3 < 0);
  const hasPos = (d1 > 0) || (d2 > 0) || (d3 > 0);
  return !(hasNeg && hasPos);
}

export function initDesktopMenu(triggerEl, popoverEl, { onSelect }) {
  if (!triggerEl || !popoverEl) return () => {};

  let isOpen = false;
  let openedAt = 0;
  let activeParentId = MENU_TREE[0].id;
  let openTimer = null;
  let closeTimer = null;
  let switchTimer = null;
  const mouseTrail = [];

  const renderMenu = () => {
    const activeParent = MENU_TREE.find((p) => p.id === activeParentId) || MENU_TREE[0];
    popoverEl.innerHTML = `
      <div class="menu-parents" role="menu">
        ${MENU_TREE.map((p) => `
          <button type="button" class="menu-parent-item ${p.id === activeParent.id ? 'active' : ''}" data-parent-id="${p.id}" role="menuitem">
            <span style="display:inline-flex;align-items:center;gap:8px;">${icon(p.icon)}<span>${escapeHtml(p.label)}</span></span>
            ${icon('chevronRight')}
          </button>
        `).join('')}
      </div>
      <div class="menu-submenu" role="menu">
        ${activeParent.children.map((c, idx) => (
          c.href
            ? `<a class="menu-child-item" href="${escapeHtml(c.href)}"><span style="display:inline-flex;align-items:center;gap:8px;">${icon(c.icon)}<span>${escapeHtml(c.label)}</span></span>${icon('external')}</a>`
            : `<button type="button" class="menu-child-item" data-child-idx="${idx}"><span style="display:inline-flex;align-items:center;gap:8px;">${icon(c.icon)}<span>${escapeHtml(c.label)}</span></span>${icon('chevronRight')}</button>`
        )).join('')}
      </div>
    `;

    popoverEl.querySelectorAll('[data-parent-id]').forEach((btn) => {
      btn.addEventListener('mouseenter', () => scheduleParentSwitch(btn.dataset.parentId));
      btn.addEventListener('focus', () => activateParent(btn.dataset.parentId));
      btn.addEventListener('click', () => activateParent(btn.dataset.parentId));
    });

    const submenuEl = popoverEl.querySelector('.menu-submenu');
    if (submenuEl) {
      submenuEl.addEventListener('mouseenter', () => {
        clearTimeout(switchTimer);
      });
    }

    popoverEl.querySelectorAll('[data-child-idx]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const item = activeParent.children[Number(btn.dataset.childIdx)];
        closeNow();
        if (item && typeof onSelect === 'function') onSelect(item);
      });
    });
  };

  const positionPopover = () => {
    const rect = triggerEl.getBoundingClientRect();
    const maxLeft = Math.max(16, window.innerWidth - 496);
    popoverEl.style.left = `${Math.min(Math.max(16, rect.left), maxLeft)}px`;
  };

  const openNow = () => {
    clearTimeout(closeTimer);
    if (isOpen) return;
    isOpen = true;
    openedAt = Date.now();
    positionPopover();
    renderMenu();
    popoverEl.classList.add('open');
    triggerEl.setAttribute('aria-expanded', 'true');
  };

  const closeNow = () => {
    clearTimeout(openTimer);
    clearTimeout(switchTimer);
    if (!isOpen) return;
    isOpen = false;
    popoverEl.classList.remove('open');
    triggerEl.setAttribute('aria-expanded', 'false');
  };

  const scheduleOpen = () => {
    clearTimeout(closeTimer);
    if (isOpen) return;
    clearTimeout(openTimer);
    openTimer = setTimeout(openNow, OPEN_DELAY);
  };

  const scheduleClose = () => {
    clearTimeout(openTimer);
    clearTimeout(closeTimer);
    closeTimer = setTimeout(closeNow, CLOSE_DELAY);
  };

  const activateParent = (parentId) => {
    clearTimeout(switchTimer);
    if (activeParentId === parentId) return;
    activeParentId = parentId;
    renderMenu();
  };

  const isMovingTowardSubmenu = () => {
    if (mouseTrail.length < 2) return false;
    const submenuEl = popoverEl.querySelector('.menu-submenu');
    if (!submenuEl) return false;
    const rect = submenuEl.getBoundingClientRect();
    const prevPt = mouseTrail[mouseTrail.length - 2];
    const currPt = mouseTrail[mouseTrail.length - 1];
    if (currPt.x < prevPt.x) return false;
    const topEdge = { x: rect.left, y: rect.top };
    const bottomEdge = { x: rect.left, y: rect.bottom };
    return isPointInTriangle(currPt, prevPt, topEdge, bottomEdge);
  };

  const scheduleParentSwitch = (parentId) => {
    if (activeParentId === parentId) {
      clearTimeout(switchTimer);
      return;
    }
    clearTimeout(switchTimer);
    if (isMovingTowardSubmenu()) {
      switchTimer = setTimeout(() => activateParent(parentId), SAFE_TRIANGLE_HOLD);
    } else {
      activateParent(parentId);
    }
  };

  const onMouseMove = (e) => {
    mouseTrail.push({ x: e.clientX, y: e.clientY });
    if (mouseTrail.length > 4) mouseTrail.shift();
  };

  const onDocClick = (e) => {
    if (!isOpen) return;
    if (!triggerEl.contains(e.target) && !popoverEl.contains(e.target)) {
      closeNow();
    }
  };

  triggerEl.addEventListener('mouseenter', scheduleOpen);
  triggerEl.addEventListener('mouseleave', scheduleClose);
  triggerEl.addEventListener('click', (e) => {
    e.preventDefault();
    if (isOpen) {
      if (Date.now() - openedAt > 300) closeNow();
    } else {
      openNow();
    }
  });

  popoverEl.addEventListener('mouseenter', () => clearTimeout(closeTimer));
  popoverEl.addEventListener('mouseleave', scheduleClose);
  document.addEventListener('mousemove', onMouseMove, { passive: true });
  document.addEventListener('click', onDocClick);

  return () => {
    clearTimeout(openTimer);
    clearTimeout(closeTimer);
    clearTimeout(switchTimer);
    document.removeEventListener('mousemove', onMouseMove);
    document.removeEventListener('click', onDocClick);
  };
}

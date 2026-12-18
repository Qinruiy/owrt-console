const HISTORY_MAX = 30;

export const state = {
  demo: new URLSearchParams(window.location.search).get('demo') === '1',
  user: null,
  board: null,
  currentTab: 'overview',
  themePref: localStorage.getItem('owrt_theme') || 'light',
  activeWanIface: null,
  activeWanDevice: null,
  lastNetSample: null,
  trafficHistory: [],
  cachedDevices: null,
  showAllNeighbors: false,
  pendingAction: null
};

export function pushTrafficPoint(rxRate, txRate) {
  state.trafficHistory.push({
    rx: Math.max(0, rxRate),
    tx: Math.max(0, txRate),
    ts: Date.now()
  });
  if (state.trafficHistory.length > HISTORY_MAX) {
    state.trafficHistory.shift();
  }
}

export function resetSessionState() {
  state.user = null;
  state.board = null;
  state.lastNetSample = null;
  state.trafficHistory = [];
  state.cachedDevices = null;
  state.pendingAction = null;
}

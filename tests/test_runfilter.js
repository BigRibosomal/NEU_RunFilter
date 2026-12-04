const fs = require('fs');
const vm = require('vm');
const assert = require('assert');
const path = require('path');

const REPO = path.resolve(__dirname, '..');
const USER_JS = fs.readFileSync(path.join(REPO, 'userscript', 'RunFilter.user.js'), 'utf8');
const HOOK_JAVA = fs.readFileSync(path.join(REPO, 'module', 'src', 'com', 'neu', 'runfilter', 'Hook.java'), 'utf8');

function arrEq(actual, expected, msg) {
  assert.deepStrictEqual(Array.from(actual), expected, msg);
}

function makePoints() {
  return [
    { id: 104, vena_point_id: 4, address: '浑南体育场南', jingwei: '41.6529,123.4201', type: 2, index: 1 },
    { id: 105, vena_point_id: 5, address: '浑南体育场东', jingwei: '41.6533,123.4207', type: 2, index: 2 },
    { id: 106, vena_point_id: 6, address: '浑南体育场北', jingwei: '41.6545,123.4201', type: 2, index: 3 },
    { id: 107, vena_point_id: 7, address: '浑南体育场东北', jingwei: '41.6541,123.4207', type: 1, index: 4 }
  ];
}

function makeServerConfig(overrides = {}) {
  return Object.assign({
    run_zone_id: 10,
    run_zone_name: '浑南校区田径场',
    run_zone_latlng: ['123.41,41.65', '123.43,41.65', '123.43,41.66'],
    point_num: 2,
    is_capture_zone: 1,
    capture_type: 2,
    point_type: 2,
    repeat_num: 0,
    run_line_info: {
      point_max_distance1: 300,
      point_max_distance2: 500,
      log_max_distance: 30,
      point_num: 2,
      point_list: makePoints()
    }
  }, overrides);
}

// Faithful mock of real NEU H5 Vuex map module + DOM + localStorage
function createSandbox(initialHash = '#/pages/run/index', initialLS = {}) {
  const lsStore = Object.assign({}, initialLS);
  const localStorage = {
    get length() { return Object.keys(lsStore).length; },
    key(i) { return Object.keys(lsStore)[i] || null; },
    getItem(k) { return Object.prototype.hasOwnProperty.call(lsStore, k) ? lsStore[k] : null; },
    setItem(k, v) { lsStore[k] = String(v); },
    removeItem(k) { delete lsStore[k]; },
    _raw: lsStore
  };

  function haversine(lat1, lng1, lat2, lng2) {
    const R = 6378137, rad = Math.PI / 180;
    const dLat = (lat2 - lat1) * rad, dLng = (lng2 - lng1) * rad;
    const a = Math.sin(dLat / 2) ** 2 + Math.cos(lat1 * rad) * Math.cos(lat2 * rad) * Math.sin(dLng / 2) ** 2;
    return 2 * R * Math.atan2(Math.sqrt(a), Math.sqrt(Math.max(0, 1 - a)));
  }

  // Build Vuex store matching module 1a1e in NEU index.js
  const state = {
    map: {
      mapInfo: {
        config: {},
        latitude: 41.6531,
        longitude: 123.4204,
        clocks: [],
        allClocks: [],
        btnState: '0',
        type: '1'
      }
    }
  };

  const getters = {};
  Object.defineProperties(getters, {
    'map/config': { enumerable: true, get: () => state.map.mapInfo.config || {} },
    'map/runLineInfo': { enumerable: true, get: () => getters['map/config'].run_line_info || {} },
    'map/pointNum': { enumerable: true, get: () => Number(getters['map/config'].point_num) || 0 },
    'map/pointMaxDistance2': { enumerable: true, get: () => Number(getters['map/runLineInfo'].point_max_distance2) || 0 },
    'map/pointList': {
      enumerable: true,
      get: () => (getters['map/runLineInfo'].point_list || []).map(p => {
        const [lat, lng] = String(p.jingwei || '0,0').split(',').map(Number);
        return Object.assign({}, p, {
          latitude: lat,
          longitude: lng,
          title: p.address,
          calcDis: haversine(state.map.mapInfo.latitude, state.map.mapInfo.longitude, lat, lng),
          pass: false
        });
      })
    },
    'map/isInLimitZone': {
      enumerable: true,
      get: () => getters['map/pointList'].filter(p => p.calcDis <= getters['map/pointMaxDistance2']).length >= getters['map/pointNum']
    },
    'map/btnState': { enumerable: true, get: () => state.map.mapInfo.btnState },
    'map/isStart': { enumerable: true, get: () => Number(state.map.mapInfo.btnState) > 1 },
    'map/isFreeType': { enumerable: true, get: () => state.map.mapInfo.type == 2 },
    'map/clocks': { enumerable: true, get: () => state.map.mapInfo.clocks },
    'map/allClocks': { enumerable: true, get: () => state.map.mapInfo.allClocks }
  });

  let setClocksCalls = 0;
  const store = {
    state,
    getters,
    commit(type, payload) {
      if (type === 'map/setInfo') {
        state.map.mapInfo = Object.assign({}, state.map.mapInfo, payload);
        localStorage.setItem('mapInfo', JSON.stringify({ type: 'string', data: JSON.stringify(state.map.mapInfo) }));
      }
    },
    dispatch(type, payload) {
      if (type === 'map/setMapConfig') {
        store.commit('map/setInfo', { config: Object.assign({}, payload) });
      } else if (type === 'map/setClocks') {
        setClocksCalls++;
        const need = getters['map/pointNum'];
        const pts = getters['map/pointList'];
        const picked = pts.slice(0, need);
        store.commit('map/setInfo', { allClocks: picked.slice(), clocks: picked.slice() });
      }
    },
    get _setClocksCalls() { return setClocksCalls; }
  };

  // Minimal DOM mock supporting shadowRoot, elements, events
  const attrs = {};
  const listeners = {};
  function makeEl(tag) {
    const el = {
      tagName: tag.toUpperCase(),
      id: '',
      className: '',
      innerHTML: '',
      textContent: '',
      style: { cssText: '', display: 'block' },
      children: [],
      parentNode: null,
      _listeners: {},
      appendChild(c) {
        c.parentNode = this;
        this.children.push(c);
        if (c.tagName === 'SCRIPT' && c.textContent) {
          vm.runInContext(c.textContent, ctx);
        }
        return c;
      },
      removeChild(c) {
        const i = this.children.indexOf(c);
        if (i >= 0) this.children.splice(i, 1);
        c.parentNode = null;
      },
      contains(c) { return this.children.includes(c) || this === c; },
      attachShadow() {
        const sr = makeEl('shadow-root');
        this.shadowRoot = sr;
        return sr;
      },
      addEventListener(ev, fn) { (this._listeners[ev] = this._listeners[ev] || []).push(fn); },
      querySelector(sel) {
        const cls = sel.startsWith('.') ? sel.slice(1) : null;
        for (const c of this.children) {
          if (cls && c.className.split(' ').includes(cls)) return c;
          const nested = c.querySelector(sel);
          if (nested) return nested;
        }
        // Check innerHTML elements stubs
        if (sel === '.cl' || sel === '.clr' || sel === '.tog' || sel === '.bn-slot' || sel === '.bd' || sel === '.ft') {
          if (!this._virtual) this._virtual = {};
          if (!this._virtual[sel]) this._virtual[sel] = makeEl('div');
          return this._virtual[sel];
        }
        return null;
      },
      setAttribute(k, v) { attrs[k] = v; },
      getAttribute(k) { return attrs[k] || null; }
    };
    return el;
  }

  const docEl = makeEl('html');
  const body = makeEl('body');
  const head = makeEl('head');
  docEl.appendChild(head);
  docEl.appendChild(body);

  const timers = [];
  const locationObj = {
    href: 'https://tybzhtypt.neu.edu.cn/bdlp_h5_fitness_test/view/db/' + initialHash,
    hash: initialHash
  };

  const sandbox = {
    console: { log() {}, warn() {}, error() {} },
    localStorage,
    location: locationObj,
    history: {
      pushState(s, t, u) { if (u && u.includes('#')) locationObj.hash = u.slice(u.indexOf('#')); },
      replaceState(s, t, u) { if (u && u.includes('#')) locationObj.hash = u.slice(u.indexOf('#')); }
    },
    document: {
      readyState: 'complete',
      hidden: false,
      documentElement: docEl,
      head,
      body,
      createElement: makeEl,
      addEventListener(ev, fn) { (listeners[ev] = listeners[ev] || []).push(fn); }
    },
    XMLHttpRequest: { prototype: { open() {} } },
    fetch() {},
    addEventListener(ev, fn) { (listeners[ev] = listeners[ev] || []).push(fn); },
    dispatchEvent(evName) { (listeners[evName] || []).forEach(fn => fn()); },
    setTimeout(fn, ms) { timers.push({ type: 'timeout', fn, ms }); return timers.length; },
    setInterval(fn, ms) { const id = timers.length + 1; timers.push({ type: 'interval', id, fn, ms, cleared: false }); return id; },
    clearInterval(id) { const t = timers.find(x => x.id === id); if (t) t.cleared = true; },
    getApp: () => ({ $vm: { $store: store } }),
    _store: store,
    _timers: timers,
    _body: body
  };
  sandbox.window = sandbox;
  sandbox.globalThis = sandbox;
  const ctx = vm.createContext(sandbox);
  const parseJSON = (str) => vm.runInContext('JSON.parse', ctx)(str);
  return { ctx, sandbox, store, localStorage, locationObj, timers, body, parseJSON };
}

function runUserscript(sb) {
  vm.runInContext(USER_JS, sb.ctx);
  // Trigger initial boot timer ticks
  sb.timers.filter(t => t.type === 'interval' && !t.cleared).forEach(t => t.fn());
}

console.log('=== Running NEU_RunFilter P0 & P1 Test Suite ===\n');

// ------------------------------------------------------------------
// TEST 1 (P0-1): Never corrupt clocks/allClocks; auto-redraw on prep page
// ------------------------------------------------------------------
{
  const sb = createSandbox('#/pages_run/runing');
  // Pre-populate store as if user already entered prep page with clocks=[5, 6]
  const cfg = makeServerConfig();
  sb.store.dispatch('map/setMapConfig', cfg);
  sb.store.commit('map/setInfo', {
    btnState: '1',
    clocks: [cfg.run_line_info.point_list[1], cfg.run_line_info.point_list[2]], // 东5, 北6
    allClocks: [cfg.run_line_info.point_list[1], cfg.run_line_info.point_list[2]]
  });

  runUserscript(sb);
  const RF = sb.sandbox.RF;
  assert.strictEqual(sb.store.getters['map/clocks'].length, 2, 'Initial clocks has 2 items');

  // User excludes 北6 right on the prep page!
  RF.saveEx(['6']);
  RF.apply();

  const livePool = sb.store.state.map.mapInfo.config.run_line_info.point_list;
  const liveClocks = sb.store.getters['map/clocks'];
  arrEq(livePool.map(p => p.vena_point_id), [4, 5, 7], 'Pool excludes 6');
  assert.strictEqual(liveClocks.length, 2, 'Clocks MUST still have full pointNum=2 (NOT truncated to 1!)');
  assert.ok(liveClocks.every(c => c.vena_point_id !== 6), 'Redrawn clocks must not contain excluded point 6');
  assert.strictEqual(RF.stats.redrawn, 1, 'Should auto-dispatch map/setClocks once');
  console.log('[PASS] Test 1 (P0-1): clocks never truncated; auto-redrawn full 2 valid points on prep page');
}

// ------------------------------------------------------------------
// TEST 2 (P0-1): Running Lock (btnState='2', isStart=true)
// ------------------------------------------------------------------
{
  const sb = createSandbox('#/pages_run/runing');
  const cfg = makeServerConfig();
  sb.store.dispatch('map/setMapConfig', cfg);
  sb.store.commit('map/setInfo', {
    btnState: '2', // actively running!
    clocks: [cfg.run_line_info.point_list[1], cfg.run_line_info.point_list[2]], // 东5, 北6
    allClocks: [cfg.run_line_info.point_list[1], cfg.run_line_info.point_list[2]]
  });

  runUserscript(sb);
  const RF = sb.sandbox.RF;
  assert.strictEqual(RF.isRunning(), true, 'RF detects running state');

  RF.saveEx(['6']);
  RF.apply();

  assert.strictEqual(sb.store.getters['map/clocks'].length, 2, 'Running clocks untouched');
  arrEq(sb.store.getters['map/clocks'].map(c => c.vena_point_id), [5, 6], 'Mid-run clocks NOT mutated');
  assert.strictEqual(sb.store.state.map.mapInfo.config.run_line_info.point_list.length, 4, 'Mid-run pool NOT mutated');
  assert.strictEqual(RF.stats.redrawn, 0, 'Must NOT call setClocks while running');
  console.log('[PASS] Test 2 (P0-1): Running state (isStart=true) locks mutations & preserves active clocks');
}

// ------------------------------------------------------------------
// TEST 3 (P0-2): Reversible hot-restore (memory + across cached reload)
// ------------------------------------------------------------------
{
  const sb = createSandbox('#/pages/run/index');
  runUserscript(sb);
  const RF = sb.sandbox.RF;

  // Simulate decrypted beforeRunV260 JSON.parse
  const apiText = JSON.stringify({ code: 200, data: makeServerConfig() });
  const parsed = sb.parseJSON(apiText);
  sb.store.dispatch('map/setMapConfig', parsed.data);
  assert.strictEqual(sb.store.state.map.mapInfo.config.run_line_info.point_list.length, 4);

  // User mis-clicks 东5, then unchecks 东5!
  RF.saveEx(['5']);
  RF.apply();
  arrEq(sb.store.state.map.mapInfo.config.run_line_info.point_list.map(p => p.vena_point_id), [4, 6, 7]);

  // Uncheck 5 (clear) -> MUST restore all 4 points immediately!
  RF.saveEx([]);
  RF.apply();
  arrEq(sb.store.state.map.mapInfo.config.run_line_info.point_list.map(p => p.vena_point_id), [4, 5, 6, 7], 'Unchecking restores 5 instantaneously');

  // Exclude 6, then simulate cold reload where localStorage['mapInfo'] only has 3 points [4,5,7]
  RF.saveEx(['6']);
  RF.apply();
  arrEq(sb.store.state.map.mapInfo.config.run_line_info.point_list.map(p => p.vena_point_id), [4, 5, 7]);

  const savedLS = Object.assign({}, sb.localStorage._raw);
  const sb2 = createSandbox('#/pages/run/index', savedLS);
  runUserscript(sb2);
  // Load shrunk mapInfo from localStorage as uni-app does at startup
  const cachedWrap = sb2.parseJSON(sb2.localStorage.getItem('mapInfo'));
  const cachedMapInfo = sb2.parseJSON(cachedWrap.data);
  sb2.store.commit('map/setInfo', cachedMapInfo);
  arrEq(sb2.store.state.map.mapInfo.config.run_line_info.point_list.map(p => p.vena_point_id), [4, 5, 7]);

  // User clicks Pause (setOff(true)) -> MUST restore point 6 from persisted runfilter.rawMap!
  sb2.sandbox.RF.setOff(true);
  sb2.sandbox.RF.apply();
  arrEq(sb2.store.state.map.mapInfo.config.run_line_info.point_list.map(p => p.vena_point_id), [4, 5, 6, 7], 'Pausing after reload restores full 4 points from rawMap');
  console.log('[PASS] Test 3 (P0-2): Reversible hot-restore works both in-memory and after cached reload');
}

// ------------------------------------------------------------------
// TEST 4 (P1-4): Dynamic pointNum, pointMaxDistance2 & per-zone guardrails
// ------------------------------------------------------------------
{
  const sb = createSandbox('#/pages/run/index');
  runUserscript(sb);
  const RF = sb.sandbox.RF;
  const cfg = makeServerConfig({ point_num: 2 });
  sb.store.dispatch('map/setMapConfig', cfg);

  // 1) Normal zone (4 pts, need 2): excluding 2 ok, excluding 3 blocked
  assert.strictEqual(RF.checkGuard(['4', '6']).ok, true, 'Leaving 2/4 is allowed');
  assert.strictEqual(RF.checkGuard(['4', '5', '6']).ok, false, 'Leaving 1/4 must be blocked');

  // 2) Static zone check for non-active zone (南湖五四: 1,2,3,8)
  assert.strictEqual(RF.checkGuard(['1', '2', '3']).ok, false, 'Non-active zone leaving 1/4 must be blocked');

  // 3) Dynamic pointNum = 3 -> excluding 2 out of 4 leaves 2 < 3 -> must be blocked!
  sb.store.dispatch('map/setMapConfig', makeServerConfig({ point_num: 3 }));
  assert.strictEqual(RF.checkGuard(['6']).ok, true, 'With pointNum=3, leaving 3/4 is allowed');
  assert.strictEqual(RF.checkGuard(['4', '6']).ok, false, 'With pointNum=3, leaving 2/4 must be blocked');

  // 4) Distance-aware pointMaxDistance2 guardrail:
  // Put point 7 far away (~1000m) while maxDis2 = 500m, pointNum = 2.
  // Points 4,5,6 are within 500m (3 near), point 7 is far (1 far).
  // Excluding 4 and 6 leaves [5 (near), 7 (far)] -> total 2, but only 1 in range (<2)! Must BLOCK!
  const ptsDist = makePoints();
  ptsDist[3].jingwei = '41.6620,123.4207'; // ~1000m north of user at 41.6531
  const cfgDist = makeServerConfig({ point_num: 2 });
  cfgDist.run_line_info.point_list = ptsDist;
  cfgDist.run_line_info.point_max_distance2 = 500;
  sb.store.dispatch('map/setMapConfig', cfgDist);

  assert.strictEqual(RF.checkGuard(['6', '7']).ok, true, 'Excluding 1 near + 1 far leaves 2 near -> allowed');
  const distCheck = RF.checkGuard(['4', '6']);
  assert.strictEqual(distCheck.ok, false, 'Excluding 2 near leaves only 1 in pointMaxDistance2 -> must block!');
  assert.ok(distCheck.reason.includes('500m'), 'Reason should mention distance limit');

  // 5) Legacy over-excluded config auto-fallback in buildFilteredList
  RF.EX = ['4', '5', '6'];
  const fb = RF.buildFilteredList(makePoints(), RF.EX, sb.store);
  assert.strictEqual(fb.blocked, true, 'Legacy over-exclusion triggers automatic safety fallback');
  assert.strictEqual(fb.list.length, 4, 'Safety fallback preserves full list');
  console.log('[PASS] Test 4 (P1-4): Dynamic pointNum, pointMaxDistance2 distance check, per-zone floor & safety fallback');
}

// ------------------------------------------------------------------
// TEST 5 (P1-5): Fixed RF.dump() path (store.state.map.mapInfo)
// ------------------------------------------------------------------
{
  const sb = createSandbox('#/pages/run/index');
  runUserscript(sb);
  const RF = sb.sandbox.RF;
  sb.store.dispatch('map/setMapConfig', makeServerConfig());
  RF.saveEx(['6']);
  RF.apply();

  const d = RF.dump();
  assert.strictEqual(d.v, '2.0.0');
  assert.strictEqual(d.route, '/pages/run/index');
  assert.strictEqual(d.livePoints.length, 3, 'RF.dump() MUST read store.state.map.mapInfo and see 3 livePoints!');
  assert.strictEqual(d.rawPoints.length, 4, 'RF.dump() exposes 4 rawPoints');
  assert.strictEqual(d.pointNum, 2);
  assert.strictEqual(d.isInLimitZone, true);
  console.log('[PASS] Test 5 (P1-5): RF.dump() reads store.state.map.mapInfo accurately');
}

// ------------------------------------------------------------------
// TEST 6 (P1-6): Hash route visibility (hide on detail page, show on run pages)
// ------------------------------------------------------------------
{
  const sb = createSandbox('#/pages_run/detail?_id=1796371209210&auto=1&from_source=runing');
  runUserscript(sb);
  const RF = sb.sandbox.RF;
  const host = sb.body.children.find(c => c.id === 'rf-host');
  assert.ok(host, 'Host container mounted');
  assert.strictEqual(RF.isRunRoute(), false, 'detail page is NOT a run route');
  assert.strictEqual(host.style.display, 'none', 'FAB hidden on detail page');

  // Navigate to /pages/run/index
  sb.locationObj.hash = '#/pages/run/index';
  sb.sandbox.dispatchEvent('hashchange');
  assert.strictEqual(RF.isRunRoute(), true);
  assert.strictEqual(host.style.display, 'block', 'FAB visible on /pages/run/index');

  // Navigate to /pages_run/runing
  sb.locationObj.hash = '#/pages_run/runing';
  sb.sandbox.dispatchEvent('hashchange');
  assert.strictEqual(RF.isRunRoute(), true);
  assert.strictEqual(RF.isPrepRoute(), true);
  assert.strictEqual(host.style.display, 'block', 'FAB visible on /pages_run/runing');

  // Navigate to /pages_run/record
  sb.locationObj.hash = '#/pages_run/record';
  sb.sandbox.dispatchEvent('hashchange');
  assert.strictEqual(RF.isRunRoute(), false);
  assert.strictEqual(host.style.display, 'none', 'FAB hidden on /pages_run/record');
  console.log('[PASS] Test 6 (P1-6): Hash-route-aware FAB visibility works across routes');
}

// ------------------------------------------------------------------
// TEST 7 (Hook.java): Extract real injected JS from Hook.java and test all P0/P1 invariants
// ------------------------------------------------------------------
{
  // Extract Java string concatenation inside script()
  const m = HOOK_JAVA.match(/return "\(\s*function\(\)\{"[\s\S]*?\+ "\}\)\(\);";/);
  assert.ok(m, 'Extracted script() JS template from Hook.java');
  // Reconstruct JS string for any given EX array
  function buildHookJs(exArrStr) {
    const rawLines = m[0].split('\n');
    let out = '';
    for (const line of rawLines) {
      const lit = line.replace(/^\s*(return|\+)\s*/, '').replace(/;\s*$/, '');
      if (lit.includes('+ ex +')) {
        out += '"var EX=" + ' + JSON.stringify(exArrStr) + ' + ";"';
      }
      // Parse string literals from Java line
      const parts = [];
      let i = 0;
      while (i < lit.length) {
        if (lit[i] === '"') {
          let j = i + 1, s = '';
          while (j < lit.length && lit[j] !== '"') {
            if (lit[j] === '\\' && j + 1 < lit.length) {
              s += lit[j + 1];
              j += 2;
            } else {
              s += lit[j++];
            }
          }
          parts.push(s);
          i = j + 1;
        } else if (lit.slice(i, i + 2) === 'ex' && (i === 0 || !/\w/.test(lit[i - 1])) && (i + 2 === lit.length || !/\w/.test(lit[i + 2]))) {
          parts.push(exArrStr);
          i += 2;
        } else {
          i++;
        }
      }
      out = out.replace(/"var EX=".*$/, '');
      out += parts.join('');
    }
    return out;
  }

  // Case 7a: Late injection on prep page with clocks=[5,6] and EX=[6] -> redraws full 2 clocks without 6!
  const sb = createSandbox('#/pages_run/runing');
  const cfg = makeServerConfig();
  sb.store.dispatch('map/setMapConfig', cfg);
  sb.store.commit('map/setInfo', {
    btnState: '1',
    clocks: [cfg.run_line_info.point_list[1], cfg.run_line_info.point_list[2]], // 5, 6
    allClocks: [cfg.run_line_info.point_list[1], cfg.run_line_info.point_list[2]]
  });
  vm.runInContext(buildHookJs('[6]'), sb.ctx);
  // Tick Hook.java's 1s interval once
  sb.timers.filter(t => t.type === 'interval' && !t.cleared).forEach(t => t.fn());

  arrEq(sb.store.state.map.mapInfo.config.run_line_info.point_list.map(p => p.vena_point_id), [4, 5, 7], 'Hook.java filters pool to [4,5,7]');
  assert.strictEqual(sb.store.getters['map/clocks'].length, 2, 'Hook.java redraws full 2 clocks (never truncates!)');
  assert.ok(sb.store.getters['map/clocks'].every(c => c.vena_point_id !== 6), 'Hook.java redrawn clocks exclude 6');
  assert.strictEqual(sb.sandbox.__NEU_INFO.pts, 3, '__NEU_INFO.pts reports 3');
  assert.strictEqual(sb.sandbox.__NEU_INFO.rd, 1, '__NEU_INFO.rd reports 1 redraw');

  // Case 7b: Re-inject with EX=[] (user cleared config) -> reversible restore back to 4 points!
  vm.runInContext(buildHookJs('[]'), sb.ctx);
  sb.timers.filter(t => t.type === 'interval' && !t.cleared).forEach(t => t.fn());
  arrEq(sb.store.state.map.mapInfo.config.run_line_info.point_list.map(p => p.vena_point_id), [4, 5, 6, 7], 'Hook.java restores full 4 points when EX=[]');

  // Case 7c: Over-excluded config EX=[4,5,6] -> safety floor preserves all 4 points!
  vm.runInContext(buildHookJs('[4,5,6]'), sb.ctx);
  sb.timers.filter(t => t.type === 'interval' && !t.cleared).forEach(t => t.fn());
  assert.strictEqual(sb.store.state.map.mapInfo.config.run_line_info.point_list.length, 4, 'Hook.java safety floor prevents dropping below pointNum=2');
  assert.ok(sb.sandbox.__NEU_INFO.blk > 0, '__NEU_INFO.blk records blocked over-exclusion');

  // Case 7d: Mid-run (btnState='2') -> Hook.java does NOT mutate active clocks or pool!
  sb.store.commit('map/setInfo', {
    btnState: '2',
    clocks: [makePoints()[1], makePoints()[2]] // 5, 6
  });
  vm.runInContext(buildHookJs('[6]'), sb.ctx);
  sb.timers.filter(t => t.type === 'interval' && !t.cleared).forEach(t => t.fn());
  arrEq(sb.store.getters['map/clocks'].map(c => c.vena_point_id), [5, 6], 'Hook.java does not touch clocks while running');

  console.log('[PASS] Test 7 (Hook.java JS): Late-inject redraw, reversible restore, safety floor & running lock all verified!');
}

console.log('\nALL 7 TEST SUITES PASSED SUCCESSFULLY!');

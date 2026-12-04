// ==UserScript==
// @name         乐跑点位过滤
// @namespace    runfilter.web
// @version      2.0.0
// @description  在校园乐跑网页版里勾掉扫不上脸的摄像头点位，避免打卡一直识别失败（精准过滤、可逆热恢复、实时防呆）
// @author       BigRibosomal
// @match        https://webvpn.neu.edu.cn/https/*/bdlp_h5_fitness_test/*
// @match        https://webvpn.neu.edu.cn/*
// @match        https://tybzhtypt.neu.edu.cn/bdlp_h5_fitness_test/*
// @homepageURL  https://github.com/BigRibosomal/NEU_RunFilter
// @supportURL   https://github.com/BigRibosomal/NEU_RunFilter/issues
// @updateURL    https://raw.githubusercontent.com/BigRibosomal/NEU_RunFilter/main/userscript/RunFilter.user.js
// @downloadURL  https://raw.githubusercontent.com/BigRibosomal/NEU_RunFilter/main/userscript/RunFilter.user.js
// @run-at       document-start
// @grant        none
// @noframes
// ==/UserScript==
//
// v2.0.0 根治升级要点（P0 + P1）：
//   [P0-1] 精准只过滤候选池 config.run_line_info.point_list，绝不误删已分配任务单 clocks / allClocks；
//          跑步准备页（btnState === '1'）修改后自动 dispatch('map/setClocks') 补抽满有效点位；
//          跑步进行中（getters['map/isStart'] === true）自动锁定面板，防止中途误改。
//   [P0-2] 保留完整原始点位快照（内存 + localStorage['runfilter.rawMap']），
//          取消勾选 / 清空 / 暂停均从原始快照 0ms 可逆还原，不再“删掉捡不回来”。
//   [P1-4] 读取 H5 真实的 getters['map/pointNum']、pointMaxDistance2、calcDis 与点位 type（必经点），
//          并在各已知跑区强制至少保留 2 个点位，防呆拦截避免触发“当前不在跑区范围内”。
//   [P1-5] 修复 RF.dump() Vuex 路径错误（store.state.map.mapInfo），补全诊断字段。
//   [P1-6] 按 Hash 路由自动显隐悬浮球（仅在 #/pages/run/index 与 #/pages_run/runing 显示），
//          取消 60 秒暴力组件树轮询，改为事件驱动。

(function () {
  'use strict';
  if (window.__RF_BOOT__) return;
  window.__RF_BOOT__ = 1;

  // 只在乐跑页生效（@match 放宽到整个 webvpn 域名，这里做精确收口）
  var HERE = String(location.href);
  var IS_TEST = HERE.indexOf('127.0.0.1') >= 0 || HERE.indexOf('localhost') >= 0;
  if (!IS_TEST && HERE.indexOf('bdlp_h5_fitness_test') < 0 && HERE.indexOf('tybzhtypt') < 0) return;

  var src = '(' + pageMain.toString() + ')();';

  function injected() {
    return document.documentElement &&
      document.documentElement.getAttribute('data-rf') === 'on';
  }

  function run() {
    if (injected()) return true;
    // 1) 常规做法：塞 <script>，在页面上下文执行
    try {
      var s = document.createElement('script');
      s.textContent = src;
      (document.head || document.documentElement).appendChild(s);
      s.parentNode && s.parentNode.removeChild(s);
    } catch (e) { }
    if (injected()) return true;
    // 2) CSP 拦了内联脚本时，直接在当前环境跑（@grant none 时本来就是页面上下文）
    try { window.eval(src); } catch (e) { }
    if (injected()) return true;
    try { (0, eval)(src); } catch (e) { }
    return injected();
  }

  if (!run()) {
    document.addEventListener('DOMContentLoaded', function () { run(); }, { once: true });
    var n = 0, iv = setInterval(function () { if (run() || ++n > 40) clearInterval(iv); }, 250);
  }

  // ======================= 页面上下文 =======================
  function pageMain() {
    if (window.__RF_ON__) return;
    window.__RF_ON__ = 1;
    try { document.documentElement.setAttribute('data-rf', 'on'); } catch (e) { }

    /*==CORE-START==*/
    var G = window;
    var HERE_PAGE = String(location.href);
    var IS_TEST_PAGE = HERE_PAGE.indexOf('127.0.0.1') >= 0 || HERE_PAGE.indexOf('localhost') >= 0;

    // 已知点位与跑区分组（用于 UI 展示与离场时的按区防呆校验）
    var ZONES = [
      {
        name: '浑南校区田径场',
        shortName: '浑南',
        points: [
          ['4', '浑南·南'], ['5', '浑南·东'], ['6', '浑南·北'], ['7', '浑南·东北']
        ]
      },
      {
        name: '南湖校区五四体育场',
        shortName: '南湖五四',
        points: [
          ['1', '南湖五四·西'], ['2', '南湖五四·东南'], ['3', '南湖五四·东北'], ['8', '南湖五四·东']
        ]
      },
      {
        name: '南湖校区五五体育场',
        shortName: '南湖五五',
        points: [
          ['9', '南湖五五·北'], ['10', '南湖五五·东北'], ['11', '南湖五五·东南'], ['12', '南湖五五·南']
        ]
      }
    ];

    var NAMES = {};
    var KNOWN = [];
    var ID_TO_ZONE = {};
    (function initKnown() {
      for (var z = 0; z < ZONES.length; z++) {
        var zg = ZONES[z];
        for (var p = 0; p < zg.points.length; p++) {
          var item = zg.points[p];
          NAMES[item[0]] = item[1];
          KNOWN.push(item);
          ID_TO_ZONE[item[0]] = zg.name;
        }
      }
    })();

    // 明确跳过非候选池字段，绝不误伤任务单 clocks / allClocks / 历史记录 / 轨迹
    var SKIP_KEYS = {
      '__ob__': 1, 'clocks': 1, 'allClocks': 1, 'passClocks': 1,
      'markers': 1, 'records': 1, 'record': 1, 'points': 1,
      'fullPoints': 1, 'calcFullPoints': 1, 'file': 1, 'polyline': 1,
      'polygons': 1, 'log_data': 1
    };

    var RF = G.RF = {
      VERSION: '2.0.0',
      LS_EX: 'runfilter.exclude',
      LS_OFF: 'runfilter.off',
      LS_RAW: 'runfilter.rawMap',
      DEFAULT_MIN_KEEP: 2,  // 默认每跑区至少保留 2 个点位（与 H5 pointNum 联动，取 max(2, pointNum)）
      MAX_DEPTH: 6,
      EX: [],               // 要排除的 vena_point_id（正整数字符串）
      off: false,           // kill-switch
      storageError: '',
      warnMsg: '',          // 最近一次防呆提示
      seen: {},             // vena -> {addr, jw, type, id}
      rawMap: {},           // zoneKey -> 服务端原始完整 point_list 深拷贝
      activeZoneKey: '',    // 当前活跃跑区键（run_zone_id 或 run_zone_name）
      zone: '',             // 当前跑区名
      calls: [],            // 最近生效记录
      removed: [],          // 最近一次被排除的 vena
      stats: { cut: 0, blocked: 0, restored: 0, redrawn: 0, at: '', src: '' },
      _internalCommit: false
    };

    function cloneObj(o) {
      if (o === null || o === undefined || typeof o !== 'object') return o;
      try {
        var jp = RF._JP || JSON.parse;
        return jp(JSON.stringify(o));
      } catch (e) {
        if (Object.prototype.toString.call(o) === '[object Array]') {
          var a = [];
          for (var i = 0; i < o.length; i++) a.push(cloneObj(o[i]));
          return a;
        }
        var c = {};
        for (var k in o) {
          if (k === '__ob__' || !Object.prototype.hasOwnProperty.call(o, k)) continue;
          try { c[k] = cloneObj(o[k]); } catch (err) { }
        }
        return c;
      }
    }

    function normalizeId(v) {
      if (v === undefined || v === null || v === '') return '';
      var s = String(v).replace(/^\s+|\s+$/g, '');
      if (!/^\d+$/.test(s)) return '';
      var n = parseInt(s, 10);
      return n > 0 ? String(n) : '';
    }

    function hasVenaPoint(arr) {
      if (!arr || Object.prototype.toString.call(arr) !== '[object Array]' || !arr.length) return false;
      for (var i = 0; i < arr.length; i++) {
        var it = arr[i];
        if (it && typeof it === 'object' && normalizeId(it.vena_point_id)) return true;
      }
      return false;
    }

    // ---------- 配置：字符串 → 干净的正整数 id 数组（"0" / 空 → []） ----------
    RF.sanitize = function (raw) {
      if (raw === null || raw === undefined) return [];
      var out = [], parts = String(raw).split(',');
      for (var i = 0; i < parts.length; i++) {
        var s = parts[i].replace(/^\s+|\s+$/g, '');
        if (!s) continue;
        if (!/^\d+$/.test(s)) continue;      // 非纯数字丢弃
        var n = parseInt(s, 10);
        if (n === 0) return [];               // "0" = 明确不排除任何点位
        var key = String(n);                  // 归一化，"04" → "4"
        if (out.indexOf(key) < 0) out.push(key);
      }
      return out;
    };

    RF.loadRawMap = function () {
      try {
        var raw = localStorage.getItem(RF.LS_RAW);
        if (!raw) return RF.rawMap;
        var jp = RF._JP || JSON.parse;
        var parsed = jp(raw);
        if (parsed && typeof parsed === 'object') {
          for (var k in parsed) {
            if (Object.prototype.hasOwnProperty.call(parsed, k) && hasVenaPoint(parsed[k])) {
              RF.rawMap[k] = parsed[k];
              for (var i = 0; i < parsed[k].length; i++) RF.record(parsed[k][i]);
            }
          }
        }
      } catch (e) { }
      return RF.rawMap;
    };

    RF.saveRawMap = function () {
      try {
        localStorage.setItem(RF.LS_RAW, JSON.stringify(RF.rawMap));
      } catch (e) { }
    };

    RF.loadEx = function () {
      try {
        var raw = localStorage.getItem(RF.LS_EX);
        RF.off = localStorage.getItem(RF.LS_OFF) === '1';
        RF.EX = RF.off ? [] : RF.sanitize(raw);
        RF.storageError = '';
      } catch (e) {
        RF.off = true;
        RF.EX = [];
        RF.storageError = '无法读取浏览器存储，脚本已暂停。';
      }
      return RF.EX;
    };

    // 空列表写 "0"：明确表示不排除，而不是"读不到配置"
    RF.saveEx = function (list) {
      var next = RF.sanitize((list || []).join(','));
      try {
        localStorage.setItem(RF.LS_EX, next.length ? next.join(',') : '0');
      } catch (e) {
        RF.storageError = '无法写入浏览器存储，设置未保存。';
        return null;
      }
      RF.EX = next;
      RF.storageError = '';
      return RF.EX;
    };

    RF.setOff = function (v) {
      if (v) {
        RF.off = true;
        RF.EX = [];
      }
      try {
        localStorage.setItem(RF.LS_OFF, v ? '1' : '0');
      } catch (e) {
        RF.storageError = v ? '已暂停本页，但无法保存暂停设置。' : '无法保存恢复设置，脚本仍暂停。';
        return null;
      }
      RF.off = !!v;
      RF.storageError = '';
      return RF.off;
    };

    RF.isBadId = function (venaId, exList) {
      var key = normalizeId(venaId);
      if (!key) return false;
      var list = exList || RF.EX;
      return list.indexOf(key) >= 0;
    };

    RF.isBad = function (it, exList) {
      if (!it || typeof it !== 'object') return false;
      return RF.isBadId(it.vena_point_id, exList);
    };

    RF.record = function (o) {
      if (!o || typeof o !== 'object') return;
      var key = normalizeId(o.vena_point_id);
      if (!key) return;
      var prev = RF.seen[key] || {};
      var addr = o.address || o.name || o.point_name || prev.addr || '';
      var jw = o.jingwei || prev.jw || '';
      var type = o.type != null ? Number(o.type) : prev.type;
      var pid = o.id != null ? o.id : prev.id;
      RF.seen[key] = { addr: addr, jw: jw, type: type, id: pid };
    };

    // ---------- Vuex 安全访问器（修复真实命名空间 store.state.map.mapInfo） ----------
    RF.getStore = function () {
      try {
        var app = G.getApp && G.getApp();
        var vm = app && app.$vm;
        return (vm && vm.$store) || null;
      } catch (e) { return null; }
    };

    RF.getMapInfo = function (store) {
      var s = store || RF.getStore();
      if (!s || !s.state) return null;
      if (s.state.map && s.state.map.mapInfo) return s.state.map.mapInfo;
      if (s.state.mapInfo) return s.state.mapInfo; // 兼容兜底
      return null;
    };

    RF.getGetter = function (key, store) {
      var s = store || RF.getStore();
      if (!s || !s.getters) return undefined;
      try {
        if (Object.prototype.hasOwnProperty.call(s.getters, 'map/' + key)) return s.getters['map/' + key];
        if (Object.prototype.hasOwnProperty.call(s.getters, key)) return s.getters[key];
      } catch (e) { }
      return undefined;
    };

    RF.isRunning = function (store) {
      var s = store || RF.getStore();
      var isStart = RF.getGetter('isStart', s);
      if (typeof isStart === 'boolean') return isStart;
      var mi = RF.getMapInfo(s);
      if (mi && mi.btnState !== undefined) return Number(mi.btnState) > 1;
      return false;
    };

    RF.getBtnState = function (store) {
      var s = store || RF.getStore();
      var bs = RF.getGetter('btnState', s);
      if (bs !== undefined && bs !== null) return String(bs);
      var mi = RF.getMapInfo(s);
      return mi && mi.btnState !== undefined ? String(mi.btnState) : '0';
    };

    // 动态读取本次跑步最少保留点数：优先取 H5 真实的 getters['map/pointNum']，并与 2 取较大值
    RF.getRequiredPointNum = function (store) {
      var s = store || RF.getStore();
      var gNum = Number(RF.getGetter('pointNum', s));
      var mi = RF.getMapInfo(s);
      var cfg = (mi && mi.config) || {};
      var cfgNum = Number(cfg.point_num) || Number((cfg.run_line_info || {}).point_num) || 0;
      var n = gNum > 0 ? gNum : cfgNum;
      return Math.max(RF.DEFAULT_MIN_KEEP, n || 0);
    };

    RF.inferZoneKey = function (cfg, list) {
      if (cfg && typeof cfg === 'object') {
        if (cfg.run_zone_id !== undefined && cfg.run_zone_id !== null && String(cfg.run_zone_id) !== '') {
          return 'id:' + String(cfg.run_zone_id);
        }
        if (cfg.run_zone_name) return 'name:' + String(cfg.run_zone_name);
      }
      if (list && list.length) {
        for (var i = 0; i < list.length; i++) {
          var id = normalizeId(list[i] && list[i].vena_point_id);
          if (id && ID_TO_ZONE[id]) return 'name:' + ID_TO_ZONE[id];
        }
      }
      return RF.activeZoneKey || 'default';
    };

    // 合并/更新原始完整点位快照：
    //   isAuthoritative=true（来自服务端新接口）：以服务端下发为准覆盖，保留完整原始列表
    //   isAuthoritative=false（来自缓存或 Vuex）：按 vena_point_id 合并，绝不用删残的缓存覆盖完整快照
    RF.captureRawList = function (zoneKey, list, isAuthoritative) {
      if (!hasVenaPoint(list)) return null;
      var cloned = [];
      for (var i = 0; i < list.length; i++) {
        var it = list[i];
        if (!it || typeof it !== 'object') continue;
        RF.record(it);
        cloned.push(cloneObj(it));
      }
      if (!cloned.length) return null;

      var existing = RF.rawMap[zoneKey];
      if (isAuthoritative || !existing || !existing.length) {
        RF.rawMap[zoneKey] = cloned;
      } else {
        // 以 existing 为基础补齐可能缺失的新点位并更新已有字段，保持顺序
        var byId = {};
        for (var j = 0; j < cloned.length; j++) {
          var k1 = normalizeId(cloned[j].vena_point_id);
          if (k1) byId[k1] = cloned[j];
        }
        var merged = [];
        var used = {};
        for (var m = 0; m < existing.length; m++) {
          var k2 = normalizeId(existing[m].vena_point_id);
          if (k2 && byId[k2]) {
            merged.push(byId[k2]);
            used[k2] = 1;
          } else {
            merged.push(cloneObj(existing[m]));
            if (k2) used[k2] = 1;
          }
        }
        for (var q = 0; q < cloned.length; q++) {
          var k3 = normalizeId(cloned[q].vena_point_id);
          if (!k3 || !used[k3]) merged.push(cloned[q]);
        }
        RF.rawMap[zoneKey] = merged;
      }
      RF.activeZoneKey = zoneKey;
      RF.saveRawMap();
      return RF.rawMap[zoneKey];
    };

    RF.getActiveRawList = function (store) {
      var s = store || RF.getStore();
      var mi = RF.getMapInfo(s);
      var cfg = (mi && mi.config) || {};
      var curList = (cfg.run_line_info && cfg.run_line_info.point_list) || null;
      var zk = RF.inferZoneKey(cfg, curList);
      if (cfg.run_zone_name) RF.zone = String(cfg.run_zone_name);
      if (curList && hasVenaPoint(curList)) {
        return RF.captureRawList(zk, curList, false);
      }
      if (RF.rawMap[zk] && RF.rawMap[zk].length) return RF.rawMap[zk];
      if (RF.activeZoneKey && RF.rawMap[RF.activeZoneKey]) return RF.rawMap[RF.activeZoneKey];
      return [];
    };

    // 计算两点球面距离（米），与 H5 calcDistance 语义一致，用于距离防呆
    function haversineMeters(lat1, lng1, lat2, lng2) {
      var a1 = Number(lat1), o1 = Number(lng1), a2 = Number(lat2), o2 = Number(lng2);
      if (!a1 || !o1 || !a2 || !o2 || isNaN(a1) || isNaN(o1) || isNaN(a2) || isNaN(o2)) return NaN;
      var R = 6378137;
      var rad = Math.PI / 180;
      var dLat = (a2 - a1) * rad;
      var dLng = (o2 - o1) * rad;
      var s1 = Math.sin(dLat / 2);
      var s2 = Math.sin(dLng / 2);
      var h = s1 * s1 + Math.cos(a1 * rad) * Math.cos(a2 * rad) * s2 * s2;
      return 2 * R * Math.atan2(Math.sqrt(h), Math.sqrt(Math.max(0, 1 - h)));
    }

    RF.getPointDistance = function (pointObj, store) {
      if (!pointObj) return NaN;
      var s = store || RF.getStore();
      var pid = normalizeId(pointObj.vena_point_id);
      // 优先读 H5 getter 已算好的 calcDis
      var liveList = RF.getGetter('pointList', s);
      if (liveList && liveList.length) {
        for (var i = 0; i < liveList.length; i++) {
          if (normalizeId(liveList[i].vena_point_id) === pid && liveList[i].calcDis !== undefined && !isNaN(Number(liveList[i].calcDis))) {
            return Number(liveList[i].calcDis);
          }
        }
      }
      // 备选：用当前定位与 jingwei 估算距离（H5 格式 jingwei = "latitude,longitude"）
      var mi = RF.getMapInfo(s);
      if (mi && mi.latitude && mi.longitude && pointObj.jingwei) {
        var parts = String(pointObj.jingwei).split(',');
        if (parts.length >= 2) {
          return haversineMeters(mi.latitude, mi.longitude, parts[0], parts[1]);
        }
      }
      return NaN;
    };

    // ---------- P1-4 真实防呆校验：跑区最少点数 + 距离范围（pointMaxDistance2） ----------
    RF.checkGuard = function (candidateEx, store) {
      var ex = RF.sanitize((candidateEx || []).join(','));
      var s = store || RF.getStore();
      var need = RF.getRequiredPointNum(s);

      // 1) 活跃跑区实时校验（真实 point_list + pointNum + pointMaxDistance2）
      var rawList = RF.getActiveRawList(s);
      if (rawList && rawList.length >= need) {
        var rem = [];
        for (var i = 0; i < rawList.length; i++) {
          if (!RF.isBad(rawList[i], ex)) rem.push(rawList[i]);
        }
        if (rem.length < need) {
          return {
            ok: false,
            reason: '当前跑区至少需保留 ' + need + ' 个点位，无法继续排除（否则会判“不在跑区范围内”）。'
          };
        }

        // 若有定位与 pointMaxDistance2，额外校验 isInLimitZone 所需的有效距离内点数
        var maxDis2 = Number(RF.getGetter('pointMaxDistance2', s));
        var mi = RF.getMapInfo(s);
        var hasPos = mi && Number(mi.latitude) && Number(mi.longitude);
        if (maxDis2 > 0 && hasPos) {
          var rawInRange = 0, remInRange = 0;
          for (var j = 0; j < rawList.length; j++) {
            var d0 = RF.getPointDistance(rawList[j], s);
            if (!isNaN(d0) && d0 <= maxDis2) {
              rawInRange++;
              if (!RF.isBad(rawList[j], ex)) remInRange++;
            }
          }
          if (rawInRange >= need && remInRange < need) {
            return {
              ok: false,
              reason: '排除后距离范围内（≤' + Math.round(maxDis2) + 'm）仅剩 ' + remInRange +
                ' 个点，低于所需的 ' + need + ' 个，无法正常开跑。'
            };
          }
        }
      }

      // 2) 已知 3 大跑区静态兜底校验（未进跑区或预配置其他跑区时同样防止勾超）
      for (var z = 0; z < ZONES.length; z++) {
        var zg = ZONES[z];
        var minZoneKeep = Math.min(RF.DEFAULT_MIN_KEEP, zg.points.length);
        var left = 0;
        for (var p = 0; p < zg.points.length; p++) {
          if (ex.indexOf(zg.points[p][0]) < 0) left++;
        }
        if (left < minZoneKeep) {
          return {
            ok: false,
            reason: zg.shortName + '至少需保留 ' + minZoneKeep + ' 个点位，无法继续排除。'
          };
        }
      }

      return { ok: true, reason: '' };
    };

    // ---------- 核心精准过滤：基于原始快照计算新 point_list（带防跌破底线保护） ----------
    RF.buildFilteredList = function (rawList, exList, store, minHint) {
      if (!rawList || !rawList.length) return { list: [], cutIds: [], blocked: false };
      var ex = RF.off ? [] : (exList || RF.EX);
      if (!ex.length) {
        var full = [];
        for (var a = 0; a < rawList.length; a++) full.push(cloneObj(rawList[a]));
        return { list: full, cutIds: [], blocked: false };
      }

      var kept = [], cutIds = [];
      for (var i = 0; i < rawList.length; i++) {
        var item = rawList[i];
        if (RF.isBad(item, ex)) {
          cutIds.push(normalizeId(item.vena_point_id));
        } else {
          kept.push(cloneObj(item));
        }
      }

      var need = Math.max(RF.getRequiredPointNum(store), Number(minHint) || 0);
      if (cutIds.length > 0 && rawList.length >= need && kept.length < need) {
        // 防呆兜底：旧配置或外部写入导致跌破下限时，整组回退保留，防止无法开跑
        RF.stats.blocked += cutIds.length;
        RF.warnMsg = '检测到配置会导致可用点位少于 ' + need + ' 个，已自动保护回退。';
        var safeFull = [];
        for (var b = 0; b < rawList.length; b++) safeFull.push(cloneObj(rawList[b]));
        return { list: safeFull, cutIds: [], blocked: true };
      }

      return { list: kept, cutIds: cutIds, blocked: false };
    };

    // ---------- P0-1 精准遍历：只定位 run_line_info.point_list，绝不碰 clocks / allClocks ----------
    function isCachedMapInfoRoot(obj) {
      if (!obj || typeof obj !== 'object') return false;
      return (obj.btnState !== undefined || obj.clocks !== undefined || obj.allClocks !== undefined);
    }

    RF.patchConfigTree = function (rootObj, srcTag, isAuthoritative) {
      if (!rootObj || typeof rootObj !== 'object') return rootObj;
      var rootIsCached = isCachedMapInfoRoot(rootObj);
      var frozenByActiveRun = rootIsCached && Number(rootObj.btnState) > 1;
      var auth = isAuthoritative && !rootIsCached;
      var touched = 0;
      var cutIds = [];

      function walk(o, d, parentCfg) {
        if (!o || typeof o !== 'object' || d > RF.MAX_DEPTH) return;
        if (Object.prototype.toString.call(o) === '[object Array]') {
          // 数组只往下探对象（不直接 splice 未知数组，避免误伤 clocks / allClocks / records）
          for (var i = 0; i < o.length; i++) {
            if (o[i] && typeof o[i] === 'object') walk(o[i], d + 1, parentCfg);
          }
          return;
        }

        // 精准命中：run_line_info.point_list
        if (o.run_line_info && typeof o.run_line_info === 'object' &&
          Object.prototype.toString.call(o.run_line_info.point_list) === '[object Array]' &&
          hasVenaPoint(o.run_line_info.point_list)) {
          if (o.run_zone_name) RF.zone = String(o.run_zone_name);
          var zk = RF.inferZoneKey(o, o.run_line_info.point_list);
          var rawList = RF.captureRawList(zk, o.run_line_info.point_list, auth);
          if (!frozenByActiveRun && rawList && rawList.length) {
            var hint = Number(o.point_num) || Number(o.run_line_info.point_num) || 0;
            var res = RF.buildFilteredList(rawList, RF.EX, null, hint);
            o.run_line_info.point_list = res.list;
            if (res.cutIds.length) {
              touched += res.cutIds.length;
              cutIds = cutIds.concat(res.cutIds);
            }
          }
          return;
        }

        // 兼容直接传入 run_line_info 对象本身（无外层 config 包裹）
        if (o.point_list && Object.prototype.toString.call(o.point_list) === '[object Array]' &&
          hasVenaPoint(o.point_list) &&
          (o.point_max_distance1 !== undefined || o.point_max_distance2 !== undefined || o.log_max_distance !== undefined)) {
          var zk2 = RF.inferZoneKey(parentCfg, o.point_list);
          var raw2 = RF.captureRawList(zk2, o.point_list, auth);
          if (!frozenByActiveRun && raw2 && raw2.length) {
            var hint2 = Number(o.point_num) || (parentCfg && Number(parentCfg.point_num)) || 0;
            var res2 = RF.buildFilteredList(raw2, RF.EX, null, hint2);
            o.point_list = res2.list;
            if (res2.cutIds.length) {
              touched += res2.cutIds.length;
              cutIds = cutIds.concat(res2.cutIds);
            }
          }
          return;
        }

        for (var k in o) {
          if (!Object.prototype.hasOwnProperty.call(o, k)) continue;
          if (SKIP_KEYS[k]) continue;
          var v;
          try { v = o[k]; } catch (e) { continue; }
          if (v && typeof v === 'object') {
            walk(v, d + 1, o.run_zone_id !== undefined || o.run_zone_name ? o : parentCfg);
          } else if (typeof v === 'string' && v.length > 40 && v.indexOf('vena_point_id') >= 0 && v.indexOf('run_line_info') >= 0) {
            // uni.setStorageSync 嵌套字符串格式：{"type":"string","data":"{...}"}
            try {
              var jp = RF._JP || JSON.parse;
              var sub = jp(v);
              var prevAuth = auth;
              var prevFrozen = frozenByActiveRun;
              if (isCachedMapInfoRoot(sub)) {
                auth = false;
                if (Number(sub.btnState) > 1) frozenByActiveRun = true;
              }
              walk(sub, d + 1, parentCfg);
              auth = prevAuth;
              frozenByActiveRun = prevFrozen;
              o[k] = JSON.stringify(sub);
            } catch (e) { }
          }
        }
      }

      try { walk(rootObj, 0, null); } catch (e) { }

      if (touched > 0) {
        RF.removed = cutIds.slice();
        RF.stats.cut += touched;
        RF.stats.at = new Date().toTimeString().slice(0, 8);
        RF.stats.src = srcTag || RF.stats.src || 'config';
        RF.calls.unshift({ t: RF.stats.at, src: RF.stats.src, cut: touched });
        RF.calls = RF.calls.slice(0, 8);
        try { render(); } catch (e) { }
      }
      return rootObj;
    };

    // 兼容别名：测试或外部调用
    RF.patch = function (o, srcTag) {
      return RF.patchConfigTree(o, srcTag, false);
    };

    // ---------- 判断当前路由（P1-6） ----------
    RF.getRoutePath = function () {
      var h = String(location.hash || '');
      if (h.indexOf('#') === 0) h = h.slice(1);
      var q = h.indexOf('?');
      if (q >= 0) h = h.slice(0, q);
      return h || '/';
    };

    RF.isRunRoute = function () {
      if (IS_TEST_PAGE) return true;
      var p = RF.getRoutePath();
      return p === '/pages/run/index' || p === '/pages_run/runing';
    };

    RF.isPrepRoute = function () {
      return RF.getRoutePath() === '/pages_run/runing';
    };

    // ---------- 同步 Vuex store 与 localStorage（支持可逆热还原 + 准备页自动重抽 clocks） ----------
    RF.syncStorage = function () {
      try {
        var jp = RF._JP || JSON.parse;
        for (var i = 0; i < localStorage.length; i++) {
          var k = localStorage.key(i), raw;
          if (!k || k === RF.LS_EX || k === RF.LS_OFF || k === RF.LS_RAW) continue;
          try { raw = localStorage.getItem(k); } catch (e) { continue; }
          if (!raw || raw.indexOf('run_line_info') < 0) continue;
          var parsed;
          try { parsed = jp(raw); } catch (e) { continue; }
          var beforeStr = JSON.stringify(parsed);
          RF.patchConfigTree(parsed, 'storage', false);
          var afterStr = JSON.stringify(parsed);
          if (afterStr !== beforeStr) {
            try { localStorage.setItem(k, afterStr); } catch (e) { }
          }
        }
      } catch (e) { }
    };

    function clocksNeedRedraw(store) {
      if (RF.isRunning(store)) return false;
      if (RF.getGetter('isFreeType', store)) return false;
      var clocks = RF.getGetter('clocks', store);
      if (!clocks || !clocks.length) return false;
      var need = Number(RF.getGetter('pointNum', store)) || 0;
      if (need > 0 && clocks.length < need) return true;
      for (var i = 0; i < clocks.length; i++) {
        if (RF.isBad(clocks[i])) return true;
      }
      return false;
    }

    RF.syncStore = function (forceRedrawIfPrep) {
      var s = RF.getStore();
      if (!s) return false;
      if (RF.isRunning(s)) return false; // 跑步进行中严禁修改

      var mi = RF.getMapInfo(s);
      if (!mi || !mi.config || !mi.config.run_line_info) return false;
      var cfg = mi.config;
      var rli = cfg.run_line_info;
      if (!rli.point_list || Object.prototype.toString.call(rli.point_list) !== '[object Array]') return false;

      if (cfg.run_zone_name) RF.zone = String(cfg.run_zone_name);
      var zk = RF.inferZoneKey(cfg, rli.point_list);
      var rawList = RF.captureRawList(zk, rli.point_list, false);
      if (!rawList || !rawList.length) return false;

      var prevLen = rli.point_list.length;
      var res = RF.buildFilteredList(rawList, RF.EX, s);

      // 仅当 point_list 实际发生变化时才提交 Vuex mutation，避免无效重复写入 localStorage
      var changed = res.list.length !== prevLen;
      if (!changed) {
        for (var ci = 0; ci < prevLen; ci++) {
          if (normalizeId(rli.point_list[ci] && rli.point_list[ci].vena_point_id) !==
            normalizeId(res.list[ci] && res.list[ci].vena_point_id)) {
            changed = true;
            break;
          }
        }
      }

      if (changed) {
        var nextRli = {};
        for (var k1 in rli) {
          if (Object.prototype.hasOwnProperty.call(rli, k1)) nextRli[k1] = rli[k1];
        }
        nextRli.point_list = res.list;

        var nextCfg = {};
        for (var k2 in cfg) {
          if (Object.prototype.hasOwnProperty.call(cfg, k2)) nextCfg[k2] = cfg[k2];
        }
        nextCfg.run_line_info = nextRli;

        RF._internalCommit = true;
        try {
          if (typeof s.commit === 'function') {
            s.commit('map/setInfo', { config: nextCfg });
          } else {
            rli.point_list.splice.apply(rli.point_list, [0, rli.point_list.length].concat(res.list));
          }
        } catch (e) {
          try {
            rli.point_list.splice.apply(rli.point_list, [0, rli.point_list.length].concat(res.list));
          } catch (e2) { }
        } finally {
          RF._internalCommit = false;
        }
      }

      RF.removed = res.cutIds.slice();
      var nowStr = new Date().toTimeString().slice(0, 8);
      if (changed && res.cutIds.length > 0) {
        RF.stats.cut += res.cutIds.length;
        RF.stats.at = nowStr;
        RF.stats.src = 'store';
        RF.calls.unshift({ t: nowStr, src: 'store', cut: res.cutIds.length });
        RF.calls = RF.calls.slice(0, 8);
      } else if (changed && res.list.length > prevLen) {
        RF.stats.restored += (res.list.length - prevLen);
        RF.stats.at = nowStr;
        RF.stats.src = 'restore';
        RF.calls.unshift({ t: nowStr, src: 'restore', cut: 0 });
        RF.calls = RF.calls.slice(0, 8);
      }

      // 若处于跑步准备页且未开跑：发现任务单含黑名单点 / 缺点数 / 用户主动修改 → 立刻重新抽点，不扣每日刷新次数
      var inPrep = RF.isPrepRoute() || RF.getBtnState(s) === '1';
      if (inPrep && !RF.isRunning(s) && !RF.getGetter('isFreeType', s)) {
        if (forceRedrawIfPrep || clocksNeedRedraw(s)) {
          try {
            if (typeof s.dispatch === 'function') {
              s.dispatch('map/setClocks');
              RF.stats.redrawn++;
            }
          } catch (e) { }
        }
      }
      return true;
    };

    RF.apply = function () {
      hookStore();
      var synced = RF.syncStore(true);
      if (!synced) RF.syncStorage();
      render();
    };
    /*==CORE-END==*/

    RF.loadRawMap();
    RF.loadEx();

    // ---------- ① 拦 JSON.parse（AES 接口解密后 + 本地缓存读回） ----------
    var lastUrl = '';
    (function hookParse() {
      if (window.__RF_PARSED) return;
      var JP = JSON.parse;
      if (!JP) return;
      var wrapped = function (text, reviver) {
        var r = JP.apply(this, arguments);
        if (reviver) return r;
        if (typeof text !== 'string') return r;
        if (text.indexOf('vena_point_id') < 0 || text.indexOf('run_line_info') < 0) return r;
        // 即使当前处于暂停/不排除，也采集原始完整快照，保证后续随时开启时底稿齐全
        RF.patchConfigTree(r, lastUrl || 'JSON.parse', true);
        return r;
      };
      try { JSON.parse = wrapped; window.__RF_PARSED = 1; } catch (e) { }
      RF._JP = JP;
    })();

    // ---------- 记录最近请求路径（仅诊断用，不改包） ----------
    (function hookNet() {
      try {
        var OP = XMLHttpRequest.prototype.open;
        XMLHttpRequest.prototype.open = function (m, u) {
          try { lastUrl = String(u).split('?')[0]; } catch (e) { }
          return OP.apply(this, arguments);
        };
      } catch (e) { }
      try {
        if (G.fetch) {
          var F = G.fetch;
          G.fetch = function (u) {
            try { lastUrl = String(u && u.url ? u.url : u).split('?')[0]; } catch (e) { }
            return F.apply(this, arguments);
          };
        }
      } catch (e) { }
    })();

    // ---------- ② 精准 Hook Vuex map/setInfo 与 map/setMapConfig ----------
    function hookStore() {
      try {
        var s = RF.getStore();
        if (!s || s.__rfHooked) return !!s;
        var oc = s.commit, od = s.dispatch;
        s.commit = function (type, payload) {
          try {
            if (!RF._internalCommit && type === 'map/setInfo' && payload && typeof payload === 'object' && payload.config) {
              RF.patchConfigTree(payload.config, 'map/setInfo', false);
            }
          } catch (e) { }
          var ret = oc.apply(this, arguments);
          // 监听跑步状态变化（开始/结束/抽点），及时刷新面板锁定态与实时点位显示
          if (type === 'map/setInfo' && payload && typeof payload === 'object' &&
            (payload.btnState !== undefined || payload.clocks !== undefined || payload.config !== undefined)) {
            setTimeout(function () { try { render(); } catch (e) { } }, 0);
          }
          return ret;
        };
        s.dispatch = function (type, payload) {
          try {
            if (type === 'map/setMapConfig' && payload && typeof payload === 'object') {
              RF.patchConfigTree(payload, 'map/setMapConfig', true);
            }
          } catch (e) { }
          return od.apply(this, arguments);
        };
        s.__rfHooked = 1;
        return true;
      } catch (e) { return false; }
    }

    // 启动先洗一次本地缓存（同时保留完整底稿）
    RF.syncStorage();

    // 轻量启动探测：只等待 Vuex store 就绪，挂载后立刻停止（彻底淘汰 60 秒暴力扫组件树）
    var bootTries = 0;
    var bootTimer = setInterval(function () {
      bootTries++;
      if (hookStore()) {
        clearInterval(bootTimer);
        RF.syncStore(false);
        updateRouteVisibility();
        render();
      } else if (bootTries >= 30) {
        clearInterval(bootTimer);
      }
    }, 500);

    // ---------- ③ P1-6 监听路由变化，只在跑步页显示悬浮钮 ----------
    function onRouteChange() {
      updateRouteVisibility();
      if (RF.isRunRoute()) {
        hookStore();
        if (!RF.isRunning()) RF.syncStore(false);
        render();
      }
    }

    try {
      window.addEventListener('hashchange', onRouteChange);
      window.addEventListener('popstate', onRouteChange);
      if (history && history.pushState) {
        var origPush = history.pushState;
        history.pushState = function () {
          var r = origPush.apply(this, arguments);
          setTimeout(onRouteChange, 30);
          return r;
        };
      }
      if (history && history.replaceState) {
        var origReplace = history.replaceState;
        history.replaceState = function () {
          var r = origReplace.apply(this, arguments);
          setTimeout(onRouteChange, 30);
          return r;
        };
      }
    } catch (e) { }

    // ---------- UI 面板（Shadow DOM 隔离） ----------
    var AREAS = [
      ['浑南', '浑南'],
      ['南湖五四', '南湖五四'], ['五四', '南湖五四'],
      ['南湖五五', '南湖五五'], ['五五', '南湖五五'],
      ['南湖', '南湖']
    ];
    var DIRS = ['东北', '东南', '西北', '西南', '东', '南', '西', '北', '中'];
    function shortName(id, addr, fallback) {
      if (NAMES[id]) return NAMES[id];
      var a = String(addr || '').replace(/\s+/g, '');
      if (!a) return fallback || '点位 ' + id;
      var area = '';
      for (var i = 0; i < AREAS.length; i++) {
        if (a.indexOf(AREAS[i][0]) >= 0) { area = AREAS[i][1]; break; }
      }
      var dir = '';
      for (var j = 0; j < DIRS.length; j++) {
        if (a.indexOf(DIRS[j]) >= 0) { dir = DIRS[j]; break; }
      }
      if (area && dir) return area + '·' + dir;
      return a;
    }

    var host = null, root = null, open = false;

    function updateRouteVisibility() {
      if (!host) return;
      var show = RF.isRunRoute();
      host.style.display = show ? 'block' : 'none';
      if (!show && open) {
        open = false;
        var p = root && root.querySelector('.pn');
        if (p) p.style.display = 'none';
      }
    }

    function css() {
      return '' +
        '*,*::before,*::after{box-sizing:border-box}' +
        ':host{all:initial}' +
        '.fab{position:fixed;right:10px;bottom:96px;width:48px;height:48px;border-radius:50%;border:0;' +
        'background:#1f2430;color:#e9edf5;font:600 11px/1.1 system-ui,-apple-system,"PingFang SC",sans-serif;' +
        'box-shadow:0 4px 14px rgba(0,0,0,.45);display:flex;flex-direction:column;align-items:center;justify-content:center;gap:2px;' +
        'pointer-events:auto;z-index:2147483647;isolation:isolate}' +
        '.fab b{font-size:13px;color:#2ee08a}' +
        '.fab.off b{color:#8b95a7}' +
        '.fab.lock b{color:#ffb454}' +
        '.pn{position:fixed;right:10px;bottom:154px;width:min(348px,calc(100vw - 20px));max-height:74vh;' +
        'display:flex;flex-direction:column;overflow:hidden;' +
        'background:#0f131a;color:#e9edf5;border:1px solid #2b3547;border-radius:14px;' +
        'box-shadow:0 12px 44px rgba(0,0,0,.72);font:13px/1.5 system-ui,-apple-system,"PingFang SC",sans-serif;' +
        'pointer-events:auto;z-index:2147483647;isolation:isolate}' +
        '.hd{flex:0 0 auto;display:flex;align-items:center;gap:8px;padding:10px 12px;border-bottom:1px solid #2b3547;' +
        'font-weight:600;background:#0f131a}' +
        '.hd span{flex:1}' +
        '.hd button{background:none;border:0;color:#8b95a7;font-size:22px;line-height:1;padding:0 4px}' +
        '.banner{flex:0 0 auto;padding:7px 12px;font-size:11.5px;line-height:1.45;background:#261c0f;color:#ffb454;border-bottom:1px solid #3c2d17}' +
        '.banner.err{background:#2a1418;color:#ff7b7b;border-bottom-color:#442026}' +
        '.bd{flex:1 1 auto;min-height:0;overflow-y:auto;-webkit-overflow-scrolling:touch;' +
        'padding:6px 12px 10px;background:#0f131a}' +
        '.zh{display:flex;align-items:center;justify-content:space-between;padding:8px 0 4px;margin-top:4px;' +
        'font-size:11.5px;font-weight:600;color:#8b95a7;border-bottom:1px solid #1d2532}' +
        '.zh.cur{color:#2ee08a}' +
        '.zh em{font-style:normal;font-weight:500;color:#6f7c91}' +
        '.zh.cur em{color:#8be8b9}' +
        '.row{display:flex;align-items:center;gap:9px;padding:7px 0;border-bottom:1px dashed #1d2532}' +
        '.row:last-child{border-bottom:0}' +
        '.row.dis{opacity:.5}' +
        '.row input{width:18px;height:18px;accent-color:#ff5d5d;flex:0 0 auto;margin:0}' +
        '.row .n{flex:1 1 auto;min-width:0;white-space:normal;word-break:keep-all;overflow-wrap:anywhere;font-size:13.5px;line-height:1.35}' +
        '.row .tag{flex:0 0 auto;font-size:10.5px;padding:1px 5px;border-radius:4px;background:#232c3d;color:#9eb0cc}' +
        '.row .tag.must{background:#342214;color:#ffb454}' +
        '.ft{flex:0 0 auto;padding:9px 12px 10px;border-top:1px solid #2b3547;color:#8b95a7;font-size:11.5px;' +
        'line-height:1.65;word-break:break-all;background:#0f131a}' +
        '.ft b{color:#2ee08a;font-weight:600}' +
        '.ft i{color:#ffb454;font-style:normal}' +
        '.tip{flex:0 0 auto;padding:8px 12px 11px;border-top:1px solid #1d2532;color:#6c778b;font-size:11px;line-height:1.6;' +
        'background:#0f131a;border-radius:0 0 14px 14px}' +
        '.tip a{color:#7aa2ff;text-decoration:none;margin-right:12px}';
    }

    var HTML_ESCAPES = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
    function escapeHtml(value) {
      return String(value).replace(/[&<>"']/g, function (character) { return HTML_ESCAPES[character]; });
    }

    function zoneMatchesCurrent(zoneName) {
      if (!RF.zone) return false;
      return RF.zone.indexOf(zoneName) >= 0 || zoneName.indexOf(RF.zone) >= 0 ||
        (zoneName.indexOf('浑南') >= 0 && RF.zone.indexOf('浑南') >= 0) ||
        (zoneName.indexOf('五四') >= 0 && RF.zone.indexOf('五四') >= 0) ||
        (zoneName.indexOf('五五') >= 0 && RF.zone.indexOf('五五') >= 0);
    }

    function rowsHtml() {
      var s = RF.getStore();
      var running = RF.isRunning(s);
      var globalDisabled = RF.off || running;
      var need = RF.getRequiredPointNum(s);
      var out = '', used = {};

      // 当前所在跑区排最前
      var orderedZones = ZONES.slice().sort(function (a, b) {
        var am = zoneMatchesCurrent(a.name) ? 0 : 1;
        var bm = zoneMatchesCurrent(b.name) ? 0 : 1;
        return am - bm;
      });

      for (var z = 0; z < orderedZones.length; z++) {
        var zg = orderedZones[z];
        var isCur = zoneMatchesCurrent(zg.name);
        var minKeep = isCur ? need : RF.DEFAULT_MIN_KEEP;
        var leftCount = 0;
        for (var c = 0; c < zg.points.length; c++) {
          if (RF.EX.indexOf(zg.points[c][0]) < 0) leftCount++;
        }
        var lockUnchecked = !globalDisabled && leftCount <= minKeep;

        out += '<div class="zh' + (isCur ? ' cur' : '') + '"><span>' + escapeHtml(zg.name) +
          (isCur ? ' · 当前' : '') + '</span><em>可用 ' + leftCount + '/' + zg.points.length +
          '（下限 ' + minKeep + '）</em></div>';

        for (var i = 0; i < zg.points.length; i++) {
          var id = zg.points[i][0];
          used[id] = 1;
          var checked = RF.EX.indexOf(id) >= 0;
          var info = RF.seen[id];
          var label = shortName(id, info && info.addr);
          var dis = globalDisabled || (!checked && lockUnchecked);
          var distTag = '';
          if (isCur && info && info.jw) {
            var dVal = RF.getPointDistance({ vena_point_id: id, jingwei: info.jw }, s);
            if (!isNaN(dVal)) distTag = '<span class="tag">' + Math.round(dVal) + 'm</span>';
          }
          var mustTag = info && info.type === 1 ? '<span class="tag must">必经</span>' : '';
          out += '<label class="row' + (dis ? ' dis' : '') + '"><input type="checkbox" data-vena="' +
            escapeHtml(id) + '"' + (checked ? ' checked' : '') + (dis ? ' disabled' : '') + '>' +
            '<span class="n">' + escapeHtml(label) + '</span>' + mustTag + distTag + '</label>';
        }
      }

      // 动态发现的未知点位
      var extra = [];
      Object.keys(RF.seen).forEach(function (id) {
        if (!used[id] && normalizeId(id)) extra.push(id);
      });
      if (extra.length) {
        out += '<div class="zh"><span>新发现点位</span><em>' + extra.length + ' 个</em></div>';
        for (var e = 0; e < extra.length; e++) {
          var eid = extra[e];
          var es = RF.seen[eid];
          var eChecked = RF.EX.indexOf(eid) >= 0;
          out += '<label class="row' + (globalDisabled ? ' dis' : '') + '"><input type="checkbox" data-vena="' +
            escapeHtml(eid) + '"' + (eChecked ? ' checked' : '') + (globalDisabled ? ' disabled' : '') + '>' +
            '<span class="n">' + escapeHtml(shortName(eid, es && es.addr)) + '</span></label>';
        }
      }
      return out;
    }

    function bannerHtml() {
      var s = RF.getStore();
      if (RF.storageError) return '<div class="banner err">' + escapeHtml(RF.storageError) + '</div>';
      if (RF.isRunning(s)) return '<div class="banner">跑步进行中已自动锁定，结束跑步后可修改</div>';
      if (RF.warnMsg) return '<div class="banner err">' + escapeHtml(RF.warnMsg) + '</div>';
      if (RF.off) return '<div class="banner">已暂停过滤（已还原全部点位），点击下方“暂停/恢复”重新开启</div>';
      return '';
    }

    function footHtml() {
      var s = RF.getStore();
      var names = RF.EX.map(function (id) {
        var point = RF.seen[id];
        return shortName(id, point && point.addr, '点位 ' + id);
      });
      var out = '当前排除：<b>' + (names.length ? escapeHtml(names.join('、')) : '无') + '</b>';

      // 展示实时生效点位池与已分配任务单
      var livePts = RF.getGetter('pointList', s);
      if (livePts && livePts.length) {
        var liveNames = livePts.map(function (p) {
          var id = normalizeId(p.vena_point_id);
          return id ? shortName(id, p.address) : (p.address || '?');
        });
        out += '<br>当前候选池（' + livePts.length + '）：' + escapeHtml(liveNames.join('、'));
      }
      var clocks = RF.getGetter('clocks', s);
      if (clocks && clocks.length) {
        var clockNames = clocks.map(function (c) {
          var id = normalizeId(c.vena_point_id);
          return (id ? shortName(id, c.address) : (c.address || '?')) + (c.pass ? '✓' : '');
        });
        out += '<br>本次已分配（' + clocks.length + '）：<b>' + escapeHtml(clockNames.join(' → ')) + '</b>';
      }
      out += '<br>最近生效：' + (RF.stats.at ? escapeHtml(RF.stats.at + ' (' + RF.stats.src + ')') : '待下发');
      return out;
    }

    function render() {
      if (!root) return;
      updateRouteVisibility();
      var s = RF.getStore();
      var running = RF.isRunning(s);
      var fab = root.querySelector('.fab');
      if (fab) {
        fab.className = 'fab' + (running ? ' lock' : (RF.off || !RF.EX.length ? ' off' : ''));
        fab.innerHTML = running ? '锁<b>跑中</b>' : (RF.off ? '停<b>·</b>' : '点位<b>' + RF.EX.length + '</b>');
      }
      if (!open) return;
      var bn = root.querySelector('.bn-slot');
      if (bn) bn.innerHTML = bannerHtml();
      var bd = root.querySelector('.bd');
      if (bd) bd.innerHTML = rowsHtml();
      var ft = root.querySelector('.ft');
      if (ft) ft.innerHTML = footHtml();
    }

    function build() {
      if (host && document.documentElement.contains(host)) {
        updateRouteVisibility();
        return;
      }
      host = document.createElement('div');
      host.id = 'rf-host';
      host.style.cssText = 'position:fixed;left:0;top:0;right:0;bottom:0;width:100%;height:100%;' +
        'margin:0;padding:0;border:0;z-index:2147483647;pointer-events:none;overflow:visible;' +
        'transform:none;filter:none;contain:none;isolation:isolate;display:block;background:transparent';
      (document.body || document.documentElement).appendChild(host);
      root = host.attachShadow ? host.attachShadow({ mode: 'open' }) : host;

      var st = document.createElement('style');
      st.textContent = css();
      root.appendChild(st);

      var fab = document.createElement('button');
      fab.className = 'fab';
      fab.innerHTML = '点位<b>' + RF.EX.length + '</b>';
      fab.addEventListener('click', function () {
        open = !open;
        RF.warnMsg = '';
        var p = root.querySelector('.pn');
        if (p) p.style.display = open ? 'flex' : 'none';
        render();
      });
      root.appendChild(fab);

      var pn = document.createElement('div');
      pn.className = 'pn';
      pn.style.display = 'none';
      pn.innerHTML =
        '<div class="hd"><span>乐跑点位过滤 v' + escapeHtml(RF.VERSION) + '</span><button class="cl">×</button></div>' +
        '<div class="bn-slot"></div>' +
        '<div class="bd"></div>' +
        '<div class="ft"></div>' +
        '<div class="tip">勾选＝排除该摄像头（取消即热恢复，准备页自动重抽）<br>' +
        '<a href="#" class="clr">清空</a><a href="#" class="tog">暂停/恢复</a></div>';
      root.appendChild(pn);

      pn.querySelector('.cl').addEventListener('click', function () {
        open = false;
        pn.style.display = 'none';
      });

      pn.querySelector('.clr').addEventListener('click', function (ev) {
        ev.preventDefault();
        if (RF.isRunning()) {
          RF.warnMsg = '跑步进行中已锁定，无法清空。';
          render();
          return;
        }
        RF.warnMsg = '';
        if (RF.saveEx([]) === null) render();
        else RF.apply();
      });

      pn.querySelector('.tog').addEventListener('click', function (ev) {
        ev.preventDefault();
        if (RF.isRunning()) {
          RF.warnMsg = '跑步进行中已锁定，无法切换暂停。';
          render();
          return;
        }
        RF.warnMsg = '';
        if (RF.setOff(!RF.off) === null) {
          render();
          return;
        }
        if (!RF.off) RF.loadEx();
        RF.apply();
      });

      pn.addEventListener('change', function (ev) {
        var el = ev.target;
        if (RF.off || RF.isRunning() || !el || el.tagName !== 'INPUT') return;
        var id = el.getAttribute('data-vena');
        var list = RF.EX.slice();
        var idx = list.indexOf(id);
        if (el.checked) {
          if (idx < 0) list.push(id);
          // 勾选新增排除时，执行防呆校验
          var check = RF.checkGuard(list);
          if (!check.ok) {
            el.checked = false;
            RF.warnMsg = check.reason;
            render();
            return;
          }
        } else if (idx >= 0) {
          list.splice(idx, 1);
        }
        RF.warnMsg = '';
        if (RF.saveEx(list) === null) render();
        else RF.apply();
      });

      updateRouteVisibility();
      render();
    }

    if (document.readyState === 'loading') {
      document.addEventListener('DOMContentLoaded', build, { once: true });
    } else {
      build();
    }
    setTimeout(build, 800);

    // ---------- P1-5 调试导出（修复 Vuex 路径 store.state.map.mapInfo） ----------
    RF.dump = function () {
      var s = RF.getStore();
      var mi = RF.getMapInfo(s) || {};
      var cfg = mi.config || {};
      var rli = cfg.run_line_info || {};
      var pt = [];
      (rli.point_list || []).forEach(function (p) {
        pt.push({ vena: p.vena_point_id, id: p.id, addr: p.address, jw: p.jingwei, type: p.type });
      });
      var cl = [];
      (mi.clocks || []).forEach(function (c) {
        cl.push({ vena: c.vena_point_id, id: c.id, addr: c.address, pass: !!c.pass });
      });
      var raw = RF.getActiveRawList(s).map(function (p) {
        return { vena: p.vena_point_id, addr: p.address };
      });
      return {
        v: RF.VERSION,
        route: RF.getRoutePath(),
        off: RF.off,
        running: RF.isRunning(s),
        btnState: RF.getBtnState(s),
        exclude: RF.EX,
        zone: RF.zone,
        pointNum: RF.getGetter('pointNum', s),
        requiredMinKeep: RF.getRequiredPointNum(s),
        isInLimitZone: RF.getGetter('isInLimitZone', s),
        stats: RF.stats,
        seen: RF.seen,
        rawPoints: raw,
        livePoints: pt,
        clocks: cl,
        calls: RF.calls
      };
    };

    console.log('[RunFilter] v' + RF.VERSION + ' on, route=' + RF.getRoutePath() +
      ' off=' + RF.off + ' exclude=[' + RF.EX.join(',') + ']');
  }
})();

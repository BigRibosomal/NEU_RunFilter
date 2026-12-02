// ==UserScript==
// @name         乐跑点位过滤
// @namespace    runfilter.web
// @version      1.0.0
// @description  在校园乐跑网页版里勾掉扫不上脸的摄像头点位，避免打卡一直识别失败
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
// 行为约定：
//   1) 配置语义："0" = 明确不排除；读不到 = 不排除；非法项丢弃。空勾选就写 "0"。
//   2) 剔除没有"最少保留 N 个"的硬下限（删光就删光，服务端会补点）。
//      想恢复保护：把 MIN_KEEP 改成 2。
//   3) 生效点四处：① JSON.parse ② Vuex $store.dispatch/commit ③ store.state 深遍历
//      ④ localStorage['mapInfo'] 缓存（首屏可能直接用上次的缓存）。
//   4) 深遍历带预算（budget 4000）与深度上限 9，避免把 Vue 响应式对象走穿。
//   5) kill-switch：localStorage['runfilter.off'] === '1' 时整脚本空转。
//   6) 每个跑区至少留 2 个点位，否则服务端判定"不在当前跑区"，无法跑步。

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
    var RF = G.RF = {
      VERSION: '1.0.0',
      LS_EX: 'runfilter.exclude',
      LS_OFF: 'runfilter.off',
      MIN_KEEP: 0,          // 0 = 不设下限；改成 2 恢复"每组至少留 2 个"
      MAX_DEPTH: 9,
      BUDGET: 4000,
      EX: [],               // 要排除的 vena_point_id（字符串）
      off: false,           // kill-switch
      storageError: '',
      seen: {},             // vena -> {addr, jw}
      calls: [],            // 最近生效记录
      zone: '',             // 跑区名（诊断用）
      budget: 0,
      removed: [],          // 最近一次被删掉的 vena（顺序无关）
      stats: { cut: 0, blocked: 0, at: '', src: '' }
    };

    // ---------- 配置：字符串 → 干净的数字 id 数组（"0" / 空 → []） ----------
    RF.sanitize = function (raw) {
      if (raw === null || raw === undefined) return [];
      var out = [], parts = String(raw).split(',');
      for (var i = 0; i < parts.length; i++) {
        var s = parts[i].replace(/^\s+|\s+$/g, '');
        if (!s) continue;
        if (!/^\d+$/.test(s)) continue;      // 非数字丢弃（6.5 / x / 空项都不算点位）
        var n = parseInt(s, 10);
        if (n === 0) return [];               // "0" = 明确不排除任何点位
        var key = String(n);                  // 归一化，"04" → "4"
        if (out.indexOf(key) < 0) out.push(key);
      }
      return out;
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
      // 暂停即使无法持久化，也应停止本页操作。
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

    RF.isBad = function (it) {
      if (!it || typeof it !== 'object') return false;
      var v = it.vena_point_id;
      if (v === undefined || v === null || v === '') return false;
      var n = Number(v);
      return RF.EX.indexOf(isNaN(n) ? String(v) : String(n)) >= 0;
    };

    RF.record = function (o) {
      var v = o.vena_point_id;
      if (v === undefined || v === null || v === '') return;
      var key = String(v);
      var prev = RF.seen[key];
      var addr = o.address || o.name || o.point_name || (prev && prev.addr) || '';
      var jw = o.jingwei || (prev && prev.jw) || '';
      if (!prev || !prev.addr || !prev.jw) RF.seen[key] = { addr: addr, jw: jw };
    };

    // ---------- 深遍历：数组里带 vena_point_id 且命中排除表的成员，倒序 splice 删掉 ----------
    RF.deep = function (o, d) {
      if (!o || typeof o !== 'object' || d > RF.MAX_DEPTH) return o;
      if (RF.budget++ > RF.BUDGET) return o;

      if (Object.prototype.toString.call(o) === '[object Array]') {
        // 先统计这一组里的命中数：MIN_KEEP > 0 时若删完会跌破下限，就整组不动
        var hit = 0, it, j;
        for (j = 0; j < o.length; j++) {
          it = o[j];
          if (it && typeof it === 'object' && it.vena_point_id != null) RF.record(it);
          if (RF.isBad(it)) hit++;
        }
        if (hit > 0 && RF.MIN_KEEP > 0 && o.length - hit < RF.MIN_KEEP) {
          RF.stats.blocked += hit;           // 会跌破下限，整组保留
          for (j = 0; j < o.length; j++) RF.deep(o[j], d + 1);
          return o;
        }
        for (var i = o.length - 1; i >= 0; i--) {
          it = o[i];
          if (RF.isBad(it)) {
            RF.removed.push(String(it.vena_point_id));
            o.splice(i, 1);
            RF.stats.cut++;
            RF.stats.at = new Date().toTimeString().slice(0, 8);
            continue;
          }
          RF.deep(it, d + 1);
        }
        return o;
      }

      RF.record(o);
      if (o.point_list && Object.prototype.toString.call(o.point_list) === '[object Array]') {
        if (!RF.zone && o.run_zone_name) RF.zone = String(o.run_zone_name);
      }
      for (var k in o) {
        if (k === '__ob__') continue;
        var v;
        try { v = o[k]; } catch (e) { continue; }
        if (v && typeof v === 'object') {
          RF.deep(v, d + 1);
        } else if (typeof v === 'string' && v.length > 40 && v.indexOf('vena_point_id') >= 0) {
          // uni.setStorageSync 会把 JSON 再包一层字符串：{"type":"string","data":"{...}"}
          try {
            var sub = JSON.parse(v);
            RF.deep(sub, d + 1);
            o[k] = JSON.stringify(sub);
          } catch (e) { }
        }
      }
      return o;
    };

    RF.patch = function (o, srcTag) {
      if (RF.off || !RF.EX.length) return o;
      RF.budget = 0;
      var before = RF.stats.cut;
      try { RF.deep(o, 0); } catch (e) { }
      if (RF.stats.cut !== before) {
        RF.stats.src = srcTag || RF.stats.src || 'deep';
        RF.calls.unshift({ t: new Date().toTimeString().slice(0, 8), src: RF.stats.src, cut: RF.stats.cut - before });
        RF.calls = RF.calls.slice(0, 6);
        try { render(); } catch (e) { }   // 面板可能还没建（DOM 就绪前）
      }
      return o;
    };
    /*==CORE-END==*/

    RF.loadEx();

    // ---------- ① 拦 JSON.parse（接口解密后 + 本地缓存读回，两处都过这里） ----------
    (function hookParse() {
      if (window.__RF_PARSED) return;
      var JP = JSON.parse;
      if (!JP) return;
      var wrapped = function (text, reviver) {
        var r = JP.apply(this, arguments);
        if (reviver || RF.off || !RF.EX.length) return r;
        if (typeof text !== 'string' || text.indexOf('vena_point_id') < 0) return r;
        RF.patch(r, lastUrl || 'JSON.parse');
        return r;
      };
      try { JSON.parse = wrapped; window.__RF_PARSED = 1; } catch (e) { }
      RF._JP = JP;
    })();

    // ---------- 记录最近请求，方便知道是哪条接口在发配置 ----------
    var lastUrl = '';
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

    // ---------- ② Vuex：在 commit / dispatch 入口就把 payload 洗干净 ----------
    function hookStore() {
      try {
        var app = G.getApp && G.getApp();
        var vm = app && app.$vm;
        var s = vm && vm.$store;
        if (!s || s.__rfHooked) return !!s;
        var oc = s.commit, od = s.dispatch;
        s.commit = function (type, payload) {
          try { if (payload && typeof payload === 'object') RF.patch(payload, 'store.commit'); } catch (e) { }
          return oc.apply(this, arguments);
        };
        s.dispatch = function (type, payload) {
          try { if (payload && typeof payload === 'object') RF.patch(payload, 'store.dispatch'); } catch (e) { }
          return od.apply(this, arguments);
        };
        s.__rfHooked = 1;
        return true;
      } catch (e) { return false; }
    }

    // ---------- ③ 改 localStorage 里的 mapInfo 缓存 ----------
    function syncStorage() {
      try {
        if (RF.off || !RF.EX.length) return;
        for (var i = 0; i < localStorage.length; i++) {
          var k = localStorage.key(i), raw;
          try { raw = localStorage.getItem(k); } catch (e) { continue; }
          if (k === RF.LS_EX || k === RF.LS_OFF) continue;
          if (!raw || raw.indexOf('vena_point_id') < 0) continue;
          var o;
          try { o = RF._JP(raw); } catch (e) { continue; }
          var before = RF.stats.cut;
          RF.budget = 0;
          try { RF.deep(o, 0); } catch (e) { }
          if (RF.stats.cut !== before) {
            try { localStorage.setItem(k, JSON.stringify(o)); } catch (e) { }
            RF.stats.src = RF.stats.src || 'storage';
          }
        }
      } catch (e) { }
    }
    RF.syncStorage = syncStorage;

    // ---------- ④ 遍历 getApp().$vm（组件树 + store）兜底 ----------
    function sweep() {
      try {
        var app = G.getApp && G.getApp();
        var vm = app && app.$vm;
        if (!vm) return false;
        try { if (vm.$store && vm.$store.state) RF.patch(vm.$store.state, 'store.state'); } catch (e) { }
        (function w(c, d) {
          if (!c || d > 8) return;
          try { if (c.$data) RF.patch(c.$data, 'component'); } catch (e) { }
          var ch = c.$children || [];
          for (var i = 0; i < ch.length; i++) w(ch[i], d + 1);
        })(vm, 0);
        return true;
      } catch (e) { return false; }
    }
    RF.sweep = sweep;

    // ---------- 应用：改完勾选立刻生效 ----------
    RF.apply = function () {
      hookStore();
      sweep();
      syncStorage();
      render();
    };

    // 启动就先洗一遍缓存（上次进来残留的完整点位列表）
    syncStorage();

    // 有限轮询：1s × 60，页面不可见时跳过本轮，不无限跑
    var ivs = 0;
    var iv = setInterval(function () {
      ivs++;
      try {
        hookStore();
        if (!document.hidden) sweep();
        if (ivs % 2 === 0) syncStorage();
      } catch (e) { }
      if (ivs >= 60) clearInterval(iv);
    }, 1000);

    // ---------- 面板 ----------
    // vena_point_id -> 展示名（跑区·方位）
    var NAMES = {
      '4': '浑南·南', '5': '浑南·东', '6': '浑南·北', '7': '浑南·东北',
      '1': '南湖五四·西', '2': '南湖五四·东南', '3': '南湖五四·东北', '8': '南湖五四·东',
      '9': '南湖五五·北', '10': '南湖五五·东北', '11': '南湖五五·东南', '12': '南湖五五·南'
    };
    // 按跑区分组列出（数字键 Object.keys 会按数值排序，这里显式写顺序）
    var KNOWN = [
      ['4', '浑南·南'], ['5', '浑南·东'], ['6', '浑南·北'], ['7', '浑南·东北'],
      ['1', '南湖五四·西'], ['2', '南湖五四·东南'], ['3', '南湖五四·东北'], ['8', '南湖五四·东'],
      ['9', '南湖五五·北'], ['10', '南湖五五·东北'], ['11', '南湖五五·东南'], ['12', '南湖五五·南']
    ];

    // 未知点位：把 address 压成"区域·方位"，压不出来就原样显示（不截断）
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

    function css() {
      return '' +
        '*,*::before,*::after{box-sizing:border-box}' +
        ':host{all:initial}' +
        '.fab{position:fixed;right:10px;bottom:96px;width:46px;height:46px;border-radius:50%;border:0;' +
        'background:#1f2430;color:#e9edf5;font:600 11px/1.1 system-ui,-apple-system,"PingFang SC",sans-serif;' +
        'box-shadow:0 4px 14px rgba(0,0,0,.45);display:flex;flex-direction:column;align-items:center;justify-content:center;gap:2px;' +
        'pointer-events:auto;z-index:2147483647;isolation:isolate}' +
        '.fab b{font-size:13px;color:#2ee08a}' +
        '.fab.off b{color:#8b95a7}' +
        '.pn{position:fixed;right:10px;bottom:152px;width:min(340px,calc(100vw - 20px));max-height:72vh;' +
        'display:flex;flex-direction:column;overflow:hidden;' +
        'background:#0f131a;color:#e9edf5;border:1px solid #2b3547;border-radius:14px;' +
        'box-shadow:0 12px 44px rgba(0,0,0,.72);font:13px/1.55 system-ui,-apple-system,"PingFang SC",sans-serif;' +
        'pointer-events:auto;z-index:2147483647;isolation:isolate}' +
        '.hd{flex:0 0 auto;display:flex;align-items:center;gap:8px;padding:10px 12px;border-bottom:1px solid #2b3547;' +
        'font-weight:600;background:#0f131a}' +
        '.hd span{flex:1}' +
        '.hd button{background:none;border:0;color:#8b95a7;font-size:22px;line-height:1;padding:0 4px}' +
        '.bd{flex:1 1 auto;min-height:0;overflow-y:auto;-webkit-overflow-scrolling:touch;' +
        'padding:6px 12px 10px;background:#0f131a}' +
        '.row{display:flex;align-items:center;gap:9px;padding:8px 0;border-bottom:1px dashed #1d2532}' +
        '.row:last-child{border-bottom:0}' +
        '.row input{width:18px;height:18px;accent-color:#ff5d5d;flex:0 0 auto;margin:0}' +
        '.row .n{flex:1 1 auto;min-width:0;white-space:normal;word-break:keep-all;overflow-wrap:anywhere;' +
        'overflow:visible;text-overflow:clip;font-size:13.5px;line-height:1.35}' +
        '.ft{flex:0 0 auto;padding:9px 12px 10px;border-top:1px solid #2b3547;color:#8b95a7;font-size:11.5px;' +
        'line-height:1.7;word-break:break-all;background:#0f131a}' +
        '.ft b{color:#2ee08a;font-weight:600}' +
        '.ft i{color:#ffb454;font-style:normal}' +
        '.rule{flex:0 0 auto;padding:8px 12px 10px;border-top:1px solid #2b3547;color:#ffb454;font-size:11.5px;' +
        'line-height:1.6;background:#0f131a}' +
        '.tip{flex:0 0 auto;padding:0 12px 12px;color:#5f6a7c;font-size:11px;line-height:1.6;' +
        'background:#0f131a;border-radius:0 0 14px 14px}' +
        '.tip a{color:#7aa2ff;text-decoration:none;margin-right:10px}' +
        '.tip a.warn{color:#ffb454}';
    }

    var HTML_ESCAPES = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
    function escapeHtml(value) {
      return String(value).replace(/[&<>"']/g, function (character) { return HTML_ESCAPES[character]; });
    }

    function rowsHtml() {
      var out = '', used = {};
      var disabled = RF.off ? ' disabled' : '';
      for (var i = 0; i < KNOWN.length; i++) {
        var id = KNOWN[i][0];
        if (used[id]) continue;
        used[id] = 1;
        var s = RF.seen[id];
        var label = shortName(id, s && s.addr);
        out += '<label class="row"><input type="checkbox" data-vena="' + escapeHtml(id) + '"' +
          (RF.EX.indexOf(id) >= 0 ? ' checked' : '') + disabled + '>' +
          '<span class="n">' + escapeHtml(label) + '</span></label>';
      }
      // 遇到表里没有的新点位也列出来
      Object.keys(RF.seen).forEach(function (id) {
        if (used[id] || /^0$/.test(id)) return;
        used[id] = 1;
        var s = RF.seen[id];
        out += '<label class="row"><input type="checkbox" data-vena="' + escapeHtml(id) + '"' +
          (RF.EX.indexOf(id) >= 0 ? ' checked' : '') + disabled + '>' +
          '<span class="n">' + escapeHtml(shortName(id, s.addr)) + '</span></label>';
      });
      return out;
    }

    function footHtml() {
      var s = RF.storageError ? '<i>' + escapeHtml(RF.storageError) + '</i><br>' : '';
      if (RF.off) s += '<i>已暂停，恢复后可修改勾选</i><br>';
      var names = RF.EX.map(function (id) {
        var point = RF.seen[id];
        return shortName(id, point && point.addr, '名称待获取');
      });
      s += '当前排除：<b>' + (names.length ? escapeHtml(names.join('、')) : '无') + '</b>';
      return s + '<br>最近生效：' + (RF.stats.at ? escapeHtml(RF.stats.at) : '暂无');
    }

    function render() {
      if (!root) return;
      var fab = root.querySelector('.fab');
      if (fab) {
        fab.className = 'fab' + (RF.off || !RF.EX.length ? ' off' : '');
        fab.innerHTML = RF.off ? '停<b>·</b>' : '点位<b>' + RF.EX.length + '</b>';
      }
      if (!open) return;
      var bd = root.querySelector('.bd');
      if (bd) bd.innerHTML = rowsHtml();
      var ft = root.querySelector('.ft');
      if (ft) ft.innerHTML = footHtml();
    }

    function build() {
      if (host && document.documentElement.contains(host)) return;
      host = document.createElement('div');
      host.id = 'rf-host';
      // 宿主铺满视口并压在页面最上层：uni 的 fixed 层（#app / payer 之类）z-index 很高，必须压过它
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
        var p = root.querySelector('.pn');
        if (p) p.style.display = open ? 'flex' : 'none';   // 内联覆盖，必须是 flex 才能上中下三段固定
        render();
      });
      root.appendChild(fab);

      var pn = document.createElement('div');
      pn.className = 'pn';
      pn.style.display = 'none';
      pn.innerHTML =
        '<div class="hd"><span>乐跑点位过滤 v' + escapeHtml(RF.VERSION) + '</span><button class="cl">×</button></div>' +
        '<div class="bd">' + rowsHtml() + '</div>' +
        '<div class="ft">' + footHtml() + '</div>' +
        '<div class="rule">注意：每个跑区至少保留两个点位，否则无法开始跑步</div>' +
        '<div class="tip">勾选＝这台摄像头不会被分配给你' +
        '<a href="#" class="clr">清空</a><a href="#" class="tog">暂停/恢复</a>' +
        '建议修改后重新进一次乐跑页</div>';
      root.appendChild(pn);

      pn.querySelector('.cl').addEventListener('click', function () {
        open = false;
        pn.style.display = 'none';
      });

      pn.querySelector('.clr').addEventListener('click', function (ev) {
        ev.preventDefault();
      if (RF.saveEx([]) === null) render();
      else RF.apply();
      });

      pn.querySelector('.tog').addEventListener('click', function (ev) {
        ev.preventDefault();
      if (RF.setOff(!RF.off) === null) {
        render();
        return;
      }
        if (!RF.off) RF.loadEx();
        RF.apply();
      });

      pn.addEventListener('change', function (ev) {
        var el = ev.target;
      if (RF.off || !el || el.tagName !== 'INPUT') return;
        var id = el.getAttribute('data-vena');
        var list = RF.EX.slice();
        var i = list.indexOf(id);
        if (el.checked) { if (i < 0) list.push(id); }
        else if (i >= 0) list.splice(i, 1);
      if (RF.saveEx(list) === null) render();
      else RF.apply();
      });
    }

    if (document.readyState === 'loading') {
      document.addEventListener('DOMContentLoaded', build, { once: true });
    } else {
      build();
    }
    setTimeout(build, 800);
    setTimeout(build, 2500);

    // 调试用
    RF.dump = function () {
      var pt = [];
      try {
        var cfg = (G.getApp().$vm.$store.state.mapInfo || {}).config || {};
        var rli = cfg.run_line_info || {};
        (rli.point_list || []).forEach(function (p) {
          pt.push({ vena: p.vena_point_id, addr: p.address, jw: p.jingwei });
        });
      } catch (e) { }
      return {
        v: RF.VERSION, off: RF.off, exclude: RF.EX, zone: RF.zone,
        stats: RF.stats, seen: RF.seen, livePoints: pt, calls: RF.calls,
        budgetHit: RF.budget > RF.BUDGET
      };
    };

    console.log('[RunFilter] v' + RF.VERSION + ' on, off=' + RF.off +
      ' exclude=[' + RF.EX.join(',') + '] minKeep=' + RF.MIN_KEEP);
  }
})();

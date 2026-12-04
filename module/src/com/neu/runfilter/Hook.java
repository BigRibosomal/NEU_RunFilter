package com.neu.runfilter;

import android.os.Handler;
import android.os.Looper;
import android.util.Log;
import android.webkit.CookieManager;
import android.webkit.ValueCallback;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebView;

import java.io.ByteArrayInputStream;
import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.util.Locale;
import java.util.Map;

import io.github.libxposed.api.XposedInterface;
import io.github.libxposed.api.XposedModule;
import io.github.libxposed.api.XposedModuleInterface;

/**
 * 乐跑点位过滤（libxposed API 102 / LSPosed 2.x）
 *
 * 在乐跑 H5 页面注入脚本，把指定的 vena 摄像头从候选点池（config.run_line_info.point_list）里剔除。
 * 设计约束与 P0/P1 修复：
 *  1) 只在 /bdlp_h5_fitness_test/view/db/ 上动手，绝不碰扫一扫 / e码通 / 门户；
 *  2) [P0-3] shouldInterceptRequest 仅拦截主文档 HTML（isForMainFrame + text/html），
 *     绝不重复拉取 /static/ 下的 JS/CSS/图片等静态资源；
 *  3) [P0-1/P0-2] 注入脚本仅精准过滤 config.run_line_info.point_list，绝不误删 clocks / allClocks，
 *     保留完整原始快照支持可逆还原；跑步中（isStart）自动锁定，准备页若检测到已抽点含黑名单则触发 map/setClocks 重抽；
 *  4) [P1-4] 保留至少 max(2, pointNum) 个可用点位的底线防呆；
 *  5) 配置读取失败时不做任何排除，不替用户猜。
 */
public class Hook extends XposedModule {

    private static final String TAG = "RunFilter";
    private static final String HOST = "tybzhtypt.neu.edu.cn";
    private static final String RUN_PATH = "/bdlp_h5_fitness_test/view/db/";
    private static final String CONF = "/data/data/com.sunyt.testdemo/files/runfilter.conf";
    private static final String OFF1 = "/data/data/com.sunyt.testdemo/files/runfilter.off";
    private static final String OFF2 = "/sdcard/runfilter.off";

    private static final String[] STATIC_EXTS = {
            ".js", ".css", ".png", ".jpg", ".jpeg", ".gif", ".webp",
            ".svg", ".ico", ".woff", ".woff2", ".ttf", ".eot", ".map", ".json", ".mp3"
    };

    /** "0" = 明确表示不排除任何点位；读不到配置时同样返回空串（不排除） */
    private static final String NONE = "0";

    private String cache = null;
    private long cacheAt = 0;

    /** 读取排除列表，3 秒内复用，避免每次注入都做文件 IO */
    private String readExclude() {
        long now = System.currentTimeMillis();
        if (cache != null && now - cacheAt < 3000) return cache;
        String v = readExclude0();
        cache = v;
        cacheAt = now;
        return v;
    }

    /** 只保留正整数 id 且去重；遇到 "0" 表示明确不排除任何点位；非法项/负数丢弃 */
    static String sanitize(String raw) {
        return ConfProvider.sanitize(raw);
    }

    /** 用 su 直接读配置 App 的 prefs；超时 1500ms，失败返回 null */
    private String readBySu() {
        final String[] out = new String[1];
        Thread t = new Thread(new Runnable() {
            @Override
            public void run() {
                Process p = null;
                try {
                    p = Runtime.getRuntime().exec(new String[]{
                            "su", "-c",
                            "cat /data/data/com.neu.runfilter/shared_prefs/runfilter.xml"});
                    java.io.BufferedReader br = new java.io.BufferedReader(
                            new java.io.InputStreamReader(p.getInputStream()));
                    StringBuilder sb = new StringBuilder();
                    String ln;
                    while ((ln = br.readLine()) != null) sb.append(ln);
                    br.close();
                    String all = sb.toString();
                    if (all.contains("failed") || all.contains("No such file")) return;
                    int i = all.indexOf("name=\"exclude\"");
                    if (i < 0) return;
                    int s = all.indexOf(">", i);
                    int e = all.indexOf("</string>", s);
                    if (s > 0 && e > s) out[0] = all.substring(s + 1, e).trim();
                } catch (Throwable ignored) {
                } finally {
                    try { if (p != null) p.destroy(); } catch (Throwable ignored) { }
                }
            }
        });
        t.start();
        try { t.join(1500); } catch (Throwable ignored) { }
        return out[0];
    }

    private String readExclude0() {
        String[] ext = {
                "/storage/emulated/0/Download/runfilter.txt",
                "/sdcard/Download/runfilter.txt",
                "/storage/emulated/0/runfilter.conf",
                "/sdcard/runfilter.conf"
        };
        for (String p : ext) {
            try {
                java.io.File f = new java.io.File(p);
                if (!f.canRead()) continue;
                java.io.BufferedReader br = new java.io.BufferedReader(new java.io.FileReader(f));
                String line = br.readLine();
                br.close();
                if (line != null) {
                    line = line.trim();
                    log(Log.INFO, TAG, "conf <- " + p + " = [" + line + "]");
                    return NONE.equals(line) ? "" : line;
                }
            } catch (Throwable t) {
                log(Log.DEBUG, TAG, "read " + p + " failed: " + t);
            }
        }

        // 1) 目标 App 私有目录里的文件（root 写入，最可靠）
        try {
            java.io.File f = new java.io.File(CONF);
            if (f.canRead()) {
                java.io.BufferedReader br = new java.io.BufferedReader(new java.io.FileReader(f));
                String line = br.readLine();
                br.close();
                if (line != null) {
                    line = line.trim();
                    log(Log.INFO, TAG, "conf <- " + CONF + " = [" + line + "]");
                    return NONE.equals(line) ? "" : line;
                }
            }
        } catch (Throwable ignored) { }

        // 2) 本 App 的 SharedPreferences（模块与配置 App 同进程时可用）
        try {
            java.io.File pf = new java.io.File("/data/data/com.neu.runfilter/shared_prefs/runfilter.xml");
            if (pf.canRead()) {
                java.io.BufferedReader br = new java.io.BufferedReader(new java.io.FileReader(pf));
                StringBuilder sb = new StringBuilder();
                String ln;
                while ((ln = br.readLine()) != null) sb.append(ln);
                br.close();
                String all = sb.toString();
                int i = all.indexOf("name=\"exclude\"");
                if (i > 0) {
                    int s = all.indexOf(">", i);
                    int e = all.indexOf("</string>", s);
                    if (s > 0 && e > s) {
                        String v = all.substring(s + 1, e).trim();
                        return NONE.equals(v) ? "" : v;
                    }
                }
            }
        } catch (Throwable ignored) { }

        // 3) ContentProvider（同 uid 或已声明可见性时可用）
        try {
            Object app = Class.forName("android.app.ActivityThread")
                    .getMethod("currentApplication").invoke(null);
            if (app != null) {
                android.content.Context ctx = (android.content.Context) app;
                android.os.Bundle b = ctx.getContentResolver().call(
                        android.net.Uri.parse("content://com.neu.runfilter.conf"), "get", null, null);
                if (b != null) {
                    String s = b.getString("exclude");
                    if (s != null) return NONE.equals(s.trim()) ? "" : s.trim();
                }
            }
        } catch (Throwable t) {
            log(Log.DEBUG, TAG, "provider unavailable: " + t);
        }

        // 最后兜底：用 su 读配置 App 的 prefs（启动时会有一次约 1.5s 的开销）
        String su = readBySu();
        if (su != null) {
            log(Log.INFO, TAG, "conf <- su prefs = [" + su + "]");
            return NONE.equals(su) ? "" : su;
        }
        return "";
    }

    @Override
    public void onPackageLoaded(XposedModuleInterface.PackageLoadedParam param) {
        if (!"com.sunyt.testdemo".equals(param.getPackageName())) return;
        try {
            if (new java.io.File(OFF1).exists() || new java.io.File(OFF2).exists()) {
                log(Log.INFO, TAG, "kill-switch present, module idle");
                return;
            }
            String ex = sanitize(readExclude());
            log(Log.INFO, TAG, "module loaded v2.0, exclude=[" + ex + "] api=102");

            hookClientMethod("onPageFinished", 2);
            hookClientMethod("doUpdateVisitedHistory", 3);
            hookClientMethod("onPageStarted", 3);
            hookIntercept();
        } catch (Throwable t) {
            log(Log.ERROR, TAG, "onPackageLoaded failed", t);
        }
    }

    private void hookClientMethod(String name, int argc) {
        try {
            Class<?> c = Class.forName("android.webkit.WebViewClient");
            for (final java.lang.reflect.Method m : c.getDeclaredMethods()) {
                if (!m.getName().equals(name)) continue;
                Class<?>[] pt = m.getParameterTypes();
                if (pt.length != argc) continue;
                if (!android.webkit.WebView.class.equals(pt[0])) continue;
                hook(m).intercept(new XposedInterface.Hooker() {
                    @Override
                    public Object intercept(XposedInterface.Chain chain) throws Throwable {
                        Object r = chain.proceed();
                        try {
                            inject((WebView) chain.getArg(0),
                                    (String) chain.getArg(1), m.getName());
                        } catch (Throwable ignored) { }
                        return r;
                    }
                });
                log(Log.INFO, TAG, "hooked WebViewClient." + name + " argc=" + argc);
            }
        } catch (Throwable t) {
            log(Log.ERROR, TAG, "hook " + name + " failed", t);
        }
    }

    private void hookIntercept() {
        try {
            Class<?> c = Class.forName("android.webkit.WebViewClient");
            for (java.lang.reflect.Method m : c.getDeclaredMethods()) {
                if (!m.getName().equals("shouldInterceptRequest")) continue;
                if (m.getParameterTypes().length != 2) continue;
                if (!android.webkit.WebResourceRequest.class.equals(m.getParameterTypes()[1])) continue;
                hook(m).intercept(new XposedInterface.Hooker() {
                    @Override
                    public Object intercept(XposedInterface.Chain chain) throws Throwable {
                        try {
                            WebResourceResponse r = rewriteDoc(chain);
                            if (r != null) return r;
                        } catch (Throwable t) {
                            log(Log.DEBUG, TAG, "rewriteDoc skipped: " + t);
                        }
                        return chain.proceed();
                    }
                });
                log(Log.INFO, TAG, "hooked shouldInterceptRequest (main-frame HTML only)");
            }
        } catch (Throwable t) {
            log(Log.ERROR, TAG, "hook shouldInterceptRequest failed", t);
        }
    }

    private void inject(final WebView wv, String url, String from) {
        if (wv == null || url == null) return;
        if (!url.contains(HOST) || !url.contains(RUN_PATH)) return;
        try {
            wv.evaluateJavascript(script(), null);
            log(Log.INFO, TAG, from + " inject -> " + url);
            new Handler(Looper.getMainLooper()).postDelayed(new Runnable() {
                @Override
                public void run() {
                    try {
                        wv.evaluateJavascript(
                                "JSON.stringify(window.__NEU_INFO||window.__NEU_ERR||null)",
                                new ValueCallback<String>() {
                                    @Override
                                    public void onReceiveValue(String v) {
                                        log(Log.INFO, TAG, "state = " + v);
                                    }
                                });
                    } catch (Throwable ignored) { }
                }
            }, 2500);
        } catch (Throwable t) {
            log(Log.ERROR, TAG, "inject failed", t);
        }
    }

    /**
     * 精准过滤 JS（与油猴 v2.0 同源策略）：
     *  - 仅过滤 config.run_line_info.point_list，跳过 clocks/allClocks/records 等非候选池字段；
     *  - 保留原始快照（window.__NEU_RAW + localStorage['__neu_rf_raw']）支持可逆派生；
     *  - 至少保留 max(2, pointNum) 个可用点位，防止跌破开跑下限；
     *  - 跑步中（isStart）自动锁定；准备页（btnState==='1'）若发现 clocks 含排除点或缺点数则调用 map/setClocks 重抽。
     */
    private String script() {
        String sane = sanitize(readExclude());
        StringBuilder ex = new StringBuilder("[");
        boolean first = true;
        if (!sane.isEmpty()) {
            for (String s : sane.split(",")) {
                if (!first) ex.append(',');
                ex.append(s);
                first = false;
            }
        }
        ex.append(']');

        return "(function(){"
                + "var EX=" + ex + ";"
                + "var S=window.__NEU_ST||(window.__NEU_ST={});"
                + "var PTS=window.__NEU_PTS||(window.__NEU_PTS={});"
                + "var RAW=window.__NEU_RAW||(window.__NEU_RAW={});"
                + "var SKIP={__ob__:1,clocks:1,allClocks:1,passClocks:1,markers:1,records:1,record:1,points:1,fullPoints:1,calcFullPoints:1,file:1,polyline:1,polygons:1,log_data:1};"
                + "S.EX=EX;S.removed=[];S.seen={};S.VN=0;S.PL=0;S.blocked=0;S.redrawn=0;"
                + "function nid(v){if(v===undefined||v===null||v==='')return '';var s=String(v).trim();if(!/^\\d+$/.test(s))return '';var n=parseInt(s,10);return n>0?String(n):'';}"
                + "function bad(o){try{var id=nid(o&&o.vena_point_id);return !!id&&S.EX.indexOf(parseInt(id,10))>=0;}catch(e){return false;}}"
                + "function clone(o){var jp=S._JP||JSON.parse;try{return jp(JSON.stringify(o));}catch(e){return o;}}"
                + "function hasV(a){if(!Array.isArray(a)||!a.length)return false;for(var i=0;i<a.length;i++){if(a[i]&&typeof a[i]==='object'&&nid(a[i].vena_point_id))return true;}return false;}"
                + "function rec(o){var id=nid(o&&o.vena_point_id);if(!id)return;S.VN++;var a=(o.address||o.name||'');S.seen[id]=a||1;PTS[id]=a+'|'+(o.jingwei||'');}"
                + "function getStore(){try{var a=window.getApp&&window.getApp();return a&&a.$vm&&a.$vm.$store||null;}catch(e){return null;}}"
                + "function getMI(st){var s=st||getStore();if(!s||!s.state)return null;return(s.state.map&&s.state.map.mapInfo)||s.state.mapInfo||null;}"
                + "function getG(k,st){var s=st||getStore();if(!s||!s.getters)return undefined;if(Object.prototype.hasOwnProperty.call(s.getters,'map/'+k))return s.getters['map/'+k];return s.getters[k];}"
                + "function isRun(st){var g=getG('isStart',st);if(typeof g==='boolean')return g;var m=getMI(st);return !!(m&&Number(m.btnState)>1);}"
                + "function needN(st,hint){var g=Number(getG('pointNum',st))||0;var m=getMI(st);var c=(m&&m.config)||{};var cn=Number(c.point_num)||Number((c.run_line_info||{}).point_num)||0;return Math.max(2,g||cn||Number(hint)||0);}"
                + "function zKey(cfg){if(cfg&&cfg.run_zone_id!=null&&String(cfg.run_zone_id)!=='')return 'id:'+cfg.run_zone_id;if(cfg&&cfg.run_zone_name)return 'name:'+cfg.run_zone_name;return S.zk||'default';}"
                + "function loadRaw(){try{var r=localStorage.getItem('__neu_rf_raw');if(!r)return;var jp=S._JP||JSON.parse;var p=jp(r);if(p&&typeof p==='object'){for(var k in p){if(hasV(p[k])&&!RAW[k])RAW[k]=p[k];}}}catch(e){}}"
                + "function saveRaw(){try{localStorage.setItem('__neu_rf_raw',JSON.stringify(RAW));}catch(e){}}"
                + "function capRaw(zk,list,auth){if(!hasV(list))return null;var cl=[];for(var i=0;i<list.length;i++){if(list[i]&&typeof list[i]==='object'){rec(list[i]);cl.push(clone(list[i]));}}if(!cl.length)return null;var ex0=RAW[zk];if(auth||!ex0||!ex0.length){RAW[zk]=cl;}else{var by={},m=[],u={};for(var j=0;j<cl.length;j++){var k1=nid(cl[j].vena_point_id);if(k1)by[k1]=cl[j];}for(var q=0;q<ex0.length;q++){var k2=nid(ex0[q].vena_point_id);if(k2&&by[k2]){m.push(by[k2]);u[k2]=1;}else{m.push(clone(ex0[q]));if(k2)u[k2]=1;}}for(var w=0;w<cl.length;w++){var k3=nid(cl[w].vena_point_id);if(!k3||!u[k3])m.push(cl[w]);}RAW[zk]=m;}S.zk=zk;saveRaw();return RAW[zk];}"
                + "function filt(raw,st,hint){if(!raw||!raw.length)return{list:[],cut:[]};if(!S.EX.length){return{list:raw.map(clone),cut:[]};}var kept=[],cut=[];for(var i=0;i<raw.length;i++){if(bad(raw[i]))cut.push(nid(raw[i].vena_point_id));else kept.push(clone(raw[i]));}var nd=needN(st,hint);if(cut.length&&raw.length>=nd&&kept.length<nd){S.blocked+=cut.length;return{list:raw.map(clone),cut:[]};}return{list:kept,cut:cut};}"
                + "function isCache(o){return !!(o&&typeof o==='object'&&(o.btnState!==undefined||o.clocks!==undefined||o.allClocks!==undefined));}"
                + "function patch(root,auth0){if(!root||typeof root!=='object')return root;var cached=isCache(root);var frozen=cached&&Number(root.btnState)>1;var auth=auth0&&!cached;"
                + " function walk(o,d,pc){if(!o||typeof o!=='object'||d>6)return;if(Array.isArray(o)){for(var i=0;i<o.length;i++)if(o[i]&&typeof o[i]==='object')walk(o[i],d+1,pc);return;}"
                + "  if(o.run_line_info&&typeof o.run_line_info==='object'&&Array.isArray(o.run_line_info.point_list)&&hasV(o.run_line_info.point_list)){S.PL++;var zk=zKey(o);var rl=capRaw(zk,o.run_line_info.point_list,auth);if(!frozen&&rl&&rl.length){var r=filt(rl,null,o.point_num||o.run_line_info.point_num);o.run_line_info.point_list=r.list;if(r.cut.length)S.removed=r.cut.slice();}return;}"
                + "  if(o.point_list&&Array.isArray(o.point_list)&&hasV(o.point_list)&&(o.point_max_distance1!==undefined||o.point_max_distance2!==undefined||o.log_max_distance!==undefined)){S.PL++;var zk2=zKey(pc);var rl2=capRaw(zk2,o.point_list,auth);if(!frozen&&rl2&&rl2.length){var r2=filt(rl2,null,o.point_num||(pc&&pc.point_num));o.point_list=r2.list;if(r2.cut.length)S.removed=r2.cut.slice();}return;}"
                + "  for(var k in o){if(SKIP[k]||!Object.prototype.hasOwnProperty.call(o,k))continue;var v;try{v=o[k];}catch(e){continue;}if(v&&typeof v==='object'){walk(v,d+1,(o.run_zone_id!==undefined||o.run_zone_name)?o:pc);}else if(typeof v==='string'&&v.length>40&&v.indexOf('vena_point_id')>=0&&v.indexOf('run_line_info')>=0){try{var jp=S._JP||JSON.parse;var sub=jp(v);var pa=auth,pf=frozen;if(isCache(sub)){auth=false;if(Number(sub.btnState)>1)frozen=true;}walk(sub,d+1,pc);auth=pa;frozen=pf;o[k]=JSON.stringify(sub);}catch(e){}}}}"
                + " try{walk(root,0,null);}catch(e){}return root;}"
                + "loadRaw();"
                + "if(!window.__NEU_PARSED){window.__NEU_PARSED=1;try{var _P=JSON.parse;S._JP=_P;JSON.parse=function(t,rv){var r=_P.apply(this,arguments);if(!rv&&typeof t==='string'&&t.indexOf('vena_point_id')>=0&&t.indexOf('run_line_info')>=0){try{patch(r,true);}catch(e){}}return r;};}catch(e){}}"
                + "function syncLS(){try{var jp=S._JP||JSON.parse;for(var i=0;i<localStorage.length;i++){var k=localStorage.key(i);if(!k||k==='__neu_rf_raw')continue;var v=localStorage.getItem(k);if(!v||v.indexOf('run_line_info')<0)continue;var p=jp(v);var b=JSON.stringify(p);patch(p,false);var a=JSON.stringify(p);if(a!==b)localStorage.setItem(k,a);}}catch(e){}}"
                + "function sameIds(a,b){if(!Array.isArray(a)||!Array.isArray(b)||a.length!==b.length)return false;for(var i=0;i<a.length;i++)if(nid(a[i]&&a[i].vena_point_id)!==nid(b[i]&&b[i].vena_point_id))return false;return true;}"
                + "function syncStore(){try{var s=getStore();if(!s)return false;if(!s.__rf2){var oc=s.commit,od=s.dispatch;s.commit=function(t,p){try{if(!S._in&&t==='map/setInfo'&&p&&typeof p==='object'&&p.config)patch(p.config,false);}catch(e){}return oc.apply(this,arguments);};s.dispatch=function(t,p){try{if(t==='map/setMapConfig'&&p&&typeof p==='object')patch(p,true);}catch(e){}return od.apply(this,arguments);};s.__rf2=1;}if(isRun(s))return true;var mi=getMI(s);if(!mi||!mi.config||!mi.config.run_line_info||!Array.isArray(mi.config.run_line_info.point_list))return true;var cfg=mi.config,rli=cfg.run_line_info;var rl=capRaw(zKey(cfg),rli.point_list,false);if(!rl||!rl.length)return true;var res=filt(rl,s,cfg.point_num||rli.point_num);if(!sameIds(rli.point_list,res.list)){var nr=Object.assign({},rli,{point_list:res.list}),nc=Object.assign({},cfg,{run_line_info:nr});S._in=1;try{s.commit('map/setInfo',{config:nc});}finally{S._in=0;}}if(res.cut.length)S.removed=res.cut.slice();var bs=String(getG('btnState',s)||mi.btnState||'0');var free=!!getG('isFreeType',s);var cl=getG('clocks',s)||mi.clocks||[];var needRedraw=false;if(!isRun(s)&&!free&&bs==='1'&&cl.length){var nd=Number(getG('pointNum',s))||0;if(nd>0&&cl.length<nd)needRedraw=true;for(var i=0;i<cl.length;i++)if(bad(cl[i]))needRedraw=true;}if(needRedraw){s.dispatch('map/setClocks');S.redrawn++;}return true;}catch(e){return false;}}"
                + "function pts(){try{var m=getMI();var a=m&&m.config&&m.config.run_line_info&&m.config.run_line_info.point_list;return Array.isArray(a)?a.length:-1;}catch(e){return -2;}}"
                + "function zone(){try{var m=getMI();var c=m&&m.config;return c&&c.run_zone_latlng?JSON.stringify({n:c.run_zone_name,l:c.run_zone_latlng}):'';}catch(e){return 'E';}}"
                + "function report(full){try{window.__NEU_INFO={pts:pts(),removed:S.removed.join(','),seen:Object.keys(S.seen).map(function(k){return k+'='+S.seen[k];}).join(','),vn:S.VN,pl:S.PL,blk:S.blocked,rd:S.redrawn,err:(window.__NEU_E||[]).slice(-3).join('~'),z:full?zone():'',p1:JSON.stringify(PTS)};}catch(e){}}"
                + "syncLS();"
                + "if(S.iv){clearInterval(S.iv);S.iv=0;}"
                + "var n=0;S.iv=setInterval(function(){n++;try{if(document.hidden){clearInterval(S.iv);S.iv=0;report(true);return;}}catch(e){}var ok=syncStore();report(false);if((ok&&(S.removed.length>0||!S.EX.length))||n>=12){clearInterval(S.iv);S.iv=0;report(true);}},1000);"
                + "})();";
    }

    private static boolean isStaticAssetUrl(String urlNoHash) {
        String path = urlNoHash;
        int q = path.indexOf('?');
        if (q >= 0) path = path.substring(0, q);
        String lower = path.toLowerCase(Locale.ROOT);
        if (lower.contains("/static/")) return true;
        for (String ext : STATIC_EXTS) {
            if (lower.endsWith(ext)) return true;
        }
        return false;
    }

    /**
     * 主文档 HTML 改写注入：仅对主框架（isForMainFrame）的 text/html GET 请求生效，
     * 在 </head> 前插入脚本实现 document-start 级极早注入；绝不拦截 JS/CSS/图片等静态资源。
     */
    private WebResourceResponse rewriteDoc(XposedInterface.Chain chain) throws Throwable {
        WebView wv = (WebView) chain.getArg(0);
        WebResourceRequest req = (WebResourceRequest) chain.getArg(1);
        if (wv == null || req == null || req.getUrl() == null) return null;
        // [P0-3] 只拦主框架文档请求，杜绝静态资源被双倍无压缩下载
        if (!req.isForMainFrame()) return null;
        if (!"GET".equalsIgnoreCase(req.getMethod())) return null;

        String u = req.getUrl().toString();
        if (u.contains("#")) u = u.substring(0, u.indexOf('#'));
        if (!u.contains(HOST)) return null;
        if (!u.contains(RUN_PATH)) return null;
        if (isStaticAssetUrl(u)) return null;

        HttpURLConnection c = (HttpURLConnection) new URL(u).openConnection();
        try {
            boolean hasCookie = false;
            Map<String, String> hd = req.getRequestHeaders();
            if (hd != null) {
                for (Map.Entry<String, String> e : hd.entrySet()) {
                    String k = e.getKey();
                    if (k == null) continue;
                    if (k.equalsIgnoreCase("Accept-Encoding") || k.equalsIgnoreCase("Host")
                            || k.equalsIgnoreCase("Connection") || k.equalsIgnoreCase("Content-Length")) continue;
                    if (k.equalsIgnoreCase("Cookie")) hasCookie = true;
                    try { c.setRequestProperty(k, e.getValue()); } catch (Throwable ignored) { }
                }
            }
            if (!hasCookie) {
                try {
                    String cookie = CookieManager.getInstance().getCookie(u);
                    if (cookie != null && !cookie.isEmpty()) {
                        c.setRequestProperty("Cookie", cookie);
                    }
                } catch (Throwable ignored) { }
            }
            c.setConnectTimeout(6000);
            c.setReadTimeout(6000);
            c.setInstanceFollowRedirects(false);
            int code = c.getResponseCode();
            if (code != 200) return null;
            String ct = c.getContentType();
            if (ct == null || !ct.toLowerCase(Locale.ROOT).contains("text/html")) return null;
            InputStream is = c.getInputStream();
            if (is == null) return null;
            ByteArrayOutputStream bo = new ByteArrayOutputStream();
            byte[] buf = new byte[8192];
            int n;
            while ((n = is.read(buf)) > 0) bo.write(buf, 0, n);
            is.close();
            String html = new String(bo.toByteArray(), "UTF-8");
            if (!html.contains("</head>")) return null;
            String tag = "<script>" + script() + "</script>";
            html = html.replace("</head>", tag + "</head>");
            log(Log.INFO, TAG, "doc-rewritten main-frame len=" + html.length());
            return new WebResourceResponse("text/html", "utf-8",
                    new ByteArrayInputStream(html.getBytes("UTF-8")));
        } finally {
            try { c.disconnect(); } catch (Throwable ignored) { }
        }
    }
}

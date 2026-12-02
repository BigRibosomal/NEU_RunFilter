package com.neu.runfilter;

import android.os.Handler;
import android.os.Looper;
import android.util.Log;
import android.webkit.ValueCallback;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebView;

import java.io.ByteArrayInputStream;
import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.URL;
import java.util.Map;

import io.github.libxposed.api.XposedInterface;
import io.github.libxposed.api.XposedModule;
import io.github.libxposed.api.XposedModuleInterface;

/**
 * 乐跑点位过滤（libxposed API 102 / LSPosed 2.x）
 *
 * 在乐跑 H5 页面注入脚本，把指定的 vena 摄像头从打卡点池里剔除。
 * 设计约束：
 *  1) 只在 /bdlp_h5_fitness_test/view/db/ 上动手，绝不碰扫一扫 / e码通 / 门户；
 *  2) 注入脚本必须短命（最多 12 秒或命中即停），不能拖住 WebView 主线程；
 *  3) 配置读取失败时**不做任何排除**，不替用户猜。
 */
public class Hook extends XposedModule {

    private static final String TAG = "RunFilter";
    private static final String HOST = "tybzhtypt.neu.edu.cn";
    private static final String RUN_PATH = "/bdlp_h5_fitness_test/view/db/";
    private static final String CONF = "/data/data/com.sunyt.testdemo/files/runfilter.conf";
    private static final String OFF1 = "/data/data/com.sunyt.testdemo/files/runfilter.off";
    private static final String OFF2 = "/sdcard/runfilter.off";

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

    /** 只保留合法数字 id，其它丢弃（防止脏配置进 JS） */
    private String sanitize(String raw) {
        if (raw == null) return "";
        StringBuilder sb = new StringBuilder();
        for (String piece : raw.split(",")) {
            String s = piece.trim();
            if (s.isEmpty()) continue;
            try { Integer.parseInt(s); } catch (Throwable t) { continue; }
            if (sb.length() > 0) sb.append(',');
            sb.append(s);
        }
        return sb.toString();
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
            log(Log.INFO, TAG, "module loaded, exclude=[" + ex + "] api=102 fw=LSPosed 2.2.2");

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
                log(Log.INFO, TAG, "hooked shouldInterceptRequest");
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

        // 注意：所有可变状态挂在 window.__NEU_ST 上，允许多次注入（SPA 内路由切换）而不重复包装 JSON.parse
        return "(function(){"
                + "var EX=" + ex + ";"
                + "var S=window.__NEU_ST||(window.__NEU_ST={});"
                + "var PTS=window.__NEU_PTS||(window.__NEU_PTS={});"
                + "S.EX=EX;S.removed=[];S.seen={};S.VN=0;S.PL=0;S.budget=0;"
                + "function bad(o){try{return o&&typeof o==='object'&&o.vena_point_id!=null"
                + "&&S.EX.indexOf(parseInt(o.vena_point_id,10))>=0;}catch(e){return false;}}"
                + "function deep(o,d){"
                + " if(!o||typeof o!=='object'||d>9||S.budget>4000)return o;"
                + " S.budget++;"
                + " if(Array.isArray(o)){for(var i=o.length-1;i>=0;i--){var it=o[i];"
                + "  if(bad(it)){S.removed.push(String(it.vena_point_id));o.splice(i,1);continue;}"
                + "  deep(it,d+1);}}"
                + " else{"
                + "  if(o.vena_point_id!=null){S.VN++;var _a=(o.address||o.name||'');"
                + "   S.seen[o.vena_point_id]=_a||1;PTS[o.vena_point_id]=_a+'|'+(o.jingwei||'');}"
                + "  if(o.point_list&&Array.isArray(o.point_list))S.PL++;"
                + "  for(var k in o){if(k==='__ob__')continue;try{deep(o[k],d+1);}catch(e){}}}"
                + " return o;}"
                + "if(!window.__NEU_PARSED){window.__NEU_PARSED=1;"
                + " try{var _P=JSON.parse;JSON.parse=function(){var r=_P.apply(this,arguments);"
                + "  S.budget=0;try{deep(r,0);}catch(e){}return r;};}catch(e){}}"
                + "function find(o,d){if(!o||typeof o!=='object'||d>8)return null;"
                + " if(o.point_list&&Array.isArray(o.point_list))return o.point_list.length;"
                + " for(var k in o){if(k==='__ob__')continue;var v;try{v=o[k];}catch(e){continue;}"
                + "  var r=find(v,d+1);if(r!==null)return r;}return null;}"
                + "function pts(){try{return find(getApp().$vm.$store.state,0);}catch(e){return -2;}}"
                + "function zone(){try{var r=null;"
                + " function w(o,d){if(r||!o||typeof o!=='object'||d>8)return;"
                + "  if(o.run_zone_latlng){r=o;return;}"
                + "  for(var k in o){if(k==='__ob__')continue;try{w(o[k],d+1);}catch(e){}}}"
                + " w(getApp().$vm.$store.state,0);"
                + " if(!r){function w2(c,d){if(r||!c||d>8)return;"
                + "  try{if(c.$data&&c.$data.run_zone_latlng){r=c.$data;return;}}catch(e){}"
                + "  var ch=c.$children||[];for(var i=0;i<ch.length;i++)w2(ch[i],d+1);}w2(getApp().$vm,0);}"
                + " return r?JSON.stringify({n:r.run_zone_name,l:r.run_zone_latlng}):'';}catch(e){return 'E';}}"
                + "function report(full){try{window.__NEU_INFO={"
                 + " pts:pts(),"
                + " removed:S.removed.join(','),"
                + " seen:Object.keys(S.seen).map(function(k){return k+'='+S.seen[k];}).join(','),"
                + " vn:S.VN,pl:S.PL,err:(window.__NEU_E||[]).slice(-3).join('~'),"
                + " z:full?zone():'',p1:JSON.stringify(PTS)};}catch(e){}}"
                + "function hook(){try{var vm=getApp()&&getApp().$vm;if(!vm||!vm.$store)return false;"
                + " var s=vm.$store;"
                + " if(!s.__patched){var od=s.dispatch,oc=s.commit;"
                + "  s.dispatch=function(t,p){if(p&&typeof p==='object'){S.budget=0;deep(p,0);}"
                + "   return od.apply(this,arguments);};"
                + "  s.commit=function(t,p){if(p&&typeof p==='object'){S.budget=0;deep(p,0);}"
                + "   return oc.apply(this,arguments);};"
                + "  s.__patched=1;}"
                + " S.budget=0;deep(s.state,0);return true;}catch(e){return false;}}"
                + "function sweep(){try{var vm=getApp()&&getApp().$vm;if(!vm)return;"
                + " function walk(c,d){if(!c||d>8)return;try{S.budget=0;deep(c.$data,0);}catch(e){}"
                + "  var ch=c.$children||[];for(var i=0;i<ch.length;i++)walk(ch[i],d+1);}walk(vm,0);}catch(e){}}"
                // 有限次数轮询：命中即停、页面不可见即停、最多 12 次
                + "if(S.iv){clearInterval(S.iv);S.iv=0;}"
                + "var n=0;S.iv=setInterval(function(){n++;"
                + " try{if(document.hidden){clearInterval(S.iv);S.iv=0;report(true);return;}}catch(e){}"
                + " try{hook();sweep();}catch(e){}"
                + " try{report(false);}catch(e){}"
                + " if(S.removed.length>0||n>=12){clearInterval(S.iv);S.iv=0;report(true);}},1000);"
                + "})();";
    }

    /** 早期方案：改写 /view/db/ 的 HTML 把脚本塞进 head。默认不启用（保留以便排查） */
    private WebResourceResponse rewriteDoc(XposedInterface.Chain chain) throws Throwable {
        WebView wv = (WebView) chain.getArg(0);
        WebResourceRequest req = (WebResourceRequest) chain.getArg(1);
        if (wv == null || req == null || req.getUrl() == null) return null;
        String u = req.getUrl().toString();
        if (u.contains("#")) u = u.substring(0, u.indexOf('#'));
        if (!u.contains(HOST)) return null;
        if (!u.contains(RUN_PATH)) return null;
        if (!"GET".equalsIgnoreCase(req.getMethod())) return null;

        HttpURLConnection c = (HttpURLConnection) new URL(u).openConnection();
        try {
            Map<String, String> hd = req.getRequestHeaders();
            if (hd != null) {
                for (Map.Entry<String, String> e : hd.entrySet()) {
                    String k = e.getKey();
                    if (k == null) continue;
                    if (k.equalsIgnoreCase("Accept-Encoding") || k.equalsIgnoreCase("Host")
                            || k.equalsIgnoreCase("Connection") || k.equalsIgnoreCase("Content-Length")) continue;
                    try { c.setRequestProperty(k, e.getValue()); } catch (Throwable ignored) { }
                }
            }
            c.setConnectTimeout(8000);
            c.setReadTimeout(8000);
            c.setInstanceFollowRedirects(false);
            int code = c.getResponseCode();
            if (code != 200) return null;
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
            log(Log.INFO, TAG, "doc-rewritten len=" + html.length());
            return new WebResourceResponse("text/html", "utf-8",
                    new ByteArrayInputStream(html.getBytes("UTF-8")));
        } finally {
            try { c.disconnect(); } catch (Throwable ignored) { }
        }
    }
}

package com.neu.runfilter;

import android.app.Activity;
import android.content.SharedPreferences;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.os.SystemClock;
import android.view.Gravity;
import android.view.View;
import android.widget.Button;
import android.widget.CheckBox;
import android.widget.LinearLayout;
import android.widget.ScrollView;
import android.widget.TextView;
import android.widget.Toast;

import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;

/** 乐跑点位过滤：状态面板 + 勾选排除 + 一键重启目标 App */
public class ConfigActivity extends Activity {

    private static final String TAG = "RunFilterCfg";
    private static final long STATUS_INTERVAL_MS = 3000;
    private static final long SU_TIMEOUT_MS = 12000;
    private static final int MAX_SU_OUTPUT_BYTES = 64 * 1024;

    private static final String TARGET_PKG = "com.sunyt.testdemo";
    private static final String TARGET_DIR = "/data/data/" + TARGET_PKG;
    private static final String CONF_PATH = TARGET_DIR + "/files/runfilter.conf";

    private static final String[][] GROUPS = {
            {"浑南校区田径场", "4", "体育场南 41.6529,123.4201", "5", "体育场东 41.6533,123.4207",
                    "6", "体育场北 41.6545,123.4201", "7", "体育场东北 41.6541,123.4207"},
            {"南湖校区五四体育场", "1", "田径场西 41.7670,123.4231", "2", "田径场东南 41.7674,123.4239",
                    "3", "田径场东北 41.7683,123.4240", "8", "田径场东 41.7677,123.4240"},
            {"南湖校区五五体育场", "9", "五五北 41.7662,123.4141", "10", "五五东北 41.7657,123.4147",
                    "11", "五五东南 41.7650,123.4146", "12", "五五南 41.7646,123.4141"}
    };

    private static final String STATUS_SH =
            "u=$(id -u 2>/dev/null)\n"
                    + "echo \"ROOT=$u\"\n"
                    + "echo \"LSPD=$(pidof lspd 2>/dev/null)\"\n"
                    + "echo \"APP=$(pidof " + TARGET_PKG + " 2>/dev/null)\"\n"
                    + "echo \"MOD=$(pm path com.neu.runfilter 2>/dev/null | head -1 | cut -d: -f2)\"\n"
                    + "L=$(ls -t /data/adb/lspd/log/modules_*.log 2>/dev/null | head -1)\n"
                    + "echo \"LOG=$L\"\n"
                    + "awk '/state = /{l=$0} END{print \"RAW=\" l}' \"$L\" 2>/dev/null\n"
                    + "echo \"CONF=$(cat " + CONF_PATH + " 2>/dev/null)\"\n"
                    + "echo \"MT=$(stat -c %y " + CONF_PATH + " 2>/dev/null | cut -c1-19)\"\n";

    private static final int MIN_KEEP_PER_ZONE = 2;

    private final List<CheckBox> boxes = new ArrayList<CheckBox>();
    private final List<String> ids = new ArrayList<String>();
    private final List<List<CheckBox>> groupBoxes = new ArrayList<List<CheckBox>>();
    private final List<TextView> groupHeaders = new ArrayList<TextView>();

    private TextView statusView;
    private final Handler ui = new Handler(Looper.getMainLooper());
    /** 只有界面可见时才轮询，避免退到后台还一直 su */
    private boolean statusVisible;
    /** 单飞：上一次还没回来就不再发新的，避免 su 堆积 */
    private boolean statusInFlight;
    private boolean destroyed;

    private final Runnable poll = new Runnable() {
        @Override
        public void run() {
            refreshStatus();
        }
    };

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);

        SharedPreferences sp = getSharedPreferences(ConfProvider.PREF, MODE_PRIVATE);
        String cur = sp.getString(ConfProvider.KEY, "");
        Set<String> curSet = new HashSet<String>();
        for (String s : cur.split(",")) {
            s = s.trim();
            if (!s.isEmpty()) curSet.add(s);
        }

        int pad = (int) (getResources().getDisplayMetrics().density * 18);
        LinearLayout root = new LinearLayout(this);
        root.setOrientation(LinearLayout.VERTICAL);
        root.setPadding(pad, pad, pad, pad);

        // ---------- 顶部：标题 + 重启按钮 ----------
        LinearLayout bar = new LinearLayout(this);
        bar.setOrientation(LinearLayout.HORIZONTAL);
        bar.setGravity(Gravity.CENTER_VERTICAL);

        TextView title = new TextView(this);
        title.setText("乐跑点位过滤");
        title.setTextSize(22);
        LinearLayout.LayoutParams tlp = new LinearLayout.LayoutParams(0,
                LinearLayout.LayoutParams.WRAP_CONTENT, 1f);
        bar.addView(title, tlp);

        Button restart = new Button(this);
        restart.setText("重启智慧东大");
        restart.setTextSize(13);
        restart.setOnClickListener(new View.OnClickListener() {
            @Override
            public void onClick(View v) {
                doRestart();
            }
        });
        restart.setOnLongClickListener(new View.OnLongClickListener() {
            @Override
            public boolean onLongClick(View v) {
                doClearCache();
                return true;
            }
        });
        bar.addView(restart);
        root.addView(bar);

        // ---------- 状态面板 ----------
        statusView = new TextView(this);
        statusView.setTextSize(13);
        statusView.setPadding(pad, pad / 2, pad, pad / 2);
        statusView.setText("检测中…");
        LinearLayout.LayoutParams slp = new LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT);
        slp.topMargin = pad / 2;
        root.addView(statusView, slp);

        TextView sub = new TextView(this);
        sub.setText("勾选 = 这台摄像头的打卡点不会出现在分配池里");
        sub.setTextSize(13);
        sub.setPadding(0, pad / 2, 0, pad / 2);
        root.addView(sub);

        for (int gIdx = 0; gIdx < GROUPS.length; gIdx++) {
            final int groupIndex = gIdx;
            final String[] g = GROUPS[gIdx];
            final TextView h = new TextView(this);
            h.setTextSize(16);
            h.setPadding(0, pad, 0, pad / 3);
            root.addView(h);
            groupHeaders.add(h);

            final List<CheckBox> curGroup = new ArrayList<CheckBox>();
            groupBoxes.add(curGroup);

            for (int i = 1; i + 1 < g.length; i += 2) {
                String id = g[i];
                final CheckBox cb = new CheckBox(this);
                cb.setText(g[i + 1] + "  ·  vena " + id);
                cb.setTextSize(14);
                cb.setChecked(curSet.contains(id));
                cb.setOnClickListener(new View.OnClickListener() {
                    @Override
                    public void onClick(View v) {
                        if (cb.isChecked() && remainingInGroup(groupIndex) < MIN_KEEP_PER_ZONE) {
                            cb.setChecked(false);
                            Toast.makeText(ConfigActivity.this,
                                    g[0] + "至少需保留 " + MIN_KEEP_PER_ZONE + " 个点位，无法继续排除",
                                    Toast.LENGTH_SHORT).show();
                        }
                        updateGroupHeaders();
                    }
                });
                boxes.add(cb);
                ids.add(id);
                curGroup.add(cb);
                root.addView(cb);
            }
        }
        updateGroupHeaders();

        TextView note = new TextView(this);
        note.setText("改完点保存，重启「智慧东大」后生效（也可以直接点右上角重启）。\n"
                + "长按右上角按钮 = 只清 H5 缓存（保留登录态）。\n"
                + "已启用防呆保护：每个跑区至少保留 2 个点位，避免触发“不在跑区范围内”。\n"
                + "一个都不勾 = 不排除任何摄像头。");
        note.setTextSize(12);
        note.setPadding(0, pad, 0, pad);
        root.addView(note);

        Button save = new Button(this);
        save.setText("保存");
        save.setOnClickListener(new View.OnClickListener() {
            @Override
            public void onClick(View v) {
                for (int gIdx = 0; gIdx < GROUPS.length; gIdx++) {
                    if (remainingInGroup(gIdx) < MIN_KEEP_PER_ZONE) {
                        Toast.makeText(ConfigActivity.this,
                                "保存被拦截：" + GROUPS[gIdx][0] + "至少需保留 " + MIN_KEEP_PER_ZONE + " 个点位",
                                Toast.LENGTH_LONG).show();
                        return;
                    }
                }
                StringBuilder sb = new StringBuilder();
                for (int i = 0; i < boxes.size(); i++) {
                    if (boxes.get(i).isChecked()) {
                        if (sb.length() > 0) sb.append(',');
                        sb.append(ids.get(i));
                    }
                }
                String sane = ConfProvider.sanitize(sb.toString());
                final String val = sane.isEmpty() ? "0" : sane;
                getSharedPreferences(ConfProvider.PREF, MODE_PRIVATE).edit()
                        .putString(ConfProvider.KEY, val).apply();
                writeExternal(val);
                new Thread(new Runnable() {
                    @Override
                    public void run() {
                        final String r = writeToTarget(val);
                        ui.post(new Runnable() {
                            @Override
                            public void run() {
                                if (destroyed) return;
                                Toast.makeText(ConfigActivity.this,
                                        ("0".equals(val) ? "已保存：不排除任何摄像头"
                                                : "已保存：排除 " + val) + "\n" + r,
                                        Toast.LENGTH_LONG).show();
                                refreshStatus();
                            }
                        });
                    }
                }).start();
            }
        });
        LinearLayout.LayoutParams blp = new LinearLayout.LayoutParams(
                LinearLayout.LayoutParams.MATCH_PARENT, LinearLayout.LayoutParams.WRAP_CONTENT);
        blp.topMargin = pad;
        root.addView(save, blp);

        ScrollView sv = new ScrollView(this);
        sv.addView(root);
        setContentView(sv);
    }

    private int remainingInGroup(int groupIndex) {
        List<CheckBox> grp = groupBoxes.get(groupIndex);
        int rem = 0;
        for (CheckBox cb : grp) {
            if (!cb.isChecked()) rem++;
        }
        return rem;
    }

    private void updateGroupHeaders() {
        for (int gIdx = 0; gIdx < GROUPS.length; gIdx++) {
            int total = groupBoxes.get(gIdx).size();
            int rem = remainingInGroup(gIdx);
            groupHeaders.get(gIdx).setText(
                    GROUPS[gIdx][0] + "（可用 " + rem + "/" + total + "，至少留 " + MIN_KEEP_PER_ZONE + "）");
        }
    }

    @Override
    protected void onStart() {
        super.onStart();
        statusVisible = true;
        refreshStatus();
    }

    @Override
    protected void onStop() {
        android.util.Log.i(TAG, "poll paused (onStop)");
        statusVisible = false;
        ui.removeCallbacks(poll);
        super.onStop();
    }

    @Override
    protected void onDestroy() {
        destroyed = true;
        statusVisible = false;
        ui.removeCallbacksAndMessages(null);
        super.onDestroy();
    }

    // ---------------- 状态 ----------------

    private void refreshStatus() {
        if (destroyed || !statusVisible || statusInFlight) return;
        ui.removeCallbacks(poll);
        statusInFlight = true;
        android.util.Log.i(TAG, "poll start");
        new Thread(new Runnable() {
            @Override
            public void run() {
                final Map<String, String> m = runStatus();
                ui.post(new Runnable() {
                    @Override
                    public void run() {
                        statusInFlight = false;
                        android.util.Log.i(TAG, "poll end visible=" + statusVisible);
                        if (destroyed || !statusVisible) return;
                        statusView.setText(renderStatus(m));
                        ui.removeCallbacks(poll);
                        ui.postDelayed(poll, STATUS_INTERVAL_MS);
                    }
                });
            }
        }).start();
    }

    private Map<String, String> runStatus() {
        Map<String, String> m = new HashMap<String, String>();
        String out = runSu(true, STATUS_SH);
        if (out == null || out.trim().isEmpty()) out = runSu(false, STATUS_SH);
        if (out == null) return m;
        for (String line : out.split("\n")) {
            int i = line.indexOf('=');
            if (i > 0) m.put(line.substring(0, i).trim(), line.substring(i + 1).trim());
        }
        return m;
    }

    private String renderStatus(Map<String, String> m) {
        StringBuilder sb = new StringBuilder();
        String root = m.get("ROOT");
        boolean hasRoot = "0".equals(root);
        sb.append(hasRoot ? "✔ Root：已授权 (uid=0)"
                : "✘ Root：未授权" + (root == null || root.isEmpty() ? "（su 无响应）" : "（uid=" + root + "）"));
        sb.append('\n');

        String lspd = m.get("LSPD");
        sb.append(lspd != null && !lspd.isEmpty()
                ? "✔ LSPosed：运行中 (pid " + lspd + ")"
                : "✘ LSPosed：未运行");

        String mod = m.get("MOD");
        sb.append('\n');
        sb.append(mod != null && !mod.isEmpty()
                ? "✔ 模块：已安装"
                : "✘ 模块：未安装（pm 未找到 com.neu.runfilter）");

        String app = m.get("APP");
        boolean appRunning = app != null && !app.isEmpty();
        sb.append('\n');
        sb.append(appRunning ? "● 智慧东大：运行中 (pid " + app + ")" : "○ 智慧东大：未运行");

        String raw = m.get("RAW");
        String ts = null, body = null;
        if (raw != null) {
            int i0 = raw.indexOf("state = ");
            if (i0 >= 0) {
                String rest = raw.substring(i0 + 8).trim();
                int b0 = raw.indexOf('[');
                if (b0 >= 0) {
                    int k = b0 + 1;
                    while (k < raw.length() && raw.charAt(k) == ' ') k++;
                    int b1 = raw.indexOf(' ', k);
                    if (b1 > k) ts = raw.substring(k, b1);
                }
                body = rest.replace("\\\"", "\"");
                if (body.startsWith("\"")) body = body.substring(1);
                if (body.endsWith("\"")) body = body.substring(0, body.length() - 1);
            }
        }
        sb.append('\n');
        if (body != null && body.contains("pts")) {
            String removed = pick(body, "removed");
            String pts = pick(body, "pts");
            String seen = pick(body, "seen");
            sb.append("✔ 注入：已生效");
            if (ts != null) sb.append("  (").append(ts.replace("T", " ")).append(")");
            if (pts != null) sb.append('\n').append("     打卡点池 ").append(pts).append(" 个");
            if (removed != null && removed.length() > 0) sb.append("，已剔除 ").append(removed);
            if (seen != null && seen.length() > 0) sb.append('\n').append("     剩余：").append(shorten(seen, 48));
        } else if (appRunning) {
            sb.append("◐ 注入：等待进入乐跑页（模块只在乐跑 H5 上工作）");
        } else {
            sb.append("○ 注入：未发生（先启动智慧东大并进入校园乐跑）");
        }

        String conf = m.get("CONF");
        sb.append('\n');
        sb.append("当前排除：").append(conf == null || conf.isEmpty() ? "（无）" : conf);
        String mt = m.get("MT");
        sb.append('\n');
        sb.append("上次写入：").append(mt == null || mt.trim().isEmpty() ? "（还没有写入记录）" : mt);
        return sb.toString();
    }

    private static String pick(String json, String key) {
        int i = json.indexOf("\"" + key + "\":");
        if (i < 0) return null;
        int s = i + key.length() + 3;
        if (s >= json.length()) return null;
        char c = json.charAt(s);
        if (c == '"') {
            int e = json.indexOf('"', s + 1);
            return e > s ? json.substring(s + 1, e) : null;
        }
        int e = s;
        while (e < json.length() && "-0123456789".indexOf(json.charAt(e)) >= 0) e++;
        return e > s ? json.substring(s, e) : null;
    }

    private static String shorten(String s, int n) {
        return s.length() <= n ? s : s.substring(0, n) + "…";
    }

    // ---------------- 命令 ----------------

    /** 长按：只清 H5 缓存，不动 Local Storage（登录态与 mapInfo），也不强停 App */
    private void doClearCache() {
        toastShort("正在清理乐跑 H5 缓存…");
        new Thread(new Runnable() {
            @Override
            public void run() {
                String base = TARGET_DIR.replace("/", "\\/");
                String sh = "B=" + TARGET_DIR + "\n"
                        + "rm -rf \"$B/app_webview/Default/Cache\"\n"
                        + "rm -rf \"$B/app_webview/Default/Code Cache\"\n"
                        + "rm -rf \"$B/app_webview/Default/GPUCache\"\n"
                        + "rm -rf \"$B/app_webview/Default/HTTP Cache\"\n"
                        + "rm -rf \"$B/app_webview/Default/Service Worker\"\n"
                        + "rm -rf $B/cache/*\n"
                        + "echo CLEARED\n";
                String out = runSu(true, sh);
                if (out == null || !out.contains("CLEARED")) out = runSu(false, sh);
                // 用「目录是否还在」确认，而不是只看命令输出
                String check = "B=" + TARGET_DIR + "\n"
                        + "n=0\n"
                        + "for d in Cache \"Code Cache\" GPUCache \"HTTP Cache\" \"Service Worker\"; do\n"
                        + "  [ -d \"$B/app_webview/Default/$d\" ] && n=$((n+1))\n"
                        + "done\n"
                        + "echo LEFT=$n\n";
                String verify = runSu(true, check);
                boolean cleared = out != null && out.contains("CLEARED")
                        && verify != null && verify.contains("LEFT=0");
                final String message = cleared
                        ? "缓存已清理，回 App 里重新进校园乐跑即可（登录态保留）"
                        : "未能确认缓存清理成功，请检查 root 授权和应用状态";
                ui.post(new Runnable() {
                    @Override
                    public void run() {
                        if (destroyed) return;
                        Toast.makeText(ConfigActivity.this, message, Toast.LENGTH_LONG).show();
                        refreshStatus();
                    }
                });
            }
        }).start();
    }

    private void doRestart() {
        toastShort("正在重启智慧东大…");
        new Thread(new Runnable() {
            @Override
            public void run() {
                String before = pidOf();
                String sh = "am force-stop " + TARGET_PKG + "\n"
                        + "sleep 1\n"
                        + "am start -n " + TARGET_PKG + "/.MainActivity\n"
                        + "echo STARTED\n";
                String out = runSu(true, sh);
                if (out == null || !out.contains("STARTED")) out = runSu(false, sh);
                boolean started = out != null && out.contains("STARTED");
                // am start 也可能返回 0 但没起来：隔一会儿看 pid
                String after = null;
                for (int i = 0; i < 10 && started; i++) {
                    SystemClock.sleep(700);
                    after = pidOf();
                    if (after != null && !after.isEmpty() && !after.equals(before)) break;
                }
                boolean ok = started && after != null && !after.isEmpty() && !after.equals(before);
                final String message = ok
                        ? "已重启，稍等几秒进入校园乐跑"
                        : "未能确认应用重启成功，请检查 root 授权和应用状态";
                ui.post(new Runnable() {
                    @Override
                    public void run() {
                        if (destroyed) return;
                        Toast.makeText(ConfigActivity.this, message, Toast.LENGTH_LONG).show();
                        refreshStatus();
                    }
                });
            }
        }).start();
    }

    private String pidOf() {
        String out = runSu(true, "pidof " + TARGET_PKG + " 2>/dev/null");
        if (out == null || out.trim().isEmpty()) out = runSu(false, "pidof " + TARGET_PKG + " 2>/dev/null");
        return out == null ? "" : out.trim();
    }

    private void toastShort(final String text) {
        ui.post(new Runnable() {
            @Override
            public void run() {
                if (destroyed) return;
                Toast.makeText(ConfigActivity.this, text, Toast.LENGTH_SHORT).show();
            }
        });
    }

    /**
     * 执行 root 脚本。返回 null 表示失败：su 不存在 / 无授权 / 超时 / 非 0 退出 / 输出超限。
     * 先试 su -M（KernelSU 的 mount master，写入才会真正落到文件系统），失败再退回普通 su。
     */
    private String runSu(boolean mountMaster, String script) {
        String[] cmd = mountMaster
                ? new String[]{"su", "-M", "-c", script}
                : new String[]{"su", "-c", script};
        Process process = null;
        try {
            process = new ProcessBuilder(cmd).redirectErrorStream(true).start();
            process.getOutputStream().close();
            return readSuResult(process);
        } catch (InterruptedException e) {
            Thread.currentThread().interrupt();
            return null;
        } catch (IOException | SecurityException e) {
            android.util.Log.w("RunFilterCfg", "su failed: " + e);
            return null;
        } finally {
            if (process != null) process.destroy();
        }
    }

    private static String readSuResult(Process process) throws IOException, InterruptedException {
        long deadline = SystemClock.elapsedRealtime() + SU_TIMEOUT_MS;
        InputStream input = process.getInputStream();
        ByteArrayOutputStream output = new ByteArrayOutputStream();
        byte[] buffer = new byte[1024];
        while (SystemClock.elapsedRealtime() < deadline) {
            int available = input.available();
            if (available > 0) {
                int count = input.read(buffer, 0, Math.min(buffer.length, available));
                if (count > 0) {
                    if (output.size() + count > MAX_SU_OUTPUT_BYTES) return null;
                    output.write(buffer, 0, count);
                }
                continue;
            }
            int exitCode;
            try {
                exitCode = process.exitValue();
            } catch (IllegalThreadStateException running) {
                Thread.sleep(40);
                continue;
            }
            if (input.available() != 0) continue;
            return exitCode == 0 ? new String(output.toByteArray(), StandardCharsets.UTF_8) : null;
        }
        android.util.Log.w("RunFilterCfg", "su timed out");
        return null;
    }

    // ---------------- 配置写入 ----------------

    private String writeExternal(String val) {
        try {
            java.io.File dir = getExternalFilesDir(null);
            if (dir == null) return "外部存储不可用";
            if (!dir.exists() && !dir.mkdirs()) return "外部目录创建失败";
            java.io.File f = new java.io.File(dir, "exclude.txt");
            java.io.FileOutputStream fo = new java.io.FileOutputStream(f, false);
            fo.write(val.getBytes("UTF-8"));
            fo.flush();
            fo.close();
            return "外部备份 OK";
        } catch (Throwable t) {
            return "外部备份失败：" + t.getClass().getSimpleName();
        }
    }

    private String writeToTarget(String val) {
        String safe = val.replace("'", "").replace("\n", "").replace("\r", "");
        String script = "D=" + TARGET_DIR + "\n"
                + "P=" + CONF_PATH + "\n"
                + "mkdir -p $D/files\n"
                + "OWN=$(stat -c %u:%g $D 2>/dev/null || echo 10354:10354)\n"
                + "printf '%s' '" + safe + "' > $P\n"
                + "chown $OWN $P\n"
                + "chmod 660 $P\n"
                + "chcon --reference=$D/files $P 2>/dev/null || restorecon $P 2>/dev/null\n"
                + "ls -l $P\n"
                + "echo VALUE=$(cat $P)\n"
                + "echo DONE\n";
        String s = runSu(true, script);
        if (s == null || !s.contains("DONE")) s = runSu(false, script);
        android.util.Log.i("RunFilterCfg", "write out=" + s);
        if (s == null || !s.contains("DONE")) return "写入失败（检查 root 授权）";
        int i = s.indexOf("VALUE=");
        String got = i >= 0 ? s.substring(i + 6).trim().split("\\s")[0] : "?";
        if (!got.equals(safe)) return "写入内容不符：期望 " + safe + " 实际 " + got;
        if (s.contains(" root root ") || s.contains(" root:root ")) return "属主仍是 root，目标 App 读不到";
        return "已写入 " + got;
    }
}

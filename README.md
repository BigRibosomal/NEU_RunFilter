# NEU RunFilter · 校园乐跑摄像头点位过滤

东北大学「校园乐跑」的打卡点位过滤工具，两种用法任选其一：

| 方式 | 用在哪 | 需要什么 |
|---|---|---|
| **网页版 + 油猴脚本** | 手机 / 电脑浏览器里的乐跑网页版 | 浏览器 + Tampermonkey，不用 root |
| **安卓 App + LSPosed 模块** | 「智慧东大」App 里的校园乐跑 | 手机已 root + LSPosed |

---

## 它解决什么问题

乐跑的无感打卡会从你所在跑区的摄像头里随机分配点位。有的机位逆光、角度差、镜头脏，跑过去反复扫脸都识别不上，
人已经站在点上了，记录却一直不成功。

这个工具让你在开始跑步之前，**把那几台一直扫不上脸的机位从自己的分配池里剔掉**。
剩下的机位照常分配，你只需要在能用的机位前正常完成打卡即可。

> 只影响自己手机上看到的点位列表；不改服务器数据，不动成绩，也不替任何人打卡。
> 成绩怎么算、算不算数，以学校规则为准。

---

## 方式一 · 网页版 + 油猴脚本（推荐）

网页版在浏览器里跑，所以用油猴脚本最省事：不 root、不装证书、不用开代理，手机和平板都能用。

**装脚本**

1. 浏览器装 [Tampermonkey](https://addons.mozilla.org/firefox/addon/tampermonkey/)（Violentmonkey 也行）。
   手机 Firefox：菜单 → 扩展 → 添加 Tampermonkey；装不上扩展就换 Kiwi / Edge Canary / Cromite，或 Firefox Nightly。
2. 打开安装链接，点「安装」：
   - 国内一般能开的：`https://cdn.jsdelivr.net/gh/BigRibosomal/NEU_RunFilter@main/userscript/RunFilter.user.js`
   - GitHub 直链：`https://raw.githubusercontent.com/BigRibosomal/NEU_RunFilter/main/userscript/RunFilter.user.js`
3. 用 WebVPN 打开乐跑网页版，页面右下角会出现一个 **「点位」** 圆钮，圆钮上的数字就是当前已排除的机位数。

![右下角入口](img/userscript-entry.jpg)

**勾选要排除的机位**

点开圆钮，把一直识别失败的机位打勾，列表按「跑区·方位」排列，勾完立刻生效。

![点位面板](img/userscript-panel.jpg)

- 「清空」= 恢复默认，不再排除任何机位
- 「暂停/恢复」= 临时关掉过滤，不用卸载脚本
- 改完最好重新进一次乐跑页，让点位列表重新下发

---

## 方式二 · 安卓 App + LSPosed 模块

适合手机已经 root、平时用「智慧东大」App 跑步的同学。模块挂在 App 进程里，把过滤做在 App 内部，
不需要浏览器，也不影响 App 的其他功能。

**安装**

1. 构建出 `build\RunFilter.apk`（构建方法见文末），或直接用现成 APK。
2. 安装 APK，在 LSPosed 里启用「乐跑点位过滤」，作用域勾选 **智慧东大**（`com.sunyt.testdemo`）。
3. 首次启用需要重启手机；之后改配置只要把「智慧东大」强制停止再打开。

**使用**

1. 桌面打开「乐跑点位过滤」图标，勾选要排除的摄像头 → 保存（需要给一次 root 权限）。
2. 强制停止「智慧东大」，重新打开，进「校园乐跑」。
3. 分配到的点位里就不会再出现被勾掉的机位了。

模块还带了几个设备端小脚本（需要 root），放在 `scripts\`：

```powershell
adb push build\RunFilter.apk /sdcard/Download/
adb push scripts\*.sh /sdcard/
adb shell su -c "sh /sdcard/deploy.sh /sdcard/Download/RunFilter.apk"   # 安装 + 挂作用域 + 重启目标 App
adb shell su -c "sh /sdcard/setconf.sh 4,6"                             # 直接写排除列表
adb shell su -c "sh /sdcard/state.sh"                                   # 看模块状态
```

---

## 两种方式怎么选

| | 网页版 + 油猴脚本 | 安卓 App + 模块 |
|---|---|---|
| 是否需要 root | 不需要 | 需要 |
| 在哪里用 | 浏览器打开 WebVPN 网页版 | 智慧东大 App |
| 改完怎么生效 | 重进一次乐跑页 | 强制停止 App 再打开 |
| 过滤开关 | 面板「暂停/恢复」 | 取消勾选或卸载模块 |
| 适合谁 | 大多数人 | 已 root、习惯用 App 的人 |

两种方式是同一套规则的两种落地，点位编号完全一致，可以只用一个，也可以都用。

---

## 点位对照表

下表是 2026 年 12 月服务端下发的点位（跑区、编号、方位）。脚本面板里显示的就是这套名字。

| 跑区 | 编号 | 位置 | 编号 | 位置 |
|---|---|---|---|---|
| 浑南校区田径场 | 4 | 体育场南 | 5 | 体育场东 |
| | 6 | 体育场北 | 7 | 体育场东北 |
| 南湖校区五四体育场 | 1 | 田径场西 | 2 | 田径场东南 |
| | 3 | 田径场东北 | 8 | 田径场东 |
| 南湖校区五五体育场 | 9 | 五五北 | 10 | 五五东北 |
| | 11 | 五五东南 | 12 | 五五南 |

---

## 一定要看：每个跑区至少留 2 个

服务端要求每个跑区至少有 2 个可用点位。**如果一个跑区被你勾到只剩 1 个（或全勾掉），会直接判「跑区分配点失败」，跑不了。**

- 脚本面板底部有常驻提示，并会显示当前剩余点位数，少于 2 个会标红。
- 筛机位时留 2 个能用的就行，比如浑南留「东」和「东北」，其余勾掉。

---

## 常见问题

**网页版看不到「点位」圆钮？**
确认当前页面是乐跑页（地址里带 `bdlp_h5_fitness_test`），Tampermonkey 里脚本是启用状态，然后刷新页面。
从 WebVPN 首页一路点进去也可以，脚本对 WebVPN 全域都做了匹配。

**勾了但没变化？**
点位列表是进页面时下发的，改完重新进一次乐跑页；App 端要强制停止再打开。

**勾多了跑不了？**
每个跑区至少留 2 个点，见上一节。

**想临时关掉？**
网页版点面板里的「暂停/恢复」；App 端把勾选取消保存，或者直接在 LSPosed 里停用模块。

**换手机 / 重装浏览器会丢配置吗？**
会。排除列表存在本机浏览器里，换设备重新勾一次即可（就 12 个机位，很快）。

---

## 目录结构

```
NEU_RunFilter/
├─ README.md
├─ LICENSE                  MIT
├─ build.ps1                一键构建模块 APK（不需要 gradle）
├─ module/                  安卓模块源码 + 打包用的 jar / 签名 / 图标资源
├─ scripts/                 设备端脚本：安装、写配置、看状态
├─ userscript/              RunFilter.user.js（网页版油猴脚本）
├─ img/                     README 截图
└─ build/RunFilter.apk      现成的模块安装包
```

---

## 构建模块（可选）

只有想自己改模块代码时才需要。本机需要 JDK 17 和 Android SDK（build-tools 35 / platform android-35）。

```powershell
cd C:\Android\RunFilter
powershell -ExecutionPolicy Bypass -File .\build.ps1
# 产物：build\RunFilter.apk
```

---

## 说明

- 网页版脚本部分以 MIT 协议开源，见 [LICENSE](LICENSE)。
- 上报问题时带上这行信息最快：网页版在控制台执行 `window.RF.dump()` 把结果贴上来；App 端贴 `adb shell su -c "sh /sdcard/state.sh"` 的输出。
- 欢迎提 PR 补充新跑区、新点位，或者报「某个机位其实能用 / 某个机位也扫不上」。

# NEU RunFilter | 校园乐跑摄像头点位过滤

东北大学校园乐跑的打卡点位过滤工具，两种用法任选其一：

| 方式 | 作用位置 | 要求 |
|---|---|---|
| **网页版 + 油猴脚本** | 手机浏览器里的乐跑网页版 | 浏览器 + Tampermonkey|
| **LSPosed 模块** | 智慧东大App 里的校园乐跑 |  Root + LSPosed |

---

## 一、项目背景

乐跑扫脸打卡会从你所在跑区的摄像头里随机分配点位。众所周知，有的司凤机位反复扫脸都识别不上。作者在浑南田径场北摄像头站了半小时也没打上卡，一怒之下借助DSH制作了本工具。

这个工具能让你**把一直扫不上你的脸的机位从自己的分配池里排除掉**，剩下的机位照常分配，你只需要在能用的机位前正常完成打卡即可。

**声明**：本工具不会收集任何个人信息或修改任何服务端数据。打卡点位仍来自服务端下发的合法点位池，坐标、时间、轨迹、人脸抓拍都来自你的真实操作。学校后台看到的跑步信息是**完全正常**的，顶多只会发现你长期只使用其中的一部分点位（如果真的有人会查的话……）若你的跑步成绩无效，请找其他原因，这与本工具无关。

---

## 二、安装方法

### 方式一：浏览器 + Tampermonkey

**装脚本**

1. 浏览器装 [Tampermonkey](https://addons.mozilla.org/firefox/addon/tampermonkey/)（Violentmonkey 也行）。
   推荐使用手机 Firefox(或者其他能安装脚本的手机浏览器)：菜单 → 扩展 → 寻找更多扩展 → 搜索Tampermonkey
2. 打开安装链接并安装：
   - GitHub 直链：`https://raw.githubusercontent.com/BigRibosomal/NEU_RunFilter/main/userscript/RunFilter.user.js`
3. 用 WebVPN 打开乐跑网页版（[资源访问与控制系统](https://webvpn.neu.edu.cn/m/portal) → 一号通门户 → 搜索框搜索“校园乐跑”，点击进入），页面右下角会出现一个 **点位** 圆钮，圆钮上的数字就是当前已排除的机位数。

![右下角入口](img/userscript-entry.jpg)

**勾选要排除的机位**

点开圆钮，把你觉得不好使机位打勾，列表按跑区·方位排列。

![点位面板](img/userscript-panel.jpg)

- 清空： 恢复默认配置，不再排除任何机位
- 暂停/恢复：临时关掉过滤，不用卸载脚本
- 改完最好重新进一次乐跑页，让点位列表重新下发

---

### 方式二：安卓 App + LSPosed 模块

适合手机已经 root、平时喜欢用智慧东大App 跑步的同学。

**安装**

1. 构建出 `build\RunFilter.apk`（构建方法见文末），或直接用提供的 APK
2. 安装 APK，在 LSPosed 里启用乐跑点位过滤，作用域勾选 **智慧东大**（`com.sunyt.testdemo`）
3. 首次启用需要重启手机，之后改配置只要把智慧东大强制停止再重新启动
4. 在你的Root管理器里授予app超级用户权限

**使用**

1. 打开乐跑点位过滤app，勾选要排除的摄像头 → 保存
2. 强制停止智慧东大，重新打开进入校园乐跑
3. 分配到的点位里就不会再出现你已经勾选的机位了

模块还带了几个设备端小脚本（需要 root）在 `scripts\`：

```powershell
adb push build\RunFilter.apk /sdcard/Download/
adb push scripts\*.sh /sdcard/
adb shell su -c "sh /sdcard/deploy.sh /sdcard/Download/RunFilter.apk"   # 安装 + 挂作用域 + 重启目标 App
adb shell su -c "sh /sdcard/setconf.sh 4,6"                             # 直接写排除列表
adb shell su -c "sh /sdcard/state.sh"                                   # 看模块状态
```

---


## 三、现点位对照表

下表是 2026 年 12 月服务端下发的点位（跑区、编号、方位）

| 跑区 | 编号 | 位置 | 编号 | 位置 |
|---|---|---|---|---|
| 浑南校区田径场 | 4 | 体育场南 | 5 | 体育场东 |
| | 6 | 体育场北 | 7 | 体育场东北 |
| 南湖校区五四体育场 | 1 | 田径场西 | 2 | 田径场东南 |
| | 3 | 田径场东北 | 8 | 田径场东 |
| 南湖校区五五体育场 | 9 | 五五北 | 10 | 五五东北 |
| | 11 | 五五东南 | 12 | 五五南 |

---

## 四、注意事项

服务端要求每个跑区至少有 2 个可用点位。**如果一个跑区被你勾到只剩 1 个（或全勾掉），会出现提示：当前不在跑区范围内**，只能进行自由跑（不计入有效里程）。

---

## 五、目录结构

```
NEU_RunFilter/
├─ README.md
├─ LICENSE                  MIT
├─ build.ps1                一键构建模块 APK（不需要 gradle）
├─ module/                  安卓模块源码 + 打包用的 jar / 签名 / 图标资源
├─ scripts/                 设备端脚本：安装、写配置、看状态
├─ userscript/              RunFilter.user.js（网页版油猴脚本）
├─ img/                     README 截图
└─ build/RunFilter.apk      模块安装包
```

---

## 六、构建模块（可选）

只有想自己改模块代码时才需要。本机需要 JDK 17 和 Android SDK（build-tools 35 / platform android-35）。

```powershell
cd C:\Android\RunFilter
powershell -ExecutionPolicy Bypass -File .\build.ps1
# 产物：build\RunFilter.apk
```

---

## 说明

- 网页版脚本部分以 MIT 协议开源，见 [LICENSE](LICENSE)
- 如有问题，欢迎上报，上报问题时请带上这行信息：网页版在控制台执行 `window.RF.dump()` 的结果；App 端 `adb shell su -c "sh /sdcard/state.sh"` 的输出
- 欢迎提 PR 补充！

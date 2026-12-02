#!/system/bin/sh
# 安装/更新模块，并挂到 LSPosed 上（需要 root）
# 用法: sh deploy.sh [apk路径]
set -e
APK="${1:-/sdcard/Download/RunFilter.apk}"
PKG=com.neu.runfilter
TARGET=com.sunyt.testdemo

echo "== install $APK"
pm install -r "$APK"

echo "== 登记到 LSPosed 并设置作用域"
DB=/data/adb/lspd/config/modules_config.db
if [ -f "$DB" ]; then
  sqlite3 "$DB" "INSERT OR REPLACE INTO modules(module_pkg_name,apk_path) VALUES('$PKG','$APK');" 2>/dev/null || true
  sqlite3 "$DB" "INSERT OR REPLACE INTO modules_state(module_pkg_name,user_id,enabled,scope_request_blocked) VALUES('$PKG',0,1,0);" 2>/dev/null || true
  sqlite3 "$DB" "INSERT OR IGNORE INTO scope(module_pkg_name,app_pkg_name,user_id) VALUES('$PKG','$TARGET',0);" 2>/dev/null || true
  echo "   作用域 -> $(sqlite3 "$DB" "SELECT app_pkg_name FROM scope WHERE module_pkg_name='$PKG';" 2>/dev/null)"
else
  echo "   !! 找不到 $DB，请手动在 LSPosed 里启用并勾选应用"
fi

echo "== 重启目标应用"
am force-stop $TARGET
am start -n $TARGET/.MainActivity >/dev/null
echo "done"

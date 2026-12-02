#!/system/bin/sh
# 看模块是否加载成功 + 最近几次过滤状态。需要 root
L=$(ls -t /data/adb/lspd/log/modules_*.log 2>/dev/null | head -1)
[ -z "$L" ] && { echo "no lspd log"; exit 1; }
echo "log: $L"
echo "-- module loaded --"
grep -a "module loaded" "$L" | tail -1
echo "-- state (pts= vn=) --"
grep -a "state = " "$L" | tail -3

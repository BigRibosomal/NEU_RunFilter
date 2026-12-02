#!/system/bin/sh
# 写入排除列表（vena 编号，逗号分隔）。需要 root
# 用法: sh setconf.sh "6"      排除体育场北
#       sh setconf.sh "4,6"    排除南 + 北
#       sh setconf.sh ""       不排除任何点位
VAL="$1"
DIR=/data/data/com.sunyt.testdemo/files
P=$DIR/runfilter.conf
mkdir -p $DIR
printf '%s' "$VAL" > $P
UID_GID=$(stat -c %u:%g $DIR)
chown "$UID_GID" $P
chmod 660 $P
chcon --reference=$DIR $P 2>/dev/null
echo "conf=$(cat $P)"
echo "owner=$(ls -l $P | awk '{print $3":"$4, $1}')"

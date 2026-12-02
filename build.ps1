$ErrorActionPreference = "Stop"

# 乐跑点位过滤 —— 无 gradle 构建脚本
# 产物: build\RunFilter.apk

$SDK = "C:\Users\BigRibosomal\AppData\Local\Android\Sdk"
$BT  = "$SDK\build-tools\35.0.0"
$AJ  = "$SDK\platforms\android-35\android.jar"
$JDK = "C:\Program Files\Eclipse Adoptium\jdk-17.0.20.101-hotspot"

$ROOT = $PSScriptRoot
$MOD  = "$ROOT\module"
$OUT  = "$ROOT\build\out"
$APK  = "$ROOT\build\RunFilter.apk"

Remove-Item -Recurse -Force "$OUT\*" -ErrorAction SilentlyContinue
New-Item -ItemType Directory -Force "$OUT\cls", "$OUT\dex" | Out-Null

Write-Host "== 1. compile (libxposed api 102)"
$src = Get-ChildItem -Recurse -Filter *.java "$MOD\src" | ForEach-Object { $_.FullName }
& "$JDK\bin\javac.exe" -nowarn -encoding UTF-8 -source 8 -target 8 `
    -bootclasspath $AJ -cp "$MOD\libxposed.jar" -d "$OUT\cls" $src
if ($LASTEXITCODE -ne 0) { throw "javac failed" }

Write-Host "== 2. d8 -> classes.dex"
& "$JDK\bin\jar.exe" cf "$OUT\classes.jar" -C "$OUT\cls" .
& "$BT\d8.bat" --release --min-api 24 --lib $AJ --lib "$MOD\libxposed.jar" --output "$OUT\dex" "$OUT\classes.jar"
if ($LASTEXITCODE -ne 0) { throw "d8 failed" }

Write-Host "== 3. aapt2"
& "$BT\aapt2.exe" compile --dir "$MOD\res" -o "$OUT\res.zip"
& "$BT\aapt2.exe" link -o "$OUT\base.apk" -I $AJ `
    --manifest "$MOD\AndroidManifest.xml" `
    -R "$OUT\res.zip" -A "$MOD\assets" `
    --min-sdk-version 24 --target-sdk-version 34 --auto-add-overlay
if ($LASTEXITCODE -ne 0) { throw "aapt2 link failed" }

Write-Host "== 4. pack dex + libxposed metadata"
$packPy = "$OUT\pack.py"
@"
import zipfile, shutil, os
OUT = r'$OUT'
src = os.path.join(OUT, 'base.apk')
dst = os.path.join(OUT, 'unsigned.apk')
shutil.copyfile(src, dst)
with zipfile.ZipFile(dst, 'a', zipfile.ZIP_DEFLATED) as z:
    z.write(os.path.join(OUT, 'dex', 'classes.dex'), 'classes.dex')
    z.writestr('META-INF/xposed/java_init.list', 'com.neu.runfilter.Hook\n')
    z.writestr('META-INF/xposed/module.prop',
               'minApiVersion=101\ntargetApiVersion=102\nname=乐跑点位过滤\n'
               'description=按 vena 摄像头过滤乐跑打卡点池\n')
print('packed', os.path.getsize(dst))
"@ | Set-Content -Encoding utf8 $packPy
python $packPy
if ($LASTEXITCODE -ne 0) { throw "pack failed" }

Write-Host "== 5. align + sign"
$KS = "$MOD\debug.keystore"
& "$BT\zipalign.exe" -f -p 4 "$OUT\unsigned.apk" "$OUT\aligned.apk"
& "$BT\apksigner.bat" sign --ks $KS --ks-pass pass:android --key-pass pass:android `
    --out $APK "$OUT\aligned.apk"
Get-Item $APK | Select-Object FullName, Length

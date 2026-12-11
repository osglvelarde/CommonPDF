#!/usr/bin/env bash
# Cross-builds the CommonPDF app, the legacy Acrobat plug-in (.api), the UI and the Windows installers
# on Linux with MinGW-w64 and NSIS. Output goes to dist/.
set -euo pipefail

ROOT="$(cd "$(dirname "$0")" && pwd)"
cd "$ROOT"
VERSION="$(tr -d "[:space:]" < VERSION)"
BUILD="$ROOT/build"
DIST="$ROOT/dist"
SDK="$ROOT/third_party/acrobat-sdk"
WV2="$ROOT/third_party/webview2/build/native"

STEP="${1:-all}"

need() { command -v "$1" >/dev/null || { echo "missing tool: $1" >&2; exit 1; }; }

build_core_tests() {
    need g++
    mkdir -p "$BUILD/tests"
    g++ -std=c++20 -O1 -Wall -Wextra -Icore/include core/src/*.cpp core/tests/test_core.cpp -o "$BUILD/tests/test_core"
    "$BUILD/tests/test_core"
}

build_plugin_arch() {
    local arch="$1" triple ldarch=""
    case "$arch" in
        x64) triple=x86_64-w64-mingw32 ;;
        x86) triple=i686-w64-mingw32; ldarch="-Wl,--enable-stdcall-fixup" ;;
    esac
    need "$triple-g++-posix"
    [ -d "$SDK/API" ] || { echo "Acrobat SDK headers missing: run third_party/fetch.sh" >&2; exit 1; }
    local out="$BUILD/plugin/$arch"
    mkdir -p "$out"
    local defs="-DWIN_ENV=1 -DWIN_PLATFORM=1 -DWIN32=1 -DWINDOWS=1 -DPLUGIN=1 -DUNICODE -D_UNICODE -DWIN32_LEAN_AND_MEAN -DNOMINMAX -DREMEDIATE_VERSION=\"$VERSION\""
    local inc="-isystem third_party/case-shim/$arch -isystem $SDK/API -isystem $SDK/SDK -isystem $WV2/include -Icore/include"
    local cflags="-O2 -g0 -fno-strict-aliasing -Wno-unknown-pragmas -Wno-attributes"
    "$triple-gcc-posix" $defs -DPDMETADATA_HFT=1 -DPDMetadataHFT_VERSION_6=0x00060000 $inc $cflags -w -c "$SDK/API/PIMain.c" -o "$out/PIMain.o"
    local objs=("$out/PIMain.o")
    for src in plugin/src/*.cpp core/src/*.cpp; do
        local obj="$out/$(basename "${src%.cpp}").o"
        "$triple-g++-posix" -std=c++20 $defs $inc $cflags -Wall -Wno-unused-parameter -Wno-missing-field-initializers -c "$src" -o "$obj"
        objs+=("$obj")
    done
    "$triple-g++-posix" -shared -o "$out/Remediate.api" "${objs[@]}" plugin/Remediate.def \
        -static -static-libgcc -static-libstdc++ -Wl,--subsystem,windows -Wl,--kill-at $ldarch \
        -lole32 -loleaut32 -luuid -lshell32 -lshlwapi -luser32 -lgdi32 -ladvapi32
    "$triple-strip" "$out/Remediate.api"
    cp "$WV2/$arch/WebView2Loader.dll" "$out/"
    echo "plug-in ($arch): $out/Remediate.api"
}

build_plugin() {
    build_plugin_arch x64
    build_plugin_arch x86
}

build_app() {
    local cxx="${MINGW_CXX:-x86_64-w64-mingw32-g++-posix}"
    local windres="${MINGW_WINDRES:-x86_64-w64-mingw32-windres}"
    local strip="${MINGW_STRIP:-x86_64-w64-mingw32-strip}"
    need "$cxx"
    need "$windres"
    need "$strip"
    local out="$BUILD/app"
    mkdir -p "$out/ui"
    IFS=. read -r vmaj vmin vpat <<< "$VERSION"
    printf '#define VER_MAJOR %s\n#define VER_MINOR %s\n#define VER_PATCH %s\n#define VER_STRING "%s"\n' "$vmaj" "$vmin" "$vpat" "$VERSION" > "$out/version.h"
    "$windres" -I "$out" -I app/native app/native/app.rc -O coff -o "$out/app.res"
    "$cxx" -std=c++20 -O2 -g0 -municode -DUNICODE -D_UNICODE -DWIN32_LEAN_AND_MEAN -DNOMINMAX \
        -DCOMMONPDF_VERSION="\"$VERSION\"" -isystem third_party/case-shim/x64 -isystem "$WV2/include" -Icore/include -Wall -Wno-unused-parameter -Wno-missing-field-initializers \
        app/native/main.cpp core/src/json.cpp core/src/utf.cpp "$out/app.res" -o "$out/CommonPDF.exe" \
        -static -static-libgcc -static-libstdc++ -mwindows \
        -lole32 -loleaut32 -luuid -lshell32 -lshlwapi -luser32 -lgdi32 -ladvapi32 -lcomdlg32 -lwinhttp
    "$strip" "$out/CommonPDF.exe"
    cp "$WV2/x64/WebView2Loader.dll" "$out/"
    cp panel/dist/index.html "$out/ui/index.html"
    [ -f third_party/verapdf/verapdf.exe ] || { echo "missing bundled validator: third_party/verapdf/verapdf.exe" >&2; exit 1; }
    rm -rf "$out/verapdf"
    cp -R third_party/verapdf "$out/verapdf"
    echo "app: $out/CommonPDF.exe"
}

build_app_installer() {
    need makensis
    mkdir -p "$DIST"
    sign_file "$BUILD/app/CommonPDF.exe"
    makensis -V2 -DVERSION="$VERSION" -DROOT="$ROOT" -DOUTFILE="$DIST/CommonPDF-Setup-$VERSION.exe" installer/commonpdf.nsi
    sign_file "$DIST/CommonPDF-Setup-$VERSION.exe"
    local portable="$DIST/CommonPDF-$VERSION-portable.zip"
    rm -f "$portable"
    if command -v zip >/dev/null; then
        (cd "$BUILD/app" && zip -qr "$portable" CommonPDF.exe WebView2Loader.dll ui verapdf)
    elif command -v powershell.exe >/dev/null; then
        local winout winapp
        winout="$(wslpath -w "$portable")"
        winapp="$(wslpath -w "$BUILD/app")"
        powershell.exe -NoProfile -Command "Compress-Archive -Path '$winapp\\CommonPDF.exe','$winapp\\WebView2Loader.dll','$winapp\\ui','$winapp\\verapdf' -DestinationPath '$winout' -Force"
    else
        echo "missing tool: zip (or powershell.exe fallback)" >&2
        exit 1
    fi
    echo "installer: $DIST/CommonPDF-Setup-$VERSION.exe"
    echo "portable: $DIST/CommonPDF-$VERSION-portable.zip"
}

build_panel() {
    need npm
    (cd panel && { [ -d node_modules ] || npm ci; } && npm run build)
    echo "panel: panel/dist/index.html"
}

sign_file() {
    local file="$1"
    [ -n "${REMEDIATE_SIGN_PFX:-}" ] || return 0
    need osslsigncode
    osslsigncode sign -pkcs12 "$REMEDIATE_SIGN_PFX" ${REMEDIATE_SIGN_PASS:+-pass "$REMEDIATE_SIGN_PASS"} \
        -n "Remediate for Acrobat" -t "${REMEDIATE_SIGN_TIMESTAMP:-http://timestamp.digicert.com}" -h sha256 \
        -in "$file" -out "$file.signed"
    mv "$file.signed" "$file"
    echo "signed: $file"
}

build_installer() {
    need makensis
    mkdir -p "$DIST"
    sign_file "$BUILD/plugin/x64/Remediate.api"
    sign_file "$BUILD/plugin/x86/Remediate.api"
    makensis -V2 -DVERSION="$VERSION" -DROOT="$ROOT" -DOUTFILE="$DIST/Remediate-Setup-$VERSION.exe" installer/remediate.nsi
    sign_file "$DIST/Remediate-Setup-$VERSION.exe"
    echo "installer: $DIST/Remediate-Setup-$VERSION.exe"
}

case "$STEP" in
    tests) build_core_tests ;;
    app) build_panel; build_app; build_app_installer ;;
    plugin) build_plugin ;;
    panel) build_panel ;;
    installer) build_installer ;;
    all) build_core_tests; build_panel; build_app; build_app_installer; build_plugin; build_installer ;;
    *) echo "usage: $0 [all|app|tests|plugin|panel|installer]" >&2; exit 2 ;;
esac

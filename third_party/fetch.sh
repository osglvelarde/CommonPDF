#!/usr/bin/env bash
# Fetches build-time dependencies that are not committed:
#   acrobat-sdk/  Acrobat SDK headers (API/, SDK/)
#   webview2/     Microsoft.Web.WebView2 NuGet package (headers + WebView2Loader.dll)
#   case-shim/    case-insensitive include aliases for MinGW on Linux
#
# For production builds, replace acrobat-sdk/ with the headers from the official
# Acrobat SDK download (developer.adobe.com, Adobe login required); the layout is the same.
set -euo pipefail
cd "$(dirname "$0")"

SDK_REPO="https://github.com/yksen/acrobat-plugin-cmake-template"
SDK_REV="192f7bfdf9a3cf2c9f40f5c718785b326d5e4d8f"
WEBVIEW2_VERSION="1.0.4370.26"

if [ ! -d acrobat-sdk/API ]; then
    tmp="$(mktemp -d)"
    git clone -q "$SDK_REPO" "$tmp/sdk"
    git -C "$tmp/sdk" checkout -q "$SDK_REV"
    mkdir -p acrobat-sdk
    cp -r "$tmp/sdk/lib/acrobat-sdk/Headers/API" "$tmp/sdk/lib/acrobat-sdk/Headers/SDK" acrobat-sdk/
    rm -rf "$tmp"
fi

# The SDK includes headers with inconsistent case; add lowercase aliases.
for dir in acrobat-sdk/API acrobat-sdk/SDK; do
    for f in "$dir"/*; do
        [ -L "$f" ] && continue
        base="$(basename "$f")"
        lower="$(echo "$base" | tr '[:upper:]' '[:lower:]')"
        [ "$base" != "$lower" ] && [ ! -e "$dir/$lower" ] && ln -s "$base" "$dir/$lower"
    done
done

if [ ! -f webview2/build/native/include/WebView2.h ]; then
    mkdir -p webview2
    curl -fsSL "https://www.nuget.org/api/v2/package/Microsoft.Web.WebView2/$WEBVIEW2_VERSION" -o webview2/pkg.zip
    (cd webview2 && unzip -q -o pkg.zip && rm pkg.zip)
fi

for pair in x64:x86_64-w64-mingw32 x86:i686-w64-mingw32; do
    arch="${pair%%:*}"
    mingw_inc="/usr/${pair#*:}/include"
    rm -f case-shim/*.h
    mkdir -p "case-shim/$arch"
    ln -sf "$mingw_inc/windows.h" "case-shim/$arch/Windows.h"
    ln -sf "$mingw_inc/eventtoken.h" "case-shim/$arch/EventToken.h"
done

echo "third_party ready"

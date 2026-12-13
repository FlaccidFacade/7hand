#!/usr/bin/env bash
# Packs dist/7hand-offline.html into an installable Android app, dist/7hand.apk, without Gradle:
# aapt2, javac, d8, zipalign and apksigner from the Android SDK build tools turn android/ plus the page into an APK.
#
#   npm run build:offline                         # the game as one HTML file
#   npm run build:apk                             # wraps it in the Android shell in android/
#   npm run build:apk -- --accept-sdk-license     # first run only: also downloads the missing SDK pieces
#
# Needs a JDK 17+ (javac, keytool) and Android SDK platform 34 + build-tools 34.0.0, taken from $ANDROID_HOME or
# downloaded to ~/.cache/7hand-android/sdk. The download accepts the Android SDK license
# (https://developer.android.com/studio/terms) on your behalf, so it only happens with --accept-sdk-license.
# The APK is signed with ~/.android/7hand.keystore (created on first use). Keep that file to update the installed
# app in place; with a different key, uninstall the old app first, which also clears its saved games.

set -euo pipefail

PLATFORM=34
BUILD_TOOLS=34.0.0
MIN_SDK=30
CMDLINE_TOOLS_ZIP=commandlinetools-linux-10406996_latest.zip
CMDLINE_TOOLS_SHA1=87b485c7283cba69e41c10f05bf832d2fd691552

frontend="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
project="$frontend/android"
page="$frontend/dist/7hand-offline.html"
apk="$frontend/dist/7hand.apk"
sdk="${ANDROID_HOME:-${ANDROID_SDK_ROOT:-$HOME/.cache/7hand-android/sdk}}"
keystore="${SEVENHAND_KEYSTORE:-$HOME/.android/7hand.keystore}"
accept_license=0

fail() {
  echo "build-apk: $*" >&2
  exit 1
}

for arg in "$@"; do
  case "$arg" in
    --accept-sdk-license) accept_license=1 ;;
    -h | --help)
      sed -n '2,/^$/p' "${BASH_SOURCE[0]}" | sed 's/^# \{0,1\}//'
      exit 0
      ;;
    *) fail "unknown option: $arg" ;;
  esac
done

[ -f "$page" ] || fail "$page not found; run 'npm run build:offline' first"
for tool in javac keytool java python3 unzip; do
  command -v "$tool" > /dev/null || fail "$tool is required (install a JDK 17+ and python3)"
done
jdk_major="$(javac -version 2>&1 | sed -E 's/^javac ([0-9]+).*/\1/')"
[ "$jdk_major" -ge 17 ] 2> /dev/null || fail "a JDK 17 or newer is required (found: $(javac -version 2>&1))"

bt="$sdk/build-tools/$BUILD_TOOLS"
android_jar="$sdk/platforms/android-$PLATFORM/android.jar"

install_sdk() {
  [ "$accept_license" = 1 ] || fail "Android SDK platform $PLATFORM and build-tools $BUILD_TOOLS are missing from $sdk.
Run again with --accept-sdk-license to download them (that accepts the Android SDK license,
https://developer.android.com/studio/terms), or set ANDROID_HOME to an SDK that has them."
  command -v curl > /dev/null || fail "curl is required to download the SDK"
  local manager="$sdk/cmdline-tools/latest/bin/sdkmanager"
  if [ ! -x "$manager" ]; then
    [ ! -e "$sdk/cmdline-tools/latest" ] || fail "$sdk/cmdline-tools/latest exists but has no bin/sdkmanager"
    local tmp
    tmp="$(mktemp -d)"
    echo "Downloading the Android command-line tools..."
    curl -fL --retry 3 -o "$tmp/tools.zip" "https://dl.google.com/android/repository/$CMDLINE_TOOLS_ZIP"
    echo "$CMDLINE_TOOLS_SHA1  $tmp/tools.zip" | sha1sum -c --quiet - || fail "the command-line tools download is corrupt"
    unzip -q "$tmp/tools.zip" -d "$tmp"
    mkdir -p "$sdk/cmdline-tools"
    mv "$tmp/cmdline-tools" "$sdk/cmdline-tools/latest"
    rm -rf "$tmp"
  fi
  yes | "$manager" --sdk_root="$sdk" --licenses > /dev/null || true
  "$manager" --sdk_root="$sdk" "platforms;android-$PLATFORM" "build-tools;$BUILD_TOOLS"
}

if [ ! -x "$bt/aapt2" ] || [ ! -f "$android_jar" ]; then
  install_sdk
fi
[ -x "$bt/aapt2" ] && [ -f "$android_jar" ] || fail "the Android SDK in $sdk is still missing platform $PLATFORM or build-tools $BUILD_TOOLS"

if [ ! -f "$keystore" ]; then
  echo "Creating the signing key $keystore"
  mkdir -p "$(dirname "$keystore")"
  keytool -genkeypair -keystore "$keystore" -storepass android -keypass android -alias 7hand \
    -keyalg RSA -keysize 2048 -validity 10000 -dname "CN=7hand,O=7hand,C=US" > /dev/null
fi

work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT
mkdir -p "$work/assets" "$work/classes" "$work/dex" "$work/res/drawable-nodpi"
cp -R "$project/res/." "$work/res/"
# The launcher icon reuses the site's artwork rather than keeping a second copy in android/
cp "$frontend/public/playing-cards.png" "$work/res/drawable-nodpi/playing_cards.png"
cp "$page" "$work/assets/index.html"

# A newer version code on every build lets a rebuilt APK install over the old one
"$bt/aapt2" compile --dir "$work/res" -o "$work/res.zip"
"$bt/aapt2" link -o "$work/base.apk" -I "$android_jar" --manifest "$project/AndroidManifest.xml" \
  --min-sdk-version "$MIN_SDK" --target-sdk-version "$PLATFORM" \
  --version-code "$(date +%s)" --version-name "$(date +%Y.%m.%d)" \
  -A "$work/assets" "$work/res.zip"

find "$project/src" -name '*.java' > "$work/sources.txt"
# -parameters: JDK 21's javac leaves the implicit outer-instance parameter of inner classes unnamed,
# which the d8 in build-tools 34 crashes on
javac --release 11 -parameters -classpath "$android_jar" -d "$work/classes" "@$work/sources.txt"
# shellcheck disable=SC2046
"$bt/d8" --release --min-api "$MIN_SDK" --lib "$android_jar" --output "$work/dex" $(find "$work/classes" -name '*.class')

# Adding the dex to the archive in append mode leaves the entries aapt2 wrote untouched
python3 - "$work/base.apk" "$work/dex/classes.dex" << 'PY'
import sys, zipfile

with zipfile.ZipFile(sys.argv[1], "a") as archive:
    archive.write(sys.argv[2], "classes.dex", zipfile.ZIP_DEFLATED)
PY

"$bt/zipalign" -f -p 4 "$work/base.apk" "$work/aligned.apk"
mkdir -p "$(dirname "$apk")"
rm -f "$apk" "$apk.idsig"
"$bt/apksigner" sign --ks "$keystore" --ks-pass pass:android --key-pass pass:android --ks-key-alias 7hand \
  --v4-signing-enabled false --out "$apk" "$work/aligned.apk"
"$bt/apksigner" verify "$apk"
# Android 11+ refuses apps whose resource table is compressed
unzip -v "$apk" resources.arsc | grep -q ' Stored ' || fail "resources.arsc is compressed, so Android would refuse to install the app"

echo "Wrote $apk ($(($(stat -c %s "$apk") / 1024)) kB)"
echo "Copy it to the phone and open it there to install; Android asks once to allow installs from that file manager."

#!/usr/bin/env bash
set -euo pipefail

# Managed zero-Gradle Android APK builder for ScholarPulse (HF PaperPulse).
# Usage:
#   bash apps/hf-paper-pulse/android-shell/build-and-install.sh [--release] [--data-dir <path>] [--no-install] [--keystore <path>]

SHELL_DIR="$(cd "$(dirname "$0")" && pwd)"
APP_DIR="$(cd "$SHELL_DIR/.." && pwd)"
WEB_DIR="$APP_DIR/web"
BUILD_DIR="$SHELL_DIR/build"
ASSETS_WWW="$BUILD_DIR/assets/www"

DATA_DIR=""
DO_INSTALL=1
BUILD_MODE="debug"
CUSTOM_KEYSTORE=""

while [[ $# -gt 0 ]]; do
  case "$1" in
    --data-dir)
      DATA_DIR="$2"
      shift 2
      ;;
    --no-install)
      DO_INSTALL=0
      shift
      ;;
    --release)
      BUILD_MODE="release"
      shift
      ;;
    --keystore)
      CUSTOM_KEYSTORE="$2"
      shift 2
      ;;
    *)
      echo "Unknown option: $1" >&2
      exit 2
      ;;
  esac
done

ANDROID_HOME="${ANDROID_HOME:-$HOME/.local/opt/android-sdk}"
BUILD_TOOLS="${ANDROID_BUILD_TOOLS:-$ANDROID_HOME/build-tools/35.0.0}"
ANDROID_JAR="${ANDROID_PLATFORM_JAR:-$ANDROID_HOME/platforms/android-35/android.jar}"

for req in "$BUILD_TOOLS/aapt2" "$BUILD_TOOLS/d8" "$BUILD_TOOLS/zipalign" "$BUILD_TOOLS/apksigner" "$ANDROID_JAR"; do
  if [[ ! -e "$req" ]]; then
    echo "Missing Android SDK prerequisite: $req" >&2
    exit 2
  fi
done

if [[ "$BUILD_MODE" == "release" ]]; then
  APK_OUT="$BUILD_DIR/hf-paper-pulse-release.apk"
else
  APK_OUT="$BUILD_DIR/hf-paper-pulse-debug.apk"
fi

echo "[1/6] Building ScholarPulse web bundle ($BUILD_MODE)..."
pnpm --dir "$WEB_DIR" build

echo "[2/6] Staging web/dist + resources into build dir..."
rm -rf "$BUILD_DIR"
mkdir -p "$ASSETS_WWW" "$BUILD_DIR/res/mipmap-xxxhdpi" "$BUILD_DIR/res/values" "$BUILD_DIR/res/xml" \
         "$BUILD_DIR/gen" "$BUILD_DIR/obj" "$BUILD_DIR/dex" "$BUILD_DIR/res_compiled"

cp -a "$WEB_DIR/dist/." "$ASSETS_WWW/"
rm -f "$ASSETS_WWW/hf-paper-pulse-preview.html"

if [[ -n "$DATA_DIR" ]]; then
  echo "      Overlaying custom data dir: $DATA_DIR"
  rm -rf "$ASSETS_WWW/data"
  cp -a "$DATA_DIR" "$ASSETS_WWW/data"
  # Preserve bundled offline biomedical & GitHub radar seeds if custom archive omits them
  if [[ -f "$APP_DIR/data/med-seed.json" && ! -f "$ASSETS_WWW/data/med-seed.json" ]]; then
    cp -a "$APP_DIR/data/med-seed.json" "$ASSETS_WWW/data/med-seed.json"
    mkdir -p "$ASSETS_WWW/data/content"
    for f in "$APP_DIR/data/content"/pmid-*.md "$APP_DIR/data/content"/medrxiv-*.md; do
      [[ -f "$f" ]] && cp -a "$f" "$ASSETS_WWW/data/content/"
    done
  fi
  if [[ -f "$APP_DIR/data/github-seed.json" && ! -f "$ASSETS_WWW/data/github-seed.json" ]]; then
    cp -a "$APP_DIR/data/github-seed.json" "$ASSETS_WWW/data/github-seed.json"
    mkdir -p "$ASSETS_WWW/data/content"
    for f in "$APP_DIR/data/content"/gh-*.md; do
      [[ -f "$f" ]] && cp -a "$f" "$ASSETS_WWW/data/content/"
    done
  fi
fi

cp "$WEB_DIR/public/icons/icon-512.png" "$BUILD_DIR/res/mipmap-xxxhdpi/ic_launcher.png"
cp "$SHELL_DIR/res/values/styles.xml" "$BUILD_DIR/res/values/styles.xml"
cp "$SHELL_DIR/res/xml/network_security_config.xml" "$BUILD_DIR/res/xml/network_security_config.xml"

STAGED_MANIFEST="$BUILD_DIR/AndroidManifest.xml"
cp "$SHELL_DIR/AndroidManifest.xml" "$STAGED_MANIFEST"
if [[ "$BUILD_MODE" == "release" ]]; then
  # Harden release manifest: disable debuggable, disable global cleartext, strip -debug suffix
  python3 - "$STAGED_MANIFEST" <<'PY'
import re, sys
path = sys.argv[1]
txt = open(path, 'r', encoding='utf-8').read()
txt = re.sub(r'android:debuggable="true"', 'android:debuggable="false"', txt)
txt = re.sub(r'android:usesCleartextTraffic="true"', 'android:usesCleartextTraffic="false"', txt)
txt = re.sub(r'(android:versionName="[^"]+)-debug"', r'\1"', txt)
open(path, 'w', encoding='utf-8').write(txt)
PY
fi

echo "[3/6] Compiling resources and linking APK..."
"$BUILD_TOOLS/aapt2" compile --dir "$BUILD_DIR/res" -o "$BUILD_DIR/res_compiled/res.zip"
"$BUILD_TOOLS/aapt2" link \
  -o "$BUILD_DIR/unaligned.apk" \
  -I "$ANDROID_JAR" \
  --manifest "$STAGED_MANIFEST" \
  -A "$BUILD_DIR/assets" \
  --java "$BUILD_DIR/gen" \
  --auto-add-overlay \
  "$BUILD_DIR/res_compiled/res.zip"

echo "[4/6] Compiling Java 11 bytecode & DEX ($BUILD_MODE)..."
JAVAC_ARGS=(--release 11 -classpath "$ANDROID_JAR" -d "$BUILD_DIR/obj")
if [[ "$BUILD_MODE" == "release" ]]; then
  JAVAC_ARGS+=(-g:none)
fi
javac "${JAVAC_ARGS[@]}" \
  "$BUILD_DIR/gen/com/mobileapps/hfpaperpulse/R.java" \
  "$SHELL_DIR"/src/com/mobileapps/hfpaperpulse/*.java

D8_ARGS=(--min-api 26 --lib "$ANDROID_JAR" --output "$BUILD_DIR/dex")
if [[ "$BUILD_MODE" == "release" ]]; then
  D8_ARGS+=(--release)
fi
"$BUILD_TOOLS/d8" "${D8_ARGS[@]}" $(find "$BUILD_DIR/obj" -name '*.class')

python3 - "$BUILD_DIR/unaligned.apk" "$BUILD_DIR/dex/classes.dex" <<'PY'
import sys, zipfile
with zipfile.ZipFile(sys.argv[1], 'a', compression=zipfile.ZIP_DEFLATED) as zf:
    zf.write(sys.argv[2], 'classes.dex')
PY

echo "[5/6] Zipalign & signing $BUILD_MODE APK (v1 + v2 + v3)..."
"$BUILD_TOOLS/zipalign" -f -p 4 "$BUILD_DIR/unaligned.apk" "$BUILD_DIR/aligned.apk"

if [[ "$BUILD_MODE" == "release" ]]; then
  RELEASE_DIR="${SCHOLARPULSE_KEYSTORE_DIR:-$HOME/.config/scholarpulse}"
  KEYSTORE="${CUSTOM_KEYSTORE:-${ANDROID_RELEASE_KEYSTORE:-$RELEASE_DIR/scholarpulse-release.p12}}"
  KEY_ENV="$RELEASE_DIR/release-keystore.env"
  KEY_ALIAS="${ANDROID_RELEASE_KEY_ALIAS:-scholarpulse}"
  mkdir -p "$RELEASE_DIR"
  chmod 700 "$RELEASE_DIR"

  if [[ -f "$KEY_ENV" ]]; then
    # shellcheck disable=SC1090
    source "$KEY_ENV"
  fi
  STORE_PASS="${ANDROID_RELEASE_STORE_PASS:-}"
  if [[ ! -f "$KEYSTORE" ]]; then
    if [[ -z "$STORE_PASS" ]]; then
      STORE_PASS="$(python3 -c 'import secrets; print(secrets.token_urlsafe(24))')"
      cat >"$KEY_ENV" <<EOF
ANDROID_RELEASE_STORE_PASS='$STORE_PASS'
ANDROID_RELEASE_KEY_ALIAS='$KEY_ALIAS'
EOF
      chmod 600 "$KEY_ENV"
    fi
    keytool -genkeypair -noprompt \
      -storetype PKCS12 \
      -keystore "$KEYSTORE" \
      -storepass "$STORE_PASS" \
      -alias "$KEY_ALIAS" \
      -keypass "$STORE_PASS" \
      -keyalg RSA \
      -keysize 2048 \
      -sigalg SHA256withRSA \
      -validity 9125 \
      -dname "CN=ScholarPulse,OU=Mobile Engineering,O=ScholarPulse Lab,L=Shanghai,ST=Shanghai,C=CN"
    chmod 600 "$KEYSTORE"
  elif [[ -z "$STORE_PASS" ]]; then
    echo "Release keystore exists ($KEYSTORE) but ANDROID_RELEASE_STORE_PASS is missing." >&2
    exit 2
  fi

  "$BUILD_TOOLS/apksigner" sign \
    --ks "$KEYSTORE" \
    --ks-type PKCS12 \
    --ks-pass "pass:$STORE_PASS" \
    --ks-key-alias "$KEY_ALIAS" \
    --key-pass "pass:$STORE_PASS" \
    --v1-signing-enabled true \
    --v2-signing-enabled true \
    --v3-signing-enabled true \
    --min-sdk-version 26 \
    --out "$APK_OUT" \
    "$BUILD_DIR/aligned.apk"
else
  KEYSTORE="${CUSTOM_KEYSTORE:-${ANDROID_DEBUG_KEYSTORE:-$HOME/.android/debug.keystore}}"
  if [[ ! -f "$KEYSTORE" ]]; then
    mkdir -p "$(dirname "$KEYSTORE")"
    keytool -genkeypair -v -keystore "$KEYSTORE" -storepass android -alias androiddebugkey \
      -keypass android -keyalg RSA -keysize 2048 -validity 10000 \
      -dname "CN=Android Debug,O=Android,C=US"
  fi
  "$BUILD_TOOLS/apksigner" sign \
    --ks "$KEYSTORE" \
    --ks-pass pass:android \
    --ks-key-alias androiddebugkey \
    --key-pass pass:android \
    --out "$APK_OUT" \
    "$BUILD_DIR/aligned.apk"
fi

"$BUILD_TOOLS/apksigner" verify --verbose --print-certs "$APK_OUT"
ls -lh "$APK_OUT"

if [[ "$DO_INSTALL" -eq 1 ]]; then
  echo "[6/6] Installing & launching com.mobileapps.hfpaperpulse via ADB..."
  adb reverse tcp:4173 tcp:4173 || true
  if [[ "$BUILD_MODE" == "release" ]]; then
    adb install -r "$APK_OUT"
  else
    adb install -r -t "$APK_OUT"
  fi
  adb shell am force-stop com.mobileapps.hfpaperpulse
  adb shell am start -n com.mobileapps.hfpaperpulse/.MainActivity
  echo "Installed & launched!"
fi

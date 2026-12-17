#!/usr/bin/env bash
set -euo pipefail

# Managed zero-Gradle Android APK builder for HF PaperPulse.
# Usage:
#   bash apps/hf-paper-pulse/android-shell/build-and-install.sh [--data-dir <path>] [--no-install]

SHELL_DIR="$(cd "$(dirname "$0")" && pwd)"
APP_DIR="$(cd "$SHELL_DIR/.." && pwd)"
WEB_DIR="$APP_DIR/web"
BUILD_DIR="$SHELL_DIR/build"
ASSETS_WWW="$BUILD_DIR/assets/www"
APK_OUT="$BUILD_DIR/hf-paper-pulse-debug.apk"

DATA_DIR=""
DO_INSTALL=1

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
    *)
      echo "Unknown option: $1" >&2
      exit 2
      ;;
  esac
done

ANDROID_HOME="${ANDROID_HOME:-$HOME/.local/opt/android-sdk}"
BUILD_TOOLS="${ANDROID_BUILD_TOOLS:-$ANDROID_HOME/build-tools/35.0.0}"
ANDROID_JAR="${ANDROID_PLATFORM_JAR:-$ANDROID_HOME/platforms/android-35/android.jar}"
KEYSTORE="${ANDROID_DEBUG_KEYSTORE:-$HOME/.android/debug.keystore}"

for req in "$BUILD_TOOLS/aapt2" "$BUILD_TOOLS/d8" "$BUILD_TOOLS/zipalign" "$BUILD_TOOLS/apksigner" "$ANDROID_JAR"; do
  if [[ ! -e "$req" ]]; then
    echo "Missing Android SDK prerequisite: $req" >&2
    exit 2
  fi
done

echo "[1/6] Building HF PaperPulse web bundle..."
pnpm --dir "$WEB_DIR" build

echo "[2/6] Staging web/dist + icons into build dir..."
rm -rf "$BUILD_DIR"
mkdir -p "$ASSETS_WWW" "$BUILD_DIR/res/mipmap-xxxhdpi" "$BUILD_DIR/res/values" \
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

echo "[3/6] Compiling resources and linking APK..."
"$BUILD_TOOLS/aapt2" compile --dir "$BUILD_DIR/res" -o "$BUILD_DIR/res_compiled/res.zip"
"$BUILD_TOOLS/aapt2" link \
  -o "$BUILD_DIR/unaligned.apk" \
  -I "$ANDROID_JAR" \
  --manifest "$SHELL_DIR/AndroidManifest.xml" \
  -A "$BUILD_DIR/assets" \
  --java "$BUILD_DIR/gen" \
  --auto-add-overlay \
  "$BUILD_DIR/res_compiled/res.zip"

echo "[4/6] Compiling Java 11 bytecode & DEX..."
javac --release 11 \
  -classpath "$ANDROID_JAR" \
  -d "$BUILD_DIR/obj" \
  "$BUILD_DIR/gen/com/mobileapps/hfpaperpulse/R.java" \
  "$SHELL_DIR"/src/com/mobileapps/hfpaperpulse/*.java

"$BUILD_TOOLS/d8" \
  --min-api 26 \
  --lib "$ANDROID_JAR" \
  --output "$BUILD_DIR/dex" \
  $(find "$BUILD_DIR/obj" -name '*.class')

python3 - "$BUILD_DIR/unaligned.apk" "$BUILD_DIR/dex/classes.dex" <<'PY'
import sys, zipfile
with zipfile.ZipFile(sys.argv[1], 'a', compression=zipfile.ZIP_DEFLATED) as zf:
    zf.write(sys.argv[2], 'classes.dex')
PY

echo "[5/6] Zipalign & signing debug APK..."
if [[ ! -f "$KEYSTORE" ]]; then
  mkdir -p "$(dirname "$KEYSTORE")"
  keytool -genkeypair -v -keystore "$KEYSTORE" -storepass android -alias androiddebugkey \
    -keypass android -keyalg RSA -keysize 2048 -validity 10000 \
    -dname "CN=Android Debug,O=Android,C=US"
fi
"$BUILD_TOOLS/zipalign" -f -p 4 "$BUILD_DIR/unaligned.apk" "$BUILD_DIR/aligned.apk"
"$BUILD_TOOLS/apksigner" sign \
  --ks "$KEYSTORE" \
  --ks-pass pass:android \
  --ks-key-alias androiddebugkey \
  --key-pass pass:android \
  --out "$APK_OUT" \
  "$BUILD_DIR/aligned.apk"

ls -lh "$APK_OUT"

if [[ "$DO_INSTALL" -eq 1 ]]; then
  echo "[6/6] Installing & launching com.mobileapps.hfpaperpulse via ADB..."
  adb reverse tcp:4173 tcp:4173 || true
  adb install -r -t "$APK_OUT"
  adb shell am force-stop com.mobileapps.hfpaperpulse
  adb shell am start -n com.mobileapps.hfpaperpulse/.MainActivity
  echo "Installed & launched!"
fi

#!/usr/bin/env bash
set -euo pipefail

# Wraps extension/safari into a native macOS and iOS/iPadOS Safari Web Extension Xcode project.
# Requires macOS with Xcode installed.
# Usage:
#   ./extension/build-safari-app.sh [--macos-only] [--build-macos] [--open]

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT_DIR="$(cd "${SCRIPT_DIR}/.." && pwd)"
SRC_DIR="${SCRIPT_DIR}/safari"
OUT_DIR="${SCRIPT_DIR}/safari-xcode"
BUNDLE_ID="${VERANDA_SAFARI_BUNDLE_ID:-dev.getveranda.Veranda}"

MACOS_ONLY=false
BUILD_MACOS=false
OPEN_XCODE=false

for arg in "$@"; do
  case "$arg" in
    --macos-only) MACOS_ONLY=true ;;
    --build-macos) BUILD_MACOS=true ;;
    --open) OPEN_XCODE=true ;;
    *)
      echo "Unknown option: $arg" >&2
      exit 1
      ;;
  esac
done

if ! command -v xcrun >/dev/null 2>&1; then
  echo "xcrun is required (run on macOS with Xcode installed)." >&2
  exit 1
fi

if [ ! -f "${SRC_DIR}/manifest.json" ]; then
  echo "Building web frontend and extension/safari first"
  (cd "${ROOT_DIR}/web" && npm run build)
  node "${SCRIPT_DIR}/build.mjs"
fi

ARGS=(
  "${SRC_DIR}"
  --project-location "${OUT_DIR}"
  --app-name "Veranda"
  --bundle-identifier "${BUNDLE_ID}"
  --swift
  --force
)

if [ "${MACOS_ONLY}" = true ]; then
  ARGS+=(--macos-only)
fi

if [ "${OPEN_XCODE}" = false ]; then
  ARGS+=(--no-open)
fi

xcrun safari-web-extension-converter "${ARGS[@]}"
echo "Generated Xcode project at ${OUT_DIR}/Veranda"

if [ "${BUILD_MACOS}" = true ]; then
  SCHEME="Veranda (macOS)"
  if [ "${MACOS_ONLY}" = true ]; then
    SCHEME="Veranda"
  fi
  xcodebuild \
    -project "${OUT_DIR}/Veranda/Veranda.xcodeproj" \
    -scheme "${SCHEME}" \
    -configuration Release \
    -derivedDataPath "${OUT_DIR}/build" \
    CODE_SIGN_IDENTITY="-" \
    CODE_SIGNING_REQUIRED=NO \
    CODE_SIGNING_ALLOWED=NO \
    build
  echo "Built macOS app at ${OUT_DIR}/build/Build/Products/Release/Veranda.app"
fi

#!/bin/bash
# Build script for Joomla plugin distribution

set -e

PLUGIN_NAME="plg_system_ragwidget"
VERSION="1.0.0"
OUTPUT_DIR="./dist"
SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

echo "Building $PLUGIN_NAME v$VERSION..."

# Create output directory
mkdir -p "$OUTPUT_DIR"

# Create ZIP package
cd "$SCRIPT_DIR/plg_system_ragwidget"
zip -r "../$OUTPUT_DIR/${PLUGIN_NAME}_v${VERSION}.zip" . -x "*.DS_Store" -x "*__MACOSX*"
cd ..

echo "Package created: $OUTPUT_DIR/${PLUGIN_NAME}_v${VERSION}.zip"

# Calculate checksum
sha256sum "$OUTPUT_DIR/${PLUGIN_NAME}_v${VERSION}.zip" > "$OUTPUT_DIR/${PLUGIN_NAME}_v${VERSION}.sha256"

echo ""
echo "Build complete!"
echo ""
echo "Files created:"
ls -la "$OUTPUT_DIR/"

#!/usr/bin/env bash
# Offscreen keyboard test of the real PassmanWidget.qml and PassmanField.qml
# with stubbed Dux types. Needs qmltestrunner (Qt 6 declarative):
#   ~/.local/bin/nix-do nsu qt6.qtdeclarative dux/tests/qml/run.sh
# or run it directly when qmltestrunner is on PATH.
dir="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
runner="$(command -v qmltestrunner)" || {
    echo "qmltestrunner not found" >&2
    exit 2
}
qml="$(cd "$(dirname "$runner")/../lib/qt-6/qml" && pwd)"
export QT_QPA_PLATFORM=offscreen
export QML_IMPORT_PATH="$qml${QML_IMPORT_PATH:+:$QML_IMPORT_PATH}"
exec "$runner" -input "$dir" -import "$dir/stubs" "$@"

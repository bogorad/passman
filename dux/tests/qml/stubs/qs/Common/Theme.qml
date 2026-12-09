pragma Singleton

import QtQuick

// Test stub: only the names the Passman plugin and its kit read.
QtObject {
    readonly property real fontScale: 1.0
    readonly property string fontFamily: "monospace"
    readonly property int spacingXS: 4
    readonly property int spacingS: 8
    readonly property int spacingM: 12
    readonly property int fontSizeSmall: 10
    readonly property int fontSizeMedium: 12
    readonly property int fontSizeLarge: 14
    readonly property int fontSizeXLarge: 18
    readonly property int iconSize: 16
    readonly property int cornerRadius: 6
    readonly property bool isLightMode: false
    readonly property color surface: "#111111"
    readonly property color surfaceContainer: "#1a1a1a"
    readonly property color surfaceContainerHigh: "#222222"
    readonly property color outline: "#555555"
    readonly property color surfaceText: "#eeeeee"
    readonly property color surfaceVariantText: "#aaaaaa"
    readonly property color surfaceTextHover: "#22ffffff"
    readonly property color primary: "#4488ff"
    readonly property color primaryText: "#ffffff"
    readonly property color primaryContainer: "#224488"
    readonly property color error: "#ff4444"
    readonly property color success: "#4caf50"
    readonly property color warning: "#ff9800"

    function withAlpha(c, a) {
        return Qt.rgba(c.r, c.g, c.b, a);
    }
}

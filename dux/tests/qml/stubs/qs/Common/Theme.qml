pragma Singleton

import QtQuick

// Test stub: only the names the Passman plugin and its kit read. The colours
// follow the Dux Catppuccin Mocha + Mauve tokens so the offscreen screenshots
// look like the real panel.
QtObject {
    readonly property real fontScale: 1.0
    readonly property string fontFamily: "monospace"
    readonly property int spacingXS: 4
    readonly property int spacingS: 8
    readonly property int spacingM: 12
    readonly property int fontSizeSmall: 12
    readonly property int fontSizeMedium: 14
    readonly property int fontSizeLarge: 16
    readonly property int fontSizeXLarge: 20
    readonly property int iconSize: 16
    readonly property int cornerRadius: 8

    readonly property bool isLightMode: false
    readonly property color background: "#1e1e2e"
    readonly property color surface: "#181825"
    readonly property color surfaceContainer: "#1e1e2e"
    readonly property color surfaceContainerHigh: "#313244"
    readonly property color surfaceContainerHighest: "#45475a"
    readonly property color outline: "#6c7086"
    readonly property color surfaceText: "#cdd6f4"
    readonly property color surfaceVariantText: "#a6adc8"
    readonly property color surfaceTextHover: "#22cdd6f4"
    readonly property color primary: "#cba6f7"
    readonly property color primaryText: "#1e1e2e"
    readonly property color primaryContainer: "#45475a"
    readonly property color error: "#f38ba8"
    readonly property color success: "#a6e3a1"
    readonly property color warning: "#fab387"

    function withAlpha(c, a) {
        return Qt.rgba(c.r, c.g, c.b, a);
    }
}

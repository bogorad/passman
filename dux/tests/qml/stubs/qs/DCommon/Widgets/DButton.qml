import QtQuick
import QtQuick.Templates as T
import qs.Common

// Test stub that follows Dux's StyledButton: a T.CheckBox with Tab focus, Space
// from the template, and Enter or Return that click. The look follows the
// Material 3 variants the plugin uses so the offscreen screenshots read like the
// real panel: filled is an accent tile with the on-accent text, tonal a raised
// grey tile, and outlined a transparent tile with a thin border.
T.CheckBox {
    id: root

    property string variant: "filled"

    implicitWidth: Math.max(60, label.implicitWidth + 24)
    implicitHeight: 32
    padding: 0
    focusPolicy: Qt.StrongFocus
    checkable: false
    nextCheckState: () => checkState

    readonly property color _fill: root.variant === "filled" ? Theme.primary
        : root.variant === "tonal" ? Theme.surfaceContainerHigh : "transparent"
    readonly property color _text: root.variant === "filled" ? Theme.primaryText : Theme.surfaceText
    readonly property color _border: root.variant === "outlined" || root.variant === "tonal"
        ? Theme.withAlpha(Theme.surfaceText, 0.25) : "transparent"

    indicator: Item {}

    contentItem: Text {
        id: label
        text: root.text
        color: root._text
        font.pixelSize: Theme.fontSizeMedium
        font.family: Theme.fontFamily
        horizontalAlignment: Text.AlignHCenter
        verticalAlignment: Text.AlignVCenter
        elide: Text.ElideRight
    }

    background: Rectangle {
        radius: Theme.cornerRadius
        color: root._fill
        border.width: root._border.a > 0 ? 1 : 0
        border.color: root._border
    }

    Keys.onPressed: event => {
        if (event.key !== Qt.Key_Return && event.key !== Qt.Key_Enter)
            return;
        event.accepted = true;
        if (!event.isAutoRepeat)
            click();
    }
}

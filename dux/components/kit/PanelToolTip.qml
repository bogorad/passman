// Derived from coldi1337/dms-bitwarden-cli@fae8cc8 DmsUi/PanelToolTip.qml (MIT). See dux/THIRD-PARTY-NOTICES.md.
import QtQuick
import "."

// A small styled tooltip painted without QtQuick.Controls, so the plugin runs
// where only Qt Quick declarative is available. The owner binds `visible` to
// its hover state and sets `text` and `fontFamily`.
Rectangle {
    id: root

    property color panelForeground: DmsColor.tooltip.text
    property color panelBackground: DmsColor.tooltip.background
    property color panelBorder: DmsColor.tooltip.border
    property string fontFamily: Style.font.family
    property real fontSize: Style.font.bodySmall
    property alias text: label.text
    property int delay: 400

    readonly property var panelBorderSpec: Border.localOrSurfaceSpec("tooltip", "border", panelBorder, DmsColor.tooltip.border, Style.normalBorderWidth)

    visible: false
    z: 1000
    width: label.implicitWidth + Style.spacing.controlPaddingX * 2 + 2
    height: label.implicitHeight + Style.spacing.controlPaddingY * 2 + 2
    x: parent ? (parent.width - width) / 2 : 0
    y: parent ? parent.height + 2 : 0

    color: root.panelBackground
    border.width: Border.uniformWidth(root.panelBorderSpec)
    border.color: Border.color(root.panelBorderSpec)
    radius: Style.cornerRadius

    Text {
        id: label
        anchors.centerIn: parent
        textFormat: Text.PlainText
        color: root.panelForeground
        font.family: root.fontFamily
        font.pixelSize: root.fontSize
    }
}

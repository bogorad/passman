// Derived from coldi1337/dms-bitwarden-cli@fae8cc8 DmsUi/PanelSeparator.qml (MIT). See dux/THIRD-PARTY-NOTICES.md.
import QtQuick
import "."

// A 1px divider tinted at 12% of the foreground.
Rectangle {
    id: root

    property color foreground: DmsColor.foreground
    property real strength: 0.12

    width: parent ? parent.width : implicitWidth
    implicitWidth: 100
    implicitHeight: 1
    height: 1
    color: Qt.rgba(foreground.r, foreground.g, foreground.b, strength)
}

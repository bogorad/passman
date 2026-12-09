// Derived from coldi1337/dms-bitwarden-cli@fae8cc8 DmsUi/PanelSectionHeader.qml (MIT). See dux/THIRD-PARTY-NOTICES.md.
import QtQuick
import "."

// Small bold caption that introduces a panel section.
Text {
    id: root

    property color foreground: DmsColor.foreground
    property string fontFamily: Style.font.family
    property real fontSize: Style.font.caption

    textFormat: Text.PlainText
    color: DmsColor.secondary
    font.family: fontFamily
    font.pixelSize: fontSize
    font.bold: true
    topPadding: Math.ceil(fontSize * 0.15)
}

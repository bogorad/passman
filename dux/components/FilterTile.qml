// Derived from coldi1337/dms-bitwarden-cli@fae8cc8 Panel.qml VaultFilterButton (MIT). See dux/THIRD-PARTY-NOTICES.md.
// One 58px folder or type tile: an accent glyph, the name, the current value
// and a chevron that points up while its drawer is open.
import QtQuick
import qs.Common
import "./kit"

Rectangle {
    id: root

    property string glyph: ""
    property string name: ""
    property string value: ""
    property bool open: false

    signal clicked()

    implicitHeight: Style.space(58)

    radius: Style.cornerRadius
    color: root.open ? Theme.withAlpha(Theme.primary, 0.20) : Theme.surfaceContainerHigh
    border.width: 1
    border.color: root.open ? Theme.primary : Theme.withAlpha(Theme.surfaceText, 0.25)

    MouseArea {
        anchors.fill: parent
        cursorShape: Qt.PointingHandCursor
        onClicked: root.clicked()
    }

    Column {
        anchors.fill: parent
        anchors.leftMargin: Style.space(10)
        anchors.rightMargin: Style.space(10)
        anchors.topMargin: Style.space(8)
        anchors.bottomMargin: Style.space(8)
        spacing: 2

        Row {
            width: parent.width
            spacing: Style.space(6)

            Text {
                anchors.verticalCenter: parent.verticalCenter
                text: root.glyph
                color: Theme.primary
                font.family: "Symbols Nerd Font"
                font.pixelSize: Style.space(14)
            }

            Text {
                anchors.verticalCenter: parent.verticalCenter
                width: parent.width - Style.space(24)
                elide: Text.ElideRight
                textFormat: Text.PlainText
                text: root.name
                color: Theme.surfaceVariantText
                font.family: Style.font.family
                font.pixelSize: Style.font.caption
            }

            Text {
                anchors.verticalCenter: parent.verticalCenter
                text: root.open ? "\u{F0143}" : "\u{F0140}"
                color: Theme.surfaceVariantText
                font.family: "Symbols Nerd Font"
                font.pixelSize: Style.font.caption
            }
        }

        Text {
            width: parent.width
            elide: Text.ElideRight
            textFormat: Text.PlainText
            text: root.value
            color: Theme.surfaceText
            font.family: Style.font.family
            font.pixelSize: Style.font.caption
            font.bold: true
        }
    }
}

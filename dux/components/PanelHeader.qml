// Derived from coldi1337/dms-bitwarden-cli@fae8cc8 DmsUi/PanelHero.qml (MIT). See dux/THIRD-PARTY-NOTICES.md.
// The hero: an accent tile, the title, the vault state as an uppercase meta
// line, the item count pill, and the Lock and Close buttons.
import QtQuick
import qs.Common
import "./kit"

Item {
    id: header

    property string title: "Passman"
    property string status: ""
    property int count: -1
    property bool canLock: false

    signal closeRequested()
    signal lockRequested()

    implicitHeight: Math.max(tile.height, titleColumn.implicitHeight) + Style.space(12)
    width: parent ? parent.width : 0

    readonly property string glyphFont: "Symbols Nerd Font"

    Row {
        id: leftRow
        anchors.left: parent.left
        anchors.verticalCenter: parent.verticalCenter
        spacing: Style.space(10)

        Rectangle {
            id: tile
            anchors.verticalCenter: parent.verticalCenter
            width: Style.space(40)
            height: Style.space(40)
            radius: Style.cornerRadius
            color: Theme.withAlpha(Theme.primary, 0.16)

            Text {
                anchors.centerIn: parent
                text: "\u{F0780}"
                color: Theme.primary
                font.family: header.glyphFont
                font.pixelSize: Style.space(20)
            }
        }

        Column {
            id: titleColumn
            anchors.verticalCenter: parent.verticalCenter
            spacing: 2

            Text {
                textFormat: Text.PlainText
                text: header.title
                color: Theme.surfaceText
                font.family: Style.font.family
                font.pixelSize: Style.space(20)
                font.bold: true
            }

            Text {
                visible: header.status !== ""
                textFormat: Text.PlainText
                text: header.status.toUpperCase()
                color: Theme.surfaceVariantText
                font.family: Style.font.family
                font.pixelSize: Style.font.caption
                font.bold: true
                font.letterSpacing: 1.2
            }
        }

    }

    Row {
        id: rightRow
        anchors.right: parent.right
        anchors.verticalCenter: parent.verticalCenter
        spacing: Style.space(8)

        Rectangle {
            id: countPill
            anchors.verticalCenter: parent.verticalCenter
            visible: header.count >= 0
            implicitWidth: countLabel.implicitWidth + Style.space(10)
            implicitHeight: countLabel.implicitHeight + Style.space(4)
            radius: Style.cornerRadius
            color: "transparent"
            border.width: 1
            border.color: Theme.withAlpha(Theme.surfaceText, 0.25)

            Text {
                id: countLabel
                anchors.centerIn: parent
                textFormat: Text.PlainText
                text: header.count + " items"
                color: Theme.surfaceVariantText
                font.family: Style.font.family
                font.pixelSize: Style.font.body
                font.bold: true
            }
        }

        Row {
            anchors.verticalCenter: parent.verticalCenter
            spacing: Style.space(4)

            PanelActionButton {
                id: lockButton
                objectName: "passmanLock"
                visible: header.canLock
                iconText: "\u{F033E}"
                tooltipText: "Lock vault"
                fontSize: Style.space(16)
                onClicked: header.lockRequested()
            }

            PanelActionButton {
                id: closeButton
                objectName: "passmanClose"
                iconText: "\u{F0156}"
                tooltipText: "Close"
                fontSize: Style.space(16)
                onClicked: header.closeRequested()
            }
        }
    }
}

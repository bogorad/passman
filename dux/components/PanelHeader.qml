// Derived from coldi1337/dms-bitwarden-cli@fae8cc8 DmsUi/PanelHero.qml (~847) (MIT). See dux/THIRD-PARTY-NOTICES.md.
// The title, the connection/PIN status line and the explorer item count, with
// a close button. The widget passes ready-made text; nothing here reads state.
import QtQuick
import QtQuick.Controls
import qs.Common
import qs.DCommon.Widgets

Item {
    id: header

    property string title: "Passman"
    property string status: ""
    property int count: -1
    // Show the Lock button while the broker is connected and rbw is unlocked.
    property bool canLock: false

    signal closeRequested()
    signal lockRequested()

    implicitHeight: titleRow.implicitHeight + Theme.spacingS * 2
    width: parent ? parent.width : 0

    Row {
        id: titleRow
        anchors.left: parent.left
        anchors.right: parent.right
        anchors.verticalCenter: parent.verticalCenter
        anchors.leftMargin: Theme.spacingS
        anchors.rightMargin: Theme.spacingS
        spacing: Theme.spacingS

        Column {
            anchors.verticalCenter: parent.verticalCenter
            width: parent.width - closeButton.width - lockButton.width - countLabel.implicitWidth - parent.spacing * 4

            StyledText {
                textFormat: Text.PlainText
                font.pixelSize: Theme.fontSizeLarge
                font.weight: Font.Medium
                color: Theme.surfaceText
                text: header.title
            }

            StyledText {
                visible: header.status !== ""
                textFormat: Text.PlainText
                font.pixelSize: Theme.fontSizeSmall
                color: Theme.surfaceVariantText
                text: header.status
            }
        }

        StyledText {
            id: countLabel
            anchors.verticalCenter: parent.verticalCenter
            visible: header.count >= 0
            textFormat: Text.PlainText
            font.pixelSize: Theme.fontSizeSmall
            color: Theme.surfaceVariantText
            text: header.count + " items"
        }

        DIconButton {
            id: lockButton
            objectName: "passmanLock"
            anchors.verticalCenter: parent.verticalCenter
            visible: header.canLock
            iconName: "lock"
            size: "s"
            Accessible.name: "Lock vault"
            ToolTip.text: "Lock vault"
            ToolTip.visible: lockHover.hovered
            ToolTip.delay: 400
            onClicked: header.lockRequested()

            HoverHandler {
                id: lockHover
            }
        }

        DIconButton {
            id: closeButton
            objectName: "passmanClose"
            anchors.verticalCenter: parent.verticalCenter
            iconName: "close"
            size: "s"
            onClicked: header.closeRequested()
        }
    }
}

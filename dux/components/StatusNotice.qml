// Derived from coldi1337/dms-bitwarden-cli@fae8cc8 StatusNotice.qml (MIT). See dux/THIRD-PARTY-NOTICES.md.
// A short notice strip under the header. It fades in and out; level "error"
// uses the error color, level "info" the primary color.
import QtQuick
import qs.Common
import qs.DCommon.Widgets

Item {
    id: notice

    property string message: ""
    property string level: "info"

    readonly property bool shown: notice.message !== ""
    readonly property color tone: notice.level === "error" ? Theme.error : Theme.primary

    width: parent ? parent.width : 0
    implicitHeight: notice.shown ? noticeRow.implicitHeight + Theme.spacingS * 2 : 0
    opacity: notice.shown ? 1 : 0

    Behavior on opacity {
        NumberAnimation { duration: 140; easing.type: Easing.OutQuad }
    }

    Rectangle {
        anchors.fill: parent
        anchors.leftMargin: Theme.spacingS
        anchors.rightMargin: Theme.spacingS
        radius: Theme.cornerRadius
        color: Theme.withAlpha(notice.tone, 0.12)

        Row {
            id: noticeRow
            anchors.fill: parent
            anchors.margins: Theme.spacingS
            spacing: Theme.spacingS

            StyledText {
                anchors.verticalCenter: parent.verticalCenter
                textFormat: Text.PlainText
                color: notice.tone
                font.pixelSize: Theme.fontSizeMedium
                text: notice.level === "error" ? "!" : "i"
            }

            StyledText {
                width: parent.width - Theme.fontSizeMedium - Theme.spacingS * 2
                anchors.verticalCenter: parent.verticalCenter
                wrapMode: Text.Wrap
                textFormat: Text.PlainText
                color: Theme.surfaceText
                font.pixelSize: Theme.fontSizeSmall
                text: notice.message
            }
        }
    }
}

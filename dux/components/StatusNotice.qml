// Derived from coldi1337/dms-bitwarden-cli@fae8cc8 StatusNotice.qml (MIT). See dux/THIRD-PARTY-NOTICES.md.
// An overlay notice above the bottom of the panel. INFO uses the accent, an
// error uses the error tone and can be dismissed.
import QtQuick
import qs.Common
import "./kit"

Item {
    id: notice

    property string message: ""
    property string level: "info"

    readonly property bool shown: notice.message !== ""
    readonly property bool isError: notice.level === "error"
    readonly property color tone: notice.isError ? Theme.error : Theme.primary

    signal dismissed()

    width: parent ? Math.min(parent.width - Style.space(20), Style.space(390)) : 0
    implicitHeight: notice.shown ? card.implicitHeight : 0
    visible: notice.shown || opacity > 0
    opacity: notice.shown ? 1 : 0

    Behavior on opacity {
        NumberAnimation { duration: 140; easing.type: Easing.OutQuad }
    }

    Rectangle {
        id: card
        width: notice.width
        height: bodyColumn.implicitHeight + Style.space(16)
        radius: Style.cornerRadius
        color: Theme.surface
        border.width: 1
        border.color: notice.tone

        Row {
            id: bodyRow
            anchors.fill: parent
            anchors.margins: Style.space(8)
            spacing: Style.space(8)

            Text {
                id: glyph
                anchors.top: parent.top
                text: notice.isError ? "\u{F015A}" : "\u{F02FC}"
                color: notice.tone
                font.family: "Symbols Nerd Font"
                font.pixelSize: Style.space(14)
            }

            Column {
                id: bodyColumn
                width: bodyRow.width - glyph.width - (notice.isError ? dismiss.width : 0) - bodyRow.spacing * 2
                spacing: 2

                Text {
                    textFormat: Text.PlainText
                    text: notice.isError ? "NEEDS ATTENTION" : "STATUS"
                    color: notice.tone
                    font.family: Style.font.family
                    font.pixelSize: Style.font.caption
                    font.bold: true
                }

                Text {
                    width: parent.width
                    wrapMode: Text.Wrap
                    textFormat: Text.PlainText
                    text: notice.message
                    color: Theme.surfaceText
                    font.family: Style.font.family
                    font.pixelSize: Style.font.caption
                }
            }

            PanelActionButton {
                id: dismiss
                anchors.top: parent.top
                visible: notice.isError
                iconText: "\u{F0156}"
                fontSize: Style.space(12)
                onClicked: notice.dismissed()
            }
        }
    }
}

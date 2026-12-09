// Derived from coldi1337/dms-bitwarden-cli@fae8cc8 Panel.qml list delegate (MIT). See dux/THIRD-PARTY-NOTICES.md.
// One list row: a type glyph, the name, the user (or type) with the folder, and
// the copy actions that show on hover or selection.
import QtQuick
import qs.Common
import "./kit"
import "../PassmanProtocol.js" as Logic

Item {
    id: row

    required property var item
    property bool selected: false
    property int rowIndex: 0

    signal activated()
    signal copyPassword()
    signal copyUser()
    signal copyTotp()

    readonly property bool hovered: mouse.containsMouse
    readonly property string glyphFont: "Symbols Nerd Font"
    readonly property bool actionsShown: row.hovered || row.selected
    readonly property string subtitle: {
        if (!row.item)
            return "";
        return (row.item.user && row.item.user !== "") ? row.item.user : Logic.typeLabel(row.item.type);
    }

    implicitHeight: Style.space(64)
    width: parent ? parent.width : 0

    Rectangle {
        anchors.fill: parent
        radius: Style.cornerRadius
        color: row.selected ? Theme.withAlpha(Theme.primary, 0.20)
            : row.hovered ? Theme.withAlpha(Theme.primary, 0.12) : "transparent"
        border.width: row.selected ? 1 : 0
        border.color: Theme.primary
    }

    MouseArea {
        id: mouse
        anchors.fill: parent
        hoverEnabled: true
        onClicked: row.activated()
    }

    Text {
        id: typeIcon
        anchors.left: parent.left
        anchors.leftMargin: Style.space(10)
        anchors.verticalCenter: parent.verticalCenter
        text: row.item ? Logic.typeGlyph(row.item.type) : ""
        color: Theme.surfaceVariantText
        font.family: row.glyphFont
        font.pixelSize: Style.space(20)
    }

    Column {
        id: textColumn
        anchors.left: typeIcon.right
        anchors.leftMargin: Style.space(10)
        anchors.right: actions.left
        anchors.rightMargin: Style.space(8)
        anchors.verticalCenter: parent.verticalCenter
        spacing: 2

        Text {
            width: parent.width
            elide: Text.ElideRight
            textFormat: Text.PlainText
            text: row.item ? row.item.name : ""
            color: Theme.surfaceText
            font.family: Style.font.family
            font.pixelSize: Style.font.body
            font.bold: true
        }

        Row {
            width: parent.width
            spacing: Style.space(6)

            Text {
                visible: row.item && row.item.hintMatch === true
                textFormat: Text.PlainText
                text: "\u{F0320} Suggested"
                color: Theme.primary
                font.family: row.glyphFont
                font.pixelSize: Style.font.caption
                font.bold: true
            }

            Text {
                textFormat: Text.PlainText
                elide: Text.ElideRight
                text: row.subtitle
                color: Theme.surfaceVariantText
                font.family: Style.font.family
                font.pixelSize: Style.font.caption
            }

            Text {
                visible: row.item && typeof row.item.folder === "string" && row.item.folder !== ""
                text: "\u{F024B} " + (row.item && row.item.folder ? row.item.folder : "")
                elide: Text.ElideRight
                maximumLineCount: 1
                width: Math.min(implicitWidth, Style.space(90))
                color: Theme.surfaceVariantText
                font.family: row.glyphFont
                font.pixelSize: Style.font.caption
            }
        }
    }

    Row {
        id: actions
        anchors.right: parent.right
        anchors.rightMargin: Style.space(8)
        anchors.verticalCenter: parent.verticalCenter
        spacing: Style.space(2)
        visible: row.actionsShown

        PanelActionButton {
            objectName: "passmanRowCopyPassword"
            visible: row.item && row.item.hasPassword === true
            iconText: "\u{F0306}"
            fontSize: Style.space(14)
            size: Style.space(28)
            onClicked: row.copyPassword()
        }

        PanelActionButton {
            objectName: "passmanRowCopyUser"
            visible: row.item && typeof row.item.user === "string" && row.item.user !== ""
            iconText: "\uF007"
            fontSize: Style.space(14)
            size: Style.space(28)
            onClicked: row.copyUser()
        }

        PanelActionButton {
            objectName: "passmanRowCopyTotp"
            visible: row.item && row.item.hasTotp === true
            iconText: "\u{F0954}"
            fontSize: Style.space(14)
            size: Style.space(28)
            onClicked: row.copyTotp()
        }
    }
}

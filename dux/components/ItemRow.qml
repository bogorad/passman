// Derived from coldi1337/dms-bitwarden-cli@fae8cc8 Panel.qml list delegate (~3527-3800) (MIT). See dux/THIRD-PARTY-NOTICES.md.
// One list row of the vault explorer: a type glyph, the name, a subtitle
// (username, else the first URI host, else the folder), a folder tag and a
// "Site" tag when the broker matched the item to the site hint.
import QtQuick
import qs.Common
import qs.DCommon.Widgets
import "../PassmanProtocol.js" as Logic

Item {
    id: row

    required property var item
    property bool selected: false
    property int rowIndex: 0

    signal activated()

    readonly property bool hovered: mouse.containsMouse
    implicitHeight: content.implicitHeight + Theme.spacingS * 2
    width: parent ? parent.width : 0

    Rectangle {
        anchors.fill: parent
        radius: Theme.cornerRadius
        color: row.selected ? Theme.withAlpha(Theme.primary, 0.18) : row.hovered ? Theme.surfaceTextHover : "transparent"
        border.width: row.selected ? 2 : 0
        border.color: Theme.primary
    }

    MouseArea {
        id: mouse
        anchors.fill: parent
        hoverEnabled: true
        onClicked: row.activated()
    }

    Row {
        id: content
        anchors.fill: parent
        anchors.leftMargin: Theme.spacingS
        anchors.rightMargin: Theme.spacingS
        anchors.topMargin: Theme.spacingS
        anchors.bottomMargin: Theme.spacingS
        spacing: Theme.spacingS

        DIcon {
            anchors.verticalCenter: parent.verticalCenter
            name: Logic.typeGlyph(row.item ? row.item.type : "login")
            size: Theme.fontSizeLarge
            color: Theme.surfaceVariantText
        }

        Column {
            anchors.verticalCenter: parent.verticalCenter
            width: parent.width - parent.spacing - Theme.fontSizeLarge - tags.width - parent.spacing
            spacing: 2

            StyledText {
                width: parent.width
                elide: Text.ElideRight
                textFormat: Text.PlainText
                font.pixelSize: Theme.fontSizeMedium
                color: Theme.surfaceText
                text: row.item ? row.item.name : ""
            }

            StyledText {
                width: parent.width
                elide: Text.ElideRight
                textFormat: Text.PlainText
                font.pixelSize: Theme.fontSizeSmall
                color: Theme.surfaceVariantText
                text: Logic.itemSubtitle(row.item)
                visible: text !== ""
            }
        }

        Row {
            id: tags
            anchors.verticalCenter: parent.verticalCenter
            spacing: Theme.spacingXS

            Rectangle {
                visible: Logic.folderTag(row.item) !== ""
                implicitHeight: folderLabel.implicitHeight + 4
                implicitWidth: folderLabel.implicitWidth + Theme.spacingS
                radius: Theme.cornerRadius
                color: Theme.withAlpha(Theme.surfaceVariantText, 0.18)

                StyledText {
                    id: folderLabel
                    anchors.centerIn: parent
                    textFormat: Text.PlainText
                    font.pixelSize: Theme.fontSizeSmall
                    color: Theme.surfaceVariantText
                    text: Logic.folderTag(row.item)
                }
            }

            Rectangle {
                visible: Logic.siteTag(row.item) !== ""
                implicitHeight: siteLabel.implicitHeight + 4
                implicitWidth: siteLabel.implicitWidth + Theme.spacingS
                radius: Theme.cornerRadius
                color: Theme.withAlpha(Theme.primary, 0.18)

                StyledText {
                    id: siteLabel
                    anchors.centerIn: parent
                    textFormat: Text.PlainText
                    font.pixelSize: Theme.fontSizeSmall
                    color: Theme.primary
                    text: "Site"
                }
            }
        }
    }
}

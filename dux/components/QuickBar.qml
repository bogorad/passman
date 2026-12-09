// Derived from coldi1337/dms-bitwarden-cli@fae8cc8 DmsUi/PanelActionButton.qml (MIT). See dux/THIRD-PARTY-NOTICES.md.
// The quick bar: New item (on the list) and Sync.
import QtQuick
import qs.Common
import "./kit"

Row {
    id: root

    property bool syncRunning: false
    property bool canCreate: false

    signal syncRequested()
    signal newItemRequested()

    spacing: Style.space(6)

    Button {
        id: newButton
        objectName: "passmanNewItem"
        visible: root.canCreate
        text: "New item"
        iconText: "\u{F0415}"
        fontFamily: "Symbols Nerd Font"
        fontSize: Style.font.caption
        iconSize: Style.space(14)
        horizontalPadding: Style.space(12)
        verticalPadding: Style.space(6)
        selected: true
        onClicked: root.newItemRequested()
    }

    Button {
        id: syncButton
        objectName: "passmanSync"
        text: "Sync"
        iconText: "\u{F0450}"
        iconSpinning: root.syncRunning
        fontFamily: "Symbols Nerd Font"
        fontSize: Style.font.caption
        iconSize: Style.space(14)
        horizontalPadding: Style.space(12)
        verticalPadding: Style.space(6)
        background: "transparent"
        onClicked: root.syncRequested()
    }
}

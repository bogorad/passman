// Derived from coldi1337/dms-bitwarden-cli@fae8cc8 Panel.qml locked/status view (MIT). See dux/THIRD-PARTY-NOTICES.md.
// The not-connected, version-mismatch and vault-locked views: a centred column
// with a large glyph, a title, a hint, and (locked only) an Unlock Vault button.
import QtQuick
import qs.Common
import qs.DCommon.Widgets
import "../components/kit"

FocusScope {
    id: root

    property string reason: "not-connected" // not-connected | version-mismatch | locked

    signal unlockRequested()
    signal closeRequested()

    readonly property bool locked: root.reason === "locked"
    readonly property string titleText: root.locked ? "Vault Locked"
        : root.reason === "version-mismatch" ? "Version mismatch" : "Not connected"
    readonly property string hintText: root.reason === "version-mismatch" ? "Passman broker version does not match this plugin."
        : root.locked ? "rbw unlock opens its own dialog" : "Passman broker not running"

    function focusInitial() {
        if (root.locked && unlockButton.visible)
            unlockButton.forceActiveFocus();
        else
            root.forceActiveFocus();
    }

    focus: true

    Keys.onPressed: event => {
        if (event.key === Qt.Key_Escape) {
            root.closeRequested();
            event.accepted = true;
        } else if ((event.key === Qt.Key_Return || event.key === Qt.Key_Enter) && root.locked) {
            root.unlockRequested();
            event.accepted = true;
        }
    }

    implicitHeight: column.implicitHeight + Style.space(16)

    Column {
        id: column
        anchors.left: parent.left
        anchors.right: parent.right
        anchors.top: parent.top
        anchors.margins: Style.space(10)
        spacing: Style.space(8)

        PanelSeparator { width: parent.width }

        Column {
            width: parent.width
            topPadding: Style.space(12)
            spacing: Style.space(6)

            Text {
                anchors.horizontalCenter: parent.horizontalCenter
                textFormat: Text.PlainText
                text: root.locked ? "\u{F030B}" : "\u{F0780}"
                color: root.locked ? Theme.primary : Theme.surfaceVariantText
                opacity: root.locked ? 0.85 : 1.0
                font.family: "Symbols Nerd Font"
                font.pixelSize: Style.space(38)
            }

            Text {
                anchors.horizontalCenter: parent.horizontalCenter
                textFormat: Text.PlainText
                text: root.titleText
                color: Theme.surfaceText
                font.family: Style.font.family
                font.pixelSize: Style.space(20)
                font.bold: true
            }

            Text {
                objectName: "passmanStatusText"
                anchors.horizontalCenter: parent.horizontalCenter
                width: parent.width
                horizontalAlignment: Text.AlignHCenter
                wrapMode: Text.Wrap
                textFormat: Text.PlainText
                color: Theme.surfaceVariantText
                font.family: Style.font.family
                font.pixelSize: Style.font.caption
                text: root.hintText
            }

            DButton {
                id: unlockButton
                objectName: "passmanUnlock"
                visible: root.locked
                anchors.horizontalCenter: parent.horizontalCenter
                width: parent.width
                text: "Unlock Vault"
                onClicked: root.unlockRequested()
            }
        }
    }
}

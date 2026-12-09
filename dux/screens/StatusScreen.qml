// Derived from coldi1337/dms-bitwarden-cli@fae8cc8 Panel.qml empty/status overlay (MIT). See dux/THIRD-PARTY-NOTICES.md.
// The not-connected, version-mismatch and vault-locked views. The locked view
// has an Unlock vault button that runs `rbw unlock` (through PassmanService).
import QtQuick
import qs.Common
import qs.DCommon.Widgets

FocusScope {
    id: root

    property string reason: "not-connected" // not-connected | version-mismatch | locked

    signal unlockRequested()
    signal closeRequested()

    function focusInitial() {
        if (root.reason === "locked" && unlockButton.visible)
            unlockButton.forceActiveFocus();
        else
            root.forceActiveFocus();
    }

    focus: true

    Keys.onPressed: event => {
        if (event.key === Qt.Key_Escape) {
            root.closeRequested();
            event.accepted = true;
        }
    }

    implicitHeight: column.implicitHeight + Theme.spacingS * 2

    Column {
        id: column
        anchors.left: parent.left
        anchors.right: parent.right
        anchors.top: parent.top
        anchors.margins: Theme.spacingS
        spacing: Theme.spacingS

        StyledText {
            objectName: "passmanStatusText"
            width: parent.width
            wrapMode: Text.Wrap
            textFormat: Text.PlainText
            color: Theme.surfaceText
            text: root.reason === "version-mismatch" ? "Passman broker version does not match this plugin."
                : root.reason === "locked" ? "Vault is locked"
                : "Passman broker not running"
        }

        DButton {
            id: unlockButton
            objectName: "passmanUnlock"
            visible: root.reason === "locked"
            text: "Unlock vault"
            onClicked: root.unlockRequested()
        }
    }
}

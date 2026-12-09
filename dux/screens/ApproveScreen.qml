// Derived from coldi1337/dms-bitwarden-cli@fae8cc8 Panel.qml approval view (MIT). See dux/THIRD-PARTY-NOTICES.md.
// The fill approval: item, site, the fixed one-time-code/Jev/overwrite lines,
// the vault PIN when needed, and Approve/Deny. After the answer it shows
// "Checking…" and then the broker's prompt-result.
import QtQuick
import qs.Common
import qs.DCommon.Widgets
import "../PassmanProtocol.js" as Logic

FocusScope {
    id: root

    property var prompt: null
    property string phase: "idle" // idle | checking | result
    property string resultText: ""
    property bool resultOk: false

    // Input guard, not a focus timer: ignore Enter/Return for a short time
    // after the prompt appears so a key still in flight cannot approve it. A
    // mouse click on Approve is allowed at once.
    readonly property int enterGuardMs: 500
    property double promptShownAt: 0
    property double pointerPressAt: 0
    function enterReady() {
        return root.promptShownAt > 0 && (Date.now() - root.promptShownAt) >= root.enterGuardMs;
    }
    function markShown() {
        root.promptShownAt = Date.now();
    }

    signal approveRequested(string pin)
    signal denyRequested()

    function focusInitial() {
        if (pinField.visible)
            pinField.forceActiveFocus();
        else
            approveButton.forceActiveFocus();
    }

    function doApprove(fromPointer) {
        if (root.phase !== "idle")
            return;
        if (fromPointer !== true && !root.enterReady())
            return;
        if (root.prompt && root.prompt.pinRequired) {
            if (pinField.text.length !== 6)
                return;
            root.approveRequested(pinField.text);
        } else {
            root.approveRequested("");
        }
    }

    focus: true

    Component.onCompleted: root.markShown()
    onPromptChanged: root.markShown()

    Keys.onPressed: event => {
        if (root.phase !== "idle")
            return;
        if (event.key === Qt.Key_Return || event.key === Qt.Key_Enter) {
            root.doApprove(false);
            event.accepted = true;
        } else if (event.key === Qt.Key_Escape) {
            root.denyRequested();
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
            objectName: "passmanPromptItem"
            width: parent.width
            wrapMode: Text.Wrap
            textFormat: Text.PlainText
            font.pixelSize: Theme.fontSizeLarge
            font.weight: Font.Medium
            color: Theme.surfaceText
            text: root.prompt ? root.prompt.item : ""
        }

        StyledText {
            objectName: "passmanPromptSite"
            width: parent.width
            wrapMode: Text.Wrap
            textFormat: Text.PlainText
            color: Theme.surfaceText
            text: {
                const p = root.prompt;
                if (!p)
                    return "";
                return p.site + (p.embeddedIn ? "\ninside " + p.embeddedIn : "");
            }
        }

        StyledText {
            objectName: "passmanOtpLine"
            visible: root.prompt && root.prompt.otp === true
            width: parent.width
            wrapMode: Text.Wrap
            textFormat: Text.PlainText
            color: Theme.surfaceText
            text: Logic.OTP_LINE
        }

        StyledText {
            objectName: "passmanTotpLine"
            visible: root.prompt && root.prompt.totp === true
            width: parent.width
            wrapMode: Text.Wrap
            textFormat: Text.PlainText
            color: Theme.surfaceText
            text: Logic.TOTP_LINE
        }

        StyledText {
            objectName: "passmanJevLine"
            visible: root.prompt && root.prompt.jev === true
            width: parent.width
            wrapMode: Text.Wrap
            textFormat: Text.PlainText
            color: Theme.surfaceText
            text: Logic.JEV_LINE
        }

        StyledText {
            objectName: "passmanOverwrite"
            visible: root.prompt && root.prompt.overwrite === true
            width: parent.width
            wrapMode: Text.Wrap
            textFormat: Text.PlainText
            color: Theme.error
            text: Logic.OVERWRITE_WARNING
        }

        DTextField {
            id: pinField
            objectName: "passmanPin"
            visible: root.phase === "idle" && root.prompt && root.prompt.pinRequired === true
            width: parent.width
            placeholderText: "Vault PIN (6 digits)"
            echoMode: TextInput.Password
            maximumLength: 6
            validator: RegularExpressionValidator {
                regularExpression: /[0-9]{0,6}/
            }
            onAccepted: root.doApprove(false)
        }

        Row {
            id: buttons
            visible: root.phase === "idle"
            spacing: Theme.spacingS

            DButton {
                id: approveButton
                objectName: "passmanApprove"
                text: "Approve"
                enabled: !(root.prompt && root.prompt.pinRequired === true) || pinField.text.length === 6
                // Enter on the focused button also emits clicked; a real mouse
                // press is recorded by the observer so only that path skips the
                // guard.
                onClicked: root.doApprove(Date.now() - root.pointerPressAt < 1000)

                MouseArea {
                    anchors.fill: parent
                    onPressed: mouse => {
                        root.pointerPressAt = Date.now();
                        mouse.accepted = false;
                    }
                }
            }

            DButton {
                objectName: "passmanDeny"
                text: "Deny"
                variant: "tonal"
                onClicked: root.denyRequested()
            }
        }

        StyledText {
            objectName: "passmanChecking"
            visible: root.phase === "checking"
            width: parent.width
            textFormat: Text.PlainText
            color: Theme.surfaceVariantText
            text: "Checking…"
        }

        StyledText {
            objectName: "passmanResult"
            visible: root.phase === "result"
            width: parent.width
            wrapMode: Text.Wrap
            textFormat: Text.PlainText
            color: root.resultOk ? Theme.success : Theme.error
            text: root.resultText
        }
    }
}

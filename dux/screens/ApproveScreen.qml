// Derived from coldi1337/dms-bitwarden-cli@fae8cc8 Panel.qml approval view (MIT). See dux/THIRD-PARTY-NOTICES.md.
// The fill approval: the request line, the ITEM and SITE sections, the fixed
// one-time-code/Jev/overwrite lines, the vault PIN when needed, and
// Approve/Deny. After the answer it shows "Checking…" then the prompt-result.
import QtQuick
import qs.Common
import qs.DCommon.Widgets
import "../PassmanProtocol.js" as Logic
import "../components/kit"

FocusScope {
    id: root

    property var prompt: null
    property string phase: "idle" // idle | checking | result
    property string resultText: ""
    property bool resultOk: false
    // The prompt kind: fill (the default), edit, create or delete.
    readonly property string promptKind: root.prompt ? (root.prompt.kind ?? "fill") : "fill"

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
        if (pinBox.visible)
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

    implicitHeight: column.implicitHeight + Style.space(16)

    Column {
        id: column
        anchors.left: parent.left
        anchors.right: parent.right
        anchors.top: parent.top
        anchors.margins: Style.space(10)
        spacing: Style.space(6)

        PanelSeparator { width: parent.width }

        Row {
            width: parent.width
            spacing: Style.space(8)

            Text {
                anchors.verticalCenter: parent.verticalCenter
                text: "\u{F0306}"
                color: Theme.primary
                font.family: "Symbols Nerd Font"
                font.pixelSize: Style.font.bodySmall
            }

            Text {
                anchors.verticalCenter: parent.verticalCenter
                textFormat: Text.PlainText
                text: root.promptKind === "edit" ? "Edit request"
                    : root.promptKind === "create" ? "New item"
                    : root.promptKind === "delete" ? "Delete request"
                    : "Fill request"
                color: Theme.surfaceText
                font.family: Style.font.family
                font.pixelSize: Style.font.body
                font.bold: true
            }
        }

        PanelSectionHeader { text: "ITEM" }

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

        PanelSectionHeader { text: "SITE"; visible: root.promptKind === "fill" }

        StyledText {
            objectName: "passmanPromptSite"
            visible: root.promptKind === "fill"
            width: parent.width
            wrapMode: Text.Wrap
            textFormat: Text.PlainText
            color: Theme.surfaceText
            font.pixelSize: Style.font.bodySmall
            text: {
                const p = root.prompt;
                if (!p)
                    return "";
                return p.site + (p.embeddedIn ? "\ninside " + p.embeddedIn : "");
            }
        }

        PanelSectionHeader { text: "CHANGES"; visible: root.promptKind === "edit" || root.promptKind === "create" }

        Column {
            objectName: "passmanPromptChanges"
            visible: root.promptKind === "edit" || root.promptKind === "create"
            width: parent.width
            spacing: Style.space(2)

            Repeater {
                model: (root.promptKind === "edit" || root.promptKind === "create") ? root.prompt.changes : []
                delegate: StyledText {
                    required property var modelData
                    width: parent.width
                    wrapMode: Text.Wrap
                    textFormat: Text.PlainText
                    color: Theme.surfaceText
                    font.pixelSize: Style.font.bodySmall
                    text: "\u2022 " + modelData
                }
            }
        }

        StyledText {
            objectName: "passmanDeleteLine"
            visible: root.promptKind === "delete"
            width: parent.width
            wrapMode: Text.Wrap
            textFormat: Text.PlainText
            color: Theme.surfaceText
            text: "Move to trash"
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

        // PIN input in the original LineField look: a 42px box on
        // surfaceContainerHigh with a thin border, the accent fill and border
        // on focus. The DTextField keeps the typing behaviour.
        Rectangle {
            id: pinBox
            visible: root.phase === "idle" && root.prompt && root.prompt.pinRequired === true
            width: parent.width
            height: Style.space(42)
            radius: Style.cornerRadius
            color: pinField.activeFocus ? Theme.withAlpha(Theme.primary, 0.16) : Theme.surfaceContainerHigh
            border.width: 1
            border.color: pinField.activeFocus ? Theme.primary : Theme.withAlpha(Theme.surfaceText, 0.25)

            DTextField {
                id: pinField
                objectName: "passmanPin"
                anchors.fill: parent
                anchors.leftMargin: Style.space(10)
                anchors.rightMargin: Style.space(10)
                placeholderText: "Vault PIN (6 digits)"
                echoMode: TextInput.Password
                maximumLength: 6
                validator: RegularExpressionValidator {
                    regularExpression: /[0-9]{0,6}/
                }
                onAccepted: root.doApprove(false)
            }
        }
        Row {
            id: buttons
            visible: root.phase === "idle"
            spacing: Style.space(8)

            DButton {
                id: approveButton
                objectName: "passmanApprove"
                text: "Approve"
                variant: "filled"
                enabled: !(root.prompt && root.prompt.pinRequired === true) || pinField.text.length === 6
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
                text: "Deny (Esc)"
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

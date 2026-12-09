// Derived from coldi1337/dms-bitwarden-cli@fae8cc8 DetailField.qml and SecretField.qml (MIT). See dux/THIRD-PARTY-NOTICES.md.
// One row of the detail screen: a label, optional Reveal and Copy buttons,
// and a read-only, selectable value. Adapted from the previous Passman field
// component and the upstream DetailField/SecretField.
import QtQuick
import qs.Common
import qs.DCommon.Widgets

// One row of the details view: a label, optional Reveal and Copy buttons, and
// the value in a read-only TextEdit. The user selects any part of the text by
// mouse and copies it with Ctrl+C (the text control copies by itself). Secret
// values show bullets in a plain text until `revealed`. The component holds no
// state about the vault; PassmanWidget feeds it.
//
// Keyboard: the row has a focus item (`rowItem`). Up and Down emit `navigate`;
// Enter copies like the Copy button; Space or F2 enters text mode (the TextEdit
// takes the focus: arrows move the caret, Shift+arrows select, Ctrl+A selects
// all, Ctrl+C copies, PageUp and PageDown scroll, Escape leaves). Tab order in
// the row: text, Copy, Reveal.
Item {
    id: field

    property string label: ""
    property string text: ""
    property bool monospace: false
    // Secret rows show bullets until revealed.
    property bool secret: false
    property bool revealed: false
    property bool canReveal: false
    property bool copyEnabled: true
    // One-time code countdown. Zero means no countdown.
    property int countdownPeriod: 0
    property int countdownRemaining: 0
    // Tallest the value box grows before it scrolls.
    property int maxBodyHeight: 56
    // Shown instead of the value (for example "No notes").
    property string emptyText: ""

    signal revealClicked
    signal copyClicked
    // Up (-1) or Down (+1) pressed on the row or on one of its buttons.
    signal navigate(int delta)
    // The row (or one of its controls) got the keyboard focus.
    signal rowFocused

    readonly property bool showValue: !field.secret || field.revealed
    readonly property bool isEmpty: field.showValue && field.text === "" && field.emptyText !== ""
    readonly property bool textMode: edit.activeFocus
    readonly property bool rowActive: rowItem.activeFocus || edit.activeFocus || copyButton.activeFocus || revealButton.activeFocus
    // The real selection and the TextEdit, for the caller and tests.
    readonly property var editor: edit

    width: parent ? parent.width : 0
    implicitHeight: head.height + body.height + 4

    function focusRow() {
        rowItem.forceActiveFocus();
    }

    // Enter on the row (also from the details scope): same as Copy.
    function copyNow() {
        if (field.copyEnabled)
            field.copyClicked();
    }

    // Text mode needs a visible value. A hidden secret stays hidden.
    function enterTextMode() {
        if (!field.showValue || field.text === "")
            return;
        edit.forceActiveFocus();
        edit.cursorVisible = true;
    }

    function leaveTextMode() {
        rowItem.forceActiveFocus();
    }

    // Move the caret one box height up or down (PageUp, PageDown).
    function pageMove(direction, extend) {
        const r = edit.cursorRectangle;
        const step = Math.max(flick.height, r.height);
        const pos = edit.positionAt(r.x, Math.max(0, r.y + direction * step));
        if (extend)
            edit.moveCursorSelection(pos, TextEdit.SelectCharacters);
        else
            edit.cursorPosition = pos;
    }

    function ensureCaretVisible() {
        const r = edit.cursorRectangle;
        if (r.y < flick.contentY)
            flick.contentY = r.y;
        else if (r.y + r.height > flick.contentY + flick.height)
            flick.contentY = r.y + r.height - flick.height;
        flick.contentY = Math.max(0, Math.min(flick.maxY, flick.contentY));
    }

    onRowActiveChanged: {
        if (field.rowActive)
            field.rowFocused();
    }

    // Up and Down move between rows, except inside text mode, where they move
    // the caret. A key the row handles is accepted, so it goes no further.
    Keys.onPressed: event => {
        if (edit.activeFocus)
            return;
        if (event.key === Qt.Key_Up) {
            field.navigate(-1);
            event.accepted = true;
        } else if (event.key === Qt.Key_Down) {
            field.navigate(1);
            event.accepted = true;
        }
    }

    // Focus item of the row. First child, so Tab reaches the text first.
    Item {
        id: rowItem
        objectName: "passmanRow"
        anchors.fill: parent
        activeFocusOnTab: true

        Keys.onPressed: event => {
            if (event.key === Qt.Key_Return || event.key === Qt.Key_Enter) {
                if (!event.isAutoRepeat && field.copyEnabled)
                    field.copyClicked();
                event.accepted = true;
            } else if (event.key === Qt.Key_Space || event.key === Qt.Key_F2) {
                field.enterTextMode();
                event.accepted = true;
            } else if (event.key === Qt.Key_V && field.canReveal) {
                field.revealClicked();
                event.accepted = true;
            }
        }
    }

    // Highlight of the row that has the focus.
    Rectangle {
        anchors.fill: parent
        radius: Theme.cornerRadius
        color: field.rowActive ? Theme.withAlpha(Theme.primary, 0.12) : "transparent"
        border.width: field.rowActive ? 2 : 0
        border.color: Theme.primary
    }

    Row {
        id: head
        width: parent.width
        height: Math.max(labelText.implicitHeight, buttons.implicitHeight)
        spacing: Theme.spacingS

        StyledText {
            id: labelText
            anchors.verticalCenter: parent.verticalCenter
            width: parent.width - buttons.width - Theme.spacingS
            leftPadding: Theme.spacingS
            elide: Text.ElideRight
            textFormat: Text.PlainText
            font.pixelSize: Theme.fontSizeSmall
            font.bold: true
            color: Theme.surfaceVariantText
            text: field.label.toUpperCase() + (field.countdownRemaining > 0 ? "  " + field.countdownRemaining + "s" : "")
        }

        // Copy comes first in the tree (Tab order); right-to-left layout keeps
        // Reveal on its left on screen.
        Row {
            id: buttons
            anchors.verticalCenter: parent.verticalCenter
            spacing: Theme.spacingXS
            layoutDirection: Qt.RightToLeft

            DButton {
                id: copyButton
                objectName: "passmanCopy"
                visible: field.copyEnabled
                text: "Copy"
                variant: "tonal"
                onClicked: field.copyClicked()
            }

            DButton {
                id: revealButton
                objectName: "passmanReveal"
                visible: field.canReveal
                text: field.revealed ? "Hide" : "Reveal"
                variant: "tonal"
                onClicked: field.revealClicked()
            }
        }
    }

    Item {
        id: body
        anchors.top: head.bottom
        width: parent.width
        height: field.showValue ? Math.min(edit.contentHeight, field.maxBodyHeight) + 6 : bullets.implicitHeight + 6

        // Hidden secret: bullets, not selectable.
        StyledText {
            id: bullets
            visible: !field.showValue
            width: parent.width
            leftPadding: Theme.spacingS
            textFormat: Text.PlainText
            color: Theme.surfaceText
            text: "••••••••"
        }

        Flickable {
            id: flick
            visible: field.showValue
            anchors.fill: parent
            anchors.leftMargin: Theme.spacingS
            anchors.rightMargin: Theme.spacingS
            clip: true
            contentWidth: width
            contentHeight: edit.contentHeight
            // Mouse drag in the text selects. The wheel scrolls (WheelHandler).
            interactive: false
            boundsBehavior: Flickable.StopAtBounds

            readonly property real maxY: Math.max(0, flick.contentHeight - flick.height)

            WheelHandler {
                acceptedDevices: PointerDevice.Mouse | PointerDevice.TouchPad
                onWheel: event => {
                    if (flick.maxY <= 0) {
                        event.accepted = false;
                        return;
                    }
                    flick.contentY = Math.max(0, Math.min(flick.maxY, flick.contentY - event.angleDelta.y / 2));
                    event.accepted = true;
                }
            }

            TextEdit {
                id: edit
                objectName: "passmanText"
                width: flick.width
                readOnly: true
                selectByMouse: true
                // A read-only TextEdit selects by keyboard only when told.
                selectByKeyboard: true
                persistentSelection: true
                activeFocusOnPress: true
                textFormat: TextEdit.PlainText
                wrapMode: TextEdit.WrapAnywhere
                color: field.isEmpty ? Theme.surfaceVariantText : Theme.surfaceText
                selectionColor: Theme.primary
                selectedTextColor: Theme.primaryText
                font.pixelSize: Theme.fontSizeMedium
                font.family: field.monospace ? "monospace" : Qt.application.font.family
                text: field.isEmpty ? field.emptyText : field.text

                cursorDelegate: Rectangle {
                    width: 2
                    color: Theme.primary
                }

                onCursorRectangleChanged: field.ensureCaretVisible()

                // Text mode keys. Up, Down, Left, Right, Shift+arrows, Ctrl+A,
                // Home and End are the text control's own. Other keys, such as
                // Tab, go on.
                Keys.onPressed: event => {
                    if (event.matches(StandardKey.Copy) && edit.selectedText !== "") {
                        edit.copy();
                        event.accepted = true;
                    } else if (event.key === Qt.Key_Escape) {
                        field.leaveTextMode();
                        event.accepted = true;
                    } else if (event.key === Qt.Key_PageUp || event.key === Qt.Key_PageDown) {
                        field.pageMove(event.key === Qt.Key_PageUp ? -1 : 1, (event.modifiers & Qt.ShiftModifier) !== 0);
                        event.accepted = true;
                    } else if ((event.key === Qt.Key_Up || event.key === Qt.Key_Down) && (event.modifiers & ~Qt.ShiftModifier) === 0) {
                        // On the first line Up goes to the start, on the last
                        // line Down goes to the end. The text control does not
                        // accept the key there, so do it here and keep the key
                        // from going further.
                        const r = edit.cursorRectangle;
                        const extend = (event.modifiers & Qt.ShiftModifier) !== 0;
                        const target = event.key === Qt.Key_Up ? (r.y < r.height / 2 ? 0 : -1) : (r.y + r.height > edit.contentHeight - r.height / 2 ? edit.length : -1);
                        if (target >= 0) {
                            if (extend)
                                edit.moveCursorSelection(target, TextEdit.SelectCharacters);
                            else
                                edit.cursorPosition = target;
                            event.accepted = true;
                        }
                    }
                }
            }
        }

        // Outline of the value box in text mode.
        Rectangle {
            visible: edit.activeFocus
            anchors.fill: parent
            anchors.leftMargin: Theme.spacingS - 2
            anchors.rightMargin: Theme.spacingS - 2
            radius: 3
            color: "transparent"
            border.width: 1
            border.color: Theme.primary
        }

        // Thin scroll indicator for a value taller than its box.
        Rectangle {
            visible: field.showValue && flick.maxY > 0
            anchors.right: parent.right
            width: 3
            radius: 1
            color: Theme.surfaceVariantText
            opacity: 0.5
            y: flick.maxY > 0 ? (flick.contentY / flick.contentHeight) * flick.height : 0
            height: flick.contentHeight > 0 ? flick.height * flick.height / flick.contentHeight : 0
        }
    }

    // Countdown bar of a one-time code.
    Rectangle {
        visible: field.countdownPeriod > 0
        anchors.left: parent.left
        anchors.leftMargin: Theme.spacingS
        anchors.bottom: parent.bottom
        height: 3
        width: field.countdownPeriod > 0 ? (parent.width - Theme.spacingS * 2) * field.countdownRemaining / field.countdownPeriod : 0
        radius: 1
        color: Theme.primary
    }
}

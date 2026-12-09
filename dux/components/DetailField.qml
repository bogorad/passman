// Derived from coldi1337/dms-bitwarden-cli@fae8cc8 DetailField.qml and SecretField.qml (MIT). See dux/THIRD-PARTY-NOTICES.md.
// One field of the detail screen, as the original draws it: an uppercase
// section header, then a box with an accent-tinted fill and a thin border that
// holds the selectable value on the left and the icon buttons on the right.
// A secret box shows bullets until revealed; a one-time code box is taller and
// carries the countdown bar. Keyboard: the box is a focus row (Up/Down move,
// Enter copies, V reveals, Space or F2 enters the text mode).
import QtQuick
import qs.Common
import qs.DCommon.Widgets
import "./kit"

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
    // Glyph of the Copy button, chosen by the caller per field kind.
    property string copyGlyph: "\u{F0219}"
    // One-time code countdown. Zero means no countdown.
    property int countdownPeriod: 0
    property int countdownRemaining: 0
    // Tallest the value box grows before it scrolls inside.
    property int maxBodyHeight: 34
    // Shown instead of the value (for example "No notes").
    property string emptyText: ""

    signal revealClicked
    signal copyClicked
    // Up (-1) or Down (+1) pressed on the row.
    signal navigate(int delta)
    // The row got the keyboard focus.
    signal rowFocused

    readonly property bool showValue: !field.secret || field.revealed
    readonly property bool isEmpty: field.showValue && field.text === "" && field.emptyText !== ""
    readonly property bool textMode: edit.activeFocus
    readonly property bool rowActive: rowItem.activeFocus || edit.activeFocus
    readonly property var editor: edit
    readonly property string headText: field.label.toUpperCase() + (field.countdownRemaining > 0 ? "  " + field.countdownRemaining + "s" : "")
    readonly property real boxHeight: {
        if (field.countdownPeriod > 0)
            return Style.space(44);
        const inner = Math.min(edit.contentHeight + Style.space(12), field.maxBodyHeight);
        return Math.max(Style.space(34), inner);
    }

    width: parent ? parent.width : 0
    implicitHeight: content.implicitHeight

    function focusRow() {
        rowItem.forceActiveFocus();
    }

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

    // Focus target, behind the content so the text still takes the mouse.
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
            } else if (event.key === Qt.Key_Up) {
                field.navigate(-1);
                event.accepted = true;
            } else if (event.key === Qt.Key_Down) {
                field.navigate(1);
                event.accepted = true;
            }
        }
    }

    Column {
        id: content
        width: parent.width
        spacing: Style.space(4)

        PanelSectionHeader {
            id: header
            width: parent.width
            wrapMode: Text.Wrap
            text: field.headText
        }

        Rectangle {
            id: box
            width: parent.width
            height: field.boxHeight
            radius: Style.cornerRadius
            color: Theme.withAlpha(Theme.primary, 0.12)
            border.width: 1
            border.color: (field.rowActive || field.textMode)
                ? Theme.primary : Theme.withAlpha(Theme.surfaceText, 0.25)

            // Right-side icon buttons, inside the box.
            Row {
                id: actions
                anchors.right: parent.right
                anchors.rightMargin: Style.space(6)
                anchors.verticalCenter: parent.verticalCenter
                spacing: Style.space(4)

                PanelActionButton {
                    objectName: "passmanReveal"
                    visible: field.canReveal
                    iconText: field.revealed ? "\u{F0209}" : "\u{F0208}"
                    size: Style.space(28)
                    fontSize: Style.space(14)
                    onClicked: field.revealClicked()
                }

                PanelActionButton {
                    objectName: "passmanCopy"
                    visible: field.copyEnabled
                    iconText: field.copyGlyph
                    size: Style.space(28)
                    fontSize: Style.space(14)
                    onClicked: field.copyClicked()
                }
            }

            // Hidden secret: bullets on the left, not selectable.
            StyledText {
                id: bullets
                visible: !field.showValue
                anchors.left: parent.left
                anchors.leftMargin: Style.space(10)
                anchors.verticalCenter: parent.verticalCenter
                textFormat: Text.PlainText
                color: Theme.surfaceText
                font.pixelSize: Style.font.body
                text: "••••••••"
            }

            Flickable {
                id: flick
                visible: field.showValue
                anchors.left: parent.left
                anchors.leftMargin: Style.space(10)
                anchors.right: actions.left
                anchors.rightMargin: Style.space(6)
                anchors.top: parent.top
                anchors.bottom: parent.bottom
                anchors.topMargin: Style.space(6)
                anchors.bottomMargin: Style.space(6)
                clip: true
                contentWidth: width
                contentHeight: edit.contentHeight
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
                    selectByKeyboard: true
                    persistentSelection: true
                    activeFocusOnPress: true
                    textFormat: TextEdit.PlainText
                    wrapMode: TextEdit.WrapAnywhere
                    color: field.isEmpty ? Theme.surfaceVariantText
                        : field.countdownPeriod > 0 ? Theme.primary : Theme.surfaceText
                    selectionColor: Theme.primary
                    selectedTextColor: Theme.primaryText
                    font.pixelSize: field.countdownPeriod > 0 ? Style.font.subtitle : Style.font.body
                    font.family: field.monospace ? "monospace" : Theme.fontFamily
                    text: field.isEmpty ? field.emptyText : field.text

                    cursorDelegate: Rectangle {
                        width: 2
                        color: Theme.primary
                    }

                    onCursorRectangleChanged: field.ensureCaretVisible()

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

            // Countdown bar inside the one-time code box.
            Rectangle {
                visible: field.countdownPeriod > 0
                anchors.left: parent.left
                anchors.leftMargin: Style.space(10)
                anchors.bottom: parent.bottom
                height: 3
                width: field.countdownPeriod > 0
                    ? (parent.width - Style.space(20)) * field.countdownRemaining / field.countdownPeriod
                    : 0
                radius: 1
                color: Theme.primary
            }
        }
    }
}

import QtQuick
import QtQuick.Templates as T

// Test stub that follows Dux's StyledButton: a T.CheckBox with Tab focus, Space
// from the template, and Enter or Return that click.
T.CheckBox {
    id: root

    property string variant: "filled"

    implicitWidth: 60
    implicitHeight: 24
    focusPolicy: Qt.StrongFocus
    checkable: false
    nextCheckState: () => checkState

    Keys.onPressed: event => {
        if (event.key !== Qt.Key_Return && event.key !== Qt.Key_Enter)
            return;
        event.accepted = true;
        if (!event.isAutoRepeat)
            click();
    }

    background: Rectangle {
        color: root.visualFocus ? "#446688" : "#335577"
    }
}

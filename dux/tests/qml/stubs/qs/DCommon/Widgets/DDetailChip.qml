import QtQuick

Rectangle {
    property string label: ""
    property string value: ""
    implicitWidth: labelText.implicitWidth + valueText.implicitWidth + 16
    implicitHeight: 24
    color: "#333333"

    Row {
        anchors.centerIn: parent
        spacing: 4
        Text { id: labelText; text: parent.parent.label + ":" }
        Text { id: valueText; text: parent.parent.value }
    }
}

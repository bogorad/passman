import QtQuick

Item {
    id: root
    property string iconName: ""
    property string size: "s"
    property string variant: "standard"
    implicitWidth: 24
    implicitHeight: 24
    signal clicked()
    MouseArea { anchors.fill: parent; onClicked: root.clicked() }
}

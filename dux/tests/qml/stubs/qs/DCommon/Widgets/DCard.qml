import QtQuick

FocusScope {
    property int pad: 8
    default property alias content: contentItem.data
    Item { id: contentItem; anchors.fill: parent }
}

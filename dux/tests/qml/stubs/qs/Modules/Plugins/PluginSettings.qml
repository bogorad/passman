import QtQuick

Item {
    property string pluginId: ""
    default property alias content: contentItem.data
    Item { id: contentItem; anchors.fill: parent }
}

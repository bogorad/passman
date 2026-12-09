import QtQuick

Flickable {
    id: root
    property bool showScrollBar: true
    property var verticalScrollBar: null
    readonly property real maxY: Math.max(0, contentHeight - height)
}

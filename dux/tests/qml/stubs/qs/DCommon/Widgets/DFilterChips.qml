import QtQuick

Item {
    property var model: []
    property int currentIndex: 0
    signal selectionChanged(int index)
}

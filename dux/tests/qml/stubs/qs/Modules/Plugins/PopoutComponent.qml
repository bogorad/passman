import QtQuick

// Test stub: a Column with the properties Dux's PopoutComponent declares.
Column {
    property string headerText: ""
    property string detailsText: ""
    property var closePopout: null
    property var parentPopout: null
    property alias headerActions: headerActionsLoader.sourceComponent

    spacing: 0

    Loader {
        id: headerActionsLoader
    }
}

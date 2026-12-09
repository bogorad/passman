import QtQuick

// Test stub: the properties PassmanWidget sets or reads.
Item {
    property var pluginService: null
    property string pluginId: ""
    property Component horizontalBarPill: null
    property Component verticalBarPill: null
    property var pillClickAction: null
    property Component popoutContent: null
    property real popoutWidth: 0
    property real popoutHeight: 0
    property real iconSize: 16
    property var pluginData: ({})

    readonly property bool interactionActive: testPopout.shouldBeVisible
    property QtObject testPopout: QtObject {
        property bool shouldBeVisible: false
    }

    // Like PopoutManager._requestPopout for the same trigger: calling it while
    // open closes the popout again.
    function triggerPopout() {
        testPopout.shouldBeVisible = !testPopout.shouldBeVisible;
    }

    function closePopout() {
        testPopout.shouldBeVisible = false;
    }
}

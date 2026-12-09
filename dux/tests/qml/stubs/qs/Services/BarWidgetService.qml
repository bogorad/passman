pragma Singleton

import QtQuick

QtObject {
    property var widget: null
    property var otherScreenWidget: null

    signal widgetRegistered(string widgetId, string screenName)
    signal widgetUnregistered(string widgetId, string screenName)

    function getWidgetOnFocusedScreen(widgetId) {
        if (widget?.pluginId === widgetId)
            return widget;
        return otherScreenWidget?.pluginId === widgetId ? otherScreenWidget : null;
    }
}

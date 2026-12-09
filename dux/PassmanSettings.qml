import QtQuick
import qs.Modules.Plugins
import "PassmanProtocol.js" as Logic

PluginSettings {
    id: root
    pluginId: "passman"

    SelectionSetting {
        settingKey: "clipboardClear"
        label: "Clear the clipboard after a copy"
        description: "The broker clears a copied password, field or one-time code only if the clipboard still holds it."
        options: Logic.CLEAR_OPTIONS
        defaultValue: "30"
    }
}

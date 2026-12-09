// Derived from coldi1337/dms-bitwarden-cli@fae8cc8 DmsUi/DmsColor.qml (MIT). See dux/THIRD-PARTY-NOTICES.md.
pragma Singleton
import QtQuick
import qs.Common

// Theme colours under short names, ported from the upstream DmsUi palette.
QtObject {
    readonly property color foreground: Theme.surfaceText
    readonly property color secondary: Theme.surfaceVariantText
    readonly property bool light: Theme.isLightMode
    readonly property color background: Theme.surface
    readonly property color accent: Theme.primary
    readonly property color urgent: Theme.error
    readonly property var popups: ({ background: Theme.surfaceContainer, border: Theme.outline, text: Theme.surfaceText })
    readonly property var tooltip: ({ background: Theme.surfaceContainerHigh, border: Theme.outline, text: Theme.surfaceText })
    readonly property var menu: ({ scrim: Theme.withAlpha(Theme.surface, 0.5) })
}

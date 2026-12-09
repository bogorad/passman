// Derived from coldi1337/dms-bitwarden-cli@fae8cc8 Panel.qml shell (MIT). See dux/THIRD-PARTY-NOTICES.md.
// Presentation only. PassmanDaemon owns the service and all state; the screens
// and components render it. The bar pill starts `rbw unlock` when the vault is
// locked; every other click opens the popout.
pragma ComponentBehavior: Bound

import QtQuick
import Quickshell
import qs.Common
import qs.DCommon.Widgets
import qs.Modules.Plugins
import "PassmanProtocol.js" as Logic
import "./components" as Components
import "./screens" as Screens

PluginComponent {
    id: root

    readonly property var daemon: pluginService?.pluginDaemonInstances[pluginId] ?? null
    readonly property string tone: daemon?.iconState ?? "grey"

    readonly property string statusState: !daemon ? "not-connected"
        : daemon.versionMismatch ? "version-mismatch"
        : !daemon.brokerConnected ? "not-connected"
        : daemon.vaultLocked ? "locked"
        : daemon.pin === "given" ? "pin-given"
        : "pin-needed"

    // The visible screen.
    readonly property string view: !daemon ? "status"
        : daemon.prompt !== null ? "approve"
        : (daemon.versionMismatch || !daemon.brokerConnected || daemon.vaultLocked) ? "status"
        : daemon.selectedId !== "" ? "detail"
        : "explorer"

    readonly property var selectedItem: {
        if (!daemon || daemon.selectedId === "")
            return null;
        const items = daemon.explorerItems ?? [];
        for (let i = 0; i < items.length; i++) {
            if (items[i].id === daemon.selectedId)
                return items[i];
        }
        return null;
    }

    readonly property var pillAction: daemon && daemon.brokerConnected && !daemon.versionMismatch && daemon.vaultLocked && daemon.prompt === null ? root.unlockVault : null

    horizontalBarPill: pill
    verticalBarPill: pill
    pillClickAction: root.pillAction
    popoutContent: popup
    popoutWidth: Math.round(520 * (Theme.fontSizeMedium / 14))
    // Follow the content height so the panel grows on every screen, capped so a
    // very tall screen scrolls inside instead. Dux places the plugin content
    // inside PopoutMetrics.contentPadding, so the panel must reserve it too.
    readonly property real popoutPadding: PopoutMetrics.contentPadding * 2
    property real contentHeight: 0
    popoutHeight: Math.min(root.contentHeight + root.popoutPadding, Math.max(0, Math.round(720 * Theme.fontScale)))

    function unlockVault() {
        root.daemon?.unlockVault();
    }

    Connections {
        target: root.daemon

        function onPromptArrived() {
            // Only open a closed popout. Calling triggerPopout while it is
            // already open makes DMS close it (same trigger), which would deny
            // the prompt that just arrived.
            if (root.daemon.claimOpen(root.daemon.promptSeq) && !root.interactionActive)
                root.triggerPopout();
        }

        function onCloseRequested() {
            root.closePopout();
        }

        function onToggleRequested() {
            if (root.interactionActive)
                root.closePopout();
            else
                root.triggerPopout();
        }
    }

    // The bar pill: a shield glyph with a small corner badge tinted by state.
    Component {
        id: pill

        Item {
            width: root.iconSize
            height: root.iconSize
            implicitWidth: root.iconSize
            implicitHeight: root.iconSize

            Text {
                anchors.centerIn: parent
                text: "\u{F0780}"
                color: root.tone === "green" ? Theme.success : root.tone === "yellow" ? Theme.warning : root.tone === "red" ? Theme.error : Theme.surfaceVariantText
                font.family: "Symbols Nerd Font"
                font.pixelSize: root.iconSize
            }

            Rectangle {
                width: Math.round(root.iconSize * 0.62)
                height: width
                radius: width / 2
                anchors.right: parent.right
                anchors.top: parent.top
                color: root.tone === "green" ? Theme.success : root.tone === "yellow" ? Theme.warning : root.tone === "red" ? Theme.error : Theme.surfaceVariantText

                Text {
                    anchors.centerIn: parent
                    text: root.tone === "red" ? "\u{F033E}" : root.tone === "yellow" ? "\u{F0306}" : root.tone === "green" ? "\u{F012C}" : "\u{F0319}"
                    color: Theme.surface
                    font.family: "Symbols Nerd Font"
                    font.pixelSize: Math.round(root.iconSize * 0.45)
                }
            }
        }
    }

    Component {
        id: popup

        PopoutComponent {
            id: pop

            readonly property var daemon: root.daemon
            readonly property bool shown: pop.parentPopout?.shouldBeVisible ?? false
            readonly property string viewKey: root.view

            focus: true
            headerText: ""

            function refocus() {
                const screen = screenLoader.item;
                if (screen && screen.focusInitial)
                    screen.focusInitial();
            }

            onShownChanged: {
                if (pop.shown) {
                    pop.daemon?.popupOpened();
                    Qt.callLater(pop.refocus);
                } else {
                    pop.daemon?.popupClosed();
                }
            }

            Component.onCompleted: {
                root.contentHeight = pop.implicitHeight
                if (pop.shown)
                    pop.daemon?.popupOpened();
            }

            Component.onDestruction: {
                if (pop.shown)
                    pop.daemon?.popupClosed();
            }

            onViewKeyChanged: Qt.callLater(pop.refocus)
            onImplicitHeightChanged: root.contentHeight = pop.implicitHeight

            Column {
                id: mainColumn
                width: parent.width
                spacing: 12

                Components.PanelHeader {
                    title: "Passman"
                    status: Logic.connectionText(root.statusState)
                    count: root.view === "explorer" || root.view === "detail" ? (root.daemon?.explorerItems?.length ?? 0) : -1
                    canLock: root.daemon?.brokerConnected === true && root.daemon?.versionMismatch !== true && root.daemon?.vaultLocked !== true
                    onLockRequested: root.daemon?.lockVault()
                    onCloseRequested: {
                        if (pop.closePopout)
                            pop.closePopout();
                    }
                }

                Components.QuickBar {
                    visible: root.view === "explorer" || root.view === "detail"
                    onSyncRequested: root.daemon?.syncVault()
                }

                Loader {
                    id: screenLoader
                    objectName: "passmanScreenLoader"
                    width: parent.width
                    sourceComponent: root.view === "approve" ? approveScreen
                        : root.view === "detail" ? detailScreen
                        : root.view === "explorer" ? explorerScreen
                        : statusScreen

                    onLoaded: Qt.callLater(pop.refocus)
                }
            }

            // Notice overlay, 10px above the bottom.
            Components.StatusNotice {
                objectName: "passmanNotice"
                anchors.horizontalCenter: parent.horizontalCenter
                anchors.bottom: parent.bottom
                anchors.bottomMargin: 10
                z: 20
                message: root.daemon?.noticeText ?? ""
                level: root.daemon?.noticeLevel ?? "info"
                onDismissed: root.daemon?.dismissNotice()
            }

            // A fallback: a screen that does not consume Escape lets the popout
            // close, like Dux's own popout shell.
            Keys.onPressed: event => {
                if (event.key === Qt.Key_L && (event.modifiers & Qt.ControlModifier)) {
                    pop.daemon?.lockVault();
                    event.accepted = true;
                } else if (event.key === Qt.Key_Escape) {
                    if (pop.closePopout)
                        pop.closePopout();
                    event.accepted = true;
                }
            }

            Component {
                id: approveScreen

                Screens.ApproveScreen {
                    prompt: root.daemon?.prompt ?? null
                    phase: root.daemon?.promptPhase ?? "idle"
                    resultText: root.daemon?.promptResultText ?? ""
                    resultOk: root.daemon?.promptResultOk ?? false
                    onApproveRequested: pin => root.daemon?.approve(pin)
                    onDenyRequested: root.daemon?.deny()
                }
            }

            Component {
                id: explorerScreen

                Screens.ExplorerScreen {
                    items: root.daemon?.explorerItems ?? []
                    hint: root.daemon?.explorerHint ?? ""
                    siteEnabled: root.daemon?.siteEnabled ?? false
                    loading: root.daemon?.explorerLoading ?? false
                    error: root.daemon?.explorerError ?? ""
                    statusText: root.daemon?.statusText ?? ""
                    statusIsError: root.daemon?.statusIsError ?? false
                    onItemOpened: itemId => root.daemon?.selectItem(itemId)
                    onSiteRemoved: root.daemon?.setSiteEnabled(false)
                    onPasswordCopied: itemId => root.daemon?.copyPassword(itemId)
                    onUserCopied: text => root.daemon?.copyText(text)
                    onTotpCopied: itemId => root.daemon?.copyTotp(itemId)
                    onLockRequested: root.daemon?.lockVault()
                    onSyncRequested: root.daemon?.syncVault()
                    onCloseRequested: {
                        if (pop.closePopout)
                            pop.closePopout();
                    }
                }
            }

            Component {
                id: detailScreen

                Screens.DetailScreen {
                    item: root.selectedItem
                    details: root.daemon?.details ?? null
                    detailsError: root.daemon?.detailsError ?? ""
                    revealedId: root.daemon?.revealedId ?? ""
                    revealedPassword: root.daemon?.revealedPassword ?? ""
                    revealedFields: root.daemon?.revealedFields ?? ({})
                    statusText: root.daemon?.statusText ?? ""
                    statusIsError: root.daemon?.statusIsError ?? false
                    totpCode: root.daemon?.totpCode ?? ""
                    totpPeriod: root.daemon?.totpPeriod ?? 0
                    totpRemaining: root.daemon?.totpRemaining ?? 0
                    totpItemId: root.daemon?.totpItemId ?? ""
                    onBackRequested: root.daemon?.selectItem("")
                    onCopyPlain: (text, kind) => root.daemon?.copyText(text)
                    onCopyPassword: itemId => root.daemon?.copyPassword(itemId)
                    onCopyField: (itemId, index) => root.daemon?.copyField(itemId, index)
                    onCopyNotes: itemId => root.daemon?.copyNotes(itemId)
                    onCopyTotp: itemId => root.daemon?.copyTotp(itemId)
                    onRevealPassword: itemId => root.daemon?.toggleReveal(itemId)
                    onRevealField: (itemId, index) => root.daemon?.toggleFieldReveal(itemId, index)
                }
            }

            Component {
                id: statusScreen

                Screens.StatusScreen {
                    reason: root.statusState
                    onUnlockRequested: root.daemon?.unlockVault()
                    onCloseRequested: {
                        if (pop.closePopout)
                            pop.closePopout();
                    }
                }
            }
        }
    }
}

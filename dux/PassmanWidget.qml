// Derived from coldi1337/dms-bitwarden-cli@fae8cc8 Panel.qml shell (MIT). See dux/THIRD-PARTY-NOTICES.md.
// Presentation only. PassmanDaemon owns the service and all state; the screens
// and components render it. The bar pill starts `rbw unlock` when the vault is
// locked; every other click opens the popout.
pragma ComponentBehavior: Bound

import QtQuick
import QtQuick.Shapes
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
        : daemon.editing === true ? "edit"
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

    // The bar pill: the half-filled shield, with no badge, coloured by state:
    // red locked, amber PIN needed, green PIN given, grey not connected.
    // SVG path: Material Design Icons "shield-half-full" (Apache-2.0), the
    // same file as extension/packaging/icons/mdi/shield-half-full.svg.
    readonly property string shieldPath: "M21,11C21,16.55 17.16,21.74 12,23C6.84,21.74 3,16.55 3,11V5L12,1L21,5V11M12,21C15.75,20 19,15.54 19,11.22V6.3L12,3.18V21Z"
    // A clear red and yellow (the theme's error and warning tints are pink and
    // peach); green stays the theme's success color.
    readonly property color shieldRed: "#e53935"
    readonly property color shieldYellow: "#fdd835"
    readonly property color shieldColor: root.tone === "green" ? Theme.success : root.tone === "yellow" ? root.shieldYellow : root.tone === "red" ? root.shieldRed : Theme.surfaceVariantText

    Component {
        id: pill

        Item {
            width: root.iconSize
            height: root.iconSize
            implicitWidth: root.iconSize
            implicitHeight: root.iconSize

            Shape {
                objectName: "passmanPillShield"
                width: 24
                height: 24
                anchors.centerIn: parent
                scale: root.iconSize / 24
                layer.enabled: true
                layer.samples: 4

                ShapePath {
                    strokeWidth: -1
                    fillColor: root.shieldColor

                    PathSvg {
                        path: root.shieldPath
                    }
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
                    canCreate: root.view === "explorer"
                    onNewItemRequested: root.daemon?.beginCreate()
                    onSyncRequested: root.daemon?.syncVault()
                }

                Loader {
                    id: screenLoader
                    objectName: "passmanScreenLoader"
                    width: parent.width
                    sourceComponent: root.view === "approve" ? approveScreen
                        : root.view === "edit" ? editScreen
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
                    choosingType: root.daemon?.choosingType ?? false
                    loading: root.daemon?.explorerLoading ?? false
                    error: root.daemon?.explorerError ?? ""
                    statusText: root.daemon?.statusText ?? ""
                    statusIsError: root.daemon?.statusIsError ?? false
                    onItemOpened: itemId => root.daemon?.selectItem(itemId)
                    onSiteRemoved: root.daemon?.setSiteEnabled(false)
                    onPasswordCopied: itemId => root.daemon?.copyPassword(itemId)
                    onUserCopied: text => root.daemon?.copyText(text)
                    onTotpCopied: itemId => root.daemon?.copyTotp(itemId)
                    onNewItemRequested: root.daemon?.beginCreate()
                    onCreateTypeChosen: itemType => root.daemon?.startCreate(itemType)
                    onCreateChoiceCancelled: root.daemon?.cancelCreateChoice()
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
                    onEditRequested: root.daemon?.startEdit(root.selectedItem ? root.selectedItem.id : "")
                    onCopyPlain: (text, kind) => root.daemon?.copyText(text)
                    onCopyPassword: itemId => root.daemon?.copyPassword(itemId)
                    onCopyField: (itemId, index) => root.daemon?.copyField(itemId, index)
                    onCopyNotes: itemId => root.daemon?.copyNotes(itemId)
                    onCopyTotp: itemId => root.daemon?.copyTotp(itemId)
                    onRevealPassword: itemId => root.daemon?.toggleReveal(itemId)
                    onRevealField: (itemId, index) => root.daemon?.toggleFieldReveal(itemId, index)
                    onDeleteRequested: itemId => root.daemon?.deleteItem(itemId)
                }
            }

            Component {
                id: editScreen

                Screens.EditScreen {
                    form: root.daemon?.editorForm ?? null
                    restore: root.daemon?.editRestore ?? null
                    editError: root.daemon?.editError ?? ""
                    generatedHandle: root.daemon?.editGeneratedHandle ?? ""
                    generatedValue: root.daemon?.editGeneratedValue ?? ""
                    summaryLabels: root.daemon?.editSummaryLabels ?? []
                    summaryWaiting: root.daemon?.editSummaryWaiting ?? false
                    saving: (root.daemon?.editSaveId ?? "") !== ""
                    onSummaryRequested: changes => root.daemon?.requestEditSummary(changes)
                    onSaveRequested: changes => root.daemon?.confirmEdit(changes)
                    onStateSaved: snapshot => root.daemon?.saveEditState(snapshot)
                    onCancelRequested: root.daemon?.cancelEdit()
                    onGenerateRequested: length => root.daemon?.generatePassword(length)
                    onRevealGeneratedRequested: root.daemon?.revealGenerated()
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

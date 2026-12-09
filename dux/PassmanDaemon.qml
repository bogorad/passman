import QtQuick
import qs.Modules.Plugins

// One owner for the whole plugin: it holds one PassmanService and forwards its
// state and functions to the widget. The service owns the socket, the vault
// state, the prompt, the explorer and the clipboard. Nothing here renders.
PluginComponent {
    id: root

    readonly property var service: svc

    readonly property bool brokerConnected: svc.brokerConnected
    readonly property bool versionMismatch: svc.versionMismatch
    readonly property bool vaultLocked: svc.vaultLocked
    readonly property string pin: svc.pin
    readonly property string iconState: svc.iconState

    readonly property var prompt: svc.prompt
    readonly property int promptSeq: svc.promptSeq
    readonly property string promptPhase: svc.promptPhase
    readonly property string promptResultText: svc.promptResultText
    readonly property bool promptResultOk: svc.promptResultOk

    readonly property string noticeText: svc.noticeText
    readonly property string noticeLevel: svc.noticeLevel

    readonly property var explorerItems: svc.explorerItems
    readonly property string explorerHint: svc.explorerHint
    readonly property bool siteEnabled: svc.siteEnabled
    readonly property bool explorerLoading: svc.explorerLoading
    readonly property string explorerError: svc.explorerError
    readonly property string explorerId: svc.explorerId
    readonly property string selectedId: svc.selectedId
    readonly property var details: svc.details
    readonly property string detailsError: svc.detailsError
    readonly property string statusText: svc.statusText
    readonly property bool statusIsError: svc.statusIsError
    readonly property string revealedId: svc.revealedId
    readonly property string revealedPassword: svc.revealedPassword
    readonly property var revealedFields: svc.revealedFields
    readonly property string totpCode: svc.totpCode
    readonly property int totpPeriod: svc.totpPeriod
    readonly property int totpRemaining: svc.totpRemaining
    readonly property string totpItemId: svc.totpItemId

    readonly property bool editing: svc.editing
    readonly property var editorForm: svc.editorForm
    readonly property string editError: svc.editError
    readonly property string editSaveId: svc.editSaveId
    readonly property var editRestore: svc.editRestore
    readonly property string editGeneratedHandle: svc.editGeneratedHandle
    readonly property string editGeneratedValue: svc.editGeneratedValue
    readonly property var editSummaryLabels: svc.editSummaryLabels
    readonly property bool editSummaryWaiting: svc.editSummaryWaiting
    readonly property bool choosingType: svc.choosingType

    signal promptArrived()
    signal closeRequested()
    signal toggleRequested()

    Connections {
        target: svc
        function onPromptArrived() { root.promptArrived(); }
        function onCloseRequested() { root.closeRequested(); }
        function onToggleRequested() { root.toggleRequested(); }
    }

    function claimOpen(seq) { return svc.claimOpen(seq); }
    function popupOpened() { svc.popupOpened(); }
    function popupClosed() { svc.popupClosed(); }
    function openExplorer() { svc.openExplorer(); }
    function selectItem(itemId) { svc.selectItem(itemId); }
    function setSiteEnabled(value) { svc.setSiteEnabled(value); }
    function copyText(text) { svc.copyText(text); }
    function copyPassword(itemId) { svc.copyPassword(itemId); }
    function copyField(itemId, index) { svc.copyField(itemId, index); }
    function copyNotes(itemId) { svc.copyNotes(itemId); }
    function copyTotp(itemId) { svc.copyTotp(itemId); }
    function syncVault() { svc.syncVault(); }
    function toggleReveal(itemId) { svc.toggleReveal(itemId); }
    function toggleFieldReveal(itemId, index) { svc.toggleFieldReveal(itemId, index); }
    function approve(pinValue) { return svc.approve(pinValue); }
    function deny() { svc.deny(); }
    function unlockVault() { svc.unlockVault(); }
    function lockVault() { svc.lockVault(); }
    function togglePanel() { svc.togglePanel(); }
    function dismissNotice() { svc.dismissNotice(); }
    function startEdit(itemId) { svc.startEdit(itemId); }
    function cancelEdit() { svc.cancelEdit(); }
    function confirmEdit(changes) { return svc.confirmEdit(changes); }
    function generatePassword(length) { svc.generatePassword(length); }
    function revealGenerated() { svc.revealGenerated(); }
    function saveEditState(snapshot) { svc.saveEditState(snapshot); }
    function requestEditSummary(changes) { return svc.requestEditSummary(changes); }
    function beginCreate() { svc.beginCreate(); }
    function cancelCreateChoice() { svc.cancelCreateChoice(); }
    function startCreate(itemType) { svc.startCreate(itemType); }
    function deleteItem(itemId) { return svc.deleteItem(itemId); }

    PassmanService {
        id: svc
        pluginData: root.pluginData
    }
}

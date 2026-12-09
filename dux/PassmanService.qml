pragma ComponentBehavior: Bound

import QtQuick
import Quickshell
import Quickshell.Io
import qs.Services
import "PassmanProtocol.js" as Logic

// All of the Passman state and every side effect. The widget and the screens
// only render and call these functions. Dux is UI only: this file never runs
// `rbw get` and never reads the vault. Secrets (a PIN, a revealed password, a
// revealed field value) live here only until the drop rules say to clear them,
// and are never logged.
Item {
    id: svc

    // Bound by PassmanDaemon to the plugin settings.
    property var pluginData: ({})

    readonly property string runtimeDir: Quickshell.env("XDG_RUNTIME_DIR") ?? ""
    readonly property string sockPath: svc.runtimeDir === "" ? "" : svc.runtimeDir + "/passman/dux.sock"

    // ---- connection and vault state -------------------------------------

    property bool brokerConnected: false
    property bool versionMismatch: false
    // True only after a valid passman-dux/9 hello from the broker. Before it,
    // any first line that is not that hello is a version mismatch.
    property bool helloDone: false
    property bool vaultLocked: true
    property string pin: "unknown" // needed | given | unknown
    // grey: no broker or version mismatch; red: vault locked; yellow: PIN
    // needed; green: PIN given.
    readonly property string iconState: (svc.versionMismatch || !svc.brokerConnected) ? "grey" : svc.vaultLocked ? "red" : svc.pin === "given" ? "green" : "yellow"

    // ---- fill prompt -----------------------------------------------------

    // {id, item, site, embeddedIn, pinRequired, overwrite, totp, jev, otp}
    property var prompt: null
    property int promptSeq: 0
    // idle: waiting for the answer; checking: the answer was sent and the
    // broker is processing it; result: the broker sent prompt-result.
    property string promptPhase: "idle"
    property string promptResultText: ""
    property bool promptResultOk: false
    property int claimedSeq: 0
    property bool autoOpened: false
    property int openCount: 0

    // ---- notices ---------------------------------------------------------

    // A small queue so several notices that arrive together (fill-done and
    // totp-copied after an approval) are not lost. At most four are kept.
    // shownAt is 0 until the strip renders the notice.
    property var noticeQueue: []
    property string noticeText: ""
    property string noticeLevel: "info" // info | error
    property int noticeSeq: 0

    // ---- explorer --------------------------------------------------------

    property string explorerId: ""
    property bool explorerLoading: false
    property var explorerItems: []
    property string explorerHint: "" // "" means no hint
    property bool siteEnabled: false
    property string explorerError: ""
    property string selectedId: ""
    property var details: null // {itemId, notes, fields: [{index, name}]}
    property string detailsId: ""
    property string detailsError: ""
    property string statusText: ""
    property bool statusIsError: false
    property int statusToken: 0
    property string revealedId: ""
    property string revealedPassword: ""
    property var revealedFields: ({})
    // The one-time code of the open detail. It holds only the code, the period
    // and the seconds left. It is dropped like a revealed password.
    property string totpCode: ""
    property int totpPeriod: 0
    property int totpRemaining: 0
    property string totpItemId: ""
    property string totpRequestId: ""
    property string syncId: ""
    // One-time-code retry timing. The defaults are the spec: watch a
    // request for 3 s, then back off 5 s, then 10 s.
    property int totpWatchMs: 3000
    property int totpBackoffFirstMs: 5000
    property int totpBackoffMaxMs: 10000
    property int totpBackoffMs: 0
    property var pending: ({})
    property int retryMs: 1000
    property string _lastClear: ""

    // ---- edit -----------------------------------------------------------

    property bool editing: false
    property var editorForm: null
    property string editError: ""
    property string editOpenId: ""
    property string editSaveId: ""
    property string editGenerateId: ""
    property string editRevealId: ""
    property string editGeneratedHandle: ""
    property string editGeneratedValue: ""
    // The broker-built summary labels for the pending save, so the summary the
    // user confirms says exactly what the broker will approve. Waiting is true
    // until the broker answers edit-summary.
    property string editSummaryId: ""
    property var editSummaryLabels: []
    property bool editSummaryWaiting: false
    // A new-item flow: the user picked New item and is choosing a type, or
    // the create form is open (editing is true and editorForm.itemId is "").
    property bool choosingType: false
    property string deleteId: ""
    // The live edit form state, kept so the approval screen (a conflict, a
    // wrong PIN, a deny) does not lose the typed edits.
    property var editRestore: null

    signal promptArrived()
    signal closeRequested()
    signal toggleRequested()

    function warn(message) {
        console.warn("[passman] " + message);
    }

    function clearSetting() {
        return svc.pluginData && svc.pluginData.clipboardClear !== undefined ? String(svc.pluginData.clipboardClear) : "30";
    }

    // ---- socket ----------------------------------------------------------

    function send(message) {
        const socket = sockLoader.item;
        if (!socket || !socket.connected)
            return false;
        socket.write(Logic.encode(message));
        socket.flush();
        return true;
    }

    function onSocketState(up) {
        if (up) {
            retryTimer.stop();
            svc.brokerConnected = true;
            svc.helloDone = false;
            svc.send(Logic.buildHello(Logic.clipboardClearValue(svc.clearSetting())));
            return;
        }
        svc.connectionLost();
    }

    function connectionLost() {
        svc.brokerConnected = false;
        svc.helloDone = false;
        svc.pin = "unknown";
        svc.endPrompt();
        svc.dropExplorer();
        svc.dropEdit();
        svc.scheduleRetry();
    }

    function scheduleRetry() {
        if (retryTimer.running)
            return;
        retryTimer.interval = svc.retryMs;
        svc.retryMs = Math.min(svc.retryMs * 2, 30000);
        retryTimer.start();
    }

    function dial() {
        if (svc.sockPath === "") {
            svc.warn("XDG_RUNTIME_DIR is not set; not connecting");
            return;
        }
        // Quickshell's Socket cannot redial after a failed attempt, so every
        // attempt gets a fresh Socket.
        sockLoader.active = false;
        sockLoader.active = true;
    }

    Loader {
        id: sockLoader
        active: false
        onLoaded: item.connected = true
        sourceComponent: Socket {
            path: svc.sockPath
            parser: SplitParser {
                onRead: line => svc.handleLine(line)
            }
            onConnectionStateChanged: svc.onSocketState(connected)
            onError: err => {
                if (!svc.brokerConnected)
                    svc.scheduleRetry();
            }
        }
    }

    Timer {
        id: retryTimer
        repeat: false
        onTriggered: svc.dial()
    }

    Component.onCompleted: {
        svc._lastClear = svc.clearSetting();
        svc.dial();
    }

    // Resend the setting when it changes.
    onPluginDataChanged: {
        const value = svc.clearSetting();
        if (value === svc._lastClear)
            return;
        svc._lastClear = value;
        if (svc.brokerConnected)
            svc.send(Logic.buildSettings(Logic.clipboardClearValue(value)));
    }

    // ---- broker messages -------------------------------------------------

    function handleLine(line) {
        const msg = Logic.parseBrokerLine(line);
        // The broker's very first line must be a valid passman-dux/9 hello. A
        // line with another version, or one that does not parse, is a version
        // mismatch: show it and wait 30 s instead of reconnect storming.
        if (!svc.helloDone) {
            if (msg === null || msg.type !== "hello" || msg.mismatch) {
                svc.onVersionMismatch();
                return;
            }
            svc.onHello(msg);
            return;
        }
        if (msg === null) {
            svc.warn("ignored an invalid line from the broker");
            return;
        }
        switch (msg.type) {
        case "hello":
            svc.onHello(msg);
            break;
        case "vault":
            svc.onVault(msg);
            break;
        case "prompt":
            svc.beginPrompt(msg);
            break;
        case "cancel":
            svc.onCancel(msg);
            break;
        case "prompt-result":
            svc.onPromptResult(msg);
            break;
        case "notice":
            svc.onNotice(msg);
            break;
        case "explorer-items":
            svc.onExplorerItems(msg);
            break;
        case "explorer-error":
            svc.onExplorerError(msg);
            break;
        case "password":
            svc.onPassword(msg);
            break;
        case "item-details":
            svc.onDetails(msg);
            break;
        case "field":
            svc.onField(msg);
            break;
        case "copied":
            svc.onCopied(msg);
            break;
        case "totp":
            svc.onTotp(msg);
            break;
        case "synced":
            svc.onSynced(msg);
            break;
        case "edit-form":
            svc.onEditForm(msg);
            break;
        case "generated":
            svc.onGenerated(msg);
            break;
        case "generated-value":
            svc.onGeneratedValue(msg);
            break;
        case "edit-summary":
            svc.onEditSummary(msg);
            break;
        case "edit-saved":
            svc.onEditSaved(msg);
            break;
        case "item-created":
            svc.onItemCreated(msg);
            break;
        case "item-deleted":
            svc.onItemDeleted(msg);
            break;
        case "edit-error":
            svc.onEditError(msg);
            break;
        }
    }

    function onHello(msg) {
        if (msg.mismatch) {
            svc.onVersionMismatch();
            return;
        }
        // A valid hello is the only place the backoff resets.
        svc.helloDone = true;
        svc.versionMismatch = false;
        svc.retryMs = 1000;
    }

    function onVersionMismatch() {
        svc.helloDone = false;
        svc.versionMismatch = true;
        svc.brokerConnected = false;
        svc.retryMs = 30000;
        svc.scheduleRetry();
        sockLoader.active = false;
        svc.warn("broker protocol version does not match");
    }

    function onVault(msg) {
        svc.vaultLocked = msg.locked;
        svc.pin = msg.pin;
        if (msg.locked) {
            svc.dropExplorer();
            svc.dropEdit();
            svc.closeRequested();
        }
    }

    // ---- fill prompt -----------------------------------------------------

    function beginPrompt(msg) {
        // A new prompt starts with a clean strip; a stale notice must not show.
        svc.clearNotices();
        svc.prompt = {
            id: msg.id,
            item: msg.item,
            site: msg.site,
            embeddedIn: msg.embeddedIn,
            pinRequired: msg.pinRequired,
            overwrite: msg.overwrite,
            totp: msg.totp,
            jev: msg.jev,
            otp: msg.otp,
            kind: msg.kind,
            changes: msg.changes
        };
        svc.promptPhase = "idle";
        svc.promptResultText = "";
        svc.promptResultOk = false;
        svc.autoOpened = false;
        svc.promptSeq++;
        svc.promptArrived();
    }

    function endPrompt() {
        svc.prompt = null;
        svc.promptPhase = "idle";
        svc.promptResultText = "";
        svc.promptResultOk = false;
    }

    function claimOpen(seq) {
        if (svc.claimedSeq === seq)
            return false;
        svc.claimedSeq = seq;
        svc.autoOpened = true;
        return true;
    }

    function approve(pinValue) {
        const p = svc.prompt;
        if (p === null || svc.promptPhase !== "idle")
            return false;
        if (p.pinRequired && (typeof pinValue !== "string" || !/^[0-9]{6}$/.test(pinValue)))
            return false;
        svc.send(Logic.buildAnswer(p.id, true, p.pinRequired ? pinValue : null));
        svc.promptPhase = "checking";
        return true;
    }

    function deny() {
        const p = svc.prompt;
        if (p === null || svc.promptPhase !== "idle")
            return;
        svc.send(Logic.buildAnswer(p.id, false));
        svc.promptPhase = "checking";
    }

    function onCancel(msg) {
        if (svc.prompt === null || svc.prompt.id !== msg.id || svc.promptPhase !== "idle")
            return;
        svc.endPrompt();
        svc.afterPromptEnded(false);
    }

    function onPromptResult(msg) {
        if (svc.prompt === null || svc.prompt.id !== msg.id)
            return;
        svc.promptPhase = "result";
        svc.promptResultOk = msg.result === "approved";
        svc.promptResultText = Logic.promptResultText(msg.result, msg.retryAfter);
        // The popout may have been closed while the broker was checking (for
        // example the user closed it). No screen can show the result then, so
        // end the prompt now and toast the fixed text; otherwise the stale
        // result would block the next open.
        if (svc.openCount === 0) {
            const text = svc.promptResultText;
            svc.endPrompt();
            svc.autoOpened = false;
            if (svc.promptResultOk || msg.result === "denied" || msg.result === "cancelled")
                ToastService.showInfo(text);
            else
                ToastService.showError(text);
            return;
        }
        // A fill prompt closes after 1.5 s. An edit, create or delete prompt
        // stays so the user sees the result; its reply (or edit-error) ends it.
        const isEdit = svc.prompt !== null && svc.prompt.kind !== "fill";
        if (msg.result === "approved" && !isEdit)
            approvalCloseTimer.restart();
    }

    // After a withdrawn prompt: close a popup that the prompt opened, or show
    // the explorer in a popup that the user opened.
    function afterPromptEnded(answered) {
        if (answered || svc.autoOpened) {
            svc.autoOpened = false;
            svc.closeRequested();
            return;
        }
        if (svc.openCount > 0)
            svc.openExplorer();
    }

    Timer {
        id: approvalCloseTimer
        interval: 1500
        repeat: false
        onTriggered: {
            svc.endPrompt();
            svc.autoOpened = false;
            svc.closeRequested();
        }
    }

    // ---- popup lifecycle -------------------------------------------------

    function popupOpened() {
        svc.openCount++;
        closeTimer.stop();
        if (svc.openCount === 1 && svc.prompt === null)
            svc.openExplorer();
    }

    function popupClosed() {
        svc.openCount = Math.max(0, svc.openCount - 1);
        if (svc.openCount > 0)
            return;
        // Closing the popup drops an open edit without a question, like lock,
        // and tells the broker to drop its session copy.
        if (svc.editing)
            svc.cancelEdit();
        svc.dropExplorer();
        // Notices that the strip did not show for at least 1.5 s (or not at
        // all) become toasts now; the fixed text only.
        svc.flushNotices();
        closeTimer.restart();
    }

    Timer {
        id: closeTimer
        interval: 300
        onTriggered: {
            if (svc.openCount !== 0)
                return;
            if (svc.prompt !== null && svc.promptPhase === "idle")
                svc.deny();
            else if (svc.prompt !== null && svc.promptPhase !== "checking")
                svc.endPrompt();
            svc.autoOpened = false;
        }
    }

    // ---- notices ---------------------------------------------------------

    function onNotice(msg) {
        const text = Logic.noticeText(msg);
        if (text === "")
            return;
        const isError = msg.code === "totp-failed" || msg.code === "fill-failed";
        svc.showNotice(text, isError);
    }

    // Show one notice: the strip while the popout is open, else a toast.
    function showNotice(text, isError) {
        if (svc.openCount > 0) {
            let queue = svc.noticeQueue.slice();
            if (queue.length >= 4)
                queue.shift();
            queue.push({ text: text, level: isError ? "error" : "info", isError: isError, shownAt: 0 });
            svc.noticeQueue = queue;
            svc.showNoticeHead();
        } else if (isError) {
            ToastService.showError(text);
        } else {
            ToastService.showInfo(text);
        }
    }

    // Put the head notice in the strip. Record when it started to show and
    // advance after 1.5 s so every queued notice is visible in turn.
    function showNoticeHead() {
        if (svc.noticeQueue.length === 0) {
            svc.noticeText = "";
            noticeAdvanceTimer.stop();
            noticeTimer.stop();
            return;
        }
        const queue = svc.noticeQueue.slice();
        if (queue[0].shownAt === 0)
            queue[0].shownAt = Date.now();
        svc.noticeQueue = queue;
        svc.noticeText = queue[0].text;
        svc.noticeLevel = queue[0].level;
        svc.noticeSeq++;
        if (queue.length > 1) {
            noticeTimer.stop();
            noticeAdvanceTimer.restart();
        } else {
            noticeAdvanceTimer.stop();
            noticeTimer.restart();
        }
    }

    function advanceNotice() {
        if (svc.noticeQueue.length === 0)
            return;
        const queue = svc.noticeQueue.slice();
        queue.shift();
        svc.noticeQueue = queue;
        svc.showNoticeHead();
    }

    // Drop the strip without toasts (a new prompt starts clean).
    function clearNotices() {
        svc.noticeQueue = [];
        svc.noticeText = "";
        noticeTimer.stop();
        noticeAdvanceTimer.stop();
    }

    // Toast every queued notice that the strip has not shown for at least
    // 1.5 s, then clear. Fixed text only: no values, URLs or codes.
    function flushNotices() {
        const now = Date.now();
        const queue = svc.noticeQueue;
        for (let i = 0; i < queue.length; i++) {
            const notice = queue[i];
            const shownLong = notice.shownAt > 0 && (now - notice.shownAt) >= 1500;
            if (shownLong)
                continue;
            if (notice.isError)
                ToastService.showError(notice.text);
            else
                ToastService.showInfo(notice.text);
        }
        svc.clearNotices();
    }

    Timer {
        id: noticeTimer
        interval: 10000
        onTriggered: svc.clearNotices()
    }

    Timer {
        id: noticeAdvanceTimer
        interval: 1500
        repeat: false
        onTriggered: svc.advanceNotice()
    }

    function dismissNotice() {
        svc.clearNotices();
    }

    // ---- explorer --------------------------------------------------------

    function dropExplorer() {
        if (svc.explorerId !== "" && svc.brokerConnected)
            svc.send(Logic.buildExplorerClose());
        svc.explorerId = "";
        svc.explorerLoading = false;
        svc.explorerItems = [];
        svc.explorerHint = "";
        svc.siteEnabled = false;
        svc.explorerError = "";
        svc.choosingType = false;
        svc.deleteId = "";
        svc.dropDetails();
    }

    function dropDetails() {
        svc.selectedId = "";
        svc.revealedId = "";
        svc.revealedPassword = "";
        svc.dropTotp();
        svc.details = null;
        svc.detailsId = "";
        svc.detailsError = "";
        svc.revealedFields = ({});
        svc.setStatus("", false, 0);
        svc.pending = ({});
    }

    function openExplorer() {
        svc.dropExplorer();
        if (!svc.brokerConnected || svc.versionMismatch || svc.vaultLocked || svc.prompt !== null)
            return;
        svc.explorerId = Logic.newId();
        svc.explorerLoading = true;
        if (!svc.send(Logic.buildExplorerOpen(svc.explorerId))) {
            svc.explorerLoading = false;
            svc.explorerError = Logic.errorText("unavailable");
        }
    }

    function onExplorerItems(msg) {
        if (msg.id !== svc.explorerId)
            return;
        let items = svc.explorerItems.concat(msg.items);
        if (msg.done) {
            items = Logic.sortItems(items);
            svc.explorerHint = msg.hint === null ? "" : msg.hint;
            svc.siteEnabled = svc.explorerHint !== "";
            svc.explorerLoading = false;
        }
        svc.explorerItems = items;
    }

    function onExplorerError(msg) {
        if (msg.id === svc.explorerId) {
            svc.explorerLoading = false;
            svc.explorerError = Logic.errorText(msg.code);
            return;
        }
        if (msg.id === svc.detailsId) {
            svc.detailsId = "";
            svc.detailsError = Logic.errorText(msg.code);
            return;
        }
        if (msg.id === svc.syncId) {
            svc.syncId = "";
            svc.setStatus(Logic.errorText(msg.code), true, 0);
            return;
        }
        if (msg.id === svc.totpRequestId) {
            svc.totpRequestId = "";
            svc.totpCode = "";
            svc.totpRemaining = 0;
            svc.totpBackoffMs = 0;
            // A TOTP error stops the period loop; do not hammer the broker.
            totpTick.stop();
            totpWatch.stop();
            totpRetry.stop();
            svc.setStatus(Logic.errorText(msg.code), true, 0);
            return;
        }
        if (svc.pending[msg.id] !== undefined) {
            delete svc.pending[msg.id];
            svc.setStatus(Logic.errorText(msg.code), true, 0);
        }
    }

    function setSiteEnabled(value) {
        svc.siteEnabled = value === true;
    }

    function selectItem(itemId) {
        svc.choosingType = false;
        svc.dropDetails();
        svc.selectedId = itemId;
        if (itemId === "" || svc.explorerId === "")
            return;
        svc.detailsId = Logic.newId();
        if (!svc.send(Logic.buildItemDetails(svc.detailsId, itemId))) {
            svc.detailsId = "";
            svc.detailsError = Logic.errorText("unavailable");
        }
        const items = svc.explorerItems;
        for (let i = 0; i < items.length; i++) {
            if (items[i].id === itemId && items[i].hasTotp === true) {
                svc.requestTotp(itemId);
                break;
            }
        }
    }

    function onDetails(msg) {
        if (msg.id !== svc.detailsId || msg.itemId !== svc.selectedId)
            return;
        svc.detailsId = "";
        svc.details = {
            itemId: msg.itemId,
            notes: msg.notes,
            fields: msg.fields
        };
    }

    function hidePassword() {
        svc.revealedId = "";
        svc.revealedPassword = "";
    }

    // ---- one-time code ---------------------------------------------------

    function dropTotp() {
        svc.totpCode = "";
        svc.totpPeriod = 0;
        svc.totpRemaining = 0;
        svc.totpItemId = "";
        svc.totpRequestId = "";
        svc.totpBackoffMs = 0;
        totpTick.stop();
        totpWatch.stop();
        totpRetry.stop();
    }

    // Ask the broker for the current code of itemId. Only one request is in
    // flight at a time: a request that arrives while another is pending is
    // ignored. The watch timer backs off when the broker does not reply.
    function requestTotp(itemId) {
        if (svc.explorerId === "" || svc.selectedId !== itemId)
            return;
        if (svc.totpRequestId !== "")
            return;
        const id = Logic.newId();
        svc.totpRequestId = id;
        svc.totpItemId = itemId;
        totpRetry.stop();
        if (!svc.send(Logic.buildTotp(id, itemId))) {
            svc.totpRequestId = "";
            svc.setStatus(Logic.errorText("unavailable"), true, 0);
            return;
        }
        totpWatch.restart();
    }

    function onTotp(msg) {
        if (msg.id !== svc.totpRequestId || msg.itemId !== svc.selectedId || svc.selectedId === "")
            return;
        svc.totpRequestId = "";
        svc.totpItemId = msg.itemId;
        svc.totpCode = msg.code;
        svc.totpPeriod = msg.period;
        svc.totpRemaining = msg.remaining;
        svc.totpBackoffMs = 0;
        totpWatch.stop();
        totpRetry.stop();
        totpTick.restart();
    }

    Timer {
        id: totpTick
        interval: 1000
        repeat: true
        onTriggered: {
            if (svc.totpRemaining > 0)
                svc.totpRemaining--;
            // Ask once at the end of a period. The watch and retry timers own
            // the retry, so do not fire while a request or a backoff is live.
            if (svc.totpRemaining <= 0 && svc.totpRequestId === "" && !totpWatch.running && !totpRetry.running)
                svc.requestTotp(svc.totpItemId);
        }
    }

    // No reply within the watch window: drop the request and back off before
    // asking again. The first miss waits 5 s, the next 10 s, then 10 s stays.
    Timer {
        id: totpWatch
        interval: svc.totpWatchMs
        repeat: false
        onTriggered: {
            if (svc.totpRequestId === "")
                return;
            svc.totpRequestId = "";
            svc.totpBackoffMs = svc.totpBackoffMs <= 0 ? svc.totpBackoffFirstMs : svc.totpBackoffMaxMs;
            if (svc.selectedId !== "" && svc.totpItemId !== "") {
                totpRetry.interval = svc.totpBackoffMs;
                totpRetry.restart();
            }
        }
    }

    Timer {
        id: totpRetry
        interval: svc.totpBackoffFirstMs
        repeat: false
        onTriggered: {
            if (svc.selectedId !== "" && svc.totpItemId !== "")
                svc.requestTotp(svc.totpItemId);
        }
    }

    function copyTotp(itemId) {
        svc.sendCopy(itemId, "totp");
    }

    // ---- sync ------------------------------------------------------------

    function syncVault() {
        if (!svc.brokerConnected || svc.versionMismatch || svc.vaultLocked || svc.explorerId === "")
            return;
        svc.syncId = Logic.newId();
        svc.setStatus("Syncing…", false, 0);
        if (!svc.send(Logic.buildSync(svc.syncId))) {
            svc.syncId = "";
            svc.setStatus(Logic.errorText("unavailable"), true, 0);
        }
    }

    function onSynced(msg) {
        if (msg.id !== svc.syncId)
            return;
        svc.syncId = "";
        svc.setStatus("", false, 0);
        svc.openExplorer();
    }

    // Send a reveal request. Only reveal uses the password/field read messages;
    // every sensitive copy goes through `copy` and stays in the broker.
    function requestPassword(itemId, kind) {
        if (svc.explorerId === "")
            return;
        if (Object.keys(svc.pending).length >= 4) {
            svc.setStatus(Logic.errorText("busy"), true, 0);
            return;
        }
        const id = Logic.newId();
        svc.pending[id] = { kind: kind, what: "password", itemId: itemId };
        svc.setStatus("", false, 0);
        if (!svc.send(Logic.buildPassword(id, itemId))) {
            delete svc.pending[id];
            svc.setStatus(Logic.errorText("unavailable"), true, 0);
        }
    }

    function requestField(itemId, index, kind) {
        if (svc.explorerId === "")
            return;
        if (Object.keys(svc.pending).length >= 4) {
            svc.setStatus(Logic.errorText("busy"), true, 0);
            return;
        }
        const id = Logic.newId();
        svc.pending[id] = { kind: kind, what: "field", itemId: itemId, index: index };
        svc.setStatus("", false, 0);
        if (!svc.send(Logic.buildField(id, itemId, index))) {
            delete svc.pending[id];
            svc.setStatus(Logic.errorText("unavailable"), true, 0);
        }
    }

    function toggleReveal(itemId) {
        if (svc.revealedId === itemId) {
            svc.hidePassword();
        } else {
            svc.requestPassword(itemId, "reveal");
        }
    }

    function toggleFieldReveal(itemId, index) {
        if (svc.revealedFields[index] !== undefined) {
            const next = Object.assign({}, svc.revealedFields);
            delete next[index];
            svc.revealedFields = next;
        } else {
            svc.requestField(itemId, index, "reveal");
        }
    }

    function onPassword(msg) {
        const request = svc.pending[msg.id];
        if (request === undefined || request.what !== "password" || request.itemId !== msg.itemId)
            return;
        delete svc.pending[msg.id];
        if (request.kind === "reveal" && svc.selectedId === msg.itemId && svc.explorerId !== "") {
            svc.revealedId = msg.itemId;
            svc.revealedPassword = msg.password;
        }
    }

    function onField(msg) {
        const request = svc.pending[msg.id];
        if (request === undefined || request.what !== "field" || request.itemId !== msg.itemId || request.index !== msg.index)
            return;
        delete svc.pending[msg.id];
        if (request.kind === "reveal" && svc.selectedId === msg.itemId && svc.explorerId !== "") {
            const next = Object.assign({}, svc.revealedFields);
            next[msg.index] = msg.value;
            svc.revealedFields = next;
        }
    }

    // ---- sensitive copy (broker) ----------------------------------------

    function sendCopy(itemId, what, index) {
        if (svc.explorerId === "")
            return;
        if (Object.keys(svc.pending).length >= 4) {
            svc.setStatus(Logic.errorText("busy"), true, 0);
            return;
        }
        const id = Logic.newId();
        svc.pending[id] = { kind: "copy", what: what, itemId: itemId, index: index };
        svc.setStatus("", false, 0);
        if (!svc.send(Logic.buildCopy(id, itemId, what, index))) {
            delete svc.pending[id];
            svc.setStatus(Logic.errorText("unavailable"), true, 0);
        }
    }

    function copyPassword(itemId) {
        svc.sendCopy(itemId, "password");
    }

    function copyField(itemId, index) {
        svc.sendCopy(itemId, "field", index);
    }

    function copyNotes(itemId) {
        svc.sendCopy(itemId, "notes");
    }

    function onCopied(msg) {
        const request = svc.pending[msg.id];
        if (request === undefined || request.kind !== "copy")
            return;
        delete svc.pending[msg.id];
        if (msg.clearAfter) {
            svc.setStatus("Copied. Clears in " + msg.clearAfter + " s.", false, msg.clearAfter * 1000);
        } else {
            svc.setStatus("Copied.", false, 0);
        }
    }

    // Set the explorer/detail status line. `clearMs` > 0 removes it after the
    // clipboard clear time; a newer message cancels that timer.
    function setStatus(text, isError, clearMs) {
        svc.statusToken++;
        svc.statusText = text;
        svc.statusIsError = isError === true;
        if (clearMs > 0) {
            statusClearTimer.token = svc.statusToken;
            statusClearTimer.interval = clearMs;
            statusClearTimer.restart();
        } else {
            statusClearTimer.stop();
        }
    }

    Timer {
        id: statusClearTimer
        repeat: false
        property int token: 0
        onTriggered: {
            if (svc.statusToken !== statusClearTimer.token)
                return;
            svc.statusText = "";
            svc.statusIsError = false;
        }
    }

    // ---- plain copy (this process) --------------------------------------

    // Name, username, URI and folder copy as plain text with no clear timer.
    function copyText(text) {
        const proc = copyComponent.createObject(svc, { payload: text });
        proc.running = true;
        svc.setStatus("Copied.", false, 0);
    }

    Component {
        id: copyComponent
        Process {
            id: copyProc
            property string payload: ""
            command: ["__DMS_WL_COPY_COMMAND__", "--type", "text/plain"]
            stdinEnabled: true
            onStarted: {
                copyProc.write(copyProc.payload);
                copyProc.payload = "";
                copyProc.stdinEnabled = false;
            }
            onExited: exitCode => {
                if (exitCode !== 0)
                    svc.warn("wl-copy failed (exit " + exitCode + ")");
                copyProc.destroy();
            }
        }
    }

    // ---- edit ------------------------------------------------------------

    function startEdit(itemId) {
        if (!svc.brokerConnected || svc.versionMismatch || svc.vaultLocked || itemId === "")
            return;
        svc.choosingType = false;
        svc.editing = true;
        svc.editorForm = null;
        svc.editRestore = null;
        svc.editError = "";
        svc.editGeneratedHandle = "";
        svc.editGeneratedValue = "";
        svc.editSummaryId = "";
        svc.editSummaryLabels = [];
        svc.editSummaryWaiting = false;
        svc.editOpenId = Logic.newId();
        if (!svc.send(Logic.buildEditOpen(svc.editOpenId, itemId))) {
            svc.editOpenId = "";
            svc.editing = false;
            svc.setStatus(Logic.errorText("unavailable"), true, 0);
        }
    }

    // New item: the Explorer asks for a type first. beginCreate shows the type
    // choice; startCreate opens the empty form for the chosen type.
    function beginCreate() {
        if (!svc.brokerConnected || svc.versionMismatch || svc.vaultLocked || svc.prompt !== null || svc.editing)
            return;
        svc.choosingType = true;
    }

    function cancelCreateChoice() {
        svc.choosingType = false;
    }

    function startCreate(itemType) {
        svc.choosingType = false;
        if (!svc.brokerConnected || svc.versionMismatch || svc.vaultLocked || svc.prompt !== null)
            return;
        if (itemType !== "login" && itemType !== "note")
            return;
        svc.editing = true;
        svc.editorForm = null;
        svc.editRestore = null;
        svc.editError = "";
        svc.editGeneratedHandle = "";
        svc.editGeneratedValue = "";
        svc.editSummaryId = "";
        svc.editSummaryLabels = [];
        svc.editSummaryWaiting = false;
        svc.editOpenId = Logic.newId();
        if (!svc.send(Logic.buildCreateOpen(svc.editOpenId, itemType))) {
            svc.editOpenId = "";
            svc.editing = false;
            svc.setStatus(Logic.errorText("unavailable"), true, 0);
        }
    }

    function onEditForm(msg) {
        if (msg.id !== svc.editOpenId)
            return;
        svc.editOpenId = "";
        svc.editError = "";
        svc.editorForm = msg;
    }

    // Close the form now. With the broker connected, the broker drops its
    // session copy too (edit-cancel).
    function cancelEdit() {
        if (svc.editing && svc.brokerConnected && svc.helloDone && !svc.versionMismatch)
            svc.send(Logic.buildEditCancel(Logic.newId()));
        svc.dropEdit();
    }

    function dropEdit() {
        svc.editing = false;
        svc.editorForm = null;
        svc.editRestore = null;
        svc.editError = "";
        svc.editOpenId = "";
        svc.editSaveId = "";
        svc.editGenerateId = "";
        svc.editRevealId = "";
        svc.editGeneratedHandle = "";
        svc.editGeneratedValue = "";
        svc.editSummaryId = "";
        svc.editSummaryLabels = [];
        svc.editSummaryWaiting = false;
    }

    // The widget hands the live form state here on Confirm so it survives the
    // approval screen and comes back on an error.
    function saveEditState(snapshot) {
        svc.editRestore = snapshot;
    }

    function generatePassword(length) {
        if (!svc.editing || svc.editGenerateId !== "")
            return;
        svc.editGenerateId = Logic.newId();
        if (!svc.send(Logic.buildGenerate(svc.editGenerateId, length))) {
            svc.editGenerateId = "";
            svc.editError = Logic.errorText("unavailable");
        }
    }

    function onGenerated(msg) {
        if (msg.id !== svc.editGenerateId)
            return;
        svc.editGenerateId = "";
        svc.editGeneratedHandle = msg.handle;
        svc.editGeneratedValue = "";
    }

    function revealGenerated() {
        if (!svc.editing || svc.editGeneratedHandle === "" || svc.editRevealId !== "")
            return;
        svc.editRevealId = Logic.newId();
        if (!svc.send(Logic.buildGeneratedReveal(svc.editRevealId, svc.editGeneratedHandle))) {
            svc.editRevealId = "";
            svc.editError = Logic.errorText("unavailable");
        }
    }

    function onGeneratedValue(msg) {
        if (msg.id !== svc.editRevealId)
            return;
        svc.editRevealId = "";
        svc.editGeneratedValue = msg.value;
    }

    // Ask the broker for the change labels of a pending save. The summary the
    // user confirms is exactly what the broker will approve.
    function requestEditSummary(changes) {
        if (!svc.editing || svc.editorForm === null || svc.editSummaryId !== "")
            return false;
        svc.editSummaryId = Logic.newId();
        svc.editSummaryLabels = [];
        svc.editSummaryWaiting = true;
        const creating = svc.editorForm.itemId === "";
        // Never send a password or a TOTP value in a summary: only a marker.
        const summary = Logic.summaryChanges(changes);
        const msg = creating
            ? Logic.buildCreateSummary(svc.editSummaryId, svc.editorForm.itemType, summary)
            : Logic.buildEditSummary(svc.editSummaryId, svc.editorForm.itemId, summary);
        if (!svc.send(msg)) {
            svc.editSummaryId = "";
            svc.editSummaryWaiting = false;
            svc.editError = Logic.errorText("unavailable");
            return false;
        }
        return true;
    }

    function onEditSummary(msg) {
        if (msg.id !== svc.editSummaryId)
            return;
        svc.editSummaryId = "";
        svc.editSummaryWaiting = false;
        svc.editSummaryLabels = msg.labels;
    }

    // Send the edit for approval. The broker then sends an edit prompt (the
    // normal approval screen) and, after it, edit-saved or edit-error.
    function confirmEdit(changes) {
        if (!svc.editing || svc.editorForm === null || svc.editSaveId !== "")
            return false;
        svc.editError = "";
        svc.editSaveId = Logic.newId();
        const creating = svc.editorForm.itemId === "";
        const msg = creating
            ? Logic.buildItemCreate(svc.editSaveId, svc.editorForm.itemType, changes)
            : Logic.buildEditSave(svc.editSaveId, svc.editorForm.itemId, svc.editorForm.revisionDate, changes);
        if (!svc.send(msg)) {
            svc.editSaveId = "";
            svc.editError = Logic.errorText("unavailable");
            return false;
        }
        return true;
    }

    function onEditSaved(msg) {
        if (msg.id !== svc.editSaveId)
            return;
        svc.editSaveId = "";
        const row = msg.item;
        let items = svc.explorerItems.slice();
        let found = false;
        for (let i = 0; i < items.length; i++) {
            if (items[i].id === row.id) {
                items[i] = row;
                found = true;
                break;
            }
        }
        if (found)
            svc.explorerItems = items;
        // An approved edit stays visible: end the prompt, close the form and
        // return to the item detail with "Saved." so the user sees the result.
        svc.endPrompt();
        svc.autoOpened = false;
        svc.dropEdit();
        svc.selectItem(row.id);
        svc.setStatus("Saved.", false, 0);
    }

    // A new item was written: add its list row, close the form and show it in
    // the detail with "Created.".
    function onItemCreated(msg) {
        if (msg.id !== svc.editSaveId)
            return;
        svc.editSaveId = "";
        if (msg.warning && msg.warning !== "") {
            // The item was created but the vault did not refresh (or produced
            // no row). Close the form so a second Save cannot create again.
            const warnRow = msg.item;
            if (warnRow && warnRow.id !== "") {
                let items = svc.explorerItems.slice();
                let found = false;
                for (let i = 0; i < items.length; i++) {
                    if (items[i].id === warnRow.id) {
                        items[i] = warnRow;
                        found = true;
                        break;
                    }
                }
                if (!found)
                    items.push(warnRow);
                svc.explorerItems = Logic.sortItems(items);
            }
            svc.endPrompt();
            svc.autoOpened = false;
            svc.dropEdit();
            svc.setStatus(Logic.warningText(msg.warning), false, 0);
            if (warnRow && warnRow.id !== "")
                svc.selectItem(warnRow.id);
            return;
        }
        const row = msg.item;
        let items = svc.explorerItems.slice();
        let found = false;
        for (let i = 0; i < items.length; i++) {
            if (items[i].id === row.id) {
                items[i] = row;
                found = true;
                break;
            }
        }
        if (!found)
            items.push(row);
        svc.explorerItems = Logic.sortItems(items);
        svc.endPrompt();
        svc.autoOpened = false;
        svc.dropEdit();
        svc.selectItem(row.id);
        svc.setStatus("Created.", false, 0);
    }

    // Move an item to the trash after approval. The reply item-deleted removes
    // the row and returns to the list with "Moved to the trash.".
    function deleteItem(itemId) {
        if (!svc.brokerConnected || svc.versionMismatch || svc.vaultLocked || svc.prompt !== null)
            return false;
        if (itemId === "" || svc.deleteId !== "")
            return false;
        svc.deleteId = Logic.newId();
        if (!svc.send(Logic.buildItemDelete(svc.deleteId, itemId))) {
            svc.deleteId = "";
            svc.setStatus(Logic.errorText("unavailable"), true, 0);
            return false;
        }
        return true;
    }

    function onItemDeleted(msg) {
        if (msg.id !== svc.deleteId)
            return;
        svc.deleteId = "";
        svc.explorerItems = svc.explorerItems.filter(it => it.id !== msg.itemId);
        svc.endPrompt();
        svc.autoOpened = false;
        if (svc.selectedId === msg.itemId)
            svc.dropDetails();
        const text = msg.warning && msg.warning !== "" ? Logic.warningText(msg.warning) : "Moved to the trash.";
        svc.setStatus(text, false, 0);
    }

    function onEditError(msg) {
        const text = Logic.errorText(msg.code);
        if (msg.id === svc.editOpenId) {
            svc.editOpenId = "";
            svc.dropEdit();
            svc.setStatus(text, true, 0);
            return;
        }
        if (msg.id === svc.editSaveId) {
            // Keep the form so the user can reload or fix the edit, and end the
            // approval prompt so the form comes back with the edits.
            const result = svc.promptResultText;
            svc.editSaveId = "";
            svc.endPrompt();
            svc.editError = (msg.code === "denied" || msg.code === "cancelled") && result !== "" ? result : text;
            return;
        }
        if (msg.id === svc.editSummaryId) {
            svc.editSummaryId = "";
            svc.editSummaryWaiting = false;
            svc.editError = text;
            return;
        }
        if (msg.id === svc.editGenerateId) {
            svc.editGenerateId = "";
            svc.editError = text;
            return;
        }
        if (msg.id === svc.editRevealId) {
            svc.editRevealId = "";
            svc.editError = text;
            return;
        }
        if (svc.deleteId !== "" && msg.id === svc.deleteId) {
            svc.deleteId = "";
            svc.endPrompt();
            svc.setStatus(text, true, 0);
            return;
        }
    }

    // ---- vault unlock ----------------------------------------------------

    function unlockVault() {
        if (!unlockProc.running)
            unlockProc.running = true;
    }

    Process {
        id: unlockProc
        command: ["__DMS_RBW_COMMAND__", "unlock"]
        onExited: exitCode => {
            svc.send(Logic.buildRefresh());
        }
    }

    // ---- lock ------------------------------------------------------------

    // Lock everything. Tell the broker first (it expires the PIN and drops
    // state), close the explorer and drop item data at once, then run
    // `rbw lock` itself. The broker never runs rbw. When the lock process
    // exits, ask the broker for the new state; a failure shows "Lock failed.".
    function lockVault() {
        if (svc.brokerConnected && svc.helloDone && !svc.versionMismatch)
            svc.send(Logic.buildLock());
        svc.dropExplorer();
        svc.dropEdit();
        svc.closeRequested();
        if (!lockProc.running)
            lockProc.running = true;
    }

    function togglePanel() {
        svc.toggleRequested();
    }

    Process {
        id: lockProc
        command: ["__DMS_RBW_COMMAND__", "lock"]
        onExited: exitCode => {
            if (exitCode !== 0)
                svc.showNotice("Lock failed.", true);
            svc.send(Logic.buildRefresh());
        }
    }

    // A Sway key can run `dms ipc call passman lock` (or toggle the panel).
    IpcHandler {
        objectName: "passmanIpc"
        target: "passman"
        function lock() { svc.lockVault(); }
        function toggle() { svc.togglePanel(); }
    }
}

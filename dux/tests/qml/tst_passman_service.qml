import QtQuick
import QtTest
import Quickshell.Io
import qs.Services
import "../.." as P

// Drives the real PassmanService with a fake Socket and Process. Checks the
// hello handshake, the icon per vault state, the version mismatch, a toast
// notice when the popup is closed, and the fail-closed deny on popup close.
TestCase {
    id: tc
    name: "PassmanService"
    width: 100
    height: 100
    visible: true
    when: windowShown

    P.PassmanService {
        id: svc
        pluginData: ({ clipboardClear: "30" })
    }

    function init() {
        ProcLog.reset();
        ToastService.reset();
        // Reuse the live Socket; after a version mismatch the service destroyed
        // it (and the stub unregistered it), so dial a fresh one.
        if (sock() === null || !sock().connected)
            svc.dial();
        tryVerify(() => sock() !== null && sock().connected)
    }

    function sock() {
        return Sockets.last()
    }

    function hello(version) {
        return JSON.stringify({ version: version || "passman-dux/9", type: "hello" })
    }

    function feed(obj) {
        sock().__feed(JSON.stringify(obj))
    }

    function lastWrite(type) {
        const w = sock().writes
        for (let i = w.length - 1; i >= 0; i--) {
            const m = JSON.parse(w[i])
            if (m.type === type)
                return m
        }
        return null
    }

    // Wait for a socket and the brokerConnected flag, but not the hello.
    function waitSocket() {
        tryVerify(() => Sockets.last() !== null)
        tryVerify(() => Sockets.last().connected)
        tryVerify(() => svc.brokerConnected)
    }

    // Complete the handshake the way the broker does: hello first.
    function waitConnected() {
        waitSocket()
        if (!svc.helloDone)
            feed(JSON.parse(hello()))
        tryVerify(() => svc.helloDone)
    }

    // A fresh connection with no hello yet (the first-line tests need this).
    function freshSocket() {
        svc.dial()
        tryVerify(() => Sockets.last() !== null && Sockets.last().connected)
        tryVerify(() => svc.brokerConnected)
        compare(svc.helloDone, false)
    }

    // The explorer only opens for an unlocked vault.
    function unlockVaultState() {
        feed({ version: "passman-dux/9", type: "vault", locked: false, pin: "given" })
        tryVerify(() => !svc.vaultLocked)
    }

    function test_hello_handshake_and_default_clear() {
        waitConnected()
        const w = sock().writes
        verify(w.length >= 1)
        const msg = JSON.parse(w[0])
        compare(msg.version, "passman-dux/9")
        compare(msg.type, "hello")
        compare(msg.clipboardClear, 30)
    }

    // A dropped connection gets a fresh Socket after the backoff, and the new
    // connection sends hello again.
    function test_reconnect_after_disconnect() {
        waitConnected()
        svc.retryMs = 1000
        const old = sock()
        sock().__disconnect()
        tryVerify(() => !svc.brokerConnected)
        tryVerify(() => Sockets.last() !== null && Sockets.last() !== old)
        tryVerify(() => Sockets.last().connected)
        tryVerify(() => svc.brokerConnected)
        const w = Sockets.last().writes
        verify(w.length >= 1)
        compare(JSON.parse(w[0]).type, "hello")
    }

    function test_vault_state_to_icon() {
        waitConnected()
        feed({ version: "passman-dux/9", type: "vault", locked: false, pin: "needed" })
        compare(svc.vaultLocked, false)
        compare(svc.iconState, "yellow")
        feed({ version: "passman-dux/9", type: "vault", locked: false, pin: "given" })
        compare(svc.iconState, "green")
        feed({ version: "passman-dux/9", type: "vault", locked: true, pin: "needed" })
        compare(svc.iconState, "red")
        sock().__disconnect()
        tryVerify(() => !svc.brokerConnected)
        compare(svc.iconState, "grey")
    }

    function test_version_mismatch_waits_30s() {
        freshSocket()
        feed({ version: "passman-dux/4", type: "hello" })
        tryVerify(() => svc.versionMismatch)
        compare(svc.brokerConnected, false)
        compare(svc.retryMs, 30000)
        compare(svc.iconState, "grey")
    }

    function test_notice_toasts_when_popup_closed() {
        waitConnected()
        feed({ version: "passman-dux/9", type: "notice", code: "totp-failed" })
        compare(ToastService.errors.length, 1)
        compare(ToastService.errors[0], "One-time code not copied.")
        feed({ version: "passman-dux/9", type: "notice", code: "otp-continued", item: "X" })
        compare(ToastService.infos[ToastService.infos.length - 1], "One-time code filled for X")
    }

    function test_prompt_result_approved() {
        waitConnected()
        feed({ version: "passman-dux/9", type: "prompt", id: "0123456789abcdef0123456789abcdef", item: "X", site: "https://x.example", pinRequired: false, overwrite: false, totp: false, jev: false, otp: false })
        tryVerify(() => svc.prompt !== null)
        verify(svc.approve(""))
        compare(svc.promptPhase, "checking")
        svc.popupOpened()
        feed({ version: "passman-dux/9", type: "prompt-result", id: "0123456789abcdef0123456789abcdef", result: "approved" })
        compare(svc.promptPhase, "result")
        compare(svc.promptResultText, "Approved")
        compare(svc.promptResultOk, true)
        svc.endPrompt()
        svc.popupClosed()
    }

    function test_popup_close_denies_a_pending_prompt() {
        waitConnected()
        feed({ version: "passman-dux/9", type: "prompt", id: "0123456789abcdef0123456789abcdef", item: "X", site: "https://x.example", pinRequired: false, overwrite: false, totp: false, jev: false, otp: false })
        tryVerify(() => svc.prompt !== null)
        svc.popupOpened()
        svc.popupClosed()
        tryVerify(() => {
            const w = sock().writes
            for (let i = 0; i < w.length; i++) {
                const m = JSON.parse(w[i])
                if (m.type === "answer" && m.approved === false)
                    return true
            }
            return false
        })
    }

    // B1: the connect does not reset the backoff; only a valid hello does.
    function test_backoff_resets_only_after_hello() {
        svc.retryMs = 4000
        svc.dial()
        tryVerify(() => Sockets.last().connected)
        compare(svc.retryMs, 4000, "connect must not reset the backoff")
        compare(svc.helloDone, false)
        feed({ version: "passman-dux/9", type: "hello" })
        compare(svc.helloDone, true)
        compare(svc.retryMs, 1000, "a valid hello resets the backoff")
    }

    // B1: a real passman-dux/4 broker sends a state line first, not a hello.
    // That first line must show the mismatch and wait 30 s.
    function test_version_mismatch_non_hello_first_line() {
        freshSocket()
        feed({ version: "passman-dux/4", type: "state", locked: true, pin: "given" })
        tryVerify(() => svc.versionMismatch)
        compare(svc.brokerConnected, false)
        compare(svc.helloDone, false)
        compare(svc.retryMs, 30000)
        compare(svc.iconState, "grey")
    }

    // B1: a first line that does not parse is also a version mismatch.
    function test_version_mismatch_unparseable_first_line() {
        freshSocket()
        sock().__feed("{not json")
        tryVerify(() => svc.versionMismatch)
        compare(svc.brokerConnected, false)
        compare(svc.retryMs, 30000)
    }

    // B5: a new prompt clears a stale notice.
    function test_new_prompt_clears_stale_notice() {
        waitConnected()
        svc.popupOpened()
        feed({ version: "passman-dux/9", type: "notice", code: "otp-continued", item: "Old" })
        compare(svc.noticeText, "One-time code filled for Old")
        feed({ version: "passman-dux/9", type: "prompt", id: "0123456789abcdef0123456789abcdef", item: "X", site: "https://x.example", pinRequired: false, overwrite: false, totp: false, jev: false, otp: false })
        tryVerify(() => svc.prompt !== null)
        compare(svc.noticeText, "", "a new prompt clears the strip")
        svc.endPrompt()
        svc.popupClosed()
    }

    // B3: notices that arrive together are queued, and a close within 1.5 s
    // toasts every one the strip did not show long enough.
    function test_notice_queue_flushes_on_close() {
        waitConnected()
        svc.popupOpened()
        feed({ version: "passman-dux/9", type: "notice", code: "fill-done", item: "X", status: "filled" })
        feed({ version: "passman-dux/9", type: "notice", code: "totp-copied", clearAfter: 30 })
        compare(svc.noticeText, "Filled: X", "the first notice stays")
        compare(ToastService.infos.length, 0, "nothing is toasted while open")
        svc.popupClosed()
        tryVerify(() => ToastService.infos.indexOf("Filled: X") >= 0)
        tryVerify(() => ToastService.infos.indexOf("One-time code copied. Clears in 30 s.") >= 0)
        compare(svc.noticeText, "")
    }

    // B4: the no-password error marks the status line as an error so the
    // explorer shows it.
    function test_no_password_sets_status_error() {
        waitConnected()
        unlockVaultState()
        svc.popupOpened()
        svc.copyPassword("item-1")
        const copy = lastWrite("copy")
        verify(copy !== null)
        feed({ version: "passman-dux/9", type: "explorer-error", id: copy.id, code: "no-password" })
        compare(svc.statusText, "No password in the vault")
        compare(svc.statusIsError, true)
        svc.popupClosed()
    }

    // B6: the clear-after text disappears when the clear time has passed.
    function test_copy_clear_text_expires() {
        waitConnected()
        unlockVaultState()
        svc.popupOpened()
        svc.copyPassword("item-1")
        const copy = lastWrite("copy")
        verify(copy !== null)
        feed({ version: "passman-dux/9", type: "copied", id: copy.id, clearAfter: 1 })
        compare(svc.statusText, "Copied. Clears in 1 s.")
        compare(svc.statusIsError, false)
        tryVerify(() => svc.statusText === "", 2500)
        svc.popupClosed()
    }

    // (2) A result that arrives after the popout closed must end the prompt and
    // toast, so the next open is not blocked by a stale result.
    function test_result_while_closed_ends_prompt_and_toasts() {
        waitConnected()
        unlockVaultState()
        feed({ version: "passman-dux/9", type: "prompt", id: "0123456789abcdef0123456789abcdef", item: "X", site: "https://x.example", pinRequired: false, overwrite: false, totp: false, jev: false, otp: false })
        tryVerify(() => svc.prompt !== null)
        verify(svc.approve(""))
        compare(svc.promptPhase, "checking")
        compare(svc.openCount, 0)
        feed({ version: "passman-dux/9", type: "prompt-result", id: "0123456789abcdef0123456789abcdef", result: "wrong-pin", retryAfter: 9 })
        tryVerify(() => svc.prompt === null)
        compare(svc.promptPhase, "idle")
        compare(ToastService.errors[ToastService.errors.length - 1], "Wrong PIN. Try again in 9 s.")
        // The prompt no longer blocks a fresh explorer session.
        svc.openExplorer()
        verify(svc.explorerId !== "")
        svc.dropExplorer()
    }

    function ipcHandler() {
        function walk(item) {
            if (item.objectName === "passmanIpc")
                return item;
            const kids = item.children || [];
            for (let i = 0; i < kids.length; i++) {
                const found = walk(kids[i]);
                if (found)
                    return found;
            }
            return null;
        }
        return walk(svc);
    }

    // The Lock action sends the lock line, drops the explorer data at once,
    // runs `rbw lock`, and sends refresh when the process exits.
    function test_lock_sends_lock_runs_rbw_lock_then_refresh() {
        waitConnected()
        unlockVaultState()
        svc.openExplorer()
        verify(svc.explorerId !== "")
        svc.explorerItems = [{ id: "a", name: "Alpha", type: "login", uris: [] }]
        ProcLog.reset()

        svc.lockVault()

        const lock = lastWrite("lock")
        verify(lock !== null)
        compare(lock.version, "passman-dux/9")
        compare(svc.explorerId, "", "explorer dropped at once")
        compare(svc.explorerItems.length, 0, "item data dropped at once")

        const run = ProcLog.last()
        verify(run !== null)
        compare(run.command[1], "lock")
        run.proc.__exit(0)
        tryVerify(() => lastWrite("refresh") !== null)
    }

    // A failed `rbw lock` shows "Lock failed.", and refresh is still sent.
    function test_lock_failure_shows_notice() {
        waitConnected()
        // The failure notice toasts only while the popout is closed.
        svc.openCount = 0
        ToastService.reset()
        ProcLog.reset()
        svc.lockVault()
        const run = ProcLog.last()
        verify(run !== null)
        run.proc.__exit(1)
        tryVerify(() => ToastService.errors.indexOf("Lock failed.") >= 0)
        tryVerify(() => lastWrite("refresh") !== null)
    }

    // The IPC function runs the same path as the button and Ctrl+L.
    function test_ipc_lock_calls_lock_path() {
        waitConnected()
        ProcLog.reset()
        const ipc = ipcHandler()
        verify(ipc !== null)
        ipc.lock()
        verify(lastWrite("lock") !== null)
        const run = ProcLog.last()
        verify(run !== null)
        compare(run.command[1], "lock")
        run.proc.__exit(0)
    }

    // ---- explorer TOTP and Sync -----------------------------------------

    function itemRecord(id, hasTotp) {
        return { id: id, type: "login", name: "Item " + id, user: "u" + id, folder: null, uris: [], hasPassword: true, hasTotp: hasTotp === true }
    }

    function openWith(items) {
        svc.openExplorer()
        tryVerify(() => svc.explorerId !== "")
        feed({ version: "passman-dux/9", type: "explorer-items", id: svc.explorerId, items: items, done: true, hint: null })
        tryVerify(() => !svc.explorerLoading)
    }

    function test_totp_request_reply_and_drop() {
        waitConnected()
        openWith([itemRecord("a", true)])
        tryVerify(() => svc.explorerItems.length === 1)
        svc.selectItem("a")
        tryVerify(() => svc.totpRequestId !== "")
        const tid = svc.totpRequestId
        feed({ version: "passman-dux/9", type: "totp", id: tid, itemId: "a", code: "123456", period: 30, remaining: 18 })
        compare(svc.totpCode, "123456")
        compare(svc.totpPeriod, 30)
        compare(svc.totpRemaining, 18)
        compare(svc.totpItemId, "a")
        // Leaving the detail drops the code like a revealed password.
        svc.selectItem("")
        compare(svc.totpCode, "")
        compare(svc.totpPeriod, 0)
        compare(svc.totpItemId, "")
        svc.dropExplorer()
    }

    function test_totp_error_sets_status() {
        waitConnected()
        openWith([itemRecord("a", true)])
        svc.selectItem("a")
        tryVerify(() => svc.totpRequestId !== "")
        feed({ version: "passman-dux/9", type: "explorer-error", id: svc.totpRequestId, code: "no-totp" })
        compare(svc.totpCode, "")
        compare(svc.statusText, "No one-time code in the vault")
        compare(svc.statusIsError, true)
        svc.selectItem("")
        svc.dropExplorer()
    }

    function test_sync_flow_reopens_explorer() {
        waitConnected()
        feed({ version: "passman-dux/9", type: "vault", locked: false, pin: "given" })
        openWith([itemRecord("a", false)])
        const opens = () => sock().writes.filter(function (w) { return JSON.parse(w).type === "explorer-open" }).length
        const before = opens()
        svc.syncVault()
        tryVerify(() => svc.syncId !== "")
        const sid = svc.syncId
        feed({ version: "passman-dux/9", type: "synced", id: sid })
        tryVerify(() => opens() === before + 1)
        compare(svc.syncId, "")
        svc.dropExplorer()
    }

    function test_sync_error_sets_status() {
        waitConnected()
        openWith([itemRecord("a", false)])
        svc.syncVault()
        tryVerify(() => svc.syncId !== "")
        feed({ version: "passman-dux/9", type: "explorer-error", id: svc.syncId, code: "sync-failed" })
        compare(svc.syncId, "")
        compare(svc.statusText, "Sync failed")
        compare(svc.statusIsError, true)
        svc.dropExplorer()
    }

    function test_totp_renews_at_period_end() {
        waitConnected()
        openWith([itemRecord("a", true)])
        svc.selectItem("a")
        const tid = svc.totpRequestId
        const totpWrites = () => sock().writes.filter(function (w) { return JSON.parse(w).type === "totp" }).length
        feed({ version: "passman-dux/9", type: "totp", id: tid, itemId: "a", code: "111111", period: 30, remaining: 1 })
        const before = totpWrites()
        // One second later the code is spent: the service asks again.
        wait(1200)
        tryVerify(() => totpWrites() > before)
        svc.selectItem("")
        svc.dropExplorer()
    }

    function test_totp_no_second_request_while_in_flight() {
        waitConnected()
        openWith([itemRecord("a", true)])
        const totpWrites = () => sock().writes.filter(function (w) { return JSON.parse(w).type === "totp" }).length
        svc.selectItem("a")
        tryVerify(() => svc.totpRequestId !== "")
        const before = totpWrites()
        // A second request while the first is pending is ignored.
        svc.requestTotp("a")
        compare(totpWrites(), before)
        svc.selectItem("")
        svc.dropExplorer()
    }

    function test_totp_error_stops_renewal() {
        waitConnected()
        openWith([itemRecord("a", true)])
        const totpWrites = () => sock().writes.filter(function (w) { return JSON.parse(w).type === "totp" }).length
        svc.selectItem("a")
        tryVerify(() => svc.totpRequestId !== "")
        const before = totpWrites()
        feed({ version: "passman-dux/9", type: "explorer-error", id: svc.totpRequestId, code: "no-totp" })
        // The period loop is stopped: no new request appears on later ticks.
        wait(1400)
        compare(totpWrites(), before)
        svc.selectItem("")
        svc.dropExplorer()
    }

    function test_totp_watch_backs_off() {
        waitConnected()
        openWith([itemRecord("a", true)])
        svc.totpWatchMs = 100
        svc.totpBackoffFirstMs = 300
        svc.totpBackoffMaxMs = 600
        svc.selectItem("a")
        tryVerify(() => svc.totpRequestId !== "")
        // No reply: the watch drops the request and waits the first backoff.
        tryVerify(() => svc.totpBackoffMs === 300, 2000)
        compare(svc.totpRequestId, "")
        // After the retry and another watch the backoff grows to the cap.
        tryVerify(() => svc.totpBackoffMs === 600, 3000)
        svc.selectItem("")
        svc.totpWatchMs = 3000
        svc.totpBackoffFirstMs = 5000
        svc.totpBackoffMaxMs = 10000
        svc.dropExplorer()
    }

    // ---- edit -----------------------------------------------------------

    function editForm(id) {
        return { version: "passman-dux/9", type: "edit-form", id: id, itemId: "a", revisionDate: "r1",
                 itemType: "login", name: "Alpha", username: "ua", uris: [{ uri: "https://a.example", match: null }],
                 notes: null, folderId: null, folders: [{ id: "f1", name: "Work" }],
                 fields: [{ index: 0, name: "PIN", type: "hidden", hasValue: true }], hasPassword: true };
    }

    function test_edit_open_sends_and_stores_form() {
        waitConnected()
        feed({ version: "passman-dux/9", type: "vault", locked: false, pin: "given" })
        svc.dropEdit()
        svc.startEdit("a")
        compare(svc.editing, true)
        const m = lastWrite("edit-open")
        verify(m !== null)
        compare(m.itemId, "a")
        feed(editForm(m.id))
        tryVerify(() => svc.editorForm !== null)
        compare(svc.editorForm.name, "Alpha")
        compare(svc.editorForm.revisionDate, "r1")
        compare(svc.editorForm.hasPassword, true)
        svc.dropEdit()
    }

    function test_edit_generate_masked_until_reveal() {
        waitConnected()
        feed({ version: "passman-dux/9", type: "vault", locked: false, pin: "given" })
        svc.dropEdit()
        svc.startEdit("a")
        feed(editForm(lastWrite("edit-open").id))
        tryVerify(() => svc.editorForm !== null)
        svc.generatePassword(20)
        const g = lastWrite("generate")
        verify(g !== null)
        compare(g.length, 20)
        const handle = "0123456789abcdef0123456789abcdef"
        feed({ version: "passman-dux/9", type: "generated", id: g.id, handle: handle })
        tryVerify(() => svc.editGeneratedHandle === handle)
        compare(svc.editGeneratedValue, "", "the value stays masked")
        svc.revealGenerated()
        const r = lastWrite("generated-reveal")
        verify(r !== null)
        compare(r.handle, handle)
        feed({ version: "passman-dux/9", type: "generated-value", id: r.id, value: "Pw123456" })
        tryVerify(() => svc.editGeneratedValue === "Pw123456")
        svc.dropEdit()
    }

    function test_edit_conflict_message_keeps_form() {
        waitConnected()
        feed({ version: "passman-dux/9", type: "vault", locked: false, pin: "given" })
        svc.dropEdit()
        svc.startEdit("a")
        feed(editForm(lastWrite("edit-open").id))
        tryVerify(() => svc.editorForm !== null)
        svc.confirmEdit({ name: "Renamed" })
        const s = lastWrite("edit-save")
        verify(s !== null)
        compare(s.revisionDate, "r1")
        feed({ version: "passman-dux/9", type: "edit-error", id: s.id, code: "conflict" })
        tryVerify(() => svc.editError !== "")
        verify(svc.editError.indexOf("changed elsewhere") >= 0)
        compare(svc.editing, true, "the form stays")
        svc.dropEdit()
    }

    function test_edit_saved_returns_to_explorer() {
        waitConnected()
        openWith([itemRecord("a", false)])
        svc.dropEdit()
        svc.startEdit("a")
        feed(editForm(lastWrite("edit-open").id))
        tryVerify(() => svc.editorForm !== null)
        svc.confirmEdit({ name: "Renamed" })
        const s = lastWrite("edit-save")
        feed({ version: "passman-dux/9", type: "edit-saved", id: s.id, itemId: "a",
               item: { id: "a", type: "login", name: "Renamed", user: "ua", folder: null, uris: [], hasPassword: true, hasTotp: false } })
        tryVerify(() => svc.editing === false)
        compare(svc.editError, "")
        compare(svc.statusText, "Saved.")
        svc.dropEdit()
    }

    function test_edit_drop_on_lock() {
        waitConnected()
        feed({ version: "passman-dux/9", type: "vault", locked: false, pin: "given" })
        svc.dropEdit()
        svc.startEdit("a")
        feed(editForm(lastWrite("edit-open").id))
        tryVerify(() => svc.editorForm !== null)
        feed({ version: "passman-dux/9", type: "vault", locked: true, pin: "needed" })
        tryVerify(() => svc.editing === false)
        compare(svc.editorForm, null)
    }

    // Fix 9: closing the popup drops the edit without a question and tells the
    // broker to drop its session copy.
    function test_edit_drop_on_popup_close() {
        waitConnected()
        feed({ version: "passman-dux/9", type: "vault", locked: false, pin: "given" })
        svc.dropEdit()
        svc.startEdit("a")
        feed(editForm(lastWrite("edit-open").id))
        tryVerify(() => svc.editorForm !== null)
        svc.popupOpened()
        svc.popupClosed()
        tryVerify(() => svc.editing === false)
        compare(svc.editorForm, null)
        verify(lastWrite("edit-cancel") !== null)
    }

    // ---- create and delete ----------------------------------------------

    function createForm(id, itemType) {
        return { version: "passman-dux/9", type: "edit-form", id: id, itemId: "", revisionDate: "",
                 itemType: itemType, name: "", username: null, uris: [], notes: null, folderId: null,
                 folders: [], fields: [], hasPassword: false, hasTotp: false };
    }

    function test_create_login_flow() {
        waitConnected()
        feed({ version: "passman-dux/9", type: "vault", locked: false, pin: "given" })
        svc.dropEdit()
        openWith([])
        svc.beginCreate()
        compare(svc.choosingType, true)
        svc.startCreate("login")
        compare(svc.choosingType, false)
        compare(svc.editing, true)
        const o = lastWrite("create-open")
        verify(o !== null)
        compare(o.itemType, "login")
        feed(createForm(o.id, "login"))
        tryVerify(() => svc.editorForm !== null)
        compare(svc.editorForm.itemId, "", "a create form has no item id")
        const ch = { name: "New Login", username: "me" }
        verify(svc.requestEditSummary(ch))
        const s = lastWrite("edit-summary")
        verify(s !== null)
        compare(s.itemType, "login")
        verify(s.itemId === undefined, "create summary carries itemType, not itemId")
        feed({ version: "passman-dux/9", type: "edit-summary", id: s.id, labels: ["name", "username"] })
        tryVerify(() => !svc.editSummaryWaiting)
        verify(svc.confirmEdit(ch))
        const c = lastWrite("item-create")
        verify(c !== null)
        compare(c.itemType, "login")
        compare(c.changes.name, "New Login")
        feed({ version: "passman-dux/9", type: "item-created", id: c.id,
               item: { id: "new1", type: "login", name: "New Login", user: "me", folder: null, uris: [], hasPassword: false, hasTotp: false } })
        tryVerify(() => svc.editing === false)
        compare(svc.statusText, "Created.")
        compare(svc.selectedId, "new1")
        compare(svc.explorerItems.length, 1)
        compare(svc.explorerItems[0].id, "new1")
        svc.dropExplorer()
    }

    function test_create_note_flow() {
        waitConnected()
        feed({ version: "passman-dux/9", type: "vault", locked: false, pin: "given" })
        svc.dropEdit()
        openWith([])
        svc.startCreate("note")
        const o = lastWrite("create-open")
        verify(o !== null)
        compare(o.itemType, "note")
        feed(createForm(o.id, "note"))
        tryVerify(() => svc.editorForm !== null)
        verify(svc.confirmEdit({ name: "A note", notes: "body" }))
        const c = lastWrite("item-create")
        verify(c !== null)
        compare(c.itemType, "note")
        feed({ version: "passman-dux/9", type: "item-created", id: c.id,
               item: { id: "n1", type: "note", name: "A note", user: null, folder: null, uris: [], hasPassword: false, hasTotp: false } })
        tryVerify(() => svc.editing === false)
        compare(svc.statusText, "Created.")
        svc.dropExplorer()
    }

    function test_delete_flow_removes_row() {
        waitConnected()
        feed({ version: "passman-dux/9", type: "vault", locked: false, pin: "given" })
        openWith([itemRecord("a", false), itemRecord("b", false)])
        svc.selectItem("a")
        verify(svc.deleteItem("a"))
        const d = lastWrite("item-delete")
        verify(d !== null)
        compare(d.itemId, "a")
        feed({ version: "passman-dux/9", type: "item-deleted", id: d.id, itemId: "a" })
        tryVerify(() => svc.deleteId === "")
        compare(svc.explorerItems.length, 1)
        compare(svc.explorerItems[0].id, "b")
        compare(svc.statusText, "Moved to the trash.")
        compare(svc.selectedId, "")
        svc.dropExplorer()
    }
}

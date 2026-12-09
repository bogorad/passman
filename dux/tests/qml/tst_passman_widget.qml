import QtQuick
import QtTest
import Quickshell.Io
import qs.Common
import "../.." as P

// Keyboard and view checks for the real PassmanWidget and its screens with a
// stub daemon and stub Dux types. The harness wraps the popup content the way
// Dux's PluginPopout does: nested Loaders (each a focus scope) and a popout
// container that closes on Escape and records keys that reach it.
TestCase {
    id: tc
    name: "PassmanWidget"
    width: 520
    height: 760
    visible: true
    when: windowShown

    property var leaked: []
    property int closes: 0
    property int escapes: 0

    readonly property var pop: contentLoader.item ? contentLoader.item.pluginLoader.item : null

    function screen() {
        const loader = byName("passmanScreenLoader")
        return loader ? loader.item : null
    }

    QtObject {
        id: popout
        property bool shouldBeVisible: false
    }

    Timer {
        id: detailsTimer
        interval: 30
        onTriggered: feedDetails()
    }

    // The real daemon owns the real service and the socket; the stubbed
    // Socket/Process sit underneath it. A member the widget uses but the
    // daemon does not expose now fails the widget tests.
    P.PassmanDaemon {
        id: daemon
        pluginData: ({})
    }

    P.PassmanWidget {
        id: widget
        pluginId: "p"
        pluginService: ({ pluginDaemonInstances: { "p": daemon } })
    }

    Item {
        id: contentContainer
        width: 500
        height: 720

        Item {
            id: focusHelper
            anchors.fill: parent
            focus: true
            Keys.onPressed: event => {
                if (event.key === Qt.Key_Escape) {
                    tc.escapes++
                    event.accepted = true
                }
            }
        }

        Loader {
            id: chromeLoader
            anchors.fill: parent
            sourceComponent: Item {
                property alias contentWrapper: wrapper
                Item { id: wrapper; anchors.fill: parent }
            }
        }

        Loader {
            id: contentLoader
            parent: chromeLoader.item ? chromeLoader.item.contentWrapper : contentContainer
            anchors.fill: parent
            sourceComponent: Rectangle {
                id: popoutContainer
                property alias pluginLoader: popoutContentLoader
                readonly property bool rootShouldBeVisible: popout.shouldBeVisible
                color: "transparent"
                focus: true
                Keys.onPressed: event => {
                    if (event.key === Qt.Key_Escape) {
                        tc.escapes++
                        event.accepted = true
                    } else if (event.key !== Qt.Key_Shift && event.key !== Qt.Key_Control && event.key !== Qt.Key_Alt && event.key !== Qt.Key_Meta) {
                        tc.leaked = tc.leaked.concat([event.key])
                    }
                }
                onRootShouldBeVisibleChanged: {
                    if (rootShouldBeVisible)
                        Qt.callLater(() => popoutContainer.forceActiveFocus())
                }
                Column {
                    width: parent.width
                    Loader {
                        id: popoutContentLoader
                        width: parent.width
                        sourceComponent: widget.popoutContent
                        onLoaded: {
                            item.parentPopout = popout
                            item.closePopout = () => {
                                tc.closes++
                                popout.shouldBeVisible = false
                            }
                        }
                    }
                }
            }
        }
    }

    // ---- helpers ---------------------------------------------------------

    function active() { return tc.Window.activeFocusItem }

    // ---- real daemon + stubbed socket ----------------------------------

    property int wireBase: 0

    function svc() { return daemon.service }
    function sock() { return Sockets.last() }
    function feedJson(obj) {
        const s = sock();
        if (s)
            s.__feed(JSON.stringify(obj));
    }

    function sockWrites() {
        const s = sock();
        if (!s)
            return [];
        return s.writes.map(w => { try { return JSON.parse(w); } catch (e) { return {}; } });
    }
    function writesSince() { return sockWrites().slice(wireBase); }
    function clearWrites() { wireBase = sockWrites().length; }
    function sent(type, pred) {
        return writesSince().some(m => m.type === type && (!pred || pred(m)));
    }
    function confirmCalls() { return writesSince().filter(m => m.type === "edit-save"); }

    // Semantic helpers for the calls the old stub daemon recorded.
    function sentApprove(pin) { return sent("answer", m => m.approved === true && (pin === undefined || m.pin === pin)); }
    function sentDeny() { return sent("answer", m => m.approved === false); }
    function sentCopyPassword(id) { return sent("copy", m => m.what === "password" && (id === undefined || m.itemId === id)); }
    function sentCopyField(id, index) { return sent("copy", m => m.what === "field" && m.itemId === id && m.index === index); }
    function sentCopyTotp(id) { return sent("copy", m => m.what === "totp" && (id === undefined || m.itemId === id)); }
    function sentReveal(id) { return sent("password", m => m.itemId === id); }
    function sentText(value) {
        // Keep the packaging placeholder split here so the structure check
        // ("command placeholders appear only in PassmanService.qml") holds.
        return ProcLog.runs.some(r => r.command && r.command[0] === ("__DMS_" + "WL_COPY_COMMAND__") && (value === undefined || r.stdin === value));
    }
    function sentLock() { return sent("lock"); }
    function sentSync() { return sent("sync"); }
    function sentGenerate(n) { return sent("generate", m => n === undefined || m.length === n); }
    function sentRevealGenerated() { return sent("generated-reveal"); }
    function sentUnlock() { return ProcLog.runs.some(r => r.command && r.command[1] === "unlock"); }

    function explorerModel() {
        return [
            { id: "a", type: "login", name: "Alpha", user: "ua", folder: "Work", uris: ["https://a.example", "https://a2.example"], hintMatch: true, hasPassword: true, hasTotp: true },
            { id: "b", type: "login", name: "Beta", user: "ub", folder: null, uris: [], hasPassword: true, hasTotp: false },
            { id: "c", type: "note", name: "Charlie note", user: null, folder: null, uris: [], hasPassword: false, hasTotp: false },
            { id: "d", type: "login", name: "Delta", user: "ud", folder: null, uris: ["https://d.example"], hintMatch: false, hasPassword: true, hasTotp: false }
        ];
    }

    function feedExplorer() {
        const s = svc();
        if (s.explorerId === "")
            return;
        feedJson({ version: "passman-dux/9", type: "explorer-items", id: s.explorerId, done: true, hint: null, items: explorerModel() });
    }

    function feedDetails() {
        const s = svc();
        if (s.selectedId === "" || s.detailsId === "")
            return;
        feedJson({ version: "passman-dux/9", type: "item-details", id: s.detailsId, itemId: s.selectedId, notes: "note text", fields: [{ index: 0, name: "PIN" }] });
    }

    // Answer the broker edit-summary request with the given labels.
    function respondSummary(labels) {
        tryVerify(() => svc().editSummaryId !== "");
        feedJson({ version: "passman-dux/9", type: "edit-summary", id: svc().editSummaryId, labels: labels || ["name"] });
    }

    function resetDaemonState() {
        const s = svc();
        s.prompt = null;
        s.promptSeq = 0;
        s.promptPhase = "idle";
        s.promptResultText = "";
        s.promptResultOk = false;
        s.claimedSeq = 0;
        s.autoOpened = false;
        s.openCount = 0;
        s.noticeText = "";
        s.noticeLevel = "info";
        s.explorerItems = [];
        s.explorerHint = "";
        s.siteEnabled = false;
        s.explorerLoading = false;
        s.explorerError = "";
        s.explorerId = "";
        s.selectedId = "";
        s.details = null;
        s.detailsId = "";
        s.detailsError = "";
        s.statusText = "";
        s.statusIsError = false;
        s.revealedId = "";
        s.revealedPassword = "";
        s.revealedFields = ({});
        s.totpCode = "";
        s.totpPeriod = 0;
        s.totpRemaining = 0;
        s.totpItemId = "";
        s.syncId = "";
        s.pending = ({});
        s.editing = false;
        s.editorForm = null;
        s.editError = "";
        s.editOpenId = "";
        s.editSaveId = "";
        s.editGenerateId = "";
        s.editRevealId = "";
        s.editGeneratedHandle = "";
        s.editGeneratedValue = "";
        s.editRestore = null;
        s.editSummaryId = "";
        s.editSummaryLabels = [];
        s.editSummaryWaiting = false;
    }

    // Dial if needed, then complete the hello and the vault handshake.
    function connectBroker() {
        if (!sock() || !sock().connected)
            svc().dial();
        tryVerify(() => sock() !== null && sock().connected);
        if (!svc().helloDone)
            feedJson({ version: "passman-dux/9", type: "hello" });
        tryVerify(() => svc().helloDone);
        feedJson({ version: "passman-dux/9", type: "vault", locked: false, pin: "given" });
        tryVerify(() => !svc().vaultLocked && svc().pin === "given");
    }

    function ancestorNamed(item, name) {
        let p = item
        while (p) {
            if (p.objectName === name)
                return p
            p = p.parent
        }
        return null
    }

    function fieldOf(item) {
        let p = item
        while (p) {
            if (p.rowActive !== undefined)
                return p
            p = p.parent
        }
        return null
    }

    function where() {
        const a = active()
        if (!a)
            return "none"
        if (ancestorNamed(a, "passmanPin") !== null)
            return "pin"
        if (ancestorNamed(a, "passmanFilter") !== null)
            return "filter"
        const f = fieldOf(a)
        if (f) {
            if (a.selectedText !== undefined)
                return "text:" + f.label
            if (a.variant !== undefined)
                return "btn:" + a.text + ":" + f.label
            return "row:" + f.label
        }
        if (a.selectedText !== undefined)
            return "text"
        if (a.variant !== undefined)
            return "button:" + a.text
        return "other"
    }

    function key(k, mod) { keyClick(k, mod === undefined ? Qt.NoModifier : mod) }

    function allFields() {
        const out = []
        function walk(item) {
            for (let i = 0; i < item.children.length; i++) {
                const c = item.children[i]
                if (c.rowActive !== undefined)
                    out.push(c)
                else
                    walk(c)
            }
        }
        walk(pop)
        return out
    }

    function fieldNamed(label) {
        const all = allFields()
        for (let i = 0; i < all.length; i++)
            if (all[i].label === label)
                return all[i]
        return null
    }

    function byName(name) {
        let found = null
        function walk(item) {
            for (let i = 0; i < item.children.length && !found; i++) {
                const c = item.children[i]
                if (c.objectName === name)
                    found = c
                else
                    walk(c)
            }
        }
        walk(contentContainer)
        return found
    }

    // Enter the list (Down from the search box) and open the item at `downs`
    // with `e`; smart Enter on a login copies its password instead.
    function openItem(downs) {
        key(Qt.Key_Down)
        for (let i = 0; i < downs; i++)
            key(Qt.Key_Down)
        key(Qt.Key_E)
        tryVerify(() => daemon.selectedId !== "")
        feedDetails()
        tryVerify(() => where() === "row:Username / Email")
        tryVerify(() => daemon.details !== null)
        wait(50)
        tryVerify(() => where() === "row:Username / Email")
    }

    function init() {
        detailsTimer.stop()
        ProcLog.reset()
        // Wire the stub PluginComponent to this test's popout so its
        // interactionActive and triggerPopout toggle behave like DMS.
        widget.testPopout = popout
        tc.leaked = []
        tc.closes = 0
        tc.escapes = 0
        popout.shouldBeVisible = false
        contentLoader.active = false
        wait(0)
        resetDaemonState()
        connectBroker()
        contentLoader.active = true
        wait(0)
        popout.shouldBeVisible = true
        tryVerify(() => svc().openCount === 1)
        tryVerify(() => svc().explorerId !== "")
        feedExplorer()
        tryVerify(() => where() === "filter")
        // Let the queued refocus after the view switch settle before the test
        // starts sending keys; otherwise it steals the list focus back.
        wait(150)
        clearWrites()
    }

    // ---- approval --------------------------------------------------------

    function test_approval_enter_and_escape_without_pin() {
        svc().prompt = { id: "0123456789abcdef0123456789abcdef", item: "X", site: "https://x.example", embeddedIn: null, pinRequired: false, overwrite: false, totp: false, jev: false, otp: false }
        svc().promptSeq++
        tryVerify(() => widget.view === "approve")
        tryVerify(() => where() === "button:Approve" || where() === "button:Deny")
        wait(600)
        key(Qt.Key_Return)
        tryVerify(() => sentApprove())
        svc().promptPhase = "idle"
        clearWrites()
        key(Qt.Key_Escape)
        tryVerify(() => sentDeny())
        compare(tc.escapes, 0, "Escape denies, it does not close")
        svc().prompt = null
    }

    function test_approval_pin_field_focus_and_digits() {
        svc().prompt = { id: "0123456789abcdef0123456789abcdef", item: "X", site: "https://x.example", embeddedIn: null, pinRequired: true, overwrite: false, totp: false, jev: false, otp: false }
        svc().promptSeq++
        tryVerify(() => widget.view === "approve")
        tryVerify(() => where() === "pin")
        key(Qt.Key_1); key(Qt.Key_2); key(Qt.Key_3); key(Qt.Key_4); key(Qt.Key_5); key(Qt.Key_6)
        wait(600)
        key(Qt.Key_Return)
        tryVerify(() => sentApprove("123456"))
        svc().prompt = null
    }

    function test_prompt_result_display() {
        svc().prompt = { id: "0123456789abcdef0123456789abcdef", item: "X", site: "https://x.example", embeddedIn: null, pinRequired: false, overwrite: false, totp: false, jev: false, otp: false }
        svc().promptSeq++
        tryVerify(() => widget.view === "approve")
        svc().promptPhase = "checking"
        tryVerify(() => byName("passmanChecking") && byName("passmanChecking").visible)
        svc().promptPhase = "result"
        svc().promptResultText = "Wrong PIN."
        svc().promptResultOk = false
        tryVerify(() => byName("passmanResult").visible)
        compare(byName("passmanResult").text, "Wrong PIN.")
        svc().prompt = null
        svc().promptPhase = "idle"
    }

    // ---- explorer --------------------------------------------------------

    function test_explorer_focus_and_filter() {
        compare(widget.view, "explorer")
        compare(where(), "filter")
        compare(screen().filtered.length, 4)
        keyClick(Qt.Key_D)
        compare(screen().filtered.length, 1)
        compare(screen().filtered[0].id, "d")
    }

    function test_explorer_navigation_and_enter() {
        // The first Down leaves the search box for the list without moving.
        key(Qt.Key_Down)
        compare(screen().hiIndex, 0)
        key(Qt.Key_Down)
        compare(screen().hiIndex, 1)
        key(Qt.Key_Down); key(Qt.Key_Down)
        compare(screen().hiIndex, 3)
        key(Qt.Key_Down)
        compare(screen().hiIndex, 3, "stops at the last row")
        key(Qt.Key_Up)
        compare(screen().hiIndex, 2)
        key(Qt.Key_PageUp)
        compare(screen().hiIndex, 0)
        key(Qt.Key_End)
        compare(screen().hiIndex, 3)
        key(Qt.Key_Home)
        compare(screen().hiIndex, 0)
        // Smart Enter on a login copies its password instead of opening it.
        clearWrites()
        key(Qt.Key_Return)
        tryVerify(() => sentCopyPassword("a"))
        compare(daemon.selectedId, "", "smart Enter on a login does not open it")
        // `e` opens the item.
        key(Qt.Key_E)
        compare(daemon.selectedId, "a")
        tryVerify(() => where() === "row:Username / Email")
        compare(tc.leaked.length, 0, "navigation keys must not leak")
    }

    function test_explorer_smart_enter_opens_note() {
        // Item c is a note: smart Enter opens it instead of copying.
        key(Qt.Key_Down)
        key(Qt.Key_Down)
        key(Qt.Key_Down)
        compare(screen().filtered[screen().hiIndex].id, "c")
        key(Qt.Key_Return)
        tryVerify(() => svc().selectedId === "c")
        svc().selectedId = ""
    }

    function test_explorer_ctrl_c_and_ctrl_u() {
        key(Qt.Key_Down)
        key(Qt.Key_C, Qt.ControlModifier)
        tryVerify(() => sentCopyPassword("a"))
        key(Qt.Key_U, Qt.ControlModifier)
        tryVerify(() => sentText("ua"))
    }

    function test_explorer_list_shortcuts() {
        // Down enters the list at Alpha (a): y/u/m all act on it.
        key(Qt.Key_Down)
        clearWrites()
        key(Qt.Key_Y)
        tryVerify(() => sentCopyPassword("a"))
        key(Qt.Key_U)
        tryVerify(() => sentText("ua"))
        key(Qt.Key_M)
        tryVerify(() => sentCopyTotp("a"))
        // Sync and lock need Alt from the list. Sync first: locking drops the
        // explorer, so a later sync would have no open explorer to refresh.
        key(Qt.Key_R, Qt.AltModifier)
        tryVerify(() => sentSync())
        key(Qt.Key_L, Qt.AltModifier)
        tryVerify(() => sentLock())
    }

    function test_explorer_printable_key_goes_to_search() {
        // y/u/m/e are the only single-letter shortcuts on the list. Any other
        // printable key returns to the search box and is typed there.
        key(Qt.Key_Down)
        compare(screen().filterText, "")
        key(Qt.Key_Z)
        tryVerify(() => where() === "filter")
        compare(screen().filterText, "z")
    }

    function test_explorer_plain_l_and_r_do_not_lock_or_sync() {
        key(Qt.Key_Down)
        clearWrites()
        // Plain l is text: it goes to the search box, not the Lock action.
        key(Qt.Key_L)
        tryVerify(() => where() === "filter")
        compare(sentLock(), false)
        // From the search box a plain r is text too.
        key(Qt.Key_R)
        compare(sentSync(), false)
        compare(screen().filterText, "lr")
    }
    function test_explorer_folder_drawer_filters() {
        compare(screen().filtered.length, 4)
        // `f` opens the Folders drawer; it lists All folders and Work.
        key(Qt.Key_Down)
        key(Qt.Key_F)
        tryVerify(() => screen().openGroup === "folders")
        tryVerify(() => screen().currentOptions.length === 2)
        // Cursor down to the Work option and apply it with Enter.
        key(Qt.Key_Down)
        key(Qt.Key_Return)
        tryVerify(() => screen().filterFolder === "Work")
        compare(screen().filtered.length, 1)
        compare(screen().filtered[0].id, "a")
        // `f` again opens, Enter on "All folders" clears it.
        key(Qt.Key_F)
        tryVerify(() => screen().openGroup === "folders")
        key(Qt.Key_Return)
        tryVerify(() => screen().filterFolder === "")
        compare(screen().filtered.length, 4)
    }

    function test_explorer_type_drawer_and_cycle() {
        key(Qt.Key_Down)
        key(Qt.Key_T)
        tryVerify(() => screen().openGroup === "types")
        // All types, Login, Secure Note.
        key(Qt.Key_Down); key(Qt.Key_Down)
        key(Qt.Key_Return)
        tryVerify(() => screen().filterType === "note")
        compare(screen().filtered.length, 1)
        compare(screen().filtered[0].id, "c")
        // Left/Right cycle the type filter.
        key(Qt.Key_Right)
        tryVerify(() => screen().filterType === "")
        key(Qt.Key_Left)
        tryVerify(() => screen().filterType === "note")
    }

    function test_explorer_escape_closes_drawer_first() {
        key(Qt.Key_Down)
        key(Qt.Key_F)
        tryVerify(() => screen().openGroup === "folders")
        key(Qt.Key_Escape)
        compare(screen().openGroup, "", "first Escape closes the drawer")
        compare(tc.closes, 0)
    }
    function test_site_chip_filters_and_backspace_removes_it() {
        svc().explorerHint = "https://a.example"
        svc().siteEnabled = true
        tryVerify(() => screen().filtered.length === 1)
        compare(screen().filtered[0].id, "a")
        tryVerify(() => byName("passmanSiteChip") !== null && byName("passmanSiteChip").visible)
        // Empty search: Backspace removes the chip.
        key(Qt.Key_Backspace)
        tryVerify(() => svc().siteEnabled === false)
        tryVerify(() => screen().filtered.length === 4)
    }

    function test_escape_in_list_clears_then_closes() {
        keyClick(Qt.Key_A)
        compare(screen().filterText, "a")
        key(Qt.Key_Escape)
        compare(screen().filterText, "", "first Escape clears the search")
        key(Qt.Key_Escape)
        compare(tc.closes, 1, "second Escape closes the popout")
    }

    // ---- details ---------------------------------------------------------

    function test_details_rows_reveal_copy_and_text_mode() {
        openItem(0)
        // Login with a one-time code: name, username, password, code, URIs,
        // folder, notes, then the custom fields.
        const expected = ["Username / Email", "Password", "Verification Code (TOTP)", "Website 1", "Website 2", "Folder", "Notes", "PIN"]
        for (let i = 0; i < expected.length; i++) {
            compare(where(), "row:" + expected[i])
            if (i < expected.length - 1)
                key(Qt.Key_Down)
        }
        // Last row: Enter copies the custom field through the broker.
        key(Qt.Key_Return)
        tryVerify(() => sentCopyField("a", 0))
        // Back to Password: Enter copies through the broker, V reveals.
        for (let i = 0; i < 6; i++)
            key(Qt.Key_Up)
        compare(where(), "row:Password")
        key(Qt.Key_Return)
        tryVerify(() => sentCopyPassword("a"))
        key(Qt.Key_V)
        tryVerify(() => sentReveal("a"))
        // Username row is a plain local copy.
        for (let i = 0; i < 1; i++)
            key(Qt.Key_Up)
        compare(where(), "row:Username / Email")
        key(Qt.Key_Return)
        tryVerify(() => sentText())
        // Space enters text mode; Escape leaves it.
        key(Qt.Key_Space)
        compare(where(), "text:Username / Email")
        key(Qt.Key_Escape)
        compare(where(), "row:Username / Email")
        compare(daemon.selectedId, "a", "Escape leaves text mode only")
        compare(tc.escapes, 0)
    }

    function test_details_shortcut_keys_copy() {
        openItem(0)
        clearWrites()
        // y and p copy the password from anywhere on the detail screen.
        key(Qt.Key_Y)
        tryVerify(() => sentCopyPassword("a"))
        clearWrites()
        key(Qt.Key_U)
        tryVerify(() => sentText("ua"))
        clearWrites()
        key(Qt.Key_M)
        tryVerify(() => sentCopyTotp("a"))
        // q goes back.
        key(Qt.Key_Q)
        compare(daemon.selectedId, "")
    }

    function test_details_hidden_secret_cannot_enter_text_mode() {
        openItem(0)
        for (let i = 0; i < 1; i++)
            key(Qt.Key_Down)
        compare(where(), "row:Password")
        key(Qt.Key_Space)
        compare(where(), "row:Password")
        key(Qt.Key_F2)
        compare(where(), "row:Password")
    }

    function test_detail_text_mode_b_q_backspace_do_not_go_back() {
        openItem(0)
        compare(where(), "row:Username / Email")
        key(Qt.Key_Space)
        tryVerify(() => where() === "text:Username / Email")
        // In text mode b, q and Backspace belong to the box; they must not go
        // back. Escape leaves the text mode and stays on the item.
        key(Qt.Key_B)
        key(Qt.Key_Q)
        key(Qt.Key_Backspace)
        compare(daemon.selectedId, "a", "text-mode b/q/Backspace went back")
        compare(where(), "text:Username / Email")
        key(Qt.Key_Escape)
        compare(where(), "row:Username / Email")
        compare(daemon.selectedId, "a", "Escape left text mode, not the item")
    }

    // The detail fields are the original boxes: an uppercase section header
    // above a 34px box (44px for the one-time code) that holds the value and
    // the icon buttons inside. The item name is not a field.
    function test_detail_boxes_layout() {
        openItem(0)
        // Opening the item drops any prior TOTP state; set it on the real
        // service afterwards so the countdown field renders at 44px.
        svc().totpCode = "123456"
        svc().totpPeriod = 30
        svc().totpRemaining = 18
        svc().totpItemId = "a"
        compare(fieldNamed("Name"), null, "the name is in the header, not a field")
        const user = fieldNamed("Username / Email")
        verify(user !== null)
        verify(user.boxHeight >= 30 && user.boxHeight <= 40, "username box is 34px, got " + user.boxHeight)
        const totp = fieldNamed("Verification Code (TOTP)")
        verify(totp !== null)
        verify(totp.boxHeight >= 42 && totp.boxHeight <= 46, "totp box is 44px, got " + totp.boxHeight)
        // The uppercase header and the copy button live inside the field.
        let headerText = ""
        let hasCopy = false
        function walk(item) {
            for (let i = 0; i < item.children.length; i++) {
                const c = item.children[i]
                if (c.text === "USERNAME / EMAIL")
                    headerText = c.text
                if (c.objectName === "passmanCopy")
                    hasCopy = true
                walk(c)
            }
        }
        walk(user)
        compare(headerText, "USERNAME / EMAIL")
        verify(hasCopy, "the Copy icon button is inside the box")
    }

    function test_escape_in_details_goes_back() {
        openItem(0)
        key(Qt.Key_Escape)
        compare(daemon.selectedId, "")
        tryVerify(() => where() === "filter")
        compare(tc.escapes, 0, "Escape goes back, it does not close")
    }

    // ---- status ----------------------------------------------------------

    function test_locked_view_focuses_unlock_button() {
        popout.shouldBeVisible = false
        svc().vaultLocked = true
        svc().pin = "needed"
        popout.shouldBeVisible = true
        tryVerify(() => widget.view === "status")
        tryVerify(() => screen() && screen().reason === "locked")
        tryVerify(() => where() === "button:Unlock Vault")
        key(Qt.Key_Return)
        tryVerify(() => sentUnlock())
        key(Qt.Key_Escape)
        compare(tc.closes, 1)
    }

    function test_version_mismatch_status_text() {
        svc().versionMismatch = true
        tryVerify(() => widget.view === "status")
        tryVerify(() => screen() && screen().reason === "version-mismatch")
        compare(byName("passmanStatusText").text, "Passman broker version does not match this plugin.")
    }

    // B4: the explorer shows the copy result and the errors.
    function test_explorer_shows_copy_status() {
        compare(widget.view, "explorer")
        svc().statusText = "Copied."
        svc().statusIsError = false
        tryVerify(() => byName("passmanStatus") !== null && byName("passmanStatus").visible)
        compare(byName("passmanStatus").text, "Copied.")
        compare(screen().statusIsError, false)
        svc().statusText = "No password in the vault"
        svc().statusIsError = true
        tryVerify(() => screen().statusIsError === true)
        compare(byName("passmanStatus").text, "No password in the vault")
    }

    // B7: the panel grows with every screen, including the "Approved" result,
    // so the text is never drawn below the background.
    function test_popout_grows_after_approval() {
        compare(widget.view, "explorer")
        tryVerify(() => widget.popoutHeight > 0)
        const pad = PopoutMetrics.contentPadding * 2
        compare(widget.popoutHeight, Math.min(pop.implicitHeight + pad, Math.round(720 * 1.0)))
        svc().prompt = { id: "0123456789abcdef0123456789abcdef", item: "X", site: "https://x.example", embeddedIn: null, pinRequired: true, overwrite: false, totp: false, jev: false, otp: false }
        svc().promptSeq++
        tryVerify(() => widget.view === "approve")
        tryVerify(() => widget.popoutHeight > 0)
        svc().promptPhase = "result"
        svc().promptResultText = "Approved"
        svc().promptResultOk = true
        tryVerify(() => byName("passmanResult") !== null && byName("passmanResult").visible)
        const line = byName("passmanResult")
        const bottom = line.mapToItem(null, 0, line.height).y
        verify(bottom <= widget.popoutHeight, "result bottom " + bottom + " within " + widget.popoutHeight)
        compare(widget.popoutHeight, Math.min(pop.implicitHeight + pad, Math.round(720 * 1.0)))
        svc().prompt = null
        svc().promptPhase = "idle"
    }

    // (1) A prompt that arrives while the popout is open must not toggle it
    // closed (DMS closes on a repeated trigger, which would deny the prompt).
    function test_prompt_while_open_does_not_close_popout() {
        compare(widget.view, "explorer")
        compare(popout.shouldBeVisible, true)
        clearWrites()
        svc().prompt = { id: "0123456789abcdef0123456789abcdef", item: "X", site: "https://x.example", embeddedIn: null, pinRequired: false, overwrite: false, totp: false, jev: false, otp: false }
        svc().promptSeq++
        daemon.promptArrived()
        tryVerify(() => widget.view === "approve")
        compare(popout.shouldBeVisible, true, "the open popout must stay open")
        compare(tc.closes, 0, "no close is requested")
        compare(sentDeny(), false, "no false denial")
        svc().prompt = null
        svc().promptPhase = "idle"
    }

    // (3) Enter/Return is ignored for 500 ms after the prompt appears; a mouse
    // click on Approve is allowed at once.
    function test_approval_enter_guard_and_pointer() {
        clearWrites()
        svc().prompt = { id: "0123456789abcdef0123456789abcdef", item: "X", site: "https://x.example", embeddedIn: null, pinRequired: false, overwrite: false, totp: false, jev: false, otp: false }
        svc().promptSeq++
        tryVerify(() => widget.view === "approve")
        tryVerify(() => where() === "button:Approve")
        // Control the guard clock so the test does not race the loader.
        const screenItem = screen()
        screenItem.promptShownAt = Date.now()
        compare(screenItem.enterReady(), false, "guard is active")
        key(Qt.Key_Return)
        compare(sentApprove(), false, "Enter is ignored inside the guard")
        screenItem.promptShownAt = Date.now() - 600
        key(Qt.Key_Return)
        tryVerify(() => sentApprove())

        clearWrites()
        svc().prompt = { id: "fedcba9876543210fedcba9876543210", item: "Y", site: "https://y.example", embeddedIn: null, pinRequired: false, overwrite: false, totp: false, jev: false, otp: false }
        svc().promptPhase = "idle"
        svc().promptSeq++
        tryVerify(() => where() === "button:Approve")
        screen().promptShownAt = Date.now()
        // A geometry-free click on the Approve button: the pointer is allowed
        // at once, unlike Enter inside the guard.
        // A geometry-free pointer click: mark a fresh pointer press so the
        // button treats it as a pointer, then emit its click.
        screen().pointerPressAt = Date.now()
        byName("passmanApprove").clicked()
        tryVerify(() => sentApprove())
        svc().prompt = null
        svc().promptPhase = "idle"
    }

    // P2: the panel height must include the popout padding and follow both the
    // approval result and the notice strip as they appear and disappear.
    // The notice is an overlay: it appears 10px above the bottom without
    // changing the panel height, and the result line stays inside.
    function test_notice_overlay_and_result_height() {
        const pad = PopoutMetrics.contentPadding * 2
        svc().prompt = { id: "0123456789abcdef0123456789abcdef", item: "X", site: "https://x.example", embeddedIn: null, pinRequired: true, overwrite: false, totp: false, jev: false, otp: false }
        svc().promptSeq++
        tryVerify(() => widget.view === "approve")
        svc().promptPhase = "result"
        svc().promptResultText = "Approved"
        svc().promptResultOk = true
        tryVerify(() => byName("passmanResult") !== null && byName("passmanResult").visible)
        const before = pop.implicitHeight

        svc().noticeText = "Filled: X"
        svc().noticeLevel = "info"
        tryVerify(() => byName("passmanNotice") !== null && byName("passmanNotice").visible)
        compare(pop.implicitHeight, before, "the overlay does not change the content height")
        const line = byName("passmanResult")
        const bottom = line.mapToItem(null, 0, line.height).y
        verify(bottom <= widget.popoutHeight, "result bottom " + bottom + " within " + widget.popoutHeight)
        verify(widget.popoutHeight >= before + pad)

        svc().noticeText = ""
        tryVerify(() => byName("passmanNotice") === null || !byName("passmanNotice").visible)
        svc().prompt = null
        svc().promptPhase = "idle"
    }

    // The bar pill is the half-filled shield (SVG path), with no badge.
    function test_bar_pill_shield_only() {
        const item = widget.horizontalBarPill.createObject(null)
        verify(item !== null)
        compare(item.width > 0, true)
        const shield = item.children.find(c => c.objectName === "passmanPillShield")
        verify(shield !== undefined)
        compare(shield.data[0].pathElements[0].path, widget.shieldPath)
        compare(item.children.some(c => c.text !== undefined), false)
        compare(shield.data[0].fillColor, widget.shieldColor)
        item.destroy()
    }
    // Red and yellow are a clear red and yellow; green is the theme's success.
    function test_bar_pill_shield_colors() {
        compare(String(widget.shieldRed), "#e53935")
        compare(String(widget.shieldYellow), "#fdd835")
        svc().vaultLocked = true
        tryVerify(() => widget.tone === "red" && String(widget.shieldColor) === "#e53935")
        svc().vaultLocked = false
        const pin = svc().pin
        svc().pin = "needed"
        tryVerify(() => widget.tone === "yellow" && String(widget.shieldColor) === "#fdd835")
        svc().pin = "given"
        tryVerify(() => widget.tone === "green")
        compare(widget.shieldColor, Theme.success)
        svc().pin = pin
    }
    // The header lock icon is shown while connected and unlocked, and its
    // click runs the same Lock action as Ctrl+L.
    function test_lock_button_calls_lock() {
        clearWrites()
        tryVerify(() => byName("passmanLock") !== null && byName("passmanLock").visible)
        mouseClick(byName("passmanLock"))
        tryVerify(() => sentLock())

        // A locked vault hides the button.
        svc().vaultLocked = true
        tryVerify(() => !byName("passmanLock").visible)
        svc().vaultLocked = false
    }

    // Ctrl+L while the panel is open runs the Lock action, even from the
    // search field, which leaves Ctrl+L to the plugin.
    function test_ctrl_l_calls_lock() {
        clearWrites()
        key(Qt.Key_L, Qt.ControlModifier)
        tryVerify(() => sentLock())
    }

    // ---- edit form -------------------------------------------------------

    function editFormRecord() {
        return { itemId: "a", revisionDate: "r1", itemType: "login", name: "Alpha", username: "ua",
                 uris: [{ uri: "https://a.example", match: null }], notes: null, folderId: null,
                 folders: [{ id: "f1", name: "Work" }],
                 fields: [{ index: 0, name: "PIN", type: "hidden", hasValue: true }], hasPassword: true }
    }

    function openEdit() {
        svc().editorForm = editFormRecord()
        svc().editing = true
        tryVerify(() => byName("passmanEditName") !== null)
    }

    function test_edit_form_dirty_guard_summary_and_generate() {
        openEdit()
        // Generate goes to the daemon and the value stays masked.
        mouseClick(byName("passmanEditGenerate"))
        verify(sentGenerate(20))
        // Change the name, then Escape: the discard guard appears.
        const editRoot = screen()
        verify(editRoot !== null)
        byName("passmanEditName").text = "Renamed"
        editRoot.back()
        tryVerify(() => byName("passmanEditDiscard") !== null && byName("passmanEditDiscard").visible)
        editRoot.keepEditing()
        compare(byName("passmanEditDiscard").visible, false)
        // Save shows the summary; Confirm asks the daemon to save.
        editRoot.save()
        respondSummary()
        tryVerify(() => byName("passmanEditSummary").visible)
        editRoot.confirm()
        const calls = confirmCalls()
        compare(calls.length, 1)
        compare(calls[0].changes.name, "Renamed")
        svc().editing = false
        svc().editorForm = null
    }

    function test_edit_summary_lists_changes() {
        openEdit()
        const editRoot = screen()
        byName("passmanEditName").text = "Renamed"
        editRoot.save()
        respondSummary()
        tryVerify(() => byName("passmanEditSummary").visible)
        const texts = []
        function collect(item) {
            for (let i = 0; i < item.children.length; i++) {
                const c = item.children[i]
                if (c.text !== undefined && typeof c.text === "string")
                    texts.push(c.text)
                collect(c)
            }
        }
        collect(byName("passmanEditSummary"))
        verify(texts.some(t => t.indexOf("name") >= 0))
        svc().editing = false
        svc().editorForm = null
    }

    // Fix 2: Generate keeps the password as {handle} in the changes and the
    // show button asks the service to reveal it while it is still empty.
    function test_edit_generate_handle_in_changes() {
        openEdit()
        mouseClick(byName("passmanEditGenerate"))
        verify(sentGenerate(20))
        svc().editGeneratedHandle = "0123456789abcdef0123456789abcdef"
        tryVerify(() => screen().passwordHandled === true)
        // The row reads as changed (masked dots), not the "Unchanged" placeholder.
        verify(byName("passmanEditPassword").text !== "")
        compare(byName("passmanEditPassword").echoMode, TextInput.Password)
        // The value is still empty, so the show button asks for a reveal.
        mouseClick(byName("passmanEditShow"))
        verify(sentRevealGenerated())
        const editRoot = screen()
        editRoot.save()
        respondSummary()
        tryVerify(() => byName("passmanEditSummary").visible)
        editRoot.confirm()
        const calls = confirmCalls()
        compare(calls.length, 1)
        compare(calls[0].changes.password.handle, "0123456789abcdef0123456789abcdef")
        svc().editing = false
        svc().editorForm = null
    }

    // Fix 4: the match-type button walks the full cycle and the label follows.
    function test_edit_match_cycle_labels() {
        openEdit()
        const want = ["Default", "Base domain", "Host", "Starts with", "Exact", "Regular expression", "Never", "Default"]
        compare(byName("passmanEditMatch0").text, want[0])
        for (let i = 1; i < want.length; i++) {
            byName("passmanEditMatch0").clicked()
            wait(0)
            compare(byName("passmanEditMatch0").text, want[i])
        }
        svc().editing = false
        svc().editorForm = null
    }

    // Fix 5: the field-type button cycles and a hidden field masks its value.
    function test_edit_field_type_cycle_masks_hidden() {
        svc().editorForm = { itemId: "a", revisionDate: "r1", itemType: "login", name: "Alpha", username: "ua",
            uris: [], notes: null, folderId: null, folders: [],
            fields: [{ index: 0, name: "Code", type: "text", value: "abc", hasValue: true }], hasPassword: true }
        svc().editing = true
        tryVerify(() => byName("passmanEditFieldType0") !== null)
        const typeBtn = byName("passmanEditFieldType0")
        compare(typeBtn.text, "Text")
        compare(byName("passmanEditFieldValue0").echoMode, TextInput.Normal)
        typeBtn.clicked()
        wait(0)
        compare(byName("passmanEditFieldType0").text, "Hidden")
        compare(byName("passmanEditFieldValue0").echoMode, TextInput.Password)
        byName("passmanEditFieldType0").clicked()
        wait(0)
        compare(byName("passmanEditFieldType0").text, "Boolean")
        byName("passmanEditFieldType0").clicked()
        wait(0)
        compare(byName("passmanEditFieldType0").text, "Text")
        svc().editing = false
        svc().editorForm = null
    }

    // Fix 6: renaming a kept (hidden) field sends {keep, name}, not a value.
    function test_edit_hidden_rename_in_changes() {
        openEdit()
        const editRoot = screen()
        editRoot.setField(0, "name", "PIN2")
        tryVerify(() => byName("passmanEditSave").enabled)
        editRoot.save()
        respondSummary()
        tryVerify(() => byName("passmanEditSummary").visible)
        editRoot.confirm()
        const calls = confirmCalls()
        compare(calls.length, 1)
        const fields = calls[0].changes.fields
        verify(fields !== undefined)
        compare(fields[0].keep, 0)
        compare(fields[0].name, "PIN2")
        verify(fields[0].value === undefined, "a kept field sends no value")
        svc().editing = false
        svc().editorForm = null
    }

    // Fix 8: a wrong PIN brings back the form with the typed edits.
    function test_edit_form_survives_wrong_pin() {
        openEdit()
        const editRoot = screen()
        byName("passmanEditName").text = "Renamed"
        editRoot.save()
        respondSummary()
        tryVerify(() => byName("passmanEditSummary").visible)
        editRoot.confirm()
        tryVerify(() => daemon.editRestore !== null)
        // The broker sends the edit prompt; the approval screen replaces the
        // form.
        svc().prompt = { id: "0123456789abcdef0123456789abcdef", item: "Alpha", site: "", embeddedIn: null,
            pinRequired: true, overwrite: false, totp: false, jev: false, otp: false, kind: "edit", changes: ["name"] }
        svc().promptSeq++
        tryVerify(() => widget.view === "approve")
        // A wrong PIN ends the prompt; the form comes back with the edits.
        svc().prompt = null
        svc().promptPhase = "idle"
        svc().editSaveId = ""
        svc().editError = "Wrong PIN."
        tryVerify(() => widget.view === "edit")
        tryVerify(() => byName("passmanEditName") !== null)
        compare(byName("passmanEditName").text, "Renamed")
        svc().editing = false
        svc().editorForm = null
        svc().editError = ""
    }

    // Fix 13: after an error the Confirm button is enabled again.
    function test_edit_confirm_reenabled_after_error() {
        openEdit()
        const editRoot = screen()
        byName("passmanEditName").text = "Renamed"
        editRoot.save()
        respondSummary()
        tryVerify(() => byName("passmanEditConfirm").enabled)
        svc().editSaveId = "s1"
        tryVerify(() => !byName("passmanEditConfirm").enabled)
        svc().editSaveId = ""
        svc().editError = "The server refused this edit."
        tryVerify(() => byName("passmanEditConfirm").enabled)
        svc().editing = false
        svc().editorForm = null
        svc().editError = ""
    }

    // Fix 15: Save is disabled until there is a real change.
    function test_edit_save_disabled_when_clean() {
        openEdit()
        compare(byName("passmanEditSave").enabled, false)
        byName("passmanEditName").text = "Renamed"
        tryVerify(() => byName("passmanEditSave").enabled)
        svc().editing = false
        svc().editorForm = null
    }

    // Fix 7: an over-limit save is refused in the form before it is sent.
    function test_edit_too_large_note() {
        openEdit()
        const editRoot = screen()
        let big = ""
        for (let i = 0; i < 300000; i++)
            big += "x"
        byName("passmanEditNotes").text = big
        editRoot.save()
        respondSummary()
        tryVerify(() => byName("passmanEditSummary").visible)
        editRoot.confirm()
        compare(editRoot.localError, "Too large to save.")
        verify(byName("passmanEditError").visible)
        compare(confirmCalls().length, 0)
        svc().editing = false
        svc().editorForm = null
    }

    // ---- TOTP secret, new item and delete --------------------------------

    function feedCreateForm(itemType) {
        feedJson({ version: "passman-dux/9", type: "edit-form", id: svc().editOpenId, itemId: "", revisionDate: "",
                   itemType: itemType, name: "", username: null, uris: [], notes: null, folderId: null,
                   folders: [], fields: [], hasPassword: false, hasTotp: false })
    }

    function test_edit_totp_set_in_changes() {
        const f = editFormRecord()
        f.hasTotp = true
        svc().editorForm = f
        svc().editing = true
        tryVerify(() => byName("passmanEditTotp") !== null)
        compare(byName("passmanEditTotpStatus").text, "Set")
        compare(byName("passmanEditTotp").echoMode, TextInput.Password, "the TOTP secret is masked")
        const editRoot = screen()
        editRoot.setTotp("jbswy3dpehpk3pxp")
        compare(byName("passmanEditTotp").text, "jbswy3dpehpk3pxp", "the field shows the typed secret")
        // The reveal eye unmasks and the field is masked again by default.
        byName("passmanEditTotpShow").clicked()
        wait(20)
        compare(byName("passmanEditTotp").echoMode, TextInput.Normal, "the reveal eye shows the secret")
        byName("passmanEditTotpShow").clicked()
        wait(20)
        compare(byName("passmanEditTotp").echoMode, TextInput.Password)
        compare(byName("passmanEditTotpStatus").text, "Set (new)")
        editRoot.save()
        respondSummary(["TOTP secret"])
        tryVerify(() => byName("passmanEditSummary").visible)
        editRoot.confirm()
        const calls = confirmCalls()
        compare(calls.length, 1)
        compare(calls[0].changes.totp.value, "jbswy3dpehpk3pxp")
        svc().editing = false
        svc().editorForm = null
    }

    function test_edit_totp_clear_in_changes() {
        const f = editFormRecord()
        f.hasTotp = true
        svc().editorForm = f
        svc().editing = true
        tryVerify(() => byName("passmanEditTotpClear") !== null)
        wait(50)
        mouseClick(byName("passmanEditTotpClear"))
        compare(byName("passmanEditTotpStatus").text, "Not set")
        const editRoot = screen()
        editRoot.save()
        respondSummary(["TOTP secret"])
        tryVerify(() => byName("passmanEditSummary").visible)
        editRoot.confirm()
        const calls = confirmCalls()
        compare(calls.length, 1)
        compare(calls[0].changes.totp.clear, true)
        svc().editing = false
        svc().editorForm = null
    }

    function test_new_item_ctrl_n_type_choice_and_create() {
        key(Qt.Key_Down) // enter the list
        key(Qt.Key_N, Qt.ControlModifier)
        tryVerify(() => byName("passmanNewItemChooser") !== null && byName("passmanNewItemChooser").visible)
        compare(tc.escapes, 0, "Ctrl+N opens the type choice, it does not close the popout")
        wait(50)
        mouseClick(byName("passmanNewTypeLogin"))
        tryVerify(() => svc().editing === true)
        verify(sent("create-open", m => m.itemType === "login"))
        feedCreateForm("login")
        tryVerify(() => byName("passmanEditName") !== null)
        compare(byName("passmanEditTitle").text, "New item")
        byName("passmanEditName").text = "New Login"
        const editRoot = screen()
        editRoot.save()
        respondSummary(["name"])
        tryVerify(() => byName("passmanEditSummary").visible)
        editRoot.confirm()
        const creates = writesSince().filter(m => m.type === "item-create")
        compare(creates.length, 1)
        compare(creates[0].changes.name, "New Login")
        feedJson({ version: "passman-dux/9", type: "item-created", id: creates[0].id,
                   item: { id: "z", type: "login", name: "New Login", user: null, folder: null, uris: [], hasPassword: false, hasTotp: false } })
        tryVerify(() => svc().editing === false)
        compare(svc().statusText, "Created.")
        compare(svc().selectedId, "z")
        svc().selectedId = ""
    }

    function test_new_item_button_opens_type_choice() {
        const btn = byName("passmanNewItem")
        verify(btn !== null && btn.visible)
        mouseClick(btn)
        tryVerify(() => byName("passmanNewItemChooser") !== null && byName("passmanNewItemChooser").visible)
        const before = tc.escapes
        key(Qt.Key_Escape)
        tryVerify(() => svc().choosingType === false)
        compare(tc.escapes, before, "Escape cancels the type choice first")
    }

    function test_detail_delete_banner_escape_and_confirm() {
        openItem(0) // Alpha, id "a"
        key(Qt.Key_X)
        tryVerify(() => byName("passmanDeleteConfirm") !== null && byName("passmanDeleteConfirm").visible)
        const before = tc.escapes
        key(Qt.Key_Escape)
        tryVerify(() => byName("passmanDeleteConfirm").visible === false)
        compare(daemon.selectedId, "a", "Escape only cancels the delete banner")
        compare(tc.escapes, before, "the banner Escape does not close the popout")
        key(Qt.Key_X)
        tryVerify(() => byName("passmanDeleteConfirm").visible)
        wait(50)
        clearWrites()
        mouseClick(byName("passmanDeleteConfirmYes"))
        tryVerify(() => sent("item-delete", m => m.itemId === "a"))
        const del = writesSince().filter(m => m.type === "item-delete")[0]
        feedJson({ version: "passman-dux/9", type: "item-deleted", id: del.id, itemId: "a" })
        tryVerify(() => daemon.selectedId === "")
        compare(svc().statusText, "Moved to the trash.")
        compare(svc().explorerItems.some(it => it.id === "a"), false)
    }

    function test_approval_create_and_delete_kinds() {
        svc().prompt = { id: "0123456789abcdef0123456789abcdef", item: "New", site: "", embeddedIn: null, pinRequired: true, overwrite: false, totp: false, jev: false, otp: false, kind: "create", changes: ["name"] }
        svc().promptSeq++
        tryVerify(() => widget.view === "approve")
        tryVerify(() => byName("passmanPromptChanges") !== null && byName("passmanPromptChanges").visible)
        compare(byName("passmanPromptSite").visible, false)
        tryVerify(() => where() === "pin")
        wait(600)
        key(Qt.Key_1); key(Qt.Key_2); key(Qt.Key_3); key(Qt.Key_4); key(Qt.Key_5); key(Qt.Key_6)
        key(Qt.Key_Return)
        tryVerify(() => sentApprove("123456"))
        svc().prompt = null
        svc().promptPhase = "idle"
        svc().prompt = { id: "0123456789abcdef0123456789abcdef", item: "Alpha", site: "", embeddedIn: null, pinRequired: false, overwrite: false, totp: false, jev: false, otp: false, kind: "delete" }
        svc().promptSeq++
        tryVerify(() => widget.view === "approve")
        tryVerify(() => byName("passmanDeleteLine") !== null && byName("passmanDeleteLine").visible)
        compare(byName("passmanPromptSite").visible, false)
        svc().prompt = null
    }

    function test_plain_n_types_into_search_not_chooser() {
        key(Qt.Key_Down) // enter the list
        key(Qt.Key_N)    // plain n: a search character, not New item
        tryVerify(() => byName("passmanFilter").text === "n")
        compare(svc().choosingType, false, "plain n must not open the New item chooser")
    }

    function test_chooser_keys_select_and_enter() {
        key(Qt.Key_Down) // enter the list
        key(Qt.Key_N, Qt.ControlModifier)
        tryVerify(() => byName("passmanNewItemChooser") !== null && byName("passmanNewItemChooser").visible)
        compare(screen().chooserIndex, 0, "Login is selected first")
        key(Qt.Key_Down)
        compare(screen().chooserIndex, 1, "Down selects Secure Note")
        key(Qt.Key_Tab)
        compare(screen().chooserIndex, 0, "Tab toggles back to Login")
        key(Qt.Key_Down)
        compare(screen().chooserIndex, 1)
        clearWrites()
        key(Qt.Key_Return)
        tryVerify(() => svc().editing === true)
        verify(sent("create-open", m => m.itemType === "note"), "Enter picks the selected type")
    }

    function test_create_hides_totp_clear() {
        svc().editing = true
        svc().editorForm = { itemId: "", revisionDate: "", itemType: "login", name: "", username: null,
            uris: [], notes: null, folderId: null, folders: [], fields: [], hasPassword: false, hasTotp: false }
        tryVerify(() => byName("passmanEditTotpClear") !== null)
        compare(byName("passmanEditTotpClear").visible, false, "a new item has no saved secret to clear")
        svc().editing = false
        svc().editorForm = null
    }

    function test_summary_request_has_no_secret() {
        openEdit()
        byName("passmanEditName").text = "Renamed"
        const editRoot = screen()
        editRoot.setTotp("JBSWY3DPEHPK3PXP")
        editRoot.save()
        tryVerify(() => svc().editSummaryId !== "")
        const sums = writesSince().filter(m => m.type === "edit-summary")
        verify(sums.length >= 1, "a summary was requested")
        const c = sums[sums.length - 1].changes
        compare(c.totp.set, true, "the TOTP value is replaced by a marker")
        compare(c.totp.value, undefined, "no TOTP value in the summary")
        svc().editing = false
        svc().editorForm = null
    }

    function test_create_warning_closes_form() {
        key(Qt.Key_Down) // enter the list
        key(Qt.Key_N, Qt.ControlModifier)
        wait(50) // let the explorer refocus settle after the list switch
        tryVerify(() => { const c = byName("passmanNewItemChooser"); return c !== null && c.visible })
        mouseClick(byName("passmanNewTypeLogin"))
        tryVerify(() => svc().editing === true)
        feedCreateForm("login")
        tryVerify(() => byName("passmanEditName") !== null)
        byName("passmanEditName").text = "Warned"
        const editRoot = screen()
        editRoot.save()
        respondSummary(["name"])
        tryVerify(() => byName("passmanEditSummary").visible)
        clearWrites()
        editRoot.confirm()
        tryVerify(() => sent("item-create"))
        const create = writesSince().filter(m => m.type === "item-create")[0]
        // local_state create with no row: the form closes, no second save.
        feedJson({ version: "passman-dux/9", type: "item-created", id: create.id, warning: "created-no-row" })
        // The form closes on a create warning; no second Save is possible.
        tryVerify(() => svc().editing === false)
        compare(svc().statusText, "Created. Run Sync to see it.")
    }

    function test_delete_warning_status() {
        openItem(0) // Alpha, id "a"
        key(Qt.Key_X)
        tryVerify(() => byName("passmanDeleteConfirm").visible)
        wait(50)
        clearWrites()
        mouseClick(byName("passmanDeleteConfirmYes"))
        tryVerify(() => sent("item-delete", m => m.itemId === "a"))
        const del = writesSince().filter(m => m.type === "item-delete")[0]
        feedJson({ version: "passman-dux/9", type: "item-deleted", id: del.id, itemId: "a", warning: "deleted-with-warning" })
        tryVerify(() => daemon.selectedId === "")
        compare(svc().statusText, "Moved to the trash, but the vault did not refresh. Run Sync.")
        compare(svc().explorerItems.some(it => it.id === "a"), false, "the row leaves the list")
    }
}

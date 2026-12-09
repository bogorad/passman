import QtQuick
import QtTest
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
        onTriggered: daemon.deliverDetails()
    }

    QtObject {
        id: daemon

        property bool brokerConnected: true
        property bool versionMismatch: false
        property bool vaultLocked: false
        property string pin: "given"
        property string iconState: "green"
        property var prompt: null
        property int promptSeq: 0
        property string promptPhase: "idle"
        property string promptResultText: ""
        property bool promptResultOk: false
        property string noticeText: ""
        property string noticeLevel: "info"
        property var explorerItems: []
        property string explorerHint: ""
        property bool siteEnabled: false
        property bool explorerLoading: false
        property string explorerError: ""
        property string explorerId: "e1"
        property string selectedId: ""
        property var details: null
        property string detailsError: ""
        property string statusText: ""
        property bool statusIsError: false
        property string revealedId: ""
        property string revealedPassword: ""
        property var revealedFields: ({})
        property string totpCode: ""
        property int totpPeriod: 0
        property int totpRemaining: 0
        property string totpItemId: ""
        property string syncId: ""
        property var calls: []
        property int claimedSeq: -1
        property bool editing: false
        property var editorForm: null
        property string editError: ""
        property string editGeneratedHandle: ""
        property string editGeneratedValue: ""
        property string editSaveId: ""
        property var editRestore: null

        signal promptArrived
        signal closeRequested
        signal toggleRequested

        function reset() {
            brokerConnected = true
            versionMismatch = false
            vaultLocked = false
            pin = "given"
            iconState = "green"
            prompt = null
            promptPhase = "idle"
            promptResultText = ""
            promptResultOk = false
            noticeText = ""
            explorerHint = ""
            siteEnabled = false
            explorerError = ""
            explorerLoading = false
            explorerId = "e1"
            selectedId = ""
            details = null
            detailsError = ""
            statusText = ""
            statusIsError = false
            revealedId = ""
            revealedPassword = ""
            revealedFields = ({})
            totpCode = ""
            totpPeriod = 0
            totpRemaining = 0
            totpItemId = ""
            syncId = ""
            calls = []
            claimedSeq = -1
            editing = false
            editorForm = null
            editError = ""
            editGeneratedHandle = ""
            editGeneratedValue = ""
            editSaveId = ""
            editRestore = null
            explorerItems = [
                { id: "a", type: "login", name: "Alpha", user: "ua", folder: "Work", uris: ["https://a.example", "https://a2.example"], hintMatch: true, hasPassword: true, hasTotp: true },
                { id: "b", type: "login", name: "Beta", user: "ub", folder: null, uris: [], hasPassword: true, hasTotp: false },
                { id: "c", type: "note", name: "Gamma note", user: null, folder: null, uris: [], hasPassword: false, hasTotp: false },
                { id: "d", type: "login", name: "Delta", user: "ud", folder: null, uris: ["https://d.example"], hintMatch: false, hasPassword: true, hasTotp: false }
            ]
        }

        function claimOpen(seq) {
            if (claimedSeq === seq)
                return false
            claimedSeq = seq
            return true
        }
        function popupOpened() {}
        function popupClosed() {}
        function openExplorer() {}
        function selectItem(id) {
            details = null
            selectedId = id
            if (id !== "")
                detailsTimer.restart()
        }
        function deliverDetails() {
            if (selectedId === "")
                return
            details = { notes: "note text", fields: [{ index: 0, name: "PIN" }] }
        }
        function setSiteEnabled(v) { siteEnabled = v; calls = calls.concat([["site", v]]) }
        function copyText(text) { calls = calls.concat([["text", text]]) }
        function copyPassword(id) { calls = calls.concat([["copyPassword", id]]) }
        function copyField(id, index) { calls = calls.concat([["copyField", id, index]]) }
        function copyNotes(id) { calls = calls.concat([["copyNotes", id]]) }
        function copyTotp(id) { calls = calls.concat([["copyTotp", id]]) }
        function syncVault() { calls = calls.concat([["sync"]]) }
        function toggleReveal(id) {
            if (revealedId === id) { revealedId = ""; revealedPassword = "" }
            else calls = calls.concat([["reveal", id]])
        }
        function toggleFieldReveal(id, index) { calls = calls.concat([["revealField", id, index]]) }
        function approve(pin) { calls = calls.concat([["approve", pin]]); return true }
        function deny() { calls = calls.concat([["deny"]]) }
        function unlockVault() { calls = calls.concat([["unlock"]]) }
        function lockVault() { calls = calls.concat([["lock"]]) }
        function togglePanel() { calls = calls.concat([["toggle"]]) }
        function dismissNotice() {}
        function startEdit(id) { calls = calls.concat([["startEdit", id]]); editing = true }
        function confirmEdit(changes) { calls = calls.concat([["confirmEdit", changes]]); editSaveId = "s1"; return true }
        function cancelEdit() { calls = calls.concat([["cancelEdit"]]); editing = false; editorForm = null }
        function generatePassword(len) { calls = calls.concat([["generate", len]]) }
        function revealGenerated() { calls = calls.concat([["revealGenerated"]]) }
        function saveEditState(snapshot) { editRestore = snapshot }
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
        tryVerify(() => where() === "row:Username / Email")
        tryVerify(() => daemon.details !== null)
        wait(50)
        tryVerify(() => where() === "row:Username / Email")
    }

    function init() {
        detailsTimer.stop()
        daemon.reset()
        // Wire the stub PluginComponent to this test's popout so its
        // interactionActive and triggerPopout toggle behave like DMS.
        widget.testPopout = popout
        tc.leaked = []
        tc.closes = 0
        tc.escapes = 0
        popout.shouldBeVisible = false
        contentLoader.active = false
        wait(0)
        contentLoader.active = true
        popout.shouldBeVisible = true
        tryVerify(() => where() === "filter")
    }

    // ---- approval --------------------------------------------------------

    function test_approval_enter_and_escape_without_pin() {
        daemon.prompt = { id: "0123456789abcdef0123456789abcdef", item: "X", site: "https://x.example", embeddedIn: null, pinRequired: false, overwrite: false, totp: false, jev: false, otp: false }
        daemon.promptSeq++
        tryVerify(() => widget.view === "approve")
        tryVerify(() => where() === "button:Approve" || where() === "button:Deny")
        wait(600)
        key(Qt.Key_Return)
        tryVerify(() => daemon.calls.some(c => c[0] === "approve"))
        daemon.calls = []
        key(Qt.Key_Escape)
        tryVerify(() => daemon.calls.some(c => c[0] === "deny"))
        compare(tc.escapes, 0, "Escape denies, it does not close")
        daemon.prompt = null
    }

    function test_approval_pin_field_focus_and_digits() {
        daemon.prompt = { id: "0123456789abcdef0123456789abcdef", item: "X", site: "https://x.example", embeddedIn: null, pinRequired: true, overwrite: false, totp: false, jev: false, otp: false }
        daemon.promptSeq++
        tryVerify(() => widget.view === "approve")
        tryVerify(() => where() === "pin")
        key(Qt.Key_1); key(Qt.Key_2); key(Qt.Key_3); key(Qt.Key_4); key(Qt.Key_5); key(Qt.Key_6)
        wait(600)
        key(Qt.Key_Return)
        tryVerify(() => daemon.calls.some(c => c[0] === "approve" && c[1] === "123456"))
        daemon.prompt = null
    }

    function test_prompt_result_display() {
        daemon.prompt = { id: "0123456789abcdef0123456789abcdef", item: "X", site: "https://x.example", embeddedIn: null, pinRequired: false, overwrite: false, totp: false, jev: false, otp: false }
        daemon.promptSeq++
        tryVerify(() => widget.view === "approve")
        daemon.promptPhase = "checking"
        tryVerify(() => byName("passmanChecking") && byName("passmanChecking").visible)
        daemon.promptPhase = "result"
        daemon.promptResultText = "Wrong PIN."
        daemon.promptResultOk = false
        tryVerify(() => byName("passmanResult").visible)
        compare(byName("passmanResult").text, "Wrong PIN.")
        daemon.prompt = null
        daemon.promptPhase = "idle"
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
        daemon.calls = []
        key(Qt.Key_Return)
        tryVerify(() => daemon.calls.some(c => c[0] === "copyPassword" && c[1] === "a"))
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
        tryVerify(() => daemon.selectedId === "c")
        daemon.selectedId = ""
    }

    function test_explorer_ctrl_c_and_ctrl_u() {
        key(Qt.Key_Down)
        key(Qt.Key_C, Qt.ControlModifier)
        tryVerify(() => daemon.calls.some(c => c[0] === "copyPassword" && c[1] === "a"))
        key(Qt.Key_U, Qt.ControlModifier)
        tryVerify(() => daemon.calls.some(c => c[0] === "text" && c[1] === "ua"))
    }

    function test_explorer_list_shortcuts() {
        // Down enters the list at Alpha (a): y/u/m all act on it.
        key(Qt.Key_Down)
        daemon.calls = []
        key(Qt.Key_Y)
        tryVerify(() => daemon.calls.some(c => c[0] === "copyPassword" && c[1] === "a"))
        key(Qt.Key_U)
        tryVerify(() => daemon.calls.some(c => c[0] === "text" && c[1] === "ua"))
        key(Qt.Key_M)
        tryVerify(() => daemon.calls.some(c => c[0] === "copyTotp" && c[1] === "a"))
        // Lock and sync need Alt from the list.
        key(Qt.Key_L, Qt.AltModifier)
        tryVerify(() => daemon.calls.some(c => c[0] === "lock"))
        key(Qt.Key_R, Qt.AltModifier)
        tryVerify(() => daemon.calls.some(c => c[0] === "sync"))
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
        daemon.calls = []
        // Plain l is text: it goes to the search box, not the Lock action.
        key(Qt.Key_L)
        tryVerify(() => where() === "filter")
        compare(daemon.calls.some(c => c[0] === "lock"), false)
        // From the search box a plain r is text too.
        key(Qt.Key_R)
        compare(daemon.calls.some(c => c[0] === "sync"), false)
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
        daemon.explorerHint = "https://a.example"
        daemon.siteEnabled = true
        tryVerify(() => screen().filtered.length === 1)
        compare(screen().filtered[0].id, "a")
        tryVerify(() => byName("passmanSiteChip") !== null && byName("passmanSiteChip").visible)
        // Empty search: Backspace removes the chip.
        key(Qt.Key_Backspace)
        tryVerify(() => daemon.calls.some(c => c[0] === "site" && c[1] === false))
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
        tryVerify(() => daemon.calls.some(c => c[0] === "copyField" && c[1] === "a" && c[2] === 0))
        // Back to Password: Enter copies through the broker, V reveals.
        for (let i = 0; i < 6; i++)
            key(Qt.Key_Up)
        compare(where(), "row:Password")
        key(Qt.Key_Return)
        tryVerify(() => daemon.calls.some(c => c[0] === "copyPassword" && c[1] === "a"))
        key(Qt.Key_V)
        tryVerify(() => daemon.calls.some(c => c[0] === "reveal" && c[1] === "a"))
        // Username row is a plain local copy.
        for (let i = 0; i < 1; i++)
            key(Qt.Key_Up)
        compare(where(), "row:Username / Email")
        key(Qt.Key_Return)
        tryVerify(() => daemon.calls.some(c => c[0] === "text"))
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
        daemon.calls = []
        // y and p copy the password from anywhere on the detail screen.
        key(Qt.Key_Y)
        tryVerify(() => daemon.calls.some(c => c[0] === "copyPassword" && c[1] === "a"))
        daemon.calls = []
        key(Qt.Key_U)
        tryVerify(() => daemon.calls.some(c => c[0] === "text" && c[1] === "ua"))
        daemon.calls = []
        key(Qt.Key_M)
        tryVerify(() => daemon.calls.some(c => c[0] === "copyTotp" && c[1] === "a"))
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
        daemon.totpCode = "123456"
        daemon.totpPeriod = 30
        daemon.totpRemaining = 18
        daemon.totpItemId = "a"
        openItem(0)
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
        daemon.vaultLocked = true
        daemon.pin = "needed"
        popout.shouldBeVisible = true
        tryVerify(() => widget.view === "status")
        tryVerify(() => screen() && screen().reason === "locked")
        tryVerify(() => where() === "button:Unlock Vault")
        key(Qt.Key_Return)
        tryVerify(() => daemon.calls.some(c => c[0] === "unlock"))
        key(Qt.Key_Escape)
        compare(tc.closes, 1)
    }

    function test_version_mismatch_status_text() {
        daemon.versionMismatch = true
        tryVerify(() => widget.view === "status")
        tryVerify(() => screen() && screen().reason === "version-mismatch")
        compare(byName("passmanStatusText").text, "Passman broker version does not match this plugin.")
    }

    // B4: the explorer shows the copy result and the errors.
    function test_explorer_shows_copy_status() {
        compare(widget.view, "explorer")
        daemon.statusText = "Copied."
        daemon.statusIsError = false
        tryVerify(() => byName("passmanStatus") !== null && byName("passmanStatus").visible)
        compare(byName("passmanStatus").text, "Copied.")
        compare(screen().statusIsError, false)
        daemon.statusText = "No password in the vault"
        daemon.statusIsError = true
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
        daemon.prompt = { id: "0123456789abcdef0123456789abcdef", item: "X", site: "https://x.example", embeddedIn: null, pinRequired: true, overwrite: false, totp: false, jev: false, otp: false }
        daemon.promptSeq++
        tryVerify(() => widget.view === "approve")
        tryVerify(() => widget.popoutHeight > 0)
        daemon.promptPhase = "result"
        daemon.promptResultText = "Approved"
        daemon.promptResultOk = true
        tryVerify(() => byName("passmanResult") !== null && byName("passmanResult").visible)
        const line = byName("passmanResult")
        const bottom = line.mapToItem(null, 0, line.height).y
        verify(bottom <= widget.popoutHeight, "result bottom " + bottom + " within " + widget.popoutHeight)
        compare(widget.popoutHeight, Math.min(pop.implicitHeight + pad, Math.round(720 * 1.0)))
        daemon.prompt = null
        daemon.promptPhase = "idle"
    }

    // (1) A prompt that arrives while the popout is open must not toggle it
    // closed (DMS closes on a repeated trigger, which would deny the prompt).
    function test_prompt_while_open_does_not_close_popout() {
        compare(widget.view, "explorer")
        compare(popout.shouldBeVisible, true)
        daemon.calls = []
        daemon.prompt = { id: "0123456789abcdef0123456789abcdef", item: "X", site: "https://x.example", embeddedIn: null, pinRequired: false, overwrite: false, totp: false, jev: false, otp: false }
        daemon.promptSeq++
        daemon.promptArrived()
        tryVerify(() => widget.view === "approve")
        compare(popout.shouldBeVisible, true, "the open popout must stay open")
        compare(tc.closes, 0, "no close is requested")
        compare(daemon.calls.some(c => c[0] === "deny"), false, "no false denial")
        daemon.prompt = null
        daemon.promptPhase = "idle"
    }

    // (3) Enter/Return is ignored for 500 ms after the prompt appears; a mouse
    // click on Approve is allowed at once.
    function test_approval_enter_guard_and_pointer() {
        daemon.calls = []
        daemon.prompt = { id: "0123456789abcdef0123456789abcdef", item: "X", site: "https://x.example", embeddedIn: null, pinRequired: false, overwrite: false, totp: false, jev: false, otp: false }
        daemon.promptSeq++
        tryVerify(() => widget.view === "approve")
        tryVerify(() => where() === "button:Approve")
        // Control the guard clock so the test does not race the loader.
        const screenItem = screen()
        screenItem.promptShownAt = Date.now()
        compare(screenItem.enterReady(), false, "guard is active")
        key(Qt.Key_Return)
        compare(daemon.calls.some(c => c[0] === "approve"), false, "Enter is ignored inside the guard")
        screenItem.promptShownAt = Date.now() - 600
        key(Qt.Key_Return)
        tryVerify(() => daemon.calls.some(c => c[0] === "approve"))

        daemon.calls = []
        daemon.prompt = { id: "fedcba9876543210fedcba9876543210", item: "Y", site: "https://y.example", embeddedIn: null, pinRequired: false, overwrite: false, totp: false, jev: false, otp: false }
        daemon.promptSeq++
        tryVerify(() => where() === "button:Approve")
        screen().promptShownAt = Date.now()
        mouseClick(byName("passmanApprove"))
        tryVerify(() => daemon.calls.some(c => c[0] === "approve"))
        daemon.prompt = null
        daemon.promptPhase = "idle"
    }

    // P2: the panel height must include the popout padding and follow both the
    // approval result and the notice strip as they appear and disappear.
    // The notice is an overlay: it appears 10px above the bottom without
    // changing the panel height, and the result line stays inside.
    function test_notice_overlay_and_result_height() {
        const pad = PopoutMetrics.contentPadding * 2
        daemon.prompt = { id: "0123456789abcdef0123456789abcdef", item: "X", site: "https://x.example", embeddedIn: null, pinRequired: true, overwrite: false, totp: false, jev: false, otp: false }
        daemon.promptSeq++
        tryVerify(() => widget.view === "approve")
        daemon.promptPhase = "result"
        daemon.promptResultText = "Approved"
        daemon.promptResultOk = true
        tryVerify(() => byName("passmanResult") !== null && byName("passmanResult").visible)
        const before = pop.implicitHeight

        daemon.noticeText = "Filled: X"
        daemon.noticeLevel = "info"
        tryVerify(() => byName("passmanNotice") !== null && byName("passmanNotice").visible)
        compare(pop.implicitHeight, before, "the overlay does not change the content height")
        const line = byName("passmanResult")
        const bottom = line.mapToItem(null, 0, line.height).y
        verify(bottom <= widget.popoutHeight, "result bottom " + bottom + " within " + widget.popoutHeight)
        verify(widget.popoutHeight >= before + pad)

        daemon.noticeText = ""
        tryVerify(() => byName("passmanNotice") === null || !byName("passmanNotice").visible)
        daemon.prompt = null
        daemon.promptPhase = "idle"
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
        item.destroy()
    }
    // The header lock icon is shown while connected and unlocked, and its
    // click runs the same Lock action as Ctrl+L.
    function test_lock_button_calls_lock() {
        daemon.calls = []
        tryVerify(() => byName("passmanLock") !== null && byName("passmanLock").visible)
        mouseClick(byName("passmanLock"))
        tryVerify(() => daemon.calls.some(c => c[0] === "lock"))

        // A locked vault hides the button.
        daemon.vaultLocked = true
        tryVerify(() => !byName("passmanLock").visible)
        daemon.vaultLocked = false
    }

    // Ctrl+L while the panel is open runs the Lock action, even from the
    // search field, which leaves Ctrl+L to the plugin.
    function test_ctrl_l_calls_lock() {
        daemon.calls = []
        key(Qt.Key_L, Qt.ControlModifier)
        tryVerify(() => daemon.calls.some(c => c[0] === "lock"))
    }

    // ---- edit form -------------------------------------------------------

    function editFormRecord() {
        return { itemId: "a", revisionDate: "r1", itemType: "login", name: "Alpha", username: "ua",
                 uris: [{ uri: "https://a.example", match: null }], notes: null, folderId: null,
                 folders: [{ id: "f1", name: "Work" }],
                 fields: [{ index: 0, name: "PIN", type: "hidden", hasValue: true }], hasPassword: true }
    }

    function openEdit() {
        daemon.editorForm = editFormRecord()
        daemon.editing = true
        tryVerify(() => byName("passmanEditName") !== null)
    }

    function test_edit_form_dirty_guard_summary_and_generate() {
        openEdit()
        // Generate goes to the daemon and the value stays masked.
        mouseClick(byName("passmanEditGenerate"))
        verify(daemon.calls.some(c => c[0] === "generate" && c[1] === 20))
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
        tryVerify(() => byName("passmanEditSummary").visible)
        editRoot.confirm()
        const calls = daemon.calls.filter(c => c[0] === "confirmEdit")
        compare(calls.length, 1)
        compare(calls[0][1].name, "Renamed")
        daemon.editing = false
        daemon.editorForm = null
    }

    function test_edit_summary_lists_changes() {
        openEdit()
        const editRoot = screen()
        byName("passmanEditName").text = "Renamed"
        editRoot.save()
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
        daemon.editing = false
        daemon.editorForm = null
    }

    // Fix 2: Generate keeps the password as {handle} in the changes and the
    // show button asks the service to reveal it while it is still empty.
    function test_edit_generate_handle_in_changes() {
        openEdit()
        mouseClick(byName("passmanEditGenerate"))
        verify(daemon.calls.some(c => c[0] === "generate" && c[1] === 20))
        daemon.editGeneratedHandle = "0123456789abcdef0123456789abcdef"
        tryVerify(() => screen().passwordHandled === true)
        // The value is still empty, so the show button asks for a reveal.
        mouseClick(byName("passmanEditShow"))
        verify(daemon.calls.some(c => c[0] === "revealGenerated"))
        const editRoot = screen()
        editRoot.save()
        tryVerify(() => byName("passmanEditSummary").visible)
        editRoot.confirm()
        const calls = daemon.calls.filter(c => c[0] === "confirmEdit")
        compare(calls.length, 1)
        compare(calls[0][1].password.handle, "0123456789abcdef0123456789abcdef")
        daemon.editing = false
        daemon.editorForm = null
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
        daemon.editing = false
        daemon.editorForm = null
    }

    // Fix 5: the field-type button cycles and a hidden field masks its value.
    function test_edit_field_type_cycle_masks_hidden() {
        daemon.editorForm = { itemId: "a", revisionDate: "r1", itemType: "login", name: "Alpha", username: "ua",
            uris: [], notes: null, folderId: null, folders: [],
            fields: [{ index: 0, name: "Code", type: "text", value: "abc", hasValue: true }], hasPassword: true }
        daemon.editing = true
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
        daemon.editing = false
        daemon.editorForm = null
    }

    // Fix 6: renaming a kept (hidden) field sends {keep, name}, not a value.
    function test_edit_hidden_rename_in_changes() {
        openEdit()
        const editRoot = screen()
        editRoot.setField(0, "name", "PIN2")
        tryVerify(() => byName("passmanEditSave").enabled)
        editRoot.save()
        tryVerify(() => byName("passmanEditSummary").visible)
        editRoot.confirm()
        const calls = daemon.calls.filter(c => c[0] === "confirmEdit")
        compare(calls.length, 1)
        const fields = calls[0][1].fields
        verify(fields !== undefined)
        compare(fields[0].keep, 0)
        compare(fields[0].name, "PIN2")
        verify(fields[0].value === undefined, "a kept field sends no value")
        daemon.editing = false
        daemon.editorForm = null
    }

    // Fix 8: a wrong PIN brings back the form with the typed edits.
    function test_edit_form_survives_wrong_pin() {
        openEdit()
        const editRoot = screen()
        byName("passmanEditName").text = "Renamed"
        editRoot.save()
        tryVerify(() => byName("passmanEditSummary").visible)
        editRoot.confirm()
        tryVerify(() => daemon.editRestore !== null)
        // The broker sends the edit prompt; the approval screen replaces the
        // form.
        daemon.prompt = { id: "0123456789abcdef0123456789abcdef", item: "Alpha", site: "", embeddedIn: null,
            pinRequired: true, overwrite: false, totp: false, jev: false, otp: false, kind: "edit", changes: ["name"] }
        daemon.promptSeq++
        tryVerify(() => widget.view === "approve")
        // A wrong PIN ends the prompt; the form comes back with the edits.
        daemon.prompt = null
        daemon.promptPhase = "idle"
        daemon.editSaveId = ""
        daemon.editError = "Wrong PIN."
        tryVerify(() => widget.view === "edit")
        tryVerify(() => byName("passmanEditName") !== null)
        compare(byName("passmanEditName").text, "Renamed")
        daemon.editing = false
        daemon.editorForm = null
        daemon.editError = ""
    }

    // Fix 13: after an error the Confirm button is enabled again.
    function test_edit_confirm_reenabled_after_error() {
        openEdit()
        const editRoot = screen()
        byName("passmanEditName").text = "Renamed"
        editRoot.save()
        tryVerify(() => byName("passmanEditConfirm").enabled)
        daemon.editSaveId = "s1"
        tryVerify(() => !byName("passmanEditConfirm").enabled)
        daemon.editSaveId = ""
        daemon.editError = "The server refused this edit."
        tryVerify(() => byName("passmanEditConfirm").enabled)
        daemon.editing = false
        daemon.editorForm = null
        daemon.editError = ""
    }

    // Fix 15: Save is disabled until there is a real change.
    function test_edit_save_disabled_when_clean() {
        openEdit()
        compare(byName("passmanEditSave").enabled, false)
        byName("passmanEditName").text = "Renamed"
        tryVerify(() => byName("passmanEditSave").enabled)
        daemon.editing = false
        daemon.editorForm = null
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
        tryVerify(() => byName("passmanEditSummary").visible)
        editRoot.confirm()
        compare(editRoot.localError, "Too large to save.")
        verify(byName("passmanEditError").visible)
        compare(daemon.calls.filter(c => c[0] === "confirmEdit").length, 0)
        daemon.editing = false
        daemon.editorForm = null
    }
}

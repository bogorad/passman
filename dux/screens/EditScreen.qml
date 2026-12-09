// Derived from coldi1337/dms-bitwarden-cli@fae8cc8 Panel.qml edit view, CustomFieldsEditor.qml, FormPickerRow.qml, LineField.qml and SecretField.qml (MIT). See dux/THIRD-PARTY-NOTICES.md.
// The edit form: NAME, USERNAME, PASSWORD, WEBSITES, FOLDER, NOTES and CUSTOM
// FIELDS in the original look. Save shows a summary, Confirm asks the broker to
// save (the broker then asks for approval). Escape or Cancel on a changed form
// asks before discarding, and Escape first closes an open picker.
pragma ComponentBehavior: Bound

import QtQuick
import qs.Common
import qs.DCommon.Widgets
import "../PassmanProtocol.js" as Logic
import "../components/kit"

FocusScope {
    id: root

    // The parsed edit-form message from the broker.
    property var form: null
    property string editError: ""
    property string generatedHandle: ""
    property string generatedValue: ""
    // The broker-built change labels for the pending save and whether they are
    // still in flight. The summary the user confirms is exactly what the
    // broker will approve.
    property var summaryLabels: []
    property bool summaryWaiting: false
    property bool saving: false

    signal summaryRequested(var changes)
    signal saveRequested(var changes)
    signal cancelRequested()
    signal generateRequested(int length)
    signal revealGeneratedRequested()
    // The live form state, handed to the service so it survives the approval
    // screen (a conflict, a wrong PIN or a deny must not lose the edits).
    signal stateSaved(var snapshot)

    property string phase: "form" // form | summary
    property bool showPassword: false
    property bool showGenerated: false
    property bool showTotp: false
    property int pickerOpen: 0
    property bool discardAsk: false
    property int rev: 0 // bumped on every change so `dirty` recomputes
    property var summaryChanges: ({})

    property var urisModel: []
    property var fieldsModel: []
    // The parsed form's original URIs and fields by their broker index.
    property var origUrisByIdx: ({})
    property var origFieldsByIdx: ({})
    property string selectedFolderId: ""
    property bool passwordHandled: false // true when Generate gave a handle
    // A form state restored from the service after the approval screen.
    property var restore: null
    // A local, client-side error (for example a save over the line limit).
    property string localError: ""
    property bool nameTouched: false
    property bool userTouched: false
    property bool notesTouched: false
    // The new TOTP secret typed in this form, and whether Clear was pressed.
    // The broker never sends the saved secret back, only hasTotp.
    property string totpSecret: ""
    property bool totpClear: false

    readonly property bool isLogin: root.form !== null && root.form.itemType === "login"
    readonly property bool creating: root.form !== null && root.form.itemId === ""
    readonly property var orig: root.form === null ? ({}) : root.form

    function focusInitial() {
        nameField.forceActiveFocus();
    }

    onFormChanged: root.reset()
    Component.onCompleted: root.reset()

    // A generated password arrives as a handle (no value yet): mark it as the
    // new password so a save sends {handle}.
    onGeneratedHandleChanged: {
        if (root.generatedHandle !== "")
            root.passwordHandled = true;
    }

    // The restore snapshot only applies to this item's form.
    function useRestore() {
        const r = root.restore;
        return r !== null && root.form !== null && r.itemId === root.form.itemId && Array.isArray(r.uris) && Array.isArray(r.fields);
    }

    function reset() {
        root.phase = "form";
        root.discardAsk = false;
        root.showPassword = false;
        root.showGenerated = false;
        root.showTotp = false;
        root.passwordHandled = false;
        root.localError = "";
        root.nameTouched = false;
        root.userTouched = false;
        root.notesTouched = false;
        root.totpSecret = "";
        root.totpClear = false;
        root.summaryChanges = ({});
        if (root.form === null) {
            root.urisModel = [];
            root.fieldsModel = [];
            root.origUrisByIdx = ({});
            root.origFieldsByIdx = ({});
            root.selectedFolderId = "";
            return;
        }
        let byU = {};
        for (let i = 0; i < root.form.uris.length; i++)
            byU[root.entryIndex(root.form.uris[i], i)] = root.form.uris[i];
        root.origUrisByIdx = byU;
        let byF = {};
        for (let j = 0; j < root.form.fields.length; j++)
            byF[root.entryIndex(root.form.fields[j], j)] = root.form.fields[j];
        root.origFieldsByIdx = byF;
        if (root.useRestore()) {
            const r = root.restore;
            let ru = [];
            for (let a = 0; a < r.uris.length; a++)
                ru.push({ uri: r.uris[a].uri, match: r.uris[a].match ?? null, index: r.uris[a].index ?? null, readOnly: r.uris[a].readOnly === true });
            root.urisModel = ru;
            let rf = [];
            for (let b = 0; b < r.fields.length; b++) {
                const s = r.fields[b];
                rf.push({ index: s.index ?? -1, name: s.name ?? "", type: s.type, value: s.value ?? "", hasValue: s.hasValue === true,
                    keep: s.keep === true, readOnly: s.readOnly === true, fixedType: s.fixedType === true });
            }
            root.fieldsModel = rf;
            root.selectedFolderId = r.folderId ?? "";
            root.passwordHandled = r.passwordHandled === true;
            root.totpSecret = typeof r.totpSecret === "string" ? r.totpSecret : "";
            root.totpClear = r.totpClear === true;
            root.rev++;
            return;
        }
        let uris = [];
        for (let k = 0; k < root.form.uris.length; k++) {
            const u = root.form.uris[k];
            uris.push({ uri: u.uri, match: u.match ?? null, index: root.entryIndex(u, k), readOnly: u.readOnly === true });
        }
        root.urisModel = uris;
        let fields = [];
        for (let n = 0; n < root.form.fields.length; n++) {
            const f = root.form.fields[n];
            fields.push({ index: root.entryIndex(f, n), name: f.name ?? "", type: f.type, value: f.value ?? "", hasValue: f.hasValue,
                keep: f.type === "hidden" || f.readOnly === true, readOnly: f.readOnly === true, fixedType: f.fixedType === true });
        }
        root.fieldsModel = fields;
        root.selectedFolderId = root.form.folderId ?? "";
        root.rev++;
    }

    function touch() { root.rev++; }

    function fieldTypeLabel(i) {
        const m = root.fieldsModel[i];
        if (!m)
            return "Text";
        return m.type === "hidden" ? "Hidden" : m.type === "boolean" ? "Boolean" : "Text";
    }

    function origUri(idx) { return root.origUrisByIdx[idx] ?? null; }
    function origField(idx) { return root.origFieldsByIdx[idx] ?? null; }
    function entryIndex(e, pos) {
        return (e.index === undefined || e.index === null) ? pos : e.index;
    }

    // The initial text for a field: the restore snapshot if it applies, else the
    // stored form value.
    function initText(key, fallback) {
        const r = root.restore;
        if (r !== null && root.form !== null && r.itemId === root.form.itemId && typeof r[key] === "string")
            return r[key];
        return fallback;
    }

    function isNew(m) { return m.index === null || m.index === undefined || m.index < 0; }

    // A field's value or type differs from the stored one. A hidden field keeps
    // its stored value until the user types one (keep becomes false).
    function fieldValueTypeChanged(m) {
        if (m.readOnly)
            return false;
        if (root.isNew(m))
            return true;
        const o = root.origField(m.index);
        if (o === null)
            return true;
        if (m.type !== o.type)
            return true;
        if (m.type === "hidden")
            return m.keep === false;
        return m.value !== (o.value ?? "");
    }
    function fieldNameChanged(m) {
        if (m.readOnly || root.isNew(m))
            return false;
        const o = root.origField(m.index);
        return o !== null && m.name !== (o.name ?? "");
    }

    function urisChanged() {
        const f = root.form;
        let existing = 0, added = 0;
        for (let i = 0; i < root.urisModel.length; i++) {
            const m = root.urisModel[i];
            if (root.isNew(m)) {
                if ((m.uri ?? "") !== "")
                    added++;
                continue;
            }
            existing++;
            if (m.readOnly)
                continue;
            const o = root.origUri(m.index);
            if (o === null)
                return true;
            if (m.uri !== o.uri || (m.match ?? null) !== (o.match ?? null))
                return true;
        }
        if (added > 0)
            return true;
        return existing !== f.uris.length;
    }

    function fieldsChanged() {
        const f = root.form;
        let existing = 0, added = 0;
        for (let i = 0; i < root.fieldsModel.length; i++) {
            const m = root.fieldsModel[i];
            if (root.isNew(m)) {
                if (m.name !== "" || m.value !== "")
                    added++;
                continue;
            }
            existing++;
            if (root.fieldValueTypeChanged(m) || root.fieldNameChanged(m))
                return true;
        }
        if (added > 0)
            return true;
        return existing !== f.fields.length;
    }

    function dirty() {
        // Read root.rev so the property tracker recomputes on every change.
        const _rev = root.rev;
        if (_rev < 0)
            return false;
        return Object.keys(root.buildChanges()).length > 0;
    }

    function addUri() {
        let m = root.urisModel.slice();
        m.push({ uri: "", match: null, index: null, readOnly: false });
        root.urisModel = m;
        root.touch();
    }
    function removeUri(i) {
        let m = root.urisModel.slice();
        m.splice(i, 1);
        root.urisModel = m;
        root.touch();
    }
    function setUri(i, value) {
        // Mutate in place so typing does not recreate the delegate (and lose
        // focus); the Bindings above still read the current object.
        root.urisModel[i].uri = value;
        root.touch();
    }
    function setMatch(i, value) {
        let m = root.urisModel.slice();
        m[i] = { uri: m[i].uri, match: value, index: m[i].index, readOnly: m[i].readOnly };
        root.urisModel = m;
        root.touch();
    }

    function addField() {
        let m = root.fieldsModel.slice();
        m.push({ index: -1, name: "", type: "text", value: "", hasValue: false, keep: false, readOnly: false, fixedType: false });
        root.fieldsModel = m;
        root.touch();
    }
    function removeField(i) {
        let m = root.fieldsModel.slice();
        m.splice(i, 1);
        root.fieldsModel = m;
        root.touch();
    }
    function setField(i, key, value) {
        const e = root.fieldsModel[i];
        e[key] = value;
        if (key === "value")
            e.keep = false;
        root.touch();
    }
    function cycleFieldType(i) {
        if (root.fieldsModel[i].readOnly || root.fieldsModel[i].fixedType)
            return;
        const order = ["text", "hidden", "boolean"];
        let t = order[(order.indexOf(root.fieldsModel[i].type) + 1) % order.length];
        let m = root.fieldsModel.slice();
        const e = m[i];
        // Keep the current value so a text field switched to hidden stays a
        // secret; the hidden echo masks it.
        m[i] = { index: e.index, name: e.name, type: t, value: e.value, hasValue: e.hasValue,
            keep: false, readOnly: e.readOnly, fixedType: e.fixedType };
        root.fieldsModel = m;
        root.touch();
    }

    function buildChanges() {
        const f = root.form;
        let ch = {};
        if (f === null)
            return ch;
        if (nameField.text !== (f.name ?? ""))
            ch.name = nameField.text;
        if (root.isLogin && userField.text !== (f.username ?? ""))
            ch.username = userField.text;
        if (root.isLogin) {
            if (root.passwordHandled)
                ch.password = { handle: root.generatedHandle };
            else if (passField.text !== "")
                ch.password = { value: passField.text };
            if (root.totpClear)
                ch.totp = { clear: true };
            else if (root.totpSecret !== "")
                ch.totp = { value: root.totpSecret };
        }
        if (notesEdit.text !== (f.notes ?? ""))
            ch.notes = notesEdit.text;
        if (root.selectedFolderId !== (f.folderId ?? ""))
            ch.folderId = root.selectedFolderId === "" ? null : root.selectedFolderId;
        if (root.urisChanged()) {
            ch.uris = [];
            for (let i = 0; i < root.urisModel.length; i++) {
                const m = root.urisModel[i];
                if (root.isNew(m)) {
                    if ((m.uri ?? "") === "")
                        continue; // drop an empty new URI
                    ch.uris.push({ uri: m.uri, match: m.match ?? null });
                } else if (m.readOnly) {
                    ch.uris.push({ keep: m.index }); // an unshowable URI, kept
                } else {
                    ch.uris.push({ index: m.index, uri: m.uri, match: m.match ?? null });
                }
            }
        }
        if (root.fieldsChanged()) {
            ch.fields = [];
            for (let j = 0; j < root.fieldsModel.length; j++) {
                const m = root.fieldsModel[j];
                if (root.isNew(m)) {
                    if (m.name === "" && m.value === "")
                        continue; // drop an empty new field
                    ch.fields.push({ name: m.name, type: m.type, value: m.value });
                } else if (m.readOnly) {
                    ch.fields.push({ keep: m.index });
                } else if (root.fieldValueTypeChanged(m)) {
                    ch.fields.push({ name: m.name, type: m.type, value: m.value });
                } else if (root.fieldNameChanged(m)) {
                    ch.fields.push({ keep: m.index, name: m.name });
                } else {
                    ch.fields.push({ keep: m.index });
                }
            }
        }
        return ch;
    }

    function describe(changes) {
        let out = [];
        if (changes.name !== undefined)
            out.push("name");
        if (changes.username !== undefined)
            out.push("username");
        if (changes.password !== undefined)
            out.push("password");
        if (changes.uris !== undefined)
            out.push("URIs");
        if (changes.folderId !== undefined)
            out.push("folder");
        if (changes.notes !== undefined)
            out.push("notes");
        if (changes.fields !== undefined)
            out.push("custom fields");
        if (changes.totp !== undefined)
            out.push("TOTP secret");
        if (out.length === 0)
            out.push("nothing");
        return out;
    }

    // The TOTP label. The broker never sends the saved secret, so this reads
    // Set/Not set from hasTotp, and shows a pending new secret or clear.
    function totpStatus() {
        if (root.totpClear)
            return "Not set";
        if (root.totpSecret !== "")
            return "Set (new)";
        return root.form !== null && root.form.hasTotp === true ? "Set" : "Not set";
    }

    function setTotp(value) {
        root.totpSecret = value;
        if (value !== "")
            root.totpClear = false;
        root.touch();
    }

    function clearTotp() {
        root.totpSecret = "";
        root.totpClear = true;
        root.touch();
    }

    // Save: ask the broker for the change labels, then show the summary. The
    // labels come from the broker so the confirmed list matches the approval.
    function save() {
        if (root.form === null)
            return;
        root.summaryChanges = root.buildChanges();
        root.phase = "summary";
        root.summaryRequested(root.summaryChanges);
    }

    // The label list the summary shows: the broker labels once they arrive,
    // else a local fallback while offline.
    function summaryList() {
        if (root.summaryWaiting)
            return [];
        if (root.summaryLabels !== null && root.summaryLabels !== undefined && root.summaryLabels.length > 0)
            return root.summaryLabels;
        return root.describe(root.summaryChanges);
    }

    // The live form state, so the service can restore it after the approval
    // screen (the approval must not lose the typed edits).
    function capture() {
        if (root.form === null)
            return null;
        let us = [];
        for (let i = 0; i < root.urisModel.length; i++) {
            const m = root.urisModel[i];
            us.push({ uri: m.uri, match: m.match ?? null, index: m.index ?? null, readOnly: m.readOnly === true });
        }
        let fs = [];
        for (let j = 0; j < root.fieldsModel.length; j++) {
            const m = root.fieldsModel[j];
            fs.push({ index: m.index ?? -1, name: m.name, type: m.type, value: m.value, hasValue: m.hasValue === true,
                keep: m.keep === true, readOnly: m.readOnly === true, fixedType: m.fixedType === true });
        }
        return { itemId: root.form.itemId, name: nameField.text,
            username: root.isLogin ? userField.text : "", passwordHandled: root.passwordHandled,
            notes: notesEdit.text, folderId: root.selectedFolderId, uris: us, fields: fs,
            totpSecret: root.totpSecret, totpClear: root.totpClear };
    }

    // The UTF-8 size of a string, to check the save line against the Dux limit.
    function jsonBytes(str) {
        let n = 0;
        for (let i = 0; i < str.length; i++) {
            const c = str.charCodeAt(i);
            if (c < 0x80)
                n += 1;
            else if (c < 0x800)
                n += 2;
            else if (c >= 0xD800 && c <= 0xDBFF) {
                n += 4;
                i++;
            } else
                n += 3;
        }
        return n;
    }

    function confirm() {
        if (root.form === null)
            return;
        let size = 0;
        try { size = root.jsonBytes(JSON.stringify(root.summaryChanges ?? {})); } catch (e) { size = 0; }
        if (size > 256 * 1024 - 2048) {
            root.localError = "Too large to save.";
            return;
        }
        root.localError = "";
        root.stateSaved(root.capture());
        root.saveRequested(root.summaryChanges);
    }

    // Escape or Cancel. Close a picker first; then, if the form changed, ask.
    function back() {
        if (root.pickerOpen > 0) {
            root.pickerOpen = 0;
            return;
        }
        if (root.phase === "summary") {
            root.phase = "form";
            return;
        }
        if (root.dirty()) {
            root.discardAsk = true;
            return;
        }
        root.cancelRequested();
    }

    function discard() {
        root.discardAsk = false;
        root.cancelRequested();
    }

    function keepEditing() {
        root.discardAsk = false;
    }

    Keys.onPressed: event => {
        if (event.key === Qt.Key_Escape) {
            root.back();
            event.accepted = true;
        }
    }

    implicitHeight: column.implicitHeight + Style.space(12)

    Column {
        id: column
        anchors.left: parent.left
        anchors.right: parent.right
        anchors.top: parent.top
        anchors.margins: Style.space(10)
        spacing: Style.space(6)

        Row {
            width: parent.width
            spacing: Style.space(8)

            Button {
                objectName: "passmanEditBack"
                text: "Cancel"
                iconText: "\u{F004D}"
                fontFamily: "Symbols Nerd Font"
                fontSize: Style.font.caption
                iconSize: Style.space(14)
                horizontalPadding: Style.space(12)
                verticalPadding: Style.space(6)
                background: "transparent"
                onClicked: root.back()
            }

            Text {
                objectName: "passmanEditTitle"
                anchors.verticalCenter: parent.verticalCenter
                textFormat: Text.PlainText
                text: root.creating ? "New item" : "Edit item"
                color: Theme.surfaceText
                font.family: Style.font.family
                font.pixelSize: Style.font.body
                font.bold: true
            }
        }

        PanelSeparator {}

        PanelSectionHeader { text: "NAME"; visible: root.phase === "form" }
        LineBox {
            visible: root.phase === "form"
            DTextField { id: nameField; objectName: "passmanEditName"; anchors.left: parent.left; anchors.right: parent.right; anchors.verticalCenter: parent.verticalCenter; anchors.leftMargin: Style.space(8); anchors.rightMargin: Style.space(8); height: implicitHeight; text: root.initText("name", root.form ? (root.form.name ?? "") : ""); onTextEdited: root.touch() }
        }

        PanelSectionHeader { text: "USERNAME"; visible: root.phase === "form" && root.isLogin }
        LineBox {
            visible: root.phase === "form" && root.isLogin
            DTextField { id: userField; objectName: "passmanEditUser"; anchors.left: parent.left; anchors.right: parent.right; anchors.verticalCenter: parent.verticalCenter; anchors.leftMargin: Style.space(8); anchors.rightMargin: Style.space(8); height: implicitHeight; text: root.initText("username", root.form && root.form.username !== null ? root.form.username : ""); onTextEdited: root.touch() }
        }

        PanelSectionHeader { text: "PASSWORD"; visible: root.phase === "form" && root.isLogin }
        LineBox {
            visible: root.phase === "form" && root.isLogin
            Row {
                anchors.fill: parent
                anchors.leftMargin: Style.space(8)
                anchors.rightMargin: Style.space(8)
                spacing: Style.space(6)
                DTextField {
                    id: passField
                    objectName: "passmanEditPassword"
                    width: parent.width - genButton.width - showButton.width - Style.space(12)
                    anchors.verticalCenter: parent.verticalCenter
                    placeholderText: root.form && root.form.hasPassword ? "Unchanged" : "Password"
                    echoMode: (root.showPassword || root.showGenerated) ? TextInput.Normal : TextInput.Password
                    // After Generate the value is a handle with no revealed text
                    // yet: show a masked placeholder so the row reads as changed
                    // instead of the "Unchanged" placeholder.
                    text: !root.passwordHandled ? ""
                        : (root.showGenerated ? root.generatedValue
                           : (root.generatedValue !== "" ? root.generatedValue : "\u2022\u2022\u2022\u2022\u2022\u2022\u2022\u2022"))
                }
                Button {
                    id: showButton
                    objectName: "passmanEditShow"
                    anchors.verticalCenter: parent.verticalCenter
                    text: root.showPassword ? "\u{F070}" : "\u{F06E}"
                    fontFamily: "Symbols Nerd Font"
                    fontSize: Style.font.caption
                    onClicked: {
                        if (root.passwordHandled && root.generatedValue === "")
                            root.revealGeneratedRequested();
                        else if (root.passwordHandled)
                            root.showGenerated = !root.showGenerated;
                        else
                            root.showPassword = !root.showPassword;
                    }
                }
                Button {
                    id: genButton
                    objectName: "passmanEditGenerate"
                    anchors.verticalCenter: parent.verticalCenter
                    text: "Generate"
                    fontSize: Style.font.caption
                    onClicked: root.generateRequested(20)
                }
            }
        }

        PanelSectionHeader { text: "VERIFICATION CODE (TOTP) SECRET"; visible: root.phase === "form" && root.isLogin }
        Column {
            visible: root.phase === "form" && root.isLogin
            width: parent.width
            spacing: Style.space(4)

            StyledText {
                objectName: "passmanEditTotpStatus"
                width: parent.width
                textFormat: Text.PlainText
                color: root.form && root.form.hasTotp === true && !root.totpClear ? Theme.success : Theme.surfaceVariantText
                font.pixelSize: Theme.fontSizeSmall
                text: root.totpStatus()
            }

            Row {
                width: parent.width
                spacing: Style.space(6)

                LineBox {
                    width: parent.width - totpShowButton.width - Style.space(12) - (root.creating ? 0 : totpClearButton.width)
                    DTextField {
                        id: totpField
                        objectName: "passmanEditTotp"
                        anchors.left: parent.left
                        anchors.right: parent.right
                        anchors.verticalCenter: parent.verticalCenter
                        anchors.leftMargin: Style.space(8)
                        anchors.rightMargin: Style.space(8)
                        height: implicitHeight
                        placeholderText: "Base32 secret or otpauth:// URI"
                        echoMode: root.showTotp ? TextInput.Normal : TextInput.Password
                        text: root.totpSecret
                        onTextEdited: root.setTotp(text)
                    }
                }

                Button {
                    id: totpShowButton
                    objectName: "passmanEditTotpShow"
                    anchors.verticalCenter: parent.verticalCenter
                    text: root.showTotp ? "\u{F070}" : "\u{F06E}"
                    fontFamily: "Symbols Nerd Font"
                    fontSize: Style.font.caption
                    onClicked: root.showTotp = !root.showTotp
                }

                Button {
                    id: totpClearButton
                    objectName: "passmanEditTotpClear"
                    anchors.verticalCenter: parent.verticalCenter
                    text: "Clear"
                    fontSize: Style.font.caption
                    visible: !root.creating
                    onClicked: root.clearTotp()
                }
            }
        }

        PanelSectionHeader { text: "WEBSITES"; visible: root.phase === "form" && root.isLogin }
        Column {
            visible: root.phase === "form" && root.isLogin
            width: parent.width
            spacing: Style.space(4)
            Repeater {
                model: root.urisModel
                delegate: Row {
                    id: uriRow
                    required property var modelData
                    required property int index
                    width: parent.width
                    spacing: Style.space(4)
                    LineBox {
                        width: parent.width - matchButton.width - removeUriButton.width - Style.space(8)
                        height: Style.space(42)
                        DTextField {
                            anchors.left: parent.left
                            anchors.right: parent.right
                            anchors.verticalCenter: parent.verticalCenter
                            anchors.leftMargin: Style.space(8)
                            anchors.rightMargin: Style.space(8)
                            height: implicitHeight
                            enabled: root.urisModel[uriRow.index] ? root.urisModel[uriRow.index].readOnly !== true : true
                            text: root.urisModel[uriRow.index] ? root.urisModel[uriRow.index].uri : ""
                            onTextEdited: root.setUri(uriRow.index, text)
                        }
                    }
                    Button {
                        id: matchButton
                        objectName: "passmanEditMatch" + uriRow.index
                        enabled: root.urisModel[uriRow.index] ? root.urisModel[uriRow.index].readOnly !== true : false
                        text: Logic.matchLabel(root.urisModel[uriRow.index] ? root.urisModel[uriRow.index].match : null)
                        fontSize: Style.font.caption
                        onClicked: {
                            const order = [null, 0, 1, 2, 3, 4, 5];
                            const cur = root.urisModel[uriRow.index] ? root.urisModel[uriRow.index].match : null;
                            const at = order.indexOf(cur);
                            root.setMatch(uriRow.index, order[(at + 1) % order.length]);
                        }
                    }
                    Button {
                        id: removeUriButton
                        objectName: "passmanEditRemoveUri" + uriRow.index
                        enabled: root.urisModel[uriRow.index] ? root.urisModel[uriRow.index].readOnly !== true : false
                        text: "\u{F0A79}"
                        fontFamily: "Symbols Nerd Font"
                        fontSize: Style.font.caption
                        onClicked: root.removeUri(uriRow.index)
                    }
                }
            }
            Button {
                objectName: "passmanEditAddUri"
                text: "Add website"
                fontSize: Style.font.caption
                onClicked: root.addUri()
            }
        }

        PanelSectionHeader { text: "FOLDER"; visible: root.phase === "form" }
        Button {
            visible: root.phase === "form"
            objectName: "passmanEditFolder"
            enabled: root.form !== null && root.form.folderListFailed !== true
            text: {
                if (root.selectedFolderId === "")
                    return "No folder";
                const list = root.form ? root.form.folders : [];
                for (let i = 0; i < list.length; i++) {
                    if (list[i].id === root.selectedFolderId)
                        return list[i].name;
                }
                return "No folder";
            }
            fontSize: Style.font.caption
            onClicked: {
                const list = (root.form ? root.form.folders : []).slice();
                const ids = [""];
                for (let i = 0; i < list.length; i++)
                    ids.push(list[i].id);
                const at = ids.indexOf(root.selectedFolderId);
                root.selectedFolderId = ids[(at + 1) % ids.length];
                root.touch();
            }
        }

        PanelSectionHeader { text: "NOTES"; visible: root.phase === "form" }
        Rectangle {
            visible: root.phase === "form"
            width: parent.width
            height: Style.space(80)
            radius: Style.cornerRadius
            color: Theme.surfaceContainerHigh
            border.width: 1
            border.color: Theme.withAlpha(Theme.surfaceText, 0.25)
            TextEdit {
                id: notesEdit
                objectName: "passmanEditNotes"
                anchors.fill: parent
                anchors.margins: Style.space(8)
                textFormat: Text.PlainText
                color: Theme.surfaceText
                font.family: Style.font.family
                font.pixelSize: Theme.fontSizeMedium
                wrapMode: TextEdit.Wrap
                text: root.initText("notes", root.form && root.form.notes !== null ? root.form.notes : "")
                onTextChanged: root.touch()
                Keys.onPressed: event => {
                    if ((event.key === Qt.Key_Return || event.key === Qt.Key_Enter) && (event.modifiers & Qt.ControlModifier)) {
                        root.save();
                        event.accepted = true;
                    }
                }
            }
        }

        PanelSectionHeader { text: "CUSTOM FIELDS"; visible: root.phase === "form" }
        Column {
            visible: root.phase === "form"
            width: parent.width
            spacing: Style.space(4)
            Repeater {
                model: root.fieldsModel
                delegate: Row {
                    id: fieldRow
                    required property var modelData
                    required property int index
                    width: parent.width
                    spacing: Style.space(4)
                    LineBox {
                        width: parent.width * 0.28
                        height: Style.space(42)
                        DTextField {
                            anchors.left: parent.left
                            anchors.right: parent.right
                            anchors.verticalCenter: parent.verticalCenter
                            anchors.leftMargin: Style.space(8)
                            anchors.rightMargin: Style.space(8)
                            height: implicitHeight
                            enabled: root.fieldsModel[fieldRow.index] ? root.fieldsModel[fieldRow.index].readOnly !== true : true
                            text: root.fieldsModel[fieldRow.index] ? root.fieldsModel[fieldRow.index].name : ""
                            onTextEdited: root.setField(fieldRow.index, "name", text)
                        }
                    }
                    Button {
                        objectName: "passmanEditFieldType" + fieldRow.index
                        enabled: root.fieldsModel[fieldRow.index] ? (root.fieldsModel[fieldRow.index].readOnly !== true && root.fieldsModel[fieldRow.index].fixedType !== true) : false
                        text: root.fieldTypeLabel(fieldRow.index)
                        fontSize: Style.font.caption
                        onClicked: root.cycleFieldType(fieldRow.index)
                    }
                    LineBox {
                        width: parent.width - fieldRemoveButton.width - Style.space(8) - parent.width * 0.28 - Style.space(4) * 3 - Style.space(70)
                        height: Style.space(42)
                        DTextField {
                            objectName: "passmanEditFieldValue" + fieldRow.index
                            anchors.left: parent.left
                            anchors.right: parent.right
                            anchors.verticalCenter: parent.verticalCenter
                            anchors.leftMargin: Style.space(8)
                            anchors.rightMargin: Style.space(8)
                            height: implicitHeight
                            enabled: root.fieldsModel[fieldRow.index] ? root.fieldsModel[fieldRow.index].readOnly !== true : true
                            placeholderText: root.fieldsModel[fieldRow.index] && root.fieldsModel[fieldRow.index].type === "hidden" && root.fieldsModel[fieldRow.index].keep ? "Unchanged" : ""
                            echoMode: root.fieldsModel[fieldRow.index] && root.fieldsModel[fieldRow.index].type === "hidden" ? TextInput.Password : TextInput.Normal
                            text: root.fieldsModel[fieldRow.index] ? root.fieldsModel[fieldRow.index].value : ""
                            onTextEdited: root.setField(fieldRow.index, "value", text)
                        }
                    }
                    Button {
                        id: fieldRemoveButton
                        objectName: "passmanEditRemoveField" + fieldRow.index
                        enabled: root.fieldsModel[fieldRow.index] ? root.fieldsModel[fieldRow.index].readOnly !== true : false
                        text: "\u{F0A79}"
                        fontFamily: "Symbols Nerd Font"
                        fontSize: Style.font.caption
                        onClicked: root.removeField(fieldRow.index)
                    }
                }
            }
            Button {
                objectName: "passmanEditAddField"
                text: "Add field"
                fontSize: Style.font.caption
                onClicked: root.addField()
            }
        }

        StyledText {
            objectName: "passmanEditError"
            visible: root.editError !== "" || root.localError !== ""
            width: parent.width
            wrapMode: Text.Wrap
            textFormat: Text.PlainText
            color: Theme.error
            font.pixelSize: Theme.fontSizeSmall
            text: root.localError !== "" ? root.localError : root.editError
        }

        // Summary phase.
        Column {
            objectName: "passmanEditSummary"
            visible: root.phase === "summary"
            width: parent.width
            spacing: Style.space(6)
            PanelSeparator {}
            PanelSectionHeader { text: "CHANGES" }
            StyledText {
                visible: root.summaryWaiting
                width: parent.width
                textFormat: Text.PlainText
                color: Theme.surfaceText
                font.pixelSize: Style.font.bodySmall
                text: "Building summary…"
            }
            Repeater {
                model: root.phase === "summary" ? root.summaryList() : []
                delegate: StyledText {
                    required property var modelData
                    width: parent.width
                    textFormat: Text.PlainText
                    color: Theme.surfaceText
                    font.pixelSize: Style.font.bodySmall
                    text: "\u2022 " + modelData
                }
            }
            Row {
                spacing: Style.space(8)
                Button { objectName: "passmanEditBackToForm"; text: "Back"; fontSize: Style.font.caption; onClicked: { root.phase = "form"; } }
                DButton { objectName: "passmanEditConfirm"; text: "Confirm"; variant: "filled"; enabled: !root.saving && !root.summaryWaiting; onClicked: root.confirm() }
            }
        }

        // Save / Cancel for the form phase.
        Row {
            visible: root.phase === "form"
            spacing: Style.space(8)
            DButton { objectName: "passmanEditSave"; text: "Save"; variant: "filled"; enabled: root.dirty(); onClicked: root.save() }
            DButton { objectName: "passmanEditCancel"; text: "Cancel"; variant: "tonal"; onClicked: root.back() }
        }

        // Discard guard.
        Column {
            objectName: "passmanEditDiscard"
            visible: root.discardAsk
            width: parent.width
            spacing: Style.space(6)
            StyledText { width: parent.width; wrapMode: Text.Wrap; textFormat: Text.PlainText; color: Theme.surfaceText; text: "Discard changes?" }
            Row {
                spacing: Style.space(8)
                DButton { objectName: "passmanEditDiscardYes"; text: "Discard"; variant: "tonal"; onClicked: root.discard() }
                DButton { objectName: "passmanEditKeep"; text: "Keep editing"; variant: "filled"; onClicked: root.keepEditing() }
            }
        }
    }

    // A boxed line like the original LineField: surfaceContainerHigh fill, a
    // thin border, the accent on focus.
    component LineBox: Rectangle {
        width: parent ? parent.width : 0
        height: Style.space(42)
        radius: Style.cornerRadius
        color: Theme.surfaceContainerHigh
        border.width: 1
        border.color: Theme.withAlpha(Theme.surfaceText, 0.25)
    }
}

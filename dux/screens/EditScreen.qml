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
    property bool saving: false

    signal saveRequested(var changes)
    signal cancelRequested()
    signal generateRequested(int length)
    signal revealGeneratedRequested()

    property string phase: "form" // form | summary
    property bool showPassword: false
    property bool showGenerated: false
    property int pickerOpen: 0
    property bool discardAsk: false
    property int rev: 0 // bumped on every change so `dirty` recomputes
    property var summaryChanges: ({})

    property var urisModel: []
    property var fieldsModel: []
    property string selectedFolderId: ""
    property bool passwordHandled: false // true when Generate gave a handle
    property bool nameTouched: false
    property bool userTouched: false
    property bool notesTouched: false

    readonly property bool isLogin: root.form !== null && root.form.itemType === "login"
    readonly property var orig: root.form === null ? ({}) : root.form

    function focusInitial() {
        nameField.forceActiveFocus();
    }

    onFormChanged: root.reset()
    Component.onCompleted: root.reset()

    function reset() {
        root.phase = "form";
        root.discardAsk = false;
        root.showPassword = false;
        root.showGenerated = false;
        root.passwordHandled = false;
        root.nameTouched = false;
        root.userTouched = false;
        root.notesTouched = false;
        root.summaryChanges = ({});
        if (root.form === null) {
            root.urisModel = [];
            root.fieldsModel = [];
            root.selectedFolderId = "";
            return;
        }
        let uris = [];
        for (let i = 0; i < root.form.uris.length; i++)
            uris.push({ uri: root.form.uris[i].uri, match: root.form.uris[i].match });
        root.urisModel = uris;
        let fields = [];
        for (let j = 0; j < root.form.fields.length; j++) {
            const f = root.form.fields[j];
            fields.push({ index: f.index, name: f.name ?? "", type: f.type, value: f.value ?? "", hasValue: f.hasValue, keep: f.type === "hidden", reveal: false });
        }
        root.fieldsModel = fields;
        root.selectedFolderId = root.form.folderId ?? "";
        root.rev++;
    }

    function touch() { root.rev++; }

    function dirty() {
        const f = root.form;
        if (f === null)
            return false;
        // read root.rev so the property tracker recomputes on each change
        const _rev = root.rev;
        if (_rev < 0)
            return false;
        if (nameField.text !== (f.name ?? ""))
            return true;
        if (root.isLogin && userField.text !== (f.username ?? ""))
            return true;
        if (root.isLogin && passField.text !== "")
            return true;
        if (root.passwordHandled)
            return true;
        if (notesEdit.text !== (f.notes ?? ""))
            return true;
        if (root.selectedFolderId !== (f.folderId ?? ""))
            return true;
        if (root.urisModel.length !== f.uris.length)
            return true;
        for (let i = 0; i < root.urisModel.length; i++) {
            if (root.urisModel[i].uri !== f.uris[i].uri || root.urisModel[i].match !== f.uris[i].match)
                return true;
        }
        if (root.fieldsModel.length !== f.fields.length)
            return true;
        for (let j = 0; j < root.fieldsModel.length; j++) {
            const a = root.fieldsModel[j], b = f.fields[j];
            if (a.keep)
                continue;
            if (a.name !== (b.name ?? "") || a.type !== b.type || a.value !== (b.value ?? ""))
                return true;
        }
        return false;
    }

    function addUri() {
        let m = root.urisModel.slice();
        m.push({ uri: "", match: null });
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
        root.urisModel[i].uri = value;
        root.touch();
    }
    function setMatch(i, value) {
        root.urisModel[i].match = value;
        root.touch();
    }

    function addField() {
        let m = root.fieldsModel.slice();
        m.push({ index: m.length, name: "", type: "text", value: "", hasValue: false, keep: false, reveal: false });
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
        root.fieldsModel[i][key] = value;
        if (key === "value")
            root.fieldsModel[i].keep = false;
        root.touch();
    }
    function cycleFieldType(i) {
        const order = ["text", "hidden", "boolean"];
        let t = order[(order.indexOf(root.fieldsModel[i].type) + 1) % order.length];
        root.fieldsModel[i].type = t;
        root.fieldsModel[i].value = "";
        root.fieldsModel[i].keep = false;
        root.touch();
    }

    function buildChanges() {
        const f = root.form;
        let ch = {};
        if (nameField.text !== (f.name ?? ""))
            ch.name = nameField.text;
        if (root.isLogin && userField.text !== (f.username ?? ""))
            ch.username = userField.text;
        if (root.isLogin) {
            if (root.passwordHandled)
                ch.password = { handle: root.generatedHandle };
            else if (passField.text !== "")
                ch.password = { value: passField.text };
        }
        if (notesEdit.text !== (f.notes ?? ""))
            ch.notes = notesEdit.text;
        if (root.selectedFolderId !== (f.folderId ?? ""))
            ch.folderId = root.selectedFolderId === "" ? null : root.selectedFolderId;
        let uriChanged = root.urisModel.length !== f.uris.length;
        for (let i = 0; i < root.urisModel.length && !uriChanged; i++) {
            if (root.urisModel[i].uri !== f.uris[i].uri || root.urisModel[i].match !== f.uris[i].match)
                uriChanged = true;
        }
        if (uriChanged) {
            ch.uris = [];
            for (let k = 0; k < root.urisModel.length; k++)
                ch.uris.push({ uri: root.urisModel[k].uri, match: root.urisModel[k].match });
        }
        let fieldChanged = root.fieldsModel.length !== f.fields.length;
        for (let j = 0; j < root.fieldsModel.length && !fieldChanged; j++) {
            const a = root.fieldsModel[j], b = f.fields[j];
            if (a.keep)
                continue;
            if (a.name !== (b.name ?? "") || a.type !== b.type || a.value !== (b.value ?? ""))
                fieldChanged = true;
        }
        if (fieldChanged) {
            ch.fields = [];
            for (let n = 0; n < root.fieldsModel.length; n++) {
                const e = root.fieldsModel[n];
                if (e.keep)
                    ch.fields.push({ keep: e.index });
                else
                    ch.fields.push({ name: e.name, type: e.type, value: e.value });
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
        if (changes.uris !== undefined) {
            out.push("websites");
        }
        if (changes.folderId !== undefined)
            out.push("folder");
        if (changes.notes !== undefined)
            out.push("notes");
        if (changes.fields !== undefined)
            out.push("custom fields");
        if (out.length === 0)
            out.push("nothing");
        return out;
    }

    // Save: go to the summary first.
    function save() {
        if (root.form === null)
            return;
        root.summaryChanges = root.buildChanges();
        root.phase = "summary";
    }

    function confirm() {
        root.saving = true;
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
        }

        PanelSeparator {}

        PanelSectionHeader { text: "NAME"; visible: root.phase === "form" }
        LineBox {
            visible: root.phase === "form"
            DTextField { id: nameField; objectName: "passmanEditName"; anchors.fill: parent; anchors.margins: Style.space(8); text: root.form ? root.form.name : ""; onTextEdited: root.touch() }
        }

        PanelSectionHeader { text: "USERNAME"; visible: root.phase === "form" && root.isLogin }
        LineBox {
            visible: root.phase === "form" && root.isLogin
            DTextField { id: userField; objectName: "passmanEditUser"; anchors.fill: parent; anchors.margins: Style.space(8); text: root.form && root.form.username !== null ? root.form.username : ""; onTextEdited: root.touch() }
        }

        PanelSectionHeader { text: "PASSWORD"; visible: root.phase === "form" && root.isLogin }
        LineBox {
            visible: root.phase === "form" && root.isLogin
            Row {
                anchors.fill: parent
                anchors.margins: Style.space(8)
                spacing: Style.space(6)
                DTextField {
                    id: passField
                    objectName: "passmanEditPassword"
                    width: parent.width - genButton.width - showButton.width - Style.space(12)
                    anchors.verticalCenter: parent.verticalCenter
                    placeholderText: root.form && root.form.hasPassword ? "Unchanged" : "Password"
                    echoMode: (root.showPassword || root.showGenerated) ? TextInput.Normal : TextInput.Password
                    text: root.passwordHandled && root.showGenerated ? root.generatedValue : ""
                }
                Button {
                    id: showButton
                    objectName: "passmanEditShow"
                    anchors.verticalCenter: parent.verticalCenter
                    text: root.showPassword ? "\u{F070}" : "\u{F06E}"
                    fontFamily: "Symbols Nerd Font"
                    fontSize: Style.font.caption
                    onClicked: {
                        if (root.passwordHandled)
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
                        height: Style.space(34)
                        DTextField { anchors.fill: parent; anchors.margins: Style.space(8); text: uriRow.modelData.uri; onTextEdited: root.setUri(uriRow.index, text) }
                    }
                    Button {
                        id: matchButton
                        objectName: "passmanEditMatch" + uriRow.index
                        text: Logic.matchLabel(uriRow.modelData.match)
                        fontSize: Style.font.caption
                        onClicked: {
                            const order = [null, 0, 1, 2, 3, 4, 5];
                            const at = order.indexOf(uriRow.modelData.match);
                            root.setMatch(uriRow.index, order[(at + 1) % order.length]);
                        }
                    }
                    Button {
                        id: removeUriButton
                        objectName: "passmanEditRemoveUri" + uriRow.index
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
                text: root.form && root.form.notes !== null ? root.form.notes : ""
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
                        height: Style.space(34)
                        DTextField { anchors.fill: parent; anchors.margins: Style.space(8); text: fieldRow.modelData.name; onTextEdited: root.setField(fieldRow.index, "name", text) }
                    }
                    Button {
                        objectName: "passmanEditFieldType" + fieldRow.index
                        text: fieldRow.modelData.type === "hidden" ? "Hidden" : fieldRow.modelData.type === "boolean" ? "Boolean" : "Text"
                        fontSize: Style.font.caption
                        onClicked: root.cycleFieldType(fieldRow.index)
                    }
                    LineBox {
                        width: parent.width - fieldRemoveButton.width - Style.space(8) - parent.width * 0.28 - Style.space(4) * 3 - Style.space(70)
                        height: Style.space(34)
                        DTextField {
                            objectName: "passmanEditFieldValue" + fieldRow.index
                            anchors.fill: parent
                            anchors.margins: Style.space(8)
                            placeholderText: fieldRow.modelData.type === "hidden" && fieldRow.modelData.keep ? "Unchanged" : ""
                            echoMode: fieldRow.modelData.type === "hidden" && !fieldRow.modelData.reveal ? TextInput.Password : TextInput.Normal
                            text: fieldRow.modelData.value
                            onTextEdited: root.setField(fieldRow.index, "value", text)
                        }
                    }
                    Button {
                        id: fieldRemoveButton
                        objectName: "passmanEditRemoveField" + fieldRow.index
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
            visible: root.editError !== ""
            width: parent.width
            wrapMode: Text.Wrap
            textFormat: Text.PlainText
            color: Theme.error
            font.pixelSize: Theme.fontSizeSmall
            text: root.editError
        }

        // Summary phase.
        Column {
            objectName: "passmanEditSummary"
            visible: root.phase === "summary"
            width: parent.width
            spacing: Style.space(6)
            PanelSeparator {}
            PanelSectionHeader { text: "CHANGES" }
            Repeater {
                model: root.phase === "summary" ? root.describe(root.summaryChanges) : []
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
                DButton { objectName: "passmanEditConfirm"; text: "Confirm"; variant: "filled"; enabled: !root.saving; onClicked: root.confirm() }
            }
        }

        // Save / Cancel for the form phase.
        Row {
            visible: root.phase === "form"
            spacing: Style.space(8)
            DButton { objectName: "passmanEditSave"; text: "Save"; variant: "filled"; onClicked: root.save() }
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
        height: Style.space(34)
        radius: Style.cornerRadius
        color: Theme.surfaceContainerHigh
        border.width: 1
        border.color: Theme.withAlpha(Theme.surfaceText, 0.25)
    }
}

// Derived from coldi1337/dms-bitwarden-cli@fae8cc8 Panel.qml detail view (~4052) (MIT). See dux/THIRD-PARTY-NOTICES.md.
// One item: the type label, a Back button and a scrolling list of DetailField
// rows. Password and custom field values reveal through the broker; a copy of
// the password, a field value or the notes asks the broker to copy; a copy of
// the name, username, URI or folder is a plain local copy.
pragma ComponentBehavior: Bound

import QtQuick
import qs.Common
import qs.DCommon.Widgets
import "../PassmanProtocol.js" as Logic
import "../components" as Components

Item {
    id: root

    property var item: null
    property var details: null
    property string detailsError: ""
    property string revealedId: ""
    property string revealedPassword: ""
    property var revealedFields: ({})
    property string statusText: ""

    signal backRequested()
    signal copyPlain(string text, string kind)
    signal copyPassword(string itemId)
    signal copyField(string itemId, int index)
    signal copyNotes(string itemId)
    signal revealPassword(string itemId)
    signal revealField(string itemId, int index)

    property var detailModel: []
    property int rowIndex: -1

    readonly property string rowSig: (root.item ? root.item.type : "") + "|" + (root.item && root.item.uris ? root.item.uris.length : 0) + "|" + (root.details && root.details.fields ? root.details.fields.length : 0) + "|" + (root.details !== null ? "d" : "-")

    function focusInitial() {
        root.restoreRow();
    }

    function rebuildRows() {
        const hadFocus = root.rowIndex >= 0;
        root.detailModel = Logic.detailRows(root.item ? root.item.type : "", root.item && root.item.uris ? root.item.uris.length : 0, root.details && root.details.fields ? root.details.fields.length : 0, root.details !== null);
        if (hadFocus)
            root.restoreRow();
    }

    function restoreRow() {
        const n = detailRepeater.count;
        if (n > 0)
            root.focusRow(Math.max(0, Math.min(root.rowIndex < 0 ? 0 : root.rowIndex, n - 1)));
    }

    function focusRow(index) {
        if (index < 0 || index >= detailRepeater.count)
            return false;
        const row = detailRepeater.itemAt(index);
        if (!row)
            return false;
        root.rowIndex = index;
        row.focusRow();
        root.ensureRowVisible(row);
        return true;
    }

    function ensureRowVisible(row) {
        const top = row.mapToItem(detailColumn, 0, 0).y;
        const bottom = top + row.height;
        if (top < detailFlick.contentY)
            detailFlick.contentY = top;
        else if (bottom > detailFlick.contentY + detailFlick.height)
            detailFlick.contentY = bottom - detailFlick.height;
        detailFlick.contentY = Math.max(0, Math.min(Math.max(0, detailFlick.contentHeight - detailFlick.height), detailFlick.contentY));
    }

    onRowSigChanged: root.rebuildRows()

    Keys.onPressed: event => {
        if (event.key === Qt.Key_Escape || event.key === Qt.Key_Backspace) {
            root.backRequested();
            event.accepted = true;
        }
    }

    function rowSpec(row) {
        const s = root.item;
        const d = root.details;
        const uris = s && s.uris ? s.uris : [];
        switch (row.kind) {
        case "name":
            return { label: "Name", text: s ? s.name : "", copyEnabled: true };
        case "user":
            return { label: "Username", text: s && s.user ? s.user : "", emptyText: "No username", copyEnabled: !!(s && s.user) };
        case "uri":
            return { label: uris.length > 1 ? "URI " + (row.index + 1) : "URI", text: uris[row.index] ?? "", copyEnabled: true };
        case "folder":
            return { label: "Folder", text: s && s.folder ? s.folder : "", emptyText: "No folder", copyEnabled: !!(s && s.folder) };
        case "password": {
            const shown = s !== null && root.revealedId === s.id;
            return { label: "Password", text: shown ? root.revealedPassword : "", secret: true, monospace: true, canReveal: true, revealed: shown, copyEnabled: true };
        }
        case "notes":
            return { label: "Notes", text: d && d.notes ? d.notes : "", emptyText: "No notes", maxBodyHeight: 130, copyEnabled: !!(d && d.notes) };
        case "field": {
            const f = d && d.fields ? d.fields[row.index] : null;
            const value = f ? root.revealedFields[f.index] : undefined;
            return { label: f ? Logic.fieldLabel(f) : "", text: value ?? "", secret: true, monospace: true, canReveal: true, revealed: value !== undefined, copyEnabled: true };
        }
        }
        return { label: "", text: "", copyEnabled: false };
    }

    function rowCopy(row) {
        const s = root.item;
        if (s === null)
            return;
        switch (row.kind) {
        case "name":
            root.copyPlain(root.rowSpec(row).text, "name");
            break;
        case "user":
            root.copyPlain(root.rowSpec(row).text, "user");
            break;
        case "uri":
            root.copyPlain(root.rowSpec(row).text, "uri");
            break;
        case "folder":
            root.copyPlain(root.rowSpec(row).text, "folder");
            break;
        case "notes":
            root.copyNotes(s.id);
            break;
        case "password":
            root.copyPassword(s.id);
            break;
        case "field": {
            const f = root.details && root.details.fields ? root.details.fields[row.index] : null;
            if (f)
                root.copyField(s.id, f.index);
            break;
        }
        }
    }

    function rowReveal(row) {
        const s = root.item;
        if (s === null)
            return;
        if (row.kind === "password") {
            root.revealPassword(s.id);
        } else if (row.kind === "field") {
            const f = root.details && root.details.fields ? root.details.fields[row.index] : null;
            if (f)
                root.revealField(s.id, f.index);
        }
    }

    implicitHeight: column.implicitHeight + Theme.spacingS * 2

    Column {
        id: column
        anchors.left: parent.left
        anchors.right: parent.right
        anchors.top: parent.top
        anchors.margins: Theme.spacingS
        spacing: Theme.spacingXS

        Row {
            width: parent.width
            spacing: Theme.spacingS

            DButton {
                objectName: "passmanBack"
                text: "Back"
                variant: "tonal"
                onClicked: root.backRequested()
            }

            StyledText {
                anchors.verticalCenter: parent.verticalCenter
                textFormat: Text.PlainText
                font.pixelSize: Theme.fontSizeSmall
                color: Theme.surfaceVariantText
                text: root.item && root.item.type === "note" ? "Secure Note" : "Login"
            }
        }

        StyledText {
            visible: root.detailsError !== "" || root.details === null
            width: parent.width
            textFormat: Text.PlainText
            color: root.detailsError !== "" ? Theme.error : Theme.surfaceVariantText
            font.pixelSize: Theme.fontSizeSmall
            text: root.detailsError !== "" ? root.detailsError : "Loading details…"
        }

        DFlickable {
            id: detailFlick
            width: parent.width
            height: Math.min(detailColumn.height, 420)
            clip: true
            contentWidth: width
            contentHeight: detailColumn.height
            showScrollBar: true
            interactive: false

            Column {
                id: detailColumn
                width: detailFlick.width
                spacing: Theme.spacingXS

                Repeater {
                    id: detailRepeater
                    model: root.detailModel

                    delegate: Components.DetailField {
                        id: detailRow
                        required property var modelData
                        required property int index
                        readonly property var spec: root.rowSpec(detailRow.modelData)
                        label: detailRow.spec.label
                        text: detailRow.spec.text
                        emptyText: detailRow.spec.emptyText ?? ""
                        secret: detailRow.spec.secret ?? false
                        monospace: detailRow.spec.monospace ?? false
                        canReveal: detailRow.spec.canReveal ?? false
                        revealed: detailRow.spec.revealed ?? false
                        copyEnabled: detailRow.spec.copyEnabled
                        maxBodyHeight: detailRow.spec.maxBodyHeight ?? 56
                        onCopyClicked: root.rowCopy(detailRow.modelData)
                        onRevealClicked: root.rowReveal(detailRow.modelData)
                        onNavigate: delta => root.focusRow(Logic.stepIndex(detailRow.index, delta, detailRepeater.count, false))
                        onRowFocused: {
                            root.rowIndex = detailRow.index;
                            root.ensureRowVisible(detailRow);
                        }
                    }
                }
            }
        }

        StyledText {
            objectName: "passmanStatus"
            visible: root.statusText !== ""
            width: parent.width
            textFormat: Text.PlainText
            color: Theme.surfaceVariantText
            font.pixelSize: Theme.fontSizeSmall
            text: root.statusText
        }
    }
}

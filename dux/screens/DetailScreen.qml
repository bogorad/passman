// Derived from coldi1337/dms-bitwarden-cli@fae8cc8 Panel.qml detail view (MIT). See dux/THIRD-PARTY-NOTICES.md.
// One item: Back, a header with the name and type, and a scrolling list of
// field boxes. Password and custom field values reveal through the broker; the
// one-time code refreshes while the screen stays open and is dropped on leave.
pragma ComponentBehavior: Bound

import QtQuick
import qs.Common
import qs.DCommon.Widgets
import "../PassmanProtocol.js" as Logic
import "../components" as Components
import "../components/kit"

Item {
    id: root

    property var item: null
    property var details: null
    property string detailsError: ""
    property string revealedId: ""
    property string revealedPassword: ""
    property var revealedFields: ({})
    property string statusText: ""
    property bool statusIsError: false
    property string totpCode: ""
    property int totpPeriod: 0
    property int totpRemaining: 0
    property string totpItemId: ""

    signal backRequested()
    signal editRequested()
    signal copyPlain(string text, string kind)
    signal copyPassword(string itemId)
    signal copyField(string itemId, int index)
    signal copyNotes(string itemId)
    signal revealPassword(string itemId)
    signal revealField(string itemId, int index)
    signal copyTotp(string itemId)
    signal deleteRequested(string itemId)

    property var detailModel: []
    property int rowIndex: -1
    property bool deleteConfirm: false

    onItemChanged: root.deleteConfirm = false

    readonly property bool hasTotp: root.item && root.item.hasTotp === true
    readonly property string rowSig: (root.item ? root.item.type : "") + "|" + (root.item && root.item.uris ? root.item.uris.length : 0) + "|" + (root.details && root.details.fields ? root.details.fields.length : 0) + "|" + (root.details !== null ? "d" : "-") + "|" + (root.hasTotp ? "t" : "-")

    function focusInitial() {
        root.restoreRow();
    }

    function askDelete() {
        if (root.item !== null)
            root.deleteConfirm = true;
    }

    function cancelDelete() {
        root.deleteConfirm = false;
    }

    function confirmDelete() {
        root.deleteConfirm = false;
        if (root.item !== null)
            root.deleteRequested(root.item.id);
    }

    function rebuildRows() {
        const hadFocus = root.rowIndex >= 0;
        root.detailModel = Logic.detailRows(root.item ? root.item.type : "", root.item && root.item.uris ? root.item.uris.length : 0, root.details && root.details.fields ? root.details.fields.length : 0, root.details !== null, root.hasTotp);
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

    function anyTextMode() {
        for (let i = 0; i < detailRepeater.count; i++) {
            const row = detailRepeater.itemAt(i);
            if (row && row.textMode)
                return true;
        }
        return false;
    }

    Keys.onPressed: event => {
        // In text mode the focused box owns the keys: Escape leaves text mode
        // (DetailField handles it); b/q/Backspace must not go back.
        if (root.anyTextMode())
            return;
        if (root.deleteConfirm) {
            if (event.key === Qt.Key_Escape) {
                root.cancelDelete();
                event.accepted = true;
                return;
            }
        }
        if (event.key === Qt.Key_Escape || event.key === Qt.Key_Backspace || event.key === Qt.Key_B || event.key === Qt.Key_Q) {
            root.backRequested();
            event.accepted = true;
            return;
        }
        if ((event.key === Qt.Key_Y || event.key === Qt.Key_P) && root.item) {
            root.copyPassword(root.item.id);
            event.accepted = true;
        } else if (event.key === Qt.Key_U && root.item && root.item.user) {
            root.copyPlain(root.item.user, "user");
            event.accepted = true;
        } else if (event.key === Qt.Key_M && root.item && root.hasTotp) {
            root.copyTotp(root.item.id);
            event.accepted = true;
        } else if (event.key === Qt.Key_V && root.item) {
            root.revealPassword(root.item.id);
            event.accepted = true;
        } else if (event.key === Qt.Key_E && root.item) {
            root.editRequested();
            event.accepted = true;
        } else if (event.key === Qt.Key_X && root.item) {
            root.askDelete();
            event.accepted = true;
        }
    }

    function rowSpec(row) {
        const s = root.item;
        const d = root.details;
        const uris = s && s.uris ? s.uris : [];
        switch (row.kind) {
        case "user":
            return { label: "Username / Email", text: s && s.user ? s.user : "", emptyText: "No username", copyGlyph: "\uF007", copyEnabled: !!(s && s.user) };
        case "password": {
            const shown = s !== null && root.revealedId === s.id;
            return { label: "Password", text: shown ? root.revealedPassword : "", secret: true, monospace: true, canReveal: true, revealed: shown, copyGlyph: "\u{F0306}", copyEnabled: true };
        }
        case "totp":
            return { label: "Verification Code (TOTP)", text: root.totpItemId === (s ? s.id : "") ? Logic.formatCode(root.totpCode) : "", emptyText: "Loading code…", monospace: true, countdownPeriod: root.totpPeriod, countdownRemaining: root.totpRemaining, copyGlyph: "\u{F0954}", copyEnabled: true };
        case "uri":
            return { label: uris.length > 1 ? "Website " + (row.index + 1) : "Website", text: uris[row.index] ?? "", copyGlyph: "\u{F0219}", copyEnabled: true };
        case "folder":
            return { label: "Folder", text: s && s.folder ? s.folder : "", emptyText: "No folder", copyGlyph: "\u{F0219}", copyEnabled: !!(s && s.folder) };
        case "notes":
            return { label: "Notes", text: d && d.notes ? d.notes : "", emptyText: "No notes", maxBodyHeight: 130, copyGlyph: "\u{F0219}", copyEnabled: !!(d && d.notes) };
        case "field": {
            const f = d && d.fields ? d.fields[row.index] : null;
            const value = f ? root.revealedFields[f.index] : undefined;
            return { label: f ? Logic.fieldLabel(f) : "", text: value ?? "", secret: true, monospace: true, canReveal: true, revealed: value !== undefined, copyGlyph: "\u{F0219}", copyEnabled: true };
        }
        }
        return { label: "", text: "", copyEnabled: false };
    }
    function rowCopy(row) {
        const s = root.item;
        if (s === null)
            return;
        switch (row.kind) {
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
        case "totp":
            root.copyTotp(s.id);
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

    implicitHeight: column.implicitHeight + Style.space(12)

    Column {
        id: column
        anchors.left: parent.left
        anchors.right: parent.right
        anchors.top: parent.top
        anchors.margins: Style.space(10)
        spacing: Style.space(6)

        Button {
            id: backButton
            objectName: "passmanBack"
            text: "Back (Esc)"
            iconText: "\u{F004D}"
            fontFamily: "Symbols Nerd Font"
            fontSize: Style.font.caption
            iconSize: Style.space(14)
            horizontalPadding: Style.space(12)
            verticalPadding: Style.space(6)
            background: "transparent"
            onClicked: root.backRequested()
        }

        Button {
            id: editButton
            objectName: "passmanEdit"
            text: "Edit (e)"
            iconText: "\u{F0306}"
            fontFamily: "Symbols Nerd Font"
            fontSize: Style.font.caption
            iconSize: Style.space(14)
            horizontalPadding: Style.space(12)
            verticalPadding: Style.space(6)
            visible: root.item !== null
            onClicked: root.editRequested()
        }

        Button {
            id: deleteButton
            objectName: "passmanDelete"
            text: "Delete (x)"
            iconText: "\u{F01B4}"
            accent: DmsColor.urgent
            foreground: DmsColor.urgent
            fontFamily: "Symbols Nerd Font"
            fontSize: Style.font.caption
            iconSize: Style.space(14)
            horizontalPadding: Style.space(12)
            verticalPadding: Style.space(6)
            visible: root.item !== null
            onClicked: root.askDelete()
        }

        // Delete confirmation banner: the true text, "move to the trash".
        Rectangle {
            id: deleteBanner
            objectName: "passmanDeleteConfirm"
            visible: root.deleteConfirm
            width: parent.width
            height: Style.space(64)
            radius: Style.cornerRadius
            color: Theme.withAlpha(Theme.error, 0.15)
            border.width: 1
            border.color: Theme.error

            Row {
                anchors.centerIn: parent
                spacing: Style.space(12)

                Text {
                    anchors.verticalCenter: parent.verticalCenter
                    textFormat: Text.PlainText
                    text: "Move this item to the trash?"
                    color: Theme.surfaceText
                    font.family: Style.font.family
                    font.pixelSize: Style.font.bodySmall
                    font.bold: true
                }

                Button {
                    objectName: "passmanDeleteConfirmYes"
                    text: "Move to trash"
                    iconText: "\u{F01B4}"
                    selected: true
                    accent: DmsColor.urgent
                    foreground: DmsColor.urgent
                    fontFamily: "Symbols Nerd Font"
                    fontSize: Style.font.caption
                    onClicked: root.confirmDelete()
                }

                Button {
                    objectName: "passmanDeleteCancel"
                    text: "Cancel"
                    fontSize: Style.font.caption
                    onClicked: root.cancelDelete()
                }
            }
        }

        PanelSeparator {}

        Row {
            width: parent.width
            spacing: Style.space(10)

            Text {
                anchors.verticalCenter: parent.verticalCenter
                text: root.item ? Logic.typeGlyph(root.item.type) : ""
                color: Theme.primary
                font.family: "Symbols Nerd Font"
                font.pixelSize: Style.space(26)
            }

            Column {
                anchors.verticalCenter: parent.verticalCenter
                width: parent.width - Style.space(36)
                spacing: 2

                Text {
                    width: parent.width
                    elide: Text.ElideRight
                    textFormat: Text.PlainText
                    text: root.item ? root.item.name : ""
                    color: Theme.surfaceText
                    font.family: Style.font.family
                    font.pixelSize: Style.space(20)
                    font.bold: true
                }

                Text {
                    textFormat: Text.PlainText
                    color: Theme.surfaceVariantText
                    font.family: Style.font.family
                    font.pixelSize: Style.font.caption
                    text: {
                        if (!root.item)
                            return "";
                        const kind = Logic.typeLabel(root.item.type);
                        return root.item.folder ? kind + " • \u{F024B} " + root.item.folder : kind;
                    }
                }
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
            height: Math.min(detailColumn.height, Style.space(380))
            clip: true
            contentWidth: width
            contentHeight: detailColumn.height
            showScrollBar: true
            interactive: false

            Column {
                id: detailColumn
                width: detailFlick.width
                spacing: Style.space(6)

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
                        copyGlyph: detailRow.spec.copyGlyph ?? "\u{F0219}"
                        countdownPeriod: detailRow.spec.countdownPeriod ?? 0
                        countdownRemaining: detailRow.spec.countdownRemaining ?? 0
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
            color: root.statusIsError ? Theme.error : Theme.primary
            font.pixelSize: Theme.fontSizeSmall
            text: root.statusText
        }
    }
}

// Derived from coldi1337/dms-bitwarden-cli@fae8cc8 Panel.qml explorer view (MIT). See dux/THIRD-PARTY-NOTICES.md.
// The vault list: a search field, the site banner, a fixed-height list of
// ItemRow, the empty overlay, the Folders and Types filter tiles and their
// in-place drawers. The search field takes the keys and forwards them to a
// hidden dispatcher; Down moves the focus and the cursor to the list.
pragma ComponentBehavior: Bound

import QtQuick
import qs.Common
import qs.DCommon.Widgets
import "../PassmanProtocol.js" as Logic
import "../components" as Components
import "../components/kit"

Item {
    id: root

    property var items: []
    property string hint: ""
    property bool siteEnabled: false
    property bool loading: false
    property string error: ""
    property string statusText: ""
    property bool statusIsError: false
    // The New item type chooser is open (Login / Secure Note).
    property bool choosingType: false
    // The type highlighted in the chooser: 0 = Login, 1 = Secure Note.
    property int chooserIndex: 0

    signal itemOpened(string itemId)
    signal siteRemoved()
    signal passwordCopied(string itemId)
    signal userCopied(string text)
    signal totpCopied(string itemId)
    signal closeRequested()
    signal lockRequested()
    signal syncRequested()
    signal newItemRequested()
    signal createTypeChosen(string itemType)
    signal createChoiceCancelled()

    property string filterText: ""
    property int hiIndex: 0
    property bool cursorActive: false
    property string openGroup: "" // "" | folders | types
    property string filterFolder: ""
    property string filterType: ""
    property int optionIndex: 0

    readonly property var filtered: Logic.filterVault(root.items, root.filterText, root.siteEnabled, root.filterFolder, root.filterType)
    readonly property string siteLabel: Logic.hintText(root.hint)
    readonly property var currentOptions: root.openGroup === "folders" ? root.folderOptions() : root.openGroup === "types" ? root.typeOptions() : []
    readonly property int filterRowHeight: Style.space(30)
    readonly property int visibleRows: Math.min(5, root.currentOptions.length)
    readonly property string folderValue: root.filterFolder === "" ? "All" : root.filterFolder
    readonly property string typeValue: root.filterType === "" ? "All" : Logic.typeLabel(root.filterType)

    function focusInitial() {
        filterField.forceActiveFocus();
    }

    function folderOptions() {
        var out = [{ id: "", label: "All folders", icon: "\u{F024B}", active: root.filterFolder === "" }];
        var names = Logic.folderList(root.items);
        for (var i = 0; i < names.length; i++)
            out.push({ id: names[i], label: names[i], icon: "\u{F024B}", active: root.filterFolder === names[i] });
        return out;
    }

    function typeOptions() {
        return [
            { id: "", label: "All types", icon: "\u{F003B}", active: root.filterType === "" },
            { id: "login", label: "Login", icon: "\u{F030B}", active: root.filterType === "login" },
            { id: "note", label: "Secure Note", icon: "\u{F0219}", active: root.filterType === "note" }
        ];
    }

    function toggleGroup(group) {
        if (root.openGroup === group) {
            root.openGroup = "";
        } else {
            root.openGroup = group;
            root.optionIndex = 0;
        }
    }

    function closeGroup() {
        root.openGroup = "";
    }

    function applyOption(id) {
        if (root.openGroup === "folders")
            root.filterFolder = id;
        else if (root.openGroup === "types")
            root.filterType = id;
        root.openGroup = "";
        root.hiIndex = 0;
        root.cursorActive = false;
    }

    function removeSite() {
        if (root.siteEnabled)
            root.siteRemoved();
    }

    function move(delta) {
        const next = Logic.stepIndex(root.hiIndex, delta, root.filtered.length, false);
        if (next >= 0)
            root.hiIndex = next;
        root.showHighlight();
    }

    function showHighlight() {
        if (root.hiIndex >= 0 && root.hiIndex < root.filtered.length)
            list.positionViewAtIndex(root.hiIndex, ListView.Contain);
    }

    function openAt(index) {
        if (index < 0 || index >= root.filtered.length)
            return;
        root.hiIndex = index;
        root.itemOpened(root.filtered[index].id);
    }

    // Enter on the highlighted row: a login copies its password, a note opens.
    function smartEnter() {
        const item = root.filtered[root.hiIndex];
        if (!item)
            return;
        if (item.type === "note")
            root.itemOpened(item.id);
        else
            root.passwordCopied(item.id);
    }

    function cycleType(delta) {
        const types = ["", "login", "note"];
        var i = types.indexOf(root.filterType);
        i = (i + (delta > 0 ? 1 : -1) + types.length) % types.length;
        root.filterType = types[i];
        root.hiIndex = 0;
    }

    function currentItem() {
        return root.filtered[root.hiIndex] ?? null;
    }

    function copyPassword() {
        const item = root.currentItem();
        if (item && item.type === "login")
            root.passwordCopied(item.id);
    }

    function copyUser() {
        const item = root.currentItem();
        if (item && typeof item.user === "string" && item.user !== "")
            root.userCopied(item.user);
    }

    function copyTotp() {
        const item = root.currentItem();
        if (item && item.hasTotp === true)
            root.totpCopied(item.id);
    }

    function openCurrent() {
        const item = root.currentItem();
        if (item)
            root.itemOpened(item.id);
    }

    // New item: ask the service to show the type choice.
    function startNewItem() {
        root.chooserIndex = 0;
        root.newItemRequested();
    }

    // Keys while the type chooser is open: Up/Down/Tab toggle Login and Secure
    // Note, Enter picks, Escape closes. Any other key falls through.
    function handleChooserKey(event) {
        if (event.key === Qt.Key_Up || event.key === Qt.Key_Down || event.key === Qt.Key_Tab || event.key === Qt.Key_Backtab) {
            root.chooserIndex = root.chooserIndex === 0 ? 1 : 0;
            return true;
        }
        if (event.key === Qt.Key_Return || event.key === Qt.Key_Enter) {
            root.chooseType(root.chooserIndex === 0 ? "login" : "note");
            return true;
        }
        if (event.key === Qt.Key_Escape) {
            root.cancelTypeChoice();
            return true;
        }
        return false;
    }

    function chooseType(itemType) {
        root.createTypeChosen(itemType);
    }

    function cancelTypeChoice() {
        root.createChoiceCancelled();
    }

    // A printable character typed while the list has the focus has no list
    // action, so it goes to the search box instead. Chords and control keys
    // never count.
    function isPrintable(event) {
        if ((event.modifiers & (Qt.ControlModifier | Qt.AltModifier | Qt.MetaModifier)) !== 0)
            return false;
        const s = event.text ? String(event.text) : "";
        return s.length === 1 && s.charCodeAt(0) >= 0x20;
    }

    // Move the focus to the search box and append the typed character there.
    function typeIntoSearch(text) {
        root.filterText = root.filterText + text;
        root.hiIndex = 0;
        root.cursorActive = false;
        filterField.forceActiveFocus();
    }

    // Single dispatcher for the list keys. `listActive` is true when the
    // key catcher has the focus, so plain letters are shortcuts; otherwise the
    // search box is typing and only Alt+letter runs a shortcut.
    function handleListKey(event, listActive) {
        const alt = (event.modifiers & Qt.AltModifier) !== 0;
        if (root.choosingType && root.handleChooserKey(event)) {
            return true;
        } else if (event.key === Qt.Key_Up) {
            root.move(-1);
        } else if (event.key === Qt.Key_Down) {
            root.move(1);
        } else if (event.key === Qt.Key_PageUp) {
            root.move(-7);
        } else if (event.key === Qt.Key_PageDown) {
            root.move(7);
        } else if (event.key === Qt.Key_Home) {
            root.hiIndex = 0; root.showHighlight();
        } else if (event.key === Qt.Key_End) {
            root.hiIndex = Math.max(0, root.filtered.length - 1); root.showHighlight();
        } else if (event.key === Qt.Key_Left) {
            root.cycleType(-1);
        } else if (event.key === Qt.Key_Right) {
            root.cycleType(1);
        } else if (event.key === Qt.Key_Return || event.key === Qt.Key_Enter) {
            if (root.openGroup !== "")
                root.applyOption(root.currentOptions[root.optionIndex].id);
            else
                root.smartEnter();
        } else if (event.key === Qt.Key_Escape) {
            if (root.choosingType) {
                root.cancelTypeChoice();
            } else if (root.openGroup !== "") {
                root.closeGroup();
            } else if (root.filterText !== "") {
                root.filterText = "";
                root.hiIndex = 0;
            } else {
                root.closeRequested();
            }
        } else if ((event.modifiers & Qt.ControlModifier) && event.key === Qt.Key_C) {
            root.copyPassword();
        } else if ((event.modifiers & Qt.ControlModifier) && event.key === Qt.Key_U) {
            root.copyUser();
        } else if ((event.modifiers & Qt.ControlModifier) && event.key === Qt.Key_L) {
            root.lockRequested();
        } else if ((event.modifiers & Qt.ControlModifier) && event.key === Qt.Key_N) {
            root.startNewItem();
        } else if (event.key === Qt.Key_Backspace && root.filterText === "" && root.siteEnabled) {
            root.removeSite();
        } else if (listActive || alt) {
            const t = event.text ? String(event.text).toLowerCase() : "";
            // Copy shortcuts are single keys only while the list has the
            // focus; from the search box a printable key is text.
            if (listActive && (t === "y" || t === "p")) root.copyPassword();
            else if (listActive && (t === "u" || t === "c")) root.copyUser();
            else if (listActive && t === "m") root.copyTotp();
            else if (listActive && t === "e") root.openCurrent();
            else if (alt && t === "l") root.lockRequested();
            else if (alt && t === "r") root.syncRequested();
            else if (t === "f") root.toggleGroup("folders");
            else if (t === "t") root.toggleGroup("types");
            else if (t === "/") filterField.forceActiveFocus();
            else if (listActive && !alt && root.isPrintable(event)) root.typeIntoSearch(event.text);
            else return false;
        }
        return true;
    }

    // Keys the drawer takes while it is open.
    function handleDrawerKey(event) {
        if (event.key === Qt.Key_Up) {
            root.optionIndex = Math.max(0, root.optionIndex - 1);
        } else if (event.key === Qt.Key_Down) {
            root.optionIndex = Math.min(root.currentOptions.length - 1, root.optionIndex + 1);
        } else if (event.key === Qt.Key_Return || event.key === Qt.Key_Enter) {
            if (root.currentOptions.length > 0)
                root.applyOption(root.currentOptions[root.optionIndex].id);
        } else if (event.key === Qt.Key_Escape) {
            root.closeGroup();
        } else {
            return false;
        }
        return true;
    }

    function handleKey(event, listActive) {
        if (root.openGroup !== "" && !listActive)
            return root.handleDrawerKey(event);
        if (root.openGroup !== "" && listActive)
            return root.handleDrawerKey(event);
        return root.handleListKey(event, listActive);
    }

    onFilteredChanged: {
        root.hiIndex = Math.max(0, Logic.clampIndex(root.hiIndex, root.filtered.length));
    }

    implicitHeight: column.implicitHeight + Style.space(12)

    Column {
        id: column
        anchors.left: parent.left
        anchors.right: parent.right
        anchors.top: parent.top
        anchors.margins: Style.space(10)
        spacing: Style.space(8)

        // Search (42px) with a clear button when there is text.
        Rectangle {
            id: searchBox
            width: parent.width
            height: Style.space(42)
            radius: Style.cornerRadius
            color: filterField.activeFocus || filterField.text !== ""
                ? Theme.withAlpha(Theme.primary, 0.16) : Theme.surfaceContainerHigh
            border.width: 1
            border.color: filterField.activeFocus ? Theme.primary : Theme.withAlpha(Theme.surfaceText, 0.25)

            DSearchField {
                id: filterField
                objectName: "passmanFilter"
                anchors.left: parent.left
                anchors.right: clearButton.visible ? clearButton.left : parent.right
                anchors.verticalCenter: parent.verticalCenter
                anchors.leftMargin: Style.space(10)
                anchors.rightMargin: Style.space(6)
                height: parent.height
                placeholderText: "Search vault..."
                text: root.filterText
                ignoreUpDownKeys: true
                keyForwardTargets: [searchForwarder]
                onTextEdited: {
                    root.filterText = filterField.text;
                    root.hiIndex = 0;
                    root.cursorActive = false;
                }
            }

            PanelActionButton {
                id: clearButton
                objectName: "passmanSearchClear"
                anchors.right: parent.right
                anchors.rightMargin: Style.space(6)
                anchors.verticalCenter: parent.verticalCenter
                visible: filterField.text !== ""
                iconText: "\u{F0156}"
                fontSize: Style.space(14)
                size: Style.space(24)
                onClicked: root.filterText = ""
            }

            // Search-mode dispatcher: arrows and Ctrl/Alt chords only.
            Item {
                id: searchForwarder
                width: 0
                height: 0
                Keys.onPressed: event => {
                    const alt = (event.modifiers & Qt.AltModifier) !== 0;
                    const ctrl = (event.modifiers & Qt.ControlModifier) !== 0;
                    const isArrow = event.key === Qt.Key_Up || event.key === Qt.Key_Down
                        || event.key === Qt.Key_PageUp || event.key === Qt.Key_PageDown
                        || event.key === Qt.Key_Home || event.key === Qt.Key_End
                        || event.key === Qt.Key_Left || event.key === Qt.Key_Right;
                    if (event.key === Qt.Key_Down) {
                        if (root.openGroup !== "") {
                            event.accepted = root.handleDrawerKey(event);
                        } else if (!root.cursorActive) {
                            root.cursorActive = true;
                            keyCatcher.forceActiveFocus();
                            root.showHighlight();
                            event.accepted = true;
                        } else
                            event.accepted = root.handleListKey(event, false);
                        return;
                    }
                    if (isArrow || alt || ctrl || event.key === Qt.Key_Return || event.key === Qt.Key_Enter || event.key === Qt.Key_Escape || event.key === Qt.Key_Backspace) {
                        if (event.key === Qt.Key_Escape && root.openGroup !== "") {
                            event.accepted = root.handleDrawerKey(event);
                            return;
                        }
                        if (event.key === Qt.Key_Return || event.key === Qt.Key_Enter || event.key === Qt.Key_Escape) {
                            event.accepted = root.handleListKey(event, false) || event.accepted;
                            return;
                        }
                        event.accepted = root.handleListKey(event, false);
                    }
                }
            }
        }

        // New item type chooser, like the original Login / Secure Note row.
        Rectangle {
            id: newItemBanner
            objectName: "passmanNewItemChooser"
            visible: root.choosingType
            width: parent.width
            height: Style.space(42)
            radius: Style.cornerRadius
            color: Theme.withAlpha(Theme.primary, 0.16)
            border.width: 1
            border.color: Theme.primary

            Row {
                anchors.fill: parent
                anchors.leftMargin: Style.space(8)
                anchors.rightMargin: Style.space(8)
                spacing: Style.space(8)

                Text {
                    anchors.verticalCenter: parent.verticalCenter
                    textFormat: Text.PlainText
                    text: "New item:"
                    color: Theme.primary
                    font.family: Style.font.family
                    font.pixelSize: Style.font.bodySmall
                    font.bold: true
                }

                Button {
                    objectName: "passmanNewTypeLogin"
                    anchors.verticalCenter: parent.verticalCenter
                    text: root.chooserIndex === 0 ? "\u25B8 Login" : "Login"
                    iconText: "\u{F030B}"
                    fontFamily: "Symbols Nerd Font"
                    fontSize: Style.font.caption
                    iconSize: Style.font.caption
                    onClicked: root.chooseType("login")
                }

                Button {
                    objectName: "passmanNewTypeNote"
                    anchors.verticalCenter: parent.verticalCenter
                    text: root.chooserIndex === 1 ? "\u25B8 Secure Note" : "Secure Note"
                    iconText: "\u{F0219}"
                    fontFamily: "Symbols Nerd Font"
                    fontSize: Style.font.caption
                    iconSize: Style.font.caption
                    onClicked: root.chooseType("note")
                }

                Button {
                    objectName: "passmanNewTypeCancel"
                    anchors.verticalCenter: parent.verticalCenter
                    text: "Cancel"
                    fontSize: Style.font.caption
                    background: "transparent"
                    onClicked: root.cancelTypeChoice()
                }
            }
        }

        // Site banner (28px).
        Rectangle {
            id: siteBanner
            objectName: "passmanSiteChip"
            visible: root.siteEnabled && root.siteLabel !== ""
            width: parent.width
            height: Style.space(28)
            radius: Style.cornerRadius
            color: Theme.withAlpha(Theme.primary, 0.20)
            border.width: 1
            border.color: Theme.primary

            Row {
                anchors.fill: parent
                anchors.leftMargin: Style.space(8)
                anchors.rightMargin: Style.space(6)
                spacing: Style.space(6)

                Text {
                    anchors.verticalCenter: parent.verticalCenter
                    text: "\u{F0320}"
                    color: Theme.primary
                    font.family: "Symbols Nerd Font"
                    font.pixelSize: Style.font.caption
                }

                Text {
                    anchors.verticalCenter: parent.verticalCenter
                    width: parent.width - Style.space(30)
                    elide: Text.ElideRight
                    textFormat: Text.PlainText
                    text: "Matches site: " + root.siteLabel
                    color: Theme.primary
                    font.family: Style.font.family
                    font.pixelSize: Style.font.caption
                    font.bold: true
                }

                PanelActionButton {
                    id: siteDismiss
                    anchors.verticalCenter: parent.verticalCenter
                    iconText: "\u{F0156}"
                    fontSize: Style.font.caption
                    size: Style.space(18)
                    onClicked: root.removeSite()
                }
            }
        }

        PanelSeparator {
            width: parent.width
            visible: siteBanner.visible
        }

        // The list, fixed at 320px.
        Item {
            id: listBox
            width: parent.width
            height: Style.space(320)

            ListView {
                id: list
                objectName: "passmanList"
                anchors.fill: parent
                anchors.rightMargin: Style.space(10)
                visible: root.filtered.length > 0 && !root.loading
                clip: true
                model: root.filtered
                currentIndex: root.hiIndex
                spacing: Style.space(4)
                boundsBehavior: Flickable.StopAtBounds

                delegate: Components.ItemRow {
                    required property var modelData
                    required property int index
                    item: modelData
                    selected: root.cursorActive && index === root.hiIndex
                    rowIndex: index
                    onActivated: {
                        root.cursorActive = true;
                        root.openAt(index);
                    }
                }
            }

            // Empty overlay: loading, empty vault, or no match.
            Column {
                anchors.centerIn: parent
                spacing: Style.space(6)
                visible: root.loading || (root.filtered.length === 0 && root.error === "")

                Text {
                    anchors.horizontalCenter: parent.horizontalCenter
                    textFormat: Text.PlainText
                    text: root.loading ? "\u{F0450}"
                        : root.items.length === 0 ? "\u{F0780}" : "\u{F0361}"
                    color: Theme.surfaceVariantText
                    font.family: "Symbols Nerd Font"
                    font.pixelSize: Style.space(36)
                    horizontalAlignment: Text.AlignHCenter
                    transformOrigin: Item.Center

                    RotationAnimation on rotation {
                        running: root.loading
                        loops: Animation.Infinite
                        from: 0
                        to: 360
                        duration: 900
                    }
                }

                Text {
                    anchors.horizontalCenter: parent.horizontalCenter
                    textFormat: Text.PlainText
                    color: Theme.surfaceVariantText
                    font.family: Style.font.family
                    font.pixelSize: Style.space(14)
                    text: root.loading ? "Loading items…"
                        : root.items.length === 0 ? "Vault is empty"
                        : "No items match '" + root.filterText + "'"
                }
            }

            StyledText {
                objectName: "passmanCount"
                visible: root.error !== "" && !root.loading
                anchors.centerIn: parent
                width: parent.width
                horizontalAlignment: Text.AlignHCenter
                textFormat: Text.PlainText
                color: Theme.error
                font.pixelSize: Theme.fontSizeSmall
                text: root.error
            }
        }

        // Copy/reveal feedback.
        StyledText {
            objectName: "passmanStatus"
            width: parent.width
            visible: root.statusText !== ""
            textFormat: Text.PlainText
            color: root.statusIsError ? Theme.error : Theme.primary
            font.pixelSize: Theme.fontSizeSmall
            text: root.statusText
        }

        // Filter drawers (Folders / Types), height animation 130ms.
        Column {
            id: filterDrawer
            width: parent.width
            visible: root.openGroup !== ""
            clip: true
            height: root.openGroup === "" ? 0 : Style.space(30) + root.visibleRows * root.filterRowHeight

            Behavior on height { NumberAnimation { duration: 130; easing.type: Easing.OutQuad } }

            Row {
                width: parent.width
                height: Style.space(30)
                spacing: Style.space(8)

                Text {
                    anchors.verticalCenter: parent.verticalCenter
                    text: root.openGroup === "folders" ? "\u{F024B}" : "\u{F003B}"
                    color: Theme.primary
                    font.family: "Symbols Nerd Font"
                    font.pixelSize: Style.font.caption
                }

                Text {
                    anchors.verticalCenter: parent.verticalCenter
                    textFormat: Text.PlainText
                    text: root.openGroup === "folders" ? "FOLDERS" : "TYPES"
                    color: Theme.primary
                    font.family: Style.font.family
                    font.pixelSize: Style.font.caption
                    font.bold: true
                }

                Item { width: parent.width - Style.space(190); height: 1 }

                Text {
                    anchors.verticalCenter: parent.verticalCenter
                    visible: root.currentOptions.length > root.visibleRows
                    textFormat: Text.PlainText
                    text: root.currentOptions.length + " total"
                    color: Theme.surfaceVariantText
                    font.family: Style.font.family
                    font.pixelSize: Style.font.caption
                }
            }

            Flickable {
                id: optionFlick
                width: parent.width
                height: root.visibleRows * root.filterRowHeight
                contentWidth: width
                contentHeight: optionColumn.height
                clip: true
                boundsBehavior: Flickable.StopAtBounds

                function revealCursor() {
                    const y = root.optionIndex * root.filterRowHeight;
                    if (y < contentY)
                        contentY = y;
                    else if (y + root.filterRowHeight > contentY + height)
                        contentY = y + root.filterRowHeight - height;
                }

                onHeightChanged: revealCursor()

                Column {
                    id: optionColumn
                    width: optionFlick.width - Style.space(10)

                    Repeater {
                        model: root.currentOptions

                        delegate: Rectangle {
                            id: optionRow
                            required property var modelData
                            required property int index
                            width: optionColumn.width
                            height: root.filterRowHeight
                            radius: Style.cornerRadius
                            color: modelData.active ? Theme.withAlpha(Theme.primary, 0.20)
                                : index === root.optionIndex ? Theme.withAlpha(Theme.primary, 0.12)
                                : "transparent"
                            border.width: (modelData.active || index === root.optionIndex) ? 1 : 0
                            border.color: Theme.primary

                            MouseArea {
                                anchors.fill: parent
                                hoverEnabled: true
                                onEntered: root.optionIndex = index
                                onClicked: root.applyOption(modelData.id)
                            }

                            Row {
                                anchors.fill: parent
                                anchors.leftMargin: Style.space(10)
                                anchors.rightMargin: Style.space(10)
                                spacing: Style.space(8)

                                Text {
                                    anchors.verticalCenter: parent.verticalCenter
                                    text: modelData.icon
                                    color: modelData.active ? Theme.primary : Theme.surfaceVariantText
                                    font.family: "Symbols Nerd Font"
                                    font.pixelSize: Style.font.body
                                }

                                Text {
                                    anchors.verticalCenter: parent.verticalCenter
                                    width: parent.width - Style.space(50)
                                    elide: Text.ElideRight
                                    textFormat: Text.PlainText
                                    text: modelData.label
                                    color: modelData.active ? Theme.primary : Theme.surfaceText
                                    font.family: Style.font.family
                                    font.pixelSize: Style.font.bodySmall
                                    font.bold: modelData.active
                                }

                                Text {
                                    anchors.verticalCenter: parent.verticalCenter
                                    visible: modelData.active
                                    text: "\u{F012C}"
                                    color: Theme.primary
                                    font.family: "Symbols Nerd Font"
                                    font.pixelSize: Style.font.bodySmall
                                }
                            }
                        }
                    }
                }
            }
        }

        // Filter bar: two equal 58px tiles.
        Row {
            width: parent.width
            spacing: Style.space(8)

            Components.FilterTile {
                objectName: "passmanFolderFilter"
                width: (parent.width - Style.space(8)) / 2
                glyph: "\u{F024B}"
                name: "Folders"
                value: root.folderValue
                open: root.openGroup === "folders"
                onClicked: root.toggleGroup("folders")
            }

            Components.FilterTile {
                objectName: "passmanTypeFilter"
                width: (parent.width - Style.space(8)) / 2
                glyph: "\u{F003B}"
                name: "Types"
                value: root.typeValue
                open: root.openGroup === "types"
                onClicked: root.toggleGroup("types")
            }
        }
    }

    // The list key catcher: holds the focus once Down leaves the search box.
    Item {
        id: keyCatcher
        width: 0
        height: 0
        Keys.onPressed: event => {
            if (root.handleKey(event, true))
                event.accepted = true;
        }
    }

    Keys.onPressed: event => {
        if (root.handleKey(event, keyCatcher.activeFocus))
            event.accepted = true;
    }
}

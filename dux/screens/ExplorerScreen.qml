// Derived from coldi1337/dms-bitwarden-cli@fae8cc8 Panel.qml explorer view (MIT). See dux/THIRD-PARTY-NOTICES.md.
// The vault list: a search field, the site filter chip, an "N of M" count, a
// DListView of ItemRow and the loading/empty overlays. The focus stays in the
// search field; Up/Down/PageUp/PageDown move the highlight.
pragma ComponentBehavior: Bound

import QtQuick
import qs.Common
import qs.DCommon.Widgets
import "../PassmanProtocol.js" as Logic
import "../components" as Components

Item {
    id: root

    property var items: []
    property string hint: ""
    property bool siteEnabled: false
    property bool loading: false
    property string error: ""
    property string statusText: ""
    property bool statusIsError: false

    signal itemOpened(string itemId)
    signal siteRemoved()
    signal passwordCopied(string itemId)
    signal userCopied(string text)
    signal closeRequested()

    property string filterText: ""
    property int hiIndex: 0

    readonly property var filtered: Logic.filterItems(root.items, root.filterText, root.siteEnabled)
    readonly property string siteLabel: Logic.hintText(root.hint)

    function focusInitial() {
        filterField.forceActiveFocus();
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

    function focusAt(index) {
        if (index < 0 || index >= root.filtered.length)
            return;
        root.hiIndex = index;
        root.showHighlight();
    }

    onFilteredChanged: {
        root.hiIndex = Math.max(0, Logic.clampIndex(root.hiIndex, root.filtered.length));
    }

    // One dispatcher for the explorer. The search field forwards its keys
    // here, and the screen root uses the same function when a row has focus.
    function handleKey(event) {
        if (event.key === Qt.Key_Up) {
            root.move(-1);
        } else if (event.key === Qt.Key_Down) {
            root.move(1);
        } else if (event.key === Qt.Key_PageUp) {
            root.move(-7);
        } else if (event.key === Qt.Key_PageDown) {
            root.move(7);
        } else if (event.key === Qt.Key_Home) {
            root.focusAt(0);
        } else if (event.key === Qt.Key_End) {
            root.focusAt(root.filtered.length - 1);
        } else if (event.key === Qt.Key_Return || event.key === Qt.Key_Enter) {
            root.openAt(root.hiIndex);
        } else if (event.matches(StandardKey.Copy)) {
            const item = root.filtered[root.hiIndex];
            if (item && item.type === "login")
                root.passwordCopied(item.id);
        } else if (event.key === Qt.Key_U && (event.modifiers & Qt.ControlModifier)) {
            const item = root.filtered[root.hiIndex];
            if (item && typeof item.user === "string")
                root.userCopied(item.user);
        } else if (event.key === Qt.Key_Backspace && filterField.text === "" && root.siteEnabled) {
            root.removeSite();
        } else if (event.key === Qt.Key_Escape) {
            if (filterField.text !== "") {
                filterField.text = "";
            } else {
                root.closeRequested();
            }
        } else {
            return false;
        }
        return true;
    }

    Keys.onPressed: event => {
        if (root.handleKey(event))
            event.accepted = true;
    }

    implicitHeight: column.implicitHeight + Theme.spacingS * 2

    Column {
        id: column
        anchors.left: parent.left
        anchors.right: parent.right
        anchors.top: parent.top
        anchors.margins: Theme.spacingS

        DSearchField {
            id: filterField
            objectName: "passmanFilter"
            width: parent.width
            placeholderText: "Filter by name or user"
            text: root.filterText
            ignoreUpDownKeys: true
            keyForwardTargets: [keyCatcher]
            onTextEdited: {
                root.filterText = filterField.text;
                root.hiIndex = 0;
            }
            onAccepted: root.openAt(root.hiIndex)
            Keys.onPressed: event => {
                if (event.key === Qt.Key_Backspace && filterField.text === "" && root.siteEnabled) {
                    root.removeSite();
                    event.accepted = true;
                }
            }
        }

        // A hidden catcher so the search field can forward Up/Down and chords.
        Item {
            id: keyCatcher
            width: 0
            height: 0
            Keys.onPressed: event => {
                if (root.handleKey(event))
                    event.accepted = true;
            }
        }

        Row {
            id: chipRow
            visible: root.siteEnabled && root.siteLabel !== ""
            spacing: Theme.spacingXS

            DDetailChip {
                objectName: "passmanSiteChip"
                label: "Site"
                value: root.siteLabel
            }

            DIconButton {
                objectName: "passmanSiteRemove"
                anchors.verticalCenter: parent.verticalCenter
                iconName: "close"
                size: "s"
                onClicked: root.removeSite()
            }
        }

        StyledText {
            objectName: "passmanCount"
            width: parent.width
            textFormat: Text.PlainText
            color: root.error !== "" ? Theme.error : Theme.surfaceVariantText
            font.pixelSize: Theme.fontSizeSmall
            text: root.error !== "" ? root.error
                : root.loading ? "Loading…"
                : root.filtered.length + " of " + root.items.length
        }

        // Copy/reveal feedback from the service (Ctrl+C, Ctrl+U, Enter).
        StyledText {
            objectName: "passmanStatus"
            width: parent.width
            visible: root.statusText !== ""
            textFormat: Text.PlainText
            color: root.statusIsError ? Theme.error : Theme.primary
            font.pixelSize: Theme.fontSizeSmall
            text: root.statusText
        }

        Item {
            id: listBox
            width: parent.width
            height: Math.min(list.contentHeight, 420)
            clip: true

            DListView {
                id: list
                objectName: "passmanList"
                anchors.fill: parent
                visible: root.filtered.length > 0 && !root.loading
                model: root.filtered
                currentIndex: root.hiIndex
                spacing: Theme.spacingXS

                delegate: Components.ItemRow {
                    required property var modelData
                    required property int index

                    item: modelData
                    selected: index === root.hiIndex
                    rowIndex: index
                    onActivated: root.openAt(index)
                }
            }

            Column {
                anchors.centerIn: parent
                spacing: Theme.spacingS
                visible: root.loading

                DLoadingIndicator {
                    anchors.horizontalCenter: parent.horizontalCenter
                    size: 36
                    running: root.loading
                }

                StyledText {
                    anchors.horizontalCenter: parent.horizontalCenter
                    textFormat: Text.PlainText
                    color: Theme.surfaceVariantText
                    text: "Loading…"
                }
            }

            StyledText {
                objectName: "passmanEmpty"
                anchors.centerIn: parent
                visible: !root.loading && root.filtered.length === 0 && root.error === ""
                textFormat: Text.PlainText
                color: Theme.surfaceVariantText
                text: root.items.length === 0 ? "No items" : "No items match"
            }
        }
    }
}

import QtQuick
import QtQuick.Templates as T
import qs.Common

// Test stub that follows Dux's DTextField: a plain Item root that holds a
// T.TextField. The root's forceActiveFocus() focuses the inner field. Every key
// is forwarded to `keyForwardTargets` first (the real DTextField forwards the
// Up/Down arrows and the Ctrl/Alt/Meta chords); a target that accepts the key
// stops it, so the explorer's single dispatcher sees it.
Item {
    id: root

    property alias text: input.text
    property alias echoMode: input.echoMode
    property alias maximumLength: input.maximumLength
    property alias validator: input.validator
    property string placeholderText: ""
    property bool showClearButton: false
    property bool ignoreUpDownKeys: false
    property bool ignoreLeftRightKeys: false
    property bool ignoreTabKeys: false
    property var keyForwardTargets: []

    signal textEdited
    signal accepted

    implicitWidth: 200
    implicitHeight: 28

    function forceActiveFocus() {
        input.forceActiveFocus();
    }

    onActiveFocusChanged: {
        if (activeFocus)
            forceActiveFocus();
    }

    T.TextField {
        id: input
        background: null
        padding: 0
        anchors.fill: parent
        color: Theme.surfaceText
        selectionColor: Theme.primary
        selectedTextColor: Theme.primaryText
        font.pixelSize: Theme.fontSizeMedium
        onTextChanged: root.textEdited()
        onAccepted: root.accepted()
        Keys.onPressed: event => {
            for (var i = 0; i < root.keyForwardTargets.length; i++) {
                if (root.keyForwardTargets[i])
                    root.keyForwardTargets[i].Keys.pressed(event);
                if (event.accepted)
                    return;
            }
        }
    }

    // A placeholder that stays visible while the field is focused, like the
    // Material text field the real Dux draws. T.TextField hides its own
    // placeholder on focus, so draw it here instead.
    Text {
        anchors.fill: parent
        verticalAlignment: Text.AlignVCenter
        text: root.placeholderText
        visible: input.text === "" && root.placeholderText !== ""
        color: Theme.withAlpha(Theme.surfaceVariantText, 0.55)
        font.pixelSize: Theme.fontSizeMedium
        font.family: Theme.fontFamily
        elide: Text.ElideRight
    }
}

// Derived from coldi1337/dms-bitwarden-cli@fae8cc8 DmsUi/Button.qml (MIT). See dux/THIRD-PARTY-NOTICES.md.
import QtQuick
import "."

// One clickable control for the kit: icon and/or text, optional border, the
// shared fill and border tokens for hover, focus, selected and pressed. This
// port keeps the upstream public surface but paints its own surface instead of
// wrapping a native button, so it runs in Dux and in the offscreen tests alike.
BorderSurface {
    id: root

    property string text: ""
    property string iconText: ""
    property string tooltipText: ""

    property bool selected: false
    property bool active: false
    property bool hasCursor: false
    property bool focusable: false
    property bool bordered: false
    // Kept so callers and the view tests can tell a button from a text row.
    property string variant: ""

    property color foreground: DmsColor.foreground
    property color background: "transparent"
    property color accent: DmsColor.accent

    property string fontFamily: Style.font.family
    property real fontSize: Style.font.body
    property real iconSize: Style.font.icon
    property real iconRotation: 0
    property bool iconSpinning: false
    property real horizontalPadding: Style.spacing.controlPaddingX
    property real verticalPadding: Style.spacing.controlPaddingY
    property bool leftAlign: false

    leftPadding: horizontalPadding
    rightPadding: horizontalPadding
    topPadding: verticalPadding
    bottomPadding: verticalPadding

    property color tooltipBackground: DmsColor.tooltip.background
    property color tooltipForeground: DmsColor.tooltip.text
    property color tooltipBorder: DmsColor.tooltip.border

    signal clicked()
    signal rightClicked()
    signal hovered(bool isHovered)

    activeFocusOnTab: focusable
    Keys.onReturnPressed: if (focusable) root.clicked()
    Keys.onEnterPressed: if (focusable) root.clicked()
    Keys.onSpacePressed: if (focusable) root.clicked()

    implicitWidth: row.implicitWidth + horizontalPadding * 2 + 2
    implicitHeight: row.implicitHeight + verticalPadding * 2 + 2
    radius: Style.cornerRadius

    readonly property bool _hot: hover.hovered || hasCursor
    readonly property bool _showFocusRing: focusable && activeFocus
    readonly property color _selectedColor: Style.selectedStateColor(root.foreground, root.accent)
    readonly property var _borderSpec: _showFocusRing ? Border.controlSpec("focus", root.foreground, root.accent)
        : _hot ? Border.controlSpec("hover-cursor", root.foreground, root.accent)
        : (selected || active) ? Border.controlSpec("selected", root.foreground, root.accent)
        : bordered ? Border.controlSpec("normal", root.foreground, root.accent)
        : Border.none()

    color: _showFocusRing ? Style.focusFillFor(root.foreground, root.accent)
        : _hot ? Style.hoverFillFor(root.foreground, root.accent)
        : (selected || active) ? Style.selectedFillFor(root.foreground, root.accent)
        : root.background
    borderSpec: _borderSpec

    Behavior on color { ColorAnimation { duration: 60 } }

    Row {
        id: row
        anchors.verticalCenter: parent.verticalCenter
        anchors.left: root.leftAlign ? parent.left : undefined
        anchors.leftMargin: root.leftAlign ? root.contentLeftInset : 0
        anchors.horizontalCenter: root.leftAlign ? undefined : parent.horizontalCenter
        spacing: Style.spacing.controlGap

        Text {
            textFormat: Text.PlainText
            visible: root.iconText !== ""
            text: root.iconText
            color: (root.selected || root.active) ? root._selectedColor : root.foreground
            font.family: root.fontFamily
            font.pixelSize: root.iconSize
            anchors.verticalCenter: parent.verticalCenter
        }

        Text {
            textFormat: Text.PlainText
            visible: root.text !== ""
            text: root.text
            color: (root.selected || root.active) ? root._selectedColor : root.foreground
            font.family: root.fontFamily
            font.pixelSize: root.fontSize
            font.bold: root.selected
            anchors.verticalCenter: parent.verticalCenter
        }
    }

    HoverHandler {
        id: hover
        onHoveredChanged: root.hovered(hover.hovered)
    }

    MouseArea {
        anchors.fill: parent
        acceptedButtons: Qt.LeftButton
        onClicked: {
            if (root.focusable)
                root.forceActiveFocus();
            root.clicked();
        }
    }

    MouseArea {
        anchors.fill: parent
        acceptedButtons: Qt.RightButton
        onClicked: root.rightClicked()
    }

    PanelToolTip {
        visible: root.tooltipText !== "" && hover.hovered
        text: root.tooltipText
        fontFamily: root.fontFamily
    }
}

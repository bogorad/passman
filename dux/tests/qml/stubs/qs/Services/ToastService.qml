pragma Singleton

import QtQuick

// Test stub: records every toast so a test can check the fixed text.
QtObject {
    property var infos: []
    property var errors: []
    property var warnings: []

    function reset() {
        infos = [];
        errors = [];
        warnings = [];
    }
    function showInfo(message) { infos = infos.concat([message]); }
    function showError(message) { errors = errors.concat([message]); }
    function showWarning(message) { warnings = warnings.concat([message]); }
    function showToast(message, level) { infos = infos.concat([message]); }
}

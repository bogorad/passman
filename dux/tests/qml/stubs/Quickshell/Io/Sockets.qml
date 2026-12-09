pragma Singleton

import QtQuick

// Test registry so a test can reach the Socket the service created.
QtObject {
    property var list: []

    function reset() { list = []; }
    function register(s) { list = list.concat([s]); }
    function unregister(s) { list = list.filter(function (x) { return x !== s; }); }
    function last() { return list.length > 0 ? list[list.length - 1] : null; }
}

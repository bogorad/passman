pragma Singleton

import QtQuick

QtObject {
    signal detached(var command)

    // A test may change this. The service dials when it is set.
    property string runtimeDir: "/run/user/test"

    function env(name) {
        return name === "XDG_RUNTIME_DIR" ? runtimeDir : "";
    }

    function execDetached(command) {
        detached(command);
    }
}

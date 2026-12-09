import QtQuick

// Test stub of Quickshell.Io Process. It runs nothing. It records the command
// and stdin, and a test emits exited with __exit(code).
Item {
    id: proc
    property var command: []
    property bool running: false
    property bool stdinEnabled: false
    property var stdout: null
    property int runIndex: -1

    signal started
    signal exited(int exitCode)

    function write(data) {
        ProcLog.write(proc.runIndex, data);
    }

    function __exit(code) {
        proc.running = false;
        proc.exited(code);
    }

    onRunningChanged: {
        if (running) {
            proc.runIndex = ProcLog.start(proc);
            started();
        }
    }
}

import QtQuick

// Test stub of Quickshell.Io Socket. It never dials by itself; setting
// connected emits connectionStateChanged, and __feed() pushes a broker line.
Item {
    id: sock
    property string path: ""
    property var parser: null
    property bool connected: false
    property var writes: []

    signal connectionStateChanged
    signal error(var err)

    function write(data) {
        writes = writes.concat([data]);
    }
    function flush() {
    }
    function __connect() {
        connected = true;
    }
    function __disconnect() {
        connected = false;
    }
    function __feed(line) {
        if (parser)
            parser.read(line);
    }

    onConnectedChanged: sock.connectionStateChanged()

    Component.onCompleted: Sockets.register(sock)
    Component.onDestruction: Sockets.unregister(sock)
}

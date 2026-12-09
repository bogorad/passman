pragma Singleton

import QtQuick

// Records every Process run: its command, its stdin and the item itself.
QtObject {
    property var runs: []

    function reset() { runs = []; }

    function start(proc) {
        const run = { command: proc.command, stdin: "", proc: proc };
        runs = runs.concat([run]);
        return runs.length - 1;
    }

    function write(index, data) {
        if (index < 0 || index >= runs.length)
            return;
        const run = runs[index];
        run.stdin = run.stdin + data;
        runs = runs.slice();
    }

    function last() {
        return runs.length > 0 ? runs[runs.length - 1] : null;
    }

    function commandIs(index, prefix) {
        const cmd = runs[index].command;
        for (let i = 0; i < prefix.length; i++) {
            if (cmd[i] !== prefix[i])
                return false;
        }
        return true;
    }
}

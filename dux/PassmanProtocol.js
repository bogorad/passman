.pragma library

// Pure protocol helpers for the Passman Dux plugin. No QML types, so Node can
// test this exact file (dux/tests/protocol.test.cjs loads it). Dux is UI only:
// it parses broker lines, builds Dux lines, and turns codes into fixed text.
// It never runs `rbw` and never holds a password it did not ask to reveal.

var VERSION = "passman-dux/9";

// Fixed lines of the approval screen.
var OTP_LINE = "Fill one-time code";
var TOTP_LINE = "The one-time code goes to the clipboard.";
var JEV_LINE = "Field roles from Jev.";
var OVERWRITE_WARNING = "Warning: this fill can overwrite values that are already in the form.";
var TOTP_FAILED = "One-time code not copied.";

var HEX = "0123456789abcdef";

var CLEAR_OPTIONS = [
    { label: "Never", value: "never" },
    { label: "10 seconds", value: "10" },
    { label: "20 seconds", value: "20" },
    { label: "30 seconds", value: "30" },
    { label: "1 minute", value: "60" },
    { label: "2 minutes", value: "120" },
    { label: "5 minutes", value: "300" }
];

var EXPLORER_ERROR_CODES = ["vault-locked", "unavailable", "busy", "item-not-found", "field-not-found", "too-large", "no-password", "clipboard-unavailable", "no-totp", "sync-failed", "reprompt-required"];
var RESULT_CODES = ["approved", "denied", "wrong-pin", "rate-limited", "sleep-watch-unavailable", "cancelled"];

// ---- ids -----------------------------------------------------------------

function newId() {
    var bytes = null;
    try {
        if (typeof crypto !== "undefined" && crypto && crypto.getRandomValues) {
            bytes = new Uint8Array(16);
            crypto.getRandomValues(bytes);
        }
    } catch (e) {
        bytes = null;
    }
    var out = "";
    for (var i = 0; i < 16; i++) {
        var b = bytes ? bytes[i] : Math.floor(Math.random() * 256);
        out += HEX.charAt(b >> 4) + HEX.charAt(b & 15);
    }
    return out;
}

function isId(value) {
    return typeof value === "string" && /^[0-9a-f]{32}$/.test(value);
}

// ---- small checks --------------------------------------------------------

function optString(value) {
    return typeof value === "string" ? value : null;
}

function isInt(value) {
    return typeof value === "number" && isFinite(value) && Math.floor(value) === value;
}

function isBool(value) {
    return typeof value === "boolean";
}

function isObject(value) {
    return value !== null && typeof value === "object" && !Array.isArray(value);
}

// True when every key of `obj` is in `allowed`. With `required`, every name in
// that list must also be present.
function fieldsAllowed(obj, allowed, required) {
    var keys = Object.keys(obj);
    for (var i = 0; i < keys.length; i++) {
        if (allowed.indexOf(keys[i]) < 0)
            return false;
    }
    if (required) {
        for (var j = 0; j < required.length; j++) {
            if (!Object.prototype.hasOwnProperty.call(obj, required[j]))
                return false;
        }
    }
    return true;
}

// ---- clipboard clear setting --------------------------------------------

// Setting value ("never", "10", ...) to whole seconds. Unknown or missing
// values give the default of 30 s.
function clearSeconds(setting) {
    if (setting === "never")
        return 0;
    var allowed = { "10": 1, "20": 1, "30": 1, "60": 1, "120": 1, "300": 1 };
    var key = String(setting);
    return allowed[key] ? parseInt(key, 10) : 30;
}

function clearDelayMs(setting) {
    return clearSeconds(setting) * 1000;
}

// The value sent in hello/settings: 0 (never) or one of 10..300.
function clipboardClearValue(setting) {
    return clearSeconds(setting);
}

// ---- text tables ---------------------------------------------------------

// "Passman error: <code>" with the code limited to [a-z-].
function unknownText(code) {
    var safe = String(code === undefined || code === null ? "" : code).replace(/[^a-z-]/g, "");
    return "Passman error: " + safe;
}

function errorText(code) {
    switch (code) {
    case "vault-locked":
        return "Vault is locked";
    case "busy":
        return "Broker is busy, try again";
    case "item-not-found":
        return "Item not found";
    case "too-large":
        return "Too large to show";
    case "field-not-found":
        return "Field changed — reopen the item";
    case "no-password":
        return "No password in the vault";
    case "clipboard-unavailable":
        return "Clipboard unavailable";
    case "no-totp":
        return "No one-time code in the vault";
    case "sync-failed":
        return "Sync failed";
    case "reprompt-required":
        return "This item asks for the master password again; open it in Bitwarden.";
    case "unavailable":
        return "Broker unavailable";
    case "not-editable":
        return "This item cannot be edited here.";
    case "conflict":
        return "The item changed elsewhere. Reload it.";
    case "conflict-reload":
        return "The item changed elsewhere. It was reloaded; open it again.";
    case "saved-with-warning":
        return "Saved, but the vault did not refresh. Run Sync.";
    case "forbidden":
        return "The server refused this edit.";
    case "generated-not-found":
        return "The generated password is gone. Generate again.";
    case "invalid-request":
        return "The edit was not valid.";
    case "nothing-changed":
        return "No changes to save.";
    case "cancelled":
        return "The request was cancelled.";
    case "dux-unavailable":
        return "Dux is not connected.";
    }
    return unknownText(code);
}

// Text of a create or delete success warning: the write happened but the vault
// did not refresh, or the new item produced no row.
function warningText(code) {
    switch (code) {
    case "saved-with-warning":
        return "Saved, but the vault did not refresh. Run Sync.";
    case "created-no-row":
        return "Created. Run Sync to see it.";
    case "deleted-with-warning":
        return "Moved to the trash, but the vault did not refresh. Run Sync.";
    }
    return "Saved. Run Sync to see it.";
}

// Text of one notice. `notice` is a parsed notice message.
function noticeText(notice) {
    if (notice === null || typeof notice !== "object")
        return "";
    switch (notice.code) {
    case "fill-done":
        return notice.status === "partial" ? "Partly filled: " + notice.item : "Filled: " + notice.item;
    case "fill-failed":
        return "Fill did not complete: " + notice.item;
    case "totp-copied":
        return notice.clearAfter ? "One-time code copied. Clears in " + notice.clearAfter + " s." : "One-time code copied.";
    case "totp-failed":
        return TOTP_FAILED;
    case "otp-continued":
        return "One-time code filled for " + notice.item;
    case "locked":
        return "Vault locked.";
    }
    return unknownText(notice.code);
}

// Text of one prompt-result. `retryAfter` is seconds; it is present only while
// the attempt delay runs, so the text names the wait.
function promptResultText(result, retryAfter) {
    switch (result) {
    case "approved":
        return "Approved";
    case "denied":
        return "Denied.";
    case "wrong-pin":
        return retryAfter ? "Wrong PIN. Try again in " + retryAfter + " s." : "Wrong PIN.";
    case "rate-limited":
        return retryAfter ? "Too many attempts. Try again in " + retryAfter + " s." : "Too many attempts. Try again later.";
    case "sleep-watch-unavailable":
        return "Approval is unavailable right now.";
    case "cancelled":
        return "The request was cancelled.";
    }
    return unknownText(result);
}

// Status line of the panel header.
function connectionText(state) {
    switch (state) {
    case "connected":
        return "Connected";
    case "locked":
        return "Vault locked";
    case "pin-needed":
        return "PIN needed";
    case "pin-given":
        return "PIN given";
    case "not-connected":
        return "Not connected";
    case "version-mismatch":
        return "Version mismatch";
    }
    return unknownText(state);
}

// ---- URL and filter helpers ---------------------------------------------

// Host and any non-default port of an HTTP(S) URL, lower-case, for the chip.
function hintText(hint) {
    if (typeof hint !== "string")
        return "";
    var m = /^(https?):\/\/([^\/?#]*)/i.exec(hint.trim());
    if (!m)
        return "";
    var scheme = m[1].toLowerCase();
    var authority = m[2];
    var at = authority.lastIndexOf("@");
    if (at >= 0)
        authority = authority.substring(at + 1);
    var pm = /^(\[[^\]]*\]|[^:]*)(?::(\d*))?$/.exec(authority);
    if (!pm || pm[1] === "")
        return "";
    var port = pm[2] ? parseInt(pm[2], 10) : 0;
    if ((scheme === "http" && port === 80) || (scheme === "https" && port === 443))
        port = 0;
    return pm[1].toLowerCase() + (port ? ":" + port : "");
}

function firstUriHost(item) {
    if (item === null || typeof item !== "object" || !Array.isArray(item.uris))
        return "";
    for (var i = 0; i < item.uris.length; i++) {
        var host = hintText(item.uris[i]);
        if (host !== "")
            return host;
    }
    return "";
}

// Second line of a list row: user, else the first URI host, else the folder.
function itemSubtitle(item) {
    if (item === null || typeof item !== "object")
        return "";
    if (typeof item.user === "string" && item.user !== "")
        return item.user;
    var host = firstUriHost(item);
    if (host !== "")
        return host;
    if (typeof item.folder === "string")
        return item.folder;
    return "";
}

// A Symbols Nerd Font glyph for the item type (login or note).
function typeGlyph(type) {
    return type === "note" ? "\u{F0219}" : "\u{F030B}";
}

// Human label of an item type.
function typeLabel(type) {
    return type === "note" ? "Secure Note" : "Login";
}

// A one-time code split for reading: "123 456" for six digits, "1234 5678"
// for eight. Any other length is shown as is.
function formatCode(code) {
    if (typeof code !== "string")
        return "";
    if (code.length === 6)
        return code.substring(0, 3) + " " + code.substring(3);
    if (code.length === 8)
        return code.substring(0, 4) + " " + code.substring(4);
    return code;
}

function folderTag(item) {
    return item !== null && typeof item === "object" && typeof item.folder === "string" ? item.folder : "";
}

// The "Site" tag shows only when the broker matched the item to the hint.
function siteTag(item) {
    return item !== null && typeof item === "object" && item.hintMatch === true ? "Site" : "";
}

// Distinct folder names, sorted, from a list of items.
function folderList(items) {
    var seen = {};
    var out = [];
    var list = Array.isArray(items) ? items : [];
    for (var i = 0; i < list.length; i++) {
        var f = list[i] && typeof list[i].folder === "string" ? list[i].folder : "";
        if (f !== "" && !seen[f]) {
            seen[f] = true;
            out.push(f);
        }
    }
    out.sort(function (a, b) { return a.toLowerCase() < b.toLowerCase() ? -1 : a.toLowerCase() > b.toLowerCase() ? 1 : 0; });
    return out;
}

// Filter rows by site hint (hintMatch), text (name or user), folder and type.
// An empty folder or type means "all". Types are "login" and "note".
function filterVault(items, text, siteOn, folder, type) {
    var list = filterItems(items, text, siteOn);
    var out = [];
    for (var i = 0; i < list.length; i++) {
        var item = list[i];
        if (folder && (typeof item.folder !== "string" || item.folder !== folder))
            continue;
        if (type && item.type !== type)
            continue;
        out.push(item);
    }
    return out;
}

// Filter rows. When `siteOn` is true the chip is on: only hintMatch items
// remain, and the text searches inside that set. The text is a case-
// insensitive substring of the name or the user.
function filterItems(items, text, siteOn) {
    var list = Array.isArray(items) ? items : [];
    var base = list;
    if (siteOn) {
        base = [];
        for (var i = 0; i < list.length; i++) {
            if (list[i] && list[i].hintMatch === true)
                base.push(list[i]);
        }
    }
    var f = (text || "").trim().toLowerCase();
    if (f === "")
        return base;
    var out = [];
    for (var j = 0; j < base.length; j++) {
        var item = base[j];
        var name = typeof item.name === "string" ? item.name.toLowerCase() : "";
        var user = typeof item.user === "string" ? item.user.toLowerCase() : "";
        if (name.indexOf(f) >= 0 || user.indexOf(f) >= 0)
            out.push(item);
    }
    return out;
}

function siteMatchCount(items) {
    var n = 0;
    var list = Array.isArray(items) ? items : [];
    for (var i = 0; i < list.length; i++) {
        if (list[i] && list[i].hintMatch === true)
            n++;
    }
    return n;
}

function sortItems(items) {
    return items.slice().sort(function (a, b) {
        var an = String(a.name).toLowerCase();
        var bn = String(b.name).toLowerCase();
        return an < bn ? -1 : an > bn ? 1 : 0;
    });
}

// ---- detail rows ---------------------------------------------------------

// Name of a custom field row; a field without a name gets its position.
function fieldLabel(field) {
    if (field && typeof field.name === "string" && field.name !== "")
        return field.name;
    return "Field " + ((field ? field.index : 0) + 1);
}

// Clipboard mode per field kind. Plain kinds copy locally with wl-copy;
// secret kinds go to the broker through `copy` (never copied locally).
function copyMode(kind) {
    switch (kind) {
    case "name":
    case "user":
    case "folder":
    case "uri":
        return "plain";
    }
    return "sensitive";
}

// wl-copy arguments after the command. The value goes on stdin, never here.
function copyArgs(mode) {
    return mode === "plain" ? ["--type", "text/plain"] : ["--sensitive", "--type", "text/plain"];
}

// Rows of the detail screen in keyboard order: name, username and password
// (login), the one-time code (login with TOTP), each URI, folder, notes (when
// the details are loaded) and each custom field. `index` counts URIs or custom
// fields.
function detailRows(type, uriCount, fieldCount, hasDetails, hasTotp) {
    var login = type === "login";
    var rows = [];
    if (login) {
        rows.push({ kind: "user", index: 0 });
        rows.push({ kind: "password", index: 0 });
        if (hasTotp === true)
            rows.push({ kind: "totp", index: 0 });
    }
    for (var i = 0; i < uriCount; i++)
        rows.push({ kind: "uri", index: i });
    rows.push({ kind: "folder", index: 0 });
    if (hasDetails)
        rows.push({ kind: "notes", index: 0 });
    for (var j = 0; j < fieldCount; j++)
        rows.push({ kind: "field", index: j });
    return rows;
}

// ---- keyboard index helpers ---------------------------------------------

function stepIndex(current, delta, count, wrap) {
    if (typeof count !== "number" || count <= 0)
        return -1;
    var cur = typeof current === "number" && current === current ? Math.floor(current) : 0;
    if (cur < 0)
        cur = 0;
    if (cur > count - 1)
        cur = count - 1;
    var next = cur + (typeof delta === "number" ? Math.floor(delta) : 0);
    if (wrap)
        return ((next % count) + count) % count;
    return Math.max(0, Math.min(count - 1, next));
}

function clampIndex(index, count) {
    if (typeof count !== "number" || count <= 0)
        return -1;
    if (typeof index !== "number" || !(index >= 0))
        return 0;
    return Math.min(Math.floor(index), count - 1);
}

// ---- parse broker lines --------------------------------------------------

function normalizeItem(raw) {
    if (!isObject(raw))
        return null;
    if (!fieldsAllowed(raw, ["id", "type", "name", "user", "folder", "uris", "hintMatch", "hasPassword", "hasTotp"], ["id", "name"]))
        return null;
    if (typeof raw.id !== "string" || raw.id === "" || typeof raw.name !== "string")
        return null;
    var uris = [];
    if (Array.isArray(raw.uris)) {
        for (var i = 0; i < raw.uris.length; i++) {
            if (typeof raw.uris[i] === "string")
                uris.push(raw.uris[i]);
        }
    }
    var type = raw.type === undefined ? "login" : raw.type;
    if (type !== "login" && type !== "note")
        return null;
    if (raw.hintMatch !== undefined && !isBool(raw.hintMatch))
        return null;
    if (raw.hasPassword !== undefined && !isBool(raw.hasPassword))
        return null;
    if (raw.hasTotp !== undefined && !isBool(raw.hasTotp))
        return null;
    return {
        id: raw.id,
        type: type,
        name: raw.name,
        user: optString(raw.user),
        folder: optString(raw.folder),
        uris: uris,
        hintMatch: raw.hintMatch === true,
        hasPassword: raw.hasPassword === true,
        hasTotp: raw.hasTotp === true
    };
}

var NOTICE_FIELDS = {
    "fill-done": ["item", "status"],
    "fill-failed": ["item"],
    "totp-copied": ["clearAfter"],
    "totp-failed": [],
    "otp-continued": ["item"],
    "locked": []
};

function parseNotice(m) {
    var extra = NOTICE_FIELDS[m.code];
    if (extra === undefined)
        return null;
    if (!fieldsAllowed(m, ["version", "type", "code"].concat(extra), ["version", "type", "code"]))
        return null;
    switch (m.code) {
    case "fill-done":
        if (typeof m.item !== "string" || (m.status !== "filled" && m.status !== "partial"))
            return null;
        return { type: "notice", code: "fill-done", item: m.item, status: m.status };
    case "fill-failed":
        if (typeof m.item !== "string")
            return null;
        return { type: "notice", code: "fill-failed", item: m.item };
    case "otp-continued":
        if (typeof m.item !== "string")
            return null;
        return { type: "notice", code: "otp-continued", item: m.item };
    case "totp-copied":
        if (m.clearAfter !== null && !(isInt(m.clearAfter) && m.clearAfter >= 0))
            return null;
        return { type: "notice", code: "totp-copied", clearAfter: m.clearAfter };
    case "totp-failed":
        return { type: "notice", code: "totp-failed" };
    case "locked":
        return { type: "notice", code: "locked" };
    }
    return null;
}

// One broker line to a checked message, or null. `hello` with another version
// is returned with `mismatch: true` so the service can show the version error
// and wait 30 s before the next try. Every other type needs the exact version.
function parseBrokerLine(line) {
    var m;
    try {
        m = JSON.parse(line);
    } catch (e) {
        return null;
    }
    if (!isObject(m) || typeof m.type !== "string")
        return null;

    if (m.type === "hello") {
        if (!fieldsAllowed(m, ["version", "type"], ["version", "type"]) || typeof m.version !== "string")
            return null;
        return { type: "hello", version: m.version, mismatch: m.version !== VERSION };
    }

    if (m.version !== VERSION)
        return null;

    switch (m.type) {
    case "vault":
        if (!fieldsAllowed(m, ["version", "type", "locked", "pin"], ["version", "type", "locked", "pin"]))
            return null;
        if (!isBool(m.locked) || (m.pin !== "needed" && m.pin !== "given"))
            return null;
        return { type: "vault", locked: m.locked, pin: m.pin };
    case "prompt":
        if (!fieldsAllowed(m, ["version", "type", "id", "item", "site", "embeddedIn", "pinRequired", "overwrite", "totp", "jev", "otp", "kind", "changes"],
                ["version", "type", "id", "item", "site", "pinRequired", "overwrite", "totp", "jev", "otp"]))
            return null;
        if (!isId(m.id) || typeof m.item !== "string" || typeof m.site !== "string")
            return null;
        if (!isBool(m.pinRequired) || !isBool(m.overwrite) || !isBool(m.totp) || !isBool(m.jev) || !isBool(m.otp))
            return null;
        if (m.embeddedIn !== undefined && typeof m.embeddedIn !== "string")
            return null;
        var kind = m.kind === undefined ? "fill" : m.kind;
        if (kind !== "fill" && kind !== "edit" && kind !== "create" && kind !== "delete")
            return null;
        var changes = [];
        if (m.changes !== undefined) {
            if (!Array.isArray(m.changes))
                return null;
            for (var ci = 0; ci < m.changes.length; ci++) {
                if (typeof m.changes[ci] !== "string" || m.changes[ci] === "")
                    return null;
                changes.push(m.changes[ci]);
            }
        }
        if ((kind === "edit" || kind === "create") && changes.length === 0)
            return null;
        if ((kind === "fill" || kind === "delete") && changes.length !== 0)
            return null;
        return {
            type: "prompt",
            id: m.id,
            item: m.item,
            site: m.site,
            embeddedIn: optString(m.embeddedIn),
            pinRequired: m.pinRequired,
            overwrite: m.overwrite,
            totp: m.totp,
            jev: m.jev,
            otp: m.otp,
            kind: kind,
            changes: changes
        };
    case "cancel":
        if (!fieldsAllowed(m, ["version", "type", "id"], ["version", "type", "id"]) || !isId(m.id))
            return null;
        return { type: "cancel", id: m.id };
    case "prompt-result":
        if (!fieldsAllowed(m, ["version", "type", "id", "result", "retryAfter"], ["version", "type", "id", "result"]))
            return null;
        if (!isId(m.id) || RESULT_CODES.indexOf(m.result) < 0)
            return null;
        if (m.retryAfter !== undefined && !(isInt(m.retryAfter) && m.retryAfter >= 0))
            return null;
        if (m.retryAfter !== undefined && m.result !== "wrong-pin" && m.result !== "rate-limited")
            return null;
        return { type: "prompt-result", id: m.id, result: m.result, retryAfter: isInt(m.retryAfter) ? m.retryAfter : null };
    case "notice":
        return parseNotice(m);
    case "explorer-items": {
        if (!fieldsAllowed(m, ["version", "type", "id", "items", "done", "hint"], ["version", "type", "id", "items", "done"]))
            return null;
        if (!isId(m.id) || !Array.isArray(m.items) || !isBool(m.done))
            return null;
        if (m.hint !== undefined && m.hint !== null && typeof m.hint !== "string")
            return null;
        var items = [];
        for (var i = 0; i < m.items.length; i++) {
            var it = normalizeItem(m.items[i]);
            if (it)
                items.push(it);
        }
        return { type: "explorer-items", id: m.id, items: items, done: m.done, hint: m.done ? optString(m.hint) : null };
    }
    case "explorer-error":
        if (!fieldsAllowed(m, ["version", "type", "id", "code"], ["version", "type", "id", "code"]) || !isId(m.id))
            return null;
        if (typeof m.code !== "string" || m.code === "")
            return null;
        return { type: "explorer-error", id: m.id, code: m.code };
    case "password":
        if (!fieldsAllowed(m, ["version", "type", "id", "itemId", "password"], ["version", "type", "id", "itemId", "password"]))
            return null;
        if (!isId(m.id) || typeof m.itemId !== "string" || typeof m.password !== "string")
            return null;
        return { type: "password", id: m.id, itemId: m.itemId, password: m.password };
    case "item-details": {
        if (!fieldsAllowed(m, ["version", "type", "id", "itemId", "notes", "fields"], ["version", "type", "id", "itemId"]))
            return null;
        if (!isId(m.id) || typeof m.itemId !== "string")
            return null;
        if (m.notes !== undefined && m.notes !== null && typeof m.notes !== "string")
            return null;
        var fields = [];
        if (m.fields !== undefined) {
            if (!Array.isArray(m.fields))
                return null;
            for (var j = 0; j < m.fields.length; j++) {
                var f = m.fields[j];
                if (!isObject(f) || !fieldsAllowed(f, ["index", "name"], ["index"]))
                    continue;
                if (!isInt(f.index) || f.index < 0)
                    continue;
                if (f.name !== undefined && f.name !== null && typeof f.name !== "string")
                    continue;
                fields.push({ index: f.index, name: optString(f.name) });
            }
        }
        return { type: "item-details", id: m.id, itemId: m.itemId, notes: optString(m.notes), fields: fields };
    }
    case "field":
        if (!fieldsAllowed(m, ["version", "type", "id", "itemId", "index", "value"], ["version", "type", "id", "itemId", "index", "value"]))
            return null;
        if (!isId(m.id) || typeof m.itemId !== "string" || !isInt(m.index) || m.index < 0 || typeof m.value !== "string")
            return null;
        return { type: "field", id: m.id, itemId: m.itemId, index: m.index, value: m.value };
    case "copied":
        if (!fieldsAllowed(m, ["version", "type", "id", "clearAfter"], ["version", "type", "id", "clearAfter"]))
            return null;
        if (!isId(m.id) || (m.clearAfter !== null && !(isInt(m.clearAfter) && m.clearAfter >= 0)))
            return null;
        return { type: "copied", id: m.id, clearAfter: m.clearAfter };
    case "totp":
        if (!fieldsAllowed(m, ["version", "type", "id", "itemId", "code", "period", "remaining"],
                ["version", "type", "id", "itemId", "code", "period", "remaining"]))
            return null;
        if (!isId(m.id) || typeof m.itemId !== "string" || typeof m.code !== "string")
            return null;
        if (!isInt(m.period) || m.period <= 0 || !isInt(m.remaining) || m.remaining < 0)
            return null;
        return { type: "totp", id: m.id, itemId: m.itemId, code: m.code, period: m.period, remaining: m.remaining };
    case "edit-form": {
        if (!fieldsAllowed(m, ["version", "type", "id", "itemId", "revisionDate", "itemType", "name", "username", "uris", "notes", "folderId", "folders", "fields", "hasPassword", "hasTotp", "folderListFailed"],
                ["version", "type", "id", "itemId", "revisionDate", "itemType", "name", "uris", "notes", "folderId", "folders", "fields", "hasPassword"]))
            return null;
        if (!isId(m.id) || typeof m.itemId !== "string" || typeof m.revisionDate !== "string")
            return null;
        if (m.itemType !== "login" && m.itemType !== "note")
            return null;
        if (typeof m.name !== "string" || !isBool(m.hasPassword))
            return null;
        if (m.hasTotp !== undefined && !isBool(m.hasTotp))
            return null;
        if (m.username !== null && typeof m.username !== "string")
            return null;
        if (m.notes !== null && typeof m.notes !== "string")
            return null;
        if (m.folderId !== null && typeof m.folderId !== "string")
            return null;
        if (!Array.isArray(m.uris) || !Array.isArray(m.folders) || !Array.isArray(m.fields))
            return null;
        var euris = [];
        for (var ui = 0; ui < m.uris.length; ui++) {
            var u = m.uris[ui];
            if (!isObject(u) || !fieldsAllowed(u, ["uri", "match", "index", "readOnly"], ["uri"]))
                return null;
            if (typeof u.uri !== "string")
                return null;
            if (u.match !== undefined && u.match !== null && !(isInt(u.match) && u.match >= 0 && u.match <= 5))
                return null;
            if (u.index !== undefined && (!isInt(u.index) || u.index < 0))
                return null;
            if (u.readOnly !== undefined && !isBool(u.readOnly))
                return null;
            euris.push({ uri: u.uri, match: u.match === undefined || u.match === null ? null : u.match,
                index: u.index === undefined ? ui : u.index, readOnly: u.readOnly === true });
        }
        var efolders = [];
        for (var fi = 0; fi < m.folders.length; fi++) {
            var fo = m.folders[fi];
            if (!isObject(fo) || !fieldsAllowed(fo, ["id", "name"], ["id", "name"]))
                return null;
            if (typeof fo.id !== "string" || typeof fo.name !== "string")
                return null;
            efolders.push({ id: fo.id, name: fo.name });
        }
        var efields = [];
        for (var gi = 0; gi < m.fields.length; gi++) {
            var fe = m.fields[gi];
            if (!isObject(fe) || !fieldsAllowed(fe, ["index", "name", "type", "value", "hasValue", "readOnly", "fixedType"], ["index", "type", "hasValue"]))
                return null;
            if (!isInt(fe.index) || fe.index < 0)
                return null;
            if (fe.type !== "text" && fe.type !== "hidden" && fe.type !== "boolean")
                return null;
            if (!isBool(fe.hasValue))
                return null;
            if (fe.name !== null && typeof fe.name !== "string")
                return null;
            if (fe.value !== undefined && fe.value !== null && typeof fe.value !== "string")
                return null;
            if (fe.readOnly !== undefined && !isBool(fe.readOnly))
                return null;
            if (fe.fixedType !== undefined && !isBool(fe.fixedType))
                return null;
            var val = fe.value === undefined || fe.value === null ? null : fe.value;
            if (fe.type !== "hidden" && val === null)
                val = "";
            efields.push({ index: fe.index, name: fe.name === undefined ? null : fe.name, type: fe.type, value: fe.type === "hidden" ? null : val, hasValue: fe.hasValue,
                readOnly: fe.readOnly === true, fixedType: fe.fixedType === true });
        }
        return {
            type: "edit-form", id: m.id, itemId: m.itemId, revisionDate: m.revisionDate,
            itemType: m.itemType, name: m.name,
            username: m.username === undefined ? null : m.username,
            uris: euris, notes: m.notes === undefined ? null : m.notes,
            folderId: m.folderId === undefined ? null : m.folderId,
            folders: efolders, fields: efields, hasPassword: m.hasPassword,
            hasTotp: m.hasTotp === true,
            folderListFailed: m.folderListFailed === true
        };
    }
    case "generated":
        if (!fieldsAllowed(m, ["version", "type", "id", "handle"], ["version", "type", "id", "handle"]))
            return null;
        if (!isId(m.id) || !isId(m.handle))
            return null;
        return { type: "generated", id: m.id, handle: m.handle };
    case "generated-value":
        if (!fieldsAllowed(m, ["version", "type", "id", "value"], ["version", "type", "id", "value"]))
            return null;
        if (!isId(m.id) || typeof m.value !== "string")
            return null;
        return { type: "generated-value", id: m.id, value: m.value };
    case "edit-summary": {
        if (!fieldsAllowed(m, ["version", "type", "id", "labels"], ["version", "type", "id", "labels"]))
            return null;
        if (!isId(m.id) || !Array.isArray(m.labels))
            return null;
        var labels = [];
        for (var li = 0; li < m.labels.length; li++) {
            if (typeof m.labels[li] !== "string" || m.labels[li].length > 128)
                return null;
            labels.push(m.labels[li]);
        }
        return { type: "edit-summary", id: m.id, labels: labels };
    }
    case "edit-saved": {
        if (!fieldsAllowed(m, ["version", "type", "id", "itemId", "item"], ["version", "type", "id", "itemId", "item"]))
            return null;
        if (!isId(m.id) || typeof m.itemId !== "string")
            return null;
        var saved = normalizeItem(m.item);
        if (saved === null)
            return null;
        return { type: "edit-saved", id: m.id, itemId: m.itemId, item: saved };
    }
    case "edit-error":
        if (!fieldsAllowed(m, ["version", "type", "id", "code"], ["version", "type", "id", "code"]))
            return null;
        if (!isId(m.id) || typeof m.code !== "string" || m.code === "")
            return null;
        return { type: "edit-error", id: m.id, code: m.code };
    case "item-created": {
        if (!fieldsAllowed(m, ["version", "type", "id", "item", "warning"], ["version", "type", "id"]))
            return null;
        if (!isId(m.id))
            return null;
        var createdWarning = "";
        if (m.warning !== undefined) {
            if (typeof m.warning !== "string" || m.warning === "")
                return null;
            createdWarning = m.warning;
        }
        var created = null;
        if (m.item !== undefined && m.item !== null) {
            created = normalizeItem(m.item);
            if (created === null)
                return null;
        } else if (createdWarning === "") {
            return null;
        }
        return { type: "item-created", id: m.id, item: created, warning: createdWarning };
    }
    case "item-deleted": {
        if (!fieldsAllowed(m, ["version", "type", "id", "itemId", "warning"], ["version", "type", "id", "itemId"]))
            return null;
        if (!isId(m.id) || typeof m.itemId !== "string" || m.itemId === "")
            return null;
        var deletedWarning = "";
        if (m.warning !== undefined) {
            if (typeof m.warning !== "string" || m.warning === "")
                return null;
            deletedWarning = m.warning;
        }
        return { type: "item-deleted", id: m.id, itemId: m.itemId, warning: deletedWarning };
    }
    case "synced":
        if (!fieldsAllowed(m, ["version", "type", "id"], ["version", "type", "id"]) || !isId(m.id))
            return null;
        return { type: "synced", id: m.id };
    }
    return null;
}

// ---- build Dux lines -----------------------------------------------------

function buildHello(clipboardClear) {
    return { version: VERSION, type: "hello", clipboardClear: clipboardClear };
}

function buildSettings(clipboardClear) {
    return { version: VERSION, type: "settings", clipboardClear: clipboardClear };
}

function buildRefresh() {
    return { version: VERSION, type: "refresh" };
}

function buildLock() {
    return { version: VERSION, type: "lock" };
}

function buildAnswer(id, approved, pin) {
    var msg = { version: VERSION, type: "answer", id: id, approved: approved === true };
    if (msg.approved && typeof pin === "string")
        msg.pin = pin;
    return msg;
}

function buildExplorerOpen(id) {
    return { version: VERSION, type: "explorer-open", id: id };
}

function buildExplorerClose() {
    return { version: VERSION, type: "explorer-close" };
}

function buildItemDetails(id, itemId) {
    return { version: VERSION, type: "item-details", id: id, itemId: itemId };
}

function buildPassword(id, itemId) {
    return { version: VERSION, type: "password", id: id, itemId: itemId };
}

function buildField(id, itemId, index) {
    return { version: VERSION, type: "field", id: id, itemId: itemId, index: index };
}

function buildCopy(id, itemId, what, index) {
    var msg = { version: VERSION, type: "copy", id: id, itemId: itemId, what: what };
    if (what === "field")
        msg.index = index;
    return msg;
}

function buildTotp(id, itemId) {
    return { version: VERSION, type: "totp", id: id, itemId: itemId };
}

function buildSync(id) {
    return { version: VERSION, type: "sync", id: id };
}

// One LF-ended line for the socket.
function encode(message) {
    return JSON.stringify(message) + "\n";
}

// ---- edit builders -------------------------------------------------------

// Bitwarden URI match types, in the order the picker shows them. `value` is the
// integer the broker expects; null means the default match type.
var MATCH_TYPES = [
    { label: "Default", value: null },
    { label: "Base domain", value: 0 },
    { label: "Host", value: 1 },
    { label: "Starts with", value: 2 },
    { label: "Exact", value: 3 },
    { label: "Regular expression", value: 4 },
    { label: "Never", value: 5 }
];

function matchLabel(value) {
    for (var i = 0; i < MATCH_TYPES.length; i++) {
        if (MATCH_TYPES[i].value === value)
            return MATCH_TYPES[i].label;
    }
    return MATCH_TYPES[0].label;
}

function buildEditOpen(id, itemId) {
    return { version: VERSION, type: "edit-open", id: id, itemId: itemId };
}

function buildGenerate(id, length) {
    var msg = { version: VERSION, type: "generate", id: id };
    if (isInt(length))
        msg.length = length;
    return msg;
}

function buildGeneratedReveal(id, handle) {
    return { version: VERSION, type: "generated-reveal", id: id, handle: handle };
}

function buildEditSummary(id, itemId, changes) {
    return { version: VERSION, type: "edit-summary", id: id, itemId: itemId, changes: changes };
}

// A copy of `changes` for an edit-summary request: a password and a TOTP secret
// carry only a marker ({set:true} or {clear:true}), never the value, so the
// summary line stays small and holds no secret.
function summaryChanges(changes) {
    var out = {};
    if (changes === null || typeof changes !== "object")
        return out;
    for (var k in changes) {
        if (Object.prototype.hasOwnProperty.call(changes, k))
            out[k] = changes[k];
    }
    if (Object.prototype.hasOwnProperty.call(out, "password"))
        out.password = { set: true };
    if (Object.prototype.hasOwnProperty.call(out, "totp")) {
        var t = out.totp;
        out.totp = t !== null && typeof t === "object" && t.clear === true ? { clear: true } : { set: true };
    }
    return out;
}

function buildEditSave(id, itemId, revisionDate, changes) {
    return { version: VERSION, type: "edit-save", id: id, itemId: itemId, revisionDate: revisionDate, changes: changes };
}

function buildEditCancel(id) {
    return { version: VERSION, type: "edit-cancel", id: id };
}

// A new-item session: create-open starts the empty form for `itemType`
// (login or note), item-create writes it after approval and item-delete moves
// an item to the trash. create-summary reuses the edit-summary message with
// itemType instead of itemId.
function buildCreateOpen(id, itemType) {
    return { version: VERSION, type: "create-open", id: id, itemType: itemType };
}

function buildCreateSummary(id, itemType, changes) {
    return { version: VERSION, type: "edit-summary", id: id, itemType: itemType, changes: changes };
}

function buildItemCreate(id, itemType, changes) {
    return { version: VERSION, type: "item-create", id: id, itemType: itemType, changes: changes };
}

function buildItemDelete(id, itemId) {
    return { version: VERSION, type: "item-delete", id: id, itemId: itemId };
}

// The summary line for an edit approval prompt: "Changes: a, b".
function changesText(changes) {
    var list = Array.isArray(changes) ? changes : [];
    return list.length ? "Changes: " + list.join(", ") : "No changes";
}

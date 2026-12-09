// Unit checks for dux/PassmanProtocol.js (the exact file QML imports; only the
// `.pragma library` line is removed). No Dux, no socket, no vault.
const fs = require("fs");
const path = require("path");
const vm = require("vm");
const assert = require("assert");

const file = path.join(__dirname, "..", "PassmanProtocol.js");
const source = fs.readFileSync(file, "utf8").replace(/^\.pragma library\s*$/m, "");
const sandbox = { crypto: globalThis.crypto, Uint8Array, Math, JSON, parseInt, String, Object, Array, isFinite };
vm.createContext(sandbox);
vm.runInContext(source, sandbox);
const L = sandbox;

let count = 0;
function check(name, fn) {
  fn();
  count++;
  console.log("ok - " + name);
}
// Results come from another vm realm, so compare structure only.
const plain = o => (o === null ? null : JSON.parse(JSON.stringify(o)));

// ---- ids and version -----------------------------------------------------

check("VERSION is passman-dux/9", () => {
  assert.strictEqual(L.VERSION, "passman-dux/9");
});

check("newId is 32 lowercase hex with crypto", () => {
  const a = L.newId();
  assert.match(a, /^[0-9a-f]{32}$/);
  assert.notStrictEqual(a, L.newId());
  assert.ok(L.isId(a));
});

check("newId falls back to Math.random without crypto", () => {
  const ctx = vm.createContext({ Math, JSON, parseInt, String, Object, Array, isFinite });
  vm.runInContext(source, ctx);
  assert.match(ctx.newId(), /^[0-9a-f]{32}$/);
});

// ---- clear setting -------------------------------------------------------

check("clearSeconds and clearDelayMs", () => {
  assert.strictEqual(L.clearSeconds("never"), 0);
  assert.strictEqual(L.clearSeconds("10"), 10);
  assert.strictEqual(L.clearSeconds("300"), 300);
  assert.strictEqual(L.clearSeconds(undefined), 30);
  assert.strictEqual(L.clearSeconds("7"), 30);
  assert.strictEqual(L.clearDelayMs("20"), 20000);
  assert.strictEqual(L.clearDelayMs("never"), 0);
  assert.strictEqual(L.clipboardClearValue("never"), 0);
  assert.strictEqual(L.clipboardClearValue("60"), 60);
});

check("CLEAR_OPTIONS covers the seven values with the 30 s default", () => {
  const values = Array.from(L.CLEAR_OPTIONS, o => o.value);
  assert.deepStrictEqual(values, ["never", "10", "20", "30", "60", "120", "300"]);
  assert.strictEqual(L.CLEAR_OPTIONS.length, 7);
});

// ---- text tables ---------------------------------------------------------

check("fixed approval lines", () => {
  assert.strictEqual(L.OTP_LINE, "Fill one-time code");
  assert.strictEqual(L.TOTP_LINE, "The one-time code goes to the clipboard.");
  assert.strictEqual(L.JEV_LINE, "Field roles from Jev.");
  assert.strictEqual(L.OVERWRITE_WARNING, "Warning: this fill can overwrite values that are already in the form.");
});

check("noticeText for every code", () => {
  assert.strictEqual(L.noticeText({ code: "fill-done", item: "X", status: "filled" }), "Filled: X");
  assert.strictEqual(L.noticeText({ code: "fill-done", item: "X", status: "partial" }), "Partly filled: X");
  assert.strictEqual(L.noticeText({ code: "fill-failed", item: "X" }), "Fill did not complete: X");
  assert.strictEqual(L.noticeText({ code: "totp-copied", clearAfter: 30 }), "One-time code copied. Clears in 30 s.");
  assert.strictEqual(L.noticeText({ code: "totp-copied", clearAfter: null }), "One-time code copied.");
  assert.strictEqual(L.noticeText({ code: "totp-failed" }), "One-time code not copied.");
  assert.strictEqual(L.noticeText({ code: "otp-continued", item: "X" }), "One-time code filled for X");
  assert.strictEqual(L.noticeText({ code: "locked" }), "Vault locked.");
  assert.strictEqual(L.noticeText({ code: "mystery" }), "Passman error: mystery");
});

check("promptResultText for every result", () => {
  assert.strictEqual(L.promptResultText("approved"), "Approved");
  assert.strictEqual(L.promptResultText("denied"), "Denied.");
  assert.strictEqual(L.promptResultText("wrong-pin"), "Wrong PIN.");
  assert.strictEqual(L.promptResultText("wrong-pin", 12), "Wrong PIN. Try again in 12 s.");
  assert.strictEqual(L.promptResultText("rate-limited", 7), "Too many attempts. Try again in 7 s.");
  assert.strictEqual(L.promptResultText("rate-limited"), "Too many attempts. Try again later.");
  assert.strictEqual(L.promptResultText("sleep-watch-unavailable"), "Approval is unavailable right now.");
  assert.strictEqual(L.promptResultText("cancelled"), "The request was cancelled.");
  assert.strictEqual(L.promptResultText("bogus"), "Passman error: bogus");
});

check("errorText and the [a-z-] code limit", () => {
  assert.strictEqual(L.errorText("vault-locked"), "Vault is locked");
  assert.strictEqual(L.errorText("item-not-found"), "Item not found");
  assert.strictEqual(L.errorText("field-not-found"), "Field changed — reopen the item");
  assert.strictEqual(L.errorText("too-large"), "Too large to show");
  assert.strictEqual(L.errorText("no-password"), "No password in the vault");
  assert.strictEqual(L.errorText("reprompt-required"), "This item asks for the master password again; open it in Bitwarden.");
  assert.strictEqual(L.errorText("clipboard-unavailable"), "Clipboard unavailable");
  assert.strictEqual(L.errorText("unavailable"), "Broker unavailable");
  assert.strictEqual(L.errorText("Weird_9!"), "Passman error: eird");
  assert.strictEqual(L.unknownText("a b c9"), "Passman error: abc");
});

check("connectionText for every state", () => {
  assert.strictEqual(L.connectionText("connected"), "Connected");
  assert.strictEqual(L.connectionText("locked"), "Vault locked");
  assert.strictEqual(L.connectionText("pin-needed"), "PIN needed");
  assert.strictEqual(L.connectionText("pin-given"), "PIN given");
  assert.strictEqual(L.connectionText("not-connected"), "Not connected");
  assert.strictEqual(L.connectionText("version-mismatch"), "Version mismatch");
});

// ---- builders ------------------------------------------------------------

check("builders produce passman-dux/9 Dux lines", () => {
  assert.deepStrictEqual(plain(L.buildHello(30)), { version: "passman-dux/9", type: "hello", clipboardClear: 30 });
  assert.deepStrictEqual(plain(L.buildSettings(0)), { version: "passman-dux/9", type: "settings", clipboardClear: 0 });
  assert.deepStrictEqual(plain(L.buildRefresh()), { version: "passman-dux/9", type: "refresh" });
  assert.deepStrictEqual(plain(L.buildLock()), { version: "passman-dux/9", type: "lock" });
  assert.deepStrictEqual(plain(L.buildAnswer("0123456789abcdef0123456789abcdef", true, "123456")),
    { version: "passman-dux/9", type: "answer", id: "0123456789abcdef0123456789abcdef", approved: true, pin: "123456" });
  assert.deepStrictEqual(plain(L.buildAnswer("0123456789abcdef0123456789abcdef", false)),
    { version: "passman-dux/9", type: "answer", id: "0123456789abcdef0123456789abcdef", approved: false });
  assert.deepStrictEqual(plain(L.buildExplorerOpen("0123456789abcdef0123456789abcdef")),
    { version: "passman-dux/9", type: "explorer-open", id: "0123456789abcdef0123456789abcdef" });
  assert.deepStrictEqual(plain(L.buildExplorerClose()), { version: "passman-dux/9", type: "explorer-close" });
  assert.deepStrictEqual(plain(L.buildItemDetails("0123456789abcdef0123456789abcdef", "u")),
    { version: "passman-dux/9", type: "item-details", id: "0123456789abcdef0123456789abcdef", itemId: "u" });
  assert.deepStrictEqual(plain(L.buildPassword("0123456789abcdef0123456789abcdef", "u")),
    { version: "passman-dux/9", type: "password", id: "0123456789abcdef0123456789abcdef", itemId: "u" });
  assert.deepStrictEqual(plain(L.buildField("0123456789abcdef0123456789abcdef", "u", 2)),
    { version: "passman-dux/9", type: "field", id: "0123456789abcdef0123456789abcdef", itemId: "u", index: 2 });
  assert.deepStrictEqual(plain(L.buildCopy("0123456789abcdef0123456789abcdef", "u", "password")),
    { version: "passman-dux/9", type: "copy", id: "0123456789abcdef0123456789abcdef", itemId: "u", what: "password" });
  assert.deepStrictEqual(plain(L.buildCopy("0123456789abcdef0123456789abcdef", "u", "field", 3)),
    { version: "passman-dux/9", type: "copy", id: "0123456789abcdef0123456789abcdef", itemId: "u", what: "field", index: 3 });
  assert.strictEqual(L.encode(L.buildRefresh()), '{"version":"passman-dux/9","type":"refresh"}\n');
  assert.strictEqual(L.encode(L.buildLock()), '{"version":"passman-dux/9","type":"lock"}\n');
});

// ---- parser --------------------------------------------------------------

const V = "passman-dux/9";
const id = "0123456789abcdef0123456789abcdef";
const line = o => JSON.stringify(Object.assign({ version: V }, o));

check("hello: matching and mismatched version", () => {
  assert.deepStrictEqual(plain(L.parseBrokerLine(line({ type: "hello" }))), { type: "hello", version: V, mismatch: false });
  assert.deepStrictEqual(plain(L.parseBrokerLine(JSON.stringify({ version: "passman-dux/4", type: "hello" }))),
    { type: "hello", version: "passman-dux/4", mismatch: true });
  assert.strictEqual(L.parseBrokerLine(line({ type: "hello", extra: 1 })), null);
});

check("parse vault", () => {
  assert.deepStrictEqual(plain(L.parseBrokerLine(line({ type: "vault", locked: true, pin: "needed" }))),
    { type: "vault", locked: true, pin: "needed" });
  assert.strictEqual(L.parseBrokerLine(line({ type: "vault", locked: true, pin: "maybe" })), null);
  assert.strictEqual(L.parseBrokerLine(line({ type: "vault", locked: "true", pin: "given" })), null);
});

check("parse prompt with otp and the required flags", () => {
  const p = L.parseBrokerLine(line({ type: "prompt", id, item: "Example", site: "https://example.com", pinRequired: true, overwrite: false, totp: false, jev: false, otp: true }));
  assert.strictEqual(p.item, "Example");
  assert.strictEqual(p.embeddedIn, null);
  assert.strictEqual(p.otp, true);
  assert.strictEqual(p.totp, false);
  const q = L.parseBrokerLine(line({ type: "prompt", id, item: "I", site: "https://f.example", embeddedIn: "https://top.example", pinRequired: false, overwrite: true, totp: true, jev: false, otp: false }));
  assert.strictEqual(q.embeddedIn, "https://top.example");
  // otp and the flags are required and must be booleans.
  assert.strictEqual(L.parseBrokerLine(line({ type: "prompt", id, item: "I", site: "s", pinRequired: false, overwrite: false, totp: false, jev: false })), null);
  assert.strictEqual(L.parseBrokerLine(line({ type: "prompt", id: "short", item: "I", site: "s", pinRequired: false, overwrite: false, totp: false, jev: false, otp: false })), null);
  assert.strictEqual(L.parseBrokerLine(line({ type: "prompt", id, item: "I", site: "s", pinRequired: false, overwrite: false, totp: "no", jev: false, otp: false })), null);
  // Unknown field drops the whole line.
  assert.strictEqual(L.parseBrokerLine(line({ type: "prompt", id, item: "I", site: "s", pinRequired: false, overwrite: false, totp: false, jev: false, otp: false, code: "x" })), null);
});

check("parse cancel", () => {
  assert.deepStrictEqual(plain(L.parseBrokerLine(line({ type: "cancel", id }))), { type: "cancel", id });
  assert.strictEqual(L.parseBrokerLine(line({ type: "cancel", id: "x" })), null);
});

check("parse prompt-result with and without retryAfter", () => {
  assert.deepStrictEqual(plain(L.parseBrokerLine(line({ type: "prompt-result", id, result: "approved" }))),
    { type: "prompt-result", id, result: "approved", retryAfter: null });
  assert.deepStrictEqual(plain(L.parseBrokerLine(line({ type: "prompt-result", id, result: "rate-limited", retryAfter: 12 }))),
    { type: "prompt-result", id, result: "rate-limited", retryAfter: 12 });
  assert.strictEqual(L.parseBrokerLine(line({ type: "prompt-result", id, result: "bogus" })), null);
  assert.strictEqual(L.parseBrokerLine(line({ type: "prompt-result", id, result: "rate-limited", retryAfter: -1 })), null);
  assert.strictEqual(L.parseBrokerLine(line({ type: "prompt-result", id, result: "approved", retryAfter: 3 })), null, "retryAfter only with wrong-pin or rate-limited");
});

check("parse notice for every code", () => {
  assert.deepStrictEqual(plain(L.parseBrokerLine(line({ type: "notice", code: "fill-done", item: "X", status: "filled" }))),
    { type: "notice", code: "fill-done", item: "X", status: "filled" });
  assert.deepStrictEqual(plain(L.parseBrokerLine(line({ type: "notice", code: "fill-failed", item: "X" }))),
    { type: "notice", code: "fill-failed", item: "X" });
  assert.deepStrictEqual(plain(L.parseBrokerLine(line({ type: "notice", code: "totp-copied", clearAfter: 30 }))),
    { type: "notice", code: "totp-copied", clearAfter: 30 });
  assert.deepStrictEqual(plain(L.parseBrokerLine(line({ type: "notice", code: "totp-copied", clearAfter: null }))),
    { type: "notice", code: "totp-copied", clearAfter: null });
  assert.deepStrictEqual(plain(L.parseBrokerLine(line({ type: "notice", code: "totp-failed" }))),
    { type: "notice", code: "totp-failed" });
  assert.deepStrictEqual(plain(L.parseBrokerLine(line({ type: "notice", code: "otp-continued", item: "X" }))),
    { type: "notice", code: "otp-continued", item: "X" });
  assert.deepStrictEqual(plain(L.parseBrokerLine(line({ type: "notice", code: "locked" }))),
    { type: "notice", code: "locked" });
  assert.strictEqual(L.parseBrokerLine(line({ type: "notice", code: "fill-done", item: "X", status: "half" })), null);
  assert.strictEqual(L.parseBrokerLine(line({ type: "notice", code: "mystery", item: "X" })), null);
});

const items = [
  { id: "1", type: "login", name: "PayPal Personal", user: "me", folder: null, uris: ["https://paypal.com/"], hintMatch: true },
  { id: "2", type: "login", name: "PayPal Work", user: "Alice", folder: "Work", uris: ["https://www.paypal.com/"], hintMatch: false },
  { id: "3", type: "note", name: "Bank", user: null, folder: null, uris: [] },
  { id: "4", type: "login", name: "Shop", user: "x", folder: null, uris: ["https://www.paypal.com/login"], hintMatch: true }
];

check("parse explorer-items chunk, done, hint", () => {
  const a = L.parseBrokerLine(line({ type: "explorer-items", id, done: false, items: items.concat([{ id: "5", name: "Text flag", hintMatch: "true" }, { id: "6", type: "card", name: "C", uris: [] }, { id: "7", name: "X", uris: [], odd: 1 }]) }));
  assert.deepStrictEqual(Array.from(a.items, i => i.hintMatch), [true, false, false, true]);
  assert.deepStrictEqual(Array.from(a.items, i => i.type), ["login", "login", "note", "login"]);
  assert.strictEqual(a.hint, null, "a non-done chunk carries no hint");
  const b = L.parseBrokerLine(line({ type: "explorer-items", id, items: [], done: true, hint: "https://example.com" }));
  assert.strictEqual(b.done, true);
  assert.strictEqual(b.hint, "https://example.com");
  const c = L.parseBrokerLine(line({ type: "explorer-items", id, items: [], done: true, hint: null }));
  assert.strictEqual(c.hint, null);
});

check("parse explorer-error keeps unknown codes for the text table", () => {
  assert.strictEqual(L.parseBrokerLine(line({ type: "explorer-error", id, code: "busy" })).code, "busy");
  assert.strictEqual(L.parseBrokerLine(line({ type: "explorer-error", id, code: "clipboard-unavailable" })).code, "clipboard-unavailable");
  assert.strictEqual(L.parseBrokerLine(line({ type: "explorer-error", id, code: "weird-code" })).code, "weird-code");
  assert.strictEqual(L.errorText(L.parseBrokerLine(line({ type: "explorer-error", id, code: "weird-code" })).code), "Passman error: weird-code");
  assert.strictEqual(L.parseBrokerLine(line({ type: "explorer-error", id, code: "" })), null);
});

check("parse password, field, item-details, copied", () => {
  assert.strictEqual(L.parseBrokerLine(line({ type: "password", id, itemId: "u", password: "s3cret" })).password, "s3cret");
  assert.strictEqual(L.parseBrokerLine(line({ type: "password", id, itemId: "u" })), null);
  const f = L.parseBrokerLine(line({ type: "field", id, itemId: "u", index: 1, value: "v" }));
  assert.deepStrictEqual(plain(f), { type: "field", id, itemId: "u", index: 1, value: "v" });
  assert.strictEqual(L.parseBrokerLine(line({ type: "field", id, itemId: "u", index: -1, value: "v" })), null);
  const d = L.parseBrokerLine(line({ type: "item-details", id, itemId: "u", notes: "a\nb", fields: [{ index: 0, name: "PIN" }, { index: 1, name: null }, { index: -1, name: "bad" }, { name: "noindex" }, { index: 2, name: "x", extra: 1 }, null] }));
  assert.strictEqual(d.type, "item-details");
  assert.strictEqual(d.notes, "a\nb");
  assert.deepStrictEqual(Array.from(d.fields, x => [x.index, x.name]), [[0, "PIN"], [1, null]]);
  const e = L.parseBrokerLine(line({ type: "item-details", id, itemId: "u", notes: null, fields: [] }));
  assert.strictEqual(e.notes, null);
  assert.strictEqual(e.fields.length, 0);
  assert.strictEqual(L.parseBrokerLine(line({ type: "item-details", id, itemId: "u" })).fields.length, 0);
  assert.deepStrictEqual(plain(L.parseBrokerLine(line({ type: "copied", id, clearAfter: 30 }))), { type: "copied", id, clearAfter: 30 });
  assert.deepStrictEqual(plain(L.parseBrokerLine(line({ type: "copied", id, clearAfter: null }))), { type: "copied", id, clearAfter: null });
  assert.strictEqual(L.parseBrokerLine(line({ type: "copied", id, clearAfter: -1 })), null);
});

check("reject bad version, bad JSON, removed types, arrays, unknown type", () => {
  assert.strictEqual(L.parseBrokerLine(JSON.stringify({ version: "passman-dux/4", type: "vault", locked: true, pin: "given" })), null);
  assert.strictEqual(L.parseBrokerLine("{nope"), null);
  assert.strictEqual(L.parseBrokerLine(line({ type: "mystery" })), null);
  assert.strictEqual(L.parseBrokerLine(line({ type: "state", pin: "given" })), null, "state was removed in /5");
  assert.strictEqual(L.parseBrokerLine(line({ type: "clipboard-totp", code: "123456" })), null, "clipboard-totp was removed");
  assert.strictEqual(L.parseBrokerLine("[]"), null);
  assert.strictEqual(L.parseBrokerLine("null"), null);
  assert.strictEqual(L.parseBrokerLine("42"), null);
});

// ---- filter and chip -----------------------------------------------------

check("text filter on name or user, case-insensitive", () => {
  assert.deepStrictEqual(Array.from(L.filterItems(items, "YPAL", false), i => i.id), ["1", "2"]);
  assert.deepStrictEqual(Array.from(L.filterItems(items, "lic", false), i => i.id), ["2"]);
  assert.deepStrictEqual(Array.from(L.filterItems(items, "ank", false), i => i.id), ["3"]);
  assert.deepStrictEqual(Array.from(L.filterItems(items, "", false), i => i.id), ["1", "2", "3", "4"]);
  assert.deepStrictEqual(Array.from(L.filterItems(items, "  ", false), i => i.id), ["1", "2", "3", "4"]);
});

check("site chip keeps only hintMatch items and the text searches inside them", () => {
  assert.deepStrictEqual(Array.from(L.filterItems(items, "", true), i => i.id), ["1", "4"]);
  assert.deepStrictEqual(Array.from(L.filterItems(items, "shop", true), i => i.id), ["4"]);
  assert.deepStrictEqual(Array.from(L.filterItems(items, "work", true), i => i.id), [], "Work is not a hintMatch item");
  assert.strictEqual(L.siteMatchCount(items), 2);
});

check("hintText, subtitle, glyphs and tags", () => {
  assert.strictEqual(L.hintText("https://Example.com:443/a"), "example.com");
  assert.strictEqual(L.hintText("http://localhost:8080"), "localhost:8080");
  assert.strictEqual(L.hintText("chrome://settings"), "");
  assert.strictEqual(L.itemSubtitle({ user: "me", uris: ["https://x.example"], folder: "F" }), "me");
  assert.strictEqual(L.itemSubtitle({ user: null, uris: ["https://x.example/a"], folder: "F" }), "x.example");
  assert.strictEqual(L.itemSubtitle({ user: null, uris: [], folder: "F" }), "F");
  assert.strictEqual(L.itemSubtitle({ user: null, uris: [], folder: null }), "");
  assert.strictEqual(L.typeGlyph("login"), "\u{F030B}");
  assert.strictEqual(L.typeGlyph("note"), "\u{F0219}");
  assert.strictEqual(L.typeLabel("login"), "Login");
  assert.strictEqual(L.typeLabel("note"), "Secure Note");
  assert.strictEqual(L.folderTag({ folder: "Work" }), "Work");
  assert.strictEqual(L.folderTag({ folder: null }), "");
  assert.strictEqual(L.siteTag({ hintMatch: true }), "Site");
  assert.strictEqual(L.siteTag({ hintMatch: false }), "");
});

check("sortItems is case-insensitive and does not mutate", () => {
  const sorted = L.sortItems([{ name: "b" }, { name: "A" }, { name: "c" }]);
  assert.deepStrictEqual(Array.from(sorted, i => i.name), ["A", "b", "c"]);
});

// ---- detail rows and navigation -----------------------------------------

check("detailRows: login order, note, and details not loaded", () => {
  const rows = Array.from(L.detailRows("login", 2, 2, true), r => r.kind + ":" + r.index);
  assert.deepStrictEqual(rows, ["user:0", "password:0", "uri:0", "uri:1", "folder:0", "notes:0", "field:0", "field:1"]);
  const withTotp = Array.from(L.detailRows("login", 1, 0, false, true), r => r.kind);
  assert.deepStrictEqual(withTotp, ["user", "password", "totp", "uri", "folder"]);
  assert.deepStrictEqual(Array.from(L.detailRows("note", 0, 1, true), r => r.kind + ":" + r.index), ["folder:0", "notes:0", "field:0"]);
  assert.deepStrictEqual(Array.from(L.detailRows("login", 0, 0, false), r => r.kind), ["user", "password", "folder"]);
});

check("fieldLabel: name, or position for an unnamed field", () => {
  assert.strictEqual(L.fieldLabel({ index: 0, name: "PIN" }), "PIN");
  assert.strictEqual(L.fieldLabel({ index: 2, name: null }), "Field 3");
  assert.strictEqual(L.fieldLabel({ index: 0, name: "" }), "Field 1");
});

check("copyMode and copyArgs: plain kinds only copy locally", () => {
  for (const k of ["name", "user", "folder", "uri"]) assert.strictEqual(L.copyMode(k), "plain");
  for (const k of ["notes", "password", "field", "unknown", undefined]) assert.strictEqual(L.copyMode(k), "sensitive");
  assert.deepStrictEqual(Array.from(L.copyArgs("plain")), ["--type", "text/plain"]);
  assert.deepStrictEqual(Array.from(L.copyArgs("sensitive")), ["--sensitive", "--type", "text/plain"]);
});

check("stepIndex and clampIndex", () => {
  assert.strictEqual(L.stepIndex(0, 1, 3, false), 1);
  assert.strictEqual(L.stepIndex(2, 1, 3, false), 2);
  assert.strictEqual(L.stepIndex(0, -1, 3, false), 0);
  assert.strictEqual(L.stepIndex(1, 8, 3, false), 2);
  assert.strictEqual(L.stepIndex(0, 1, 0, false), -1);
  assert.strictEqual(L.stepIndex(9, -1, 3, false), 1);
  assert.strictEqual(L.clampIndex(5, 3), 2);
  assert.strictEqual(L.clampIndex(-2, 3), 0);
  assert.strictEqual(L.clampIndex(0, 0), -1);
  assert.strictEqual(L.clampIndex(NaN, 3), 0);
});

check("errorText for no-totp and sync-failed", () => {
  assert.strictEqual(L.errorText("no-totp"), "No one-time code in the vault");
  assert.strictEqual(L.errorText("sync-failed"), "Sync failed");
  assert.ok(L.EXPLORER_ERROR_CODES.indexOf("no-totp") >= 0);
  assert.ok(L.EXPLORER_ERROR_CODES.indexOf("sync-failed") >= 0);
});

check("formatCode splits six and eight digit codes", () => {
  assert.strictEqual(L.formatCode("123456"), "123 456");
  assert.strictEqual(L.formatCode("12345678"), "1234 5678");
  assert.strictEqual(L.formatCode("12345"), "12345");
  assert.strictEqual(L.formatCode(null), "");
});

check("folderList, filterVault by folder and type", () => {
  const list = [
    { id: "1", type: "login", name: "A", user: "u", folder: "Work", uris: [] },
    { id: "2", type: "note", name: "B", user: null, folder: "Work", uris: [] },
    { id: "3", type: "login", name: "C", user: null, folder: null, uris: [] }
  ];
  assert.deepStrictEqual(Array.from(L.folderList(list)), ["Work"]);
  assert.deepStrictEqual(Array.from(L.filterVault(list, "", false, "Work", ""), i => i.id), ["1", "2"]);
  assert.deepStrictEqual(Array.from(L.filterVault(list, "", false, "", "login"), i => i.id), ["1", "3"]);
  assert.deepStrictEqual(Array.from(L.filterVault(list, "", false, "Work", "note"), i => i.id), ["2"]);
  assert.deepStrictEqual(Array.from(L.filterVault(list, "c", false, "", ""), i => i.id), ["3"]);
});

check("buildTotp and buildSync", () => {
  assert.deepStrictEqual(plain(L.buildTotp("0123456789abcdef0123456789abcdef", "u")),
    { version: "passman-dux/9", type: "totp", id: "0123456789abcdef0123456789abcdef", itemId: "u" });
  assert.deepStrictEqual(plain(L.buildSync("0123456789abcdef0123456789abcdef")),
    { version: "passman-dux/9", type: "sync", id: "0123456789abcdef0123456789abcdef" });
});

check("parse totp and synced", () => {
  const t = L.parseBrokerLine(line({ type: "totp", id, itemId: "u", code: "123456", period: 30, remaining: 18 }));
  assert.deepStrictEqual(plain(t), { type: "totp", id, itemId: "u", code: "123456", period: 30, remaining: 18 });
  assert.strictEqual(L.parseBrokerLine(line({ type: "totp", id, itemId: "u", code: "123456", period: 0, remaining: 1 })), null);
  assert.strictEqual(L.parseBrokerLine(line({ type: "totp", id, itemId: "u", code: "123456", period: 30, remaining: -1 })), null);
  assert.strictEqual(L.parseBrokerLine(line({ type: "totp", id, itemId: "u", code: "123456", period: 30 })), null);
  assert.deepStrictEqual(plain(L.parseBrokerLine(line({ type: "synced", id }))), { type: "synced", id });
  assert.strictEqual(L.parseBrokerLine(line({ type: "synced", id: "x" })), null);
});

check("explorer items carry hasPassword and hasTotp flags", () => {
  const a = L.parseBrokerLine(line({ type: "explorer-items", id, done: true, hint: null, items: [
    { id: "1", name: "P", type: "login", user: "u", folder: null, uris: [], hasPassword: true, hasTotp: true },
    { id: "2", name: "N", type: "note", user: null, folder: null, uris: [], hasPassword: false, hasTotp: false }
  ] }));
  assert.strictEqual(a.items[0].hasPassword, true);
  assert.strictEqual(a.items[0].hasTotp, true);
  assert.strictEqual(a.items[1].hasPassword, false);
  assert.strictEqual(a.items[1].hasTotp, false);
  assert.strictEqual(L.parseBrokerLine(line({ type: "explorer-items", id, done: true, hint: null, items: [
    { id: "3", name: "X", hasPassword: "yes" }
  ] })).items.length, 0, "a bad flag drops that item");
});


check("build edit messages", () => {
  assert.deepStrictEqual(plain(L.buildEditOpen(id, "u")), { version: "passman-dux/9", type: "edit-open", id, itemId: "u" });
  assert.deepStrictEqual(plain(L.buildGenerate(id, 20)), { version: "passman-dux/9", type: "generate", id, length: 20 });
  assert.deepStrictEqual(plain(L.buildGenerate(id)), { version: "passman-dux/9", type: "generate", id });
  assert.deepStrictEqual(plain(L.buildGeneratedReveal(id, "h")), { version: "passman-dux/9", type: "generated-reveal", id, handle: "h" });
  assert.deepStrictEqual(plain(L.buildEditCancel(id)), { version: "passman-dux/9", type: "edit-cancel", id });
  const ch = { name: "x", password: { value: "p" }, uris: [{ uri: "https://a", match: 3 }] };
  assert.deepStrictEqual(plain(L.buildEditSave(id, "u", "r1", ch)),
    { version: "passman-dux/9", type: "edit-save", id, itemId: "u", revisionDate: "r1", changes: ch });
  assert.deepStrictEqual(plain(L.buildEditSummary(id, "u", ch)),
    { version: "passman-dux/9", type: "edit-summary", id, itemId: "u", changes: ch });
});

check("parse edit-summary", () => {
  assert.deepStrictEqual(plain(L.parseBrokerLine(line({ type: "edit-summary", id, labels: ["password", "URI 2 match type"] }))),
    { type: "edit-summary", id, labels: ["password", "URI 2 match type"] });
  assert.deepStrictEqual(plain(L.parseBrokerLine(line({ type: "edit-summary", id, labels: [] }))), { type: "edit-summary", id, labels: [] });
  assert.strictEqual(L.parseBrokerLine(line({ type: "edit-summary", id })), null);
  assert.strictEqual(L.parseBrokerLine(line({ type: "edit-summary", id, labels: [1] })), null);
  assert.strictEqual(L.parseBrokerLine(line({ type: "edit-summary", id, labels: [], extra: 1 })), null);
});

check("parse edit-form", () => {
  const m = L.parseBrokerLine(line({ type: "edit-form", id, itemId: "u", revisionDate: "r1", itemType: "login",
    name: "P", username: "me", uris: [{ uri: "https://a", match: 3 }, { uri: "https://b", match: null }],
    notes: null, folderId: null, folders: [{ id: "f", name: "Work" }],
    fields: [{ index: 0, name: "PIN", type: "hidden", hasValue: true }, { index: 1, name: "Rank", type: "text", value: "7", hasValue: true }],
    hasPassword: true }));
  assert.strictEqual(m.type, "edit-form");
  assert.strictEqual(m.itemType, "login");
  assert.strictEqual(m.uris[0].match, 3);
  assert.strictEqual(m.uris[1].match, null);
  assert.strictEqual(m.fields[0].value, null);
  assert.strictEqual(m.fields[1].value, "7");
  assert.strictEqual(m.hasPassword, true);
  assert.strictEqual(L.parseBrokerLine(line({ type: "edit-form", id, itemId: "u", revisionDate: "r1", itemType: "card",
    name: "P", uris: [], notes: null, folderId: null, folders: [], fields: [], hasPassword: false })), null);
  assert.strictEqual(L.parseBrokerLine(line({ type: "edit-form", id, itemId: "u", revisionDate: "r1", itemType: "login",
    name: "P", uris: [{ uri: "x", match: 9 }], notes: null, folderId: null, folders: [], fields: [], hasPassword: false })), null);
});

check("parse generated, generated-value, edit-saved, edit-error", () => {
  assert.deepStrictEqual(plain(L.parseBrokerLine(line({ type: "generated", id, handle: id }))), { type: "generated", id, handle: id });
  assert.strictEqual(L.parseBrokerLine(line({ type: "generated", id, handle: "x" })), null);
  assert.deepStrictEqual(plain(L.parseBrokerLine(line({ type: "generated-value", id, value: "pw" }))), { type: "generated-value", id, value: "pw" });
  const saved = L.parseBrokerLine(line({ type: "edit-saved", id, itemId: "u", item: { id: "u", name: "P", type: "login", user: "me", folder: null, uris: [], hasPassword: true } }));
  assert.strictEqual(saved.type, "edit-saved");
  assert.strictEqual(saved.item.name, "P");
  assert.deepStrictEqual(plain(L.parseBrokerLine(line({ type: "edit-error", id, code: "conflict" }))), { type: "edit-error", id, code: "conflict" });
  assert.strictEqual(L.parseBrokerLine(line({ type: "edit-error", id, code: "" })), null);
});

check("prompt carries kind and changes", () => {
  const fill = L.parseBrokerLine(line({ type: "prompt", id, item: "P", site: "https://a", pinRequired: false, overwrite: false, totp: false, jev: false, otp: false, kind: "fill" }));
  assert.strictEqual(fill.kind, "fill");
  assert.deepStrictEqual(Array.from(fill.changes), []);
  const edit = L.parseBrokerLine(line({ type: "prompt", id, item: "P", site: "", pinRequired: true, overwrite: false, totp: false, jev: false, otp: false, kind: "edit", changes: ["password", "URI 2 match type"] }));
  assert.strictEqual(edit.kind, "edit");
  assert.deepStrictEqual(Array.from(edit.changes), ["password", "URI 2 match type"]);
  assert.strictEqual(L.parseBrokerLine(line({ type: "prompt", id, item: "P", site: "", pinRequired: true, overwrite: false, totp: false, jev: false, otp: false, kind: "edit" })), null, "edit needs changes");
  assert.strictEqual(L.parseBrokerLine(line({ type: "prompt", id, item: "P", site: "", pinRequired: true, overwrite: false, totp: false, jev: false, otp: false, kind: "other", changes: ["x"] })), null);
});

check("edit error text and changes text", () => {
  assert.strictEqual(L.errorText("conflict"), "The item changed elsewhere. Reload it.");
  assert.strictEqual(L.errorText("not-editable"), "This item cannot be edited here.");
  assert.strictEqual(L.errorText("nothing-changed"), "No changes to save.");
  assert.strictEqual(L.changesText(["password", "name"]), "Changes: password, name");
  assert.strictEqual(L.changesText([]), "No changes");
  assert.strictEqual(L.matchLabel(3), "Exact");
  assert.strictEqual(L.matchLabel(null), "Default");
});

check("edit-form carries URI index/readOnly, field readOnly/fixedType and folderListFailed", () => {
  const m = L.parseBrokerLine(line({ type: "edit-form", id, itemId: "u", revisionDate: "r1", itemType: "login",
    name: "P", username: "me",
    uris: [{ uri: "https://a", match: 3, index: 4 }, { uri: "", index: 5, readOnly: true }],
    notes: null, folderId: null, folderListFailed: true,
    folders: [{ id: "f", name: "Work" }],
    fields: [{ index: 0, name: "PIN", type: "hidden", hasValue: true, readOnly: true },
             { index: 1, name: "Null", type: "text", value: "v", hasValue: true, fixedType: true }],
    hasPassword: true }));
  assert.strictEqual(m.uris[0].index, 4);
  assert.strictEqual(m.uris[1].readOnly, true);
  assert.strictEqual(m.uris[1].index, 5);
  assert.strictEqual(m.fields[0].readOnly, true);
  assert.strictEqual(m.fields[1].fixedType, true);
  assert.strictEqual(m.folderListFailed, true);
  // A URI index must be a non-negative integer.
  assert.strictEqual(L.parseBrokerLine(line({ type: "edit-form", id, itemId: "u", revisionDate: "r1", itemType: "login",
    name: "P", uris: [{ uri: "https://a", index: -1 }], notes: null, folderId: null, folders: [], fields: [], hasPassword: false })), null);
  // readOnly must be a boolean.
  assert.strictEqual(L.parseBrokerLine(line({ type: "edit-form", id, itemId: "u", revisionDate: "r1", itemType: "login",
    name: "P", uris: [{ uri: "https://a", readOnly: "yes" }], notes: null, folderId: null, folders: [], fields: [], hasPassword: false })), null);
});

check("build create and delete messages", () => {
  assert.deepStrictEqual(plain(L.buildCreateOpen(id, "login")), { version: "passman-dux/9", type: "create-open", id, itemType: "login" });
  assert.deepStrictEqual(plain(L.buildCreateOpen(id, "note")), { version: "passman-dux/9", type: "create-open", id, itemType: "note" });
  const ch = { name: "New", totp: { value: "JBSWY3DPEHPK3PXP" } };
  assert.deepStrictEqual(plain(L.buildCreateSummary(id, "login", ch)),
    { version: "passman-dux/9", type: "edit-summary", id, itemType: "login", changes: ch });
  assert.deepStrictEqual(plain(L.buildItemCreate(id, "note", ch)),
    { version: "passman-dux/9", type: "item-create", id, itemType: "note", changes: ch });
  assert.deepStrictEqual(plain(L.buildItemDelete(id, "u")),
    { version: "passman-dux/9", type: "item-delete", id, itemId: "u" });
});

check("parse item-created and item-deleted", () => {
  const created = L.parseBrokerLine(line({ type: "item-created", id,
    item: { id: "n1", type: "note", name: "N", user: null, folder: null, uris: [], hasPassword: false, hasTotp: false } }));
  assert.strictEqual(created.type, "item-created");
  assert.strictEqual(created.item.id, "n1");
  assert.strictEqual(created.item.name, "N");
  assert.strictEqual(created.warning, "");
  assert.strictEqual(L.parseBrokerLine(line({ type: "item-created", id })), null, "item is required");
  const deleted = L.parseBrokerLine(line({ type: "item-deleted", id, itemId: "u" }));
  assert.deepStrictEqual(plain(deleted), { type: "item-deleted", id, itemId: "u", warning: "" });
  assert.strictEqual(L.parseBrokerLine(line({ type: "item-deleted", id, itemId: "" })), null);
});

check("parse create/delete success warnings", () => {
  // A create warning may carry no row at all.
  const noRow = L.parseBrokerLine(line({ type: "item-created", id, warning: "created-no-row" }));
  assert.deepStrictEqual(plain(noRow), { type: "item-created", id, item: null, warning: "created-no-row" });
  const saved = L.parseBrokerLine(line({ type: "item-created", id, warning: "saved-with-warning",
    item: { id: "n1", type: "login", name: "N", user: null, folder: null, uris: [], hasPassword: false, hasTotp: false } }));
  assert.strictEqual(saved.item.id, "n1");
  assert.strictEqual(saved.warning, "saved-with-warning");
  const del = L.parseBrokerLine(line({ type: "item-deleted", id, itemId: "u", warning: "deleted-with-warning" }));
  assert.deepStrictEqual(plain(del), { type: "item-deleted", id, itemId: "u", warning: "deleted-with-warning" });
  // A bad warning type is refused.
  assert.strictEqual(L.parseBrokerLine(line({ type: "item-created", id, warning: 1,
    item: { id: "n1", type: "login", name: "N", user: null, folder: null, uris: [], hasPassword: false, hasTotp: false } })), null);
  assert.strictEqual(L.parseBrokerLine(line({ type: "item-deleted", id, itemId: "u", warning: "" })), null);
});

check("summaryChanges strips secret values", () => {
  const changes = { name: "x", password: { value: "hunter2" }, totp: { value: "JBSWY3DPEHPK3PXP" },
    notes: "hi", uris: [{ uri: "https://a" }] };
  const s = L.summaryChanges(changes);
  assert.deepStrictEqual(plain(s.password), { set: true });
  assert.deepStrictEqual(plain(s.totp), { set: true });
  assert.strictEqual(s.name, "x");
  assert.strictEqual(s.notes, "hi");
  // The original object is not mutated.
  assert.deepStrictEqual(plain(changes.password), { value: "hunter2" });
  // A TOTP clear stays a clear marker.
  assert.deepStrictEqual(plain(L.summaryChanges({ totp: { clear: true } }).totp), { clear: true });
  // A password handle is also replaced by the marker.
  assert.deepStrictEqual(plain(L.summaryChanges({ password: { handle: "0123456789abcdef0123456789abcdef" } }).password), { set: true });
  assert.deepStrictEqual(plain(L.summaryChanges(null)), {});
});

check("warningText gives fixed text", () => {
  assert.strictEqual(L.warningText("saved-with-warning"), "Saved, but the vault did not refresh. Run Sync.");
  assert.strictEqual(L.warningText("created-no-row"), "Created. Run Sync to see it.");
  assert.strictEqual(L.warningText("deleted-with-warning"), "Moved to the trash, but the vault did not refresh. Run Sync.");
});

check("prompt kinds create and delete", () => {
  const create = L.parseBrokerLine(line({ type: "prompt", id, item: "New", site: "", pinRequired: true, overwrite: false, totp: false, jev: false, otp: false, kind: "create", changes: ["name", "password"] }));
  assert.strictEqual(create.kind, "create");
  assert.deepStrictEqual(Array.from(create.changes), ["name", "password"]);
  assert.strictEqual(L.parseBrokerLine(line({ type: "prompt", id, item: "New", site: "", pinRequired: true, overwrite: false, totp: false, jev: false, otp: false, kind: "create" })), null, "create needs changes");
  const del = L.parseBrokerLine(line({ type: "prompt", id, item: "P", site: "", pinRequired: false, overwrite: false, totp: false, jev: false, otp: false, kind: "delete" }));
  assert.strictEqual(del.kind, "delete");
  assert.deepStrictEqual(Array.from(del.changes), []);
  assert.strictEqual(L.parseBrokerLine(line({ type: "prompt", id, item: "P", site: "", pinRequired: false, overwrite: false, totp: false, jev: false, otp: false, kind: "delete", changes: ["x"] })), null, "delete forbids changes");
});

check("edit-form parse carries hasTotp", () => {
  const m = L.parseBrokerLine(line({ type: "edit-form", id, itemId: "u", revisionDate: "r1", itemType: "login",
    name: "P", username: null, uris: [], notes: null, folderId: null, folders: [], fields: [], hasPassword: true, hasTotp: true }));
  assert.strictEqual(m.hasTotp, true);
  const n = L.parseBrokerLine(line({ type: "edit-form", id, itemId: "u", revisionDate: "r1", itemType: "login",
    name: "P", username: null, uris: [], notes: null, folderId: null, folders: [], fields: [], hasPassword: true }));
  assert.strictEqual(n.hasTotp, false, "default false");
  assert.strictEqual(L.parseBrokerLine(line({ type: "edit-form", id, itemId: "u", revisionDate: "r1", itemType: "login",
    name: "P", username: null, uris: [], notes: null, folderId: null, folders: [], fields: [], hasPassword: true, hasTotp: "yes" })), null);
});
console.log(count + " checks passed");

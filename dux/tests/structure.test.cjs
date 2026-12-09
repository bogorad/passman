// Structure checks for the Dux plugin. Screens and components are view only:
// they never reference the broker Socket or a Process. Only PassmanService
// owns those. Every file derived from dms-bitwarden-cli starts with its notice.
const fs = require("fs");
const path = require("path");
const assert = require("assert");

const dux = path.join(__dirname, "..");
let count = 0;
function check(name, fn) {
  fn();
  count++;
  console.log("ok - " + name);
}

function walk(dir, out) {
  for (const name of fs.readdirSync(dir)) {
    const full = path.join(dir, name);
    const st = fs.statSync(full);
    if (st.isDirectory()) {
      if (name === "tests") continue;
      walk(full, out);
    } else if (name.endsWith(".qml")) {
      out.push(full);
    }
  }
  return out;
}

// Every file under dux/ (the QML walk stops at tests; this one does not).
function walkAll(dir, out) {
  for (const name of fs.readdirSync(dir)) {
    const full = path.join(dir, name);
    const st = fs.statSync(full);
    if (st.isDirectory())
      walkAll(full, out);
    else
      out.push(full);
  }
  return out;
}

// The nix packaging replaces these in every file, so they must stay confined
// to PassmanService.qml. Build them here so this file does not hold the exact
// token either (B9).
const RBW_PLACEHOLDER = "__DMS_" + "RBW_COMMAND__";
const WL_COPY_PLACEHOLDER = "__DMS_" + "WL_COPY_COMMAND__";

const allQml = walk(dux, []);
const rel = p => path.relative(dux, p);
const read = p => fs.readFileSync(p, "utf8");
const inDir = sub => allQml.filter(p => rel(p).startsWith(sub + path.sep));

check("qml files exist", () => {
  assert.ok(allQml.length >= 10);
  assert.ok(inDir("components").length >= 4, "components/ has four files");
  assert.ok(inDir("screens").length >= 4, "screens/ has four files");
});

check("screens and components never reference Socket or Process", () => {
  for (const p of inDir("components").concat(inDir("screens"))) {
    const src = read(p);
    assert.ok(!/\bSocket\b/.test(src), rel(p) + " must not reference Socket");
    assert.ok(!/\bProcess\b/.test(src), rel(p) + " must not reference Process");
    assert.ok(!/Quickshell\.Io/.test(src), rel(p) + " must not import Quickshell.Io");
  }
});

check("only PassmanService owns the Socket and the Process", () => {
  const owners = allQml.filter(p => /\bSocket\s*\{/.test(read(p)) || /\bProcess\s*\{/.test(read(p)));
  assert.deepStrictEqual(owners.map(rel), [path.join("PassmanService.qml")]);
  const service = read(path.join(dux, "PassmanService.qml"));
  assert.ok(/\bSocket\s*\{/.test(service));
  assert.ok(/\bProcess\s*\{/.test(service));
});

check("Dux never runs rbw get or rbw unlocked", () => {
  const rbwGet = new RegExp('"' + RBW_PLACEHOLDER + '"\\s*,\\s*"get"');
  const rbwUnlocked = new RegExp('"' + RBW_PLACEHOLDER + '"\\s*,\\s*"unlocked"');
  for (const p of allQml) {
    const src = read(p);
    assert.ok(!rbwGet.test(src), rel(p));
    assert.ok(!rbwUnlocked.test(src), rel(p));
  }
});

check("command placeholders appear only in PassmanService.qml", () => {
  const files = walkAll(dux, []);
  const countIn = (src, token) => src.split(token).length - 1;
  const holders = (token) => files.filter(p => countIn(read(p), token) > 0).map(rel).sort();
  assert.deepStrictEqual(holders(RBW_PLACEHOLDER), ["PassmanService.qml"]);
  assert.deepStrictEqual(holders(WL_COPY_PLACEHOLDER), ["PassmanService.qml"]);
  const service = read(path.join(dux, "PassmanService.qml"));
  assert.strictEqual(countIn(service, RBW_PLACEHOLDER), 2, "RBW placeholder for unlock and lock");
  assert.strictEqual(countIn(service, WL_COPY_PLACEHOLDER), 1, "wl-copy placeholder once");
});

check("every derived file starts with the dms-bitwarden-cli notice", () => {
  const derived = allQml.filter(p => {
    const r = rel(p);
    return r.startsWith("components" + path.sep) || r.startsWith("screens" + path.sep) || r === "PassmanWidget.qml";
  });
  for (const p of derived) {
    const first = read(p).split("\n")[0];
    assert.ok(/^\/\/ Derived from coldi1337\/dms-bitwarden-cli@fae8cc8 .+ \(MIT\)\. See dux\/THIRD-PARTY-NOTICES\.md\.$/.test(first), rel(p) + " first line: " + first);
  }
});

check("PassmanProtocol.js is pure (no QML, no I/O)", () => {
  const src = read(path.join(dux, "PassmanProtocol.js"));
  assert.ok(src.startsWith(".pragma library"));
  assert.ok(!/import QtQuick/.test(src));
  assert.ok(!/\bSocket\b/.test(src));
  assert.ok(!/\bProcess\b/.test(src));
});

check("plugin.json is the composite with the expected wiring and the product version", () => {
  const j = JSON.parse(read(path.join(dux, "plugin.json")));
  assert.strictEqual(j.id, "passman");
  const product = JSON.parse(read(path.join(dux, "..", "extension", "packaging", "manifest.json")));
  assert.strictEqual(j.version, product.version);
  assert.strictEqual(j.type, "composite");
  assert.deepStrictEqual(j.capabilities, ["daemon", "dankbar-widget"]);
  assert.deepStrictEqual(j.dependencies, ["rbw", "wl-copy"]);
  assert.strictEqual(j.requires_dms, ">=2.1.2");
  assert.strictEqual(j.components.daemon, "./PassmanDaemon.qml");
  assert.strictEqual(j.components.widget, "./PassmanWidget.qml");
  assert.strictEqual(j.settings, "./PassmanSettings.qml");
});

console.log(count + " checks passed");

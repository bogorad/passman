# Passman native broker

This directory contains the Go broker, the relay, the wire protocols, and the
synthetic test hosts. See the [design](../docs/design.md) for the approval path.
See [implementation status](../docs/implementation-status.md) for the gap between
that design and the current code. The
[live test](../tests/live/README.md) runs the broker with socket activation, a
synthetic `rbw` and a fake `logind`. The broker is not
installed as a service on a real desktop yet.

The Go module is `passsman/broker`. Build and test commands are in
[Native checks](#native-checks).

## Processes and sockets

| Executable | Role |
| --- | --- |
| [`passsman-host`](cmd/passsman-host/main.go) | The broker. A systemd user service. It takes two sockets from socket activation and loads `/etc/passsman/host.json`. |
| [`passsman-bridge`](cmd/passsman-bridge/main.go) | The relay. Chrome starts it as the native host. |

The unit templates are [`passsman-host.service.in`](passsman-host.service.in),
[`passsman-native.socket.in`](passsman-native.socket.in), and
[`passsman-dux.socket.in`](passsman-dux.socket.in). The two socket units listen
on `%t/passman/native.sock` and `%t/passman/dux.sock`. Each has mode `0600` in
a `0700` directory. The file descriptor names are `native` and `dux`.
`passsman-host` needs exactly these two descriptors (`LISTEN_FDS=2`).
The service has hardening such as `NoNewPrivileges`, `PrivateTmp`, and
`ProtectSystem=strict` with `ReadWritePaths`. The hardening is untested.

The relay takes the extension origin from `argv[1]`, as Chrome supplies it. It
reads `/etc/passsman/native-bridge.json`, which has one field:

```json
{"extensionOrigin": "chrome-extension://<32 letters a-p>/"}
```

The relay exits if `argv[1]` is not that origin. It connects to
`$XDG_RUNTIME_DIR/passman/native.sock`. It checks that `XDG_RUNTIME_DIR` and
`passman/` are owned by the user with mode `0700`, and that the broker peer has
the same UID. Then it copies frames between Chrome and the broker.

The broker accepts a relay connection only when the peer has the broker's UID
and runs the configured relay executable. The Dux socket accepts peers with the
broker's UID. The newest connection replaces the older one. The broker closes
the old connection. A prompt still pending on the old connection ends as
`dux-unavailable`.

### Configuration

The broker reads `/etc/passsman/host.json`. Both files must be in a directory
and file owned by root and not writable by group or others. The broker file
has these fields. `host.json` rejects unknown fields.

| Field | Meaning |
| --- | --- |
| `extensionOrigin` | The one allowed extension origin. |
| `account` | Account name for the PIN verifier. Text, at most 128 bytes. |
| `vaultPinHelper` | Absolute path of the vault-PIN verifier command. |
| `vaultPinStore` | Absolute path of the verifier store. |
| `rbw` | Absolute path of `rbw`. |
| `rbwCache` | Absolute path of the `rbw` cache file. |
| `attemptsPath` | Absolute path of the attempt counter file. |
| `relayExecutable` | Absolute path of `passsman-bridge`. |
| `defaultUriMatch` | Optional. The match type for a saved URI that has none: `base-domain` (default), `host`, `starts-with`, `exact`, `regex`, or `never`. |
| `jevKeyFile` | Optional. Absolute path of the file that holds the Jev (TypeSafe) API key. Default `/run/secrets/api_keys/typesafe_ai`. See [Ask Jev](#ask-jev). |
| `jevModel` | Optional. The pinned Jev model. Default `jev-1.14.0`. |
| `jevMinConfidence` | Optional. A number from 0.5 to 1. The lowest confidence of an accepted Jev choice. Default `0.8`. |
| `mappingsPath` | Optional. Absolute path of the [field mappings file](#field-mappings). Default `mappings.json` in the directory of `attemptsPath`. |
| `wlCopy` | Optional. Absolute path of `wl-copy`. When empty the broker looks it up on `PATH` at start. See [One-time code](#one-time-code-after-a-fill). |
| `timeout` | Optional. Absolute path of `timeout`. When empty the broker looks it up on `PATH` at start. |

All paths must be clean and absolute. See [`HostConfig`](host.go).
The broker reads `host.json` once, at start. Change a key and restart the
service.

The `rbwCache` file is not read. Only its size, modification time and identity
are checked, to find a vault change. See [Matching](#matching).

## Native protocol

The [Go protocol](protocol.go) and [TypeScript contract](../extension/src/contracts/broker.ts)
define bounded UTF-8 JSON with a four-byte little-endian length prefix. The
maximum frame is 64,000 bytes. The version string is `passsman/9`. Version 2 added `frameUrl`. Version 3 added `native-filled`. Version 4 added `native-ask-jev`, the mapping messages, `native-diag`, the `jevRoles` flag of `native-approve`, and `diagnostics` in `native-status`. Version 5 changed the explorer hint answer from an origin to the active tab URL without its fragment. Version 6 reports every detection group (max 8) with flow, candidates, blockers, context flags and field visibility. Version 7 adds `native-state`, `pin` in `native-status`, `hasTotp` in `native-matches` and the `no-totp` code. Version 8 removes `native-diag`, the `diagnostics` flag of `native-status`, the diagnostic events and the `diagnostics` host config key. Version 9 adds `native-release-identifier` and `native-identifier`: the username-only public-value path with no approval. The broker
rejects duplicate keys and unknown fields. It closes the connection on a
malformed frame. Requests cannot carry a PIN, a command, a socket path, an
approval flag, or credential values.

Request types from the extension:

| Type | Use |
| --- | --- |
| `native-associate` | Start a session. The reply is `native-status`. |
| `native-status` | The reply is `native-status` with `lock.locked` and `pin`. `lock.locked` is true when `rbw unlocked` fails. `pin` is `needed` or `given`. |
| `native-count` | Needs `context` and `frameUrl`. The reply is `native-count` with `count`, an integer from 0 to 10000. It uses the same match rule and empty-item filter as `native-match`. It needs no PIN and no Dux. The broker answers from the [match index](#matching), which it builds again only when the `rbw` cache changes. |
| `native-match` | Needs `context` and `frameUrl`. The reply is `native-matches` with `items`: a list of `{"id", "name", "hasTotp"}`. `hasTotp` comes from the match index flag. Items with neither a username nor a password are omitted. It needs no PIN and no Dux. |
| `native-approve` | Needs `context`, `frameUrl`, `plan`, and `itemId`. May have `jevRoles: true` (only the value `true`) when an assigned field got its role from Jev. The broker then sets `jev` in the Dux prompt. The reply is `native-approved` with `grantId` and `grant`. |
| `native-ask-jev` | Needs `context` and `form`. The reply is `native-jev` with `jev`. See [Ask Jev](#ask-jev). |
| `native-mappings-list` | May have `origin` (an exact web origin) and `after` (a mapping ID). The reply is `native-mappings` with `items` and `next`. See [Field mappings](#field-mappings). |
| `native-mapping-put` | Needs `mapping`. The reply is `native-mapping-saved`. |
| `native-mapping-delete` | Needs `mappingId`. The reply is `native-mapping-deleted`. It is not an error when the ID is absent. |
| `native-release` | Needs `context`, `frameUrl`, `operation`, and `grantId`. The reply is `native-released` with `values`. |
| `native-release-identifier` | Needs `context`, `frameUrl`, and `itemId`. The broker checks the session, that the item matches the frame URL, and that it has a username. The reply is `native-identifier` with `value`: the username only. It needs no grant, no Dux prompt and no PIN. It never releases a password or a one-time code. It returns the username from the `rbw list --raw` metadata in the match index, so it never runs `rbw get --raw` and items that would ask for a reprompt still work. It allows 30 releases for each session in one minute; more get `rate-limited`. It can answer `vault-locked`, `item-not-found`, `no-username` and `index-building`. |
| `native-cancel` | Needs `grantId`. The reply is `native-cancelled`. |
| `native-filled` | Needs `grantId`, `status` (`filled`, `partial`, `cancelled` or `abstained`), and `completedHandles`: the plan handles that the page wrote. `filled` and `partial` list at least one handle. `cancelled` and `abstained` list none. The extension sends it after the commit reply and before `native-cancel`. The grant must be consumed, and one report is accepted for each grant (a second one gets `replayed`; a handle that is not in the plan gets `invalid-request`). The reply is `native-filled` with no other field. See [One-time code](#one-time-code-after-a-fill). |
| `native-lock` | Changes nothing. The reply is a `native-status`. Kept for old extensions. |
| `native-unlock` | Rejected with `unsupported-operation`. |

Example `native-match` exchange:

```json
{"version":"passsman/9","type":"native-match","requestId":"1","context":{"...":"..."},"frameUrl":"https://www.example.com/login?next=1"}
{"version":"passsman/9","type":"native-matches","requestId":"1","items":[{"id":"<item UUID>","name":"Example","hasTotp":false}]}
```

A reply has at most 64 items. A name is the `.name` of the item in
`rbw list --raw`. An item matches when one of its saved URIs matches
`frameUrl` by the Bitwarden match type of that URI (see [Matching](#matching)).
`frameUrl` is the URL of the recipient frame without the `#fragment`. It must
be an `http` or `https` URL with no user info, at most 2,048 bytes, and it must
have the origin `context.frameOrigin`. Any other request type must not have it.
The broker uses `frameUrl` for that one request only. It never logs it, stores
it, or puts it in an error. `native-approve` fails with `item-not-found` unless
the ID is in the current matches for that URL. The fill stays bound to the
frame origin and the document.

Error replies have the type `native-error` and a fixed `code`. The codes for
the pick-then-approve flow are:

| Code | Meaning |
| --- | --- |
| `vault-locked` | `rbw unlocked` fails. |
| `item-not-found` | The picked ID does not match this frame URL now. |
| `no-username`, `no-password` | The item has no username, or no password, that the fill needs. |
| `no-totp` | A one-time code fill (`otp`) chose an item with no TOTP. |
| `reprompt-required` | The item asks for the master password again. The broker runs `rbw` non-interactively, so it cannot open pinentry and never blocks. Reopen the item in Bitwarden to unlock it there. |
| `index-building` | The match index is still being built. Try again. |
| `dux-unavailable` | No Dux plugin is connected, or its connection ended. |
| `dux-busy` | Dux already shows another prompt. |
| `jev-unavailable` | Ask Jev failed: no key, network error, timeout (10 s), HTTP error, a bad answer, or another request is running. |
| `jev-no-fields` | Jev answered, and no choice passed the checks. |
| `mappings-unavailable`, `mappings-full` | The mappings file cannot be read or written (a corrupt file is never reset), or a bound is reached. |
| `denied` | The user denied the fill, or the PIN was wrong. |
| `rate-limited` | The PIN attempt delay is active, another PIN prompt runs, or the identifier release limit (30 per session per minute) is reached. |
| `sleep-watch-unavailable` | The sleep watcher does not hold its inhibitor lock yet, so PIN approval is refused. |
| `stale-context`, `replayed`, `expired`, `cancelled` | The operation, grant, or document is no longer valid. |
| `invalid-request`, `not-associated`, `unsupported-operation`, `unavailable` | Bad input, a missing association, a refused operation, or a backend failure. |

Other codes exist for the generation and capture protocol (`native-flow`). The
real host has no adapter for that protocol, and no v1 UI uses it.

The broker also sends one request of its own on the same port. The extension
answers it. The answer is a filter hint for the explorer. It grants nothing.

```json
{"version":"passsman/9","type":"native-active-origin-query","requestId":"h-<hex>"}
{"version":"passsman/9","type":"native-active-origin","requestId":"h-<hex>","url":"https://example.com/login?next=1","focusedAt":1790000000000}
```

The extension answers with `"url":null,"focusedAt":null` when it has no
normal-window URL. It removes the fragment before sending the URL. The broker
asks every associated session. It uses the answer with the latest `focusedAt`
and waits at most one second in all. The broker uses the URL once to mark
matching explorer items. The Dux filter label is the URL origin.

The broker also pushes the vault state to every associated session. This
message needs no reply. It goes on the same port as `native-active-origin-query`.
The broker sends it when `locked` or `pin` changes. A PIN expiry (sleep) also
counts as a change.

The broker reads the state under one lock and records the change there. It
sends the state to Chrome after it releases the lock. Each link has a 2 s
write deadline and drops an older state message. One relay that does not read
does not block the poll, a PIN expiry or a new Dux connection.

```json
{"version":"passsman/9","type":"native-state","lock":{"locked":true},"pin":"needed"}
```

Approval binds the plan to the session, origin, document, field handles, and
item. The broker reserves the operation before prompting. It consumes the grant
before it reads any values. It checks state and item metadata again before
release. The worker delivers once to the prepared document. A distinct
embedding origin shows both origins in the Dux prompt. A new connection
needs association and fresh approval.

## Dux socket (`passman-dux/9`)

The Dux plugin connects to `dux.sock`. Each message is one JSON object on one
line, ended by LF, in UTF-8. The version is `passman-dux/9`. Dux sends ordinary
lines of at most 4,096 bytes; the large write lines `edit-save`, `item-create`
and `edit-summary` may reach 256 KiB (24 KiB of notes plus 50 x 4 KiB fields).
The broker sends lines of at most 65,536 bytes. The broker
rejects duplicate keys and unknown fields in a line from Dux. A bad line from
Dux ends the connection. The `id` is 32 lowercase hex characters. The broker makes it for a
prompt. Dux makes it for an explorer request.

The broker sends `hello` as its first line. Dux then sends its own `hello` with
`clipboardClear`: one of 0, 10, 20, 30, 60, 120 or 300. Any other first line,
or a different version, ends the connection. After a valid hello the broker
sends `vault`. Dux checks the version of the broker `hello`. On a mismatch, Dux
shows a grey icon with the text "Passman broker version does not match this
plugin." Then it waits 30 s before the next try.

### Broker to Dux: hello, vault, prompt, cancel

The broker sends `hello` at once when a connection opens.

```json
{"version":"passman-dux/9","type":"hello"}
```

The broker sends `vault` after the hello and on each change. `pin` is
`needed` or `given`. `vault` replaces the old `state` message.

```json
{"version":"passman-dux/9","type":"vault","locked":false,"pin":"needed"}
```

`prompt` asks for one approval. `embeddedIn` is present only for an embedded
frame, and then `site` is the frame origin. `pinRequired` is true when the
PIN is not authorized. `overwrite` is true when the fill may replace existing
field values. `totp` is true when the one-time code goes to the clipboard after
the fill. `otp` is true when this fill writes a one-time code; then `totp` is
false. `jev` is true when the fill uses field roles that Jev chose (see
[Ask Jev](#ask-jev)): the popup then says "Field roles from Jev." `item` is the
item name.

```json
{"version":"passman-dux/9","type":"prompt","id":"0123456789abcdef0123456789abcdef","item":"Example","site":"https://example.com","pinRequired":true,"overwrite":false,"totp":false,"otp":true,"jev":false}
```

`kind` is `fill` (the default) or `edit`. An `edit` prompt carries an empty `site`, no `embeddedIn`, and `overwrite`, `totp`, `otp` and `jev` false; it carries `changes`, the human labels of the parts an edit changes (for example `password`, `URI 2 match type`). The same `answer`/`prompt-result` path and PIN rule apply.

```json
{"version":"passman-dux/9","type":"prompt","id":"0123456789abcdef0123456789abcdef","item":"PayPal","site":"","pinRequired":true,"overwrite":false,"totp":false,"otp":false,"jev":false,"kind":"edit","changes":["password","URI 2 match type"]}
```

`cancel` withdraws a prompt, for example when Chrome cancels or the PIN
expires.

```json
{"version":"passman-dux/9","type":"cancel","id":"0123456789abcdef0123456789abcdef"}
```

`prompt-result` is the final result of one prompt. The broker sends it once for
each prompt, after it processes the answer. It also sends it when the prompt
ends without an answer. `result` is `approved`, `denied`, `wrong-pin`,
`rate-limited`, `sleep-watch-unavailable` or `cancelled`. `retryAfter` is an
integer count of seconds. It is present only with `wrong-pin` or `rate-limited`
while the attempt delay is active. A wrong PIN ends the fill.

```json
{"version":"passman-dux/9","type":"prompt-result","id":"0123456789abcdef0123456789abcdef","result":"wrong-pin","retryAfter":12}
```

`notice` reports one event after an approval. It has a fixed `code` and the
fields of that code:

- `fill-done` with `item` and `status` (`filled` or `partial`). Not sent for
  a fill that used the one-time code continuation: that fill gets
  `otp-continued` only.
- `fill-failed` with `item`.
- `totp-copied` with `clearAfter` (an integer, or `null`).
- `totp-failed` with no other field.
- `otp-continued` with `item`. Sent after the fill reports `filled` or `partial`.
- `locked` with no other field. Sent after a Dux `lock`: the PIN authorization
  ended, open prompts, grants, continuations and the explorer session were
  cancelled, and the vault state was pushed again.

```json
{"version":"passman-dux/9","type":"notice","code":"fill-done","item":"Example","status":"filled"}
{"version":"passman-dux/9","type":"notice","code":"totp-copied","clearAfter":30}
{"version":"passman-dux/9","type":"notice","code":"otp-continued","item":"Example"}
{"version":"passman-dux/9","type":"notice","code":"locked"}
```

`prompt-result` and `notice` never carry a value, a URL or a code.

### Dux to broker: hello, settings, refresh, lock, answer

The first line from Dux is `hello` with `clipboardClear`.

```json
{"version":"passman-dux/9","type":"hello","clipboardClear":30}
```

Dux sends `settings` when the clipboard clear time changes. It has the same
`clipboardClear` value.

```json
{"version":"passman-dux/9","type":"settings","clipboardClear":60}
```

Dux sends `refresh` after `rbw unlock` ends. The broker then checks
`rbw unlocked` and sends `vault` if the state changed.

```json
{"version":"passman-dux/9","type":"refresh"}
```

Dux sends `lock` for the Lock action (the header button, Ctrl+L in the panel,
or `dms ipc call passman lock`). It has no other field. The broker expires the
PIN authorization at once, cancels open prompts, grants, continuations and the
explorer session, drops the match index, then checks `rbw unlocked` and pushes
`vault` and `native-state`, and sends the `locked` notice. The broker never
runs `rbw lock`; Dux runs it after it sends this line.

```json
{"version":"passman-dux/9","type":"lock"}
```

Dux answers a prompt with the same `id`. `pin` is six ASCII digits. It must be
present when the prompt had `pinRequired` true and `approved` is true. It must
be absent otherwise. A mismatch ends the connection. An answer with an old `id`
is ignored. After use the broker clears the PIN buffer.

```json
{"version":"passman-dux/9","type":"answer","id":"0123456789abcdef0123456789abcdef","approved":true,"pin":"123456"}
{"version":"passman-dux/9","type":"answer","id":"0123456789abcdef0123456789abcdef","approved":false}
```

The broker shows one prompt at a time. A second fill gets `dux-busy`. A
fill with no Dux gets `dux-unavailable`.

### Explorer

Dux sends `explorer-open` to get the items. It needs `rbw` unlocked and no PIN.
The newest `explorer-open` supersedes one still in flight. A close also ends
the open in flight.

```json
{"version":"passman-dux/9","type":"explorer-open","id":"<hex>"}
```

`explorer-open` reads `rbw list --raw` one time. The broker keeps the Login and
Secure Note list (with no secrets) until `explorer-close`, the next
`explorer-open`, a lock, a sleep, or a disconnect. `item-details`, `password`,
`field`, `totp` and `copy` check the item ID against that list. With no session
list they answer `item-not-found`. `item-details`, `password` and `field` each
run exactly one `rbw get --raw -- <UUID>`.

The broker clears the list on every failed open and on a new Dux connection.
An open that finishes after a close or a newer open does not install its list.

Dux sends `explorer-close` to drop the session list. It has no other field.

```json
{"version":"passman-dux/9","type":"explorer-close"}
```

The broker sends the full list of Login and Secure Note items on every open.
It sends `explorer-items` lines in chunks of at most 100 items and 40 KiB.
Only the last line has `"done":true` and `hint`. The hint is the active tab's
origin, or `null` when Chrome supplies no usable URL.

With a site hint, every item has a boolean `hintMatch`. It is true when the
broker's URI matcher accepts the active tab URL for that item. The matcher
uses each saved URI's match type and the configured default. With no site
hint, the broker omits `hintMatch` from every item. The broker uses the URL
only for this open. It never logs the URL.

Dux keeps all chunks. With a non-null `hint`, Dux shows the host of the hint
in a site chip, and the chip is on. In `PassmanProtocol.js`, `filterItems`
then keeps only the rows with `item.hintMatch === true`, and the name and
username search runs inside that set. When the user removes the chip, Dux
shows every item from the same reply.

Each item has `id`, `name`, `user`, `folder`, `uris`, `type`, `hasPassword` and
`hasTotp`. The type is `"login"` or `"note"`. The user and folder can be
`null`. The URIs form an array, which can be empty. `hasPassword` and
`hasTotp` come from the match index; a `note` always has both `false`. They
tell Dux which copy buttons to show and hold no secret. The size limit for
item metadata is 16 KiB before the broker adds `hintMatch`.

```json
{"version":"passman-dux/9","type":"explorer-items","id":"11111111111111111111111111111111","items":[{"id":"aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa","name":"PayPal","user":null,"folder":null,"uris":["https://paypal.com/"],"type":"login","hasPassword":true,"hasTotp":true,"hintMatch":true},{"id":"bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb","name":"Travel note","user":null,"folder":null,"uris":[],"type":"note","hasPassword":false,"hasTotp":false,"hintMatch":false}],"done":true,"hint":"https://www.paypal.com"}
```

Opening the same vault without a site hint gives the following reply.

```json
{"version":"passman-dux/9","type":"explorer-items","id":"22222222222222222222222222222222","items":[{"id":"aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa","name":"PayPal","user":null,"folder":null,"uris":["https://paypal.com/"],"type":"login","hasPassword":true,"hasTotp":true},{"id":"bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb","name":"Travel note","user":null,"folder":null,"uris":[],"type":"note","hasPassword":false,"hasTotp":false}],"done":true,"hint":null}
```

Dux sends `password` to reveal one password. It works only for a `login`
item. For a note, the broker answers `item-not-found`. At most four
`password`, `item-details`, `field`, `totp` and `copy` requests run at once on
one connection in all. One more gets `busy`.

```json
{"version":"passman-dux/9","type":"password","id":"<hex>","itemId":"<UUID>"}
{"version":"passman-dux/9","type":"password","id":"<hex>","itemId":"<UUID>","password":"..."}
```

The broker reads only the password field of that ID with `rbw`, after it checks
that the ID is in the session list.

Dux sends `item-details` to get the notes and the field names of a `login` or
`note` item. The reply has `notes` (a string or `null`) and `fields`, one entry
for each custom field, with its `index` and its `name` (a string or `null`).
It has no field value. The broker runs `rbw get --raw -- <UUID>` and decodes only
`notes` and the field names. It clears the output at once. It never keeps the
password, the TOTP, or the history. Notes over 24 KiB give `too-large`. A reply
line that would be over 64 KiB also gives `too-large`.

```json
{"version":"passman-dux/9","type":"item-details","id":"<hex>","itemId":"<UUID>"}
{"version":"passman-dux/9","type":"item-details","id":"<hex>","itemId":"<UUID>","notes":"text","fields":[{"index":0,"name":"Question"},{"index":1,"name":null}]}
```

Dux sends `field` to get the value of one custom field. `index` is an integer
from 0 to 9999. The broker runs `rbw get --raw -- <UUID>` again. A `null` value
is the empty string. An index past the last field gives `field-not-found`. A
value over 4096 bytes gives `too-large`. The broker clears the value buffer
after it writes the reply.

```json
{"version":"passman-dux/9","type":"field","id":"<hex>","itemId":"<UUID>","index":0}
{"version":"passman-dux/9","type":"field","id":"<hex>","itemId":"<UUID>","index":0,"value":"..."}
```

Dux sends `totp` to read the current one-time code of a `login`. The broker
runs `rbw code -- <UUID>` for the code. It reads the period from `data.totp` of
`rbw get --raw` (an `otpauth` URI `period=` parameter, or a bare secret with
period 30) and drops the secret at once. The reply holds only the code, the
period and the seconds left: `remaining` is the period minus the Unix time
modulo the period. An item without TOTP gives `no-totp`.

```json
{"version":"passman-dux/9","type":"totp","id":"<hex>","itemId":"<UUID>"}
{"version":"passman-dux/9","type":"totp","id":"<hex>","itemId":"<UUID>","code":"123456","period":30,"remaining":18}
```

Dux sends `sync` to run `rbw sync`. The broker runs it with a bounded timeout,
then replies `synced`; the match index is dropped and rebuilt in the background
so the reply never waits for it. Only one sync runs per connection at a time: a
second gets `busy`. Dux sends `explorer-open` again to load the new list. A
failed `rbw sync` gives `sync-failed`; a locked vault gives `vault-locked`.

```json
{"version":"passman-dux/9","type":"sync","id":"<hex>"}
{"version":"passman-dux/9","type":"synced","id":"<hex>"}
```

Dux sends `copy` to copy one secret value. `what` is `password`, `notes`, `totp`
or `field`. For `totp` the broker runs `rbw code` and copies the code with the
sensitive path; the code never enters Dux. `index` is present only with `field`
(0 to 9999). The broker reads the value with `rbw get --raw` and writes it to
the clipboard through the broker. The value never enters Dux. The clear time is
from the last `hello` or `settings`. The reply is `copied` with `clearAfter`:
an integer count of seconds, or `null` for never. An empty password gives
`no-password`.

The broker waits a short bounded time for `wl-copy` to fail at start. A
non-zero exit in that window gives `clipboard-unavailable`. When
`WAYLAND_DISPLAY` is empty at start the broker logs one line:
`clipboard: no WAYLAND_DISPLAY`.

```json
{"version":"passman-dux/9","type":"copy","id":"<hex>","itemId":"<UUID>","what":"password"}
{"version":"passman-dux/9","type":"copy","id":"<hex>","itemId":"<UUID>","what":"field","index":0}
{"version":"passman-dux/9","type":"copied","id":"<hex>","clearAfter":30}
```

A failure gives `explorer-error`. The `code` is `vault-locked`, `unavailable`,
`busy`, `item-not-found`, `field-not-found`, `too-large`, `reprompt-required`
(the item asks for the master password again), `clipboard-unavailable`,
`no-totp` (for `totp`), `sync-failed` (for `sync`), or (for `password` only)
`no-password`, when the saved password is null or empty.

```json
{"version":"passman-dux/9","type":"explorer-error","id":"<hex>","code":"vault-locked"}
```

### Editing

Dux edits Login and Secure Note items through these messages. The task is
step 1 and step 2 of [vault-edit](../docs/adr/vault-edit.md): `rbw item edit`,
`rbw item create` and `rbw item delete` (to the trash).

`edit-open` starts one edit. It runs `rbw item get -- <UUID>` and keeps the
full item JSON in broker memory for the session only (one session per Dux
connection). It refuses a type other than login or note with `not-editable`
and an item that asks for the master password again with `reprompt-required`.
The reply `edit-form` never holds the password, a TOTP secret or a hidden
field value: it carries `hasPassword`, `hasTotp` and, per field, `hasValue`.
`itemType` is `login` or `note` (`type` is the message type). `match` is the
Bitwarden match type or null. `folders` come from `rbw folder list`.

```json
{"version":"passman-dux/9","type":"edit-form","id":"<hex>","itemId":"<UUID>","revisionDate":"<text>","itemType":"login","name":"PayPal","username":"me","uris":[{"uri":"https://paypal.com/","match":null}],"notes":null,"folderId":null,"folders":[{"id":"<UUID>","name":"Work"}],"fields":[{"index":0,"name":"PIN","type":"hidden","hasValue":true},{"index":1,"name":"Rank","type":"text","value":"7","hasValue":true}],"hasPassword":true,"hasTotp":true}
```

`generate` runs `rbw generate <length>` (8 to 128, default 20; no name, no
write) and keeps the value under a random handle for the session. The reply is
`generated` with the `handle`. `generated-reveal` returns the value once in
`generated-value`.

```json
{"version":"passman-dux/9","type":"generate","id":"<hex>","length":20}
{"version":"passman-dux/9","type":"generated","id":"<hex>","handle":"<hex>"}
{"version":"passman-dux/9","type":"generated-reveal","id":"<hex>","handle":"<hex>"}
{"version":"passman-dux/9","type":"generated-value","id":"<hex>","value":"..."}
```

`edit-summary` asks only for the human change labels of a pending save, so the
summary Dux shows before Confirm is exactly what the approval prompt will say.
It carries `itemId` and the same `changes` object, but never the secret values:
`password` and `totp` are sent as a marker (`{"set":true}` or, for TOTP,
`{"clear":true}`) instead of a value or handle. The reply is `edit-summary`
with the label list (`nothing` when no part is a real change).

```json
{"version":"passman-dux/9","type":"edit-summary","id":"<hex>","itemId":"<UUID>","changes":{"password":{"set":true},"totp":{"set":true},"notes":"...","uris":[{"index":1,"uri":"https://paypal.com/","match":3}]}}
{"version":"passman-dux/9","type":"edit-summary","id":"<hex>","labels":["password","URI 2 match type"]}
```

`edit-save` carries `itemId`, the base `revisionDate` and `changes`. `changes`
holds only the changed keys: `name`, `username`, `password`
(`{"value":...}` or `{"handle":"<hex>"}`), `totp` (`{"value":"<base32 or
otpauth URI>"}` or `{"clear":true}`, write only), `uris` (the full new list),
`notes`, `folderId` (or null) and `fields` (the full new list; a hidden field
that keeps its stored value is `{"keep":<index>}`). The broker validates
strictly, asks for approval through a `prompt` of kind `edit`, re-reads the
item, checks that its `revisionDate` equals the base (else `conflict`), applies
only the changes to that fresh JSON (keeping every other key), and writes with
`rbw item edit -- <UUID>`, the JSON on stdin with the base `revisionDate`. The
reply is `edit-saved` with the new list row.

```json
{"version":"passman-dux/9","type":"edit-save","id":"<hex>","itemId":"<UUID>","revisionDate":"<text>","changes":{"password":{"value":"..."},"totp":{"value":"JBSWY3DPEHPK3PXP"},"uris":[{"uri":"https://paypal.com/","match":3}]}}
{"version":"passman-dux/9","type":"edit-saved","id":"<hex>","itemId":"<UUID>","item":{"id":"<UUID>","name":"PayPal","user":"me","folder":null,"uris":["https://paypal.com/"],"type":"login","hasPassword":true,"hasTotp":false}}
```

The TOTP secret is write only. `changes.totp` accepts a base32 secret (spaces
are removed, an optional `=` padding is allowed, 16 to 128 characters) or an
`otpauth://totp/...` URI with a `secret=` parameter; anything else gives
`invalid-request`. The broker writes `login.totp`, or null on `{"clear":true}`.
The saved secret never comes back to Dux: a later `edit-form` only reports
`hasTotp`. The change label is `TOTP secret`.

#### New item

`create-open` starts a new-item session for `itemType` (`login` or `note`). It
reads the folder list and replies with an `edit-form` whose `itemId` and
`revisionDate` are empty and whose name is empty. `edit-summary` with
`itemType` (instead of `itemId`) returns the labels of a pending create
without writing. `item-create` carries `itemType` and the same `changes`
object; a name is required. After approval (a `prompt` of kind `create`) the
broker builds the Bitwarden JSON (type 1 login or 2 secureNote with a
`secureNote` marker, plus `login {username, password, uris, totp}`) and writes
it with `rbw item create`, the JSON on stdin. The reply is `item-created` with
the new list row. The create session is closed before the row is built, so a
second Save always gets `invalid-request`; no path creates a second item. When
the write lands but the vault cannot refresh (`saved-with-warning`) or no usable
row comes back (`created-no-row`), the reply omits `item` and carries a
`warning` field; Dux then closes the form and shows a status.

```json
{"version":"passman-dux/9","type":"create-open","id":"<hex>","itemType":"login"}
{"version":"passman-dux/9","type":"edit-summary","id":"<hex>","itemType":"login","changes":{"name":"PayPal"}}
{"version":"passman-dux/9","type":"item-create","id":"<hex>","itemType":"login","changes":{"name":"PayPal","username":"me","password":{"value":"..."},"totp":{"value":"JBSWY3DPEHPK3PXP"},"uris":[{"uri":"https://paypal.com/","match":3}]}}
{"version":"passman-dux/9","type":"item-created","id":"<hex>","item":{"id":"<UUID>","name":"PayPal","user":"me","folder":null,"uris":["https://paypal.com/"],"type":"login","hasPassword":true,"hasTotp":true}}
{"version":"passman-dux/9","type":"item-created","id":"<hex>","warning":"created-no-row"}
```

#### Delete to the trash

`item-delete` moves one item to the trash. After approval (a `prompt` of kind
`delete`, no changes) the broker runs `rbw item delete -- <UUID>`, which marks
the item deleted and leaves it out of the list. It never runs `rbw remove`,
which would delete it permanently. Only a Login or a Secure Note can be deleted
(else `invalid-request`); deleting an item also drops an open edit session for
it. The reply is `item-deleted`. A write that lands without a vault refresh
(`saved-with-warning`) still removes the row and the reply carries a `warning`
field.

```json
{"version":"passman-dux/9","type":"item-delete","id":"<hex>","itemId":"<UUID>"}
{"version":"passman-dux/9","type":"item-deleted","id":"<hex>","itemId":"<UUID>"}
{"version":"passman-dux/9","type":"item-deleted","id":"<hex>","itemId":"<UUID>","warning":"deleted-with-warning"}
```

An approval prompt has a `kind`: `fill` (the default, with a site), `edit`,
`create` or `delete`. An `edit` or `create` prompt lists the changed parts in
`changes`; a `delete` prompt has none. The PIN is required while the shield is
amber, the same as a fill.

`edit-cancel` drops the session copy and the handles. A lock, a sleep, a
disconnect and a new `explorer-open` drop them too. A failure gives
`edit-error`. The `code` is `not-editable`, `reprompt-required`, `conflict`,
`conflict-reload` (`missing_revision`; the broker synced once, reload the item),
`saved-with-warning` (`local_state`; the server took the write, the broker
never retries), `forbidden`, `item-not-found`, `vault-locked`, `generated-not-found`,
`invalid-request`, `cancelled`, `dux-unavailable` or `busy`.

```json
{"version":"passman-dux/9","type":"edit-cancel","id":"<hex>"}
{"version":"passman-dux/9","type":"edit-error","id":"<hex>","code":"conflict"}
```

## Ask Jev

The user clicks **Ask Jev** in the toolbar popup. The popup shows the button for
a frame that has at least one input, and no fillable group, or a fillable group
with no username field. Nothing calls Jev on its own. See the
[ADR](../docs/adr/ask-jev.md).

`native-ask-jev` carries the `context` and a `form`. The form has `title`
(at most 200 bytes), `submit` (at most 100) and `inputs` (1 to 32). Each input
has `index` (1 to 32), `tag` (`input`), `type` (`text`, `email`, `password`,
`search`, `tel`, `url`, `number`), `name`, `id`, `autocomplete`, `placeholder`,
`ariaLabel`, `label`, `inContainer` and `flags` (a list of `search`, `captcha`,
`hidden`, `disabled`). It has no value, URL or site name. The broker rejects an
unknown field.

```json
{"version":"passsman/9","type":"native-ask-jev","requestId":"7","context":{"...":"..."},"form":{"title":"Sign in","submit":"Continue","inputs":[{"index":1,"tag":"input","type":"text","name":"ident","id":"","autocomplete":"","placeholder":"","ariaLabel":"","label":"Phone number or email","inContainer":true,"flags":[]}]}}
{"version":"passsman/9","type":"native-jev","requestId":"7","jev":{"username":1,"password":2,"signIn":0.75}}
```

The reply has input numbers only, or `null`. `signIn` is shown to the user and
is never a check. It needs no PIN, no Dux and no unlocked vault. One request runs
at a time.

The Jev client ([`jev.go`](jev.go)) uses Go `net/http` only:

- It reads the key file named by `jevKeyFile` for each request. The file holds
  one token (at most 512 bytes, printable ASCII, one final LF). The key never goes
  to a log, an error, a reply or the extension.
- It sends one `POST https://api.typesafe.ai/v1/systemone` with the pinned model
  (`jevModel`), the form as `state`, two Choice questions (username, email or
  phone number; current password) with one option for each sent input and `none`,
  and one Noul question (is this a sign-in form). It has a 10 s timeout, follows no
  redirect and never retries.
- It checks the answer strictly: valid JSON with no duplicate key, `model`, exactly
  the three answers, each of the right type, a choice that is one of the options, and
  numbers from 0 to 1. A body over 256 KiB fails.
- It accepts a field choice only when its confidence is at least `jevMinConfidence`
  and its index was sent. The password choice must be `type=password`. A username
  choice must not be. An input with the type `search` or any flag is never accepted.
  A rejected choice is dropped. When both are dropped, the code is `jev-no-fields`.
  The session checks the result again before it replies.
- On a failure it writes one line with a fixed reason: `jev: failed reason=` and one
  of `key-unreadable`, `invalid-form`, `timeout`, `network`, `http-auth`,
  `http-rate`, `http-server`, `http-other`, `bad-response`, or
  `jev: no-fields reason=` and one of `none-chosen`, `low-confidence`, `rejected`,
  `failed-check`. It never logs the payload, a label or the key.

The extension marks the chosen fields in the page and fills with those roles for
this fill only (it builds two rules, one for each field, in the format of the
[mappings](#field-mappings)). After a complete fill that used Jev roles, the
extension puts the rules into the mappings file, with no question. The Dux prompt
for such a fill has `"jev":true`.

## Field mappings

The broker keeps the field mappings of the normal Chrome profile in one JSON file,
`mappingsPath`. The file holds `{"version":1,"mappings":[...]}`. A mapping has the
format of the extension rule definition: `id`, `rule` (site origin, optional frame
origin and path prefix, field fingerprint, expected role, expiry), `selector`,
`ownerSelector`, `expectedFlow`, `fixtures`, `reviewedAt` and `enabled`. It has
selectors, a fingerprint and a role. It has no value. A private (incognito) context
never uses the broker: it keeps its mappings in session storage.

- The directory must be private (mode 0700, owned by the broker user). The file must
  be a regular file with mode 0600. A symbolic link is not followed.
- A write goes to a temporary file in the same directory (mode 0600), is synced,
  renamed over the file, and the directory is synced.
- Bounds: 400 mappings, 16 for each origin, 12,000 bytes for each mapping, 3 MiB
  for the file. A write past a bound gives `mappings-full`.
- The broker reads the file again for each request. A file that is corrupt (bad
  JSON, a duplicate key, an unknown field, a bad entry, a wrong version) is never
  reset or replaced. Each mapping request then gives `mappings-unavailable`, and the
  broker logs `mappings: corrupt-file` (also once at start).
- `native-mappings-list` returns the mappings in ID order, in pages of at most
  40,000 bytes. `next` is the ID to send as `after` for the next page, or `null`.
  `origin` limits the list to one site origin.
- On the first connect after the update, the extension puts the mappings from Chrome
  storage into the broker. It removes the old key only after every entry is stored or
  refused for good (`invalid-request`, `mappings-full`). Otherwise it tries again
  at the next connect.

## Lock and PIN model

The icon has three states. See the
[vault states and PIN ADR](../docs/adr/vault-states-and-pin.md).

- Red: `rbw unlocked` fails.
- Yellow: `rbw` is unlocked and the PIN is not authorized.
- Green: `rbw` is unlocked and the PIN is authorized.

The broker never runs `rbw lock` or `rbw unlock`. `rbw` and its agent own the
lock. The PIN state is in memory only. The Dux Lock action sends `lock` to the
broker and then runs `rbw lock` itself. The broker expires the PIN, cancels
open prompts, grants, continuations and the explorer session, drops the match
index, and pushes the new state.

[`RunSleepWatch`](broker.go) runs the [`WatchSleep`](sleep_linux.go) watcher.
It holds a `logind` delay inhibitor lock. On `PrepareForSleep` it expires the
PIN, cancels pending approvals and grants, and tells Dux. If the bus fails, or
the `logind` owner changes, the watcher stops. Then PIN approval fails with
`sleep-watch-unavailable` until the watcher holds the lock again. A restart
of the watcher uses a 1 s to 60 s backoff. A restart of the broker service
also clears the PIN state.

The broker logs one fixed line for each watcher state change:
`sleep-watch: ready` and `sleep-watch: unavailable reason=<code>`. The code is
`inhibit` or `bus`. It never logs the same state in a loop.

## Vault PIN helper

[`passsman-pin`](cmd/passsman-pin/main.go) makes and checks the vault PIN
verifier. The store holds only a salted scrypt hash (`N=131072`, `r=8`, `p=1`,
16-byte salt, 32-byte key) in a versioned JSON file. The PIN is never stored,
printed, or logged. This design may be revised.

```text
passsman-pin set --store <abs path> [--rbw <abs path>]
passsman-pin verify [account] --store <abs path>
passsman-pin status --store <abs path>
```

- `set` needs `rbw unlocked` to exit 0. The `rbw` master password is the root
  of trust. Without `--rbw`, it uses `rbw` from `PATH`. It reads the PIN twice
  from `/dev/tty` with no echo. It fails when there is no terminal. The PIN must
  be six ASCII digits and both entries must match. To change or reset the PIN,
  run `set` again.
- `set` makes the parent directory with mode 0700 when it is missing. The
  parent must be owned by you and have mode 0700. It refuses a symlink target.
  It writes a temporary file, syncs it, and renames it to the store with mode
  0600.
- `verify` reads six digits and an optional newline from standard input (at
  most 8 bytes). Exit 0 means match. Exit 1 means no match. Exit 2 means any
  error (missing or corrupt store, bad input). It prints nothing on standard
  output and one short line on standard error for errors.
- `status` prints `set` or `unset`. A corrupt store gives exit 2.

The broker runs `verify [account] --store <vaultPinStore>`. It checks the store
metadata (owner is the broker user, file mode 0600, parent mode 0700) and
drops PIN authorization when the store file changes. Set `vaultPinHelper` to
the helper path and `vaultPinStore` to the store path.

## Matching

The broker keeps a match index in memory. For each Login item it holds the ID,
name, user name, folder, custom field names, flags that tell if it has TOTP, a
username and a password, and each saved URI with its
Bitwarden match type. It never holds a password, notes, a TOTP secret, a
passkey, or a custom field value.

The index comes from two reads. `rbw list --raw` gives the item IDs, names,
users, folders and URIs (one function, `listEntries`, so that it can be replaced
later). Then the broker runs `rbw get --raw -- <id>` for each Login item that has
URIs. It decodes only `data.uris[].match_type`, a presence flag for
`data.totp`, `data.username` and `data.password` (set when the value is a
non-empty string), and `fields[].name`. The reply holds the password, so the
broker decodes it into a structure with no secret fields and then overwrites
the reply buffer. It never logs a reply. Each password passes through broker
memory one time for each index build.

The broker never reads the content of the `rbwCache` file. It calls `Lstat`
on it only: the size, the modification time and the identity of the file are the
change trigger for the index.

At most 4 `rbw get --raw` calls run at once. A measured call takes about 16 ms,
so about 1,470 Login items take about 24 s. The build runs in the background.
With `WarmIndex` (always on in the host) every `rbw unlocked` check that
succeeds starts a build when there is no current index. A lookup that arrives
during a build waits for it for up to 30 s, then fails with `index-building`
(the build goes on, and the next lookup gets the result). A failed build is not
tried again by the background check for 60 s; a lookup always tries again.

The broker deletes the index, and cancels a build that runs, when `rbw
unlocked` fails and on suspend or hibernate (the sleep watcher calls `Revoke`).
It builds the index again when the size, the modification time, or the identity
of the cache file changes.

A login with no password (null or empty) cannot start a fill that has a
saved-password assignment: `native-approve` fails with `no-password` before the
approval prompt. A fill that has a username assignment fails with `no-username`
for an item with no username. The same codes come from the release, when the
vault value is empty at that time.

A saved URI matches the frame URL by its type:

| Type | Name | Rule |
| --- | --- | --- |
| 0 | Base domain | Same scheme, or saved `http` and frame `https` (upgrade). Saved `https` and frame `http` never match. Same registrable domain by the Public Suffix List. An IP address or a host with no registrable domain must be the same host. |
| 1 | Host | Same scheme rule as type 0. Same host and port. A saved URI with no port uses the default port of the frame scheme. An explicit saved port must equal the frame port. |
| 2 | Starts with | The frame URL starts with the saved URI. |
| 3 | Exact | The frame URL equals the saved URI. |
| 4 | Regular expression | The saved URI is a Go `regexp` (RE2) pattern that matches the frame URL. A pattern that does not compile, or is longer than 1,024 bytes, does not match. |
| 5 | Never | No match. |
| none | Default | The `defaultUriMatch` type. |

Only `http` and `https` URIs can match, for example not `androidapp://`. For
types 2 and 3 the saved URI must start with `http://` or `https://`. A saved URI
with no scheme, for example `example.com`, is read as a host. For types 0 and 1
it has no scheme to compare, so it matches both `http` and `https` frames.
Bitwarden equivalent domains are not used.

## One-time code after a fill

The index holds a "has TOTP" flag per item. It reads `.data.totp` of
`rbw get --raw`: JSON null is false, a string is true. The broker records only
that flag. It never keeps the value. The reply buffer is cleared after the
decode. `native-matches` sends this flag as `hasTotp`.

After the extension reports a fill (`native-filled`), the broker runs
`rbw code -- <id>` when all of these hold: the item has TOTP, the status is
`filled` or `partial`, the plan has a saved-password assignment, and the
completed handles include its handle. The grant must be consumed and the PIN
authorization must still stand. The output must be one line of 6 to 10 ASCII
digits (the broker removes one LF). The broker writes only the code to the
clipboard with the configured `wl-copy` path. The value goes on standard input,
never in argv or env. The broker clears its buffers. It never gives the code to
Chrome and never logs it. The run happens in the background: the `native-filled`
reply does not wait for it.

The clear time is from the last Dux `hello` or `settings`. With no Dux connected
the default is 30 s. The broker waits a short bounded time for an early exit.
A non-zero exit in that window fails the copy. After that it reaps `wl-copy` in
the background. Dux gets `notice` `totp-copied` with `clearAfter` when the
copy starts.

A failure is loud. One line goes to the broker log (standard error, the
journal) with a fixed reason: `rbw-code-failed`, `approval-ended`,
`unsupported`, or `clipboard-unavailable`. The line has no code, no item name,
and no item ID (the broker logs no IDs elsewhere). Dux gets `notice`
`totp-failed` when it is connected. The broker does not retry.

The same fill saves a one-time code continuation for (session, tabId). It is
valid for 120 s and one use, only while the PIN epoch is the same. An `otp`
fill (`native-approve` with plan operation `otp`) uses the continuation when
the session, tabId, itemId and epoch all match and it is unused and not expired.
Then the broker approves with no Dux prompt, marks it used, and sends Dux
`notice` `otp-continued` after the extension reports the fill as `filled` or
`partial`. It sends no such notice on a failed fill. Otherwise the broker sends
a Dux `prompt` with `otp:true`. An `otp` fill does not create a continuation
and does not copy to the clipboard.

## Current host adapters

### rbw adapter

[`RBWBackend`](rbw.go) targets rbw-ng 1.20.0 and needs a configured `rbw`
account and its pinentry. It lists metadata with `rbw list --raw`. The label of
an item is its `.name`. The next rbw-ng release adds `org` and `collections` to
every list entry; the strict list decode accepts and ignores both, so it keeps
working across that change. It reads the username and the password of an
approved item with one `rbw get --raw -- <UUID>`, decodes only `data.username`
and `data.password`, and clears the reply. It never runs `rbw get --field` or a
plain `rbw get`. A null or empty value gives `no-username` or `no-password`, a
clear result and not a broker error. It matches the frame URL with the saved
URIs through the match index (see [Matching](#matching)). The adapter checks the
cache revision and `rbw unlocked`. The cache file must belong to the user. It
may have group read, but no group write, no group execute, and no other bits. It
filters the subprocess environment and preserves saved whitespace in returned
fields.

Every `rbw` command the broker runs (`unlocked`, `list`, `get`, `code`, `sync`)
gets `RBW_NONINTERACTIVE=1` and `RBW_ERROR_FORMAT=json` in its filtered
environment. rbw then fails at once instead of opening pinentry, and prints one
JSON error object with a stable code on stderr. The broker reads at most 4 KiB
of that stderr and keeps only the code, never the text. It maps `reprompt_required`
to `reprompt-required`, `not_found` to `item-not-found`, and `locked` to the
existing locked handling; any other code uses the `unavailable` path. An item
with a master-password re-prompt therefore fails fast with `reprompt-required`
instead of blocking; the user reopens it in Bitwarden. One such item does not
fail the whole match index: it stays matchable from its list metadata.

The adapter checks `rbw unlocked` before reads. The upstream list and get
commands can invoke an unlock path. The broker also keeps a revocable gate,
cancels active calls, and checks state before release. Keep the item and cache
revision checks around the read. The command paths are documented in the
[upstream command implementation](https://github.com/TimotheFCN/rbw-ng/blob/main/src/bin/rbw/commands.rs).

### PIN and attempts

[`VaultPIN`](pin.go) calls the configured vault verifier with a fixed
`verify` action and optional account argument. It sends six PIN digits on
standard input. It reads verifier file metadata to detect changes. The
verifier creation, change, and reset process is still open.

[`FileAttempts`](attempts.go) stores the attempt count and next allowed time
atomically in a private directory. The current retry delay starts at one
second and doubles up to 1,024 seconds. The broker persists the attempt before
verification. Denial does not spend a PIN attempt. An error reading or writing
the counter blocks verification. Success clears the counter. The host holds a
file lock beside the counter, so only one broker runs per user.

## Synthetic native hosts

| Executable | Use |
| --- | --- |
| `passsman-fixture-host` | Configurable allow and deny decisions. |
| `passsman-e2e-shim` | Automatic approval of valid synthetic requests. |

Both synthetic hosts match by exact frame origin. They accept any frame URL path.

These binaries are the broker and the fake Dux in one process. They serve
fixed names (`Synthetic account`, and `Synthetic alternate account` when a
second match is on) and read no vault. Chrome starts them as the native host
with the extension origin as `argv[1]`. Use only disposable browser profiles
and fixture values. See the
[browser test setup](../extension/tests/README.md#run-the-tests) for build commands.

The launchers use `PASSSMAN_FIXTURE_MODE=synthetic-only`, an exact
`PASSSMAN_FIXTURE_EXTENSION_ORIGIN`, and an HTTP loopback
`PASSSMAN_FIXTURE_ORIGIN`. The configurable host uses
`PASSSMAN_FIXTURE_UNLOCK` for the PIN check and `PASSSMAN_FIXTURE_APPROVAL`
for the Dux answer. `PASSSMAN_FIXTURE_APPROVAL_AFTER_FIRST=deny` denies every
approval after the first. Set `PASSSMAN_FIXTURE_EMBEDDING=allow` only for
fixture embedding approval. Set `PASSSMAN_FIXTURE_MULTIPLE_MATCHES=allow` for
a second item. Set `PASSSMAN_FIXTURE_TOTP=on` to mark the synthetic items
`hasTotp`. An OTP release then returns the fixed code `123456`, and the
continuation logic runs the same shared code as the real broker. The shim needs
an existing absolute `PASSSMAN_FIXTURE_TMPDIR`. The event log there records
counts of PIN prompts, Dux prompts and approvals. A test can use the Dux prompt
count to tell that a continuation skipped the prompt. The log contains no
values.

Set `PASSSMAN_FIXTURE_LOCK_FILE` to an absolute path to add a runtime lock
control. While that file exists, the synthetic host reports a locked vault.
The shared 2 s state poll reads the file. A test can create or remove the file
to change the lock state without a restart. A relative path stops the host.

## Native checks

Run these commands from `broker/`:

```bash
go test ./...
go test -race ./...
go build ./cmd/...
```

Go tests cover framing, origin authorization, matching, denial, concurrent
replay, item revision changes, attempt persistence, the Dux socket, the
explorer, the relay peer check, and the sleep watcher on a fake bus. The
[live test](../tests/live/README.md) checks Dux approval with a fake `logind` and
a synthetic `rbw`. PIN provisioning, the installed units,
and the real `logind` need separate checks.

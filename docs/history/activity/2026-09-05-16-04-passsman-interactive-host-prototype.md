# Passsman interactive host and temporary Internet prototype

The separate interactive test host now uses the real host-side Zenity UI with
synthetic credentials. Its first request combines a masked vault PIN with
ALLOW/DENY; later requests omit the PIN while retaining approval. Manual Lock
clears that authorization. The always-YES E2E shim remains a separate test
binary.

Explicit `--listen` serves the room bridge from the outer host, authenticating
the configured peer UID, executable and cgroup. It observes the host's lock
records and denies while either record is present. Production vault credentials,
separate PIN provisioning and production session integration remain unchanged.

Three isolated X11 real-dialog browser cases and the focused socket race check
passed. The subsequent normal HPE regression run passed 140 Chromium tests,
111 unit tests, both type checks, the full Go race suite and five binary builds.
That run deliberately skipped the three interactive cases to avoid interference
with live UI work. Corpus evidence records 92 executable variants passing and
53 still planned. Logs and artifacts are under
`hp-elite/chrome-ext/passsman/tmp/final-regression-20260905T140130Z/`.

The coordinator reports a temporary unpacked extension loaded in HPE's
Internet Google Chrome, inside `pers-browser`, from
`/opt/passsman-prototype/extension`. Its temporary ID is
`hgnbpfgmpgoojlacnhknkcehcopngpfg`. The native bridge and synthetic interactive
listener are running. **Live host approval and filling remain pending.**
Loading the extension does not prove that path, Developer Chromium, denied-room
isolation, real-vault access or a fleet release.

Local native, packaging, status, source and knowledge documentation now name
these distinct proof boundaries. The docs lane performed no HPE action. The
coordinator owns the live result, cleanup and current-state update. ADRs and
the preserved research input were not changed.

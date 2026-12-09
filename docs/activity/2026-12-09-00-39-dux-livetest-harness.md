# Dux live-test harness on spino

Decision: build an isolated, reusable live-test harness for the Passman Dux
plugin on spino under `~/tmp/dux-livetest`. It has no sudo, no system change and no real
rbw. Source copy on cloud: `~/tmp/passman-0.3/livetest-harness`.

Change: synthetic `fake-rbw` vault; headless Sway with a persistent virtual
keyboard and pointer; Dux through `dms run -c`; broker from the repo with
socket activation. The broker and relay get their root-owned
`/etc/passsman` config through a user and mount namespace (`nsrun`). The relay
joins the broker's namespaces (`nsjoin`), because the kernel allows the
`/proc/<pid>/exe` peer check only in the same user namespace. A fake logind
on a private system bus replaces the real one: spino polkit denies the sleep
delay inhibitor to an ssh session, and the broker then refuses PIN approval.

Reason: the broker code and the plugin stay unchanged. The smoke test
(dev 020ffa5, nix-config plugin 0.2.2) passed: lock colors, rbw unlock click,
explorer, prompt and PIN approve, the TOTP copy, and a full fill from Chromium
with the packaged extension.

# TOTP to the clipboard after a fill (0.2.0)

## Decision

- The match index has a "has TOTP" flag per item. Source B reads only whether
  `data.Login.totp` in the `rbw` cache is null. Source A reads whether
  `.data.totp` of `rbw get --raw` is null. The value is never kept.
- The extension reports the fill result with a new message, `native-filled`
  (`passsman/3`). No earlier message carried the result. The broker runs
  `rbw code -- <id>` only when the item has TOTP and the saved-password handle
  is in the completed handles of a `filled` or `partial` report.
- The broker sends only the code to Dux (`clipboard-totp`, `passman-dux/2`).
  A failure gives one broker log line and `totp-failed`. Dux shows "One-time
  code not copied."
- The prompt flag `totp` is set only when the plan also fills the saved
  password, so the popup line is true.

## Reason

Operator decision of 2026-11-27 (ADR `host-owns-the-vault`). The code must
never reach Chrome, and must not copy when the password was not written.

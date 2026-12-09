# Scheme upgrade in matching (0.1.5); TOTP ADR revision

## Decision

- Base domain and Host allow the same scheme, or a saved `http` URI on an
  `https` frame. A saved `https` URI never matches an `http` frame.
- Host uses the default port of the frame scheme when the saved URI has no
  port.
- TOTP (operator decision): after a login fill of an item with TOTP, the
  broker runs `rbw code <id>` and Dux copies the code to the clipboard. ADR
  `host-owns-the-vault` is revised. The code is not written yet.

## Reason

On `forum.ru-board.com`, Chrome upgraded the page to `https`. The vault URI
is `http://...`. The "same scheme" rule, which the assistant added without a
request, gave 0 matches. Bitwarden fills there. The downgrade stays blocked
so that a password does not go to an unencrypted page.

# Match by the Bitwarden URI match type

## Decision

The operator accepted matching by the Bitwarden match type of each saved URI.
ADR `host-owns-the-vault` is revised. Version `0.1.2` (a fix, not a feature).

## Reason

The PayPal fill test failed. The item URI is `https://paypal.com/` with match
type Base domain. The page is `https://www.paypal.com`. The exact-origin rule
gave 0 items. The ADR reason for that rule was wrong: the `rbw` cache keeps
`match_type` as plain data, so no password read is necessary.

## Change

- The broker keeps a match index in memory: ID, name, username, folder,
  custom field names, URIs with match types. No password, notes, TOTP,
  passkey or field value.
- Source B joins `rbw list --raw` with `match_type` from the `rbw` cache
  file. Source A (`rbw get --raw` per item, secret-free decode) is the
  fallback.
- The index is deleted on lock and on suspend. It is built again on the
  next lookup and when the cache file changes.
- The extension sends the frame URL without the fragment. The native
  protocol is now `passsman/2`.
- Base domain and Host also need the same scheme. A saved regular
  expression matches without case sensitivity, as in Bitwarden.
- The default type for a URI with no type is `defaultUriMatch` in the host
  config (default `base-domain`).

## Audit result

The first build failed on the real cache. Secure Note entries keep `data`
as a string, so the decode failed and the broker always used source A. The
decoder now accepts that. With the real cache, source B gives 1435 items
and no fallback.

## Open

- The explorer site hint still uses the exact origin. The operator must
  decide on an edit of ADR `vault-explorer`.
- Source A has no overall time limit. The extension stops a request after
  120 s.

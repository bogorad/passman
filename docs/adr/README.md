# Passman ADRs

Passman owns these decisions.

| ADR | Decision |
|---|---|
| [host-owns-the-vault](host-owns-the-vault.md) | Go broker is a user service and owns the vault. Chrome starts a relay only. The Chrome list shows item names (`rbw list --raw` `.name`) for the exact origin. The Dux popup confirms each fill. |
| [vault-states-and-pin](vault-states-and-pin.md) | Red/yellow/green icon, separate vault PIN, expiry on suspend or hibernate. |
| [password-generation](password-generation.md) | Host diceware generation and a separate save. Deferred. |
| [vault-explorer](vault-explorer.md) | Dux explorer: filter by name or username, origin hint from Chrome, reveal or copy a password, selectable clipboard clear. No PIN. |

# Passman ADRs

Passman owns these decisions.

| ADR | Decision |
|---|---|
| [host-owns-the-vault](host-owns-the-vault.md) | Go broker owns the vault. The Chrome list shows item names (`rbw get --raw` `.name`). The Dux popup confirms each fill. |
| [vault-states-and-pin](vault-states-and-pin.md) | Red/yellow/green icon, separate vault PIN, expiry on suspend or hibernate. |
| [password-generation](password-generation.md) | Host diceware generation and a separate save. Deferred. |

# Passman ADRs

Passman owns these decisions.

| ADR | Decision |
|---|---|
| [host-owns-the-vault](host-owns-the-vault.md) | Go broker is a user service and owns the vault. Chrome starts a relay only. The Chrome list shows item names (`rbw list --raw` `.name`) that match the frame URL by the Bitwarden match type of each saved URI. The Dux popup confirms each fill. |
| [vault-states-and-pin](vault-states-and-pin.md) | Red/yellow/green icon, separate vault PIN, expiry on suspend or hibernate. |
| [password-generation](password-generation.md) | Host diceware generation and a separate save. Deferred. |
| [ask-jev](ask-jev.md) | Toolbar button "Ask Jev" when no login form or no username is found. User click only. The broker sends field metadata (no values, no site, no URL) to Jev, accepts choices at confidence 0.8 or more, and saves the result as a field mapping in its own JSON file. |
| [vault-explorer](vault-explorer.md) | Dux explorer for Login and Secure Note items: filter by name or username, origin hint from Chrome, all fields selectable with Copy buttons, notes and custom fields, reveal or copy secrets, selectable clipboard clear. No PIN. |

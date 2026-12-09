# Passman ADRs

Passman owns these decisions.

| ADR | Decision |
|---|---|
| [host-owns-the-vault](host-owns-the-vault.md) | Go broker is a user service and owns the vault. Chrome starts a relay only. The Chrome list shows item names (`rbw list --raw` `.name`) that match the frame URL by the Bitwarden match type of each saved URI. The Dux popup confirms each fill that releases a secret and shows the result; a fill of public values (username, ID) needs no approval. The broker pushes the vault state to Dux and Chrome, and copies the one-time code itself. One-time code fill on user action; one 120 s continuation after a login fill of the same item in the same tab needs no popup. Dux plugin source is in this repository. |
| [vault-states-and-pin](vault-states-and-pin.md) | Red/yellow/green/grey icon with a distinct shape per state, state from the broker, separate vault PIN, expiry on suspend or hibernate. |
| [password-generation](password-generation.md) | Host diceware generation and a separate save. Deferred. |
| [ask-jev](ask-jev.md) | Toolbar button "Ask Jev" when no login form or no username is found. User click only. The broker sends field metadata (no values, no site, no URL) to Jev, accepts choices at confidence 0.8 or more, and saves the result as a field mapping in its own JSON file. |
| [vault-explorer](vault-explorer.md) | Dux explorer for Login and Secure Note items: filter by name or username, site hint chip from Chrome, all fields selectable with Copy buttons, notes and custom fields, reveal secrets, sensitive copy in the broker with selectable clipboard clear. No PIN. |

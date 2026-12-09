# One repository, Dux-style extension UI, deploy to ago

Decision (operator): Passman is one repository with three components
(`extension/`, `broker/`, `dux/`), a Nix flake, and the live test in
`tests/live/`. The Chrome popup looks and acts like the Dux panel. Only the
fill and Ask Jev stay; the debug features go. ADRs state only the current
decision; Hindsight keeps the versions. No Python anywhere.

Change:
- Layout move (`native/` is now `broker/`), docs review against the code.
- Flake: packages `broker`, `dux-plugin`, `extension` (stable ID from the
  manifest key), NixOS and Home Manager modules, checks. The Home Manager
  module links the extension to `~/.local/share/passman/chrome-extension`.
- Removed: manual field, mapping editor UI, diagnostics (`passsman/8`,
  `passsman-extension/2`).
- Popup rebuilt with the Dux theme tokens (Catppuccin Mocha/Latte, Mauve),
  Dux header, rows, state screens, keyboard model, toolbar icon. After a
  pick the popup closes unless an early error comes within 500 ms.
- History: squashed to `init`; later, a value with the operator e-mail and
  vault server, copied from nix-config into the flake, was removed and purged
  from the public history.
- `tests/live/`: the isolated harness (headless Sway, fake `rbw`, fake logind),
  smoke test passed on spino.
- Deployed 0.4.2 to ago through the nix-config flake input (built on spino).

Reason: the three parts must change and test together, and the extension UI
must match Dux.

Open: the operator loads `~/.local/share/passman/chrome-extension` once in
Chrome; a live check on the real ago desktop follows.

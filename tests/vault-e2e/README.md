# Vaultwarden end-to-end write test

This folder holds a disposable Vaultwarden test bed for the rbw-ng write
path. It needs podman, Go and Node. It needs no real vault.

## What it proves

- `rbw item create` saves a login with name, username, password, two URIs
  with match types, notes, a folder and three custom field types.
- `rbw item edit` changes each field alone. The password history grows only
  when the password changes.
- A stale `revisionDate` makes `rbw item edit` fail with `conflict`. The item
  does not change.
- rbw-ng changes the password of an item made by the web vault. The item has
  an item key. The web vault still decrypts it and keeps the URIs, the custom
  field and the favorite flag.
- `rbw item delete` moves the item to the trash.
- `rbw generate 20` prints 20 characters and adds no item.

## Layout

| Path | Use |
| --- | --- |
| `bin/start.sh` | Start Vaultwarden and the TLS front end under `T`. |
| `bin/rbw.sh` | The guarded rbw-ng wrapper. |
| `bin/write-tests.sh` | Run every proof and print PASS or FAIL. |
| `bin/stop.sh` | Stop all, delete `T`, prove that nothing is left. |
| `tools/register/` | Playwright driver for the web vault. |
| `tools/tlsproxy/` | Small https front end for the web vault. |

## Safety rules

- Every rbw call runs with `env -i` and a private `HOME`, XDG folders and
  `RBW_PROFILE=pmtest`. All of them stay under `T`.
- `bin/rbw.sh` refuses to run unless `T` is under this folder, the profile is
  `pmtest`, and the profile `base_url` is the container URL on `127.0.0.1`.
- The test never reads `~/.config/rbw`, `~/.cache/rbw` or the real agent
  socket. It never touches a real vault.
- The email and the master password are random for each run. They stay in
  mode-600 files under `T`. The scripts never print them.
- The container has no volume outside `T`. The account is throwaway.

## Run on spino

Set the rbw-ng binary and the work dir. Node comes from `nix-do` when it is
not on `PATH`.

```sh
export RBW_BIN=/nix/store/nhbywwv09ss3w8p9mz3xikiifdqlgj24-rbw-1.20.0/bin/rbw
export T=$PWD/tests/vault-e2e/.run

tests/vault-e2e/bin/start.sh
tests/vault-e2e/tools/register/run.sh create
tests/vault-e2e/bin/rbw.sh login
tests/vault-e2e/bin/write-tests.sh
tests/vault-e2e/bin/stop.sh
```

`start.sh` prints the vault URL, the web URL and the image digest. The web
vault needs https. `tlsproxy` gives it https on loopback. rbw-ng uses the
plain http URL.

`stop.sh` removes the container, the tlsproxy, the pmtest rbw-agent and `T`.
It prints a proof and exits 1 when something is left.

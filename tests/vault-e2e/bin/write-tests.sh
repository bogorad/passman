#!/usr/bin/env bash
# write-tests.sh: prove the rbw-ng write path against the disposable
# Vaultwarden. Each proof prints one PASS or FAIL line. The script exits 1
# when any check fails. It writes only through bin/rbw.sh, so every rbw call
# runs in the isolated pmtest profile and passes the guard.
set -euo pipefail
# shellcheck source-path=SCRIPTDIR
# shellcheck source=common.sh
source "$(dirname -- "$(readlink -f -- "${BASH_SOURCE[0]}")")/common.sh"

RB=$VAULT_E2E_DIR/bin/rbw.sh
REG=$VAULT_E2E_DIR/tools/register/run.sh
failures=0
pass() { printf 'PASS  %s\n' "$*"; }
fail() { printf 'FAIL  %s\n' "$*"; failures=$((failures + 1)); }
chk() { if [[ $3 == "$2" ]]; then pass "$1"; else fail "$1"; fi; }
chk_bool() { if [[ $2 == true ]]; then pass "$1"; else fail "$1"; fi; }

[[ -s $T/vault-url && -s $T/master && -s $T/email ]] || die "run start.sh first"
[[ -s $T/register-result.json ]] || die "run the register tool first"

rb() { "$RB" "$@"; }

# Make sure the profile is logged in and unlocked.
status=$(rb status --json | jq -r '.status')
if [[ $status == unauthenticated ]]; then rb login >/dev/null; status=$(rb status --json | jq -r '.status'); fi
if [[ $status == locked ]]; then rb unlock >/dev/null; fi
rb sync >/dev/null

# ---------- create ----------
fa_json=$(rb folder create e2e-folder-a)
fa=$(jq -r '.id' <<<"$fa_json")
payload=$(jq -n --arg fid "$fa" '{
  type:1, name:"e2e-create", folderId:$fid, favorite:false, reprompt:0,
  notes:"create-notes",
  login:{username:"create-user", password:"CreatePass-123!", totp:null,
    uris:[{match:0,uri:"https://create.example.invalid"},{match:3,uri:"create.example.com"}]},
  fields:[
    {type:0,name:"fld-text",value:"text-value"},
    {type:1,name:"fld-hidden",value:"hidden-value"},
    {type:2,name:"fld-bool",value:"true"}
  ]}')
if ! created=$(printf '%s' "$payload" | rb item create); then
  fail "item create"; exit 1
fi
id=$(jq -r '.id' <<<"$created")
cur=$(rb item get "$id")
chk "create: name"          "e2e-create"        "$(jq -r '.name' <<<"$cur")"
chk "create: username"      "create-user"       "$(jq -r '.login.username' <<<"$cur")"
chk "create: password"      "CreatePass-123!"   "$(jq -r '.login.password' <<<"$cur")"
chk "create: uri match 0"   "0"                 "$(jq -r '.login.uris[0].match' <<<"$cur")"
chk "create: uri match 3"   "3"                 "$(jq -r '.login.uris[1].match' <<<"$cur")"
chk "create: uri 1"         "https://create.example.invalid" "$(jq -r '.login.uris[0].uri' <<<"$cur")"
chk "create: uri 2"         "create.example.com" "$(jq -r '.login.uris[1].uri' <<<"$cur")"
chk "create: notes"         "create-notes"      "$(jq -r '.notes' <<<"$cur")"
chk "create: folder"        "$fa"               "$(jq -r '.folderId' <<<"$cur")"
chk "create: 3 custom fields" "3"               "$(jq -r '.fields|length' <<<"$cur")"
chk "create: text field"    "text-value"        "$(jq -r '.fields[]|select(.type==0)|.value' <<<"$cur")"
chk "create: hidden field"  "hidden-value"      "$(jq -r '.fields[]|select(.type==1)|.value' <<<"$cur")"
chk "create: boolean field" "true"              "$(jq -r '.fields[]|select(.type==2)|.value' <<<"$cur")"
h0=$(jq -r '.passwordHistory|length' <<<"$cur")

# apply EDIT FILTER DESC: read the item, apply a jq filter, write it back, and
# read it again. The result is in $cur.
apply() {
  local filter=$1 desc=$2 json
  json=$(rb item get "$id")
  if ! jq "$filter" <<<"$json" | rb item edit "$id" >/dev/null; then
    fail "$desc (edit failed)"; return 1
  fi
  cur=$(rb item get "$id")
}

# ---------- edit each field ----------
apply '.name="e2e-edit-name"' "edit name" \
  && chk "edit name" "e2e-edit-name" "$(jq -r '.name' <<<"$cur")"
apply '.login.username="edit-user"' "edit username" \
  && chk "edit username" "edit-user" "$(jq -r '.login.username' <<<"$cur")"
apply '.login.uris[0].uri="https://edited.example.invalid"' "edit uri" \
  && chk "edit uri" "https://edited.example.invalid" "$(jq -r '.login.uris[0].uri' <<<"$cur")"
apply '.login.uris[1].match=1' "edit match type" \
  && chk "edit match type" "1" "$(jq -r '.login.uris[1].match' <<<"$cur")"
apply '.notes="edited-notes"' "edit notes" \
  && chk "edit notes" "edited-notes" "$(jq -r '.notes' <<<"$cur")"
fb_json=$(rb folder create e2e-folder-b)
fb=$(jq -r '.id' <<<"$fb_json")
apply ".folderId=\"$fb\"" "edit folder" \
  && chk "edit folder" "$fb" "$(jq -r '.folderId' <<<"$cur")"
apply '(.fields[]|select(.type==0).value)="text-value-2"' "edit text field" \
  && chk "edit text field" "text-value-2" "$(jq -r '.fields[]|select(.type==0)|.value' <<<"$cur")"
apply '(.fields[]|select(.type==1).value)="hidden-value-2"' "edit hidden field" \
  && chk "edit hidden field" "hidden-value-2" "$(jq -r '.fields[]|select(.type==1)|.value' <<<"$cur")"
apply '(.fields[]|select(.type==2).value)="false"' "edit boolean field" \
  && chk "edit boolean field" "false" "$(jq -r '.fields[]|select(.type==2)|.value' <<<"$cur")"

h1=$(jq -r '.passwordHistory|length' <<<"$cur")
chk "password history unchanged by non-password edits" "$h0" "$h1"

apply '.login.password="EditPass-456!"' "edit password" \
  && chk "edit password" "EditPass-456!" "$(jq -r '.login.password' <<<"$cur")"
h2=$(jq -r '.passwordHistory|length' <<<"$cur")
chk "password history grows on password change" "$((h0 + 1))" "$h2"
apply '.notes="edited-notes-2"' "edit notes again" \
  && chk "edit notes again" "edited-notes-2" "$(jq -r '.notes' <<<"$cur")"
h3=$(jq -r '.passwordHistory|length' <<<"$cur")
chk "password history unchanged after further edit" "$h2" "$h3"

# ---------- conflict ----------
stale=$(rb item get "$id")
# Vaultwarden accepts a stale revision within one second. Wait past it.
sleep 3
if printf '%s' "$stale" | jq '.name="e2e-conflict-second"' | rb item edit "$id" >/dev/null; then
  :
else
  fail "conflict: second edit failed"
fi
set +e
err=$(printf '%s' "$stale" | jq '.name="e2e-conflict-stale"' | rb item edit "$id" 2>&1 >/dev/null)
est=$?
set -e
ecode=$(jq -r '.code // empty' <<<"$err" 2>/dev/null || true)
if [[ $est -eq 1 && $ecode == conflict ]]; then pass "conflict: old revision gives code conflict"; else fail "conflict: expected status 1 and code conflict (got $est/$ecode)"; fi
cur=$(rb item get "$id")
chk "conflict: item unchanged" "e2e-conflict-second" "$(jq -r '.name' <<<"$cur")"

# ---------- web-vault item ----------
rb sync >/dev/null || true
wid=$(rb item list | jq -r '.[]|select(.name=="webvault-e2e-item")|.id' | head -n 1)
if [[ -n $wid ]]; then pass "web item: found in the vault"; else fail "web item: not found"; exit 1; fi

# ---------- broker apply path ----------
# Drive the broker's real edit builder/merge (buildForm, prepareChanges,
# applyChanges) through the guarded wrapper: change the web item's username and
# URI 2 match type with `rbw item edit`, then prove every other URI key
# (uriChecksum), the custom fields and the favorite flag survive. The username
# is put back, so the web-vault check below still sees the original username and
# proves the item key, decryption, URIs, field and favorite after this edit.
blog="$T/tmp/broker-e2e.log"
if (
  cd "$REPO_ROOT/broker" &&
  PASSMAN_SPINO_RBW="$RB" PASSMAN_SPINO_ITEM="$wid" \
    go test -run '^TestSpinoBrokerEdit$' -count=1 -v .
) >"$blog" 2>&1; then
  grep -E '^PASS  broker apply:' "$blog" || true
  pass "broker apply: real rbw-ng edit kept URI keys, fields and favorite"
else
  sed -n '1,80p' "$blog" >&2 || true
  fail "broker apply: real rbw-ng edit"
fi

printf '%s' 'WebEdited-789!' >"$T/tmp/web-newpass"
chmod 600 "$T/tmp/web-newpass"
wjson=$(rb item get "$wid")
if printf '%s' "$wjson" | jq '.login.password="WebEdited-789!"' | rb item edit "$wid" >/dev/null; then
  pass "web item: rbw-ng password edit"
else
  fail "web item: rbw-ng password edit"
fi
set +e
wres=$("$REG" check-edit)
wrc=$?
set -e
if [[ -n $wres ]] && jq -e . >/dev/null 2>&1 <<<"$wres"; then
  chk_bool "web item: decrypts the new password in the web vault" "$(jq -r '.decrypted' <<<"$wres")"
  chk_bool "web item: URI 1 kept"        "$(jq -r '.uri1' <<<"$wres")"
  chk_bool "web item: URI 2 kept"        "$(jq -r '.uri2' <<<"$wres")"
  chk_bool "web item: custom field kept" "$(jq -r '.customField' <<<"$wres")"
  chk_bool "web item: favorite kept"     "$(jq -r '.favorite' <<<"$wres")"
  chk_bool "web item: item key kept"     "$(jq -r '.itemKey' <<<"$wres")"
else
  fail "web item: check-edit produced no JSON (status $wrc)"
fi

# ---------- broker create path: TOTP secret, login and note ----------
# Build a login with a TOTP secret and a secure note through the broker's real
# create builder, read the login's 6-digit code with `rbw item code`, and move
# the note to the trash through the broker's delete path. Every call goes
# through the guarded wrapper.
s2log="$T/tmp/broker-e2e-step2.log"
if (
  cd "$REPO_ROOT/broker" &&
  PASSMAN_SPINO_RBW="$RB" \
    go test -run '^TestSpinoBrokerStep2$' -count=1 -v .
) >"$s2log" 2>&1; then
  grep -E '^PASS  broker ' "$s2log" || true
  pass "broker create: TOTP code, login and note through the broker path"
else
  sed -n '1,120p' "$s2log" >&2 || true
  fail "broker create: TOTP, login and note"
fi

# ---------- broker adapter create + delete (ItemCreate/ItemDelete) ----------
# Drive the broker's real editAdapter ItemCreate and ItemDelete, including the
# approval prompt, the create builder and the delete scope check. The login is
# created with an otpauth URI (digits=8), so `rbw item code` must return 8
# digits; the item is then moved to the trash through the adapter.
alog="$T/tmp/broker-e2e-adapter.log"
if (
  cd "$REPO_ROOT/broker" &&
  PASSMAN_SPINO_RBW="$RB" \
    go test -run '^TestSpinoBrokerAdapterCreateDelete$' -count=1 -v .
) >"$alog" 2>&1; then
  grep -E '^PASS  broker adapter:' "$alog" || true
  pass "broker adapter: ItemCreate (otpauth 8 digits) and ItemDelete through approval"
else
  sed -n '1,120p' "$alog" >&2 || true
  fail "broker adapter: ItemCreate/ItemDelete"
fi

# ---------- delete to trash ----------
# The web item is deleted through the broker's real delete path; the web-vault
# check below proves the trash view and the deletedDate on the server.
dlog="$T/tmp/broker-e2e-delete.log"
if (
  cd "$REPO_ROOT/broker" &&
  PASSMAN_SPINO_RBW="$RB" PASSMAN_SPINO_ITEM="$wid" \
    go test -run '^TestSpinoBrokerDelete$' -count=1 -v .
) >"$dlog" 2>&1; then
  grep -E '^PASS  broker ' "$dlog" || true
  pass "delete: broker moved the item to the trash"
else
  sed -n '1,80p' "$dlog" >&2 || true
  fail "delete: broker path"
fi
set +e
tres=$("$REG" check-trash)
trc=$?
set -e
if [[ -n $tres ]] && jq -e . >/dev/null 2>&1 <<<"$tres"; then
  chk_bool "delete: item is in the trash" "$(jq -r '.inTrashView' <<<"$tres")"
  chk_bool "delete: server marks deletedDate" "$(jq -r '.deletedDate' <<<"$tres")"
else
  fail "delete: check-trash produced no JSON (status $trc)"
fi

# ---------- generate ----------
before=$(rb item list | jq 'length')
gen=$(rb generate 20)
chk "generate 20 prints 20 chars" "20" "${#gen}"
after=$(rb item list | jq 'length')
chk "generate creates no item" "$before" "$after"

printf 'RESULT: %d check(s) failed\n' "$failures"
(( failures == 0 ))

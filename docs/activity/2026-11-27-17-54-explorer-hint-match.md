# Keep all items when the explorer opens

The broker used to send only matching items. Dux could then hide a
base-domain match when it compared origins, and clearing the filter could
never recover the omitted items.

In `passman-dux/4`, the broker sends all eligible items on each open. With
a site hint, each item carries the result of the saved URI matcher in
`hintMatch`. The final chunk carries the origin label. Dux can use the
flag for the site filter and the same full list when the user clears it.

The nix-config plugin needs the version 4 socket contract and the
`filterItems` change described in the [wire format](../../native/README.md#explorer).

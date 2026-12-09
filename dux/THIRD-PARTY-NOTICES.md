# Third-party notices for the Passman Dux plugin

The view structure, look and keyboard model of several files in this directory
come from [coldi1337/dms-bitwarden-cli](https://github.com/coldi1337/dms-bitwarden-cli)
at revision `fae8cc8299d5fc382cf99f03f18d8bcfb0f1dc82`. That project uses the
MIT license. This file copies the license text and lists every derived file
with its upstream path. No `bw` command logic and no Rust helper code was
taken.

## Derived files

| This file | Upstream source |
| --- | --- |
| `dux/PassmanWidget.qml` | `Panel.qml` (popout shell) |
| `dux/components/PanelHeader.qml` | `DmsUi/PanelHero.qml` |
| `dux/components/StatusNotice.qml` | `StatusNotice.qml` |
| `dux/components/ItemRow.qml` | `Panel.qml` (list delegate) |
| `dux/components/DetailField.qml` | `DetailField.qml`, `SecretField.qml` |
| `dux/screens/ApproveScreen.qml` | `Panel.qml` (approval view) |
| `dux/screens/ExplorerScreen.qml` | `Panel.qml` (explorer view) |
| `dux/screens/DetailScreen.qml` | `Panel.qml` (detail view) |
| `dux/screens/StatusScreen.qml` | `Panel.qml` (empty and status overlays) |
| `dux/screens/EditScreen.qml` | `Panel.qml` (edit view), `CustomFieldsEditor.qml`, `FormPickerRow.qml`, `LineField.qml`, `SecretField.qml` |
| `dux/components/QuickBar.qml` | `Panel.qml` (quick bar) |
| `dux/components/FilterTile.qml` | `Panel.qml` (VaultFilterButton) |
| `dux/components/kit/Style.qml` | `DmsUi/Style.qml` |
| `dux/components/kit/DmsColor.qml` | `DmsUi/DmsColor.qml` |
| `dux/components/kit/Border.qml` | `DmsUi/Border.qml` |
| `dux/components/kit/BorderSurface.qml` | `DmsUi/BorderSurface.qml` |
| `dux/components/kit/PanelActionButton.qml` | `DmsUi/PanelActionButton.qml` |
| `dux/components/kit/PanelSectionHeader.qml` | `DmsUi/PanelSectionHeader.qml` |
| `dux/components/kit/PanelSeparator.qml` | `DmsUi/PanelSeparator.qml` |
| `dux/components/kit/PanelToolTip.qml` | `DmsUi/PanelToolTip.qml` |
| `dux/components/kit/Button.qml` | `DmsUi/Button.qml` |

Every derived file starts with the comment
`// Derived from coldi1337/dms-bitwarden-cli@fae8cc8 <upstream path> (MIT). See dux/THIRD-PARTY-NOTICES.md.`

## MIT License

MIT License

Copyright (c) 2026 David Spencer
Copyright (c) 2026 coldi1337 (DankMaterialShell adaptations)

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.

## Material Design Icons (shield path)

`dux/PassmanWidget.qml` draws the bar shield with the SVG path of the
`shield-half-full` icon from Material Design Icons (Templarian/MaterialDesign-SVG,
Apache-2.0), the same file and revision as
`extension/packaging/icons/mdi/shield-half-full.svg`. The licence text is in
[`extension/packaging/icons/mdi/LICENSE`](../extension/packaging/icons/mdi/LICENSE).

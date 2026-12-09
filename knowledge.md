---
type: Knowledge Bundle
title: Passman
description: Navigation for the Chrome extension, the host broker and the Dux Shell plugin.
resource: .
tags: [passman, chrome-extension, credential-fill, dux-shell]
timestamp: 2026-12-09T00:00:00+01:00
status: proposed
---

# Passman knowledge catalog

Start at the [README](README.md) for the fill flow and build commands.
[AGENTS.md](AGENTS.md) holds the repository rules: no Python, the ADR content
rule, the `rbw` read rules and the version rule. The extension, the broker and the Dux plugin share
two wire protocols. This catalog covers all three components.

## Design and work

- [ADRs](docs/adr/README.md) own the decisions about vault access, approval,
  PIN state, the Dux vault explorer, deferred generation, and Ask Jev.
- [Design](docs/design.md) covers form detection, document identity, filling,
  and broker integration.
- [Threat model](docs/threat-model.md) describes permissions and trust.
- [Implementation status](docs/implementation-status.md) maps the target to current
  source and records gaps.
- [Open decisions](docs/open-decisions.md) lists questions that still need answers.
- [Activity notes](docs/activity/) record dated changes and their reasons.
  Beads issues (for example `passman-9f0`) are exported to
  [`docs/beads-issues.jsonl`](docs/beads-issues.jsonl).

## Components

- [Extension README](extension/README.md) covers the Chrome extension: build,
  load and test. The [extension manifest](extension/packaging/manifest.json)
  owns the browser permissions and the product version.
  [Packaging](extension/packaging/README.md) explains how to build and load it,
  and the native host manifest.
- [Broker README](broker/README.md) describes the broker service, the relay,
  the `passsman/9` native protocol, the `passman-dux/7` Dux socket wire format,
  adapters, the PIN helper and the synthetic hosts.
- [Dux plugin](dux/README.md) is the user interface for the Dux bar. It shows
  the vault icon, the fill approval and the vault explorer. Its derived files
  and licenses are in the [third-party notices](dux/THIRD-PARTY-NOTICES.md).

- [Nix flake](flake.nix) and [nix/](nix/) build the broker, the Dux plugin
  and the extension, and define the Home Manager and NixOS modules.

## Verification and sources

- [Test README](extension/tests/README.md) explains how to run the unit and browser
  suites. The [corpus](extension/tests/corpus.ts) owns variant coverage.
- The Dux plugin tests are in the [Dux README](dux/README.md#tests).
- [Live tests](tests/live/README.md) hold the isolated live test of all three
  parts together: the broker, the Dux plugin and the extension.
- [Sources](SOURCES.md) records dependency pins and provenance.
  [Research](research/README.md) identifies the external input.

Update the relevant links when a decision, build command, dependency,
or verification entry point moves.

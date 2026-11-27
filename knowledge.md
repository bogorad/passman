---
type: Knowledge Bundle
title: Passman
description: Navigation for the desktop Chrome extension and host broker.
resource: .
tags: [passman, chrome-extension, credential-fill]
timestamp: 2026-11-26T00:00:00+01:00
status: proposed
---

# Passman knowledge catalog

Start at the [README](README.md) for the fill flow and build commands.
[AGENTS.md](AGENTS.md) holds the repository rules, including the version rule.
The extension and broker share one fill protocol and test suite. This catalog
covers both components.

## Design and work

- [ADRs](docs/adr/README.md) own the decisions about vault access, approval,
  PIN state, the Dux vault explorer, deferred generation, and Ask Jev.
- [Design](DESIGN.md) covers form detection, document identity, filling,
  and broker integration.
- [Threat model](THREAT-MODEL.md) describes permissions and trust.
- [Implementation status](IMPLEMENTATION-STATUS.md) maps the target to current
  source and records gaps.
- [Open decisions](open-decisions.md) lists questions that still need answers.

## Source and verification

- [Extension manifest](packaging/manifest.json) owns browser permissions.
  [Packaging](packaging/README.md) explains how to build and load it.
- [Native README](native/README.md) describes the broker service, the relay,
  the native protocol, the `passman-dux/3` Dux socket wire format, adapters,
  and synthetic hosts.
- [Test README](tests/README.md) explains how to run the unit and browser
  suites. The [corpus](tests/corpus.ts) owns variant coverage.
- [Sources](SOURCES.md) records dependency pins and provenance.
  [Research](research/README.md) identifies the external input.

Update the relevant links when a decision, build command, dependency,
or verification entry point moves.

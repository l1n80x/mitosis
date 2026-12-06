---
name: mitosis
description: >-
  Controls the Mitosis intensity dial (lite, full, ultra, off), defaults, and
  command help. Use when the user asks to check or switch Mitosis mode or view
  Mitosis help. NOT for simplifying code or auditing over-engineering (use
  mitosis:mitosis-review).
argument-hint: "[help | lite | full | ultra | off | default <lite|full|ultra|off>]"
disable-model-invocation: true
license: MIT
---

# Mitosis

Set the intensity of the challenge to unnecessary complexity. Every level retains
the full requested scope and the host's engineering principles
(`Complete implementation · grounded abstraction · bold design`).

## Commands

| Command | Effect |
|---------|--------|
| `/mitosis:mitosis` | Report the stored session level, or the resolved default if no selection is stored. Does not activate a mode. |
| `/mitosis:mitosis help` | Show this command table, levels, default resolution and related tools. |
| `/mitosis:mitosis lite\|full\|ultra` | Select the session's intensity. |
| `/mitosis:mitosis off` | Turn off mode guidance; the host's core rules still apply. |
| `/mitosis:mitosis default <lite\|full\|ultra\|off>` | Save the default for new sessions, preserving other configuration and the current session's selection. |

Bare queries and help are read-only: leave mode state, off markers, configuration
and source files unchanged, including when state is absent. Explain configuration
changes as instructions unless the user requests the change.

Standalone “stop mitosis” and “normal mode” also turn the dial off. A selection
lasts until changed or session end. Startup and clear use the resolved default;
resume and compact preserve the current selection. With session IDs, concurrent
sessions have independent selections; defaults are shared.

## Levels

| Level | Focus |
|-------|-------|
| **lite** | Point out a simpler alternative at the decision being made and explain what it saves. |
| **full** | Compare unsettled designs by domain fit and maintenance cost; reshape abstractions that accumulate special cases. Built-in default. |
| **ultra** | Challenge costly production commitments: examine whether a different model or boundary removes the need for a layer, service or dependency; exercise that alternative before choosing. |

## Default resolution

`MITOSIS_DEFAULT_MODE` environment variable > configuration `defaultMode` > `full`.
The legacy `PONYTAIL_DEFAULT_MODE` is a fallback when the new variable is unset.
An environment override still wins after saving a configuration default. A default
of `off` disables automatic activation; select a level explicitly to activate it.

For actual state inspection, configuration locations and shell examples, or a
mode/status mismatch, read [state locations and runtime compatibility](stateLocation.md).
A help-only request needs that resource only when the user asks for those details.

## Related tools

| Entry | Purpose |
|-------|---------|
| `/mitosis:mitosis-review [diff\|repo\|<path>]` | Report over-engineering findings with locations, evidence and replacements; read-only. |
| `/mitosis:mitosis-review debt [repo\|<path>]` | Read-only ledger of `mitosis:` ceiling comments and missing upgrade triggers. |

See [the skill catalog and directory map](../../README.md#skill-directory) to locate other
capabilities. For design and reuse methods, use [codebase-design](../codebase-design/SKILL.md);
for runnable design comparisons, read [the candidate method](../tdd/candidateComparison.md).
Ceiling assessment belongs to [mitosis-review](../mitosis-review/SKILL.md).

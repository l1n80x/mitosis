---
name: mitosis-review
description: >-
  Audits code read-only for over-engineering, speculative abstractions, dead
  paths, and deferred technical-debt comments. Use when asking whether a
  design is bloated, what code can be deleted or simplified, or which
  temporary workarounds are overdue. NOT for defect/security PR review
  (mitosis:code-review) or restructuring module seams
  (mitosis:codebase-design).
argument-hint: "[diff | repo | <path> | debt [repo|<path>]]"
---

# Simplicity Ceiling Audit

Two read-only operations: a review of unnecessary complexity, and a ledger of
recorded ceilings. Neither changes source, mode state or defaults; fixes need
separate authorization.

## Review

Default scope is the current diff (staged, unstaged and relevant new files).
`repo` reviews the repository; a path reviews that subtree or file. Find
unnecessary complexity and name its replacement, ranking findings by maintenance
benefit and confidence.

Check requirements and reachable callers to establish what a layer contributes:
domain ownership, lifecycle, validation or useful variation. Preserve those
responsibilities in the proposed replacement. For uncertain interface placement,
consult [codebase-design](../codebase-design/SKILL.md); for a choice needing runtime
evidence, use [candidate comparison](../tdd/candidateComparison.md).

### Findings

Number findings `1.`, `2.`, ... sequentially across the report so a follow-up can
target items by index (such as `"fix 2 and 5"`). For each finding, give its
location, unnecessary cost, caller or requirement evidence, proposed replacement
and migration constraints. Useful tags are:

- `delete`: dead code, unused flexibility, speculative feature. Before emitting `delete`, grep the whole tree for the symbol, including tests, fixtures, config, and string or dynamic references, and explain why no replacement is needed.
- `stdlib`: hand-rolled functionality covered by the standard library. Name the function and check its accepted inputs.
- `native`: dependency or code doing what the platform provides. Name the feature and compatibility constraints.
- `reuse`: duplicate helper, utility or pattern that already lives in this repository. Name the existing path and import it instead.
- `yagni`: a boundary, option or layer whose maintenance cost exceeds its value to the actual requirement.
- `shrink`: equivalent behavior made clearer with less machinery. Show or describe the replacement.

For example, a repository wrapper may duplicate an underlying API without
adding a domain boundary; inspect its callers and lifecycle before proposing
direct calls. A date-formatting replacement must preserve the actual locale,
timezone and input contract, not merely resemble the existing output.

### Deliberate ceilings

A simplification with a known limit is not automatically a defect. Assess the
limit against current requirements, and distinguish the upgrade path from the
condition that would make it necessary. When implementation is requested, record
a deliberate ceiling in the 3-part format `// mitosis: <summary>; ceiling: <limit>; upgrade: <trigger>` in an
appropriate code comment, for example:

```js
// mitosis: global account lock; ceiling: serializes concurrent account writes; upgrade: switch to per-account locks if measured contention breaches the latency target.
```

A `mitosis:` marker records a deliberate simplicity ceiling (`mitosis: <summary>; ceiling: <limit>; upgrade: <trigger>`), never deferred accidental complexity: newly introduced messy logic or over-engineering in the current diff must be simplified before landing, never excused with a `mitosis:` or `TODO` comment (see [reviewPushback.md](../code-review/references/reviewPushback.md#4-immediate-complexity-cleanup)). Do not add such comments as a side effect of a report-only review. Use the debt
operation to inventory existing ones.

Close with the expected maintenance benefit, reviewed scope and unexamined areas.
Report an empty result when no finding is supported.

Record correctness, security or performance concerns separately; `code-review`
covers the first two, `mitosis:perf-analyst` the third.

## Debt

`/mitosis:mitosis-review debt [repo|<path>]` collects every `mitosis:` ceiling
comment in the selected scope into a ledger. Default and `repo` scan the whole
repository; a path limits the scan to that file or subtree.

### Scan

Run the bundled deterministic scanner from the repository root (pass `--json`
when structured inspection is helpful, or `--marker <word>` such as
`--marker mitosis,shortcut,ponytail` or `--marker TODO` when scanning legacy or
project-custom deferral prefixes):

```sh
node "${CLAUDE_PLUGIN_ROOT}/skills/mitosis-review/scripts/scanDebt.js" [repo|<path>] [--marker <word>]
```

`scanDebt.js` uses Node.js standard-library modules only (`node:fs`, `node:path`),
skips `.git`, `node_modules`, `dist`, `build`, `ref` and Markdown prose, ignores
string and regex literals that merely mention the marker, matches prefixes
case-insensitively across line and `/* ... */` block comments, joins contiguous
multi-line comment continuations at the starting `<file>:<line>`, distinguishes
`no-trigger` (missing upgrade path or trigger) from `no-condition` (upgrade
replacement named without a measurable revisit condition), and exits `0` on
readable scans, `1` when unreadable paths are encountered, or `2` on invalid CLI
flags.

When Node or the plugin script path is unavailable (or in unpacked checkouts where
`CLAUDE_PLUGIN_ROOT` is unset and you substitute this skill's directory), fall
back to `rg` and apply the same exclusions and comment-continuation rules
manually (substituting `(?:<word1>|<word2>):` for `mitosis:` when custom markers
were requested):

```sh
rg -ni --hidden -g '!.git/**' -g '!node_modules/**' -g '!dist/**' -g '!build/**' -g '!ref/**' -g '!*.md' '(#|//|--|/\*+) ?mitosis:' .
```

Adapt exclusions to the project's generated output and verify that hits are
source comments rather than strings or prose merely mentioning the convention.
Each marker is one ledger row; include continuation text when it contains the
ceiling or upgrade condition. Report unreadable or unscanned scope instead of
presenting an incomplete scan as a clean ledger.

### Ledger

Group rows by file. Include the location, what was simplified, its named limit,
and its stated upgrade path or trigger:

`<file>:<line>, <what was simplified>. ceiling: <the limit named>. upgrade: <the stated path or trigger>.` (when a legacy 2-part comment states no separate ceiling limit, `scanDebt.js` omits the duplicate `ceiling:` segment rather than repeating the summary).

Extract these from the comment rather than inventing a rationale or deadline.
Mark missing information explicitly. A comment with no upgrade path or trigger
gets a `no-trigger` tag (`[no-trigger]`). If it names a replacement or upgrade
path without a measurable condition to revisit (`if`, `when`, `once`, `after`,
`breaches`, `exceeds`), preserve that distinction (`[no-condition]`). If the
user wants ownership, use `git blame -L<line>,<line>` to add attribution, not to
assign responsibility without evidence.

End with `<N> markers, <M> with no trigger.` For a complete scan with no markers,
report `0 markers, 0 with no trigger. No mitosis: debt. Clean ledger.`

Write the ledger to a file (for example `MITOSIS-DEBT.md`) only when explicitly
asked; that permission does not authorize source fixes.

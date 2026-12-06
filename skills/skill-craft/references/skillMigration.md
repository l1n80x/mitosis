# Skill Migration

Operational procedure for editing, splitting, renaming, or merging existing skills
without silent capability loss, classifying candidate removals with
`audit_skill_regression.py`, and retiring superseded local skill copies safely. Invoke
scripts via `python3 -IB "${CLAUDE_PLUGIN_ROOT}/skills/skill-craft/scripts/<script>.py"`
(or `<skill-root>/scripts/<script>.py` when `CLAUDE_PLUGIN_ROOT` is unset).

## 1. Baseline snapshot

Before editing, splitting, or merging any existing skill, capture an immutable baseline
(`audit_skill_regression.py`, exit `0` ok, `2` usage/runtime error):

```bash
python3 -IB "${CLAUDE_PLUGIN_ROOT}/skills/skill-craft/scripts/audit_skill_regression.py" \
  snapshot --source <skill-dir> --output <tmp>/pre-edit-snapshot
```

`snapshot` creates `<tmp>/pre-edit-snapshot/` containing a full copy of the baseline tree
plus `.skill-regression-baseline.json` (keep `<tmp>` outside the repository).

- **Archive baseline**: use `archive-snapshot` when the baseline is a `.skill` / `.zip`
  archive.
- **Git-ref baseline**: for a Git-tracked skill, reconstruct the old directory from Git
  into `/tmp` and pass `--baseline-origin git-ref:<ref>` during comparison so the tool
  verifies the exact committed tree hash (omit `--renamed-from` when the skill's
  repository-relative path is unchanged).
- **Superset preservation**: prose compression trims redundant explanation, never
  supported modes, CLI flags, invocation controls (`disable-model-invocation`,
  `user-invocable`), subagent tool boundaries, or fallback paths when
  `CLAUDE_PLUGIN_ROOT` is unset (plus explicit `__file__`-anchored `sys.path` setup when
  sibling scripts run directly under `python3 -IB`). Treat fork adaptations and
  consolidations as a capability superset (`preserve + close gaps`) unless the user
  explicitly approves retiring a behavior.

## 2. Candidate comparison

Compare the edited tree against the captured baseline directory (exit `0` = zero
candidates, `1` = candidates require classification, `2` = error):

```bash
python3 -IB "${CLAUDE_PLUGIN_ROOT}/skills/skill-craft/scripts/audit_skill_regression.py" \
  compare --before <tmp>/pre-edit-snapshot --after <skill-dir> \
  --output <tmp>/regression-review.json --baseline-origin pre-edit-snapshot \
  [--renamed-from <old-skill-path>] [--allow-identical-baseline] [--json]
```

Pass `--renamed-from <old-skill-path>` (an explicit path to the baseline skill's prior
location) whenever `--after` moved or was renamed so the path change is verified rather
than rejected as an identity mismatch.

## 3. Disposition matrix

Classify every candidate (`description_clause`, triggers, exclusions, scripts, links)
in `<map.json>` using one of the six valid dispositions:

| Disposition | Meaning | Evidence constraint |
|-------------|---------|---------------------|
| `preserved_or_moved` | Rule or capability moved cleanly to a new location | Cite exact destination file/section (`reason` `>= 20` chars, or `>= 40` chars on file-level candidates) |
| `intentional_sanitization` | Private path, secret, or personal identifier removed | State what was sanitized and why |
| `intentional_boundary` | Narrowed scope or clarified host boundary | State the explicit boundary and replacement routing |
| `removed_by_explicit_user_request` | Feature or rule retired by the user | Requires `user_approval` record |
| `not_reusable` | One-off or obsolete text not transferable | Explain why the unit is non-reusable |
| `true_gap_fixed` | Accidental removal detected and restored | Confirm restoration in the `--after` tree |

- **Discovery triggers**: `When to use` triggers must stay in `description` (body text
  never fires discovery).
- **Negative exclusions**: `Not for` exclusions must survive in `description` or body
  (never dropped).
- **Operational guidance**: operational rules and pitfalls move to matching `SKILL.md`
  or 1-hop reference sections (`reason` requires `>= 20` chars, or `>= 40` chars on
  file-level candidates).

## 4. Cross-surface propagation

Before sealing regression verification, update every file that links to or repeats a
changed contract:

- **Inbound anchors**: when splitting headings, extracting single-concept `references/*.md`
  files, or merging skills, grep and update every `#heading-anchor` link and consumer
  reference (plus `REQUIRED_RESOURCE_EDGES` in `scripts/checkBundle.js` when editing
  inside the Mitosis repository).
- **Catalog counts**: when updating an inventory count (`22-stack` -> `23-stack`), sync
  every description, table, and prose reference in the same slice.
- **CLI flag contracts**: when updating a command flag (such as off-TTY `gh issue view
  --json` or `glab --output json`), sync every sibling file, template, and example
  together.
- **Distribution exclusions**: place maintainer-only unit suites and evaluation fixtures
  under skill-root `tests/`, `evals/`, or `scripts/test{,s}/` so `scripts/packaging_policy.py`
  (`_POLICY_V2`, keeping prior `_POLICY_V0`/`_POLICY_V1` immutable) strips them
  automatically; when maintaining the
  Mitosis plugin repository itself, register any non-root maintainer paths in
  `EXCLUDED_REL_PATHS` inside `${CLAUDE_PLUGIN_ROOT}/scripts/buildBundle.js` (or
  `<mitosis-repo>/scripts/buildBundle.js` when `CLAUDE_PLUGIN_ROOT` is unset).

## 5. Classification verification

Apply the classification map and verify that every candidate clears:

```bash
python3 -IB "${CLAUDE_PLUGIN_ROOT}/skills/skill-craft/scripts/audit_skill_regression.py" \
  classify --review <tmp>/regression-review.json --after <skill-dir> --map <map.json> --reviewer <id>
python3 -IB "${CLAUDE_PLUGIN_ROOT}/skills/skill-craft/scripts/audit_skill_regression.py" \
  verify --before <tmp>/pre-edit-snapshot --after <skill-dir> --review <tmp>/regression-review.json [--json]
```

`verify` exits `0` and writes `.skill-regression-reviewed` into `<skill-dir>` once all
items clear (while `.skill-regression-baseline.json` remains in `<tmp>/pre-edit-snapshot/`).
In Git-tracked repositories, remove `.skill-regression-reviewed` from `<skill-dir>` after
recording the verification result so the working tree stays clean.

## 6. Superseded stub retirement

When retiring a superseded project-local skill after harvesting its portable rules into
a canonical home, obtain owner consent and execute in strict order:

1. **Locate all copies**: run `find <project> -type d -name '<skill-name>' -not -path '*/.git/*'`
   to find every copy across `.claude/skills/` and `.agents/skills/` (never pass the
   skill's name to `--exclude-dir`).
2. **Verify canonical reachability**: confirm the new home is installed and reachable
   (`find -L ~/.claude/plugins/cache -path '*<skill>*' -name '*.md'`).
3. **Repoint live references**: update active project instructions while leaving
   historical logs untouched.
4. **Write recoverable stub**: replace all old `SKILL.md` copies byte-identically with
   a valid YAML frontmatter stub whose `description` announces `Superseded by <skill>`
   so it stops winning auto-discovery triggers while remaining recoverable.

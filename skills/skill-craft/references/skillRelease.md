# Skill Release

Pre-distribution security scanning, `.skill` archive packaging, content-hash identity
binding, and pre-tag release attestation. Invoke scripts via
`python3 -IB "${CLAUDE_PLUGIN_ROOT}/skills/skill-craft/scripts/<script>.py"`
(or `<skill-root>/scripts/<script>.py` when `CLAUDE_PLUGIN_ROOT` is unset).

## 1. Security scan

Run `security_scan.py` before packaging or publishing any skill bundle:

```bash
python3 -IB "${CLAUDE_PLUGIN_ROOT}/skills/skill-craft/scripts/security_scan.py" [--verbose] <skill-dir>
```

- **Exit codes**: `0` = clean (writes `.security-scan-passed` in target dir), `1` =
  high-severity findings, `2` = critical secrets/hazards (blocks release), `3` =
  `gitleaks` missing, `4` = scan error.
- **Read-only audit copy**: because exit `0` writes `.security-scan-passed` into a
  writable target directory, copy the bundle to `/tmp` and scan the `/tmp` copy during
  read-only audits so the original target stays untouched.
- **Semantic privacy pass**: pair automated scanning with a manual semantic privacy
  read-through for internal hostnames, private codenames, or customer examples.

## 2. Archive packaging

Package a validated skill into a distributable `.skill` archive with `package_skill.py`
(`packaging_policy.py`):

```bash
python3 -IB "${CLAUDE_PLUGIN_ROOT}/skills/skill-craft/scripts/package_skill.py" \
  [--include-evals] [--new-skill] [--regression-review <review.json>] <skill-dir> [output-dir]
```

`packaging_policy.py` strips `.git`, `__pycache__`, `node_modules`, `.venv`, `.in_use`,
`*.pyc`, `.DS_Store`, `.security-scan-passed`, `.skill-regression-reviewed`,
`.skill-regression-baseline.json`, `.authorization`, root `evals/`, `dist/`, `tests/`, `.enrich/`, and nested `scripts/test{,s}/` suites (`_POLICY_V2`, unless `--include-evals` / `include_tests`).

## 3. Delivery identity

Bind deterministic content hashes (`crlf-terminal-lf-v1`, exit `2` on mismatch) via
`delivery_identity.py`:

```bash
python3 -IB "${CLAUDE_PLUGIN_ROOT}/skills/skill-craft/scripts/delivery_identity.py" \
  {generate,prepare,check} [options...]
```

## 4. Pre-tag release gate

Attest, verify, or rebind candidate review state before tagging or distributing
(`release_readiness.py` / `release_distribution.py`):

```bash
python3 -IB "${CLAUDE_PLUGIN_ROOT}/skills/skill-craft/scripts/release_readiness.py" \
  --repo <repo> --candidate <ref> --skill-path <rel-path> \
  [--review-repo <r> --review-commit <sha> --review-path <p> | --review-not-required {typo-only,format-only} --reason <why>] \
  {attest,verify,rebind} [--from-candidate <old> --base <base>]
```

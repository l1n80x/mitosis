# Case-Check JSON Specification

Write scratch specifications to `/tmp/<topic>-cases.json` (or pipe via `-`) and
run `caseCheck.py`. Do not commit temporary thinking specs into target
repositories unless the user explicitly asks to keep them as test fixtures.

## 1. Top-level schema

```json
{
  "name": "wallet-withdrawal",
  "description": "Verify withdrawal eligibility, fee coverage, and idempotency",
  "eval_mode": "disjoint",
  "axes": {
    "kyc": ["unverified", "verified"],
    "duplicate_req": "bool",
    "amount": { "type": "int", "min": 1, "max": 50000 },
    "fee": { "type": "int", "min": 0, "max": 500 },
    "balance": { "type": "int", "min": 0, "max": 100000 }
  },
  "invariants": [
    "fee <= amount"
  ],
  "impossible": [
    {
      "when": "kyc == \"unverified\" and duplicate_req",
      "reason": "Gateway rejects unverified requests before idempotency-key storage"
    }
  ],
  "rules": [
    {
      "id": "unverified_block",
      "when": "kyc == \"unverified\"",
      "outcome": "reject_kyc"
    },
    {
      "id": "replay_cached",
      "when": "kyc == \"verified\" and duplicate_req",
      "outcome": "return_cached_receipt"
    },
    {
      "id": "insufficient_principal",
      "when": "kyc == \"verified\" and not duplicate_req and balance < amount",
      "outcome": "reject_principal"
    },
    {
      "id": "insufficient_for_fee",
      "when": "kyc == \"verified\" and not duplicate_req and balance >= amount and balance < amount + fee",
      "outcome": "reject_fee_shortfall"
    },
    {
      "id": "execute_debit",
      "when": "kyc == \"verified\" and not duplicate_req and balance >= amount + fee",
      "outcome": "debit_and_record"
    }
  ]
}
```

## 2. Field contracts

- **`axes`** (required): non-empty object mapping `[A-Za-z_][A-Za-z0-9_]*` names to:
  - `"bool"` or `{"type": "bool"}`
  - `["lit1", "lit2", ...]` or `{"type": "enum", "values": [...]}` (exact string literals; typos raise exit `2` with closest-match suggestions)
  - `"int"` or `{"type": "int", "min": 0, "max": 1000}` (always include `min`/`max` when known so the zero-dependency `python` backend works even without `z3`)
- **`invariants`** (optional): list of domain precondition expressions defining valid inputs (`fee >= 0`).
- **`impossible`** (optional): list of `{"when": "<expr>", "reason": "<why>"}` objects. Every entry requires a non-empty `reason` and must exclude at least one point satisfying axis bounds and invariants (`VACUOUS_IMPOSSIBLE` fails with exit `1`).
- **`eval_mode`** (optional):
  - `"disjoint"` (default): Parnas decision table — order-independent; any two rules with distinct `outcome` (or `next_state`) matching the same valid input fail with `CONFLICTING_RULES` (pass `--strict-disjoint` to also forbid overlaps sharing the same `outcome` via `OVERLAPPING_SAME_OUTCOME`).
  - `"ordered"`: sequential `if / elif` waterfall — first matching rule wins; any rule completely covered by earlier rules fails with `SHADOWED_RULE`, and emitted `test_vectors` guarantee each vector reaches its rule *without* triggering an earlier branch.
- **`state_machine`** (optional): `{"axis": "<enum_axis>", "initial": "<state>" | ["..."], "terminal"?: ["..."]}`. Requires a non-empty `"initial"`, requires every rule to declare a valid `"next_state"` on that enum axis, and flags `UNREACHABLE_STATE` for states unreachable from valid `initial` inputs.
- **`rules`** (required): non-empty list of `{"id": "...", "when": "<expr>", "outcome": "...", "next_state"?: "..."}`. Catch-all tautologies (`True` or matching `100%` of valid points when `>= 2` valid points exist) fail with `WILDCARD_FORBIDDEN` unless `--allow-catchall` is passed when auditing legacy code.

## 3. Expression grammar

Expressions use safe side-effect-free Python syntax parsed via `ast.parse(..., mode="eval")` (never `eval()`):

- **Boolean**: `and`, `or`, `not`, conditional `a if cond else b`
- **Equality & membership**: `==`, `!=`, `in ("a", "b")`, `not in ("a", "b")`
- **Integer ordering & chained comparisons**: `<`, `<=`, `>`, `>=`, `0 <= retries < 3`
- **Linear integer arithmetic** (`python` handles single-axis affine expressions like `2 * x >= 10`, `retries + 1 <= 3`, `-x < 5`; `z3` required when combining `>= 2` integer axes like `balance >= amount + 2 * fee`): `+`, `-`, `*` by integer constant

## 4. Defect taxonomy

| Defect `kind` | Meaning | Typical action |
|---|---|---|
| `UNCOVERED_CASE` | A valid input matches zero rules | Decide intended outcome (or ask user in `/mitosis:grilling`) and add explicit rule |
| `CONFLICTING_RULES` | Two rules in `"disjoint"` mode fire on the same input with different outcomes | Strengthen guards to establish mutual exclusion or clarify precedence |
| `OVERLAPPING_SAME_OUTCOME` | Two rules in `"disjoint"` mode fire on the same input with identical outcomes (`--strict-disjoint`) | Tighten overlapping guards so every cell belongs to exactly one rule |
| `SHADOWED_RULE` | An `"ordered"` branch can never fire because earlier branches cover all its inputs | Reorder specific branches before general ones or delete dead branch |
| `DEAD_RULE` | A rule's guard is unsatisfiable on the valid domain | Fix contradictory guard or stale domain invariant |
| `VACUOUS_IMPOSSIBLE` | An `impossible` clause matches zero points satisfying axis bounds and invariants | Remove redundant exclusion or fix typo in `when` |
| `UNREACHABLE_STATE` | A declared state has no valid transition path from `state_machine.initial` | Add missing transition rule or prune dead state |

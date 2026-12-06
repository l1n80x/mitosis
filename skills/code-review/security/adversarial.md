# Adversarial Vulnerability Analysis

Use when a change may alter a security boundary or invariant. Reproduce only in
an authorized isolated environment; record whether evidence is static or executed.

## Attacker and access

Identify the actor, privileges and reachable interface:

- Unauthenticated external user or authenticated regular user.
- Malicious administrator, compromised contract/service or front-runner/MEV bot.
- Public API access, specific permissions/tokens or contract-call capabilities.
- Exact HTTP endpoint, contract function, RPC interface or external API.

Trace access through the actual interface and its enclosing controls.

## Attack sequence and impact

Construct one complete scenario: starting state and privileges, concrete
calls/transactions with parameters, path through the changed code, state changes
at each step, and resulting harm. Link each decisive step to source evidence;
retain a PoC and observed results when an authorized reproduction is available.

Identify the assets or funds reachable under these conditions, privileges gained
or data exposed. Quantify harm only to the extent supported by the traced path.
Check caller and downstream protections that may prevent or limit it.

## Exploitability

| Rating | Conditions |
|---|---|
| Easy | Public/common-user access, a single call or transaction, ordinary state |
| Medium | Multiple steps, timing requirements, obtainable elevated privileges or specific system state |
| Hard | Admin/owner access, rare conditions or significant resources |

Explain the prerequisites behind the rating; assess impact separately.

## Baseline comparison

Use the [baseline context](methodology.md#pre-analysis-baseline-context-building)
to identify the system-wide invariant, trust boundary or validation pattern
violated, including any regression of a prior fix.

### Example: zero-value withdrawal

Removing `require(amount > 0)` makes `withdraw(0)` reachable if remaining controls
allow it. Trace balance checks, arithmetic, transfers and event consumers. A
consumer awarding a fixed benefit per withdrawal event could create an exploit;
adding zero to a balance or emitting an event alone establishes no financial harm.
The finding needs the actual consumer location, violated invariant, attacker
preconditions and verification status. Record unresolved consumers as coverage
gaps.

Use [reporting.md](reporting.md#each-finding) for finding fields rather than
writing a second vulnerability report.

---

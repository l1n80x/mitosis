# Common Vulnerability Patterns

Quick reference for investigation leads in code changes. A pattern match is not
a finding: establish the reachable path, runtime/version conditions, missing
protection and concrete harm. Prioritize using exposure and evidence, not dates
or file counts.

The examples are drawn from Solidity because that is where these regression
shapes are most visible in a diff; the same shapes (re-added removed code,
double accounting, deleted validation, unchecked results, unbounded work)
apply to any codebase. When a domain-specific fact matters (bridge semantics,
tick math, Merkle proof encodings, token integration edge cases), consult that
domain's primary documentation or an installed specialist resource within the
user's authorization; state missing specialist coverage rather than inventing
findings. The generic methods in [methodology.md](methodology.md) and
[adversarial.md](adversarial.md) apply throughout.

---

## Security Regressions

**Pattern:** Previously removed code is re-added

**Detection:**
```bash
# Code previously removed for security
git log -S "pattern" --all --grep="security\|fix\|CVE"
```

**Investigation leads:**
- A prior commit identifies a security reason for removal; inspect that reason
- The old triggering conditions remain reachable, without the replacement protection
- The current PR does not explain why re-addition is safe

The age of a removal is not evidence of a regression. Compare the old failure
conditions with current callers and protections before reporting one.

**Example:**
```solidity
// Removed in commit abc123 "Fix reentrancy CVE-2024-1234"
// Re-added in current PR
function emergencyWithdraw() {
    // REGRESSION: Reentrancy vulnerability re-introduced
}
```

---

## Double Decrease/Increase Bugs

**Pattern:** Same accounting operation twice for same event

**Detection:** Look for two state updates in related functions for same logical action

**Example:**
```solidity
// Request exit
function requestExit() {
    balance[user] -= amount;  // First decrease
}

// Process exit
function processExit() {
    balance[user] -= amount;  // Second decrease - BUG!
}
```

**Impact:** User balance decremented twice, protocol loses funds

---

## Missing Validation

**Pattern:** Removed `require`/`assert`/`check` without replacement

**Detection:**
```bash
git diff <range> | grep "^-.*require"
git diff <range> | grep "^-.*assert"
git diff <range> | grep "^-.*revert"
```

**Questions to ask:**
- Was validation moved elsewhere?
- Is it redundant (defensive programming)?
- Does removal expose vulnerability?

**Example:**
```diff
function withdraw(uint256 amount) {
-   require(amount > 0, "Zero amount");
-   require(amount <= balance[msg.sender], "Insufficient");
    balance[msg.sender] -= amount;
}
```

**Investigate, do not assume a vulnerability:** In Solidity 0.8+, this subtraction
reverts on underflow by default. Wrapping requires an applicable unchecked context
or pre-0.8 arithmetic without equivalent checks. Verify compiler version, arithmetic
mode, and remaining caller/callee validation. Allowing zero is a behavior change,
not proof of harm: trace any downstream accounting, transfer, or fee effects.
See [checked arithmetic](https://docs.soliditylang.org/en/latest/control-structures.html#checked-or-unchecked-arithmetic).

---

## Underflow/Overflow

**Pattern:** Arithmetic without SafeMath or checks

**Detection:**
- Look for `+`, `-`, `*`, `/` in Solidity <0.8.0
- Check if SafeMath removed
- Look for unchecked blocks in Solidity >=0.8.0

**Example:**
```solidity
// Solidity 0.7 without SafeMath
balance[user] -= amount;  // Can underflow if amount > balance

// Solidity 0.8+ with unchecked
unchecked {
    balance[user] -= amount;  // Deliberately bypasses overflow check
}
```

**Risk:** Integer wrap-around leads to incorrect balances

---

## Reentrancy

**Pattern:** External call before state update

**Detection:** Look for CEI (Checks-Effects-Interactions) pattern violations

**Example:**
```solidity
// VULNERABLE: External call before state update
function withdraw() {
    uint amount = balances[msg.sender];
    (bool success,) = msg.sender.call{value: amount}("");  // External call FIRST
    require(success);
    balances[msg.sender] = 0;  // State update AFTER
}

// SAFE: State update before external call
function withdraw() {
    uint amount = balances[msg.sender];
    balances[msg.sender] = 0;  // State update FIRST
    (bool success,) = msg.sender.call{value: amount}("");  // External call AFTER
    require(success);
}
```

**Impact:** Attacker can recursively call withdraw() before balance is zeroed

---

## Access Control Bypass

**Pattern:** Removed or relaxed permission checks

**Detection:**
```bash
git diff <range> | grep "^-.*onlyOwner"
git diff <range> | grep "^-.*onlyAdmin"
git diff <range> | grep "^-.*require.*msg.sender"
```

**Questions:**
- Who can now call this function?
- What's the new trust model?
- Was check moved to caller?

**Example:**
```diff
- function setConfig(uint value) external onlyOwner {
+ function setConfig(uint value) external {
      config = value;
  }
```

**Risk:** Any user can now modify critical configuration

---

## Race Conditions / Front-Running

**Pattern:** State-dependent logic without protection

**Detection:** Look for two-step processes without commit-reveal or timelocks

**Example:**
```solidity
// Step 1: Approve
function approve(address spender, uint amount) {
    allowance[msg.sender][spender] = amount;
}

// Step 2: User can front-run between approval changes
// Attacker sees tx changing approval from 100 to 50
// Front-runs to spend 100, then spends 50 after = 150 total
```

**Risk:** MEV/front-running exploits state transitions

---

## Timestamp Manipulation

**Pattern:** Security logic depending on `block.timestamp`

**Detection:**
```bash
grep -r "block.timestamp" --include="*.sol"
grep -r "now\b" --include="*.sol"  # Solidity <0.7
```

**Example:**
```solidity
// Wall-clock deadline: not inherently vulnerable.
require(block.timestamp > deadline, "Too early");
// Review deadline tolerance and the deployed chain's timestamp rules.

// Block-height deadline: a different contract, not a universal security fix.
require(block.number > deadlineBlock, "Too early");
// Block production rates and skipped slots affect elapsed wall-clock time.
```

**Review conditions:** Identify the chain, consensus era, and (for rollups)
sequencer rules. There is no universal "15-second" manipulation window. Ethereum
proof-of-stake validates the execution timestamp against the beacon slot's time;
a proposer cannot simply choose an arbitrary timestamp offset. Proposers or
sequencers may still influence transaction inclusion, ordering, or delays within
the chain's rules. Assess concrete harm near a deadline rather than reporting
any timestamp comparison as vulnerable.

Use timestamps for wall-clock requirements and block numbers for block-height
requirements, with tolerances and liveness assumptions appropriate to that chain.
Neither is an unpredictable randomness source. See Ethereum's
[execution payload timestamp validation](https://ethereum.github.io/consensus-specs/specs/bellatrix/beacon-chain/#process_execution_payload).

---

## Unchecked Return Values

**Pattern:** External call without checking success

**Detection:**
```bash
git diff <range> | grep "\.call\|\.send\|\.transfer"
```

**Example:**
```solidity
// VULNERABLE
token.transfer(user, amount);  // Ignores return value

// SAFE
require(token.transfer(user, amount), "Transfer failed");
// Or use SafeERC20 wrapper
```

**Risk:** Silent failures lead to inconsistent state

---

## Denial of Service

**Pattern:** Unbounded loops, external call reverts blocking execution

**Detection:**
- Arrays that grow without limit
- Loops over user-controlled array
- Critical function depends on external call success

**Example:**
```solidity
// DOS: Attacker adds many users, making loop too expensive
function distributeRewards() {
    for (uint i = 0; i < users.length; i++) {
        users[i].transfer(reward);  // Runs out of gas
    }
}
```

**Risk:** Function becomes unusable due to gas limits

---

## GitHub Actions Privileged Checkout & Token Scope

**Pattern:** Privileged CI triggers (`pull_request_target`, `workflow_run`) checking out untrusted PR code, persisted git credentials under write-scoped `GITHUB_TOKEN`, or workflow-wide OIDC `id-token: write`.

**Detection:**
```bash
grep -rnE "pull_request_target|workflow_run|persist-credentials|id-token:\s*write" .github/workflows/
```
- `pull_request_target` or `workflow_run` workflows passing `${{ github.event.pull_request.head.sha }}`, `${{ github.event.pull_request.head.ref }}`, `${{ github.event.workflow_run.head_sha }}`, `${{ github.event.workflow_run.head_branch }}`, or `refs/pull/...` to `actions/checkout`, or executing scripts/installers from that checkout
- Jobs or workflows declaring `: write` permissions (or `permissions: write-all`) whose `actions/checkout` step omits `persist-credentials: false` (leaving the write token in `.git/config` for any subsequent build/test subprocess)
- Top-level `id-token: write` granted across every job in the workflow instead of scoped solely to the isolated publish/deploy job

**Example:**
```yaml
# VULNERABLE: pull_request_target runs with base-repo secrets & write token on attacker PR head
on: pull_request_target
permissions:
  contents: write
  id-token: write
jobs:
  check:
    runs-on: ubuntu-latest
    steps:
      - uses: actions/checkout@v4
        with:
          ref: ${{ github.event.pull_request.head.sha }}
      - run: npm ci && npm test

# SAFE: keep untrusted PR code on unprivileged pull_request; disable persisted creds & scope OIDC to publish job
```

**Review conditions:** Verify what runs after checkout. Reading PR metadata without checking out the PR head, or inspecting blobs without executing untrusted build scripts, hooks, or config loaders, has a different blast radius from running `npm ci` / `pytest` / local actions inside the checked-out PR tree. Do not flag ordinary `actions/cache` usage in unprivileged workflows without a concrete cache-poisoning-to-privileged-consumer path.

---

## Quick Detection Commands

**Find removed security checks:**
```bash
git diff <range> | grep "^-" | grep -E "require|assert|revert"
```

**Find new external calls:**
```bash
git diff <range> | grep "^+" | grep -E "\.call|\.delegatecall|\.staticcall"
```

**Find changed access modifiers:**
```bash
git diff <range> | grep -E "onlyOwner|onlyAdmin|internal|private|public|external"
```

**Find arithmetic changes:**
```bash
git diff <range> | grep -E "\+|\-|\*|/"
```

---

**For detailed analysis workflow, see [methodology.md](methodology.md)**
**For building exploit scenarios, see [adversarial.md](adversarial.md)**

---

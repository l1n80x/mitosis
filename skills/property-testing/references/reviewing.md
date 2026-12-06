# Reviewing Property-Based Tests

Evaluate quality of existing property-based tests and suggest improvements.

## Quick Reference

Use these signals to locate possible gaps, then verify against the contract,
generated inputs, inherited settings and actual failures. Rank consequences and
coverage gaps, not decorator counts or property names.

| Signal | Verify | Possible improvement |
|--------|--------|----------------------|
| Assertion independent of the result | Would a broken implementation still pass? | Add an observable contract assertion |
| Contradictory or restrictive assumptions | Are any useful cases executed; what is rejected? | Correct constraints or redesign strategy |
| Only no-crash or type checks | Which required behaviors remain unchecked? | Add relevant assertions |
| Assertion mirrors implementation | Does it share assumptions or use an independent oracle? | Add a complementary property or oracle |
| Missing explicit examples | Are important boundaries covered elsewhere? | Pin regressions or missing boundaries |
| Unexpected runtime or shallow sampling | What settings are active and what coverage is observed? | Tune the applicable profile |

## Quality Issues

### Issue: Tautological Properties (inspect execution)

Properties that are always true regardless of implementation.

```python
# BAD - compares function to itself
@given(st.lists(st.integers()))
def test_sort_tautology(xs):
    assert sorted(xs) == sorted(xs)  # Always true!

# BAD - tests nothing about the function
@given(st.integers())
def test_useless(x):
    result = compute(x)
    assert result == result  # Always true!
```

**Detection**: Assertions comparing same expression, or not using function result meaningfully.

### Issue: Vacuous Tests (inspect execution)

Tests where assumptions filter out most/all inputs.

```python
# VACUOUS - impossible condition
@given(st.integers())
def test_vacuous(x):
    assume(x > 100)
    assume(x < 50)  # Impossible!
    assert compute(x) > 0

# VACUOUS - overly restrictive
@given(st.integers())
def test_too_filtered(x):
    assume(x == 42)  # Only tests one value!
    assert compute(x) == expected
```

**Detection**: Multiple `assume()` calls, `assume` with very narrow conditions.

### Issue: Weak Properties (limited coverage)

Properties that only test minimal guarantees.

```python
# WEAK - only tests no crash
@given(st.text())
def test_only_no_crash(s):
    process(s)  # No assertion at all

# WEAK - only tests type
@given(st.integers())
def test_only_type(x):
    assert isinstance(compute(x), int)
```

**Detection**: Tests without assertions, or only `isinstance`/type checks.

### Issue: Shared assumptions with the implementation

```python
@given(st.integers(), st.integers())
def test_addition_contract(a, b):
    assert add(a, b) == a + b
```

This can detect a broken `add`; it is not a tautology. Review whether the expected
expression is independently justified by the contract or merely copied from
production code. Algebraic properties can complement it but may admit other
wrong implementations.

### Issue: Poor Input Coverage (coverage gap)

```python
# NARROW - misses edge cases
@given(st.integers(min_value=1, max_value=10))
def test_narrow_range(x):
    assert compute(x) >= 0  # What about 0? Negatives? Large values?

# MISSING - no edge case examples
@given(st.lists(st.integers()))
def test_no_explicit_edges(xs):
    # Should include @example([]) @example([1]) etc.
    assert len(sort(xs)) == len(xs)
```

### Issue: Missing Stronger Properties (coverage gap)

```python
# EXISTS - but could be stronger
@given(st.lists(st.integers()))
def test_sort_length(xs):
    assert len(sort(xs)) == len(xs)
# MISSING: ordering property, element preservation
```

### Issue: Poor Settings (runtime-dependent)

```python
# TOO FEW - may miss bugs
@settings(max_examples=5)
def test_few_examples(x): ...

# NO DEADLINE - may hang in CI
@given(expensive_strategy())
def test_no_deadline(x): ...  # Could timeout
```

## Review Process

### 1. Locate Property-Based Tests

Search using library-specific patterns:

**Python/Hypothesis:**
```bash
rg "@given\(" --type py
rg "from hypothesis import" --type py
```

**JavaScript/fast-check:**
```bash
rg "fc\.(assert|property)" --type js --type ts
```

**Rust/proptest:**
```bash
rg "proptest!" --type rust
```

### 2. Analyze Each Test

Check the signals above against the behavioral contract, prioritizing gaps by the
consequence of the defects they could miss.

### 3. Evaluate Shrinking Quality

Will tests shrink to minimal counterexamples? Complex strategies may produce hard-to-debug failures.

### 4. Check for Flakiness Potential

- Non-determinism in code under test
- Time-dependent assertions
- Global state dependencies
- Floating point comparisons without tolerance

### 5. Suggest Stronger Properties

Compare against property catalog - are stronger properties available but not tested?

## Coverage assessment

Report which contract behaviors the properties check, which plausible defects they
would miss, input-domain omissions, observed filtering/shrinking behavior and
runtime constraints. Cite tests and evidence; no uncalibrated aggregate score.

## Mutation Testing Verification

Suggest specific mutations to verify tests catch bugs:

```
To verify test_sort catches bugs:

1. Return input unchanged: `return xs`
   - Should fail: test_ordering

2. Drop last element: `return sorted(xs)[:-1]`
   - Should fail: test_length_preserved

3. Reverse order: `return sorted(xs, reverse=True)`
   - Should fail: test_ordering
```

## Quality Checklist

For each test, verify:
- [ ] Not tautological (assertion doesn't compare same expression)
- [ ] Assertions cover relevant behavior; no-crash-only limitations are explicit
- [ ] Useful generated cases actually execute (inspect rejection/health checks)
- [ ] Supported edge cases and regressions covered by generators or explicit examples
- [ ] Expected behavior is independently justified by the contract
- [ ] Appropriate settings for context
- [ ] Good shrinking potential
- [ ] Deterministic (no flakiness risk)

## Red Flags

- **Marking tautologies as "fine"**: `assert x == x` is NEVER a valid test
- **Treating no-crash checks as complete conformance**: they can be valuable but
  do not replace behavioral assertions when those are required.
- **Ignoring rejected inputs**: contradictory assumptions may fail a health check
  rather than pass vacuously; verify whether the test executed useful cases.
- **Rejecting valid oracles by syntax**: similar expected and implementation
  expressions are a review signal, not proof that the test detects nothing.

---

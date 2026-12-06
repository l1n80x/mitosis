# Good and Bad Tests

## Good Tests

**Integration-style**: Test through real interfaces, not mocks of internal parts.

```typescript
// GOOD: Tests observable behavior
test("user can checkout with valid cart", async () => {
  const cart = createCart();
  cart.add(product);
  const result = await checkout(cart, paymentMethod);
  expect(result.status).toBe("confirmed");
});
```

Characteristics:

- Tests behavior users/callers care about
- Uses the relevant contract surface, public or an explicitly justified internal seam
- Survives internal refactors
- Describes observable behavior rather than incidental wiring
- Assertions together establish the scenario's outcome; assertion count is not a quota

## Bad Tests

**Implementation-detail tests**: Coupled to internal structure.

```typescript
// BAD: Tests implementation details
test("checkout calls paymentService.process", async () => {
  const mockPayment = jest.mock(paymentService);
  await checkout(cart, payment);
  expect(mockPayment.process).toHaveBeenCalledWith(cart.total);
});
```

Red flags (investigate the contract rather than rejecting the syntax):

- Mocking internal wiring instead of the behavior at a justified seam
- Calling private methods without a distinct contract to protect
- Asserting incidental call counts/order rather than required ordering or idempotency
- Test breaks when refactoring without behavior change
- Test name describes implementation mechanics rather than the promised outcome
- Verifying through a side channel that is not part of the tested contract

The database example below assumes user creation/retrieval is the contract. For a
persistence or migration contract, directly inspecting stored rows can be the
correct seam; do not replace that evidence with a getter that hides a storage bug.

```typescript
// BAD: Bypasses interface to verify
test("createUser saves to database", async () => {
  await createUser({ name: "Alice" });
  const row = await db.query("SELECT * FROM users WHERE name = ?", ["Alice"]);
  expect(row).toBeDefined();
});

// GOOD: Verifies through interface
test("createUser makes user retrievable", async () => {
  const user = await createUser({ name: "Alice" });
  const retrieved = await getUser(user.id);
  expect(retrieved.name).toBe("Alice");
});
```

**Tautological tests**: Expected value restates the implementation, so the test passes by construction.

```typescript
// BAD: Expected value is recomputed the way the code computes it
test("calculateTotal sums line items", () => {
  const items = [{ price: 10 }, { price: 5 }];
  const expected = items.reduce((sum, i) => sum + i.price, 0);
  expect(calculateTotal(items)).toBe(expected);
});

// GOOD: Expected value is an independent, known literal
test("calculateTotal sums line items", () => {
  expect(calculateTotal([{ price: 10 }, { price: 5 }])).toBe(15);
});
```

## Test Suite Reliability Traps

Tests can pass while exercising nothing, flake under load, or leak state into
later tests. Check new tests and harnesses for seven distinct failure modes:

- **Vacuous test filters**: confirm test filters, globs, and lint/ratchet checks
  actually execute `> 0` cases (for example `go test -run`, `pytest -k`,
  `jest -t`, or test-runner `include` globs); a zero-match filter or excluded
  optional/conformance suite exits green without testing anything.
- **No-op fault injectors**: for crash-recovery or fault-injection tests, prove
  the injected fault actually fails against an unpatched baseline (checking
  file magic, offsets, endianness, or checksums) so an inverted injector never
  turns a recovery test into a no-op.
- **Wall-clock timing assumptions**: replace fixed `sleep` waits with
  virtual/injected clocks and explicit readiness signals. Do not mix
  virtual-clock sandboxes (such as Go `synctest`) with real OS sockets, and
  never assume stream sockets preserve write boundaries.
- **Unseeded test randomness**: replace unseeded RNGs with logged fixed seeds so
  any failure reproduces deterministically.
- **Buffered subprocess deadlocks**: never wait on buffered full-output capture
  (such as blocking `CombinedOutput()`) for a child process that must be
  terminated mid-stream; drain stdout/stderr concurrently and reap process
  groups so tests do not deadlock or leak orphan children.
- **Fixture teardown leaks**: release every network mock, IPC/broadcast channel,
  DB handle, temporary path, and background worker in cleanup hooks
  (`t.Cleanup`, `afterEach`, `finally`, or RAII `Drop`), and isolate mutable
  fixtures across replays.
- **Fragile editor assertions**: on virtualized or rich-text editors, assert
  structured model or line state rather than flattened DOM text (`.textContent`
  / `.toHaveText`), use unambiguous single-match locators, and wait for IME
  composition settlement (`compositionstart`/`compositionend`) rather than
  racing fixed debounce timers.

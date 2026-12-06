# Stateful System Invariants

High-leverage property templates and adversarial generator targets for
serialization, streaming decoders, cursors, persistence, indexes, memory pools,
caches, and graph analyzers. Pick the specific contract below that matches the
module under test.

## 1. Canonical Serialization Precision

Canonical codecs (such as RFC 8785 JCS, deterministic JSON/YAML, or signed
envelopes) can pass single-language round-trips while diverging across runtimes
(for example Go, JS/TS, Python, and Rust):

- **Failure modes**: integers beyond IEEE-754 `2^53 - 1` losing precision or
  switching to scientific notation; `-0`, `.0`, `NaN`, and `Inf` drift; default
  HTML escaping (`<`, `>`, `&`) altering canonical hashes; `null` vs empty array
  drift; and unstable map iteration order breaking digests or prefix caches.
- **Properties**:
  - *Cross-runtime golden round-trip*: `encodeB(decodeB(encodeA(x))) == encodeA(x)`
    across boundary vectors.
  - *Canonical idempotency*: `canonicalize(canonicalize(bytes)) == canonicalize(bytes)`.
  - *Map-order independence*: permuting input key insertion order yields
    byte-identical output and identical digests.
- **Generator seeds**: `±(2^53 - 1)`, `±2^53`, signed 64-bit extremes, `-0.0`,
  `1e16`, `1.0`, `NaN`/`Inf`, `null` vs `[]` vs `{}`, `<script>&>`, duplicate
  keys, and lone UTF-16 surrogates.

## 2. Streaming Chunk Boundaries

Streaming decoders, line scanners, and stream redactors corrupt or drop data
when tokens, multi-byte code points, or line endings straddle read boundaries:

- **Failure modes**: default scanner buffer limits truncating or failing on
  large lines; multi-byte UTF-8 sequences, lone surrogates, or `\r\n` pairs
  split across chunks (such as `TextDecoder` without `{stream: true}`); byte
  slicing splitting multi-byte text; and matchers missing patterns across edges.
- **Properties**:
  - *Arbitrary-partition invariance*: for any chunking of `raw` (including
    `1`-byte chunks and splits mid-codepoint or mid-CRLF),
    `decodeStream(chunks) == decodeAll(raw)`.
  - *Bounded overflow fail-closed*: records exceeding `maxTokenBytes` return an
    explicit error rather than silently truncating or hanging.
- **Generator seeds**: 2/3/4-byte UTF-8 text (CJK, emoji, ZWJ clusters),
  invalid UTF-8 bytes, split `\r\n`, and lengths at `maxTokenBytes - 1`,
  `maxTokenBytes`, and `maxTokenBytes + 1`.

## 3. Monotonic Replay Cursors

Reconnectable event streams, paginated feeds, and sync watermarks break across
restarts, heartbeats, timestamp ties, and out-of-order deliveries:

- **Failure modes**: cursors colliding or regressing across server generation or
  epoch resets and zero-sequence boundaries; heartbeat or keepalive frames
  overwriting the last valid watermark; `>` vs `>=` off-by-one gaps or
  duplicates; non-deterministic tie-breaking on equal timestamps; cross-scope
  events leaking on replay; and stale async responses clobbering newer state.
- **Properties**:
  - *Gap-free monotonic progress*: across disconnects, replays, heartbeats, and
    generation resets, consumers observe authorized events in causal order
    without watermark regression.
  - *Strict scope isolation*: replay cursors never emit events from another
    tenant, scope, or session.
  - *Total-order tie-breaking*: ordering remains deterministic when multiple
    items share identical timestamps.

## 4. Crash-Prefix Persistence

Storage engines, journals, and atomic writers can leave partial records or
orphan staging state when interrupted mid-write:

- **Failure modes**: torn write-ahead log or journal tails, missing directory
  sync after atomic rename, and fault-injection tests whose injector silently
  targets the wrong byte offset or endianness so recovery passes vacuously.
- **Properties**:
  - *Crash-prefix equivalence*: `recover(crashAt(k, ops))` equals a valid prefix
    of the sequential reference model with zero half-written records.
  - *Baseline fault sensitivity*: the same injected fault fails visibly against
    an unprotected write path before validating recovery.

## 5. Derived-Index Parity

Secondary indexes, full-text search tables, and materialized views drift from
primary storage over complex mutation lifecycles:

- **Failure modes**: derived or full-text indexes falling behind primary rows
  on updates, merges/splits, soft deletes, or cascade deletes; short/boundary
  token lengths or literal wildcards behaving differently between index and
  primary scan; and upsert conflict clauses (`ON CONFLICT DO UPDATE`) omitting
  tenant/scope predicates and mutating foreign rows.
- **Properties**:
  - *Primary-index parity*: after arbitrary insert, update, merge/split,
    soft-delete, and cascade sequences, `queryIndex(q) == scanPrimary(q)` across
    normal, boundary-length, Unicode, and literal-wildcard queries.
  - *Scoped-upsert isolation*: conflicting keys in one tenant/scope never alter
    rows belonging to another scope.

## 6. Pooled-Buffer Aliasing Safety

Object pools, scratch arenas, and zero-copy string/slice views (such as Go
`sync.Pool`/`unsafe.String`, Rust/C reused arenas, or JS shared `ArrayBuffer`
views) silently corrupt previously returned values when backing memory is
reused:

- **Property**:
  - *Post-return mutation canary*: overwrite or recycle the scratch buffer
    immediately after returning a decoded value and assert every previously
    returned object or string remains byte-identical.

## 7. Bounded Cache Accounting

Eviction caches and resource budgeters drift under overwrites, oversized items,
and overhead reservations:

- **Failure modes**: eviction loops failing to terminate when one entry exceeds
  capacity; duplicate-key inserts desynchronizing tracked byte totals; and
  overhead/pinned reservations driving remaining budget negative.
- **Properties**:
  - *Accounting conservation*: after every insert, overwrite, eviction, or
    reset, `sum(entry.size) == trackedBytes` and
    `0 <= remainingBudget <= maxBudget`.
  - *Bounded eviction termination*: inserting oversized entries or repeating
    keys always terminates cleanly in bounded steps.

## 8. Graph Cycle Witnesses

Cycle detectors used for dependency validation, scheduling, or schema graphs
often misreport paths when converted to iterative DFS:

- **Failure modes**: iterative DFS leaking unrelated sibling nodes into the
  reported path or emitting cycle edges in reverse direction.
- **Property**:
  - *Witness validity*: every reported cycle witness `[v0, v1, ..., vk, v0]`
    corresponds to existing directed edges `edge(v[i], v[i+1])` in the input
    graph for all `i`.

---

*Original Mitosis property-testing reference, licensed under MIT (`../../../LICENSE`).*

# Trust-Boundary Failure Traps

Investigation leads for recurring trust-boundary failure classes across web
services, parsers, filesystems, network clients, and sandboxes. Each section
covers one failure mechanism and its governing defense principle; pair with
`mitosis:sharp-edges` for language-specific primitives. Verify reachability,
caller controls, and runtime behavior before reporting a finding.

## 1. Parser Validation Desync

Guards built on regular expressions, substring checks, or standalone lexers
regularly disagree with the parser or runtime that actually executes the input:

- **Denylist syntax evasion**: header, attribute, HTML, or CSS denylists break
  under minification, inline style exfiltration, CSS escape sequences (such as
  `!\69 mportant`, `\75 rl(...)`, or non-hex identity escapes), template
  interpolation, computed property access (`globalThis["ev" + "al"]`), and
  mutation XSS after re-parsing.
- **Lexer parser mismatch**: tokenizing a context-sensitive language without
  full parser state misclassifies ambiguous tokens (such as `/` as division vs
  regex literal in JS/TS), allowing forbidden constructs to slip past a pre-scan.
- **Synthetic wrapper breakout**: wrapping untrusted expressions in synthetic
  scaffolding (such as `return (<expr>)`) before parsing lets closing tokens
  break out of the wrapper or skew depth and scope checks.
- **Escaped-identifier bypass**: static checks comparing raw identifier text
  miss language-level Unicode escapes (such as `eval` or `ev\u{61}l` in
  JS), letting forbidden identifiers bypass name checks.

**Principle:** Enforce allowlists over the **actual executing parser's AST**
rather than regex, substring, or standalone-lexer pre-scans. Parse untrusted
expressions directly without synthetic wrappers, and canonicalize or reject
escaped identifiers before scope checks.

## 2. Normalization Ordering

Single-pass decoders and transforms applied after validation routinely reopen
blocked boundaries:

- **Nested encoding bypass**: single-pass percent-decoding, HTML entity
  decoding, or naive prefix stripping (`../` or `secret.secret.key`) is bypassed
  by layered encodings (`%252e%252e`, nested entities, repeated prefixes).
- **Post-gate normalization**: running `NFKC`, case-folding, escape decoding, or
  comment/whitespace stripping *after* validation re-introduces blocked tokens
  or breaks sanitizer idempotency (`Sanitize(Sanitize(x)) != Sanitize(x)`).

**Principle:** Normalize and decode iteratively to a bounded fixed point
(failing closed if convergence fails) **before** allowlist validation, assert
sanitizer idempotency, and forbid normalizing transforms downstream of the
security gate.

## 3. Invisible Unicode Controls

Invisible or directional Unicode characters corrupt human review, logs, and
structured delimiters:

- **BiDi visual reordering**: Trojan Source directional overrides, isolates, and
  marks (`U+202A`–`U+202E`, `U+2066`–`U+2069`, `U+200E`, `U+200F`, `U+061C`)
  visually reorder code, diagnostics, and review text.
- **Zero-width delimiter splitting**: non-ASCII line terminators and invisible
  characters (`U+2028`, `U+2029`, `U+200B`, stray `U+FEFF`) can split JS
  literals, poison prompt or Markdown fences, or evade visual inspection.

**Principle:** Strip, escape, or reject invisible control and BiDi characters at
trust boundaries for code, logs, structured documents, and user-facing
diagnostics.

## 4. Stream Secret Scrubbing

Redaction breaks silently across chunk boundaries, truncation order, and data
encodings:

- **Chunk-boundary redaction leaks**: fixed-size stream buffers or truncating
  text *before* redaction slices multi-line keys or tokens across boundaries so
  fragments or full secrets pass unredacted.
- **Encoded secret evasion**: secrets encoded via Base64 (including unaligned
  3-byte offsets), URL percent-encoding, JSON `\uXXXX` escapes, or case
  transforms evade literal substring scrubbers.

**Principle:** Prefer typed secret/taint exclusion at construction time so
vaulted values never enter general diagnostic strings. When scrubbing serialized
or streaming payloads, scrub **before** truncation using sliding overlap windows
wider than the maximum secret length, and never hand-roll multi-layer
escape-parity or mixed-grammar lexers over undecoded flat byte streams: peel
nested structured encodings (`JSON`, quoted literals, URLs) with standard
parsers to a bounded depth, scrub the decoded leaf once, re-serialize cleanly,
and fail closed (redact the whole value) on malformed or unclosed syntax.

## 5. Diagnostic Error Disclosure

Error handlers and diagnostic exports frequently bypass the redaction applied to
normal payloads:

- Returning raw exception messages, unredacted structured error bodies (such as
  RFC 9457 `ProblemDetails`), stack traces, or machine-local file paths across
  HTTP or export boundaries leaks credentials, query fragments, and internal
  topology.

**Principle:** Map internal errors to a closed set of safe external error
envelopes and apply redaction at the outermost serialization and diagnostic
export boundary.

## 6. Filesystem Path Confinement

String-based path checks cannot defend against concurrent symlink swaps or
traversal tricks:

- Validating paths with relative-path math or `realpath` before opening leaves a
  race window between check and use; symlinks nested inside subdirectories
  bypass root-only checks, raw POSIX `openat(dirfd, path, O_NOFOLLOW)` only
  rejects symlinks on the final path component (still following intermediate
  directory symlinks, `..` traversal, and absolute paths), and dot-segments
  (`..`) can survive route parameter interpolation.

**Principle:** Confine multi-segment file access through true directory
containment primitives—Linux `openat2(2)` with `RESOLVE_BENEATH` (and
`RESOLVE_NO_SYMLINKS` when symlinks are disallowed), component-by-component
`openat(..., O_DIRECTORY | O_NOFOLLOW)` traversal rejecting `/` and `..`, or
capability-scoped directory handles such as Go `*os.Root` or Rust `cap-std`.
Reject dot-segments and path separators in untrusted route parameters, and never
treat non-`NotFound` `lstat` failures as safe to overwrite.

## 7. Outbound SSRF Pinning

URL hostname checks before connecting do not stop scheme abuse, DNS rebinding,
alternate IP forms, proxies, or redirects:

- **Scheme smuggling**: omitting an explicit scheme allowlist lets untrusted
  URLs invoke `file://`, `gopher://`, or custom transport handlers.
- **DNS rebinding bypass**: pre-flight DNS checks race with rebound answers
  between validation and socket connection.
- **Non-canonical IP filters**: octal/decimal IP forms, IPv4-mapped IPv6
  (`::ffff:127.0.0.1`), zone suffixes, `0.0.0.0/8`, CGNAT (`100.64.0.0/10`),
  cloud metadata (`169.254.169.254`), and link-local or site-local ranges slip
  past naive string or CIDR filters.
- **Ambient proxy leaks**: inherited proxy environment variables bypass custom
  dial checks.
- **Cross-origin redirect pivots**: HTTP 3xx redirects can downgrade HTTPS to
  HTTP, forward credentials cross-origin, or pivot to loopback and private
  addresses.

**Principle:** Restrict schemes strictly to `http`/`https`, enforce destination
IP policy inside the low-level connect/dial hook on the unmapped resolved IP
(blocking loopback, private, link-local, `0.0.0.0/8`, CGNAT, metadata, and zone
IDs), explicitly disable ambient proxies on untrusted outbound clients (e.g.
`Proxy: nil`, `trust_env=False`), and re-validate every redirect hop while
stripping credentials on cross-origin hops.

## 8. Unbounded Input Binding

Authorization and taint controls break when external payloads bind directly to
internal structures or defaults allow access on missing data:

- **Direct struct mass assignment**: unmarshaling untrusted payloads directly
  into internal domain structs lets callers overwrite privilege, visibility, or
  taint fields.
- **Client-trusted authority flags**: trusting client-supplied taint, tenant, or
  scope flags instead of authoritative server records enables privilege
  escalation.
- **Fail-open policy defaults**: omitting HTTP methods from route allowlists or
  accepting empty/nil expected hashes and missing policy keys causes silent
  fail-open bypasses.

**Principle:** Decode untrusted inputs into dedicated wire DTOs with strict
unknown-field rejection, source authorization and taint state exclusively from
authoritative server records, bind route allowlists to exact `(method, path)`
pairs, and fail closed on empty, nil, or unrecognized policy inputs.

## 9. Resource Exhaustion

Output-size limits alone do not stop CPU amplification or handle exhaustion:

- **Asymmetric work amplification**: alias graphs in macro or YAML expanders can
  trigger exponential evaluation while producing minimal output; adversarial
  punctuation or regex alternations trigger quadratic parsing/diffing; native
  sandbox built-ins can spin past script interrupt hooks.
- **Unbounded cache eviction**: caches can loop indefinitely when a single entry
  exceeds capacity.
- **Error-path handle leaks**: unhandled error paths can leak file descriptors,
  DB handles, or semaphore permits.

**Principle:** Pair size and depth limits with explicit step or node work
budgets, verify bounded eviction when a single item exceeds capacity, and audit
every error path for deterministic release of handles, locks, and permits.

---

*Original Mitosis security reference, licensed under MIT (`../../../LICENSE`).*

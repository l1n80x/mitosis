# Misuse patterns

Recurring shapes of API and configuration misuse. Each is an investigation lead: establish the actual caller, consumer semantics and consequence before reporting.

## Algorithm and mode selection

Look for `algorithm`, `mode`, `cipher`, `hash_type`, primitive-selection enums and
configuration options. Establish who chooses them and what the operation needs.

- A JWT's untrusted `alg` header cannot widen the verifier's trusted policy.
  Accepting `none` where authentication is required bypasses verification;
  confusing an RSA public key with an HMAC secret permits forgery. A migration
  can support several algorithms when each key is bound to its intended use.
- A general hash API may accept CRC32, MD5 and SHA-256. An allowlist of fast
  cryptographic hashes does not make it a password-storage API; password hashing
  needs the appropriate salted, costed password-hash operation.
- A high-level encryption interface can choose authenticated encryption and
  manage nonces. Lower-level mode selection needs an actual protocol use and
  explicit caller obligations, not merely a warning near an unsafe example.

## Defaults and configuration cliffs

Inspect the effective policy, not just the schema's default. A positive timeout
can still use the wrong unit; zero can deliberately mean immediate expiry;
`-1` can be a documented sentinel. Determine what each consumer does with these
values before recommending bounds or calling them bypasses.

Useful leads include security-disabling booleans, unknown keys silently ignored,
parse errors replaced with defaults, empty keys accepted by authentication,
conflicting settings and overrides from a weaker trust domain. For example, an
authentication exemption intended for a health endpoint can expose all routes if
`health_check_path: "/"` is interpreted as a prefix. Establish that matching
behavior and route reachability before reporting an authentication bypass.

## Primitive versus semantic APIs

Parameters represented by the same `bytes`, `string` or `[]byte` type can be
swapped without a type error. Key, nonce, ciphertext and signature roles deserve
separate representations where that catches plausible mistakes.

In PHP, `sodium_crypto_box` exposes message, nonce and key-pair bytes; a Halite
sealed-box interface takes an `EncryptionPublicKey` object. Such wrappers can
reject a wrong object type or invalid key length, but do not establish who owns
the key or whether the caller should trust it. In Go, named fixed-size key and
nonce types distinguish argument positions; a nonce with the right type can
still be reused. Track generation and per-key uniqueness across concurrency,
restarts and supported message volumes.

Inspect comparisons too. MAC/token equality may leak information through timing
when attacker-controlled repeated probes can observe data-dependent comparison.
A vetted comparison primitive addresses that operation, not the timing behavior
of the surrounding authentication flow. Signature verification belongs to the
signature API, not manual string comparison.

## Silent failure and ambiguous success

Compare the failure contract with every security-relevant caller. A boolean
verifier whose `False` result is ignored differs from an exception-based verifier
whose exception is swallowed. Either can let the protected operation continue.

Look for missing keys treated as successful verification, empty catch blocks,
malformed input converted into success, and parse failures that select a weaker
policy. Verify the real library's return and exception semantics; similar names
are not evidence of equivalent contracts. Error text should help the developer
recover safely without exposing keys, account existence or cryptographic oracles
to the requesting party.

## Stringly-typed security

Examine permissions serialized as comma-separated strings, substring-based role
checks, SQL/command concatenation and URLs built by string joining. Identify the
sink: a string becomes an injection issue only when its consumer interprets it as
syntax without the required separation or encoding, and a delimited permission
string becomes an authorization issue only when the consumer's any-of/all-of or
substring logic grants something the policy did not.

Decoding such values into known, immutable members removes the representation
ambiguity; it does not authorize the decoded grant. The authorization reference
holds the executable permission parser and the boundary between parsing and
granting: [permissions as strings](auth-patterns.md#permissions-as-strings).

---

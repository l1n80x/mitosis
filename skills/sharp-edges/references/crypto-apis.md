# Cryptographic API Footguns

Interfaces whose ordinary use produces broken cryptography. For each pattern,
establish who chooses the parameter, what the operation needs, and what the
consumer does with a failure before reporting.

## Algorithm selection

### The JWT `alg` header

The token carries an algorithm identifier that the attacker controls. A
verifier that lets the header pick the algorithm or key type has delegated its
security policy to the input.

- `{"alg": "none"}`: an unsigned token. The bypass exists if the verifier
  accepts this form where authentication is required.
- RS256 → HS256 confusion: the server verifies with an RSA public key; the
  attacker relabels the token as HMAC and signs it with that public key as
  the HMAC secret. The public key is public, so the forgery verifies.

**Fix:** the verifier holds a trusted allowlist of algorithms and binds each
key to its algorithm and intended use. A migration can legitimately accept two
algorithms when each key is pinned to one; the header may only select among
keys whose declared algorithm matches, never widen the set.

### Cipher and mode parameters

A general-purpose message-encryption interface defaulting to ECB exposes
repeated plaintext blocks and provides no authentication. A raw block-cipher
call inside a specified construction (a KDF, a CMAC) has different
obligations; the mode name alone is not a finding.

Trace `mode`, `cipher`, `algorithm` and `hash_type` values from the caller to
the operation. An interface that passes arbitrary OpenSSL cipher strings lets
callers select algorithms unsuitable for the protocol. A high-level
authenticated-encryption API removes the choice from ordinary callers while
leaving justified low-level operations with explicit key, nonce and
authentication responsibilities. Choosing AES-GCM internally does not enforce
nonce uniqueness or bind the intended associated data.

### Hash algorithm as a string

```php
hash("crc32", $password);   // Valid call; not a hash function for this purpose
hash("md5", $password);
hash("sha256", $password);  // Fast unsalted hash: wrong for passwords

password_hash($password, PASSWORD_ARGON2ID);  // Password-hash API
```

An API that accepts any algorithm name is appropriate for a general hash
utility. The misuse is treating it as a password-storage or MAC API. Wrappers
for those purposes should hard-code or narrowly allowlist the algorithm.

Watch for silent standard-versus-ecosystem digest mismatches as well: Node's
`crypto.createHash('sha3-256')` implements NIST FIPS-202 SHA3-256 (`0x06`
domain-separation padding), **not** Ethereum's `keccak256` (`0x01` padding). For
example, `"transfer(address,uint256)"` hashes to selector `0x4b40e901` under
`sha3-256` instead of ERC-20's `0xa9059cbb`, breaking function selectors,
EIP-712 digests, Merkle nodes, storage slots, and derived addresses without
throwing—use an explicit Keccak-256 primitive (`ethers`, `viem`, or
`@noble/hashes/sha3`'s `keccak_256`) whenever the protocol specifies Keccak.

## Same-typed key, nonce and IV parameters

```go
func Encrypt(plaintext, key, nonce []byte) []byte
Encrypt(plaintext, nonce, key)  // Swapped; compiles
Encrypt(plaintext, key, key)    // Key reused as nonce; compiles
```

Distinct types catch positional swaps:

```go
type EncryptionKey [32]byte
type Nonce [24]byte
func Encrypt(plaintext []byte, key EncryptionKey, nonce Nonce) []byte
```

A type does not enforce the nonce's uniqueness. Trace how nonces are
generated, whether the generator is shared across processes or restarts, and
what the per-key message budget is for the algorithm (2^32 random 96-bit
nonces for GCM is the usual planning limit).

### Nonce reuse

```python
nonce = b"\x00" * 12
encrypt(msg1, key, nonce)
encrypt(msg2, key, nonce)  # GCM/ChaCha20-Poly1305: keystream reuse and forgeable tags
```

A `nonce` parameter without ownership guidance invites a constant. A
high-level API can generate the nonce and return it with the ciphertext. A
lower-level API must state who supplies it, how uniqueness is guaranteed under
concurrency and restarts, and the per-key limit. A correctly managed counter
is as valid as random generation; the review question is whether the chosen
strategy is enforced.

## Comparison

### Timing-resistant equality

For a computed MAC or an opaque secret token, ordinary equality returns at the
first mismatching byte. `hmac.compare_digest` (Python), `crypto.timingSafeEqual`
(Node), `hash_equals` (PHP), `MessageDigest.isEqual` (Java) and
`subtle.ConstantTimeCompare` (Go) avoid the content-dependent early exit for
equal-length inputs; several leak the length, which is usually public. The
surrounding flow (parsing, database lookup, branching on the result) can
still leak, and a practical attack needs an observable signal and many probes.

Use the password library's verifier for stored password hashes and the
signature API for signatures; a byte comparison of a recomputed value is not a
substitute for either. Equality of public values (a content hash, a public
key fingerprint) is not a secret comparison.

### Return value versus exception

```python
if verify(signature, message, key):   # Boolean API: the result must be checked
    ...
verify(signature, message, key)       # Exception API: failure raises; a swallowed exception passes
```

Two verifiers with the same name can have opposite failure contracts. Read the
library's documentation; then check that a `False` return is acted on and that
no enclosing `try` discards the exception.

## Padding and decryption oracles

```python
def decrypt(ciphertext, key):
    plaintext = raw_decrypt(ciphertext, key)
    return unpad(plaintext)   # Raises on bad padding: the attacker learns padding validity
```

Decrypting unauthenticated ciphertext and reporting padding or parse failures
distinguishably gives an attacker a decryption oracle. Use an authenticated
mode and reject before decrypting; for encrypt-then-MAC, verify the MAC over
ciphertext and associated data with separated keys before any decryption or
unpadding. A uniform error message is necessary and not sufficient: status
codes, timing and connection behavior must also be uniform. Detailed
diagnostics go to internal logs without keys or plaintext.

## Key derivation and password storage

```python
key = hashlib.sha256(password.encode()).digest()   # One fast hash: cheap offline guessing
```

Derive keys from passwords with a password-based KDF (Argon2id, scrypt, or
PBKDF2 with a high iteration count) using a fresh salt and recorded parameters,
with cost calibrated to the deployment. HKDF and other fast KDFs are for
high-entropy input keying material and do not stretch passwords. Bound
attacker-controlled KDF parameters to prevent resource exhaustion.

Storing login passwords under reversible encryption makes compromise of one
key expose every password. Use a salted password-hashing API with appropriate
cost; verify that it generates and stores the per-password salt and parameters.
Hashes remain sensitive because offline guessing is still possible; a
separately stored pepper raises that cost and is a secret to manage, not a
substitute for hashing.

## What to establish for a cryptographic interface

- Which party chooses the algorithm, key and nonce, and whether an untrusted
  input can widen the accepted set or confuse key types.
- Whether the ordinary path is authenticated encryption with the nonce managed
  by the library, and whether any low-level path has documented caller
  obligations and a justified use.
- Whether keys, nonces and ciphertexts are distinguishable to the compiler
  where that catches a plausible swap.
- Whether verification failure stops the protected action, and whether the
  external failure behavior is uniform across padding, MAC and parse errors.
- Whether password-derived keys and stored passwords use a costed, salted
  password-hash or password-KDF rather than a raw fast hash.

---

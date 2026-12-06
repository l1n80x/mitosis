# Case Studies

Interfaces whose documented contract is easy to satisfy in the wrong way. The
value of each case is the precondition it teaches; check whether the interface
under review has the same precondition rather than transferring the case's
severity by analogy.

## GMP: variable-time arithmetic with an opt-in constant-time path

GMP is a general-purpose bignum library. Its ordinary functions are optimized
for speed and their running time depends on operand values, which is the
correct trade-off for most arithmetic and the wrong one for secret operands.

```c
mpz_powm(result, base, secret_exponent, modulus);      // Time depends on exponent bits
mpz_powm_sec(result, base, secret_exponent, modulus);  // Constant-time within its contract
```

The [GMP manual](https://gmplib.org/manual/Integer-Exponentiation) states the
contract for `mpz_powm_sec`: `exp` must be greater than zero, `mod` must be
odd, and the function takes the same time and has the same cache access
patterns for any two same-size arguments given the same machine state.
Callers who use `mpz_powm_sec` with an even modulus get an exception, and
callers who use plain `mpz_powm` for RSA or Paillier private operations get a
timing side channel. Other secret-operand functions (`mpz_mul`, `mpz_mod`,
`mpz_cmp`, `mpz_gcd`, `mpz_invert`) have no `_sec` variant and remain
variable-time; a protocol that needs constant-time behavior for them requires
blinding or a different library.

The sharp edge is that the default, obviously named function is the
variable-time one and the constant-time function has preconditions the
compiler cannot check. When reviewing GMP-based cryptography, establish which
operands are secret, whether each secret-operand call has a constant-time path
or blinding, and whether the `mpz_powm_sec` preconditions hold for every
reachable modulus.

### Secret material is not zeroed

```c
mpz_t secret_key;
mpz_init(secret_key);
/* ... */
mpz_clear(secret_key);  // Frees; does not overwrite the limbs
```

`mpz_clear` releases memory without clearing it. Reallocation during
arithmetic can also leave copies of intermediate values behind. Programs that
need zeroization use `mp_set_memory_functions` to install allocators that wipe
on free, and account for the copies that `mpz_realloc` leaves.

### Import and export parameters

```c
mpz_export(buf, &count, order, size, endian, nails, op);
// order: 1 most significant word first, -1 least significant first
// endian: 1 big, -1 little, 0 native
// nails: bits to skip at the top of each word
```

Three independent parameters control byte layout. A mismatch between an
exporter and an importer produces a wrong key or wrong signature that may still
"work" against another mis-configured party. Fix the layout in one wrapper
function with tests against known vectors rather than passing these arguments
at each call site.

### Choosing a library

For new cryptographic code, a library that provides the whole operation
(libsodium, or a vetted RSA/Paillier implementation) removes the question. When
GMP is already in use, `mpz_powm_sec` with verified preconditions plus blinding
for the operations it does not cover is a workable position; "uses GMP" alone
is not a finding.

## OpenSSL

### `SSL_CTX_set_verify` callback return value

```c
int verify_callback(int preverify_ok, X509_STORE_CTX *ctx) {
    log_certificate(ctx);
    return 1;  // Accepts every certificate, including ones that failed verification
}
```

The callback's return value replaces the verification result. A callback
written to add logging and returning `1` disables certificate validation for
every connection. The correct shape preserves the library's decision:

```c
int verify_callback(int preverify_ok, X509_STORE_CTX *ctx) {
    if (!preverify_ok) log_verification_failure(ctx);
    return preverify_ok;
}
```

Also confirm `SSL_VERIFY_PEER` is set; with `SSL_VERIFY_NONE` the handshake
continues regardless and the result is only queryable via `SSL_get_verify_result`.

### Return values and the error queue

```c
EVP_EncryptFinal_ex(ctx, outbuf, &outlen);   // Result unchecked

if (EVP_EncryptFinal_ex(ctx, outbuf, &outlen) != 1) {
    unsigned long err = ERR_get_error();
    /* handle */
}
```

Most EVP functions return `1` for success and `0` (or `-1`) for failure, the
inverse of the C convention that zero means success. `EVP_DecryptFinal_ex`
returning `0` for an AEAD cipher means the tag did not verify; a caller that
ignores it uses unauthenticated plaintext. Errors accumulate in a thread-local
queue that must be drained, or a later unrelated call reports a stale error.

### `RAND_bytes` versus `RAND_pseudo_bytes`

```c
RAND_bytes(buf, len);         // Returns 1 on success; output is CSPRNG output
RAND_pseudo_bytes(buf, len);  // Deprecated; historically 1 = strong, 0 = not strong, -1 = unsupported
```

The two names differ by one word and the legacy function's return value, not
its name, told the caller whether the bytes were cryptographically strong;
see the [OpenSSL 1.0.2 manual](https://docs.openssl.org/1.0.2/man3/RAND_bytes/).
Since 1.1.0 `RAND_pseudo_bytes` is deprecated. Use `RAND_bytes` (or
`RAND_priv_bytes` for long-term secrets) and require the return value to be `1`.

### Ownership conventions: `get0`, `get1` and the legacy name

```c
X509 *cert = SSL_get1_peer_certificate(ssl);  // Reference count incremented: caller must X509_free
X509 *cert = SSL_get0_peer_certificate(ssl);  // Reference count unchanged: caller must not free
X509 *cert = SSL_get_peer_certificate(ssl);   // Alias of get1, deprecated in 3.0
```

Per the [OpenSSL 3.0 manual](https://docs.openssl.org/3.0/man3/SSL_get_peer_certificate/),
`get1` increments the certificate's reference count and the caller owns one
reference; `get0` returns a borrowed pointer valid while the `SSL` object
lives. The legacy `SSL_get_peer_certificate` is `get1` under an older name,
so code that never frees its result leaks a reference per connection, and
code that frees a `get0` result double-frees when the `SSL` object is
destroyed. Both mistakes compile silently. The convention (`get0` borrowed,
`get1` owned) is consistent across the modern API, but the unsuffixed legacy
names hide which one they are.

### Reusing an `EVP_CIPHER_CTX`

```c
EVP_CIPHER_CTX *ctx = EVP_CIPHER_CTX_new();
EVP_EncryptInit_ex(ctx, EVP_aes_256_gcm(), NULL, key, iv);
EVP_EncryptUpdate(ctx, out, &outlen, in, inlen);
EVP_EncryptFinal_ex(ctx, out + outlen, &tmplen);

EVP_EncryptInit_ex(ctx, NULL, NULL, NULL, iv2);  // Continues with the same cipher and key
```

The [EVP_EncryptInit manual](https://docs.openssl.org/3.0/man3/EVP_EncryptInit/)
says `EVP_CIPHER_CTX_reset()` should be called whenever a context is reused for
another Init/Update/Final series. Calling `Init` with a `NULL` cipher keeps the
existing cipher and key and is the documented way to set a new IV for the same
key, which is correct for GCM only if `iv2` is unique per key. Reusing without
reset after a failed `Final` or a mode change leaves state (padding, AAD
length, tag) from the previous operation. For GCM with a non-default IV
length, `EVP_CIPHER_CTX_ctrl(ctx, EVP_CTRL_AEAD_SET_IVLEN, len, NULL)` must be
issued before the IV is set.

## Python `pickle`

```python
data = pickle.loads(untrusted_input)
# b"cos\nsystem\n(S'id'\ntR." runs os.system("id") during loading
```

`pickle` is a stack machine whose opcodes include "import this callable and
call it". There is no restricted loader in the standard library that makes
untrusted input safe; overriding `Unpickler.find_class` to an allowlist is the
supported restriction and still requires that none of the allowed callables is
dangerous. The function name and module name suggest a data format, which is
the sharp edge. Use JSON or another data-only format; if pickled data must
cross a trust boundary, authenticate it with an HMAC before unpickling and
treat the key as equivalent to code-execution authority.

## YAML loaders

```python
yaml.load(untrusted_input, Loader=yaml.Loader)  # Full loader: !!python/object/apply:os.system ["id"]
yaml.safe_load(untrusted_input)                 # Basic types only
```

YAML tags can name arbitrary constructors. PyYAML's `yaml.load` without a
`Loader` used the unrestricted loader before 5.1; 5.1 through 5.4 defaulted
to `FullLoader` with a `YAMLLoadWarning`, and `FullLoader` itself was bypassed
to code execution in 5.1–5.3.1 (CVE-2020-1747, CVE-2020-14343, fixed in 5.4);
6.0 requires an explicit `Loader` argument. Legacy code that passed
`yaml.Loader` or `yaml.FullLoader` to silence the warning kept or narrowed the
hole depending on the installed version, so check the pinned PyYAML, not just
the call shape. Ruby's Psych 3 `YAML.load` and SnakeYAML's default
constructor before 2.0 had the same design; see [Ruby](lang-ruby.md#yaml-loading).
The edge is that the short, obvious function name is the dangerous one and the
safe function has a qualifier.

## PHP `strcmp` for password comparison

```php
if (strcmp($_POST['password'], $stored_password) == 0) {
    authenticate();
}
```

On PHP 7, `password[]=x` makes `strcmp(array, string)` return `NULL` with a
warning, and `NULL == 0` is `true`; the check passes without a password. On
PHP 8 the same call throws `TypeError`, so the bypass depends on the runtime.
Historical reports are collected in the
[strcmp manual notes](https://www.php.net/manual/en/function.strcmp.php).
Either `===` or an `is_string` guard closes the coercion path, but comparing a
presented password against a stored plaintext is the design error on every
version.

The password-storage shape (assumes the account was resolved and
`$stored_hash` was produced by `password_hash`):

```php
$password = $_POST['password'] ?? null;
if (is_string($password) && password_verify($password, $stored_hash)) {
    authenticate();
}
```

`password_verify` handles the salt, cost and constant-time comparison for the
stored hash's algorithm. `hash_equals($stored_hash, hash('sha256', $password))`
would fix the timing but keep a fast unsalted hash, which is not password
storage. Account lookup, uniform errors, rate limits and session handling
belong to the surrounding flow; see [authentication patterns](auth-patterns.md).

## Reading a case against a new interface

For each accepted input, name the intended policy, the consumer behavior that
must be verified, and the consequence if the consumer takes the value at face
value:

| Input | Intended policy | Verify in the consumer | Consequence if unverified |
|-------|-----------------|------------------------|---------------------------|
| `verify_ssl=false` | Verify the remote peer | Does the effective TLS configuration omit verification on a reachable path? | Peer impersonation |
| `password=""` | Reject missing credentials | Can an empty stored value and an empty presented value compare equal and create a session? | Authentication bypass |
| `algorithm="none"` | Require signed tokens | Does the verifier accept the unsigned form under this application's policy? | Forged claims |
| `timeout=-1` | Apply the domain's expiry policy | Is `-1` rejected, a documented sentinel, or used in `now - issued_at < timeout`? With nonnegative age that expression rejects, not extends. | Non-expiring credential only if the consumer treats it so |

These are prompts to trace, not conclusions from unusual values. Record the
consuming expression, units, source authority and demonstrated effect; the
[configuration reference](config-patterns.md) covers parsing and precedence.

---

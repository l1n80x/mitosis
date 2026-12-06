# Authentication, Session and Authorization Footguns

Interfaces whose ordinary use produces broken authentication, session handling
or access control. Each pattern states the condition under which it is a
finding and where the consequence appears.

## Password handling

### Comparison

The fragments below show failure paths, not complete implementations. Trace the
caller and the deployed verifier before assigning impact.

```python
def check_password(user_input, stored):
    return user_input == stored          # Plaintext storage; equality leaks nothing new
                                         # beyond the fact that passwords are stored raw

def check_password(user_input, stored):
    if not stored:
        return True                      # A missing credential authenticates everyone
    return constant_time_compare(user_input, stored)

def authenticate(username, password):
    user = get_user(username)
    if user is None:
        return None
    if password == user.password:        # None == None: an account without a password
        return user                      # accepts a request without a password
```

Use the password-hashing library's verification operation for stored password
hashes. For MACs or opaque tokens that need direct equality, use a vetted
timing-resistant comparison with the required types and lengths. Ordinary
equality can expose data-dependent timing; practical exploitability depends on
what the attacker can measure across repeated attempts. Neither comparison
proves constant-time behavior for the whole login flow.

### Length limits that truncate

bcrypt's input limit is 72 **bytes**, not 72 characters. Slicing
`password[:72]` discards a suffix while still allowing more than 72 UTF-8
bytes for multibyte text. Some implementations silently ignore bytes beyond
the limit; others, including [pyca/bcrypt 5.0.0](https://pypi.org/project/bcrypt/),
reject oversized input. Check the deployed library and version rather than
assuming truncation.

For a bcrypt-backed system with an explicit UTF-8, 72-byte input policy, reject
oversized input before it reaches the hashing or verification API:

```python
def encode_bcrypt_password(password: str) -> bytes:
    encoded = password.encode("utf-8")
    if len(encoded) > 72:
        raise ValueError("password exceeds the bcrypt input byte limit")
    return encoded
```

This helper enforces only the byte limit, not the full password policy or the
hashing operation. Do not silently truncate or add an ad hoc fast-hash
pre-processing step. Apply the same encoding and policy at registration and
verification; legacy truncated hashes need an explicit migration. Prefer a
password-hash without this limit when longer passwords are required.

### Validation ordering and account enumeration

```python
def login(username, password):
    user = db.get_user(username)
    if not user:
        return "User not found"          # Distinguishable: account does not exist
    if not verify_password(password, user.password_hash):
        return "Wrong password"          # Distinguishable: account exists
    return create_session(user)

# Uniform error and a password-hash check even for a missing account.
# DUMMY_PASSWORD_HASH is precomputed with the same algorithm and work factor.
def login(username, password):
    user = db.get_user(username)
    stored_hash = user.password_hash if user is not None else DUMMY_PASSWORD_HASH
    valid = verify_password(password, stored_hash)
    if user is None or not valid:
        return "Invalid credentials"
    return create_session(user)
```

The dummy check removes the obvious missing-account fast path; it does not
prove uniform response time. Database lookups, hash-upgrade paths and response
differences remain to check, and rate limiting applies under the actual
deployment conditions. Registration and password-reset endpoints that report
"already registered" or "no such account" are enumeration paths too.

## Session management

### Session fixation

```python
def login(request):
    session_id = request.cookies.get("session") or generate_session_id()
    sessions[session_id] = user          # Attacker-chosen identifier becomes authenticated
```

An attacker who can set the victim's cookie before login knows the identifier
afterwards. Generate a new session identifier on every authentication state
change (login, privilege elevation, password change) and invalidate the old
one. Framework `use_strict_mode`-style settings reject unknown identifiers but
do not replace regeneration.

### Token generation

```python
session_id = hashlib.md5(str(time.time()).encode()).hexdigest()   # Guessable from login time
session_id = ''.join(random.choice('abcdef') for _ in range(8))    # 6^8 ≈ 1.7M values, non-CSPRNG

session_id = secrets.token_urlsafe(32)   # CSPRNG, 256 bits
```

Session identifiers, reset tokens, API keys and recovery codes come from the
platform's cryptographic generator with entropy sized to the threat: online
guessing against a rate-limited endpoint tolerates less than an offline
comparison against a leaked table.

### Timeouts

A timeout's meaning comes from the consuming expression and the policy. For
nonnegative elapsed time, `elapsed >= 0` expires immediately, while
`if timeout and elapsed > timeout` skips expiry when the timeout is zero. A
negative value in `elapsed > timeout` expires; a separate sentinel branch or a
fixed-width conversion may behave differently.

Distinguish idle timeout, absolute lifetime and renewal. Check units, expiry
boundary and clock assumptions. Process-local elapsed timers need a monotonic
clock; persisted or distributed expiry needs a defined time source and a
clock-skew policy. Bounds and supported sentinels belong to that contract, not
to a universal positive-timeout rule. [Configuration patterns](config-patterns.md)
covers parsing and overrides of these values.

## Tokens and one-time codes

### Lifetime

A verifier returning `True` when `lifetime == 0` accepts a wrong code as well
as an expired one. Checking only `created_at + lifetime > now` proves neither
code equality nor single use. Trace all acceptance conditions together.

For issued challenges, derive expiry from trusted issuance policy. For TOTP,
check the step and clock-skew window; for HOTP, the counter and look-ahead
window. Widening an acceptance window widens the guessing opportunity.

Without rate limiting, an attacker can enumerate all 1,000,000 six-digit
codes. Bind attempts to the account or challenge and inspect distributed
limits, challenge renewal and recovery paths; per-request validation alone
does not limit repeated guesses.

### Single use

Comparing a code with the user's current OTP until another is generated
permits replay. Membership in a reset-token table without expiry or a consumed
state permits indefinite reuse. A separate read followed by `mark_used()`
races: concurrent requests can both observe an unused token.

This Python/SQLite example claims the token with one conditional update. The
table contract is a unique `token_digest`, its bound `account_id`, integer
`expires_at` in Unix seconds and nullable `used_at`. `now` is server-supplied
in the same units, not request data. `token_digest` is derived from a
high-entropy presented token; use a dedicated table or also bind the token's
purpose.

```python
def consume_reset_token(db, token_digest: str, account_id: str, now: int) -> bool:
    cursor = db.execute(
        """UPDATE reset_tokens SET used_at = ?
           WHERE token_digest = ? AND account_id = ?
             AND used_at IS NULL AND expires_at > ?""",
        (now, token_digest, account_id, now),
    )
    return cursor.rowcount == 1
```

Call this inside the same database transaction as the password change;
proceed only on `True`, and report success only after commit. A
password-change failure must roll back the claim. Each concurrent request uses
its own connection; the database's conditional write, not a Python
check-then-mark sequence, ensures a single claim. Treat lock and transaction
errors as failures, not as verification. Other databases need their equivalent
atomic claim tested. For TOTP, atomically record the accepted account and time
step to reject a second use within the accepted window.

### Approval-to-dispatch TOCTOU and uncertain transport state

When a human operator approves an agent-drafted outbound message, payment, or
privileged mutation before execution, a boolean `status = "approved"` on a
mutable draft row is a time-of-check-to-time-of-use (TOCTOU) footgun: an edit or
re-file between approval and transport can ship unapproved content under the old
decision, and automatic retries after a network timeout can duplicate
non-idempotent external actions.

- **Immutable approval snapshot binding**: bind every approval decision to an
  immutable `(payload_sha256, destination, epoch)` snapshot. Editing or
  re-filing the draft must advance `epoch`, invalidating prior approvals. At
  dispatch time, claim execution atomically and verify that the current epoch,
  exact payload SHA-256, and destination match the snapshot, shipping bytes from
  the snapshot rather than re-reading a mutable draft store.
- **No open database transactions across network I/O**: commit the atomic
  `claimed -> dispatching` transition and release database locks before calling
  the external transport so slow or hung network calls cannot wedge concurrent
  state transitions or roll back an in-flight claim record.
- **Sticky `unknown` outcome on transport failure**: if the worker crashes,
  times out, or fails to persist the delivery receipt after `dispatching`,
  transition the claim to a non-expiring `unknown` state that blocks automatic
  retries and duplicate approvals until reconciled against provider evidence (an
  absent local receipt is not proof of non-delivery). Keep internal approval
  hashes, operator IDs, and receipt metadata on verified internal surfaces
  rather than appending them to counterparty-visible payloads.

## Authorization

### Permissions as strings

```python
user.permissions = "read,write"
user.permissions += ",admin"           # Escalation only if an untrusted actor reaches this write

def has_permission(user, required):
    return any(p in user.permissions for p in required.split(","))
# has_permission(user, "admin,readonly") passes when either is present

if "admin" in user.role:               # "readonly_admin_viewer" contains "admin"
    grant_admin_access()
```

Delimited strings and substring tests make the *representation* ambiguous: a
composite requirement may mean all-of or any-of, and a role name can contain
another role's name. Decoding into known members removes that ambiguity. The
executable example below accepts a JSON-array-shaped list, rejects unknown
spellings and non-string items, and returns an immutable set that cannot be
substring-matched or mutated after parsing:

```python
from enum import Enum

class Permission(Enum):
    READ = "read"
    WRITE = "write"
    ADMIN = "admin"

def parse_permissions(raw: object) -> frozenset[Permission]:
    if type(raw) is not list or any(type(item) is not str for item in raw):
        raise TypeError("permissions must be a list of strings")
    return frozenset(Permission(item) for item in raw)
```

`["readonly_admin_viewer"]` raises `ValueError`; `["read", "write"]` yields
exact members; `["admin"]` is a valid representation too. **Parsing does not
authorize the grant.** Granted permissions come from the trusted authorization
store, or the authenticated actor must be allowed to grant every requested
permission to the target. The resulting principal's permission for the
resource and operation is checked at use time. An enum, a type annotation or
an immutable collection is none of those checks.

The same distinction applies to any security-bearing value that arrives as a
string: an SQL fragment, a shell argument, a URL, a role name. Identify the
consumer that interprets the string as syntax or policy; the finding is at
that sink, and the fix is a typed or parameterized interface at that sink.

### Missing checks on some entry points

```python
@require_login
def list_documents(request):
    return Document.objects.all()

def get_document(request, doc_id):                # No login or object check
    return Document.objects.get(id=doc_id)

def delete_document(request, doc_id):             # No login or object check
    Document.objects.get(id=doc_id).delete()
```

Enforce resource and operation authorization on every entry point, through a
shared policy mechanism where that makes coverage auditable. Treat missing
policy on a protected route as deny; explicitly declared public routes are a
separate, reviewable contract. Bulk, export, admin and background-job paths
are the usual gaps.

### Object references

```python
def get_profile(request):
    user_id = request.GET["user_id"]              # Any user's profile on request
    return User.objects.get(id=user_id)
```

Sequential identifiers make enumeration easier; the access-control flaw is
the missing object-level check. Random identifiers do not authorize the
requester to read or modify the object; they only slow discovery.

## Multi-factor authentication

```python
device_token = hashlib.md5(user_agent.encode()).hexdigest()   # Spoofable "remembered device"

if user.preferences.get("mfa_enabled", True):                 # Preference in the same session
    require_mfa()                                             # the attacker already controls
```

MFA enforcement lives in the backend on every path that grants authority,
including API endpoints the frontend does not call. Enrollment, disablement,
device remembering and recovery each require appropriate authority; a
preference the current session can flip is not authority.

Recovery codes are generated from the cryptographic generator, stored hashed,
rate-limited like passwords, and invalidated on use:

```python
recovery_code = str(user.id).zfill(8)    # Derived from a public value

if code in user.recovery_codes:          # Remains valid after acceptance
    login(user)
```

## What to establish for an authentication interface

- Whether an absent stored credential or an absent presented credential can
  satisfy the verifier.
- Whether error text, status, timing and side effects distinguish existing
  from missing accounts on login, registration and reset.
- Whether session identifiers rotate on every authority change and whether
  old identifiers are invalidated server-side.
- Whether tokens, codes and identifiers come from a cryptographic generator
  and are consumed atomically, bound to account and purpose.
- Whether every entry point that touches a protected resource performs the
  object-level check, and whether permission representations are decoded
  into known members before comparison.
- Whether MFA and its recovery paths are enforced server-side with authority
  the requester does not already hold.
- Whether human-in-the-loop approvals bind `(payload_sha256, destination, epoch)`
  at claim/dispatch time, release DB locks before transport, and park transport timeouts in a sticky `unknown` state
  rather than auto-retrying non-idempotent side effects.

---

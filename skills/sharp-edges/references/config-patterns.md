# Configuration Security Patterns

A configuration finding needs a path from a caller-controlled value to a security
consequence. Trace the effective value through parsing, precedence, policy and the
operation that consumes it. A permissive schema is a search lead, not proof that a
protected operation accepts the value.

## Contents

- [Configuration boundaries](#configuration-boundaries)
- [Zero, empty and sentinel semantics](#zero-empty-and-sentinel-semantics)
- [Lifetimes, units and domain-derived bounds](#lifetimes-units-and-domain-derived-bounds)
- [Boolean and wildcard traps](#boolean-and-wildcard-traps)
- [Overrides and interacting settings](#overrides-and-interacting-settings)
- [Environment and secret exposure](#environment-and-secret-exposure)
- [Paths, hostnames and URLs](#paths-hostnames-and-urls)
- [Algorithm and key policy](#algorithm-and-key-policy)
- [Mutable package and MCP server selectors](#mutable-package-and-mcp-server-selectors)

## Configuration boundaries

Identify which fields are administrator policy and which are tenant or request
options. A tenant allowed to tune a timeout may not be allowed to disable
certificate verification. A deployment operator deliberately choosing a public
endpoint is different from an untrusted client turning off authentication.

Follow each relevant entry point: file loader, environment adapter, command-line
parser, constructor, deserializer and runtime reload. Establish where raw input
becomes effective configuration and whether any caller can bypass that boundary.

- Check syntax and representation when decoding each source. Unknown keys or an
  invalid override should not silently select a less restrictive fallback.
- Apply domain policy to the resolved configuration before the protected operation.
  Constructors can enforce stable object invariants; merged settings may need
  checks after precedence resolution. A passive configuration record can be valid
  when every consuming entry point applies the necessary policy.
- Recheck mutable facts at consumption: current authorization, rotated or revoked
  keys, DNS results and filesystem targets are not fixed by constructor validation.
- During reload, publish a consistent configuration only after its required checks
  pass. Decide whether a failure retains an existing valid policy or stops affected
  work; partially applied security settings can create transient bypasses.

Defaults help callers who omit a field. Review explicit overrides through the same
policy path and inspect generated examples, deployment templates and legacy
options. Deprecation warnings should reach the operator without exposing secrets;
warning alone does not contain an accepted unsafe setting.

## Zero, empty and sentinel semantics

These values are probes, not inherently invalid configuration:

```yaml
session_timeout: 0    # Immediate expiry, no expiry, or inherit?
max_attempts: 0       # Deny all attempts, or disable the limiter?
max_retries: -1       # Unlimited retries, default policy, or invalid?
cache_ttl: -1         # No cache, never expire, or invalid?
```

Read the branch that consumes each value. `if timeout and age > timeout` skips
expiry at zero; `age >= timeout` expires immediately at zero when age is
nonnegative. A negative duration in `age > timeout` does not imply infinite
lifetime. A signed-to-unsigned conversion or a separate sentinel branch could
produce a different result.

For a supported sentinel, document its name, wire representation and effects on
every consumer. Distinguish an omitted value from an explicit override where the
contract needs that distinction. A tagged value such as `inherit`, `disabled` or
`duration` can clarify overloaded numbers; a separate enable flag helps only if
its combinations and authority are also defined.

An unlimited connection pool can exhaust resources when untrusted traffic controls
allocation and no effective quota exists. Zero retries may instead be a valid
choice to avoid repeating a non-idempotent action. Report the actual behavior and
external limits, not the sign of the number.

### Empty credentials and missing verification inputs

If an API-key gate compares the request key directly with a configured key, two
empty strings can compare equal when both inputs are missing. Required configured
credentials should be present before serving the protected endpoint; a missing
request credential must fail authentication. Use the appropriate verifier or
comparison for the credential type rather than comparing a password directly to
its stored hash.

A signature verifier that returns success for a missing public key trusts an
unverified message. A missing `requiredRole` that becomes “allow all” is a bypass
when the route requires authorization, but may be intentional on a declared public
route. Keep “public route” distinct from missing protected-route policy, and ensure
an untrusted override cannot turn one into the other.

## Lifetimes, units and domain-derived bounds

Derive accepted durations and counts from the operation, protocol and deployment
policy. Check units at every adapter and consumer: a value named `timeout` can
pass integer validation yet become a thousand-fold longer when milliseconds are
interpreted as seconds. Inspect rounding, conversion overflow, non-finite values
if the parser accepts them, the clock used, and the exact expiry comparison.

For OTPs, distinguish the mechanisms before recommending a range:

- **Issued one-time challenges:** the trusted policy defines expiry from issuance,
  delivery latency and the acceptable attack window. A configured lifetime must
  fit that policy, with any disabled or immediate-expiry mode specified explicitly.
  The numeric limit comes from that contract, not from a generic OTP validator.
- **TOTP:** the time-step size and accepted skew window are separate from an issued
  challenge's TTL. RFC 6238 recommends a 30-second step; accepting more steps
  increases the guess/replay opportunity. Evaluate permitted clock drift and the
  verifier's resynchronization behavior, rather than imposing a 30-second TTL on
  all authentication schemes.
- **HOTP:** the counter and look-ahead window govern acceptance; a wall-clock TTL
  is a separate application policy, not an intrinsic HOTP parameter.

Expiry alone does not make a code single-use or stop guessing. Check rate limits
and atomic consumption of accepted codes; see [single use](auth-patterns.md#single-use)
in the authentication reference. Test a valid code, a wrong code, the exact expiry boundary,
replay, accepted skew and the meaning of supported zero/negative values. A function
that returns success merely because `lifetime == 0` bypasses code verification as
well as expiry.

For sessions, distinguish idle timeout from absolute lifetime and inspect renewal
behavior. For retries and pools, relate limits to idempotency, quotas and resource
budgets. Add lower or upper bounds where the contract requires them; do not invent
both just because the field is numeric. Name the policy source when recommending
a concrete value, and state when that policy has not yet been established.

## Boolean and wildcard traps

A flag such as `verify_ssl`, `check_signature`, `require_auth` or
`enable_csrf_protection` can disable a control if an untrusted source can set it,
or if the ordinary deployment path selects the insecure mode accidentally.
Inspect who can set the flag, its scope and the actual protected operation.

```yaml
verify_ssl: fasle   # Likely a string: reject or silently fall back?
verify_ssl: "false" # Text requires explicit decoding; truthiness is not parsing.
verify_ssl: false   # A boolean with a deliberate policy effect.
```

Different source formats need different decoders: environment values are text,
whereas a configuration parser may already produce booleans. Check the accepted
spelling, type and error behavior in each adapter. Prefer positive names over
`disable_auth: false` or `skip_validation: false` when double negatives make the
operator misread the policy. Renaming alone does not change access control.

Examine special strings at their consumer:

- `allowed_origins: "*"` can be intentional for public non-credentialed resources;
  assess which data becomes browser-readable and how credentials are handled.
  CORS is not server-side authorization.
- `allowed_hosts: "any"` can remove host restrictions used by routing or URL
  generation. Identify that dependency before claiming a bypass.
- `log_level: "none"` can remove required audit events; check whether a separate
  audit sink still records them.
- `password_policy: "disabled"` can remove local password requirements, or belong
  to a deployment that does not use local passwords. Trace the active login path.

## Overrides and interacting settings

Write down the actual source precedence and who controls each layer. Record the
winning source alongside a redacted effective policy so an operator can distinguish
an ignored file setting from an applied environment or command-line override.
Resolve legitimate overrides deterministically; reject contradictory combinations
when the domain has no coherent meaning for them.

Examples to exercise:

| Settings | Consumer behavior to establish |
|---|---|
| File `verify_ssl: true`, environment `VERIFY_SSL=false`, CLI `--no-verify-ssl` | Which parser and source wins? Can a less trusted caller supply the winner? |
| `require_authentication: true`, `allow_anonymous_access: true` | Same routes or disjoint scopes? Does one silently disable the other? |
| `session_cookie_secure: true`, `force_http: true` | Is the browser-facing connection HTTP, or does TLS terminate at a trusted proxy? Are sessions unavailable or insecurely downgraded? |
| `encryption_key` present, `encryption_disabled: true` | Is the key intentionally unused, or is the operator's intended encryption bypassed? |
| Auth-exempt health path `/` with prefix matching | Does every application route become exempt? |

Also test an invalid high-priority value, a misspelled key, an explicit empty value,
and a reload that changes two related fields. Avoid validating only the default or
one source while a later override escapes the check.

## Environment and secret exposure

Environment variables avoid putting secrets in source, but are not a secret store
with independent access controls. On Linux with procps, ordinary `ps aux` shows
command arguments, not the process environment. Options such as `ps eww` can
request environment output; access to another process's environment (including
`/proc/<pid>/environ`) depends on OS permissions and process isolation. A secret
passed as a command-line argument has a different exposure path.

Check child-process inheritance, diagnostic/error dumps, crash reporting, debug
logging and container/orchestrator inspection accessible to operators. Pass only
needed variables to children and redact secret fields rather than logging the
whole configuration. Choose environment injection, permission-restricted files or
a secret manager according to the deployment's access and rotation model.

For an override attack, name how the adversary obtains influence over the process
environment. A tenant-controlled job specification passed wholesale to a privileged
worker can cross a trust boundary; an administrator setting `DEBUG=true` is not
itself an attacker capability. Strict boolean parsing would not prevent an
otherwise valid but unauthorized override that enables sensitive debug output.

## Paths, hostnames and URLs

For each configurable path, identify who controls it and whether the consumer
reads, writes, includes executable content or follows symlinks. An untrusted
`log_file: "../../../etc/passwd"` matters only if the process can write the target;
`config_include: "/etc/shadow"` or `certificate_file: "/proc/self/environ"` can
expose data through reads, parser errors or logging if those files are accessible.

Where callers are restricted to a directory, enforce containment with path-aware
operations, not a string-prefix test. Resolve the appropriate base and account
for symlink changes between validation and open. Use descriptor-relative or
no-follow operations where the platform and threat model require them. A path
legitimately controlled by the deployer need not obey an invented upload-directory
restriction.

A hostname such as `localhost; rm -rf /` is a command-injection lead if it enters a
shell command; a resolver rejecting it is not shell execution. Likewise, a
hostname containing `../` becomes a traversal issue only if reused as a filesystem
path. Separate data from command syntax at the sink instead of treating a hostname
regex as the injection defense.

A syntactically valid URL can still target a forbidden service. For server-side
callbacks, check allowed schemes, destinations, resolved addresses and redirects
under the actual SSRF policy. For a browser navigation URL, a `javascript:` scheme
has a different consequence. Format checks at object creation cannot establish
the destination reached after DNS changes or redirects; enforce the necessary
policy at the network or navigation boundary.

## Algorithm and key policy

A constructor that accepts arbitrary `hashAlgo` or `cipher` strings is worth
tracing to its operation. Readonly properties stop ordinary reassignment, not bad
initial values. A trusted policy can restrict an operation to compatible algorithms
and key types at a factory, constructor or verifier; check alternate entry points
and per-call overrides too.

Keep the policy tied to the use: CRC32 is not an authentication mechanism; SHA-256
alone is not a password hash. A general-purpose hash utility and a password-storage
wrapper have different obligations. For JWTs, key identifiers and algorithm fields
from the token must stay within trusted verification policy. For encryption,
accepted cipher names alone do not enforce nonce uniqueness or authentication.
[Cryptographic API footguns](crypto-apis.md) covers these checks.

## Mutable package and MCP server selectors

Workspace tool and MCP configurations (`.mcp.json`, `.cursor/mcp.json`,
`.vscode/mcp.json`, plugin manifests, CI runner wrappers) often invoke external
packages at runtime via `npx`, `npm exec`, `bunx`, `pnpm dlx`, `uvx`, `pipx run`
or `docker run`. A mutable selector lets later executions resolve to unreviewed
upstream code without a configuration diff.

Review these files **statically as data**: never start or execute discovered MCP
server commands, and never run package installs to inspect what a selector
resolves to. Isolate every package or image reference from runner flags (such as
`npx --package <pkg>`, `uvx --from <spec>`, `pipx run --spec <spec>`, and flags
preceding the `docker run` image) and classify mutability as a reproducibility
and drift signal rather than a standalone proof of compromise:

| Direct selector | Drift tier | Meaning |
|---|---|---|
| `pkg@1.2.3`, `pkg==1.2.3`, `uvx pkg@1.2.3`, `image@sha256:<digest>` | `SAFE` (direct pin) | Direct version or image digest is fixed; transitive reproducibility still depends on lockfiles or provenance. |
| `pkg@^1.2.0`, `pkg@~1.2.0`, `pkg>=1.2,<2`, `pkg==1.*` | `MEDIUM` | Resolution can drift across versions permitted by the range. |
| Bare `pkg` / `@scope/pkg`, `pkg@latest` or any dist-tag (`@beta`, `@next`), Docker tag without `@sha256:` | `HIGH` | Moving tags or unpinned names silently resolve to new code after review. |
| Local binary/script path (`~/.local/bin/...`), VCS/URL/editable spec, or ambiguous wrapper | `REVIEW` | Version-selector rules do not establish update or integrity behavior; inspect source ownership manually without treating local paths as automatic vulnerabilities. |

Recommend pinning to an exact version or `@sha256:` digest that the team has
actually reviewed—do not blindly substitute whatever registry version happens to
be latest at review time.

## Sources

- [OWASP Input Validation Cheat Sheet](https://cheatsheetseries.owasp.org/cheatsheets/Input_Validation_Cheat_Sheet.html): syntactic and semantic validation tied to expected application inputs.
- [RFC 6238, §§5–6](https://www.rfc-editor.org/rfc/rfc6238): TOTP step, replay rejection and clock-drift window.

---

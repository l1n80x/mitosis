---
name: sharp-edges
description: >-
  Audits APIs, configuration schemas, CLI flags, and auth/crypto wrappers for
  misuse-prone defaults and silent footguns. Use when designing or reviewing
  public interfaces, config options, or security primitives so callers fail
  closed instead of misconfiguring them. NOT for general PR bug review
  (mitosis:code-review) or exploit patch runs (mitosis:patch-validation).
argument-hint: "[<path | api | config>]"
license: CC-BY-SA-4.0
---

# Sharp edges

Secure usage should be the path of least resistance. Trace a plausible caller
mistake from an accepted input or documented example to the protected operation
and its security consequence. Examine both high-level interfaces and lower-level
primitives: flexibility can be necessary, while ownership of keys, policy and
failure handling still needs to be clear.

## Review surface and references

Map the public choice points and their callers: authentication, authorization,
cryptography, sessions, input validation, configuration files, environment
variables and constructor parameters. Load the references for the surface under
review before drawing conclusions from a pattern:

- **Configuration, defaults, overrides, lifetimes and resource limits:**
  [configuration patterns](references/config-patterns.md). Follow raw values through
  parsing, precedence, policy validation and consumption; this reference owns the
  detailed configuration checks.
- **Algorithms, key types, nonces, comparison and decryption errors:**
  [crypto APIs](references/crypto-apis.md).
- **Passwords, tokens, session transitions, permissions and MFA:**
  [authentication and sessions](references/auth-patterns.md).
- **Historical API-design failures:** [case studies](references/case-studies.md)
  (OpenSSL, GMP and others). Check whether the reviewed interface has the same
  preconditions rather than transferring the case's severity by analogy.

For language-specific behavior beyond crypto, start at the
[language and topic index](references/language-specific.md), which links each
runtime fact and cross-language topic to its canonical section in
[C/C++](references/lang-c.md), [Go](references/lang-go.md),
[Rust](references/lang-rust.md), [Swift](references/lang-swift.md),
[Java](references/lang-java.md), [Kotlin](references/lang-kotlin.md),
[C#](references/lang-csharp.md), [PHP](references/lang-php.md),
[JavaScript/TypeScript](references/lang-javascript.md),
[Python](references/lang-python.md) or [Ruby](references/lang-ruby.md). Check the
actual runtime and library version when behavior is version-dependent; the
references name the version boundaries that change the answer.

## Misuse patterns

Five recurring shapes, each with its consumer-side test, are in
[misuse patterns](references/misusePatterns.md): algorithm and mode selection
chosen by an untrusted party; defaults and configuration cliffs (sentinels,
units, prefix matching, silently ignored keys); primitive versus semantic
parameters (same-typed key/nonce/ciphertext, manual MAC comparison); silent
failure and ambiguous success (ignored boolean, swallowed exception, parse
failure selecting a weaker policy); stringly-typed security (delimited
permissions, substring role checks, concatenated syntax). The executable
permission parser and the boundary between parsing and granting live in
[permissions as strings](references/auth-patterns.md#permissions-as-strings).

## Analysis method

1. **Trace the boundary.** Identify the caller, who controls each choice, and the
   operation protected by it. Distinguish deployer configuration authority from
   tenant-supplied options and attacker-controlled request data.
2. **Exercise plausible mistakes.** Consider the developer who copies the first
   example, the developer who misunderstands key types or failure handling, and
   an attacker who can influence a specific input or override. Probe defaults,
   supported empty/error cases, relevant sentinels, unit conversions and swapped
   same-type parameters. Do not invent nullability outside the interface contract.
3. **Validate the consequence.** Trace accepted misuse through the actual consumer
   and caller protections. Record a minimal reproducer or source-level path,
   preconditions, documentation and verification status. Use supplied evidence or
   authorized checks; a review does not authorize live exploitation or configuration
   changes.
4. **Improve the interface.** Prefer a safe ordinary example, meaningful types,
   explicit policy ownership and errors that prevent the protected action from
   continuing. Check whether constraints can be enforced at the relevant boundary,
   whether lower-level callers can meet their obligations, and how migration
   preserves required compatibility.

Report each finding with the affected API/configuration, plausible misuse,
accepted input, downstream security consequence, existing protections and a
fitting repair. Separate demonstrated vulnerabilities from design advice and
state unavailable checks.

## Severity

Assess impact and exploitability separately from ease of misuse. Unsafe defaults
and copy-paste examples increase exposure; an unusual value alone does not set
severity.

| Severity | Supported consequence |
|----------|-----------------------|
| Critical | Readily exploitable authentication bypass, remote code execution or broad credential/data compromise |
| High | Serious security impact under specific plausible deployment or caller conditions |
| Medium | Limited impact or substantial exploitation prerequisites |
| Low | Narrow impact; usability improvements without a demonstrated security consequence remain design advice |

---

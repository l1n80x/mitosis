# JavaScript / TypeScript Sharp Edges

JavaScript's coercion rules and prototype model turn ordinary data handling
into authorization bugs; TypeScript adds a type layer that disappears at
runtime. Behavior below is per ECMAScript and verified in Node; engine notes
name the version where relevant.

## Loose equality

```javascript
"0" == false       // true
"" == false        // true
"" == 0            // true
[] == false        // true
[] == ![]          // true: both sides coerce to 0
null == undefined  // true
0 == ""            // true
```

`==` applies numeric and string coercion in ways that let an unexpected type
satisfy a check. `if (role == "admin")` is safe against `0`, but `if (count ==
"")` and `if (flag == false)` accept values the author did not intend. Use
`===` for every comparison that gates behavior.

## Prototype pollution

```javascript
function merge(target, source) {
    for (const key in source) target[key] = source[key];
}
const user = {};
merge(user, JSON.parse('{"__proto__": {"isAdmin": true}}'));
user.isAdmin;                 // true: user's prototype was replaced through the __proto__ setter
const untouched = {};
untouched.isAdmin;            // undefined: Object.prototype itself is unchanged in this shallow case

Object.assign({}, JSON.parse('{"__proto__": {"isAdmin": true}}')).isAdmin;  // true, same mechanism
```

Assigning an object to the `__proto__` key of an ordinary object invokes the
`Object.prototype.__proto__` setter and swaps that object's prototype. A
recursive merge or a path setter (`set(obj, "constructor.prototype.isAdmin",
true)`) that walks into an existing object's `constructor.prototype` reaches
`Object.prototype` and affects every object in the realm. `JSON.parse` alone
does not pollute; it produces an own property named `__proto__`, and the
pollution happens at the copy.

**Fix:** skip `__proto__`, `constructor` and `prototype` at every level of a
merge; use `Object.create(null)` or `Map` for dictionaries keyed by untrusted
strings; freeze `Object.prototype` in hardened runtimes. Authorization must not
read role flags from an object that untrusted data could have shaped.

## Regular expression denial of service

```javascript
/^(a+)+$/.test("a".repeat(30) + "!");   // Exponential backtracking blocks the event loop
// Nested quantifiers (a+)+, (a*)*; overlapping alternatives (a|aa)+; adjacent greedy wildcards .*.*
```

A single slow regex on a request path stalls every concurrent request because
the runtime is single-threaded. Node has no regex timeout. Rewrite patterns to
avoid ambiguity, bound input length before matching, or use a linear-time
engine (`re2`) for attacker-controlled input.

## parseInt

```javascript
parseInt("08")        // 8 since ES5: no octal inference
parseInt("0x10")      // 16: hex prefix is recognized with no radix
parseInt("10", 0)     // 10: radix 0 is treated as unspecified
parseInt("10", 1)     // NaN: radix outside 2..36
parseInt("123abc")    // 123: parses the leading digits
parseInt("1e3")       // 1
Number("1e3")         // 1000
```

`parseInt` accepts trailing garbage and stops silently; `Number` rejects it
with `NaN`. For validation use `Number` or a regex then `Number.isInteger`;
pass the radix to `parseInt` to make the hex-prefix behavior explicit.

## this binding

```javascript
const obj = { value: 42, getValue() { return this.value; } };
obj.getValue();                // 42
const fn = obj.getValue; fn(); // Strict mode / ES modules: TypeError (this is undefined)
                               // Sloppy scripts: this is globalThis, so globalThis.value
setTimeout(obj.getValue, 0);   // this is not obj
```

A method passed as a callback loses its receiver. In strict code the failure
is a `TypeError`, which a broad catch can convert into "no decision"; in
sloppy scripts the lookup silently reads a global of the same name, so a
permission check that expected `this.user` reads whatever `globalThis.user`
holds. Use arrow functions or `.bind`.

## Mutating array methods

```javascript
arr.sort(); arr.reverse(); arr.splice(); arr.push(); arr.fill();  // In place
arr.slice(); arr.concat(); arr.map(); arr.filter();               // New array
[1, 10, 2].sort()                 // [1, 10, 2]: string comparison
[1, 10, 2].sort((a, b) => a - b)  // [1, 2, 10]
```

Sorting a shared array in place inside a request mutates state other callers
see; the default comparator sorts numbers as strings, so a "largest value"
check picks the wrong element.

## Operator coercion

```javascript
"5" + 3    // "53"
"5" - 3    // 2
"10" > "9" // false: string comparison
"10" > 9   // true
```

A limit check with a string from a query parameter compares lexically and
passes values it should reject. Convert and validate before comparing.

## Dynamic code

```javascript
eval(userInput);
new Function(userInput)();
setTimeout(userInput, 1000);        // Browsers evaluate a string argument; Node throws ERR_INVALID_ARG_TYPE
eval("`" + userTemplate + "`");     // ${...} inside the template executes
```

Every form is code execution with the process's privileges. The string form
of `setTimeout`/`setInterval` is a browser sink only; Node's timers accept a
function and reject a string. Template engines that compile untrusted
templates to functions (`_.template`, Handlebars without `noEscape` controls,
Pug with unsafe options) are the same sink.

## Property access with untrusted keys

```javascript
const account = { admin: false };
account[key] = value;   // key = "admin": privilege field overwritten (not prototype pollution)

"toString" in {}                     // true: inherited
Object.hasOwn({}, "toString")        // false
```

Writing an attacker-chosen property name onto a state object overwrites
whatever field that name denotes. Reading with `in` or a truthiness check on
`obj[key]` finds inherited members such as `constructor` and `toString`. Use
`Object.hasOwn` (ES2022) and allowlist the keys that may be written.

## Async

```javascript
async function risky() { throw new Error("oops"); }
risky();  // Unhandled rejection: Node 15+ terminates the process by default

async function handler() {
    validateInput();          // Missing await: validation still pending
    doSensitiveOperation();   // Runs regardless of the validation result
}
```

A missing `await` before a validation or authorization call is a bypass, not
merely a race. Enable `@typescript-eslint/no-floating-promises` or an
equivalent lint.

## JSON numbers

```javascript
JSON.parse('{"id": 9007199254740993}').id   // 9007199254740992
```

Integers above 2^53 lose precision in `JSON.parse`; identifiers and monetary
amounts from systems using 64-bit integers must be transmitted as strings or
parsed with a `BigInt`-aware reviver.

## TypeScript

```typescript
const user = userData as Admin;   // No runtime check
function process(data: any) { data.whatever(); }
console.log(name!.toUpperCase());  // Crash when null
function isAdmin(u: User): u is Admin { return true; }  // The guard is trusted, not verified
```

Types are erased; `as`, `any`, `!` and user-defined type guards are assertions
to the compiler, not validation. Data that crosses a trust boundary (request
bodies, storage, messages) needs a runtime schema check (`zod`, `io-ts`,
JSON Schema) before its static type means anything.

## SSR, RSC and client-bundle trust boundaries

```tsx
// Bundled into browser assets on every build:
const secret = process.env.NEXT_PUBLIC_STRIPE_SECRET_KEY; // Also VITE_*, REACT_APP_*, EXPO_PUBLIC_*, Nuxt runtimeConfig.public

// Server Component serializing a full ORM row across a "use client" boundary:
<UserCard user={await db.user.findUnique({ where: { id } })} /> // Leaks passwordHash, tokens in RSC flight payload

// Publicly callable HTTP endpoint unless authenticated and schema-validated inside:
"use server";
export async function updateRole(userId: string, role: string) {
    await db.user.update({ where: { id: userId }, data: { role } });
}
```

Framework prefixes (`NEXT_PUBLIC_*`, `VITE_*`, `REACT_APP_*`, `EXPO_PUBLIC_*`)
and Nuxt `runtimeConfig.public` / `app.config` inline values into client bundles
or SSR payloads. React Server Components serialize every prop passed across a
`"use client"` boundary into the browser-visible flight stream, so passing raw
database records exposes hidden columns even when the client component never
renders them. Functions marked `"use server"` compile to reachable HTTP POST
endpoints: verify caller authentication, object-level authorization and runtime
input schemas inside every action rather than trusting client UI gating. Also
scrutinize `dangerouslySetInnerHTML`, `v-html`, `{@html ...}` and user-supplied
`href` / `src` attributes (`javascript:` URLs) that bypass framework auto-escaping.

## Unicode normalization and grapheme clusters

```javascript
"é" === "é"                                    // false: precomposed NFC vs decomposed NFD
"é".normalize("NFC") === "é".normalize("NFC")  // true

const cluster = "\u{1F468}\u200D\u{1F469}\u200D\u{1F467}";
cluster.slice(0, 2);                                      // "\u{1F468}": UTF-16 code-unit slice splits the ZWJ sequence
Array.from(new Intl.Segmenter("en", { granularity: "grapheme" }).segment(cluster), s => s.segment)[0];

"é".match(/\w+/u);                                  // ["e"]: \w stays ASCII-only even with the u flag; drops combining marks (\p{M})
```

JavaScript strings index UTF-16 code units: `.length`, `.slice()` and
`substring()` split surrogate pairs, Indic conjuncts and ZWJ sequences,
corrupting stored text or display truncation; segment user-perceived characters
with `Intl.Segmenter(..., { granularity: "grapheme" })`. Normalize external text
with `.normalize("NFC")` before uniqueness checks, lookups or hash comparisons
so visually identical NFC/NFD inputs cannot bypass deduplication or allowlists.
When stripping invisible characters (such as `U+200B` ZWSP), preserve `U+200C`
(ZWNJ) and `U+200D` (ZWJ) where scripts or emoji require them, and use Unicode
property escapes (`/[\p{L}\p{M}\p{N}_]+/gu`) instead of ASCII `\w` on
multilingual text.

## Detection leads

| Pattern | Check |
|---------|-------|
| `==` / `!=` in a condition that gates behavior | Coercion accepts unintended types |
| Recursive merge, `Object.assign`, path setters on untrusted objects | Prototype pollution |
| `obj[untrustedKey] = value` on state objects | Privilege field overwrite |
| Nested quantifiers or overlapping alternatives on request input | ReDoS |
| `parseInt(x)` used as validation | Trailing garbage accepted |
| `eval`, `Function`, string `setTimeout`, template compilation of user input | Code execution |
| `.sort()` on numbers, in-place methods on shared arrays | Wrong order; shared mutation |
| Async validation call without `await` | Bypass |
| `as Type`, `any`, `!`, custom type guards at trust boundaries | Unvalidated data |
| `JSON.parse` of 64-bit identifiers | Precision loss |
| `NEXT_PUBLIC_*` / `VITE_*` / `runtimeConfig.public` secrets; raw DB entities passed to `"use client"`; unvalidated `"use server"` actions; `dangerouslySetInnerHTML` / `v-html` / `javascript:` `href` | Client-bundle secret exposure; RSC payload leak; unauthenticated endpoint; XSS |
| `.slice()` on user text, unnormalized lookup keys, `/\w/` on non-ASCII scripts, stripping `ZWJ`/`ZWNJ` | Broken grapheme clusters; NFC/NFD mismatch; truncated combining marks |

---

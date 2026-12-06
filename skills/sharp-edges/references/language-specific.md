# Language Sharp Edges Index

Each `lang-*.md` reference is the canonical description of a language's
footguns. This index answers two questions: which reference to open for a
language, and where the same class of problem is documented across languages
so a finding in one codebase can be checked against its neighbors. Headings
link directly to the canonical section; nothing here restates the content.

## By language

| Language | Reference | Runtime facts that change the answer |
|----------|-----------|--------------------------------------|
| C / C++ | [lang-c.md](lang-c.md) | Compiler optimization level, availability of `explicit_bzero`/`memset_s` |
| Go | [lang-go.md](lang-go.md) | `go` directive in `go.mod` (loop variable semantics at 1.22; `encoding/json/v2` strict decoding at 1.27) |
| Rust | [lang-rust.md](lang-rust.md) | Build profile `overflow-checks`; Rust 1.81 FFI panic abort |
| Swift | [lang-swift.md](lang-swift.md) | Swift 5.7 existentials, Swift 6 strict concurrency, `-Ounchecked` |
| Java | [lang-java.md](lang-java.md) | JDK 9+ `ObjectInputFilter`, JDK 16+ strong encapsulation |
| Kotlin | [lang-kotlin.md](lang-kotlin.md) | Nullability annotations present on the Java dependency |
| C# | [lang-csharp.md](lang-csharp.md) | `<Nullable>` setting; .NET 9 `BinaryFormatter` removal |
| PHP | [lang-php.md](lang-php.md) | PHP 7 vs 8 comparison and `TypeError` rules; PHP 7.1 numeric strings |
| JavaScript / TypeScript | [lang-javascript.md](lang-javascript.md) | Node version for unhandled-rejection behavior |
| Python | [lang-python.md](lang-python.md) | PyYAML 6 `Loader` requirement; CPython small-integer cache |
| Ruby | [lang-ruby.md](lang-ruby.md) | Psych 3 vs 4 `YAML.load`; Ruby 3.3 `Kernel#open` pipe deprecation |

## By topic

### Integer arithmetic

| Language | Behavior | Section |
|----------|----------|---------|
| C / C++ | Signed overflow is UB; unsigned wraps | [Signed integer overflow](lang-c.md#signed-integer-overflow-is-undefined-behavior) |
| Go | Wraps silently, no checked mode | [Silent integer overflow](lang-go.md#silent-integer-overflow) |
| Rust | Panics in debug, wraps in release | [Overflow depends on build profile](lang-rust.md#integer-overflow-depends-on-the-build-profile) |
| Swift | Traps in both profiles; `&+` wraps | [Integer overflow traps](lang-swift.md#integer-overflow-traps) |
| PHP | Numeric-string casts and loose comparison | [Numeric strings and floats](lang-php.md#numeric-strings-and-floats) |
| JavaScript | `parseInt` accepts trailing garbage; JSON loses precision above 2^53 | [parseInt](lang-javascript.md#parseint), [JSON numbers](lang-javascript.md#json-numbers) |
| Java, Python | Floating point for money | [Floating point](lang-java.md#floating-point-for-money), [Numeric precision](lang-python.md#numeric-precision) |

### Equality, identity and comparison

| Language | Behavior | Section |
|----------|----------|---------|
| Java | `==` compares references; boxed cache to 127 | [Reference equality](lang-java.md#reference-equality) |
| Python | `is` compares identity; literals may or may not be shared | [Identity versus equality](lang-python.md#identity-versus-equality) |
| PHP | `==` coerces numeric strings; `0e...` hashes compare equal | [Loose comparison](lang-php.md#loose-comparison), [Object comparison](lang-php.md#object-comparison) |
| JavaScript | `==` coercion table; NFC/NFD string inequality, UTF-16 grapheme slicing (`Intl.Segmenter`) & ASCII `\w` | [Loose equality](lang-javascript.md#loose-equality), [Unicode normalization and grapheme clusters](lang-javascript.md#unicode-normalization-and-grapheme-clusters) |
| C# | Culture-sensitive string comparison by default | [Culture-sensitive string operations](lang-csharp.md#culture-sensitive-string-operations) |
| Ruby | `==` / `eql?` / `equal?`; hash lookup uses `eql?` | [Equality methods](lang-ruby.md#equality-methods) |
| Go | Interface holding a typed nil is not `nil` | [Interface nil confusion](lang-go.md#interface-nil-confusion) |

### Null, absence and forced access

| Language | Behavior | Section |
|----------|----------|---------|
| Kotlin | Platform types from Java; `!!`; `lateinit` | [Platform types](lang-kotlin.md#platform-types-at-the-java-boundary), [Not-null assertion](lang-kotlin.md#not-null-assertion), [lateinit](lang-kotlin.md#lateinit) |
| Swift | `!`, `try!`, `as!`, implicitly unwrapped optionals | [Force unwrapping](lang-swift.md#force-unwrapping), [try! and try?](lang-swift.md#try-and-try), [Forced casts](lang-swift.md#forced-casts) |
| C# | Nullable reference types are compile-time only; `default(T)` | [Nullable reference types](lang-csharp.md#nullable-reference-types-are-compile-time-only), [Default struct values](lang-csharp.md#default-struct-values) |
| Java | Unboxing null; `Optional.of(null)` | [Null handling](lang-java.md#null-handling) |
| Rust | `unwrap`/`expect` reachable from input | [unwrap and expect](lang-rust.md#unwrap-and-expect) |
| TypeScript | `as`, `any`, `!` and type guards are erased | [TypeScript](lang-javascript.md#typescript) |

### Deserialization and dynamic code

| Language | Sink | Section |
|----------|------|---------|
| Python | `pickle`, `yaml.load`, `eval`/`exec`, dynamic import, `shell=True` | [Code execution sinks](lang-python.md#code-execution-sinks) |
| Java | `ObjectInputStream`; XML external entities | [Native serialization](lang-java.md#native-serialization), [XML external entities](lang-java.md#xml-external-entities) |
| C# | `BinaryFormatter` and type-carrying serializers | [BinaryFormatter](lang-csharp.md#binaryformatter-and-type-carrying-serializers) |
| PHP | `unserialize`, `include` with wrappers, `preg_replace` `/e` | [unserialize](lang-php.md#unserialize), [include with request data](lang-php.md#include-with-request-data), [preg_replace](lang-php.md#preg_replace-with-the-e-modifier-and-untrusted-patterns) |
| Ruby | `YAML.load` on Psych 3, `send`/`constantize`, ERB, `Kernel#open` pipes | [YAML loading](lang-ruby.md#yaml-loading), [Dynamic dispatch](lang-ruby.md#dynamic-dispatch-and-constant-lookup), [ERB templates](lang-ruby.md#erb-templates), [Kernel#open](lang-ruby.md#kernelopen-and-pipe-strings) |
| JavaScript | `eval`, `Function`, string `setTimeout`, template compilation | [Dynamic code](lang-javascript.md#dynamic-code) |
| Swift | Selectors from strings | [Objective-C interop](lang-swift.md#objective-c-interop) |
| Java | Reflection driven by request data | [Reflection](lang-java.md#reflection) |

### Injection through string assembly

| Language | Sink | Section |
|----------|------|---------|
| C / C++ | Non-literal format strings | [Format strings](lang-c.md#format-strings) |
| PHP | Shell commands; variable variables and `extract` | [Shell commands](lang-php.md#shell-commands), [Variable variables and extract](lang-php.md#variable-variables-and-extract) |
| Ruby | SQL fragments in `where`/`order`; shell strings; regex anchors | [SQL injection](lang-ruby.md#sql-injection), [Command injection](lang-ruby.md#command-injection), [Regular expressions](lang-ruby.md#regular-expressions) |
| Python | `str.format` with an untrusted template | [str.format](lang-python.md#strformat-with-an-untrusted-template) |
| JavaScript | Regex denial of service | [ReDoS](lang-javascript.md#regular-expression-denial-of-service) |
| Java | Regex arguments to `split`/`replaceAll` | [String operations](lang-java.md#string-operations) |

### Object shape and privilege fields

| Language | Behavior | Section |
|----------|----------|---------|
| JavaScript | Prototype pollution; untrusted keys on state objects; SSR/RSC prop serialization and `"use server"` endpoints | [Prototype pollution](lang-javascript.md#prototype-pollution), [Property access with untrusted keys](lang-javascript.md#property-access-with-untrusted-keys), [SSR, RSC and client-bundle trust boundaries](lang-javascript.md#ssr-rsc-and-client-bundle-trust-boundaries) |
| Go | Case-insensitive and duplicate JSON keys | [JSON decoding](lang-go.md#json-decoding) |
| Ruby | Mass assignment | [Mass assignment](lang-ruby.md#mass-assignment) |
| PHP | Array key coercion | [Array key coercion](lang-php.md#array-key-coercion) |
| Kotlin | Shallow `data class` copy shares mutable members | [Data class copy](lang-kotlin.md#data-class-copy-is-shallow) |

### Shared mutable state and defaults

| Language | Behavior | Section |
|----------|----------|---------|
| Python | Mutable default arguments; class attributes | [Mutable default arguments](lang-python.md#mutable-default-arguments), [Class attributes](lang-python.md#class-attributes-shared-across-instances) |
| Ruby | Defaults are re-evaluated per call (contrast with Python) | [Default arguments](lang-ruby.md#default-arguments-are-re-evaluated) |
| Go | Slice aliasing | [Slice aliasing](lang-go.md#slice-aliasing) |
| JavaScript | In-place array methods | [Mutating array methods](lang-javascript.md#mutating-array-methods) |
| Kotlin | Lazy sequences and lazy delegation | [Sequences are lazy](lang-kotlin.md#sequences-are-lazy), [Lazy delegation modes](lang-kotlin.md#lazy-delegation-modes) |
| C# | LINQ deferred execution | [LINQ deferred execution](lang-csharp.md#linq-deferred-execution) |

### Closures and loop variables

| Language | Behavior | Section |
|----------|----------|---------|
| Python | Late binding | [Late-binding closures](lang-python.md#late-binding-closures) |
| Go | Shared loop variable in modules below `go 1.22` | [Loop variable capture](lang-go.md#loop-variable-capture-modules-below-go-122) |
| JavaScript | `this` lost when a method is passed as a callback | [this binding](lang-javascript.md#this-binding) |
| Kotlin | Scope-function receivers | [Scope function receivers](lang-kotlin.md#scope-function-receivers) |

### Error paths that continue

| Language | Behavior | Section |
|----------|----------|---------|
| Java | Catch-and-log after a security check | [Exception paths that continue](lang-java.md#exception-paths-that-continue) |
| Python | Broad `except` around a check | [Exception handling](lang-python.md#exception-handling) |
| Swift | `try?` and empty `catch` | [try! and try?](lang-swift.md#try-and-try), [Codable](lang-swift.md#codable) |
| Go | Discarded and shadowed errors | [Error handling](lang-go.md#error-handling) |
| Kotlin | Swallowed `CancellationException` | [Coroutine cancellation](lang-kotlin.md#coroutine-cancellation) |
| C# | `async void`, missing `await` | [Async pitfalls](lang-csharp.md#async-pitfalls) |
| JavaScript | Missing `await` before validation | [Async](lang-javascript.md#async) |

### Memory, resources and lifetime

| Language | Behavior | Section |
|----------|----------|---------|
| C / C++ | Buffers, secret clearing, uninitialized memory, use-after-free, TOCTOU | [Buffer handling](lang-c.md#buffer-handling), [Clearing secrets](lang-c.md#clearing-secrets), [Uninitialized memory](lang-c.md#uninitialized-memory), [Use-after-free](lang-c.md#use-after-free-and-double-free), [TOCTOU](lang-c.md#time-of-check-to-time-of-use) |
| Rust | `unsafe` invariants, `mem::forget`, FFI panics, `Send`/`Sync` | [unsafe blocks](lang-rust.md#unsafe-blocks), [mem::forget](lang-rust.md#memforget-and-leaked-guards), [Panics across FFI](lang-rust.md#panics-across-the-ffi-boundary), [Send/Sync](lang-rust.md#unsound-sendsync) |
| Go | `defer` in loops; goroutine leaks; concurrent maps | [Defer inside loops](lang-go.md#defer-inside-loops), [Goroutine leaks](lang-go.md#goroutine-leaks-on-timeout), [Concurrent map access](lang-go.md#concurrent-map-access) |
| Java | Try-with-resources; shared `SimpleDateFormat`/`HashMap` | [Resource handling](lang-java.md#resource-handling), [Shared mutable objects](lang-java.md#shared-mutable-objects-across-threads) |
| C# | `IDisposable`, lock targets, finalizers, event leaks | [Undisposed resources](lang-csharp.md#undisposed-resources), [Lock targets](lang-csharp.md#lock-targets), [Finalizers](lang-csharp.md#finalizers), [Event handler leaks](lang-csharp.md#event-handler-leaks) |
| Swift | Reference cycles; collections under concurrency; unsafe pointers | [Reference cycles](lang-swift.md#reference-cycles), [Collections under concurrency](lang-swift.md#collections-under-concurrency), [Unsafe pointers](lang-swift.md#uninitialized-memory-through-unsafe-pointers) |
| Ruby | Compound operations under the GVL | [Thread safety](lang-ruby.md#thread-safety) |

### Sessions and filesystem paths

| Language | Behavior | Section |
|----------|----------|---------|
| PHP | Session fixation | [Session fixation](lang-php.md#session-fixation) |
| Ruby | Path traversal with a canonicalized boundary check | [Path traversal](lang-ruby.md#path-traversal) |
| C / C++ | Check-then-open races | [TOCTOU](lang-c.md#time-of-check-to-time-of-use) |

## Using the index during a review

Open the language reference for the code under review, then use the topic
tables to check whether the same class of mistake exists in the other
languages of a polyglot service (a Go API and a TypeScript front end that both
decode the same JSON, for example). Confirm the runtime facts listed in the
first table before reporting a version-dependent behavior; the section text
states which versions changed it.

---

# Swift Sharp Edges

Swift traps rather than corrupts memory, so most edges are input-reachable
crashes, bridging surprises and Objective-C interop that steps outside the
type system. Version notes name the Swift release that changed behavior.

## Force unwrapping

```swift
let url = URL(string: userInput)!             // Traps when the input is not a URL
let data = try! JSONDecoder().decode(T.self, from: body)
var name: String!                             // Implicitly unwrapped: traps on nil access
@IBOutlet weak var label: UILabel!            // nil before the view loads
```

A trap on request- or file-derived data is a crash reachable by input; in a
server process that is a denial of service. Use `if let`, `guard let` or `??`
and decide what the failure means:

```swift
guard let url = URL(string: userInput) else { return .badRequest }
```

## try! and try?

```swift
let data = try! Data(contentsOf: url)   // Traps on any error
let data = try? Data(contentsOf: url)   // nil: the reason is gone
do { try verifySignature() } catch { }  // Verification failure ignored
```

`try?` collapses every error to `nil`, so "file missing" and "permission
denied" and "signature invalid" become the same absent value. An empty catch
around a security check continues as if it passed. Match the errors that
matter and propagate the rest.

## Forced casts

```swift
let user = object as! User                 // Traps on mismatch
let cell = dequeueReusableCell(...) as! CustomCell

guard let user = object as? User else { return }
```

## String and NSString bridging

```swift
let ns: NSString = "cafe\u{301}"   // e + combining acute, as pasted from some inputs
ns.length                    // 5 UTF-16 code units
(ns as String).count         // 4 grapheme clusters; "café" precomposed is 4 by both measures

let family = "👨‍👩‍👧‍👦"
family.count                 // 1
family.utf16.count           // 11
(family as NSString).length  // 11
```

`NSRange` values are UTF-16 offsets; `String.Index` values are not
interchangeable with them. `String.count` and `NSString.length` agree for
precomposed ASCII-range text and diverge as soon as the input carries
combining marks or multi-scalar emoji, which the attacker chooses. A length
limit enforced on `count` and stored in a system that measures UTF-16 (or
bytes) disagrees by a factor that an attacker can choose; convert with
`Range(nsRange, in: string)` and validate in the unit the consumer uses.

## Reference cycles

```swift
class Apartment { var tenant: Person? }        // Strong both ways: leak
class Apartment { weak var tenant: Person? }

callback = { [weak self] in self?.doSomething() }
```

Leaked objects that hold sockets, files or key material persist for the
process lifetime. `unowned` traps instead of leaking when the referent is gone;
use it only when the lifetime relationship is guaranteed.

## Collections under concurrency

```swift
var array = [Int]()
// Two threads appending concurrently: crash or corruption
```

Swift collections are value types with copy-on-write storage and are not safe
for concurrent mutation. Use an `actor` (Swift 5.5+), a serial queue or a
lock; Swift 6 strict concurrency checking makes the unprotected case a
compile-time error when enabled.

```swift
actor Storage {
    private var items = [Int]()
    func add(_ item: Int) { items.append(item) }
}
```

## Integer overflow traps

```swift
let x: Int8 = 127
let y = x + 1     // Traps in debug and release
let z = x &+ 1    // -128: wrapping operator
```

Standard arithmetic traps on overflow in both configurations, so overflow is a
crash rather than a silent wrap; `-Ounchecked` removes the checks. The `&+`,
`&-`, `&*` operators wrap by design and inherit C's size-calculation risks
when used for lengths.

## Uninitialized memory through unsafe pointers

```swift
let buffer = UnsafeMutablePointer<Int>.allocate(capacity: 10)
buffer[0]            // Reads uninitialized memory
buffer.initialize(repeating: 0, count: 10)
```

The compiler proves initialization for ordinary properties; `Unsafe*Pointer`
APIs do not, and misuse is undefined behavior as in C.

## Existentials and protocol requirements

```swift
let values: [any Equatable] = [1, "a"]   // Allowed since Swift 5.7
values[0] == values[1]                    // Error: Self requirement cannot be satisfied on existentials
```

Since Swift 5.7 protocols with `Self` or associated-type requirements can be
used as `any P` existentials, but operations that need `Self` remain
unavailable through the existential. Comparisons that appear to work on
concrete types are not expressible on the erased value; a generic function or
a type-erasing wrapper is needed.

## Subscripts versus key paths

```swift
struct User {
    var name: String
    subscript(key: String) -> String? { ... }
}
user["name"]              // Custom subscript
user[keyPath: \.name]     // Key path
```

A string subscript driven by request data is a dynamic lookup that can reach
any key the implementation exposes; key paths are checked at compile time.

## Codable

```swift
struct User: Codable { var id: Int; var name: String }
try JSONDecoder().decode(User.self, from: #"{"id": "123"}"#.data(using: .utf8)!)
// Throws DecodingError.typeMismatch; the type "123" is not coerced to Int
// {"id": 1} throws DecodingError.keyNotFound for "name"
```

Decoding fails loudly with a `DecodingError`; the sharp edge is the
surrounding `try?` or empty `catch` that discards it. Make properties optional
only when absence is a valid state, and let type mismatches fail the request.

## Objective-C interop

```swift
@objc func legacyMethod() -> NSString  // Unaudited header: Swift sees non-optional, ObjC may return nil
let result = obj.perform(NSSelectorFromString(userInput))  // Any selector by name
```

Objective-C headers without nullability annotations import as implicitly
unwrapped optionals; a nil return traps at first use. Objective-C exceptions
(`NSException`) are not Swift errors and unwind past Swift frames without
running `defer` or `catch`. Selectors built from request data are method
injection.

## Detection leads

| Pattern | Check |
|---------|-------|
| `!` unwrap, `as!`, `try!` on input-derived values | Input-reachable trap |
| `try?` or empty `catch` around a security check | Failure discarded |
| Length limit in `count` compared with UTF-16 or byte limits elsewhere | Unit mismatch |
| Closure capturing `self` strongly in a long-lived object | Leak of held resources |
| Collection mutated from several tasks without an actor or lock | Data race |
| `&+`, `&-`, `&*` in size or index arithmetic | Wrapping |
| `Unsafe*Pointer` reads before `initialize` | Undefined behavior |
| `NSSelectorFromString(request)`, unannotated ObjC returns | Method injection; nil trap |

---

# Go Sharp Edges

Language behavior that turns ordinary Go code into a security-relevant mistake.
Each entry names the condition under which the behavior matters; confirm the
module's `go` directive and the deployed library before reporting.

## Silent integer overflow

```go
var x int32 = math.MaxInt32
x = x + 1  // Wraps to -2147483648; no panic, no error

func allocate(count int32, size int32) []byte {
    total := count * size      // Can wrap negative or small
    return make([]byte, total) // Panics on negative, or allocates too little
}
```

Go integer arithmetic wraps; there is no checked mode. The consequence is
security-relevant when the wrapped value sizes an allocation, bounds a loop,
indexes a slice, or drives a balance. Fuzzers rarely surface wraps because the
program does not crash at the arithmetic.

**Where it matters:** multiplication in size calculations, additions near a
type's maximum, and narrowing conversions such as `int32(len(data))`.

**Fix:** use `math/bits` (`bits.Mul64`, `bits.Add64`) or explicit range checks
before the value reaches an allocation or index.

## Slice aliasing

```go
original := []int{1, 2, 3, 4, 5}
slice1 := original[1:3]  // {2, 3}
slice2 := original[2:4]  // {3, 4}
slice1[1] = 999          // original and slice2 both see 999

a := []int{1, 2, 3}
b := a[:2]
b = append(b, 4)  // Overwrites a[2] because cap(b) == 3
```

Sub-slices share the backing array, and `append` writes into spare capacity.
A function that returns a sub-slice of an internal buffer, or that appends to a
caller's slice, can expose or corrupt data the caller did not intend to share.

**Fix:** `copy` into a fresh slice when the receiver must not observe later
writes; use a full slice expression `a[:2:2]` to cap capacity when handing out
a view.

## Interface nil confusion

```go
var p *MyStruct = nil
var i interface{} = p
fmt.Println(i == nil)  // false: i holds (type=*MyStruct, value=nil)

func getError() error {
    var err *MyError = nil
    return err  // Non-nil error interface
}
if err := getError(); err != nil {
    // Always taken
}
```

An interface value is nil only when both its dynamic type and value are unset.
Returning a typed nil pointer as `error` makes callers treat success as failure
or, when they compare against a sentinel, skip handling. The
[Go FAQ](https://go.dev/doc/faq#nil_error) documents this behavior.

**Fix:** return the untyped literal `nil` on the success path, and keep the
concrete pointer out of the interface until it is known to be non-nil:

```go
func getError() error {
    if somethingWrong {
        return &MyError{}
    }
    return nil
}
```

## JSON decoding

```go
type User struct {
    Admin bool `json:"admin"`
}
// {"ADMIN": true}, {"Admin": true} and {"aDmIn": true} all set Admin.
// {"admin": false, "admin": true} sets Admin = true (last key wins).

type Config struct {
    Timeout int `json:"timeout"`
}
// {"timeout": 30, "timeoutt": 0}: the typo is silently ignored.
```

`encoding/json` (the v1 package) matches object keys case-insensitively and
accepts duplicate keys. This matters when a separate component (a proxy, a
schema validator, an allowlist) checked the *exact* key and Go decodes a
different spelling, or when two parsers disagree on which duplicate wins.

**Fix:** `decoder.DisallowUnknownFields()` rejects unknown keys on any Go
version. Case and duplicate handling depend on the toolchain:

- Go 1.27 ships `encoding/json/v2`, which matches names case-sensitively and
  rejects duplicate member names by default (`jsontext: duplicate object
  member name`), with `RejectUnknownMembers(true)` for unknown keys. The v1
  package is now implemented on top of v2 and accepts the `case:strict` field
  tag option to make one field's match exact while keeping v1 defaults
  elsewhere; see the [Go 1.27 release notes](https://go.dev/doc/go1.27) and the
  `encoding/json` package documentation's "Migrating to v2" section.
- Toolchains before 1.27 have no option for either behavior in `encoding/json`;
  decode into `json.RawMessage` with a custom `UnmarshalJSON`, or use a
  strict third-party decoder.

In every case, make the security check happen after Go's decode rather than
before it, so both components see the same field.

## Defer inside loops

```go
func processFiles(files []string) error {
    for _, file := range files {
        f, err := os.Open(file)
        if err != nil {
            return err
        }
        defer f.Close()  // Runs when processFiles returns, not per iteration
    }
    return nil
}
```

Every descriptor stays open until the function returns. With attacker-influenced
list lengths this becomes descriptor exhaustion.

**Fix:** move the body into a function so the defer runs per iteration:

```go
for _, file := range files {
    if err := func() error {
        f, err := os.Open(file)
        if err != nil {
            return err
        }
        defer f.Close()
        return processFile(f)
    }(); err != nil {
        return err
    }
}
```

## Goroutine leaks on timeout

```go
func search(query string) string {
    ch := make(chan string)
    go func() { ch <- slowSearch(query) }()
    select {
    case result := <-ch:
        return result
    case <-time.After(100 * time.Millisecond):
        return ""  // The goroutine blocks forever on the send
    }
}
```

An unbuffered send with no remaining receiver leaks the goroutine and whatever
it holds. Repeated timeouts under load accumulate leaked goroutines.

**Fix:** `make(chan string, 1)` lets the send complete and the goroutine exit,
or pass a `context.Context` so the worker observes cancellation.

## Loop variable capture (modules below Go 1.22)

```go
var funcs []func()
for _, v := range []int{1, 2, 3} {
    funcs = append(funcs, func() { fmt.Println(v) })
}
for _, f := range funcs {
    f()  // go.mod "go 1.21" or lower: 3, 3, 3; "go 1.22" or higher: 1, 2, 3
}
```

Go 1.22 made each iteration create a new loop variable. The semantics are
selected by the `go` directive in `go.mod`, not by the toolchain version: a
module declaring `go 1.21` keeps the shared-variable behavior even when built
with a newer compiler. Go 1.21 offered the change only as a preview behind
`GOEXPERIMENT=loopvar`. See the
[Go 1.22 release notes](https://go.dev/doc/go1.22#language) and the
[loop variable FAQ](https://go.dev/wiki/LoopvarExperiment).

**Fix for older modules:** shadow with `v := v` inside the loop, or raise the
module's `go` directive after confirming the code does not depend on sharing.

## Unsafe string mutation

```go
s := "immutable"
b := *(*[]byte)(unsafe.Pointer(&s))
b[0] = 'X'  // Writes into read-only string data
```

Strings are immutable by contract; writing through an `unsafe` reinterpretation
can fault on read-only memory or silently alter every copy that shares the
data, including map keys and interned constants. `[]byte(s)` copies; the copy is
the price of the guarantee.

## Concurrent map access

```go
m := make(map[string]int)
go func() { m["a"] = 1 }()
go func() { m["b"] = 2 }()
// Concurrent write: the runtime may detect and fatally exit, or corrupt state
```

Maps are not safe for concurrent writes, or for a write concurrent with a read.
The runtime's detection is best-effort and fatal (not a recoverable panic).

**Fix:** guard the map with a `sync.Mutex` or `sync.RWMutex`. `sync.Map` fits
the specific case of keys written once and read many times or disjoint key
sets per goroutine; it is not a general replacement, and it does not make a
read-modify-write sequence atomic.

## Error handling

```go
data, _ := os.ReadFile(filename)  // Error discarded; data may be nil

err := doSomething()
if err != nil {
    err := handleError(err)  // Shadows outer err; outer value unchanged
    _ = err
}

defer file.Close()  // Close error discarded
```

Discarding a read error turns a missing or unreadable file into empty data;
for a key file or policy file that can mean an empty allowlist. Shadowing with
`:=` inside a block leaves the outer variable unchanged, so a later check sees
the pre-handling value. Ignoring `Close` on a written file drops write errors.

```go
defer func() {
    if err := file.Close(); err != nil {
        log.Printf("close failed: %v", err)
    }
}()
```

## Detection leads

| Pattern | Check |
|---------|-------|
| `x * y`, `x + y` feeding `make`, an index or a balance | Wrap without a range check |
| `slice[a:b]` returned or appended to | Aliasing of the backing array |
| Typed pointer variable returned through `error` or another interface | Non-nil interface holding nil |
| `json.Unmarshal` / `NewDecoder` on security-relevant fields | Case-insensitive and duplicate keys; unknown fields accepted |
| `defer` inside `for` | Resources held until function return |
| `go func()` sending on an unbuffered channel with a `select` timeout | Goroutine leak |
| Closure capturing a loop variable in a module with `go` below 1.22 | Shared variable across iterations |
| `map` written from several goroutines without a lock | Fatal concurrent map write |
| `_, err :=` inside a block where `err` already exists | Shadowed error |

---

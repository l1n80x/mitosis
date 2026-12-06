# Rust Sharp Edges

Rust removes whole classes of memory errors in safe code; the remaining edges
sit at build-profile boundaries, `unsafe`, FFI and panics. Check the crate's
edition, profile settings and Rust version before reporting a version-dependent
behavior.

## Integer overflow depends on the build profile

```rust
let x: u8 = 255;
let y = x + 1;  // Debug profile: panic. Release profile: wraps to 0.

fn calculate_size(count: usize, element_size: usize) -> usize {
    count * element_size  // Same split behavior
}
```

`overflow-checks` is enabled in the default `dev` profile and disabled in the
default `release` profile, so overflow bugs can be invisible in tests and
present in production. A wrapped size used for an allocation or index inside
`unsafe` code becomes memory unsafety; in safe code it becomes a logic error or
a panic from a later bounds check.

**Fix:** state the intent with `checked_*`, `saturating_*`, `wrapping_*` or
`overflowing_*`, or set `overflow-checks = true` in the release profile when the
panic is preferable to a silent wrap.

## `unsafe` blocks

```rust
unsafe {
    let val = *raw_ptr;            // Requires ptr valid, aligned, initialized
    libc::free(ptr as *mut _);     // Requires ptr from malloc and not yet freed
    GLOBAL_COUNTER += 1;           // Requires no concurrent access
}
```

`unsafe` does not disable the borrow checker inside the block; it allows five
operations (raw pointer dereference, unsafe function calls, mutable statics,
unsafe trait implementation, union field access) whose invariants the author
must uphold. The review question is whether each invariant is documented and
actually holds at every call site, including callers in safe code that can
reach the unsafe block with arbitrary arguments.

```rust
// SAFETY: ptr is non-null, aligned, points to `len` initialized bytes that
// outlive 'a, and no `&mut` to that memory exists while the slice is alive.
unsafe { std::slice::from_raw_parts(ptr, len) }
```

A representative advisory is [RUSTSEC-2019-0006](https://rustsec.org/advisories/RUSTSEC-2019-0006.html)
(CVE-2019-15548) in the `ncurses` crate: safe-looking wrappers passed
attacker-controlled strings to C `printf`-style functions and exposed
memory-unsafe operations without `unsafe`, so callers could not know they had
an obligation. The sharp edge is a safe API whose contract hides an unsafe
precondition.

## `mem::forget` and leaked guards

```rust
let guard = mutex.lock().unwrap();
std::mem::forget(guard);  // Lock never released: later lockers deadlock

let file = File::open("data.txt")?;
std::mem::forget(file);   // Descriptor leaked
```

`mem::forget` is a safe function: leaking is not memory unsafety. It becomes a
security issue when the leaked destructor was a lock release, a zeroization of
key material, or a rollback. Code that relies on a destructor running for
security (for example, `Zeroize` on drop) must also consider `forget`, `Rc`
cycles and `process::exit`.

## Panics across the FFI boundary

```rust
#[no_mangle]
pub extern "C" fn called_from_c() {
    panic!("oops");  // Rust 1.81+: the process aborts. Before 1.81: undefined behavior.
}
```

Since Rust 1.81 an unwinding panic that reaches an `extern "C"` (or any other
non-unwinding ABI) boundary aborts the process instead of causing undefined
behavior; see the [Rust 1.81 announcement](https://blog.rust-lang.org/2024/09/05/Rust-1.81.0.html).
An abort is a denial of service in a library embedded in a long-running host.
Use `extern "C-unwind"` only when the other side is compiled to unwind through
it.

**Fix:** catch at the boundary and translate to an error code:

```rust
#[no_mangle]
pub extern "C" fn called_from_c() -> i32 {
    match std::panic::catch_unwind(|| might_panic()) {
        Ok(_) => 0,
        Err(_) => -1,
    }
}
```

A panic inside `Drop` while another panic is already unwinding aborts the
process; keep destructors panic-free.

## `unwrap` and `expect`

```rust
let value = some_option.unwrap();      // Panics on None
let result = fallible_fn().unwrap();   // Panics on Err
```

In a request handler, a panic on attacker-influenced input is a per-request
crash or, without a panic boundary in the server framework, a process exit.
Libraries should propagate with `?`; binaries should `expect` with a message
where the invariant really cannot fail.

## `RefCell` double borrows

```rust
let cell = RefCell::new(42);
let b1 = cell.borrow_mut();
let b2 = cell.borrow_mut();  // Panics: already borrowed

fn takes_ref(cell: &RefCell<i32>) {
    let _b = cell.borrow_mut();
    other_fn(cell);  // Panics if other_fn also borrows mutably
}
```

Borrow rules are enforced at runtime, and a violation is a panic that can be
triggered by an unusual call order. `try_borrow_mut` returns a `Result` where
the caller can handle contention.

## Unsound `Send`/`Sync`

```rust
struct MyWrapper(*mut SomeType);
unsafe impl Send for MyWrapper {}
unsafe impl Sync for MyWrapper {}
```

These impls promise the compiler that the type can cross threads. If
`SomeType` is not thread-safe, the result is a data race that safe code can
trigger. Every `unsafe impl Send/Sync` needs the same justification as a
`SAFETY` comment.

## Lifetime elision on returned references

```rust
impl MyStruct {
    fn get_static(&self) -> &str {          // Elided as &'self str
        "static string"
    }
    fn get_static_ok(&self) -> &'static str { "static string" }
}
```

Elision ties the output lifetime to `&self`, which is stricter than necessary
here and a compile error in the opposite direction. This is an API-shape issue
rather than a vulnerability; it appears in review as needless clones or
lifetime workarounds.

## Deref coercion and method shadowing

```rust
struct Wrapper(String);
impl std::ops::Deref for Wrapper {
    type Target = String;
    fn deref(&self) -> &String { &self.0 }
}
impl Wrapper {
    fn len(&self) -> usize { 42 }
}

let w = Wrapper(String::from("hello"));
w.len();     // Wrapper::len: 42
(*w).len();  // String::len: 5
```

Adding an inherent method to a wrapper silently changes which method callers
reach. When the wrapper's method has different semantics (a length in a
different unit, a validation that is skipped) this is a correctness bug at
every existing call site.

## Drop order

```rust
struct Connection {
    conn: PooledConn,   // Dropped first
    pool: Arc<Pool>,    // Dropped second
}
```

Struct fields drop in declaration order after the struct's own `Drop::drop`;
local variables drop in reverse declaration order. When cleanup of one field
needs another alive, encode that with ownership (the connection holding its
own `Arc`) rather than field order alone, and document the dependency.

## Macro hygiene

```rust
macro_rules! double {
    ($e:expr) => {{ let x = $e; x + x }}
}
let x = 10;
assert_eq!(double!(x + 1), 22);  // Macro-local x does not capture the caller's x

fn helper() -> i32 { 1 }
macro_rules! call_helper { () => { helper() }; }
macro_rules! call_fixed_helper { () => { $crate::helper() }; }

fn main() {
    fn helper() -> i32 { 2 }
    assert_eq!(call_helper!(), 2);        // Resolves at the call site
    assert_eq!(call_fixed_helper!(), 1);  // Resolves in the defining crate
}
```

`macro_rules!` has mixed-site hygiene: local variables and labels are
definition-site, other paths resolve at the invocation site. An exported macro
that calls a bare helper can be redirected by a same-named function in the
caller's scope. Qualify definition-owned helpers with `$crate::path::helper`
and keep them reachable from call sites. See
[macro hygiene](https://doc.rust-lang.org/reference/macros-by-example.html#hygiene).

## Detection leads

| Pattern | Check |
|---------|-------|
| `+`, `-`, `*` on sizes or balances in release builds | Wrap without `checked_*` |
| `unsafe { }` without a `SAFETY` comment | Undocumented invariant; check every caller |
| Safe `pub fn` wrapping an unsafe operation | Hidden precondition on callers |
| `mem::forget` on a guard or key-holding type | Skipped release or zeroization |
| `extern "C" fn` body that can panic | Abort (1.81+) or UB (older) at the boundary |
| `unwrap()` / `expect()` on request-derived data | Panic reachable by input |
| `RefCell::borrow_mut` across calls | Runtime borrow panic |
| `unsafe impl Send` / `Sync` | Data race if the type is not thread-safe |
| Inherent method named like a `Deref` target's method | Silent method shadowing |
| Exported macro calling a bare helper | Call-site resolution |

---

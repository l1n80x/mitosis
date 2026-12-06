# C# Sharp Edges

.NET is memory-safe; the recurring security edges are compile-time-only null
analysis, deserialization, culture-dependent string handling and async
exception paths. Version notes refer to the .NET runtime or C# language
release that changed behavior.

## Nullable reference types are compile-time only

```csharp
string? nullable = null;
string nonNull = nullable;  // CS8600 warning; compiles
nonNull.Length;             // NullReferenceException at runtime

string value = possiblyNull!;  // Suppresses the warning; changes nothing at runtime
```

NRT annotations produce warnings and metadata; the runtime performs no null
checks because of them. Current SDK templates enable `<Nullable>enable</Nullable>`;
older projects are disabled unless the property is set. Public entry points
that receive data from outside the compilation (deserializers, reflection,
older assemblies) still need explicit `ArgumentNullException.ThrowIfNull`.

Treating the specific nullability warnings as errors
(`<WarningsAsErrors>nullable</WarningsAsErrors>`) enforces the analysis without
turning every other warning into a build break.

## Default struct values

```csharp
struct Connection { public string Host; public int Port; }

var conn = default(Connection);       // Host null, Port 0
var pool = new Connection[10];        // Ten default instances
```

`default(T)` and array allocation bypass every constructor and `init`
validation. If the all-zero value is not a valid state, either design it to be
one (an explicit "unset" that operations reject) or use a class whose
construction is the only way to obtain an instance. C# 11 `required` members
help for object initializers but do not affect `default` or arrays. See
[struct initialization and default values](https://learn.microsoft.com/en-us/dotnet/csharp/language-reference/builtin-types/struct#struct-initialization-and-default-values).

## Undisposed resources

```csharp
var conn = new SqlConnection(cs);
conn.Open();
Process(conn);   // Exception here leaks the pooled connection until finalization
conn.Dispose();

using var conn2 = new SqlConnection(cs);  // Disposed on every exit path
```

Leaked connections exhaust the pool; leaked file handles keep locks. `using`
declarations (C# 8) or statements cover the exception path.

## Async pitfalls

```csharp
async void FireAndForget() { throw new Exception(); }  // Unobserved: crashes the process

void Caller() { var r = DoWorkAsync().Result; }  // Deadlock under a single-threaded SynchronizationContext

async Task Process() {
    ValidateAsync();        // Not awaited: continues before validation completes
    DoSensitiveOperation();
}
```

`async void` exceptions surface on the synchronization context and terminate
the process. `.Result`/`.Wait()` deadlock in UI and classic ASP.NET contexts
(ASP.NET Core has no such context, so the same code only blocks a thread).
A missing `await` on a validation call is an authorization bypass: the
sensitive operation runs while validation is still pending. Return `Task`,
await everywhere, and use `ConfigureAwait(false)` in library code.

## LINQ deferred execution

```csharp
var query = items.Where(x => x.IsValid);   // Not executed
items.Add(newItem);
foreach (var i in query) { }               // Executes now; includes newItem

var filtered = items.Where(Expensive);
filtered.Count();  filtered.First();       // Runs the predicate twice
```

A filter that enforces a permission runs at enumeration time against the
collection's state then, not when the query was written. Materialize with
`ToList()` when the snapshot matters.

## Culture-sensitive string operations

```csharp
"admin\u00AD".EndsWith("admin");   // true: culture comparison ignores the soft hyphen
string.Compare("admin\u00AD", "admin"); // 0 under en-US and InvariantCulture
"admin\u00AD".Equals("admin");     // false: instance Equals(string) is ordinal
"INFO".ToLower() == "info";           // false under tr-TR: I lowers to dotless ı

string.Equals(a, b, StringComparison.Ordinal);
a.EndsWith(b, StringComparison.Ordinal);
```

`string.Compare`, `StartsWith(string)`, `EndsWith(string)` and `IndexOf(string)`
default to the current culture, which treats ignorable code points such as
U+00AD as absent and matches `Å` against `Å` composed differently; `Equals`
and `==` are ordinal. Identifier, path, header and token comparisons must be
ordinal. A culture-sensitive suffix check on a file extension or role name can
pass or fail depending on the server's culture, and `ToLower()`-then-compare
is a known bypass under Turkish culture.

## Equality implementations

```csharp
class Account {
    public int Id;
    public override bool Equals(object obj) => Id == ((Account)obj).Id;  // Throws on null or other type
    // GetHashCode not overridden: equal objects hash differently; dictionaries break
}

record Account(int Id);  // Value equality and hash code generated
```

## Lock targets

```csharp
lock (this) { }               // Any holder of the reference can contend or deadlock
lock (typeof(Service)) { }    // Process-wide shared object
lock ("name") { }             // Interned literal shared with unrelated code

private readonly object _gate = new();
lock (_gate) { }
```

Locking on a publicly reachable object lets external code take the same lock
and deadlock or starve the owner. .NET 9 adds `System.Threading.Lock` as a
dedicated type.

## Finalizers

```csharp
class Problematic {
    ~Problematic() { GlobalList.Add(this); }  // Resurrection; runs on the finalizer thread
}
```

Finalizers run late, on a separate thread, and can resurrect objects. Implement
`IDisposable` with the dispose pattern and call `GC.SuppressFinalize(this)`;
reserve finalizers for unmanaged handles, or use `SafeHandle`.

## Event handler leaks

```csharp
class Subscriber {
    public Subscriber(Publisher pub) { pub.Changed += OnChanged; }  // Publisher roots Subscriber
}
```

A long-lived publisher keeps every subscriber alive until they unsubscribe.
Unsubscribe in `Dispose`, or use weak event patterns.

## BinaryFormatter and type-carrying serializers

```csharp
var formatter = new BinaryFormatter();
formatter.Deserialize(untrustedStream);   // Gadget chains reach code execution
```

The payload names the types to instantiate; gadget chains give code execution
before any cast. Microsoft documents `BinaryFormatter` as insecure for any
input; .NET 9 removed the implementation from the shared framework, so the
call throws `PlatformNotSupportedException` unless the application references
the unsupported `System.Runtime.Serialization.Formatters` compatibility
package. `NetDataContractSerializer`, `SoapFormatter` and
`LosFormatter`/`ObjectStateFormatter` share the design. `Newtonsoft.Json` with
`TypeNameHandling` other than `None` and `JavaScriptSerializer` with a
`SimpleTypeResolver` are the same class of sink. See the
[BinaryFormatter migration guide](https://learn.microsoft.com/en-us/dotnet/standard/serialization/binaryformatter-migration-guide/).

Use `System.Text.Json`, XML with a fixed known type set, or protobuf.

## Detection leads

| Pattern | Check |
|---------|-------|
| `!` null-forgiving on external data | Null reaches runtime unchecked |
| `default(T)`, `new T[n]` for structs with invariants | Constructor bypassed |
| `IDisposable` created outside `using` | Leak on exception path |
| `async void` | Process-terminating exception |
| `.Result`, `.Wait()` on a Task | Deadlock in context-bound hosts |
| Async call without `await` before a sensitive operation | Validation not complete |
| `Where` used as a permission filter without materialization | Late evaluation |
| `Equals`, `Compare`, `ToLower` without `StringComparison.Ordinal*` | Culture-dependent security comparison |
| `lock (this)`, `lock (typeof(...))`, `lock ("...")` | Externally reachable lock |
| `BinaryFormatter`, `TypeNameHandling.All`, `NetDataContractSerializer` | Type-carrying deserialization |

---

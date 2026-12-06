# Kotlin Sharp Edges

Kotlin's null safety and coroutine model hold within Kotlin code; the edges
appear at the Java boundary, in `!!`, and in cancellation handling. Check the
Kotlin version and the annotations present on the Java dependency before
judging a nullability claim.

## Platform types at the Java boundary

```kotlin
val result = javaLibrary.getValue()  // Unannotated Java: platform type String!
result.length                         // NPE at this line if Java returned null

val safe: String? = javaLibrary.getValue()   // Declared nullable: forced to handle
val strict: String = javaLibrary.getValue()  // Runtime check at assignment; throws NPE here
```

A platform type carries no nullability information; the compiler lets callers
treat it as either. Java APIs annotated with recognized nullability
annotations (JetBrains `@Nullable`/`@NotNull`, JSpecify, Android, JSR-305,
FindBugs, Eclipse, Lombok `@NonNull`, RxJava 3, Vert.x; the
[Java interop guide](https://kotlinlang.org/docs/java-interop.html#nullability-annotations)
keeps the current list) are seen as real Kotlin nullable or non-null types and
do get checked. For unannotated Java, declare the Kotlin type explicitly at
the boundary so the decision is visible.

## Not-null assertion

```kotlin
val user = findUser(id)!!               // java.lang.NullPointerException when absent
val name = user!!.profile!!.name!!      // Three failure points on one line
```

`!!` converts an absent value into an exception at the call site; in a request
handler that is a crash reachable by input. Since Kotlin 1.4 the exception is
plain `java.lang.NullPointerException` (older releases threw the subclass
`KotlinNullPointerException`), so a `catch (e: NullPointerException)` written
for Java code also swallows these. Prefer `?:` with an explicit outcome:

```kotlin
val user = findUser(id) ?: return unauthorized()
val name = user.profile?.name ?: "unknown"
```

## lateinit

```kotlin
class Service {
    lateinit var config: Config
    fun process() = config.value  // UninitializedPropertyAccessException before init
}
```

`lateinit` defers the null check to first access. Where initialization order
depends on a framework callback, an early call path reaches the uninitialized
state. `by lazy { loadConfig() }` or a nullable property with an explicit check
makes the failure mode visible.

## Data class copy is shallow

```kotlin
data class User(val name: String, val roles: MutableList<String>) {
    init { require(name.isNotBlank()) }
}

val original = User("Alice", mutableListOf("user"))
val copied = original.copy()
copied.roles.add("admin")
original.roles  // [user, admin]
original.copy(name = "")  // Throws: copy runs the constructor and init
```

`copy()` shares mutable members, so a "copy" handed to less trusted code can
mutate the original's permission list. Use immutable collections in data
classes, or copy mutable members explicitly.

## Coroutine cancellation

```kotlin
suspend fun longOperation() {
    while (true) heavyComputation()   // Never suspends: cancel() has no effect
}

try {
    suspendingCall()
} catch (e: Exception) {
    // CancellationException swallowed: the coroutine keeps running after cancel()
}
```

Cancellation is cooperative: a loop that never suspends or checks `isActive`
cannot be stopped, and a broad catch that eats `CancellationException`
breaks structured concurrency. A request timeout that no longer stops the work
becomes resource exhaustion.

```kotlin
suspend fun longOperation() {
    while (true) {
        ensureActive()   // or yield()
        heavyComputation()
    }
}

catch (e: CancellationException) { throw e }
catch (e: Exception) { /* handle */ }
```

## Companion object initialization order

```kotlin
class Service {
    companion object {
        val config = loadConfig()  // Runs on first access to Service's companion
    }
}
```

Companion initializers run lazily on first access and can observe other
partially initialized classes; a failure surfaces as
`ExceptionInInitializerError` at an unrelated call site.

## Value class boxing

```kotlin
@JvmInline value class UserId(val id: Int)

fun process(id: UserId?)    // Boxed: nullable
fun process(id: Any)        // Boxed
val ids: List<UserId>       // Boxed: generic

val a: Any = UserId(1); val b: Any = UserId(1)
a === b                     // false: two boxes
a == b                      // true
```

Boxing removes the performance benefit. The compiler rejects `===` between
two operands statically typed as the value class, but once the values are
boxed into `Any` or a generic container, `===` compares box identity and two
equal identifiers are distinct objects. Only code that relies on identity is
affected.

## Scope function receivers

```kotlin
user.also { it.name = "Alice" }   // it = user, returns user
    .let { it.name }              // it = user, returns lambda result
// apply / run / with use `this` as receiver
```

Mixing `it` and `this` inside nested scope functions silently resolves to the
outer receiver; a check intended for the inner object runs against the outer.

## Lazy delegation modes

```kotlin
val setting by lazy { load() }                              // SYNCHRONIZED
val setting by lazy(LazyThreadSafetyMode.NONE) { load() }   // Unsafe under concurrent first access
val setting by lazy(LazyThreadSafetyMode.PUBLICATION) { load() }  // May run load() more than once
```

`NONE` under concurrent access can observe a partially initialized value;
`PUBLICATION` may evaluate the initializer twice, which matters when `load()`
has side effects such as registering a listener or consuming a one-time token.

## Reified generics still erase arguments

```kotlin
inline fun <reified T> parse(json: String): T = gson.fromJson(json, T::class.java)
parse<List<String>>(json)  // T::class.java is List; the String argument is erased
```

A JSON deserializer receives the raw class and produces a `List<Any>` that
fails at first typed use, not at parse time. Use `TypeToken` or a serializer
with full type information.

## Sequences are lazy

```kotlin
val seq = listOf(1, 2, 3).asSequence().filter { it > 1 }.map { it * 2 }
// Nothing has executed; a validation placed in filter has not run
seq.toList()  // Executes
```

Side-effecting validation inside an un-terminated sequence never runs.

## Extension functions never shadow members

```kotlin
class Client { fun send() = "member" }
fun Client.send() = "extension"   // Never selected
Client().send()                   // "member"
```

An extension intended to wrap a member with a check is silently ignored.

## Detection leads

| Pattern | Check |
|---------|-------|
| Unannotated Java call assigned without an explicit Kotlin type | Platform-type NPE |
| `!!` on request-derived or lookup results | Input-reachable crash |
| `lateinit` accessed from an early code path | Uninitialized access |
| `data class` with `MutableList`/`MutableMap` members | Shared state through `copy()` |
| `suspend fun` loop without `ensureActive`/`yield` | Uncancellable work |
| `catch (e: Exception)` in coroutine code | Swallowed cancellation |
| `by lazy(NONE)` on shared state | Race on first access |
| `asSequence()` without a terminal operation | Skipped validation |
| Extension with the same signature as a member | Never called |

---

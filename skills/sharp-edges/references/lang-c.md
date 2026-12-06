# C/C++ Sharp Edges

C leaves memory and integer semantics to the programmer; the compiler is
entitled to assume undefined behavior never happens. Each entry names the
condition that turns the construct into a security defect.

## Signed integer overflow is undefined behavior

```c
int x = INT_MAX;
if (x + 1 > x) {  // The compiler may fold this to `true` and delete the check
}

size_t size = user_count * sizeof(struct User);  // Unsigned: wraps, no UB
void *buf = malloc(size);                         // Allocates a small buffer
memcpy(buf, users, user_count * sizeof(struct User));  // Overflows it
```

Signed overflow is undefined, so a post-overflow check can be optimized away.
Unsigned arithmetic wraps by definition, which is well defined and still wrong
when the result sizes an allocation. Check before the arithmetic, in the wider
type or with `__builtin_mul_overflow`, `SIZE_MAX / sizeof(...) < count`, or
`calloc`, which checks the multiplication itself.

## Buffer handling

```c
char buf[64];
strcpy(buf, user_input);        // No bound
sprintf(buf, "Hello %s", name); // No bound
gets(buf);                      // Removed in C11

strncpy(buf, src, sizeof buf);  // Not NUL-terminated when strlen(src) >= 64
buf[sizeof buf - 1] = '\0';     // Required after strncpy

int n = snprintf(buf, sizeof buf, "%s", long_string);
// n is the length that would have been written; n >= sizeof buf means truncated
```

`strncpy` pads but does not guarantee termination; `snprintf` truncates and
reports the untruncated length, and a later `buf + n` is out of bounds when
truncation happened. Use `snprintf` with its return checked, `strlcpy`/`strlcat`
where available, or explicit length-tracked copies.

## Format strings

```c
printf(user_input);             // Attacker input "%x%x%x%n" reads and writes memory
syslog(LOG_INFO, user_input);
fprintf(stderr, user_input);

printf("%s", user_input);       // Data, not format
```

Any `*printf`, `syslog` or `err`-family call whose format argument is not a
string literal is a format-string vulnerability if the attacker can influence
that argument. `-Wformat-security` flags non-literal formats without further
arguments.

## Clearing secrets

```c
char password[64];
/* ... */
memset(password, 0, sizeof password);  // Dead store: may be removed before return
```

Dead-store elimination can delete a `memset` on memory that is never read
again. Use `explicit_bzero` (glibc 2.25+, BSD), `memset_s` (C11 Annex K,
limited availability), `SecureZeroMemory` (Windows), or a volatile function
pointer to `memset`. Also account for copies the compiler or the program made
(register spills, `realloc` moves, swapped pages); explicit zeroing reduces,
not eliminates, residue.

## Uninitialized memory

```c
int result;
if (condition) result = compute();
return result;                   // Indeterminate when !condition

struct { char a; int b; } s;    // 3 padding bytes never written
s.a = 'x'; s.b = 42;
send(sock, &s, sizeof s, 0);    // Leaks 3 bytes of stack
```

Reading an indeterminate value is undefined; sending a struct with padding
leaks whatever the stack held. Initialize with `= {0}` or `memset` before
serializing, or serialize field by field.

## Use-after-free and double free

```c
free(ptr);
ptr->value = 42;  // Write to freed memory
free(ptr);        // Second free: heap metadata corruption

char *get_greeting(void) {
    char buf[64] = "hello";
    return buf;   // Dangling stack pointer
}
```

Each is undefined behavior and, with attacker-controlled heap activity between
the free and the use, an exploitable primitive. Setting `ptr = NULL` after
`free` turns a later double free into a no-op and a later dereference into a
crash, which helps only when that pointer variable is the sole alias; it does
nothing for copies held elsewhere. Ownership discipline, AddressSanitizer in
tests and static analysis find the aliasing cases.

## Signal handlers

```c
void handler(int sig) {
    printf("Got signal\n");  // Not async-signal-safe
    free(ptr);               // Not async-signal-safe
}
```

Only the functions POSIX lists as async-signal-safe (`write`, `_exit`,
`sigaction`, ...) may be called from a handler; `printf`, `malloc` and `free`
take locks that may already be held by the interrupted code. The safe pattern
sets a `volatile sig_atomic_t` flag and returns.

## Time-of-check to time-of-use

```c
if (access(filename, W_OK) == 0) {
    fd = open(filename, O_WRONLY);  // The path may now point elsewhere
}
```

The path is re-resolved on every call; an attacker who can rename or symlink
between the check and the use redirects the operation. Open first with the
desired flags (`O_NOFOLLOW`, `O_EXCL` as appropriate), then check the open
descriptor with `fstat`, and perform further path operations relative to a
directory descriptor (`openat`).

## Variadic calls

```c
printf("%d", (long long)value);   // Type mismatch: UB
printf("%s", 42);                 // Reads from address 42
execl("/bin/ls", "ls", "-l");     // Missing the terminating NULL: UB
```

Variadic functions cannot check argument types; a mismatch reads the wrong
registers or stack slots. Compile with `-Wformat` and audit `execl`-family
calls for the sentinel.

## Macros

```c
#define SQUARE(x) ((x) * (x))
SQUARE(a++);                 // a incremented twice

#define ADD(a, b) a + b
int x = ADD(1, 2) * 3;       // 1 + 2 * 3 = 7
#define ADD(a, b) ((a) + (b))
```

Arguments with side effects are evaluated once per use in the expansion, and
unparenthesized expansions change precedence. Prefer `static inline` functions
where a function will do.

## Detection leads

| Pattern | Check |
|---------|-------|
| `strcpy`, `strcat`, `gets`, `sprintf` on external input | Unbounded copy |
| `*printf(var)` with a non-literal format | Format string |
| `memset` on a secret before it leaves scope | Dead-store elimination |
| `free(ptr)` where other aliases of `ptr` remain | Use-after-free through another alias |
| `malloc(a * b)` without an overflow check | Undersized allocation |
| Signed arithmetic used as an overflow guard | Check folded away |
| `strncpy` without explicit termination | Unterminated string |
| `access()`/`stat()` followed by `open()` on the same path | TOCTOU |
| Struct with padding sent or written whole | Uninitialized-byte leak |

---

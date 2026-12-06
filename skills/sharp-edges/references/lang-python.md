# Python Sharp Edges

Behavior of the language and standard library that reviewers mistake for
application bugs, or that turns a data-handling function into a code-execution
sink. Verify the deployed interpreter version where a note says behavior changed.

## Mutable default arguments

```python
def append_to(item, target=[]):
    target.append(item)
    return target

append_to(1)  # [1]
append_to(2)  # [1, 2]: the same list object

def register(name, registry={}):
    registry[name] = True
    return registry
```

Default expressions are evaluated once, at definition time. A mutable default
becomes shared state across calls and across requests in a long-running server:
a permissions list or a header dict that one caller mutates is visible to the
next caller.

**Fix:** use a `None` sentinel and create the object inside the body:

```python
def append_to(item, target=None):
    if target is None:
        target = []
    target.append(item)
    return target
```

## Code execution sinks

```python
eval(user_input)                       # Evaluates an expression
exec(user_input)                       # Executes statements
exec(compile(user_input, "<string>", "exec"))
__import__(user_input)                 # Imports an attacker-named module
importlib.import_module(user_input)

pickle.loads(untrusted_bytes)          # Executes constructors named in the stream
yaml.load(untrusted_text)              # PyYAML < 5.1: unrestricted; 5.1-5.4: FullLoader; 6.0: TypeError
subprocess.run(f"ls {user_input}", shell=True)  # Shell interprets the string
```

`pickle` is a code-execution format by design; there is no safe loader for
untrusted input. `yaml.load` without a `Loader` argument used the
unrestricted loader before PyYAML 5.1, defaulted to `FullLoader` with a
warning in 5.1–5.4 (and `FullLoader` was itself exploitable before 5.4), and
raises `TypeError` from 6.0 onward; `yaml.load(text, Loader=yaml.Loader)` and
`yaml.unsafe_load` remain unrestricted on every version. Use
`yaml.safe_load`. For subprocesses, pass an argument list without `shell=True`
so the input is an argument rather than shell syntax:

```python
subprocess.run(["ls", user_input])
```

Dynamic import of an attacker-chosen name executes that module's top level;
restrict to an allowlist of known module names.

## Late-binding closures

```python
funcs = []
for i in range(3):
    funcs.append(lambda: i)
[f() for f in funcs]  # [2, 2, 2]

funcs = [lambda: i for i in range(3)]
[f() for f in funcs]  # [2, 2, 2]
```

Closures capture the variable, not its value at creation. Handlers registered
in a loop over routes or tenants all see the last one.

**Fix:** bind the value with a default argument, `lambda i=i: i`, or
`functools.partial`.

## Identity versus equality

```python
a = 256; b = 256
a is b   # True in CPython: small integers are cached

a = 1000; b = 1000
a is b   # Implementation-defined; may be True or False depending on how each was created

s1 = "hello"; s2 = "hello"
s1 is s2  # Often True (compile-time interning), still not guaranteed
```

The [language reference](https://docs.python.org/3/reference/datamodel.html)
states that two occurrences of the same literal "may obtain the same object or
a different object". CPython 3.8+ emits `SyntaxWarning: "is" with a literal`
for `x is 7`. A security check written as `token is expected` compares object
identity and fails for equal values built at different times.

**Rule:** `is` for `None`, `NotImplemented`, `Ellipsis` and other true
singletons (PEP 8); `==` for values. `x is True` is correct only when `x` must
be the boolean singleton rather than a truthy value.

## Module shadowing

```python
# A file named random.py, email.py, types.py or test.py in the script directory
import random
random.randint(1, 10)  # AttributeError or import recursion
```

The script's directory is first on `sys.path`, so a local module shadows the
standard library. The same mechanism lets a writable current directory inject
code when a privileged script is run from an attacker-controlled directory.

## Exception handling

```python
try:
    important_security_check()
except Exception:
    pass  # Check failure treated as success

try:
    operation()
except SomeError as e:
    log(e)   # If log raises, the original exception context is chained, not lost
    raise
```

Swallowing an exception around an authorization or signature check converts
failure into continuation. `except:` also catches `KeyboardInterrupt` and
`SystemExit`; `except Exception:` does not, which is usually what is wanted.
Python 3 chains exceptions raised inside handlers (`__context__`), so the
original is visible in the traceback rather than lost.

## Name persistence after loops

```python
for item in items:
    process(item)
print(item)  # Still bound to the last element

for item in items:
    try:
        process(item)
    except Exception as e:
        pass
# e is unbound after the except block; item persists
```

Reusing a stale loop variable after the loop is a source of "last user wins"
bugs when the loop body is later refactored.

## Class attributes shared across instances

```python
class User:
    permissions = []  # One list for every instance

u1 = User(); u2 = User()
u1.permissions.append("admin")
u2.permissions  # ["admin"]
```

Mutating a mutable class attribute through an instance mutates the shared
object. Assign per-instance state in `__init__`.

## str.format with an untrusted template

```python
SECRET = "example-only-secret"
def exposed_function():
    pass

template = "{0.__globals__[SECRET]}"   # Attacker-supplied template
template.format(exposed_function)      # "example-only-secret"
```

`str.format` resolves attribute and item chains on the objects passed as
arguments. It does not call methods, so `__subclasses__()` is out of reach, but
any attribute reachable from the arguments (globals via a function, `__dict__`,
configuration objects) can be read. `user_template % data` is limited to the
mapping's keys and is less exposed; `eval(f'f"{user_input}"')` is full code
execution.

**Fix:** keep templates trusted and pass untrusted values only as data. If
untrusted templates are a requirement, use a sandboxed engine with a minimal
exposed namespace and resource limits.

## Numeric precision

```python
0.1 + 0.2 == 0.3          # False
float(10**20) == float(10**20 + 1)  # True: precision loss
```

Use `decimal.Decimal` or integer minor units for money; compare floats with a
tolerance where approximation is acceptable.

## Unpacking

```python
a, b, c = user_list   # ValueError on wrong length; does not traverse the whole list first
first, *rest = user_iterable  # Consumes the entire iterable into a list
```

Fixed-length unpacking is safe against oversized input. Starred unpacking
materializes the remainder, so an unbounded or attacker-sized iterable can
exhaust memory. Enforce size limits before starred unpacking on untrusted
sources.

## Detection leads

| Pattern | Check |
|---------|-------|
| `def f(x=[])`, `def f(x={})` | Shared mutable default |
| `eval(`, `exec(`, `compile(`, `__import__(` | Code execution with untrusted input |
| `pickle.loads(`, `yaml.load(` without `SafeLoader`, `yaml.unsafe_load(` | Deserialization code execution |
| `lambda: var` created in a loop | Late binding |
| `x is 1`, `x is "..."`, `is` between computed values | Identity used for equality |
| Local module named like a stdlib module | Import shadowing |
| `except:` / `except Exception: pass` around a security check | Failure treated as success |
| `class Foo: items = []` | Shared class attribute |
| `template.format(...)` with an untrusted template | Attribute traversal |
| `subprocess.*(..., shell=True)` with interpolated input | Shell injection |

---

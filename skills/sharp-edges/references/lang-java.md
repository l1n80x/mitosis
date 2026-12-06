# Java Sharp Edges

Java is memory-safe; its security edges are semantic: reference equality,
deserialization, XML entity handling and exception paths that let a protected
operation continue. Version notes name the JDK release that changed behavior.

## Reference equality

```java
String a = new String("hello"), b = new String("hello");
a == b          // false: different objects
"hello" == "hello"  // true: compile-time literals are interned

Integer x = 127, y = 127;   x == y  // true: autoboxing cache covers -128..127
Integer p = 128, q = 128;   p == q  // false
```

An `==` between boxed values or between a literal and a runtime string passes
in tests with small numbers and short constants and fails in production. For a
token or role comparison the consequence is a denied or, when the check is
negated, granted action. Use `.equals()` or `Objects.equals()`; use
`MessageDigest.isEqual` for MAC/token bytes where timing matters.

## Type erasure

```java
List<String> strings = new ArrayList<>();
List<?> raw = strings;
List<Integer> wrong = (List<Integer>) raw;  // Unchecked warning, no runtime check
wrong.get(0);                               // ClassCastException here, far from the cast
```

Generic parameters do not exist at runtime, so an unchecked cast defers the
failure to the first use, often in another module. Deserializers that build
typed collections from untrusted input are the usual entry.

## Native serialization

```java
ObjectInputStream ois = new ObjectInputStream(untrustedInput);
Object obj = ois.readObject();  // Runs readObject/readResolve of every class in the stream
```

The stream names the classes to instantiate; gadget chains in common libraries
(Commons Collections, some Spring and Apache components) reach code execution
before the cast to the expected type. Prefer a data format without class
metadata. Where native serialization must stay, install a filter (JDK 9+, also
backported to 8u121):

```java
ObjectInputFilter filter = ObjectInputFilter.Config.createFilter("com.example.dto.*;!*");
ois.setObjectInputFilter(filter);
```

Allowlist the expected classes and reject everything else; a global filter via
`jdk.serialFilter` covers streams created by libraries.

## Null handling

```java
Integer value = null;
int primitive = value;           // NullPointerException on unboxing
user.getProfile().getSettings(); // NPE when any link is null
Optional.of(null);               // NPE: use Optional.ofNullable
optional.get();                  // NoSuchElementException when empty
```

An NPE inside a request handler is a 500; inside a filter that decides
authorization it may be caught by a broad handler and treated as "no decision".
Trace what the enclosing catch does with it.

## Exception paths that continue

```java
try {
    authenticate();
} catch (AuthException e) {
    log.error("Auth failed", e);
    // Falls through: the request proceeds as if authenticated
}

try { doWork(); } catch (Exception e) { return defaultValue; }  // Hides bugs and security failures alike
```

A catch that logs and continues after a security check turns every failure
into success. The remedy is to return or throw from the catch, and to catch
the narrowest type the check can raise.

## String operations

```java
"a.b.c".split(".");      // Empty array: the argument is a regex
Pattern.quote(".")       // Literal

String result = "";
for (String s : items) result += s;  // Quadratic copying
```

`split`, `replaceAll` and `matches` take regular expressions; a request-derived
pattern is a ReDoS lead, and a literal `.` or `|` silently means something
else. Use `Pattern.quote` or `String.replace`.

## Shared mutable objects across threads

```java
static SimpleDateFormat fmt = new SimpleDateFormat("yyyy-MM-dd");  // Not thread-safe
Map<String, String> map = new HashMap<>();                          // Unsynchronized
```

Concurrent use of `SimpleDateFormat` corrupts parses; concurrent `HashMap`
writes lose entries, and on JDK 7 and earlier could form a cycle that made a
later `get` spin forever. Double-checked locking without `volatile` was
unsound before the JDK 5 memory model and is correct since JDK 5 only with
`volatile` on the field. Use `DateTimeFormatter`, `ConcurrentHashMap`, and a
holder class or `volatile` for lazy singletons.

## Resource handling

```java
FileInputStream fis = new FileInputStream(file);
process(fis);      // Exception here leaks the descriptor
fis.close();

try (FileInputStream in = new FileInputStream(file)) {
    process(in);
}  // Closed on every path; a close() exception is suppressed under the primary
```

Try-with-resources also solves the finally-block problem where `close()`
throwing replaces the original exception.

## Floating point for money

```java
0.1 + 0.2 == 0.3          // false
new BigDecimal(0.1)       // 0.1000000000000000055511151231257827...
new BigDecimal("0.1")     // Exact
```

Use `BigDecimal` from a string or long minor units; never from a `double`.

## Reflection

```java
Field f = obj.getClass().getDeclaredField("balance");
f.setAccessible(true);   // Bypasses private; JDK 9+ modules can refuse
f.set(obj, attackerValue);
```

Reflection driven by request data (field or method names, class names for
`Class.forName`) is an injection sink. Since JDK 16 strong encapsulation
denies deep reflection into JDK internals by default, but application classes
remain open unless placed in a module that does not open them.

## XML external entities

```java
DocumentBuilderFactory factory = DocumentBuilderFactory.newInstance();
// Default JAXP parsers resolve <!ENTITY xxe SYSTEM "file:///etc/passwd">
```

Reject DOCTYPE when DTDs are not needed; this also stops internal entity
expansion (billion laughs), which disabling external entities alone does not:

```java
factory.setFeature("http://apache.org/xml/features/disallow-doctype-decl", true);
factory.setFeature("http://xml.org/sax/features/external-general-entities", false);
factory.setFeature("http://xml.org/sax/features/external-parameter-entities", false);
factory.setXIncludeAware(false);
factory.setExpandEntityReferences(false);
```

Do not catch `ParserConfigurationException` from an unsupported feature and
continue with the unprotected parser. Apply the same hardening to
`SAXParserFactory`, `XMLInputFactory`, `TransformerFactory`, `SchemaFactory`
and `XMLReader` instances created elsewhere. See the
[JAXP security guide](https://docs.oracle.com/en/java/javase/25/security/java-api-xml-processing-jaxp-security-guide.html).

## Detection leads

| Pattern | Check |
|---------|-------|
| `==` between objects, boxed numbers or strings | Reference comparison |
| `ObjectInputStream.readObject()` without a filter | Deserialization gadget chains |
| `catch` that logs and continues after a security check | Failure treated as success |
| `split(`, `replaceAll(`, `matches(` with request-derived patterns | Regex injection |
| `static SimpleDateFormat`, shared `HashMap` | Thread-safety |
| Resources opened outside try-with-resources | Leak on exception path |
| `new BigDecimal(double)` | Precision loss |
| `Class.forName(request)`, `getDeclaredField(request)` | Reflection injection |
| `DocumentBuilderFactory.newInstance()` without features set | XXE and entity expansion |

---

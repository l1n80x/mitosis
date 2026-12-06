# PHP Sharp Edges

PHP's loose typing and string-driven runtime create a small set of recurring
authentication and injection bugs. PHP 8 changed several comparison rules;
confirm the deployed major version before reporting a coercion path.

## Loose comparison

```php
"0e123" == "0e456"   // true: two numeric strings compare as floats (0.0 == 0.0), also in PHP 8
"0" == false         // true
"" == false          // true
"" == 0              // true in PHP 7; false in PHP 8
"abc" == 0           // true in PHP 7; false in PHP 8
[] == false          // true
null == false        // true

// Magic hashes: md5("240610708") and md5("QNKCDZO") both start with "0e"
md5("240610708") == md5("QNKCDZO")  // true
```

When a hash, token or password is compared with `==`, a value of the form
`0e<digits>` equals any other such value. PHP 8's saner numeric comparison
changed string-to-number comparisons but two numeric strings still compare
numerically. Use `===` for every security comparison, and use `hash_equals`
for MAC/token equality and `password_verify` for stored password hashes.

## strcmp with a non-string argument

```php
if (strcmp($_POST['password'], $stored_password) == 0) {
    authenticate();
}
// PHP 7: password[]=x makes strcmp(array, string) return NULL with a warning; NULL == 0 passes.
// PHP 8: the same call throws TypeError.
```

The bypass requires PHP 7 and loose comparison. Either `===` or an
`is_string` check removes it on PHP 7; on PHP 8 the request fails with an
uncaught `TypeError` unless handled. Comparing against a stored plaintext
password is the underlying design error regardless of version; see the
[PHP password case study](case-studies.md#php-strcmp-for-password-comparison)
for the `password_verify` pattern.

## Variable variables and extract

```php
$name = $_GET['name'];    // "isAdmin"
$$name = $_GET['value'];  // Assigns $isAdmin

$isAdmin = false;
extract($_POST);          // POST isAdmin=1 overwrites $isAdmin
```

`extract()` on request data and `$$name` with a request-controlled name let the
client assign arbitrary local variables, including ones that gate a later
check. `extract($array, EXTR_SKIP)` refuses to overwrite existing variables but
still creates new ones; explicit assignment from validated keys is the fix.

## unserialize

```php
$obj = unserialize($_GET['data']);
```

The serialized stream names classes to instantiate; `__wakeup`, `__destruct`
and `__toString` on classes present in the autoload path execute during or
after unserialization. Gadget chains for common frameworks are catalogued by
tools such as phpggc. Use JSON for untrusted data; where PHP serialization is
required, restrict classes:

```php
unserialize($data, ['allowed_classes' => false]);          // Scalars, arrays, no objects (PHP 7.0+)
unserialize($data, ['allowed_classes' => [SafeDto::class]]);
```

`allowed_classes` converts disallowed objects to `__PHP_Incomplete_Class`; it
does not protect against a gadget in an allowed class.

## preg_replace with the `e` modifier and untrusted patterns

```php
preg_replace('/.*/e', $_GET['code'], '');   // Executed the replacement as PHP before 7.0
preg_replace($_GET['pattern'], $replacement, $subject);  // Attacker chooses modifiers
```

The `e` modifier was removed in PHP 7.0; on PHP 5 it is code execution. An
attacker-controlled pattern on any version is still a ReDoS and, on PHP 5, an
`e`-modifier injection. Use `preg_replace_callback` and build patterns from
constants, escaping data with `preg_quote`.

## include with request data

```php
include($_GET['page'] . '.php');
// ?page=../../../../etc/passwd%00   NUL truncation worked before PHP 5.3.4
// ?page=php://filter/convert.base64-encode/resource=config  Reads source on any version
include($_GET['url']);   // Remote inclusion when allow_url_include=On
```

Stream wrappers (`php://filter`, `data:`, `phar://`) turn local file inclusion
into source disclosure or code execution even without directory traversal.
Map request values to a fixed set of known files; never concatenate them into
an include path.

## Object comparison

```php
$a = new stdClass; $a->value = 1;
$b = new stdClass; $b->value = 1;
$a == $b;   // true: same class and property values
$a === $b;  // false: different instances

if ($currentUser == $adminUser) { grantAccess(); }  // Property equality, not identity
```

Use `===` when the check means "the same object", or compare an identifier
field explicitly.

## Numeric strings and floats

```php
0.1 + 0.2 == 0.3   // false
(int)"1e2"         // 100 since PHP 7.1 (was 1 before 7.1)
(int)"12abc"       // 12 with a leading-numeric string; PHP 8 emits a warning in arithmetic
```

Scientific-notation strings became fully numeric in PHP 7.1, so an integer
cast of `"1e2"` is 100 on any supported version. Validate numeric input with
`filter_var($v, FILTER_VALIDATE_INT)` or `ctype_digit` instead of relying on a
cast to reject malformed values.

## Shell commands

```php
system("ls " . $_GET['dir']);          // ?dir=;id
exec("grep " . $_GET['pattern'] . " file.txt");
```

Wrap each argument with `escapeshellarg()`; `escapeshellcmd()` escapes the
command string as a whole and does not make individual arguments safe. Prefer
`proc_open` with an argument array (PHP 7.4+) or a PHP-native operation over
the shell.

## Array key coercion

```php
$arr["0"] = "a";  $arr[0] = "b";     // Same key: integer 0
$arr["00"] = "c";                    // String key "00"
$arr[true] = "x";                    // Key 1
$arr[null] = "z";                    // Key ""
```

Decimal-integer strings become integer keys; other strings, `true`/`false`
and `null` coerce as shown. A lookup table keyed by request data can collide
where the author expected distinct entries.

## Null coalescing

```php
$value = $_GET['x'] ?? 'default';  // Default only when unset or null
$value = $_GET['x'] ?: 'default';  // Default for "", "0", 0, false, []
```

`??` does not treat an empty string as missing; a validation that expects a
default for empty input needs an explicit check.

## Session fixation

```php
session_id($_GET['session']);  // Session ID from the request
session_start();
```

Accepting a client-supplied session identifier lets an attacker plant a known
ID before the victim authenticates. Regenerate on every privilege transition:

```php
session_start();
// ... verify credentials ...
session_regenerate_id(true);  // Discards the pre-login session record
```

Also set `session.use_strict_mode=1` so the runtime rejects uninitialized
session IDs.

## Detection leads

| Pattern | Check |
|---------|-------|
| `==` between a request value and a hash, token or password | Numeric-string or type coercion |
| `strcmp($request, ...) == 0` on PHP 7 | NULL-equals-zero bypass |
| `$$name`, `extract($_POST)` | Variable injection |
| `unserialize($request)` | Object injection; check `allowed_classes` |
| `preg_replace($request, ...)`, `/e` on PHP 5 | Pattern injection; code execution |
| `include`/`require` built from request data | File inclusion via wrappers |
| `system`, `exec`, `passthru`, `shell_exec`, backticks with interpolation | Command injection |
| `session_id($request)` or missing `session_regenerate_id` | Session fixation |
| `(int)` cast used as validation | Accepts leading-numeric strings |

---

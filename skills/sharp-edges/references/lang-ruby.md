# Ruby Sharp Edges

Ruby's metaprogramming and its Rails conventions make a request parameter a
short step from a method name, a class name or a SQL fragment. Version notes
refer to the Ruby or Psych release that changed the behavior; check the
deployed runtime.

## Dynamic dispatch and constant lookup

```ruby
eval(user_input)
object.send(user_input, *args)        # Reaches private methods too
object.public_send(user_input)        # Public methods only; still attacker-chosen
user_input.constantize                # Rails: any loaded constant
Object.const_get(user_input)
obj.instance_variable_set("@#{user_input}", value)
```

`send` bypasses visibility, so an attacker-chosen name can call `exit`,
`instance_eval` or a privileged helper. Allowlist the accepted names and map
them to methods, rather than filtering the input:

```ruby
ACTIONS = { "create" => :create, "update" => :update }.freeze
method = ACTIONS.fetch(user_input) { raise ArgumentError, "unknown action" }
object.public_send(method)
```

## YAML loading

```ruby
YAML.load(user_input)         # Psych 4+ (Ruby 3.1+): behaves as safe_load. Psych 3: full object instantiation.
YAML.unsafe_load(user_input)  # Unrestricted on every version
YAML.load_file(path)          # Same version split as load
```

On Psych 3 (bundled with Ruby up to 3.0), `YAML.load` instantiates arbitrary
Ruby objects and gadget chains through `Gem::Installer`/`Gem::Requirement`
reach code execution. Psych 4 made `load` an alias of `safe_load`, which
permits only basic types plus `Symbol` and rejects aliases unless
`aliases: true`. Legacy applications that upgrade often switch to
`unsafe_load` to keep working, which restores the hole.

**Fix:** call `safe_load` explicitly with the classes the document needs:

```ruby
YAML.safe_load(user_input, permitted_classes: [Date, Time], aliases: false)
```

## Mass assignment

```ruby
User.new(params[:user])                 # Rails < 4 without attr_accessible: any column
user.update(params[:user])
```

Rails 4+ raises `ActiveModel::ForbiddenAttributesError` for unpermitted
`ActionController::Parameters`, but plain hashes (`params.to_unsafe_h`,
JSON-decoded bodies) bypass that protection. Permit the writable attributes
explicitly:

```ruby
def user_params
  params.require(:user).permit(:name, :email)
end
```

Check that role, admin and owner columns are absent from `permit` lists.

## SQL injection

```ruby
User.where("name = '#{params[:name]}'")   # Interpolated
User.where(["name = #{params[:name]}"])   # Interpolated inside the array form
User.order(params[:sort])                 # order accepts raw SQL
User.where(name: params[:name])           # Bound
User.where("name = ?", params[:name])     # Bound
```

`order`, `pluck`, `group`, `select` and `joins` accept SQL strings; Rails 6+
raises for non-attribute arguments to `order`/`pluck` unless wrapped in
`Arel.sql`, so `Arel.sql(params[:sort])` is a deliberate bypass. Map sort
parameters to an allowlist of column names.

## Command injection

```ruby
`ls #{params[:dir]}`
system("ls #{params[:dir]}")
%x(ls #{params[:dir]})
IO.popen("ls #{params[:dir]}")

system("ls", params[:dir])              # Argument form: no shell
Open3.capture3("ls", params[:dir])
```

A single-string command runs through the shell when it contains
metacharacters. The multi-argument forms pass the arguments directly to
`exec`; the value is data.

## Regular expressions

```ruby
Regexp.new(params[:pattern])       # Attacker chooses the pattern: ReDoS
/^admin$/.match("admin\nuser")     # Matches: ^ and $ are line anchors in Ruby

/\Aadmin\z/                        # String anchors
Regexp.new(Regexp.escape(params[:q]))
```

Ruby's `^`/`$` match at line boundaries, so a multiline value passes an
"exact match" check. Ruby 3.2+ has a linear-time engine for many patterns and
`Regexp.timeout=`; attacker-controlled patterns can still be crafted outside
those guarantees.

## Symbol conversion of request data (Ruby < 2.2)

```ruby
params[:key].to_sym
```

Symbols were never garbage collected before Ruby 2.2; unbounded unique symbols
exhaust memory. Ruby 2.2+ collects dynamically created symbols. On current
runtimes this is a code-smell rather than a DoS, unless the symbols are
retained in a long-lived structure.

## Visibility is not access control

```ruby
class Secret
  private
  def sensitive_data = "secret"
end
Secret.new.send(:sensitive_data)  # Works
```

`private` restricts ordinary call syntax only. Any `send` with an attacker-
influenced name reaches private methods.

## Default arguments are re-evaluated

```ruby
def add_item(item, list = [])
  list << item
end
add_item(1)  # [1]
add_item(2)  # [2]: a new array each call
```

Unlike Python, Ruby evaluates the default expression per call, so a literal
`[]` is fresh. Sharing occurs only when the default refers to an existing
object (a constant, an instance variable) or the caller passes one in. Do not
apply Python's `nil`-sentinel rule here; do check whether mutating a passed-in
argument is part of the contract.

## ERB templates

```ruby
ERB.new(params[:template]).result(binding)   # <%= `id` %> executes
eval("\"#{params[:template]}\"")             # #{} interpolation executes
```

An attacker-controlled template is code. Keep templates in source and pass
untrusted values as data; for user-authored templates use a sandboxed engine
such as Liquid.

## Kernel#open and pipe strings

```ruby
Kernel.open("|#{params[:cmd]}") { |io| io.read }  # Runs a command (deprecated in 3.3, still present)
IO.read("|whoami")                                # Runs a command
File.open("|whoami")                              # Opens a file literally named "|whoami"
File.read("|whoami")
```

`Kernel#open`, `IO.read`, `IO.readlines`, `IO.foreach` and `IO.binread` treat a
leading `|` as a pipe. `File` methods do not. Ruby 3.3 deprecates the pipe
form with a warning; it is still executable. Use `File` methods for paths and
`IO.popen` with an argument array for intended subprocesses.

## Path traversal

```ruby
File.read("uploads/#{params[:filename]}")   # ../../etc/passwd
```

For a tree that untrusted users cannot modify between validation and open,
canonicalize and check the directory boundary with a separator:

```ruby
root = File.realpath(uploads_dir)
path = File.realpath(File.expand_path(params[:filename], root))
prefix = root.end_with?(File::SEPARATOR) ? root : root + File::SEPARATOR
raise SecurityError, "outside upload directory" unless path.start_with?(prefix)
File.read(path)
```

The separator prevents `/srv/uploads-private` from passing as inside
`/srv/uploads`. When attackers can rename or symlink concurrently, this
check-then-open is racy; use a trusted identifier lookup or
descriptor-relative opens with a no-follow policy.

## Equality methods

```ruby
"hello" == "hello"       # true: value
"hello".eql?("hello")    # true: value and type
"hello".equal?("hello")  # false: identity
1 == 1.0                 # true
1.eql?(1.0)              # false
```

`Hash` lookup uses `eql?` and `hash`, so `h[1]` and `h[1.0]` are different
keys even though `1 == 1.0`.

## Thread safety

```ruby
@counter = 0
10.times.map { Thread.new { 1000.times { @counter += 1 } } }.each(&:join)
@counter  # Often less than 10000
```

The GVL serializes bytecode execution, not compound operations; `+=` is a read,
an add and a write. Use `Mutex#synchronize` or `Concurrent::AtomicFixnum`.

## Detection leads

| Pattern | Check |
|---------|-------|
| `eval(`, `instance_eval(`, `class_eval(` with request data | Code execution |
| `.send(params`, `.public_send(params`, `.constantize`, `const_get(` | Method or class injection |
| `YAML.load(` on Psych 3, `YAML.unsafe_load(` | Object instantiation |
| `.new(params[` / `.update(params[` without `permit` | Mass assignment |
| `where("...#{`, `order(params`, `Arel.sql(params` | SQL injection |
| Backticks, `system("...#{`, `IO.popen("...#{` | Command injection |
| `Regexp.new(params`, `^`/`$` used as string anchors | ReDoS; multiline bypass |
| `ERB.new(params` | Template injection |
| `Kernel.open`, `IO.read` with request data | Pipe execution |
| `File.read("dir/#{params` | Path traversal |

---

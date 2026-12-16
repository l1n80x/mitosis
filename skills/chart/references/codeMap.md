# Code map

`<repo root>/.scratch/codemap/index.md` is the repository's code map: a locator
that lets every agent go straight to the code a task touches instead of
searching the codebase from scratch.

## Format

```markdown
**Commit:** <sha the entries reflect>

## <repo-relative path>

What the file implements, in one line.

- `symbol` — L<line>
```

One section per file. List the definitions a reader would look for:
entrypoints, public functions, validators and guards, and the types and
constants that carry documented bounds. Leave out tests, generated code and
vendored dependencies. Every path and line comes from reading the file.

## Keeping it current

Only the main agent that dispatches work writes the map: it brings the map up
to date for the code the work touches, then hands subagents the path.
Subagents read it and never write it, so parallel workers cannot overwrite
each other.

Use this host's existing capabilities; never hand-write the map. Re-map only
files changed since the recorded commit plus uncommitted ones, drop sections
whose files are gone, add the files the current work touches, then record the
current commit. Extend the map; never rebuild it from scratch.

## Reading it

Start from the files and lines it names. It is a locator, not evidence: read
the code it points to. It covers only what has been mapped, so something
missing from the map is not missing from the code.

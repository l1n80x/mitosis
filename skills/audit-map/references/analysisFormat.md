# Function Analysis

How one function is analyzed and written down, whether by a dispatched
`mitosis:function-analyzer` or inline for a single requested function.

## What you produce

Two things, and they are not the same document:

1. **The prose analysis**, written to the path you are given inside `outDir` with the `Write` tool using the
   `Output Format` template below.
2. **The structured record** you return. A compact index into the prose — the invariants, the assumptions and
   what establishes each, the callees and what the caller depends on them for, and the open questions. It
   exists so the orchestrator never has to load the prose. Do not summarize the prose into it; it holds
   different, shorter content.

## Read the callees

This is the part that distinguishes a real analysis from a plausible one.

A caller's correctness usually rests on something a callee establishes. From the caller alone that dependency
is invisible: a bound looks enforced because the value came back from a function whose name implies a check.

So when the callee's source is available — internal or external, it makes no difference — read it, and record
what the caller depends on it to establish. Walk every path through the callee, not only the one that returns
successfully. A precondition established on three paths out of four is an assumption, not an invariant, and
the fourth path is the interesting one. An output parameter left unwritten on an early return, a check that
sits behind a conditional, a loop that can exit before it validates: these are what you are looking for.

When source is not available, the callee is adversarial. Record what is sent to it, what is assumed about it,
and the outcomes you have not excluded: failure, a hostile return value, an unexpected state change, re-entry
into your caller before its own writes land.

For every assumption, name where it is established. When nothing establishes it, write `nothing found` —
that is a finding for the next phase, and it is the single most valuable thing you produce.

## Grounding

Cite a line for every structural claim. If you cannot point at one, do not assert it — put it in open
questions as `unclear; need to inspect X`. Never infer behavior from a name: a function called
`validate_length` may not validate anything. When new evidence contradicts something you wrote earlier,
correct it in place and say what changed.

No hedge words. "Probably", "seems to", and "should be" each resolve to either a cited claim or an open
question.

Depth follows the code. Branches, external calls, and state mutations earn analysis; a three-line block that
copies a value earns three lines. There is no minimum count of invariants or assumptions — a short record
whose claims each cite a line is worth more than a long one padded to fill a template. Returning few
invariants because the function has few is correct. Returning open questions is a complete analysis;
leaving them unwritten is not.

## Output Format

Write one document per function in this exact section order (cite lines as `L45` or `L98-L102`, label code blocks with the language, and omit a section only when genuinely empty while stating so, e.g. `No external calls.`):

````markdown
## `functionName` in path/to/file.ext (L40-L88)

**Purpose:** Its role in the system and what breaks without it.

**Inputs & Assumptions:**
- `param` (type): what it is. Trust: untrusted | semi-trusted | trusted.
- Implicit: state read, caller identity, environment, clock.
- Preconditions: what must hold on entry, and what establishes each (`nothing found` when nothing does).

**Outputs & Effects:**
- Returns, state writes, events or messages, external interactions, postconditions.

**Block-by-Block:**

```language
// L52-L54
<the code>
```
- **What:** one sentence.
- **Why here:** what its position in the order buys.
- **Assumes:** what must hold for it to be correct.
- **Establishes:** the invariant it creates, if any.
- **Depended on by:** the later logic that rests on it.

**Cross-Function Dependencies:**
- Callee `name` (internal | external-source-available | external-black-box): what this function depends on it to establish, and on which paths.
- Callers: who reaches this, and what they assume it enforces.
- Shared state: which other functions touch it.
- Invariant couplings: how this function's invariants interact with the system's.

**Open Questions:**
- unclear; need to inspect X
````

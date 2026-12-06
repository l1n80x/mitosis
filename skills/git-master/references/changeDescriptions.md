# Writing Self-Contained Commit and PR Descriptions

Read this reference when authoring or reviewing commit messages and pull request bodies in `/mitosis:git-master`, `/mitosis:work`, and `/mitosis:ship`.

## 1. Purpose: Permanent Institutional Memory
A commit or PR description is a permanent, searchable public record in version control. It must communicate two things without requiring the reader to read the entire diff or access ephemeral `.scratch/` files:

1. **What** change is being made? Summarize the major functional or structural changes so future searchers immediately grasp the scope.
2. **Why** are these changes being made? Capture the problem context, design trade-offs, adjudicated `Rulings`, rejected obvious alternatives, and any `mitosis:` simplicity ceilings.

Reading source code shows *what* the software does today, but rarely reveals *why* a constraint existed—which determines whether future engineers can safely move [Chesterton's fence](https://abseil.io/resources/swe-book/html/ch03.html#understand_context).

## 2. The First Line
- **Short, specific summary of *what* is being done.**
- **Complete, standalone imperative sentence** (or Conventional Commit `<type>(<scope>): <imperative summary>` when project rules use Conventional Commits).
- **Followed by a blank line.**

The first line is what appears in `git log --oneline` and history searches. It must stand alone so a reader skimming commit history understands how this commit differs from every other commit without opening the body.

## 3. Informative, Self-Contained Body
Fill in the context a reviewer and future maintainer need to understand the change holistically:
- **Problem & Motivation (Why)**: What broken invariant, user requirement, or bottleneck prompted this change?
- **Approach & Rulings**: Why is this approach better than the alternatives? When an effort ticket recorded key `Rulings` or white-model comparisons in `.scratch/<effort>/`, distill the winning rationale directly into the body—external links or untracked `.scratch/` files will not exist for future readers.
- **Shortcomings, Trade-offs & Ceilings**: Explicitly note any deliberate limitations, accommodations for incremental refactoring, or `mitosis:` simplicity ceilings and their upgrade triggers.
- **Supporting Evidence**: Include issue/ticket identifiers, benchmark deltas, or migration notes where relevant.

## 4. Bad vs. Good Examples
### Bad Descriptions (Never Use)
- `"Fix bug"` — What bug? What was the root cause and how was it fixed?
- `"Fix build"` / `"Address review findings"` / `"Update code"` — Describes the author's workflow activity, not the change to the system.
- `"Moving code from A to B"` / `"Phase 1"` / `"Add convenience functions"` — Fails to state what capability moved or why.

### Good Description: Functionality Change
```text
feat(rpc): remove size limit on RPC server message freelist

Servers handling bulk payloads allocate large message buffers that were
previously discarded after each call because they exceeded the 64 KB
freelist cap, causing high GC pressure under burst load.

Allow the freelist to retain buffers of any size and add a background
sweeper that releases idle freelist entries gradually so idle servers
return memory to the OS.
```

### Good Description: Incremental Refactoring with Known Shortcomings
```text
refactor(scheduler): inject TimeKeeper into Task for Now() and TimeStr()

Add a Now() method to Task backed by an injected TimeKeeper so OOMCandidate
no longer reaches through Task.borglet() just to read the current time.

Allowing Task to expose Now() is an intermediate step toward severing the
dependency on Borglet. Callers should eventually take a TimeKeeper directly,
but routing through Task keeps this slice small without touching 40 callers
at once.
```

## 5. Re-Verify Description Before Landing or Shipping
Changes often evolve significantly during review fix rounds (`Round >= 2` in `/mitosis:work` or Step 3 in `/mitosis:ship`). Always re-read and update the commit or PR description *after* review fixes land so the final recorded message matches the code that actually ships.

# Context Provenance & Gold-Standard Anchoring

Operational reference for **Lens 0** in `SKILL.md` — answering *"How is the
model supposed to know what I mean?"* before writing a prompt.

## 1. The Cold-Start Engineer Test

Picture a capable senior engineer dropped cold in front of an open terminal on
your repo with zero prior context and handed a note saying *"Fix the bug with
the upload."* Models never reply *"What upload?"* — they reply *"On it!"* and
invent an interpretation.

Every piece of information an agent uses comes from only four places:
1. **Training weights**: public languages, standard protocols, common algorithms — never waste prompt tokens re-explaining these.
2. **Codebase & local `AGENTS.md` / `CLAUDE.md` trails**: directory-level dev/test/UI-preview commands, types, and existing implementations — **point** to them; never copy-paste `how-to` instructions that `AGENTS.md` already provides.
3. **Current context window & attachments**: tool outputs, raw error logs, UI/chat screenshots, diagnostic report IDs.
4. **Your prompt**: must supply *only* the missing delta — exact entry-point directories/files, the **gold-standard exemplar**, unspoken architectural constraints, and the target outcome.

## 2. Four High-Leverage Provenance Moves

- **Gold-Standard Anchoring**: When fixing or extending one surface (e.g., Web UI message queuing) where another surface in the repo already works cleanly (e.g., CLI queuing), open the prompt with:
  > *"First inspect `<path/to/cli/queue>` — treat its state-transition mechanism (not its terminal formatting) as the gold standard, then bring `<path/to/web/queue>` to parity."*
- **Load-Bearing vs Peripheral Split**: Separate unshakable foundations (wire protocols, lifecycle/sleep-wake state machines, storage schemas, auth/path confinement) from peripheral edges (CSS spacing, copy). Demand strict invariant checks on load-bearing code while leaving peripheral presentation unmicromanaged.
- **Branching When Paths Are Absent**:
  - *Code task on an unmounted/unprobed repo* -> emit a **One-Two Punch** instead of inventing fake file paths:
    1. **Punch 1 (Locate & load context)**: short read-only search prompt to locate the target handler/asset, identify any working sibling exemplar, and pull sibling `AGENTS.md` rules into the context window.
    2. **Punch 2 (Execute)**: tight mutation prompt anchored to Punch 1's findings.
  - *Non-code analytical / research / writing task* -> skip codebase probes and point directly at raw domain tables, primary documents, or attached artifacts.
- **Attachments & Diagnostic Bundles Over Paraphrasing**: Point to raw screenshots, crash report IDs, or auto-generated debug dumps directly rather than summarizing visual bugs or design threads in lossy prose.

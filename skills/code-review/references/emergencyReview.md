# Emergency Reviews

Read this reference when evaluating an emergency bypass claim or expediting an active production incident fix.

## 1. Genuine Emergency Criteria

### Qualifying emergencies

An emergency change is a **small, focused change** that:

- Allows a major launch to continue instead of rolling back,
- Fixes a defect significantly affecting users in production,
- Handles a pressing legal requirement, or
- Closes an active, high-impact security vulnerability.

### Non-qualifying exclusions

The following are **never** emergencies and must not bypass normal code-health standards:

- Wanting to ship this week rather than next week without a hard external commitment.
- Having worked on a feature for a long time and wanting it merged immediately.
- Reviewers being in another timezone or offline, or Friday end-of-day convenience.
- Soft deadlines or release-train cutoffs where missing the cutoff merely shifts a feature to the next cycle. (Repeatedly forcing half-reviewed changes in before release cutoffs is a primary driver of runaway technical debt.)
- Rolling back a change that broke the build or tests (rollbacks are routine recovery, not an excuse to check in broken forward fixes).

### Hard deadline boundary

A **hard deadline** means something disastrous happens if missed (e.g., breaching a binding contractual obligation, missing an annual hardware manufacturing ROM freeze, or catastrophic market failure). Almost all internal schedule targets are **soft deadlines**—they matter for planning, but never justify sacrificing code health.

## 2. Incident Turnaround

In genuine emergencies *only*, review prioritizes total turnaround speed and functional correctness (*does this change actually resolve the emergency without introducing a worse outage?*) over broader code-health refactoring. Keep the change strictly scoped to mitigating the active incident rather than bundling unrelated edits.

## 3. Post-Incident Follow-Up

After the emergency is resolved, the emergency change must undergo a thorough follow-up review against [reviewChecklist.md](reviewChecklist.md) and cleanup so temporary shortcuts do not calcify into permanent codebase decay.

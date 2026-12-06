# Report Generation

## Report fields

Organize the report around the actual change and supported findings. Scale detail
to consequence and unresolved evidence; combine sections that would repeat the
same material.

| Section | Information |
|---|---|
| Summary | Findings by severity, recommended action and principal unresolved concerns |
| Reviewed target | Baseline/target revision IDs or identified snapshots; exact comparison command; included staged, unstaged and untracked scope; changed-file inventory and exclusions |
| Findings | Severity, location, changed behavior, attack scenario, impact, evidence, confidence and remediation, as detailed below |
| Verification and coverage | Flows, callers, dependencies and boundaries traced; tests inspected; commands run and results; unexamined paths and their effect on the conclusion |
| Follow-up | Actions warranted by findings, verification gaps, migration needs or residual risk; distinguish before-merge work from later improvements |

Add relevant history, before/after code, dependency graphs or appendices where
they explain a claim. Report measured statistics with their tool, inputs and
denominator. File/test/caller counts describe inventory, not execution coverage,
traversal depth or severity. Keep inspection priority, severity, confidence and
coverage distinct.

### Each finding

- **Title and severity:** the defect and its supported consequence.
- **Location:** `path/to/file:line`, with commit or reviewed snapshot identity.
- **Change and root cause:** before/after behavior, violated invariant or trust
  boundary, and relevant historical protection or regression evidence.
- **Attack scenario:** attacker privileges, reachable entry point, required state,
  concrete calls or parameters, state transitions and resulting harm.
- **Blast radius:** reachable callers, resources and affected boundaries, including
  protections elsewhere that limit the consequence.
- **Evidence and confidence:** source facts, inspected tests, executed checks and
  remaining assumptions. Identify a static scenario or unexecuted PoC as such;
  state unavailable history when it matters.
- **Remediation:** a specific correction direction or code change, with verification
  needed to confirm it.

Use syntax-highlighted code only where the exact code supports the claim.
Recommendations do not authorize remediation, merging or publication.

### Optional CVSS scoring

When a stakeholder or tracker explicitly asks for CVSS scoring on an exploitable
security weakness, emit a canonical 11-metric `CVSS:4.0/AV:.../AC:.../AT:.../PR:.../UI:.../VC:.../VI:.../VA:.../SC:.../SI:.../SA:...`
vector with a per-metric justification table and a direct calculator link
(`https://www.first.org/cvss/calculator/4.0#<vector>`):

- Never hand-calculate the numeric score; CVSS v4.0 uses FIRST.org's lookup table rather than a closed formula.
- Refuse CVSS vectors for non-exploitable code-quality or design findings, and surface any CVSS v3.1 input terms (`Scope`, `UI:R`) explicitly before translating (`UI` splits into `N`/`P`/`A`).
- Put deployment prerequisites and race conditions in `AT`, keeping `AC` strictly for security-mechanism evasion (`ASLR`, `DEP`, target-specific secrets).
- Score components dedicated to the vulnerable system in `VC`/`VI`/`VA`, reserve `SC`/`SI`/`SA` for distinct subsequent systems (such as a victim browser in XSS or sibling guests in a VM escape), and mark ambiguous impact metrics with `[ASSUMED]`.

## File naming and location

1. Use the requested path or the project's existing review-artifact convention.
2. Otherwise, for an authorized project report, use
   `<project-root>/.scratch/reviews/`, outside installed plugin directories.
3. Outside a project, use a user-approved report directory. Private findings must
   not be redirected to the Desktop or another shared location by default.
4. For a read-only request, return the complete report in chat without saving.

Default filename:

```text
<PROJECT>_REVIEW_<YYYYMMDD-HHmmss>_<unique-suffix>.md
```

Redact credentials and unnecessary personal data before persistence. Create the
report exclusively, for example with Python's `open(path, 'x')`; retry a fresh
suffix on collision. If the requested path already exists, ask for overwrite
approval or propose a fresh sibling. An audit request does not authorize replacing
prior evidence.

If creation fails because of permissions, authorization or unavailable storage,
use another location only when authorized; otherwise return the complete report
in chat and state that it was not saved. Return an absolute saved path only after
creation succeeds, alongside a concise summary of findings, recommendation and
material verification limits.

## Stakeholder adaptation

When a tracker issue, PR comment or executive summary is requested, adapt the
saved report for that audience while preserving evidence, severity and coverage
limits; a shorter form must not drop a finding's preconditions or verification
status. Installation of tooling, upload and issue publication remain separately
authorized actions.

---

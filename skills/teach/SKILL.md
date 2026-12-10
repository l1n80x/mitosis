---
name: teach
description: >-
  Builds and tracks a multi-session interactive learning curriculum with
  lessons, exercises, and mastery records on disk. Use when the user wants
  progressive, structured mastery of a technical subject across sessions. NOT
  for quick one-turn explanations in chat or mapping an unfamiliar repository
  (mitosis:audit-map).
disable-model-invocation: true
argument-hint: "[<topic | next | review>]"
---

# Teach

The user intends to learn a topic over multiple sessions. Before creating or
writing any curriculum files, check whether the current working directory is a
non-curriculum source Git repository (for example, contains `.git` plus source
manifests or code directories without an existing `MISSION.md` + `lessons/`
workspace): if so, prompt to use or create an isolated teaching directory (such
as `.scratch/learn-<topic>/` or a user-chosen path) so `MISSION.md`,
`RESOURCES.md`, and `lessons/` never pollute a code repository root.

Inside the confirmed teaching workspace, workspace paths (`./lessons/`,
`./reference/`, `./learning-records/`, `./assets/`) resolve from that workspace
directory while `*-FORMAT.md` links resolve from this skill's directory:

- `MISSION.md`: why the user wants this topic; grounds all teaching. Format: [MISSION-FORMAT.md](./MISSION-FORMAT.md).
- `RESOURCES.md`: high-trust sources that ground lessons. Format: [RESOURCES-FORMAT.md](./RESOURCES-FORMAT.md).
- `./lessons/*.html`: one self-contained HTML lesson per file, `0001-<dash-case-name>.html`, numbers incrementing.
- `./reference/*.html` and optional `GLOSSARY.md`: compressed learnings (cheat sheets, reference algorithms, syntax, poses, glossaries) designed for quick reference and printing; when a canonical Markdown glossary is maintained, follow [GLOSSARY-FORMAT.md](./GLOSSARY-FORMAT.md).
- `./learning-records/*.md`: `0001-<dash-case-name>.md`, non-obvious lessons and insights that may be revised later or drive future sessions; used to locate the zone of proximal development. Format: [RECORD-FORMAT.md](./RECORD-FORMAT.md).
- `./assets/*`: reusable components shared across lessons.
- `NOTES.md`: user preferences and working notes.

## Philosophy

Deep learning needs **knowledge** from high-trust resources, **skills** acquired
through relevant interactive lessons built on that knowledge, and **wisdom** from
other learners and practitioners. Find sources adequate for the next lesson and
cite the claims they support; a large resource collection is not a prerequisite
for starting. Topics differ in mix: theoretical physics leans on knowledge, yoga
on skills.

Separate **fluency strength** (in-the-moment retrieval) from **storage strength**
(long-term retention). Fluency gives an illusory sense of mastery; storage
strength is the goal, built through desirable difficulty: retrieval practice,
spacing, and interleaving related topics in skills practice.

## Mission

Every lesson serves the user's learning goal. Reuse a clear goal from the request
or existing `MISSION.md`; a missing file alone is not a reason to interview. Ask
when uncertainty would change what to teach. When goals change, confirm the new
direction, update `MISSION.md`, and record consequential learning implications.

## Zone of proximal development

Each lesson should feel challenging by just enough. When the user does not name
a topic, read the learning records, weigh them against the mission, and teach the
most relevant thing that fits the zone.

## Lessons

Each lesson has a coherent learning objective tied to the mission and an
observable opportunity to apply it. Keep the material manageable for this learner.
Use readable typography and layout, linking relevant lessons and reference
documents. Recommend a primary source where it supports the next learning step,
and invite follow-up questions. Open the file for the user with a CLI command
when possible.

Teach the knowledge the task requires, citing consequential factual claims,
contested explanations and external techniques. Alternate explanation and
practice when feedback reveals a gap: quizzes and light in-browser tasks, or
guided real-world steps (yoga poses, exercises). Make feedback timely and
automatic where useful. Quiz alternatives should be plausible and similarly
specific; vary which option position holds the correct answer across questions,
and avoid wording, ordering, or formatting that reveals the answer. Equal word or
character counts are not required.

For systems or flows with three or more moving parts, **build diagrams
incrementally**: draw a staged sequence where each diagram redraws the previous
step and adds one component or edge (`A -> B`, then `+ C`, then `+ feedback
edge`) so the learner watches the mechanism assemble, reserving the single
all-at-once diagram for `./reference/`.

Anchor concrete mechanisms in **canonical vocabulary**: pair the learner's
working description with established field terms, and when genuine structural
isomorphisms exist in `1–3` neighboring disciplines (skipping cross-field
analogies on pure syntax or physical drills where they add noise), name both what
transfers and where the analogy breaks — citing only primary sources verified to
use each term in that exact sense.

## Assets

Lessons are built from reusable components in `./assets/`: stylesheets, quiz
widgets, simulators, diagram helpers. Read `./assets/` before authoring and build
from what is there; write anything new and reusable as a component and link it.
A shared stylesheet is the first component every workspace earns, so lessons read
as one course.

## Reference documents

Reference documents serve repeated lookup. Create or update them when a lesson
introduces material worth retrieving: syntax and snippets, algorithms and
flowcharts, pose sequences, routines or glossaries. Reuse existing references
rather than creating a separate sheet for every lesson. Keep terminology
consistent and clarify genuine ambiguities.

## Wisdom and community

Wisdom comes from testing skills outside the learning environment. When a
question needs wisdom, attempt an answer and then point to a **community**: a
forum, subreddit, class or local group with a good reputation. Respect a stated
preference not to join one.

## Notes

Record how the user wants to be taught and anything to keep in mind in
`NOTES.md`, and consult it when designing lessons.

# Anti-slop frontend

Covers **Track A — Brand Conversion Stages** (hero-led landing pages, brand storefronts, portfolios, long-form visual feature showcases, and brand/marketing redesigns) and **Track B — Content Publishing Surfaces** (immediacy-led news fronts, blogs, documentation hubs, directory/search indexes, minimalist resumes/CVs, and publishing redesigns). **Track C — Operational Native Apps** (dashboards, data tables, multi-step forms, code editors, native mobile/desktop, and realtime collaboration UIs) belong to their own systems (Fluent, Carbon, Polaris, TanStack Table, Monaco, HIG, Material); say so and route operational or native surfaces through Track C in [SKILL.md](../SKILL.md).

## 1. Read the brief

Signals, in order:
- **Surface track**: distinguish Track B (Content Publishing Surfaces — immediacy is the point: news front, blog, directory/search index, documentation hub, or minimalist resume/CV opening directly into masthead + live content at `y = 0` without a `100vh`/`100dvh` marketing banner) from Track A (Brand Conversion Stages — a spatial hero is earned: SaaS / consumer / agency / event landing, brand storefront, developer / designer portfolio, long-form visual feature showcase, or preserve-vs-overhaul brand redesign).
- **Aesthetic tone**: explicit style, mood, era, or restraint vibe words ("minimalist", "Linear-style", "Awwwards", "brutalist", "funky", "editorial", "premium consumer", "Apple-y", "serious B2B", "glassy"); linked references and screenshots.
- **Target audience**: procurement panel, design-conscious consumer, recruiter, reader, or developer.
- **Brand baseline**: existing brand assets and tokens.
- **Quiet constraints**: accessibility-first, public sector, regulated, trust-first commerce, kids — these override aesthetic preference.

Honor explicit style, era, or restraint requests wholeheartedly; when the
aesthetic is open, derive palette, contrast, and layout rhythm from the
subject's real materials, environment, and audience rather than category
reflexes. Match visual effects to the subject kind: shader grounds, WebGL
scenes, pulsing diagrams, and dark hero stages belong on technical subjects
(`software`, `AI`, `developer tools`, `gaming`, `fintech`, `technical hardware`),
whereas cafes, bakeries, hotels, shops, studios, services, and non-technical
physical products stay WebGL-free and lead with real photography, flat tokens,
and typography.

State the read in one line before any code:

> Reading this as: \<surface track> (\<page type>) for \<audience>, with a \<vibe> language, leaning toward \<design system or aesthetic family>.

Ask one focused question only when plausible readings lead to materially
different designs ("closer to Linear-clean or Awwwards-experimental?").

Defaults to reach past: AI-purple or dark-slate neon glows, automatic warm
beige/cream + rust/terracotta reflexes triggered merely by *"artisanal"*,
*"craft"*, *"food"*, *"warm"*, or a vintage decade, centered hero over a dark
mesh, mechanical `50/50` split hero + bottom `3–4` column KPI strip,
display-serif + generic-sans autopilot, three equal feature cards, glassmorphism
everywhere, infinite micro-animations, Inter + slate-900.

## 2. Three dials

`DESIGN_VARIANCE` (1 symmetry → 10 artsy chaos), `MOTION_INTENSITY` (1 static →
10 cinematic), `VISUAL_DENSITY` (1 art gallery → 10 cockpit). Baseline `8 / 6 / 4`
unless the read overrides; overrides happen conversationally. When also generating
candidate tokens with `search.py --design-system`, pass `--variance`, `--motion`,
and `--density` — except when `MOTION_INTENSITY` is `1-3` (`:hover` / `:active`
CSS-only), where `--motion` must be omitted because `--motion 1..3` still attaches
a `Subtle`-tier GSAP ScrollTrigger snippet.

| Read | VARIANCE | MOTION | DENSITY |
|---|---|---|---|
| minimalist / clean / calm / editorial / Linear-style | 5-6 | 3-4 | 2-3 |
| premium consumer / Apple-y / luxury / brand | 7-8 | 5-7 | 3-4 |
| playful / Dribbble / Awwwards / experimental / agency | 9-10 | 8-10 | 3-4 |
| landing page / portfolio / marketing (default) | 7-9 | 6-8 | 3-5 |
| trust-first / public sector / regulated / accessibility-critical | 3-4 | 2-3 | 4-5 |
| developer portfolio | 6 | 5 | 4 |
| editorial / blog | 6 | 4 | 3 |
| redesign, preserve | match existing | match existing | match |
| redesign, overhaul | choose from new brief | choose from new brief | choose from new brief |

- **VARIANCE** 1-3: symmetrical 12-col grid, equal paddings, centered. 4-7:
  `margin-top: -2rem` overlaps, mixed aspect ratios, left-aligned headers over
  centered data. 8-10: masonry, fractional grids (`2fr 1fr 1fr`), large empty
  zones (`padding-left: 20vw`). On mobile, asymmetric layouts collapse to readable
  arrangements.
- **MOTION** 1-3: `:hover` / `:active` only. 4-7: explicit compositor-safe
  `transition-property: transform, opacity` (`0.3s cubic-bezier(0.16, 1, 0.3, 1)`,
  never `ease-in`, `transition: all`, or `will-change: all`), `animation-delay`
  cascades. 8-10: scroll-triggered reveals, parallax, scroll-driven animation
  (CSS `animation-timeline` or GSAP ScrollTrigger), Motion hooks.
- **DENSITY** 1-3: `py-32` to `py-48` section gaps. 4-7: `py-16` to `py-24`.
  8-10: tight padding, 1px lines instead of cards, `tabular-nums` on all numbers
  (or `font-mono` when monospace is already one of the `<= 2` project fonts).

## 3. Design foundation

If the brief requires a named design system, use its official components and
supported customization; a visual reference alone is not a requirement to
install that system. Check compatibility with the existing stack, brand and
accessibility needs before adopting it.

| Brief reads as | Reach for |
|---|---|
| Microsoft / enterprise SaaS | `@fluentui/react-components` or `@fluentui/web-components` |
| Google-ish, Material-flavored | `@material/web` + Material 3 tokens |
| IBM-style B2B analytics | `@carbon/react` + `@carbon/styles` |
| Shopify app surfaces | Polaris web components / Polaris React (required in Shopify admin) |
| Atlassian / Jira-style | `@atlaskit/*` + `@atlaskit/tokens` |
| GitHub-style devtool / community | `@primer/css`; `@primer/react-brand` for marketing |
| UK public sector | `govuk-frontend` |
| US public sector / trust-first | `uswds` |
| Fast local-business / agency MVP | Bootstrap 5.3 |
| Modern accessible React foundation | `@radix-ui/themes` |
| Modern SaaS owning its components | shadcn/ui (`npx shadcn@latest add ...`), never shipped in default state |
| Tailwind-based SaaS / AI marketing | Tailwind v4 utilities + `@theme` / `dark:` |

Install commands and canonical docs: [designSystems.md](designSystems.md).
Aesthetics without an official package (glassmorphism, bento, brutalism,
editorial, dark tech, aurora gradients, color-blocking, kinetic type) are built
with native CSS + Tailwind + a maintained component library; comments say what
is borrowed. Apple Liquid Glass on the web is a `backdrop-filter` approximation
and is labeled as such.

## 4. Build

Stack defaults, `<= 2`-font / `3`-size body scale, color spectrum, hero and nav
mechanics, anti-clutter chrome, interactive states, art-directed assets, copy,
motion and performance rules: [craftDefaults.md](craftDefaults.md). Load it once
the read and dials are settled; it is the working reference while coding.
On Track A surfaces, consult spatial hero and interaction pattern names in
[patternVocabulary.md](patternVocabulary.md) and scroll-pin skeletons in
[scrollSkeletons.md](scrollSkeletons.md) (Track B surfaces skip hero stages and
scroll-hijacks).

## 5. Generic tells

Judge in context; remove what adds no information, not every familiar pattern.

- Visual: outer neon glows, oversaturated accents, gradient text on large
  headers, muddy full-screen dark scrims over hero imagery, custom cursors
  without a clear benefit, collapsing into generic three-column card rows right
  after an ambitious opening screen.
- Type: Inter or display-serif + generic-sans by default, loading a 3rd
  monospace font solely for prices/timers, inventing intermediate `20–24px` body
  steps, oversized `.lead` paragraph splits or caption-shrunk body lists,
  tracked-out `ALL CAPS` micro-labels, mechanical `<br><em>` italic headline
  splits, `< 13px` text above the fold, oversized H1s in place of hierarchy,
  serif on dashboards.
- Content: first-generation slop words ("Elevate", "Seamless", "Reimagined",
  "Unleash", "Next-Gen", "Delve", "Tapestry", "Bespoke", "Robust", except literal
  trade terms such as "seamless knit" or the client's own brand name) and stock
  openers ("In today's fast-paced world", "Whether you're A or B", "It's not just
  X, it's Y"); second-generation tells including self-applied virtue words
  ("honest", "calm", "quiet", "thoughtful", "intentional", "genuinely", "actually"),
  repeated contrast frames ("rather than", "instead of", "without the"; cap `<= 2`
  per page), repeated two-fragment ("Twelve rooms. Three ways to stay."; cap `<= 1`)
  or number-pair headings, `-ing` riders tacked onto facts (", ensuring a smooth
  start"), default-cast names ("John Doe", "Sarah Chan", "Priya", "Marcus", "Amara
  Okafor", "Lena M.", "Acme", "Nexus", "SmartFlow", "Fieldnote", "Kestrel",
  "Halcyon", "Brightloop", "Lumen", "Apex", "Vertex"), poetic footer sign-offs,
  vague CTA labels ("Learn more", "Discover", "Explore", "Click here"),
  invented street numbers/postcodes/real-format phones (use `.example` for
  placeholder contacts), fake-precise numbers, and guessed image URLs or local paths.
- Decoration: reflexive `.eyebrow`/`.kicker` slogans or `"Location · Batch ·
  Status"` filler; hero micro-meta ("Brand · No. 01") without real release
  context; non-interactive decorative badges, chips, or category tags above
  headings, over images, or inside cards; `3–4` column hero KPI/spec strips;
  "001 · Capabilities" / `[ 01 / 04 ]` / Roman numeral prefixes outside genuine
  sequences; colored status dots or synthetic `"LIVE"` dots without a real state;
  italic words, rotated edge text and grid lines as fake craft; micro-sentences
  defending why a section exists; invented photographer credits; scarcity
  counters as decoration; reflexive secondary ghost/underlined CTA pairs; walls
  of bordered buttons for mode/size/filter choices; heavy borders around every
  value; nested `card-in-card` cages; scroll cues where continuation is obvious.
- Em-dashes as a repeated flourish; straight ASCII quotes in testimonials.

## 6. Redesigns

Detect the mode first: greenfield (no site, or overhaul approved), preserve
(modernise without breaking the brand), overhaul (new visual language on existing
content and IA). If ambiguous ask once: "preserve the existing brand, or start
visually from scratch?"

Audit before touching: brand tokens (colors, type stack, logo treatment, radii);
information architecture (page tree, nav, conversion paths); content blocks doing
work vs filler; signature patterns to preserve; slop and perf traps to retire; the
existing site's dial reading; SEO baseline (ranking pages, meta, structured data,
OG cards), the largest redesign risk.

Preserve unless asked otherwise: IA, slugs, anchor IDs and nav labels; existing
brand colors (a purple brand stays purple); copy voice; accessibility wins;
analytics hooks. Modernisation levers in order, stopping when the brief is
satisfied: typography refresh; spacing and rhythm; color recalibration; motion
layer; hero and key-section recomposition; full block replacement only for
unsalvageable blocks. Never changed silently: route slugs, primary nav labels,
form field names or order, logo or wordmark, legal / consent / cookie copy.

When maintaining a block library is in scope, use `blocks/<category>/<name>.md`
and the schema in [blockLibrary.md](blockLibrary.md); reuse
an existing project library first.

## 7. Pre-flight

1. **Opening viewport fit**: verify the opening viewport matches the surface
   track — Track B immediacy-led news, blogs, docs, directories, and minimalist
   CVs open directly into masthead + live content at `y = 0` with zero
   `100vh`/`100dvh` marketing banner or scroll-hijack; Track A hero-led pages
   stage a bold non-`50/50` composition bleeding to `y = 0` with zero bottom KPI
   strip; requested functionality, content, and brand remain intact.
2. **Visual hierarchy**: verify `<= 2` font families, `<= 3` body font-size
   steps (`4` only on dense multi-column tables; hero `<h1>` and navbar wordmark
   exempt), zero `< 13px` text above the fold, uniform paragraph/list scale,
   sentence-case UI labels, coherent palette and spacing, and zero decorative
   eyebrow, chip, or `card-in-card` clutter.
3. **Copy integrity**: verify user-supplied copy is preserved verbatim,
   benefit-led whole headings are clear and grammatical (zero mechanical
   `<br><em>` splits), CTAs stay consistent (`<= 1` primary CTA per content
   section unless two genuinely distinct workflows exist; non-button selection
   controls for mode/filter/size switches), claims are sourced or labeled, and
   imagery, links, fonts, and dependencies resolve cleanly.
4. **Interactive states**: verify loading, empty, error, active, and applicable
   stateful views hold; labels, focus, keyboard, WCAG AA contrast, `>= 40–44px`
   hit areas, zoom, explicit `ease-out` transitions (never `transition: all` or
   `ease-in`), and `prefers-reduced-motion` (kinetic headlines legible at rest)
   hold; zero clipping at narrow widths or in any supported theme; motion
   matches its promise and cleans up.
5. **Rendered viewport critique**: exercise the actual page (preferring the
   production/static build over a dev-server shell for final sign-off when a
   build step exists) and changed flows. Verify `<html lang>` and a focus-visible
   skip link (`Skip to content`) are present, every requested web font (including
   italic weights when used) actually loads (`document.fonts`), and zero visual
   slots render empty. When browser or screenshot tools are available, serve over
   local HTTP, capture `1440x900` desktop opening + scrolled below-the-fold views,
   `390x844` mobile views, and a `320px` narrow-width overflow/collision check,
   and inspect the rendered screenshots directly for equal content edges,
   single-line desktop navigation, clean scrolled header separation, zero
   section-to-section overlap (`collide`) on mobile, visible primary CTAs on short
   `< 700px` screens, and sustained top-to-bottom pacing down to the footer;
   apply fixes in a focused pass. Record exercised commands, screenshots, or
   results, and report unavailable checks.

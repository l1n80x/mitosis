---
name: ui-design
description: >-
  Designs, builds, and critiques web, mobile, and desktop interfaces across
  brand pages, editorial sites, and dense apps. Use when creating or reviewing
  components, layouts, dashboards, design tokens, accessibility, or
  interactive data views. NOT for headless offline plotting scripts without a
  UI or automated review-fix loops (mitosis:code-improver).
argument-hint: "[<page | component | path>]"
---

# UI design

Surface-aware UI design, implementation, and review spanning brand conversion, content publishing, operational apps, and a local database of 89 styles (80 searchable), 194 color palettes, 74 font pairings, 194 product types, 141 UX guidelines, 105 curated icon entries, 20 GSAP motion presets, and 25 chart types across 23 stacks, queried through a bundled script.

Use priorities to direct attention, not as calibrated severity scores. Apply platform requirements to the relevant platform; numeric layout and motion suggestions are starting points to test, not universal acceptance gates. Task requirements and an existing design system take precedence over database defaults.

## 1. Surface classification

Route every request by UI surface before choosing layout geometry, spacing scales, or aesthetic defaults so marketing layout biases never leak into content publishing or dense operational interfaces:

| Track | Target surfaces | Entry references |
|-------|-----------------|------------------|
| **Track A — Brand Conversion Stages** | Hero-led landing pages (SaaS, consumer, agency, event), brand storefronts, portfolios, long-form visual feature showcases, and brand/marketing redesigns | [references/marketingTaste.md](references/marketingTaste.md) + leaf craft references + database CLI |
| **Track B — Content Publishing Surfaces** | Immediacy-led news fronts, blogs, documentation hubs, directory/search indexes, minimalist resumes/CVs, and their redesigns | [references/marketingTaste.md](references/marketingTaste.md) (`#1`, `#2`, `#6`, `#7`) + [references/craftDefaults.md](references/craftDefaults.md) + database CLI |
| **Track C — Operational Native Apps** | Authenticated SaaS shells, admin consoles, analytics dashboards, data tables, multi-step forms/checkouts, code editors, realtime collaboration UIs, mobile (`SwiftUI`, `Jetpack Compose`, `Flutter`, `React Native`), desktop (`WPF`, `WinUI`, `JavaFX`, `Avalonia`, `Uno`, `UWP`, `PySide6/Qt`) | database CLI + [references/quick-reference.md](references/quick-reference.md) (+ [references/pro-rules.md](references/pro-rules.md) on native/mobile only) |

- **Track A**: Load [references/marketingTaste.md](references/marketingTaste.md) first to map the brief into dials (`DESIGN_VARIANCE`, `MOTION_INTENSITY`, `VISUAL_DENSITY`), stage an earned non-formulaic spatial hero (`Monumental Stage Hero`, `Full-Bleed Canvas Hero`, `Layered Occlusion Hero`, `Poster Color-Block Hero`, or `7:5`/`8:4` asymmetric split) bleeding to `y = 0` with zero bottom KPI strip, choose a foundation system or native CSS aesthetic, audit brand tokens/IA/SEO on redesigns, strip generic tells and decorative chrome, and run [pre-flight](references/marketingTaste.md#7-pre-flight). Load leaf craft references on demand: [designSystems.md](references/designSystems.md), [craftDefaults.md](references/craftDefaults.md), [patternVocabulary.md](references/patternVocabulary.md), [scrollSkeletons.md](references/scrollSkeletons.md), and [blockLibrary.md](references/blockLibrary.md). Pair with the database CLI for candidate styles, palettes, font pairings, landing structures, icons, or GSAP presets.
- **Track B**: Load [references/marketingTaste.md](references/marketingTaste.md) sections [`#1-read-the-brief`](references/marketingTaste.md#1-read-the-brief), [`#2-three-dials`](references/marketingTaste.md#2-three-dials), [`#6-redesigns`](references/marketingTaste.md#6-redesigns), and [`#7-pre-flight`](references/marketingTaste.md#7-pre-flight), plus [references/craftDefaults.md](references/craftDefaults.md) (and [designSystems.md](references/designSystems.md) when choosing tokens), paired with the database CLI (`--domain typography|color|ux|web`). Skip `100vh`/`100dvh` marketing hero banners, `patternVocabulary.md` hero stages, `scrollSkeletons.md` scroll-hijacks, and pricing/CTA walls — open directly into masthead + live content hierarchy at `y = 0` with native immediate scrolling.
- **Track C**: Do **not** load `references/marketingTaste.md` or its 5 craft/taste leaf references; never apply marketing masonry, negative-margin hero overlaps, or `20vw` empty zones — operational and native surfaces belong to their own systems (Fluent, Carbon, Polaris, TanStack Table, Monaco, HIG, Material) or functional product tokens. Query the database CLI (`--design-system`, `--domain`, `--stack`), apply [references/quick-reference.md](references/quick-reference.md), and load [references/pro-rules.md](references/pro-rules.md) strictly on native/mobile app UI.

For hybrid scopes (e.g., a Track A landing homepage plus a Track B documentation hub or Track C authenticated dashboard), route each surface on its own track: persist shared brand tokens in `MASTER.md` and write surface-specific rules as page overrides (`--page`).

## Design database CLI

```bash
python "${CLAUDE_PLUGIN_ROOT}/skills/ui-design/scripts/search.py" "<query>" --domain <domain>
```

Python 3 standard library only (`python3 -IB` or `py -3 -IB` preferred; fall back to `python` when `python3` is absent). In unpacked or Codex checkouts where `CLAUDE_PLUGIN_ROOT` is unset, substitute the directory two levels above this `SKILL.md` (or run `<this-skill-dir>/scripts/search.py`); exits `0` on success, `1` on missing/corrupt dataset errors, and `2` on invalid CLI flags (`core.py`, `design_system.py`, `preview.py`, and `reasoning_contract.py` are imported library modules, while source-checkout `validate_data.py` is a maintainer-only CSV guardrail exiting `0` valid / `1` failed).

## Priorities

| # | Category | Impact | Domain | Must have | Avoid |
|---|----------|--------|--------|-----------|-------|
| 1 | Accessibility | critical | `ux` | Contrast 4.5:1, alt text, keyboard nav, aria-labels | Removed focus rings, icon-only buttons without labels |
| 2 | Input ergonomics | critical | `ux` | 44×44px targets, 8px+ spacing, press/loading feedback | Hover-only affordances, gesture-only critical actions |
| 3 | Performance | high | `ux` | WebP/AVIF, lazy loading, reserved space (CLS < 0.1) | Layout thrashing, unvirtualized heavy lists |
| 4 | Style selection | high | `style`, `product` | Match product type, consistent SVG icon family | Mixed flat and skeuomorphic, emoji as icons |
| 5 | Responsive layout | high | `ux` | Mobile-first breakpoints, viewport meta, dvh units | Horizontal scroll, fixed px containers, disabled zoom |
| 6 | Typography | medium | `typography` | Base 16px, line-height 1.5–1.75, 65–75ch, tabular-nums | Body text < 12px, tight body tracking, unexpanded truncation |
| 7 | Color semantics | medium | `color` | Semantic color tokens, tested dark-mode tonal variants | Gray on gray, raw hex in components, color-only meaning |
| 8 | Animation | medium | `ux`, `gsap` | 150–300ms, transform/opacity only, reduced-motion | Decorative-only motion, animating width/height, blocking input |
| 9 | Form controls | medium | `ux` | Visible labels, error near field, blur validation, autofill | Placeholder-only labels, errors only at top |
| 10 | Status feedback | medium | `ux` | Submit/empty states, confirmation/undo, polite toasts | Silent failures, focus-stealing toasts, unrecoverable errors |
| 11 | Navigation patterns | high | `ux` | Predictable back, bottom nav ≤ 5, deep linking | Overloaded nav, mixed top-level patterns, broken back |
| 12 | Data visualization | low | `chart` | Legends, keyboard tooltips, table fallback, accessible palettes | Color as the only carrier of meaning, >5-slice pie charts |

Full rule text with rationale: [references/quick-reference.md](references/quick-reference.md) (sections numbered 1–12 by priority). For native/mobile app UI only, polish rules (icons, touch feedback, dark-mode contrast, safe areas) and the pre-delivery checklist live in [references/pro-rules.md](references/pro-rules.md).

## Workflow

1. **Profile the target**: classify Track A, Track B, or Track C above, then extract product/page type (SaaS, e-commerce, landing page, portfolio, storefront, news/blog/docs/directory/CV, redesign, dashboard, data table, multi-step form, code editor, entertainment, tool, native mobile/desktop, hybrid), audience, usage context, style keywords, constraints, and stack. Detect the stack from the workspace (`package.json` deps for react/next/vue/svelte/nuxt/@angular/three, `astro.config.*` for `astro`, `components.json` for `shadcn`, `pubspec.yaml` for Flutter, `*.xcodeproj` / `Package.swift` for SwiftUI, `build.gradle` / `build.gradle.kts` with `androidx.compose` for `jetpack-compose` or `org.openjfx` (`pom.xml` / Gradle) for `javafx`, `*.csproj` / `*.sln` / `*.xaml` for `wpf` / `winui` / `avalonia` / `uno` / `uwp`, `pyproject.toml` / `requirements*.txt` with `PySide6` / `PyQt6` / `qfluentwidgets` for `pyside6-qss`, `composer.json` for Laravel, `app.json` + `react-native` for React Native); when nothing is detectable, ask or default to `html-tailwind` and say so. A hardcoded stack misroutes every recommendation. On Track A and Track B surfaces, follow [references/marketingTaste.md](references/marketingTaste.md#1-read-the-brief) to state the one-line brief read, confirm opening format (Track A earned hero vs Track B masthead + live content), and run the [redesign audit](references/marketingTaste.md#6-redesigns) first when touching an existing site.

2. **Generate candidate system**: run `--design-system` for a new page or project when no suitable system is established (on Track A/B, run it when you also want generated style, palette, typography, effects, anti-patterns, or landing candidates alongside [references/marketingTaste.md](references/marketingTaste.md); for an existing system or focused repair, use only the relevant Step 4–5 domain/stack lookups):

   ```bash
   python "${CLAUDE_PLUGIN_ROOT}/skills/ui-design/scripts/search.py" "<product_type> <industry> <keywords>" --design-system [-p "Project Name"]
   ```

   Searches product, style, color, landing, and typography together, applies reasoning rules, and returns pattern, style, colors, typography, effects, and anti-patterns. Example:

   ```bash
   python "${CLAUDE_PLUGIN_ROOT}/skills/ui-design/scripts/search.py" "beauty spa wellness service" --design-system -p "Serenity Spa"
   ```

   Optional dials tune the output without changing the query: `--variance <1-10>` (centered / minimal → bold / asymmetric, biasing style categories), `--motion <1-10>` (attaches a GSAP snippet from `--domain gsap` at the subtle / standard / complex tier), `--density <1-10>` (spacing scale 24-96px → 16-64px → 8-32px, overriding the `--space-*` CSS variable table). Unset dials leave that part of the output unchanged. On Track A and Track B, `DESIGN_VARIANCE`, `MOTION_INTENSITY`, and `VISUAL_DENSITY` from [references/marketingTaste.md](references/marketingTaste.md#2-three-dials) map to `--variance`, `--motion`, and `--density` — except when `MOTION_INTENSITY` is `1-3` (`:hover` / `:active` CSS-only, such as regulated or accessibility-critical pages), where callers must omit `--motion` so the CLI does not attach a `Subtle`-tier GSAP ScrollTrigger snippet. Track C leaves dials unset unless deliberately tuning operational density or symmetry:

   ```bash
   python "${CLAUDE_PLUGIN_ROOT}/skills/ui-design/scripts/search.py" "internal analytics dashboard" --design-system --variance 2 --density 9 -p "Ops Console"
   ```

3. **Persist system**: save when the system should survive the session. `--output-dir` points at the project root; without it files land relative to the script's cwd.

   ```bash
   python "${CLAUDE_PLUGIN_ROOT}/skills/ui-design/scripts/search.py" "<query>" --design-system --persist -p "Project Name" --output-dir "<project-root>"
   ```

   Writes `design-system/<project-slug>/MASTER.md` (global source of truth) and `design-system/<project-slug>/pages/`. Page override:

   ```bash
   python "${CLAUDE_PLUGIN_ROOT}/skills/ui-design/scripts/search.py" "dashboard data-dense" --design-system --persist -p "Project Name" --page "dashboard" --output-dir "<project-root>"
   ```

   An existing `MASTER.md` stays untouched unless `--force` is passed: read it before regenerating so prior decisions are not discarded. When building a page, read `MASTER.md`, then the page override if present; the override wins.

4. **Supplement by domain**:

   ```bash
   python "${CLAUDE_PLUGIN_ROOT}/skills/ui-design/scripts/search.py" "<keyword>" --domain <domain> [-n <max_results>]
   ```

   | Need | Domain | Example query |
   |------|--------|---------------|
   | Product type patterns | `product` | `entertainment social` |
   | Style options | `style` | `glassmorphism dark` |
   | Color palettes | `color` | `entertainment vibrant` |
   | Font pairings | `typography` | `playful modern` |
   | Individual Google Fonts | `google-fonts` | `sans serif popular variable` |
   | Chart recommendations | `chart` | `real-time dashboard` |
   | UX guidelines | `ux` | `animation accessibility` |
   | Landing page structure | `landing` | `hero social-proof` |
   | Icons | `icons` | `navigation outline` |
   | GSAP presets | `gsap` | `scroll reveal stagger` |
   | Exact hex palette lookup | `color` | `#2563EB` |
   | RTL compatibility (`--rtl` / `--rtl=full`) | `style`, `product` | `dashboard` (with `--rtl=full`) |
   | React/Next.js performance | `react` | `rerender memo list` |
   | Native app interface guidelines | `web` | `accessibilityLabel touch safe-areas` |

   Domain is inferred when omitted; overlapping terms ("font" hits both `typography` and `google-fonts`) misroute, so pass `--domain` when results look off-topic.

5. **Query stack guidelines** for the detected stack:

   ```bash
   python "${CLAUDE_PLUGIN_ROOT}/skills/ui-design/scripts/search.py" "<keyword>" --stack <stack>
   ```

   Stacks: `react`, `nextjs`, `vue`, `svelte`, `astro`, `nuxtjs`, `nuxt-ui`, `angular`, `laravel`, `swiftui`, `react-native`, `flutter`, `jetpack-compose`, `html-tailwind`, `shadcn`, `threejs`, `javafx`, `wpf`, `winui`, `avalonia`, `uno`, `uwp`, `pyside6-qss`.

6. **Verify surface quality**: combine the active direction (`MASTER.md` and any page override, or the Track A/B brief read and dials) with supplementary domain/stack rules, implement, and run the surface-matched gate:
   - **Track A**: run [§7 Pre-flight](references/marketingTaste.md#7-pre-flight) (opening viewport fit with non-`50/50` `y = 0` hero and no KPI strip, visual hierarchy, copy integrity, interactive states, accessibility, narrow-width/theme clipping, motion cleanup, exercised flows, and local-server rendered desktop opening + scrolled below-the-fold plus `390x844` mobile critique when browser/screenshot tools exist).
   - **Track B**: run [§7 Pre-flight](references/marketingTaste.md#7-pre-flight) and [references/quick-reference.md](references/quick-reference.md) verifying masthead + live content at `y = 0` (zero `100vh`/`100dvh` marketing banner), immediate native scrolling, visual hierarchy, copy integrity, interactive states, and rendered desktop + `390x844` mobile critique.
   - **Track C — Native mobile**: load [references/pro-rules.md](references/pro-rules.md) and run its pre-delivery checklist before shipping.
   - **Track C — Operational apps**: verify against the 12-category priority table above and [references/quick-reference.md](references/quick-reference.md).

Example, "Make an AI search homepage" with Next.js detected:

```bash
python "${CLAUDE_PLUGIN_ROOT}/skills/ui-design/scripts/search.py" "AI search tool modern minimal" --design-system -p "AI Search"
python "${CLAUDE_PLUGIN_ROOT}/skills/ui-design/scripts/search.py" "search loading animation" --domain ux
python "${CLAUDE_PLUGIN_ROOT}/skills/ui-design/scripts/search.py" "suspense streaming bundle" --stack nextjs
```

## Lookup notes

- Multi-dimensional keywords retrieve better: product + industry + tone + density (`"entertainment social vibrant content-dense"`), and rephrasing (`"playful neon"` → `"vibrant dark"` → `"content-first minimal"`) surfaces different entries.
- Zero results: retry once with broader or separated keywords (product and style apart). Still empty: fall back to the priority table and tell the user the recommendation is a built-in default, not a database match.
- `--design-system` formats and artifacts: `-f ascii` (default), `-f markdown`, `--json` (raw design-system dict plus persistence status), `--tokens dtcg|css` (W3C Design Tokens JSON or `:root` CSS custom properties; writes `tokens.json` / `tokens.css` alongside `MASTER.md` when combined with `--persist`), and `--preview` (writes a self-contained offline `preview.html` next to `MASTER.md` with `--persist`, under `--output-dir`, or to a printed OS temp file when neither is set, honoring `--force`, `--lang <bcp47>`, and `--direction ltr|rtl`).
- Right-to-left interfaces (Arabic, Hebrew, Persian, Urdu, or `dir="rtl"`): pass `--rtl` (or `--rtl=full` to keep only direction-agnostic rows) with `--domain style` or `--domain product`, and inspect `rtl_level` (`full`, `partial`, `caveats`) before adopting directional layouts or motion.
- Symptom lookups in [references/quick-reference.md](references/quick-reference.md): dark-mode contrast [§7](references/quick-reference.md#7-color-semantics-medium) (`color-dark-mode`, `color-accessible-pairs`); unnatural animation [§8](references/quick-reference.md#8-animation-medium) (`spring-physics`, `easing`, `exit-faster-than-enter`); poor form UX [§9](references/quick-reference.md#9-form-controls-medium) (`inline-validation`, `error-clarity`, `focus-management`); unclear status/dialogs [§10](references/quick-reference.md#10-status-feedback-medium) (`submit-feedback`, `error-recovery`, `toast-accessibility`); confusing navigation [§11](references/quick-reference.md#11-navigation-patterns-high) (`nav-hierarchy`, `bottom-nav-limit`, `back-behavior`); small-screen breakage [§5](references/quick-reference.md#5-responsive-layout-high) (`mobile-first`, `breakpoint-consistency`); jank [§3](references/quick-reference.md#3-performance-high) (`virtualize-lists`, `main-thread-budget`, `debounce-throttle`).

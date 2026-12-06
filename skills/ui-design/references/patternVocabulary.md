# Pattern vocabulary

Names for discussing and selecting spatial and interaction patterns. Adapt, combine, or invent freely from the brief rather than assigning patterns mechanically by industry. Use existing project or authorized source blocks when available; this vocabulary is not a claim that a bundled `blocks/` implementation exists for every pattern.

## Hero Paradigms
* **Monumental Stage Hero**: Wide centered display `<h1>` (`70%–92%` viewport width, optionally embedding an inline cutout, visual tile, or animated token inside the `<h1>` line itself) + concise `1–2` line lead + single primary CTA rising above an `80%–100%` wide interactive workbench or tactile preview visible above the fold.
* **Full-Bleed Canvas Hero**: Edge-to-edge (`width: 100%`, `min-height: 100dvh` / `100svh`) photography or interactive fluid/shader canvas bleeding from `y = 0` behind a borderless single-line header, anchoring display type and primary CTA in a clean high-contrast clearing (lower third or dead center).
* **Layered Occlusion Hero**: Monumental edge-to-edge display lettering spanning behind (`z-index`) a central cutout subject, sculptural product, or interactive 3D/DOM object, with crisp secondary framing and primary action along the lower horizon.
* **Poster Color-Block Hero**: Oversized tightly stacked poster typography (`clamp(3.5rem, 7.5vw, 8rem)`, `0.9–1.0` line-height when word count allows) over bold chromatic color-blocking, painterly top-edge gradients, off-canvas geometric bleeds, or diagonal corner-to-corner tension.
* **Asymmetric Split Hero**: Genuinely asymmetric fractional proportion (`7:5` or `8:4`) with generous white space; never a `50/50` text-stack + dual buttons + bottom KPI strip beside a boxed asset.
* **Editorial Manifesto Hero**: Large type, no asset, almost-poster.
* **Video / Media Mask Hero**: Type cut out as mask over video background.
* **Kinetic-Type Hero**: Animated typography (staggered line/word entrance, `<svg><textPath>` ribbon, variable-weight response, or inline tokens) as the primary visual, always rendered visibly and legibly at rest (`opacity > 0`) and collapsing cleanly under `prefers-reduced-motion`.
* **Curtain-Reveal Hero**: Hero parts on scroll like a curtain.
* **Scroll-Pinned Hero**: Hero stays pinned while content scrolls behind.

## Navigation & Menus
* **Mac OS Dock Magnification**: Edge nav, icons scale fluidly on hover.
* **Magnetic Button**: Pulls toward cursor.
* **Gooey Menu**: Sub-items detach like viscous liquid.
* **Dynamic Island**: Morphing pill for status / alerts.
* **Contextual Radial Menu**: Circular menu expanding at click point.
* **Floating Speed Dial**: FAB springing into curved secondary actions.
* **Mega Menu Reveal**: Full-screen dropdown, stagger-fade content.

## Layout & Grids
* **Bento Grid**: Asymmetric tile grouping (Apple Control Center).
* **Masonry Layout**: Staggered grid, no fixed row height.
* **Chroma Grid**: Borders / tiles with subtle animating gradients.
* **Split-Screen Scroll**: Two halves sliding in opposite directions.
* **Sticky-Stack Sections**: Sections that pin and stack on scroll.

## Cards & Containers
* **Parallax Tilt Card**: 3D tilt tracking mouse coordinates.
* **Spotlight Border Card**: Borders illuminate under cursor.
* **Glassmorphism Panel**: Frosted glass with inner refraction.
* **Holographic Foil Card**: Iridescent rainbow shift on hover.
* **Tinder Swipe Stack**: Physical card stack, swipe-away.
* **Morphing Modal**: Button expands into its own dialog.

## Scroll Animations
* **Sticky Scroll Stack**: Cards stick and physically stack.
* **Horizontal Scroll Hijack**: Vertical scroll → horizontal pan.
* **Locomotive / Sequence Scroll**: Video / 3D sequence tied to scrollbar.
* **Zoom Parallax**: Central background image zooming on scroll.
* **Scroll Progress Path**: SVG line drawing along scroll.
* **Liquid Swipe Transition**: Page transition like viscous liquid.

## Galleries & Media
* **Dome Gallery**: 3D panoramic gallery.
* **Coverflow Carousel**: 3D carousel with angled edges.
* **Drag-to-Pan Grid**: Boundless draggable canvas.
* **Accordion Image Slider**: Narrow strips expanding on hover.
* **Hover Image Trail**: Mouse leaves popping image trail.
* **Glitch Effect Image**: RGB-channel shift on hover.

## Typography & Text
* **Kinetic Marquee**: Endless text bands reversing on scroll.
* **Text Mask Reveal**: Massive type as transparent window to video.
* **Text Scramble Effect**: Matrix-style decoding on load / hover.
* **Circular Text Path**: Text curving along spinning circle.
* **Gradient Stroke Animation**: Outlined text with running gradient.
* **Kinetic Typography Grid**: Letters dodging the cursor.

## Micro-Interactions & Effects
* **Particle Explosion Button**: CTA shatters into particles on success.
* **Liquid Pull-to-Refresh**: Reload indicator like detaching droplets.
* **Skeleton Shimmer**: Shifting light reflection across placeholders.
* **Directional Hover-Aware Button**: Fill enters from cursor's exact side.
* **Ripple Click Effect**: Wave from click coordinates.
* **Animated SVG Line Drawing**: Vectors drawing themselves in real time.
* **Mesh Gradient Background**: Organic lava-lamp blobs.
* **Lens Blur Depth**: Background UI blurred to focus foreground action.

## Animation Library Choice
* **Motion (`motion/react`)**: default for UI / Bento / state-change motion.
* **GSAP + ScrollTrigger**: for full-page scrolltelling and scroll hijacks. Isolate in dedicated leaf components with `useEffect` cleanup.
* **Three.js / WebGL**: for canvas backgrounds and 3D scenes. Same isolation rule.
* Keep ownership of animated properties clear when combining GSAP, Three.js and Motion. Separate effect lifecycles and clean them up; libraries can coexist without driving the same property.

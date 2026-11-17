# Resume Website

Personal site built with Next.js 14 (App Router), React 18, Tailwind and three.js.
Bilingual (English / 中文), content in Markdown under `content/`.

```bash
npm install
npm run dev      # http://localhost:3000
npm run build    # type-check + lint + static build
```

## How the site is put together

### Home, Resume, Projects — "a blank sheet of paper"

The page starts empty and gets written on as the visitor scrolls. Everything is
scrubbed by scroll position (scroll back up and the ink stays), and falls back
to finished, static content with `prefers-reduced-motion` or without JS.

| Piece | Where |
| --- | --- |
| Scroll engine (`InkTrack`, progress → CSS/SVG) | `src/components/ink/engine.ts`, `Ink.tsx` |
| Real stroke-order handwriting (`Handwriting`) | `src/data/hanzi.json` (Chinese), `src/data/handfont.json` (Latin) |
| Hand-drawn frames and doodles | `src/components/ink/rough.ts`, `doodles.ts` |
| Styles | `src/styles/ink.css`, `src/app/globals.css` |

To have more Chinese characters written stroke by stroke, add them to the data:

```bash
node scripts/gen-hanzi.mjs 想加的汉字
```

Characters without stroke data simply fade in as normal text.

### Project pages — one visual world per project

Each project picks a theme in its frontmatter (`content/projects/<slug>.md`;
the `zh/` version inherits it):

```yaml
theme: fairytale   # paper | fairytale | scifi | comic | blueprint
```

| Theme | Project | The page is… | Scene | Styles |
| --- | --- | --- | --- | --- |
| `fairytale` | Balloon | the game's meadow. Reading is a walk through it while noon turns to dusk; the red balloon is pulled towards the cursor as in the game. The write-up drifts past on mist, no cards. | `scenes/BalloonScene.tsx` | `styles/theme-fairytale.css` |
| `scifi` | BLUE | the game's trailer with its flight manual over it. One ship stays on screen and changes state with every passage: parts called out, taken apart into its graph, a part previewed and snapped on, a part destroyed and the connected components drifting apart. | `scenes/BlueScene.tsx` | `styles/theme-scifi.css` |
| `comic` | Unwaking | a comic page: one inked city rendered into three live panels. | `scenes/ComicScene.tsx` | `styles/theme-comic.css` |
| `blueprint` | UE5 MCP Plugin | an agent session. Left: a mock Unreal Editor that switches tab, opens drawers and zooms onto the panel being discussed. Right: the write-up as the session transcript. | `scenes/EditorScene.tsx` | `styles/theme-blueprint.css` |
| `paper` | (default) | a sheet of paper | none | `styles/project.css` |

A `---` horizontal rule in a project's Markdown starts a new section.

A YouTube `<iframe>` in a write-up is shown as a poster (the video's thumbnail
as a link to the video) and only becomes the player on click
(`src/lib/videoPoster.ts`). A player starting up stalls rendering for about
half a second, which showed as a hitch in the 3D scene just after a project
opened. The poster is YouTube's `maxresdefault.jpg`, which exists for videos
uploaded in HD.

Three of the pages follow the text as it is read, so they depend on the
write-up's structure:

- **Balloon** and **BLUE** map each passage to a camera position / ship state
  (`PATH` in `BalloonScene.tsx`, `SHOTS` in `BlueScene.tsx`, shared scroll
  helper in `scenes/story.ts`).
- **UE5 MCP Plugin** maps each heading (`##` and `###`, in document order) to
  one editor state: `STEPS` in `EditorScene.tsx`. Adding, removing or
  reordering headings in `content/projects/ue5-mcp-plugin.md` means updating
  `STEPS` to match. The level, actors, table rows and values shown in the mock
  editor are illustrative stand-ins; the labels describing the plugin are
  quoted from the write-up (`TEXT` in the same file, English and Chinese).

**Getting in and out of a project**

Clicking a link that crosses between the paper pages and a project plays a
transition that belongs to the world being entered, drawn on one full-screen 2D
canvas (`src/components/transition/`):

| Theme | The way in (`curtains.ts`) |
| --- | --- |
| `fairytale` | a red balloon pops up under the cursor, swells until it fills the view, then shrinks back onto the scene's own balloon |
| `scifi` | shutters close on a line of light, the line collapses to a point, the point bursts into star streaks |
| `comic` | marker strokes ink the sheet black, then lift in the same order |
| `blueprint` | the card opens into an editor window that connects over MCP |
| `paper` | (leaving a project) a fresh sheet slides up over the page |

`PageTransition.tsx` owns the mechanics: it catches the click, covers the page,
navigates underneath, waits until the project's three.js scene has drawn its
first frames (`scenes/stage.ts`) and only then uncovers it. Every wait has a
deadline. Reloads, deep links, back/forward, new-tab clicks and paper-to-paper
navigation are untouched; with `prefers-reduced-motion` the transition is a
plain colour fade.

**Adding a theme**

1. Add the name to `THEMES` in `src/lib/themes.ts`.
2. Create `src/styles/theme-<name>.css`, scoped under `[data-theme="<name>"]`, and
   import it in `src/app/layout.tsx`. Set the tokens (`--bg --fg --muted --line
   --accent --surface --font-display --font-body`) and restyle the shared hooks
   (`.project-hero__*`, `.project-section`, `.md`).
3. Optional 3D scene: add a component in `src/components/scenes/` built on
   `useThreeScene` (handles resize, DPR, pausing off-screen, reduced motion and
   cleanup) and register it in `SCENES` in `src/components/ProjectDetailContent.tsx`.
   Custom `ShaderMaterial`s need `#include <colorspace_fragment>` at the end of
   the fragment shader. Add the same import to `LOADERS` in `scenes/preload.ts`
   so the page transition can fetch it early and wait for it.
4. Give it a way in: a painter in `CURTAINS` in
   `src/components/transition/curtains.ts` (it must be fully opaque at the end
   of its `cover` phase).

Pages work without WebGL: the scene host gets `data-webgl="off"` and the CSS
shows a static backdrop instead.

## Credits

- Latin handwriting strokes: **EMS Felix** single-stroke font (SIL Open Font License).
- Chinese stroke-order data: **hanzi-writer-data** / Make Me a Hanzi, derived from
  Arphic PL KaitiM (Arphic Public License).
- Web fonts are Google Fonts, self-hosted at build time by `next/font`
  (see `src/app/fonts.ts`).
- 3D: [three.js](https://threejs.org).

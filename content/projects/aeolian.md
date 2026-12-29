---
title: "Aeolian — Weathering & Structural Erosion Sandbox"
title_zh: "Aeolian — 时间风化与结构侵蚀模拟原型"
description: "A browser-based WebGL weathering and collapse sandbox — exploring a reversed simulation premise where NPC settlers build across generations while the player embodies time, shaping ruins through rain, wind, fire, and real structural gravity."
description_zh: "纯前端 WebGL 物理风化与坍塌交互沙盒 — 探索「NPC 世代营建、玩家扮演时间与风雨侵蚀遗迹」的反转模拟概念；在浏览器中实时模拟夯土砖木民居在雨、风、火作用下的材质风化、瓦片滑落与重力坍塌。"
tech: ["WebGL", "JavaScript", "Physics Simulation", "GLSL"]
type: "web"
theme: "paper"
tint: "#c9934b"
webDemo: "/demos/aeolian"
webDemoPoster: "/photos/Aeolian/toon.webp"
featured: true
date: 2026-12-11
---

## Overview & Live Sandbox

*Aeolian* is an in-development simulation game concept where **NPC settlers build, mend, and inhabit a village across generations while the player embodies the passage of time** — rain, wind, fire, and decay — deciding what wears away and which walls or foundations survive for the next generation to build upon.

Embedded above is the playable **material weathering and structural collapse slice**, built in vanilla JavaScript and WebGL. Click the preview frame above to try it directly in your browser:

- **Left-drag**: Erode the dwelling (zoom in to focus intensely on a single lintel or corner; zoom out to weather the whole house gently)
- **Right-drag / Middle-drag / Scroll wheel**: Orbit / Pan / Zoom camera
- **Keys `1` / `2` / `3`**: Switch between **Rain / Wind / Fire**
- **`V` (or Style button)**: Hot-swap live between **Toon** and **Realistic** rendering; **`R`** resets, **`Space`** pauses, **`H`** hides HUD

---

## Design Premise — Reversing the Builder Fantasy

Most construction and settlement games cast the player as the builder and treat decay as failure. *Aeolian* flips that perspective:

- **Ruins as Authored Inheritance** — Real places grow over traces left by earlier lives: a new home rises on an old brick plinth, a courtyard forms around a surviving wall. By letting the player choose what endures, every remnant incorporated into a future settlement carries deliberate history.
- **Mending vs. Letting Go** — In the broader generation loop, play alternates between inhabited eras (where settlers actively patch wear near their living spaces) and quiet abandoned intervals (where structures age undisturbed), letting material wear carry emotional weight.

---

## Load-Bearing Structure & Natural Collapse

So that undercutting a wall footing, burning through a roof purlin, or thinning an archway leads to believable cracking and collapse rather than simple floating-block checks, the cottage runs a **3D load-bearing structural model** in real time:

- **Distinct Traditional Materials** — Fired brick plinths resist washout, rammed-earth walls bear weight until softened by moisture, and timber lintels and trusses bridge spans. As earth erodes away, loads redistribute naturally onto surviving piers and timber frames until overstressed joints crack and give way.
- **Irreversible Fracture** — Structural cracks accumulate permanently across frames; once a wall section or eave loses viable support, it breaks free under gravity and shatters on impact.

---

## Rain, Wind & Fire — Geometry-Aware Weathering

Each natural force interacts differently with the building's materials and shelter geometry rather than acting as a reskinned eraser:

- **Rain** — Slanting rain streaks down walls, splashes back off the ground to undercut wall footings, and softens damp earth. Intact roof tiles physically shield the roof; mud beds and rafters underneath only get soaked once tiles slip or break above them.
- **Wind** — Blows along the prevailing wind direction, rounding exposed corners quickly while sheltered alcoves and interiors stay protected behind upwind walls. Because timber abrades far slower than rammed earth, weathered walls naturally leave rafter tails jutting out into the air.
- **Fire** — Scorches and sinters dry earth, causes damp earth to spall, and ignites timber beams into self-sustaining char that spreads along the roof frame until collapse.

---

## Physical Roof Tiles & Dual Art Styles

Every curved tile on the pitched roof is simulated as its own physical piece rather than a flat texture:

![Toon style: clean readability across rammed-earth layers, brick plinths, and pitched roof tiles](/photos/Aeolian/toon.webp)

![Realistic style: the same dwelling geometry rendered under textured lighting](/photos/Aeolian/realistic.webp)

- **Cascading Tile Slip & Shatter** — Tiles rest in overlapping rows across the roof bed. When supporting mud washes out or lower tiles give way, upper tiles wake, slide down the slope, collide, and shatter into shards on the ground.
- **Instant Toon / Realistic Toggle** — The exact same physical dwelling switches live (`V`) between warm **Toon** cel-shading and textured **Realistic** lighting to explore readability and mood across art directions.

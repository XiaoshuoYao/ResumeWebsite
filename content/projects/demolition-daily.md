---
title: "Demolition Daily — Structural Demolition Puzzle Prototype"
title_zh: "拆楼日报 — 结构爆破拆除解谜原型"
description: "An independent structural demolition puzzle prototype in UE 5.9 & C++ — plan timed multi-stage charges under budget to trigger progressive collapses, paired with a live stress blueprint overlay, a 4-ink Risograph streetscape, and dynamic front-page newspaper recaps."
description_zh: "基于 UE 5.9 与 C++ 独立开发的结构爆破拆除解谜原型 — 在预算内规划多点延时起爆引导楼宇连锁坍塌；结合实时受力透视、四墨色三色印刷（Risograph）动态天气街区与《拆楼日报》头版结算。"
tech: ["Unreal Engine 5.9", "C++", "Physics Puzzle", "Risograph Shader"]
type: "other"
theme: "paper"
tint: "#d94e28"
featured: true
date: 2026-12-15
---

## Overview

*Demolition Daily* (《拆楼日报》) is an independent structural demolition puzzle prototype built in **Unreal Engine 5.9 and C++**. Working within a tight budget, players study the load-bearing skeleton of multi-story concrete-and-steel buildings, toggle a live stress overlay to read force paths, wire **A / B / C timed detonation groups** alongside auxiliary tools (thermite, pull cables, drills), and trigger progressive collapses — capped off by a dynamically typeset front page of the local tabloid *Demolition Daily*.

<video src="/videos/DemolitionDaily/0.mp4" autoplay loop muted playsinline style="width:100%; border-radius:8px; margin:1rem 0;"></video>

---

## Force-Driven Structural Collapse

So that engineering choices genuinely matter — which pier to cut, which transfer beam to spare, and how delays steer a building's fall — structures are simulated as connected load-bearing members rather than pre-baked fracture animations:

- **Distinct Material Roles** — Concrete columns carry heavy compression but fracture cleanly under blast charges, whereas steel beams, diagonal braces, and tension cables hold together under pull forces to redirect how upper floors hinge and topple.
- **Consistent, Responsive Simulation** — Structural forces advance on a frame-rate-independent fixed step, and detonation swaps only severed joints in place so pressing the plunger transitions straight into collapse without scene-reload hitches.

---

## Live Stress View & Timed-Sequence Design

Structural puzzles quickly turn into trial-and-error if internal loads stay hidden. A built-in **Stress Blueprint View** lets players inspect compression vs. tension paths, load utilization, and single-cut impact across every joint while planning.

![4-ink Risograph street view paired with the live Stress Blueprint overlay](/photos/DemolitionDaily/stress-pair.png)

To make staggered detonation timing a genuine tactical tool rather than a cosmetic flourish, level structures and collapse physics were tuned around two principles:

- **Moving Past Binary "One-Charge-Wins" Buildings** — Combining graded wall/beam strengths with composite steel-and-concrete layouts (cable-stayed halls, soft ground stories, skybridge towers) ensures a single charge only carves a local breach, inviting players to combine charges, thermite, and pull cables.
- **Making Detonation Order Matter** — By tuning how falling upper-floor rubble transfers weight onto intact lower spans, staged sequences (cutting upper tiers slightly ahead of lower supports, or walking a collapse wave across bays) reliably bring down towers where single-point blasts leave half the frame standing.

![Rainy night charge setup, timed detonation groups, and street crowd banter](/photos/DemolitionDaily/rain-setup.jpg)

![Mid-collapse structural hinging, furniture combo popups, and panicking bystanders](/photos/DemolitionDaily/collapse.jpg)

---

## 4-Ink Risograph Streetscape & Tabloid Recap

Rather than presenting structural engineering as a sterile CAD exercise, every job plays out on a lively illustrated city block:

- **Risograph Print Look & Living Weather** — Styled after 4-ink halftone Risograph prints (with an instant toggle to a *Cyber Rain Night* palette). Eight levels span day, dusk, and night across clear skies, rain, thunderstorms, snow, and fog: slanting sunbeams disappear the moment a windowed wall gives way, blast waves blow umbrellas out of bystanders' hands in the rain, and cracking walls shed masonry behind rolling ground dust.
- **Dynamic *Demolition Daily* Front Page** — Once the dust settles, a front-page newspaper folds open with weather-matched ink, dynamic headlines, and reporter quips tailored to collapse percentage, furniture combos, and leftover budget.

![Dynamic Demolition Daily front-page newspaper settlement](/photos/DemolitionDaily/newspaper.jpg)

---

## In-Game Level Editor & Automated Regression Checks

Two workflow tools keep level iteration fast and physics changes trustworthy:

- **In-Game Grid Level Editor** — Lets designers drag-and-drop room templates (living rooms, offices, stairwells, vaults, galleries), paint individual wall and beam strengths, check static stability live, and jump into playtesting and back with a single click.
- **Headless Physics Regression Suite** — Batch-runs deterministic test scenarios from the command line so tuning structural strengths or debris weights never silently breaks existing levels.

![In-game grid level editor with room templates, strength painting, and live stability readout](/photos/DemolitionDaily/level-editor.png)

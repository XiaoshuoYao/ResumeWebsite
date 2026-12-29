---
title: "Unwaking — Interactive Comic Panel Game"
title_zh: "Unwaking — 交互式漫画面板叙事游戏"
description: "A Unity 6 + URP interactive manga vignette shipped in 2 months — featuring live 3D comic-panel viewports, a unified dual-perspective interaction framework, and 4 custom editor tools for non-programmer teammates."
description_zh: "基于 Unity 6 + URP 的短篇交互式漫画叙事体验 — 2 个月内落地「漫画面板即 3D 实时视口」与双模式共享交互框架，并为非程序队友开发 4 项可视化编辑器工具。"
tech: ["Unity 6", "C#", "URP", "Shader"]
download: "https://drive.google.com/file/d/17OX6Jz7a5P54COflkcL1pcUuQNCp04L1/view?usp=sharing"
type: "unity"
featured: true
date: 2025-10-01
---

## Overview

*Unwaking* is a short-form interactive manga vignette built in **2 months**: you inhabit a weary soul wandering through a monochromatic world of layered ink and comic frames in a quiet, 3-minute existential journey meant for a single sitting.

The core concept is **comic-panel-as-live-viewport**: every frame on the page is a real-time window into its own 3D space rather than a flat drawing, letting players shift between observing from outside the page and stepping directly inside a frame.

**My Role**: I owned interaction design and the full technical implementation — live multi-panel rendering, the unified dual-perspective interaction framework, custom ink shaders, and custom editor tools (collaborating with teammates on narrative, level layout, and art).

<video src="/videos/Unwaking/0.mp4" autoplay loop muted playsinline style="width:100%; border-radius:8px; margin:1rem 0;"></video>

---

## Live Multi-Panel Rendering

Multiple comic frames render their own 3D scenes simultaneously on a single page, turning traditional manga layout into a living, interactive space.

![Multi-panel city scene with real-time 3D rendering](/photos/Unwaking/0.png)

Two practical problems had to feel invisible to the player: pooling render textures across panel transitions so page turns never stutter, and mapping cursor clicks accurately from 2D panel layouts on screen into 3D rays inside each frame regardless of aspect ratio.

---

## Stark Manga Ink Shading

Built a custom URP toon shader paired with depth-and-normal outline detection to render 3D spaces in crisp, high-contrast monochrome ink that reads like a printed manga page.

![Ink-style rendering across panels](/photos/Unwaking/1.png)

---

## Unified Dual-Perspective Interaction

Different narrative beats call for either detached observation from outside the frame or embodied movement within a room. Rather than maintaining two separate gameplay systems, **what an object can do is cleanly separated from how the player reaches it**:

- **Point-and-Click** — peer into frames from outside the page and interact across panel borders
- **First-Person** — step inside a panel's boundaries to explore up close

Both perspectives drive the exact same underlying interaction, gesture, and story-trigger logic — making perspective shifts effortless without duplicating object behavior.

![Character interaction with dialogue panels](/photos/Unwaking/2.png)

---

## Decoupled Event-Driven Structure

To keep a two-month production moving cleanly, core systems communicate through a lightweight event bus and observable world-state store — keeping UI panels, camera transitions, and story triggers independent and easy to debug.

---

## Editor Tooling for Non-Programmer Teammates

So that narrative, level, and art teammates could assemble scenes and test pacing independently without touching code, I built **4 custom Unity Editor tools**:

- **Scene Setup Wizard** — scaffolds multi-panel cameras and frame bindings in one step
- **Live Event Monitor** — visualizes event traffic at runtime to trace story triggers quickly
- **World-State Debugger** — inspects and toggles story flags live to jump across chapters
- **Dialogue & Panel Preview** — previews dialogue staging straight in the editor without entering Play mode

---

## Exploration Prototype — Progressive Color Reveal

During development I also prototyped a visual mechanic aimed at longer-form exploration: **flooding stark black-and-white line art with color wherever the player has walked**, turning movement itself into visual discovery. Because the shipped vignette committed to a tight 3-minute monochrome mood, we kept the final release pure ink and saved the progressive reveal prototype for future longer-form work.

![Volume-based progressive color unlock](/photos/Unwaking/Unlock.png)

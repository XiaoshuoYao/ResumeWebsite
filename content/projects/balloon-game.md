---
title: "Balloon — Physics-Based Balloon Control Game"
title_zh: "Balloon — 物理气球操控模拟游戏"
description: "A UE5 poetic physics adventure (20+ team) — worked as Technical Designer on force-driven balloon controls, designed and built a second swipe traversal mode from playtest findings, and delivered a zero-code DataTable tutorial tool for designers."
description_zh: "UE5 物理气球操控游戏（20+ 人团队）— 担任技术策划，参与物理操控手感与相机反馈开发，基于试玩反馈设计并落地第二套鼠标滑动操控模式，独立构建策划零代码教程系统。"
tech: ["Unreal Engine 5", "C++", "Lua", "Blueprint"]
type: "other"
theme: "fairytale"
featured: true
date: 2025-05-01
---

## Project Video

<iframe width="100%" style="aspect-ratio:16/9; border-radius:8px; margin:1rem 0;" src="https://www.youtube.com/embed/ynDDa8JEogs" frameborder="0" allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture" allowfullscreen></iframe>

## Overview

*Balloon* is a third-person poetic physics adventure built in Unreal Engine 5 by a **20+ person team**. Stripping away traditional HUD clutter, the game relies on a physically simulated balloon — shaped by wind currents, buoyancy, and string tension — as both its core control verb and emotional anchor.

**My Role**: As **Technical Designer**, I focused on two areas: co-developing the force-driven balloon feel and camera feedback — including designing and implementing a second traversal control mode in response to playtest findings — and building a DataTable-driven tutorial framework that let designers iterate onboarding flows with zero programmer intervention.

---

## Force-Driven Feel & Playtest Iteration

**Forces Instead of Hard Positioning**: To keep the balloon feeling alive in the player's hands, controls never override position directly. Instead, a state machine shifts continuous attractive forces and damping profiles across movement phases so crosswinds, collisions, and string tension remain active at all times, reinforced by velocity-driven camera bob, tilt, and FOV shifts.

**Playtest-Driven Second Control Mode**: Early builds only allowed dragging the hanging string and using momentum to tug the balloon along. Playtesting exposed a clear pain point: across wide map traversal sections, repeated short rope drags felt slow and tiring on the wrist. Following our goal of lightweight, intuitive controls, I designed and built a **second mouse-swipe control mode** — mapping swipe direction and stroke length to smooth thrust while keeping full wind and collision physics intact.

---

## Cursor as HUD-Free Feedback

With conventional meters removed to keep the painterly frame clean, **the cursor itself acts as the player's primary tactile readout**.

Across hover, hold, swipe, and directional reversal states, the cursor shifts smoothly across animated ring and sprite states while scaling particle density with swipe force — letting players read tension and impulse right where they are already looking.

---

## Zero-Code DataTable Tutorial System

**Bottleneck**: Early onboarding steps were hardcoded, meaning every tweak to prompt timing, trigger rules, or teaching animations required engineering turnaround and slowed level iteration.

**Solution**: I designed and built a **DataTable-driven tutorial framework** that gave designers full ownership of onboarding pacing without touching code:
- **Decoupled from core movement** — separates player action detection from step progression via an event bus so tutorial rules never tangle with physics code
- **Flexible AND / OR condition rules** — supports compound multi-action checks as well as alternative input paths straight from table rows
- **Configurable viewport checks & teaching widgets** — lets designers bind screen-area look checks, world-tracking prompts, and animated drag demonstrations purely through configuration

---

## Physics-Blended Opening Sequence

Rather than locking the intro into rigid keyframed animation, the opening blends live physics directly into camera transitions: rising wind snaps the balloon's tether, carries it tumbling across the ground, and cues an NPC pickup that flows seamlessly into Level 1.

---

## Interactive Physics Main Menu

Onboarding starts on the title screen itself: the menu balloon hangs from a live physical tether that players can grab and pull. Tugging hard enough to snap the string launches straight into the journey — teaching string tension through direct play before a single prompt appears.

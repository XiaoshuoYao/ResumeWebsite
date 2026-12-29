---
title: "BLUE — Multiplayer Spaceship Building & Combat"
title_zh: "BLUE — 多人太空飞船建造与对战"
description: "A UE5 multiplayer spaceship-building combat sandbox (30+ team) — led core rule design (atomic Verb System, physical Matter System) and co-implemented graph-based modular assembly and authoritative multiplayer build sync."
description_zh: "UE5 多人太空飞船建造对战沙盒（30+ 人团队）— 主导核心规则设计（原子化动词系统、物理化物质系统），并参与实现基于图结构的模块化拼装与联机同步流程。"
tech: ["Unreal Engine 5", "C++", "GAS", "Multiplayer"]
type: "other"
theme: "scifi"
featured: true
date: 2025-06-01
---

## Project Video

<iframe width="100%" style="aspect-ratio:16/9; border-radius:8px; margin:1rem 0;" src="https://www.youtube.com/embed/2S5LEavyU5E" frameborder="0" allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture" allowfullscreen></iframe>

## Overview

BLUE is a **multiplayer spaceship-building and 6DoF combat sandbox** built in Unreal Engine 5 by a **30+ person team**. Players snap together modular ships, fly them into physics-driven space battles, and drop back into build mode mid-fight to salvage wreckage, reshape hulls, or improvise missiles and drones on the fly — turning every skirmish into live design iteration.

**My Role**: As **System Designer & Technical Designer**, I led core gameplay rule design (the Verb System and Matter System) and co-implemented the graph-based modular ship assembly, authoritative multiplayer build workflow, and client build state machine.

---

## Core Gameplay Design

### Verb System — Emergent Tactics from Simple Parts

**Design Goal**: Let players invent auto-turrets, homing missiles, and sensor rigs out of a few readable building blocks rather than memorizing dozens of single-purpose weapons.

Ship capabilities are broken down into five atomic behavior parts: **See / Aim / Move / Fire / Detect**. Each part does one clear job, while combining them creates emergent systems:
- **See + Aim + Fire** → an automated turret that spots, tracks, and engages targets
- **Detect + Move + Fire** → a self-guiding homing missile detached from the hull
- **See + Aim** → a target-tracking camera or sensor array

Individual parts stay effortless to learn while unlocking deep sandbox creativity.

### Matter System — Physical Damage Instead of HP Bars

**Design Goal**: Replace abstract hull HP bars with physical damage propagation so ship layout naturally shapes offense-defense trade-offs and reduces manual spreadsheet balancing.

All damage and subsystem interactions run through **three unified physical domains** propagating across connected parts:
- **Kinetic** — localized impact, armor penetration, and joint fracture
- **Thermal** — heat conduction across neighbors, radiator placement, and overheat cascades
- **Electromagnetic** — power grid routing, EMP disruption, and sensor interference

### Guiding Principles

- **Intuition over simulation complexity** — physics rules exist to produce readable cause-and-effect learned through play rather than manuals
- **Sandbox expression over rigid meta** — celebrate inventive, unconventional ship layouts where partial collapse, field repairs, and sudden comebacks steal the show

---

## Graph-Based Modular Ship Structure

Because ship parts can connect across multiple faces in loops and branches, a parent-child tree cannot represent reinforced hulls. Instead, each ship is modeled as a **graph** where vertices are parts and edges bind attachment ports to physical joints.

This single choice supports looped structural bracing, clean save-file serialization, and instant mid-combat fracture checks. Since attaching or removing parts happens at human pacing rather than every frame, syncing the full graph state keeps multiplayer rock-solid without fragile delta-sync edge cases.

---

## Responsive Yet Authoritative Multiplayer Building

Allowing live construction mid-battle requires snappy local controls without letting clients desync:

1. **Instant local preview** — holographic parts snap and check placement legality locally with zero network lag
2. **Server-authoritative confirmation** — confirming a placement sends a request to the server, which validates cost and geometry, merges the ship graph, and broadcasts the new joint to all players

The same flow cleanly supports both spawning new parts from the catalog and dragging existing hull parts onto new ports at no extra cost.

---

## Client Five-State Build Flow

Construction moves across five distinct phases — **Flight, Free Browse, Part Selected, Port Snapping, and Deletion** — each with its own cursor behavior, HUD cues, and flight-input suppression.

Organizing each phase as an independent event-driven state keeps interaction logic modular and enforces a clean architectural boundary: **the client state machine owns high-frequency visual preview and feel, while every real structural change goes through server confirmation**.

---

## Port Snapping & Placement Feel

To make 3D part placement fast and effortless with a mouse, surface attachment combines **nearest-site snapping on port faces**, **90° rotational alignment with anti-jitter cooldowns**, and **instant hologram color cues** distinguishing legal placements from collisions — all tuned iteratively across team playtests.

---

## Mid-Combat Fracture & Part Pooling

Whenever an explosion destroys a part or snaps a joint, the server checks connectivity across the ship graph. Any section cut off from the command module automatically breaks away as an independent drifting wreck — making mid-ship severing a natural result of the graph structure. In the background, an instance pool pre-warms common parts so rapid consecutive placements stay smooth.

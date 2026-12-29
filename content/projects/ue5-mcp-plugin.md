---
title: "UE5 MCP Editor Plugin"
title_zh: "UE5 MCP 编辑器插件"
description: "A UE5 MCP server plugin for designer-agent collaboration — connects AI agents directly to Blueprints, DataTables, and level assets, consolidating 68 initial endpoints into 31 focused tools with dry-run preview, Undo support, and self-verification."
description_zh: "面向策划工作流的 UE5 MCP 服务端插件 — 打通 AI Agent 与编辑器内部资产和场景数据，将初版 68 个接口收敛整合为 31 个核心工具，支持预演、撤销与编译自检闭环。"
tech: ["Unreal Engine 5", "C++", "JSON-RPC 2.0", "MCP"]
type: "other"
theme: "blueprint"
featured: true
date: 2025-12-01
---

## Overview

In Unreal Engine production, designers often face tedious panel clicking or programmer bottlenecks just to batch-update Blueprint defaults, adjust DataTables, or audit scene references — while standard AI coding assistants can only see text files on disk and remain blind to binary editor assets.

I independently designed and built this embedded **Model Context Protocol (MCP) plugin** for the UE5 Editor, allowing AI agents to inspect and edit Blueprints, DataTables, DataAssets, and level actors through natural language, validated in daily use on our own UE5 projects.

A key product lesson was **tool consolidation**: the first version exposed **68 fine-grained endpoints** across 12 domains, which bloated prompt context and caused tool-selection ambiguity. Observing real agent workflows, I consolidated the surface into **31 cohesive tools** with unified schemas, making agent calls faster and far more reliable.

---

## Architecture

### Five-Layer Design

The plugin separates transport, schema contracts, and engine operations into five clean layers:

```
L1: Local HTTP Server (embedded inside UE Editor on localhost)
L2: JSON-RPC 2.0 Layer (request routing & standardized error handling)
L3: Tool Registry (JSON Schema-driven contracts & unified response envelopes)
L4: Core Services (runtime state, large-payload store, log buffer, snapshots, metrics)
L5: Tool Implementations (12 domains consolidated from 68 endpoints into 31 tools)
```

### Threading Model

HTTP requests arrive on background worker threads, whereas Unreal's asset, reflection, and Blueprint APIs must run strictly on the main `GameThread`. All engine operations are marshaled onto the main thread synchronously, while background services use snapshot copies and isolated locks so editor responsiveness and thread safety are never compromised.

---

## Core Technical Highlights

### UE5 Reflection & Type Introspection

Uses Unreal's reflection system to dynamically inspect both C++ and Blueprint classes — including nested structs, containers, and editor tooltips — so agents can understand custom project types without per-class glue code.

### Property Patch Engine & Transactional Safety

Reads and updates object properties in batches via clean dot-paths, returning clear `old / new` diffs. Every write supports **`dry-run` preview** and binds directly to Unreal's **`Undo/Redo` transaction history**, so any agent edit can be rolled back with a single `Ctrl+Z`.

### DataTable & DataAsset Operations

Automatically derives table schemas and supports row-level updates with pre-write type validation — catching hallucinated field names before they touch disk and letting designers batch-edit game tables safely in plain language.

### Blueprint Graph Extraction & Editing

Exports Blueprint node graphs and wiring in a readable structured format, edits class and component defaults, and **automatically triggers Blueprint compilation** after changes so compiler errors surface immediately.

### Project Snapshot & Validation

Includes project snapshots alongside broken-reference, naming, and scene-rule checks so an agent can verify its own changes in a closed loop without silently breaking downstream assets.

### Engine Log Ring Buffer

Captures live engine logs across threads in a fixed-size ring buffer with category filtering, giving agents immediate diagnostic context after compilation or test runs.

### Context & Payload Control

When large Blueprints or tables produce responses over **64KB**, the plugin automatically caches the payload locally and returns a compact URI reference for on-demand reading — keeping the LLM context window lean.

---

## Key Metrics

| Dimension | Summary |
|-----------|---------|
| Tool Surface Evolution | 68 initial endpoints (12 domains) → consolidated into 31 focused tools |
| Editing Safety | `dry-run` preview + Editor Undo/Redo transactions + pre-write validation |
| Self-Verification Loop | Automatic Blueprint compile feedback + reference checks + snapshot diffs |
| Context Management | >64KB responses offloaded to on-demand URI references |

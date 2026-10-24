---
name: nexus-ui-generation
description: Turn UI screenshots into editable Roblox UI — vision-agent interpretation with a deterministic local fallback, live preview, editable tree, and Luau/instance emission that stays editable in Studio.
---

## Purpose

Convert a reference screenshot into a real, editable Roblox UI hierarchy
(ScreenGui/Frame/TextLabel/TextButton/…) rather than a baked image.

## Trigger conditions

- Importing a UI design screenshot for generation.
- Editing/regenerating a UI project tree or its properties.
- Emitting Luau or pushing a tree into Studio.

## Required tools

- Model: `packages/shared/src/uigen.ts` (`UiElementTree`, `validateTree`,
  default props per element kind).
- Vision adapter (planned, `apps/desktop/electron/uigen`): image-capable
  agent CLI produces the tree JSON; deterministic local analyzer (pixel
  decode + block/edge/palette detection) is the always-available fallback.
- Studio push: `apps/desktop/electron/mcp` safe-edit pipeline.
- Image decode: pngjs / jpeg-js (renderer-side preview renders the same
  normalized [0..1] rects).

## Execution steps

1. Ingest the screenshot; prefer agent-vision when a vision-capable CLI is
   available, else run the local analyzer; always `validateTree` the result
   (unique ids, single root, no orphans) and Zod-parse it.
2. Present the preview + editable property tree (kind-specific props:
   colors as RGB triples, text, alignment, fonts).
3. Iterate: user tweaks rects/props or regenerates with feedback.
4. Export: emit Luau that constructs the instances (editable in Studio) or
   push via Studio MCP under a chosen parent (approval-gated `create`
   ops only — benign class, still user-confirmed).

## Safety limits

- Output must remain editable Studio instances — never bake the screenshot
   as an ImageLabel background for the whole UI.
- Studio pushes create new instances only; never modify or delete existing
   objects on push.
- Respect the same approval gates as all Studio edits.

## Verification criteria

- `validateTree` returns no errors before any export/push.
- Emitted Luau constructs a hierarchy identical to the tree (golden-output
  test).
- Generated objects remain editable in Studio (manual check).

## Expected output

A validated `UiElementTree`, palette, preview, editable property panel, and
Luau source (and/or applied Studio instances) with confidence provenance
(agent-vision vs local-analyzer).

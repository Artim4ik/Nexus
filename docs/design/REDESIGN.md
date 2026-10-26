# Nexus interface redesign

## Design contract

- User and job: Roblox development teams need to see active work, review tasks, and move between development tools without decorative noise.
- Content order: current workspace and navigation; running work and approvals; project access; supporting creation and collaboration tools.
- Concept: one quiet working surface, with activity expressed through numbers and factual status.
- Signature: a solid cobalt task summary beside a plain activity list, with a compact tool directory below.
- Type: Onest Variable (also used by noir-design), Cyrillic and Latin; 14px body, 13px supporting text, 28–40px page titles, 48–64px summary values. Mono only for paths, code, and keyboard shortcuts.
- Color: gray ground #edeff3, white surface #ffffff, inset #f3f4f7, ink #0b0d12, secondary #565c69, cobalt #1e3fd8. Dark palette follows noir-design: #0b0c10 / #16171d / #1e2027.
- Geometry: 240px sidebar, flexible workspace; 8px spacing scale; 10px small controls, 14px buttons, 24px panels, 30px main summary. No decorative borders, shadows, spotlight layers, gradients, or glass.
- Motion: brief background-color feedback only; loading spinner communicates pending work. Respect reduced motion.
- Non-goals: marketing hero, repeated feature-card grid, neon status marks, ornamental glyphs, hover lifts, entrance animations.
- Accessibility: keyboard focus is a solid outline, not a glow. Modal search uses native dialog focus containment. Responsive navigation becomes an icon rail.

## Reference material

- Local `noir-monorepo/libs/noir-design/src/styles/tokens.css` and `ui.css`: Onest, gray/white surface hierarchy, functional cobalt, fill-and-gap separation, radius by role. Adapted into local tokens so Nexus remains standalone.
- Screen Gallery: [OTP Bank](https://scrn.gallery/app/otp), [Wildberries](https://scrn.gallery/app/wildberries), [Ozon](https://scrn.gallery/app/ozon), [MCP connection](https://scrn.gallery/mcp).
- Reference analysis supplied by the local russian-design-school skill: Ozon Bank's label/value/caption hierarchy, Yandex Pay's quiet utility forms, Wildberries' differentiated surfaces.

The Screen Gallery MCP was not connected in this session. Plugin discovery returned no connector. Public catalog metadata was accessible through web search; full-screen browsing encountered a certificate error, and full catalog access requires login. No claim is made that the authenticated MCP or restricted screenshots were inspected.

## Scope

Rework the application shell, dashboard composition, shared controls, every workspace view's surface treatment and responsive grids, and Electron window colors. Preserve IPC and core product flows. Graph relationships, UI preview colors and media contents carry real meaning and remain distinct from decorative chrome.

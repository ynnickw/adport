# Adport web design and interaction guidelines

Adport is a daily-use control plane for advertising and analytics. Keep the existing orange accent, provider identities, typography, and quiet surface hierarchy. Favor correctness, quick interaction, readable data and clear approval state over decorative effects.

These guidelines adapt the [AI for UI skills](https://aiforui.dev/skills) to the Cloud dashboard and public website. Use the shared components in `apps/cloud/components/` before adding a one-off control or new dependency.

## Interaction rules

| Surface | Behavior | Reason |
| --- | --- | --- |
| Primary and secondary buttons, menu triggers | Slight press feedback on enabled controls; 100 ms release | Confirm the input without postponing its action. |
| Anchored action or project menus | One 140 ms opacity/scale entrance from the measured trigger; adapt origin when flipped or shifted | Show where the surface came from without staggering its contents. |
| Select menus and keyboard selection | Immediate opening and highlighting | Users often select the next item quickly; visuals must not trail input. |
| Information tooltips | 400 ms initial mouse-hover delay; immediately show on keyboard focus, tap, or while another tooltip in the same group is active or was just dismissed | Avoid accidental overlays but make scanning explanations fast. Keep Escape, pointer dismissal and focus working. |
| Dialogs | 180 ms subtle opacity/position entrance, immediate dismissal | Keep context without blocking another action. Use the native dialog focus behavior. |
| Reporting values and table content | No count-up, staggered rows, route-wide fade or movement on hover | Values are evidence, not decoration. Keep them legible and stationary. |
| Loading and action feedback | Static placeholders, explicit loading/status semantics, dedicated pending indicators | Do not imply a report or mutation has finished while it is pending. |
| Reduced motion | Remove movement and transitions on the controls above | Respect OS preference; the interface must still expose identical feedback and state. |

The shared timing tokens live in `apps/cloud/app/globals.css`; anchoring is handled by `useAnchoredLayer`. Prefer CSS for simple feedback and only add a motion library for a demonstrated gesture need. Preserve approval and cancellation semantics: a press animation never applies a change or replaces the actual pending state.

## Shared dashboard composition

Use `DashboardPageHeader` for every dashboard route and `dashboardPageDescription` for a concise introduction shared with the loading state. Keep the muted canvas, white raised panels, hairline borders and a distinct active navigation state consistent. Settings group related controls in panels instead of decorating every individual row. Public tools, provider connections and approval tickets retain their own content structure and safety semantics.

Responsive `DataTable` layouts use their actual container width. Use native table rows when there is room, labelled rows at narrower widths, and two-column reporting metrics on phones. Reserve the same geometry in pending and copy feedback, respect focus and keyboard navigation, and keep explicit loading and permission states visible.

## Overview composition

The Overview should make the report context clear before people read the data. Use a quiet neutral canvas, white metric tiles, a visible page description and a single Performance heading with adjacent date/currency filters. Give each KPI a compact icon, clear label, exact value and useful factual caption; never invent trend deltas or sparklines. Keep the orange accent for actions and attention. Campaign activity follows with its selected period and currency, plus a direct report action.

Use container width rather than the viewport alone for responsive reporting. A desktop sidebar or narrow browser panel can leave tablet-sized content: in that case the metric grid becomes two columns and campaign rows become labelled, readable summaries instead of squeezing or clipping the table. At phone widths, campaign metrics use two columns to leave room for full numbers.

## Real-world data and responsive checks

Before shipping a new dashboard view, exercise it with a small fixture (not a live connected account):

- Empty accounts, disconnected providers, pending approvals, partial reports, failure and retry.
- Long project/account/campaign names, unbroken IDs, different scripts and emoji.
- Large currency amounts, numeric zeros, unavailable values and mixed currencies. Never shorten or round an already formatted monetary amount just to fit a card. Resize its presentation or allow a readable break.
- 320–430 px phones, a tablet, a desktop and browser zoom. Actions remain reachable; the page must not overflow horizontally. Scroll inside a table when appropriate.
- Slow data and font loading: reserve controls and placeholders where possible, do not show stale metrics under a newly selected reporting period, and check layout before/after loading.
- Mouse, touch, Tab, Escape, arrow navigation, rapid switching, disabled/pending controls and reduced-motion settings.

Long campaign names use an expandable native disclosure instead of monopolizing the report. The full underlying name remains available. Oversized metrics scale within their card and retain the exact displayed value.

## Applying the skills to the rest of Adport

1. [Design engineering](https://aiforui.dev/skills/emil-design-eng): review a shared component, explain the before/after, and only change what improves the workflow.
2. [Find opportunities](https://aiforui.dev/skills/find-animation-opportunities) and [remove unnecessary motion](https://aiforui.dev/skills/remove-animations): prioritize frequent account/project switches, menus, dialogs and confirmation feedback; avoid report animations.
3. [Break UI](https://aiforui.dev/skills/break-ui) and [layout stability](https://aiforui.dev/skills/fix-layout-shift): repeat the fixture checks on account access, creative library, policy settings and history, then measure actual load and interaction shifts.
4. [Mobile native](https://aiforui.dev/skills/mobile-native) and [animation performance](https://aiforui.dev/skills/animation-performance): inspect touch targets, input ergonomics and composited motion on narrow and slower devices.

For the marketing site, intentional first-visit transitions may support storytelling, but never delay the primary call to action. For MCP widgets, apply the same readable data, status, mobile and reduced-motion rules with the host's own theme and interaction constraints.

## Public website composition

- Keep the shared Overpass type, existing provider marks, product demonstrations and all primary routes. Use a quiet neutral canvas, separated integration tiles, consistent white surfaces and restrained orange emphasis.
- Use `website/site.css` and the page template styles. Edit `scripts/website/` generators for shared markup and regenerate all affected pages. Do not manually fork generated resource or provider pages.
- Fast navigation previews have one anchored 140 ms entrance, short hover intent detection, and immediate switching. Do not animate their dimensions or stagger their content. Keep the explicit homepage product demonstration; directory badges and article text stay still.
- Reserve the width of both monthly and yearly prices before toggling. Preserve the exact catalog values. Reserve copy-control widths across success/failure and place asynchronous support results below the submit button, with the dialog anchored so its inputs do not move.
- Preload the regular Overpass font on every static page. The fallback faces use measured Arial-compatible width and vertical metrics to reduce cold font-swap jumps.
- Check pages at 390, 914 and 1440 px where applicable, normal and extreme data, reduced motion, keyboard, touch, delayed responses, and cold network loads. Distinguish local sample data from live accounts; never exercise billing, provider writes or support through production in a design test.

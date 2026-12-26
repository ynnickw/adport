# Adport web design and interaction guidelines

Adport is a daily-use control plane for advertising and analytics. Keep the existing orange accent, provider identities, typography, and quiet surface hierarchy. Favor correctness, quick interaction, readable data and clear approval state over decorative effects.

These guidelines adapt the [AI for UI skills](https://aiforui.dev/skills) to the Cloud dashboard and public website. Use the shared components in `apps/cloud/components/ui/` before adding a one-off control or new dependency.

## Interaction rules

| Surface | Behavior | Reason |
| --- | --- | --- |
| Primary and secondary buttons, menu triggers | Slight press feedback on enabled controls; 100 ms release | Confirm the input without postponing its action. |
| Anchored action or project menus | One 140 ms opacity/scale entrance from the measured trigger; adapt origin when flipped or shifted | Show where the surface came from without staggering its contents. |
| Select menus and keyboard selection | Immediate opening and highlighting | Users often select the next item quickly; visuals must not trail input. |
| Information tooltips | 400 ms initial mouse-hover delay; immediately show on keyboard focus, tap, or while another tooltip in the same group is active or was just dismissed | Avoid accidental overlays but make scanning explanations fast. Keep Escape, pointer dismissal and focus working. |
| Sidebar | 280 ms slide under the rail when it is hidden or shown. While it is hidden, the pages of an area open beside the rail on hover and keyboard focus | Show where the pages went and keep each one a single step away. |
| Dialogs | 180 ms subtle opacity/position entrance, a 320 ms rise from the bottom edge on phones, immediate dismissal | Keep context without blocking another action. Use the native dialog focus behavior. |
| Reporting values and table content | No count-up, staggered rows, route-wide fade or movement on hover | Values are evidence, not decoration. Keep them legible and stationary. |
| Loading and action feedback | Static placeholders, explicit loading/status semantics, dedicated pending indicators | Do not imply a report or mutation has finished while it is pending. |
| Reduced motion | Remove movement and transitions on the controls above | Respect OS preference; the interface must still expose identical feedback and state. |

The shared timing tokens live in `apps/cloud/app/globals.css`; anchoring is handled by `useAnchoredLayer`. Prefer CSS for simple feedback and only add a motion library for a demonstrated gesture need. Preserve approval and cancellation semantics: a press animation never applies a change or replaces the actual pending state.

## Shared dashboard composition

Use `DashboardPageHeader` for every dashboard route. It is one slim row with the page name and the main control of the page, level with the project switcher, and on large screens it stays in view while the page scrolls. The sidebar, the header and the loading state share their names from `lib/dashboard/pages.ts`. Do not add a subtitle that says what the page shows. A fact that people cannot see on the page gets an information button beside the heading of the card it belongs to, never beside the page name. Keep the muted canvas, white raised panels, hairline borders and a distinct active navigation state consistent. Settings group related controls in panels instead of decorating every individual row. A settings row has its name and one plain sentence about the current effect on the left and the control on the right. Use `NumberStepper` for a number people adjust. Public tools, provider connections and approval tickets retain their own content structure and safety semantics.

Responsive `DataTable` layouts use their actual container width. Use native table rows when there is room. With less room, every entry becomes one short row: the platform's logo, what the entry is about, and its state and time at the edges (`compact-rows`). Tables without such a layout fall back to labelled rows. Reserve the same geometry in pending and copy feedback, respect focus and keyboard navigation, and keep explicit loading and permission states visible.

## Phones

Below 881 px the sidebar becomes a frame around the page. `app/phone.css` holds these rules, after `globals.css`:

- The project, help and the account stand at the top and scroll away. The pages of the area stay as tabs, and the areas stay as a bar at the bottom.
- The document scrolls, not a box inside it. A chosen page starts at the top, and going back returns to the earlier position.
- The open tab already names the page. A header without a control disappears, one control keeps the name beside it, and two buttons take the row.
- Filters and tabs stay in one row that scrolls sideways, with the open entry in view (`ScrollRow`). A search and its main button share a row.
- Every control reacts within at least 40 px of height. Text fields use 16 px, because iOS zooms into smaller ones.
- A dialog rises from the bottom edge as a sheet. Use `data-autofocus="fine-pointer"` when the first field should not open the keyboard.
- The decision about a change stays in view above the bar. A notice is one tap target with an arrow.

Nothing may exist on large screens only. The source offer and sign-out from the sidebar are on the **Account** page there.

## Overview composition

The Overview should make the report context clear before people read the data. Use a quiet neutral canvas, white metric tiles, and the period and currency in the page header, because they apply to the whole page. Give each KPI a compact icon, clear label, exact value and useful factual caption; never invent trend deltas or sparklines. Keep the orange accent for actions and attention. Campaign activity follows with its selected period and currency, plus a direct report action.

Use container width rather than the viewport alone for responsive reporting. A desktop sidebar or narrow browser panel can leave tablet-sized content: in that case the metric grid becomes two columns and campaign rows become readable summaries instead of squeezing or clipping the table. On phones a campaign shows its platform, name and state first and its figures in columns below, each with room for the full number.

## Approvals

An approval answers four questions in this order: which platform and account, what changes, what to keep in mind, and who asked until when. `ApprovalTicket` shows one change in words that a person uses:

- Platform constants, field names, amounts in micros and requests become plain text in `lib/dashboard/readable-review.ts` and `readable-summary.ts`. Names, ad texts and links stay exactly as people wrote them.
- One budget is shown large. Several are listed, so that the first never passes for the whole change.
- The change stands on the left, level with the page name. The decision stands beside it on a stub and stays in view while a long change scrolls. Without enough room it moves below.
- Every preview on the page can be applied or declined there, except catalog access, which people confirm on the Accounts page. Applying needs a hold because it changes an ad account, declining is one click. When someone cannot decide, the stub says who can.
- Notes that a reviewer decides by stay visible. How a platform checks and applies a change, IDs and the untouched lines of the plan belong in **Technical details**. Nothing of the plan is left out.
- A platform that gets its own write tools adds previews to `test/fixtures/platform-previews.json`. `platform-approvals.test.tsx` then checks that a person can read them.

The history shows the same sentence through `readableRecord`, which keeps the amounts. The recorded original stays in **Details**.

When a preview reads badly, first improve the summary or the review fields in the platform package, because the assistant's own approval card uses them too. Values in `before` must be the same each time they are read. The policy engine compares them before it applies the change.

## Real-world data and responsive checks

Before shipping a new dashboard view, exercise it with a small fixture (not a live connected account):

- Empty accounts, disconnected providers, pending approvals, partial reports, failure and retry.
- Long project/account/campaign names, unbroken IDs, different scripts and emoji.
- Large currency amounts, numeric zeros, unavailable values and mixed currencies. Never shorten or round an already formatted monetary amount just to fit a card. Resize its presentation or allow a readable break.
- 320–430 px phones, a tablet, a desktop and browser zoom. Actions remain reachable; the page must not overflow horizontally. Scroll inside a table when appropriate. Compare the page with the width you set, not with `innerWidth`: Chrome's phone mode widens the window together with the page.
- Safari on an iPhone or in the iOS Simulator. It turns numbers into phone links, formats dates its own way and draws its bars over the page.
- Slow data and font loading: reserve controls and placeholders where possible, do not show stale metrics under a newly selected reporting period, and check layout before/after loading.
- Mouse, touch, Tab, Escape, arrow navigation, rapid switching, disabled/pending controls and reduced-motion settings.

Long campaign names use an expandable native disclosure instead of monopolizing the report. The full underlying name remains available. Oversized metrics scale within their card and retain the exact displayed value.

## Applying the skills to the rest of Adport

1. [Design engineering](https://aiforui.dev/skills/emil-design-eng): review a shared component, explain the before/after, and only change what improves the workflow.
2. [Find opportunities](https://aiforui.dev/skills/find-animation-opportunities) and [remove unnecessary motion](https://aiforui.dev/skills/remove-animations): prioritize frequent account/project switches, menus, dialogs and confirmation feedback; avoid report animations.
3. [Break UI](https://aiforui.dev/skills/break-ui) and [layout stability](https://aiforui.dev/skills/fix-layout-shift): repeat the fixture checks on account access, creative library, policy settings and history, then measure actual load and interaction shifts.
4. [Mobile native](https://aiforui.dev/skills/mobile-native) and [animation performance](https://aiforui.dev/skills/animation-performance): inspect touch targets, input ergonomics and composited motion on narrow and slower devices.

For the marketing site, intentional first-visit transitions may support storytelling, but never delay the primary call to action. For MCP widgets, apply the same readable data, status, mobile and reduced-motion rules with the host's own theme and interaction constraints.

# Console interface guidelines

**Status:** Current | **Last Updated:** December 2026

The Console serves operators during setup, routine monitoring and recovery. Keep the current state, the affected object and the next action readable together. Preserve existing wording, translations, permissions, identifiers, API calls, saved choices and confirmation paths during visual work.

## Shared design

- Start with the existing panel, toolbar, page tabs, status, form, table and dialog components in `console/web/src`. Check the equivalent view on a second page before adding a new pattern.
- Use the existing theme variables for text, surfaces, accents and status colors. Keep the sand and charcoal palette, current typeface and community accents in the default appearance. Check the default and available [Console themes](themes.md). Avoid overriding skin or widget layout choices.
- Use the spacing, inset, radius, target, focus and border variables in `src/interface.css`. Align adjacent controls through flex or grid. Align inputs by their control edge when labels wrap. Let translated text increase row height. Keep destructive commands distinct and pair every state color with text or an icon with a name.
- Prefer logical properties, relative units and flexible tracks with a zero minimum. At wide widths, bound reading lines and use the space for related columns. Check both the intermediate breakpoints and the edges. Keep navigation and the primary page in a single document scroll flow.
- Fit each table to its own panel. Reflow dense records into labeled fields before headings or actions crowd together. Keep every value and control available without horizontal scrolling. Preserve keyboard sorting, disclosure, focus and independent nested controls. Keep vertical lists named and focusable, with sticky headers clear of the first row.
- Reserve space for the last column and its full set of actions. Test the first and last populated rows after vertical scrolling. Verify each target is inside its cell and visible at its center, including when a sticky header is present.
- Keep related actions together in one row when space permits. On narrow panels, center stacked labels and icons and give the buttons equal widths. Check enabled, disabled, locked and unlocked states.
- Size switches and standalone actions to their labels on wide panels. Give spare space to the gap between action groups. A full-width control makes sense for an entire row, such as a sortable heading, a navigation item or a disclosure.
- Show the state and the count first. The single parts behind a count open with a click, and a group with a problem is open from the start.
- Keep a value beside its label at every width. Use `Facts` for pairs, put a switch in front of its text and let spare width add columns. A control that opens something stays in place while it is open.
- The Console is centered and at most 1600 pixels wide, 1760 pixels in windows from 2200 pixels. The extra room goes to more columns. Only 4K windows without display scaling enlarge everything together (`spatial/frame.css`). Boxes beside each other share one height, and a box keeps its height when its state changes. A switch that opens settings saves nothing before the user confirms them.
- The page title and its commands share one row, so the content starts high on the page. On phones the main commands stay visible and the others share a menu named More.
- Use the type scale `--sp-fs-xs` to `--sp-fs-3xl`. The smallest text is 12 pixels at the default text size.

## Accessibility and overlays

- Aim for WCAG 2.2 AA. Check 4.5 to 1 for normal text, 3 to 1 for large type and meaningful control boundaries, visible keyboard focus, 200% enlargement, reduced motion and forced colors. Aim for 44 by 44 CSS pixels on touch screens. Space smaller controls apart.
- Use native controls and associated labels. Use `NamedInput` only for a stand-alone prompt without an associated label. Prefer the original visible label when one exists. Announce results and errors once without moving focus.
- Use `PageTabBar` for page sections. Focus moves with direction-aware arrows, Home and End. Enter or Space selects a view. Verify both left-to-right and right-to-left text.
- Prefer existing dialogs. Give each a name, initial focus, an obvious close control, keyboard containment and return focus. Reuse `modalFocus` for custom overlays that lack their own handling. Keep any specialized focus or cancellation rules. Escape must never confirm an action.
- Size against the visible viewport including safe areas. Allow inner content to scroll. Check the last action with a short viewport and a focused input. Check nested confirmations, menus, tooltips, background scrolling and the original trigger after dismissal.

## Evidence for UI changes

1. Inventory the affected routes, entry states, shared components, panels and overlays before editing. Include initial, busy, empty, long, loaded, failed, disabled and restricted states. Use synthetic data and isolated browser profiles. Keep real services, accounts and saved preferences out of visual tests.
2. Capture before and after screenshots and inspect them visually. Exercise keyboard, touch and pointer interactions. Check portrait, landscape, short heights, text scaling, browser zoom from 80% to 200%, RTL translations, long content, different palettes and supported shell positions.
3. For shared changes test 320, 360, 375, 390, 412, 430, 600, 768, 820, 1024, 1280, 1366, 1440, 1536, 1600, 1920, 2560, 3440 and 3840 CSS pixels, plus nearby breakpoints. Use Chromium, Firefox and WebKit when available. Check for document overflow and clipped controls inside nested regions separately.
4. From `console/web` run focused tests, `npm test` for shared changes, `npm run build`, `npm run check:i18n` and `node ../api/scripts/export-translation-catalog.mjs --check`. Use `node browser-tests/responsive.mjs`, `node browser-tests/localization.mjs`, `npm run build:preview` and `npm run test:preview` for relevant flows. Browser scripts accept an external Playwright installation through `PLAYWRIGHT_MODULE`.
5. Add regression coverage for the defect, review the final visuals a second time and record exactly what ran. Separate browser evidence, unit tests and source review. Identify inaccessible paths and failed checks. Follow the project rules for Git, test-server use and releases.

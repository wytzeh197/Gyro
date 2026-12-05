# Handoff: Gyro design system (Synara-quality) — state as of 2026-11-23

The full plan (Phases 0–9) is in
`/Users/wytze/.claude/plans/quizzical-riding-newt-of-ac17e7a6-e2e8-48ad-a6b0-73ccb0822820.md`.
Read it first. This file says where the work stands and how to continue it.

## Phase 3 continuation

- The icon rewrite now uses `strokeDasharray`. The earlier parser blocker is resolved.
- The Cloud v3, Cloud archive and Remote access dialogs and the sizing-motion fixture now use `Dialog`.
- Sidebar chat deletion uses the shared `Dialog` with alert semantics, Cancel as initial focus, and its existing Escape and backdrop cancel behavior.
- The reviewer and Council writer picker now uses `Popover`. The shared `/trace` model picker retains its inline layout.
- Standard primary, secondary and danger actions in editable production files now use `Button` or `IconButton`. The pass also covered the Project Import actions, the Settings file picker, and Gyro Check status actions. Specialized controls and visual reference fixtures retain their existing presentation.
- `SettingsEmptyState` uses `Empty`, alongside the Workflow, Project Memory, Project Import, Cloud, Remote Access and diff placeholders. `SettingsStatus` uses `StatusChip` and preserves its status meanings.
- Project scanning, SSH connection, Gyro Check, Environment progress, model setup and dictation use shared spinners. The dedicated early startup indicator still lives in the early shell.
- Settings switches and segmented choices use the shared controls. The segmented control retains the sliding selection indicator and now uses Base UI keyboard navigation. `SettingsChoice` wraps the shared Select for the migrated dropdowns. `SettingsSelect` remains for native callers in the protected Settings surface.
- UI and desktop type checks, workbench source checks, the primitives gallery, composer and `/trace`, Workflows, Project Memory, code reviews, theme parity and Usage passed. Settings browser QA passed 73 rendered layouts and 12 interaction checks. The isolated SSH flow passed its dropdown, validation, failure and connection paths. A Cloud save fixture verified the nested dropdown returns focus and Escape closes the dropdown before the dialog.
- The full Remote Access browser suite still has intermittent host activity and reconnect failures. The reconnect timeout also occurred with the original Remote Access dialog served from `HEAD`. The token budget still reports the recorded chat and app-preview violations.

## Decisions already made (don't reopen them)
- Flat controls with no shadows. Depth comes only from 4 elevation tokens: `--gyro-shadow-composer`, `-popover`, `-toast`, `-dialog`.
- Primitives are built on `@base-ui/react` 1.9.0, styled with plain CSS (BEM classes, wrapped in `:where()`). No Tailwind.
- The theme engine works from a seed and ships 12 presets (Phase 5, not started).
- Keep the Gyro brand: Geist, cobalt `#8fa8ff`, attention `#ff7150`, warm dark neutrals. Copy Synara's discipline, not its look.
- Synara is MIT. Any ported file gets a header credit and an entry in `THIRD_PARTY_NOTICES.md` (the file exists).

## Hard rules
- **Don't touch the owner's uncommitted app-preview work on branch `v0.2.0`.** That means:
  - `apps/desktop/src/App.tsx`, `app-preview-client.ts`, `app-preview-fixture.tsx`, `browser-annotations.ts`
  - `packages/ui/src/app-preview-panel.css`/`.tsx`, `chat.css`, `settings-help.tsx`, `surfaces.tsx`, `types.ts`
  - every `.rs` file
  - the docs `cursor-opencode-integration.md`, `features/app-preview-inspection.md`, `permissions.md`, `product-knowledge/browser*`
  - the untracked files `app-preview-device.tsx`, `app-preview-xcode-setup.tsx`, `iphone-preview-geometry.ts`, `app_preview_simulator.rs`, `app_preview_xcode.rs`, `install_reporting.rs`

  `chat.css` and `surfaces.tsx` in particular are off limits: an earlier attempt to edit `chat.css` was blocked.
- **Don't commit, stage or push**, and don't create branches without asking the owner. Work in place, since worktrees were refused.
- **Edit CSS narrowly.** Never reformat a whole file.
- **Never run** `check-ui-tokens --update-budget` or `chat-render --update`.
- **Browser check scripts write into `docs/screenshots/`.** After every run, restore and clean up:
  - `git checkout -q -- docs/screenshots`
  - delete any new untracked PNGs
  - compare against the pre-run snapshot with `git status --porcelain docs`. It must match the list from before the run, which includes the untracked `docs/design/system.md`.
- **Keep the owner's personal details out** of anything you write or send.

## Resolved icon parser blocker
At 10:23 another writer created the untracked `packages/ui/src/icons.ts` and rewrote the `lucide-react` imports in many files to use it, including `surfaces.tsx`, `workspace-sidebar.tsx`, `confirm-dialog.tsx` and `sidebar-project-card.tsx`. Line 142 has `stroke-dasharray:` as an unquoted object key. That's a syntax error, so Vite fails to compile and every browser check breaks.

The current source uses `strokeDasharray`, and both projects type-check.

## Done so far
**Phase 0**
- Baseline screenshots are in `output/design-baseline/`.
- `scripts/check-ui-tokens.mjs` with `ui-token-budget.json` now ratchets shadows, hex, weights, tracking, button and menu classes, and more.
- The spec is in `docs/design/system.md`.

**Phase 1.** Tokens in `styles-foundation.css`, `appearance.css` and `brand.css`:
- elevation, surfaces, three border strengths plus focus, text and icon tiers
- the z-scale (`--gyro-z-*`, `--gyro-layer-*`)
- `--gyro-weight-*`, `--gyro-tracking-*`, and the type roles `--gyro-text-ui*` and `--gyro-text-chat*`

**Phase 2.** Primitives in `packages/ui/src/primitives/`, exported from `@gyro-dev/ui`:

| File | What it holds |
|---|---|
| `button.tsx` | Button, IconButton |
| `popup.tsx` | Menu, ContextMenu, Popover, Select, using `.gyro-popup-surface` |
| `dialog.tsx` | Dialog, AlertDialog (Root, Content with `size` and `showClose`, Header, Body, Footer, Title, Description, HeroBand) |
| `tooltip.tsx` | Tooltip |
| `toast.tsx` | Toast with `useToast` |
| `feedback.tsx` | Kbd, ShortcutPill, Empty, Skeleton, Spinner, LiveStatusSpinner, Shimmer, StatusChip |
| `controls.tsx` | Input, Textarea, SearchField, Switch, Checkbox, Radio, SegmentedControl, Slider |
| `disclosure.tsx` | Tabs, Disclosure |
| `animation-timeline-sync.ts` | the timeline-sync port |
| `primitives.css` | styles for all of the above |

The gallery fixture is `apps/desktop/primitives-gallery.html` with `src/primitives-gallery.tsx`, and its check is `scripts/check-primitives-browser.mjs`.

**Phase 3, step 1: menus migrated** to Menu, Popover or Select:
- `workspace-sidebar.tsx` (session and explorer menus)
- `scm-file-actions.tsx`
- `settings-provider-defaults.tsx`
- `provider-settings-fields.tsx` (`provider-details-position.ts` was deleted)
- `toolbar-overflow.tsx`
- `automation-choice.tsx`
- `cloud-chat-backup.tsx`

The menus inside `surfaces.tsx` are deferred.

**Phase 3, step 2: dialogs migrated** to Dialog or AlertDialog:
- `confirm-dialog.tsx`, keeping the `askConfirmation()`/`confirmAction` API
- `text-prompt.tsx`
- `workspace-rename.tsx`
- `apps/desktop/src/branch-name-dialog.tsx`, `quit-confirm-dialog.tsx`, `config-recovery-dialog.tsx`
- `packages/ui/src/sidebar-project-card.tsx` (Edit project)
- `apps/desktop/src/local-check.tsx` ("Check this work")

The old native `<dialog>` and `::backdrop` CSS for each was removed. Each one's `interaction-motion.css` entry was removed too.

**Check scripts updated:** `check-workbench-ui`, `check-motion-browser`, `check-sidebar-design-browser`, `check-workspace-navigation-browser` and `check-project-memory-browser`. Assertions were replaced, never deleted.

## Next steps, in order
1. **Finish the protected Phase 3 callers once those files are available.** Migrate the remaining chat buttons, empty states, loading indicators and native settings selects. Move `FailureNotice` and the provider CLI readiness banner to shared feedback while retaining their retry and dismissal behavior. The first-run tour waits until Phase 8.
2. **Then Phases 4–9** as in the plan. Phase 5 (theme engine), Phase 6 (density) and Phase 9 (motion) don't depend on each other and can run in parallel.

**Deferred, because they need `surfaces.tsx` or `chat.css` (ask the owner once their app-preview work is committed):**
- old sidebar chat-delete styling in `chat.css`. The dialog already uses the shared surface.
- the `useDialogDismiss` dialogs in `surfaces.tsx` (around lines 18547, 18610 and 18680)
- the composer pickers and the chat switcher and environment popovers
- the settings "Reset UI state" alertdialog

Remove each legacy helper once its remaining callers migrate. The first-run tour also uses `use-dialog-dismiss.ts` and is scheduled for Phase 8.

## Migration patterns that worked
- **When the parent controls mounting**, render it always open and turn a close request into the cancel callback:
  ```tsx
  <Dialog.Root open onOpenChange={(n) => { if (!n) onCancel(); }}>
  ```
  - Give the Content `className="gyro-<old-class>"`, `aria-labelledby`, `initialFocus={ref}` and `size`.
  - Use `Dialog.Title` (it renders an `h2`), so the old `h2` CSS still applies.
- **When a child must hold Escape** (for example, an unsaved draft), the child calls `preventDefault` and the root guards for it:
  ```tsx
  onOpenChange={(n, d) => { if (!n && !d.event?.defaultPrevented) onClose(); }}
  ```
- **Dialogs inside global keyboard handlers:** add an `onKeyDown` on the Content that stops propagation unless the key is Escape.
- **A dialog that can't be dismissed:** `onOpenChange={() => undefined}`.
- **Imperative dialogs** (`confirm-dialog`): re-render with `open={false}`, unmount in `onOpenChangeComplete`, and keep a 1000ms fallback timer.
- **CSS:**
  - Drop the old frame's border, background, box-shadow and `::backdrop`.
  - Keep width and padding on `.gyro-dialog.<old-class>`, using two classes to beat the zero-specificity primitive.
  - Add `display: block; overflow: auto` when the content isn't a flex column.
  - Don't add literal fallbacks inside `var()`.
- **Focus:** it returns to the trigger automatically, so remove any manual focus-restore code.

## Verification
- **Type checks:**
  ```bash
  cd packages/ui && npx tsc --noEmit -p .
  ```
  ```bash
  cd apps/desktop && npx tsc --noEmit -p .
  ```
- **Static checks:**
  ```bash
  node scripts/check-workbench-ui.mjs
  ```
  ```bash
  node scripts/check-webview-dialogs.mjs
  ```
  ```bash
  node scripts/check-ui-tokens.mjs
  ```
- **Browser checks** need the Vite dev server on 127.0.0.1:1438:
  ```bash
  GYRO_TEST_ORIGIN=http://127.0.0.1:1438 node scripts/<check>.mjs
  ```
  Relevant scripts: `check-local-check-browser`, `check-project-memory-browser`, `check-motion-browser`, `check-primitives-browser`, `check-sidebar-design-browser`, `check-workspace-navigation-browser`. Restore `docs/screenshots` after each run.
- **Testing a single component** from the browser console on the Vite origin:
  ```js
  const R = await import('/@id/react');
  const RD = await import('/@id/react-dom/client');
  const M = await import('/@fs/Users/wytze/Gyro/<path>.tsx');
  ```
  Then render with `RD.default.createRoot(...).render(R.default.createElement(...))`.
- **The built-in browser pane, when hidden**, stalls transitions and focus. Force a frame with a screenshot, and press Escape through the computer tool's key action rather than a synthetic event.
- **zsh:** `grep --include=*.css` fails with a glob error. Pipe through `grep -v` instead.

## Known failures that aren't yours (don't "fix" them; list them in your report)
- **`check-ui-tokens`:** the budget rises (hex literals, token literal fallbacks, pill radii, font weights, radius values), the decorative gradients, the chat rule count and the `chat.css:10262` spacing all come from the owner's `chat.css` and `app-preview-panel.css`.
- **`check-local-check-browser`:** fails at about line 495, on the review-fixture "Review changes" button background (`rgb(44,44,43)`), which `chat.css` and `surfaces.tsx` style.
- **`check-motion-browser`:** the dock failure is in the chat surface.
- **The chat-render topbar diff** comes from `chat.css`.
- **The multiple-roots fixture** has a duplicate README key.

## Report back to the owner
Report:
- what was migrated
- which checks pass and which fail, with the output
- what was skipped because it lives in `surfaces.tsx` or `chat.css`

Commit nothing.

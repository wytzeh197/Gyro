# The goal strip uses one name for the approval state

Written against: aeafcd16 (branch v0.2.2, with an uncommitted change to `packages/ui/src/chat.css` that this plan does not touch)

## Evidence chain

- Surface: the goal strip above the composer in the main chat (`SessionGoalStrip`, `packages/ui/src/surfaces.tsx`, at about line 27280), when the goal's run status is `waiting-approval`.
- Problem: in that state the strip names it two different ways:
  - Its `label` reads "Waiting for approval". The label is used as the mark's `title` tooltip and as the start of the strip's `aria-label`.
  - Its visible `statusText` reads "Needs approval".
- Design evidence: every other state in the same strip pairs one word across `label` and `statusText`:

  | State | `label` | `statusText` |
  | --- | --- | --- |
  | blocked | "Goal blocked" | "Blocked" |
  | paused | "Goal paused" | "Paused" |
  | queued | "Goal queued" | "Queued" |

  The chat's run header uses "Needs approval" (`packages/ui/src/chat-run-view.tsx`, about line 311), and so does `docs/design/synara-source-upgrade/2026-10-08/QA.md`.
- Owner: the `label` ternary in `SessionGoalStrip`, at about lines 27331–27342.
- Scope and affected surfaces: the goal strip's tooltip and accessible name in the `waiting-approval` state.
- Uncertainty: none for the wording, which follows the strip's own "Goal <status>" pattern combined with its visible "Needs approval".

## Design decision

Change the `waiting-approval` branch of `label` to "Goal needs approval". The tooltip, the accessible name and the visible status then use the same words, as the strip's other states already do.

## Reuse

- The existing `label` and `statusText` pairs in `SessionGoalStrip`.
- Exemplar: the "Goal blocked" / "Blocked" pair in the same function.

No new primitive is needed.

## Changes

1. `packages/ui/src/surfaces.tsx`, `SessionGoalStrip`, the `label` ternary
   - Change: replace `"Waiting for approval"` with `"Goal needs approval"`.
   - Preserve: every other branch, `statusText`, and the strip's layout and menu.
   - Verify:
     - In the `waiting-approval` state, hovering the goal mark shows "Goal needs approval".
     - The strip's accessible name starts with "Goal needs approval:".

## Scope

- Inherit: the goal strip in the main chat.
- Verify: no test or snapshot asserts the old string. A search of `packages/ui/src` and `apps/desktop/src` found none.
- Exclude:
  - `packages/ui/src/code-mode.ts` (about line 222) and `packages/ui/src/chat-run.ts` (about line 2259), which use "Waiting for approval" for separate run-step rows.
  - `apps/desktop/src/remote-access/settings.tsx` (about line 1043).

  These are different surfaces and are not part of this change.

## Validation

- Product: start a goal whose run needs approval. The strip's visible status, its tooltip and its screen-reader name all say "needs approval".
- Interface: check the goal strip in every run status (active, running, queued, paused, blocked, waiting-approval, completed). Only the waiting-approval tooltip and accessible name change.
- System: confirm that no other strings in `SessionGoalStrip` changed.
- Repository: `pnpm --filter @gyro-dev/ui typecheck` → exits 0.

## Stop conditions

- Stop if `SessionGoalStrip` no longer derives the tooltip and accessible name from `label`.
- Stop if the visible `statusText` for `waiting-approval` is no longer "Needs approval". The pairing would then need a new decision.

## Design documentation

- After acceptance and validation: none.

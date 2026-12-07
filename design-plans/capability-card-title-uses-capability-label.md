# Capability activity cards name the call the way the rest of the chat does

Written against: aeafcd16 (branch v0.2.2, with an uncommitted change to `packages/ui/src/chat.css` that this plan does not touch)

## Evidence chain

- Surface: the main chat transcript in the desktop app. `ChatSurface` and `ChatTurnView` in `packages/ui/src/surfaces.tsx` render `ChatEvent`, which renders `CapabilityActivityCard`.
- Problem: `CapabilityActivityCard` (`packages/ui/src/surfaces.tsx`, at about line 26026) builds its own title. It special-cases one id and otherwise shows the raw capability id with hyphens turned into spaces:
  ```tsx
  {activity.capabilityId === "code-mode-discover"
    ? "Finding available workspace actions"
    : activity.capabilityId.replaceAll("-", " ")}
  ```
  A `workspace-read` call therefore reads "workspace read" in lowercase, while the same chat calls it "Read file" elsewhere: the approved line at about line 25967 renders `Approved · ${capabilityLabel(...)}`. The card's `aria-label` repeats the raw-id pattern (`${activity.capabilityId.replaceAll("-", " ")} ${activity.status}`).
- Design evidence: `packages/ui/src/capability-ui.ts` defines `CAPABILITY_UI`. Its `label` field is documented as the "Settled title in the rail, and the name approval prompts show". `capabilityLabel(capabilityId)` (about line 219) returns that label. For ids missing from the table, it falls back to a sentence-cased, spaced id.
- Owner: `packages/ui/src/capability-ui.ts`, through `capabilityLabel`.
- Scope and affected surfaces: `CapabilityActivityCard` in `packages/ui/src/surfaces.tsx` only.
- Uncertainty: none. `CAPABILITY_UI` already maps `code-mode-discover` to "Finding available workspace actions", so the special case becomes redundant and its text does not change.

## Design decision

Name the card with `capabilityLabel(activity.capabilityId)`, which is the documented source of capability names. This removes a second, hand-rolled naming path. Every card then matches the rail, the approval prompts and the "Approved ·" line, and unknown ids get the same sentence-cased fallback as everywhere else.

## Reuse

- `capabilityLabel` from `packages/ui/src/capability-ui.ts`. It is already imported in `surfaces.tsx` (about line 169).
- Exemplar: the `Approved · ${capabilityLabel(...)}` line in `packages/ui/src/surfaces.tsx`, at about line 25967.

No new primitive is needed.

## Changes

1. `packages/ui/src/surfaces.tsx`, `CapabilityActivityCard`
   - Change:
     - Compute `const title = capabilityLabel(activity.capabilityId);` once.
     - Render `{title}` inside `<strong>` instead of the ternary.
     - Set `aria-label={`${title} ${activity.status}`}`.
   - Preserve:
     - The icon choice, `activity.summary`, the resource label, the status text (`Working` or `capabilityStatusLabel`), the Show button and the terminal actions.
     - The class names `gyro-capability-activity is-${status}`.
   - Verify:
     - A `workspace-read` card shows "Read file".
     - A `code-mode-discover` card still shows "Finding available workspace actions".
     - An id missing from `CAPABILITY_UI` shows a capitalised, spaced name.

2. `packages/ui/src/styles.css`, `.gyro-capability-activity strong`
   - Change: remove `text-transform: capitalize;`. It existed to tidy the raw ids. With real labels it title-cases them ("Read File"), so they no longer match the rail's sentence case. (Found during implementation.)
   - Preserve: the colour, size and weight of the title.
   - Verify: card titles render exactly as `CAPABILITY_UI` spells them.

## Scope

- Inherit: every capability activity card in the main chat transcript, in both `ChatSurface` and `ChatTurnView`.
- Verify: no CSS targets the title text. `styles.css` styles `.gyro-capability-activity strong` by structure only, so longer labels such as "Finding available workspace actions" must still wrap or truncate as before.
- Exclude:
  - `capabilityStatusLabel` and the status column.
  - `chat-run.ts` and the rail, which already use `capabilityLabel`.
  - Any change to the `CAPABILITY_UI` entries themselves.

## Validation

- Product: in a chat, have the agent read a file and run a workspace search. Each activity card's title matches the rail row and any approval prompt for the same call.
- Interface:
  - Check running, completed, failed and inactive cards, a card with a resource label, and the longest label ("Finding available workspace actions").
  - Check at the default window width and at the narrowest supported chat width.
- System:
  - No new naming helper or lookup is added.
  - Inside `CapabilityActivityCard`, `grep -n 'capabilityId.replaceAll' packages/ui/src/surfaces.tsx` returns no hits.
- Repository: `pnpm --filter @gyro-dev/ui typecheck` → exits 0.

## Stop conditions

- Stop if `capabilityLabel` is no longer exported from `capability-ui.ts`, or if its fallback has changed to something other than a readable name.
- Stop if `CapabilityActivityCard` is no longer rendered in the main chat transcript, or if its title has been moved to another component.

## Design documentation

- After acceptance and validation: none. `capability-ui.ts` already documents the label as the capability's name.

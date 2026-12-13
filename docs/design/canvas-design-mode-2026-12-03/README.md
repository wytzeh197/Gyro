# Canvas design mode

Canvas used to be one thing: an HTML document that the model rewrote whole. A
one-line change cost a 15 KB document, a revision, and an iframe remount. Design
mode adds a second kind of canvas — a retained scene edited by ops — while the
HTML path keeps its pointer/type channel for prototypes.

## Two kinds of canvas item

|                   | `format: "html"`                                | `format: "design"`                          |
| ----------------- | ----------------------------------------------- | ------------------------------------------- |
| Stored as         | HTML fragment                                   | `gyro.design.v1` JSON                       |
| Model writes with | `gyro_artifact_create` / `gyro_artifact_update` | `gyro_canvas_apply` (ops)                   |
| Model reads with  | `gyro_canvas_read` (text, refs, boxes)          | `gyro_canvas_read` (ids, tree, full, or a delta since a revision) |
| Probes with       | `gyro_canvas_pointer` / `gyro_canvas_type`      | `gyro_canvas_pointer` (select, drag), revision scrubber |
| Update cost       | whole document + paint                          | one op batch, patched nodes                 |

`gyro_canvas_apply` never asks a panel for anything: it opens the session store,
applies ops, commits the artifact, and broadcasts the update. A design can be
built and revised with the Canvas pane closed.

## Document

```jsonc
{
  "schema": "gyro.design.v1",
  "name": "Landing",
  "width": 1200,
  "height": 800,
  "colorScheme": "dark",
  "theme": { "bg": "#0b0c10", "ink": "#f5f6f8", "accent": "#5b8cff" },
  "components": {
    "button/primary": { "id": "master", "type": "text", "text": "Button" },
  },
  "nodes": [
    {
      "id": "hero",
      "type": "frame",
      "layout": { "dir": "col", "gap": 24, "pad": 64 },
    },
    { "id": "title", "type": "text", "parent": "hero", "text": "Ship faster" },
    {
      "id": "cta",
      "type": "instance",
      "parent": "hero",
      "component": "button/primary",
      "overrides": { "text": "Get started" },
    },
  ],
}
```

Node types: `frame`, `text`, `rect`, `instance`. Style values may reference a
theme token as `"$accent"`. Instances render the component master and override
its text. Limits: 400 nodes, depth 24, 4 000 characters of text per node, 64
theme tokens, 48 components, 256 KB of stored JSON.

## Ops

One batch, applied atomically; validation runs before anything is committed.

| `op`        | Fields                                   | Effect                                                      |
| ----------- | ---------------------------------------- | ----------------------------------------------------------- |
| `add`       | `id`, `type`, `parent`, plus node props  | adds one node and, with `children`, its whole subtree; `parent` defaults to the enclosing add |
| `set`       | `id`, `props` (or inline fields)         | merges node props; `style`/`layout`/`font` merge key by key |
| `move`      | `id`, `parent`, `index`                  | reparents; refuses cycles                                   |
| `remove`    | `id`                                     | removes the node and its subtree                            |
| `theme`     | `tokens`, `replace`                      | merges or replaces palette tokens                           |
| `component` | `name`, `node`                           | defines a component master                                  |
| `doc`       | `name`, `width`, `height`, `colorScheme` | document-level properties                                   |

The reply is a diff, not the document:

```jsonc
{
  "artifactId": "landing",
  "revision": 3,
  "created": false,
  "applied": 4,
  "nodes": 12,
  "applyMs": 0,
  "changed": [
    { "id": "title", "action": "updated", "props": ["text"] },
    {
      "id": "cta",
      "action": "added",
      "props": ["type", "parent", "component"],
    },
  ],
}
```

`expectedRevision` is the CAS token.

## The model pointer

Both canvases show the same pointer the Browser shows: a Gyro arrow that glides
on the frame clock, with an arrival pulse and a ripple where a button went
down. Nothing waits for it. An action dispatches at its real coordinates
immediately and the cursor catches up on its own frames, so a click costs the
same whether the pointer crosses the page or is already there.

`gyro_canvas_pointer` works on a design as well as an HTML prototype. A design
has no free coordinates — a node's place is its parent and its order among its
siblings — so the pointer speaks in those terms:

| Action            | Effect on a design                                                |
| ----------------- | ----------------------------------------------------------------- |
| `click`           | Selects the node under the point, or the node named by `ref`      |
| `move` / `hover`  | Glides to the node and names it, without selecting                |
| `drag`            | Reports where the node would land; the host commits one `move` op |
| `scroll`          | Refused: a design has no scroll target                            |

A drop onto a node places the dragged node beside it, in that node's frame; a
drop onto a frame's own space, or into a gap between its children, places it
inside that frame. The index comes from where the pointer sits among the
frame's other children. A drag that would not change anything reports that and
commits nothing. The frame never rewrites the scene itself: it answers with the
node, the drop frame, and the index, and `canvas_design::apply_pointer_move`
commits it through the ordinary op path, so a dragged node is a normal revision
with the same history, undo, and reply as any other apply.

## Cost

A design turn is cheap when both halves of the loop are small: the ops the model
writes and the readout it gets back. Ops are already a few hundred bytes; reads
were not, because `gyro_canvas_read` returned the whole scene even when
`sinceRevision` was given.

`gyro_canvas_read` is now a budgeted read with four knobs:

| Knob            | Effect                                                       |
| --------------- | ------------------------------------------------------------ |
| `sinceRevision` | delta only: what changed and the new values, no scene        |
| `view`          | `ids` (id and type), `tree` (nested, default), `full` (every settable field) |
| `nodes`         | only these ids and their subtrees                            |
| `maxBytes`      | node-list budget, 6000 B by default, 24000 B at most         |
| `layout`        | also measure the painted scene in the pane: `boxes` (`[x, y, w, h]` from the design's top-left, at most 120) and `issues` (`outside-parent`, `clipped`, `text-overflow`, `text-clipped`, `empty`, at most 40), at the pane's `width` |

What does not fit is reported as `omitted` instead of silently growing the
reply. An unknown id in `nodes` comes back as `missing` rather than an error,
because a failed read costs a whole turn. `replyBytes` on both `gyro_canvas_read`
and `gyro_canvas_apply` is the receipt for the call.

Measured on the shared fixture (12 nodes, 3 063 B document):

| Read                               | Bytes  | Rough tokens |
| ---------------------------------- | ------ | ------------ |
| `view: "ids"`, whole scene         | 481    | 120          |
| `view: "tree"`, whole scene        | 1 142  | 285          |
| `view: "full"`, whole scene        | 2 021  | 505          |
| `view: "full"`, `nodes: ["card-fast"]` | 670 | 168          |
| `sinceRevision` after two edits    | 211    | 53           |
| apply reply (diff)                 | 120    | 30           |

So a follow-up edit needs about 50 tokens of context instead of 350, and a
question about one node costs a sixth of a full scene. `crates/gyro-core/tests/
design_cost.rs` pins these ratios, so a change that makes reads more expensive
fails the build.

Reading a value the model never set is the other silent cost: it guesses, then
pays for a second op. `view: "full"` with `nodes` answers that in one call, and
`set` merges, so the op only has to carry the key that moves.

## Revision policy

Design turns apply several batches. `ArtifactUpdateInput::coalesce_turn` keeps
one revision per turn: the first apply creates revision N, later applies in the
same turn replace it, so a long design session does not burn the 50-revision
history. Revision scrubbing in the pane therefore steps by turn, not by op.

## Runtime protocol

`apps/desktop/public/canvas-runtime.html` is now one persistent document. The
pane never remounts it for a content change:

- `gyro.canvas.patch` / `gyro.canvas.paint` — `{ html, revision }`; the runtime
  morphs `#gyro-canvas-root`, matching elements by `data-gyro-node`, updates head
  styles, runs only newly inserted scripts, and replies `gyro.canvas.painted`.
- `gyro.canvas.select` — `{ id }`; outlines the node and reports clicks back as
  `gyro.canvas.selected`.
- `gyro.canvas.agent` — read/pointer/type channel for HTML prototypes, plus
  `layout` for a design: node boxes and layout issues, with the painted revision.

A read without an id follows the item open in the panel. With the panel closed
it falls back to the chat's newest design, so a stored scene still reads.

The iframe is keyed by artifact id and an explicit restart counter. Images are
opt-in (`screenshot: true` on `gyro_canvas_read`, HTML or design) and cached per
`(artifactId, revision)` in the desktop client.

## Baseline (measured, this machine)

Fixture: 14 nodes, 5 ops, one theme token, one component.

| Step                    | Before                            | Now                                         |
| ----------------------- | --------------------------------- | ------------------------------------------- |
| Model output per tweak  | whole 15 KB HTML document         | ~200 bytes of ops                           |
| Apply                   | validation + full content replace | 0.41 ms for 5 ops (Rust)                    |
| Paint                   | iframe remount + document reload  | 0.13 ms HTML render, morph patch            |
| Reply                   | full readout + macOS PNG capture  | 1.1 KB tree read, 211 B after an edit, no capture |
| Network/pixels per edit | 1 screenshot, every time          | 0 by default                                |

The numbers come from `shared_landing_fixture_parses_applies_and_stays_fast`
(apply) and a 200-iteration render loop over the same fixture (paint).

## Verification

- `cargo test -p gyro-core --lib design::` — scene parse/validate/apply/diff,
  plus the shared `tests/fixtures/design/landing.*` fixture.
- `cargo test -p gyro-core --test design_cost` — the read receipt: ids < tree <
  full, a two-node delta under a third of a tree read, and a targeted read
  cheaper than the scene.
- `cargo test -p gyro-core --lib artifact_storage` — revision coalescing.
- `pnpm test:canvas-design` — the same fixture through the pane renderer:
  deterministic paint, single-string text patch, bounded readout, escaped text.
- `pnpm test:canvas-runtime-browser` — headless browser: a second paint keeps the
  frame window (marker survives), keeps an untouched node's element identity,
  updates the changed text, and outlines a selected node.

import { readFileSync } from "./read-product-source.mjs";
import { readRepoSource } from "./read-repo-source.mjs";
import assert from "node:assert/strict";


import {
  branchChipFromHeads,
  branchChipText,
  environmentActions,
  environmentNotice,
  environmentSync,
  middleTruncate,
  projectFolderBranches,
  toggleOpenFolder,
} from "../packages/ui/src/environment-actions.ts";

const repo = (overrides = {}) => ({
  provider: "git",
  available: true,
  branch: "release/v0.1.0-alpha.48.8",
  upstream: undefined,
  ahead: 0,
  behind: 0,
  additions: 0,
  deletions: 0,
  statsPartial: false,
  files: [],
  ...overrides,
});

const file = (path) => ({
  path,
  state: "modified",
  staged: false,
  additions: 3,
  deletions: 1,
});

const byId = (sourceControl) =>
  Object.fromEntries(
    environmentActions(sourceControl).map((action) => [action.id, action]),
  );

// Every row explains itself. A greyed row with no reason is the gap these rows
// were added to close, so an empty detail is a failure in every state.
for (const state of [
  undefined,
  repo({ available: false }),
  repo(),
  repo({ files: [file("a.ts")] }),
  repo({ upstream: "origin/main", ahead: 2 }),
  repo({ upstream: "origin/main" }),
]) {
  for (const action of environmentActions(state)) {
    assert.ok(
      action.detail.trim().length > 0,
      `${action.id} must say why it is offered or blocked`,
    );
    assert.equal(
      Boolean(action.intent),
      action.enabled,
      `${action.id} carries an intent exactly when it is enabled`,
    );
  }
}

// Uncommitted work routes to Review, because a commit needs a message and the
// message field lives there. Running `commit` straight from the popover would
// either invent a second message field or commit with a stale one.
{
  const actions = byId(repo({ files: [file("a.ts"), file("b.ts")] }));
  assert.equal(actions["commit-or-push"].enabled, true);
  assert.equal(actions["commit-or-push"].detail, "2 files to commit");
  assert.deepEqual(actions["commit-or-push"].intent, { kind: "review" });
}

// One file reads as one file, not "1 files".
assert.equal(
  byId(repo({ files: [file("a.ts")] }))["commit-or-push"].detail,
  "1 file to commit",
);

// A branch with no upstream reports ahead: 0 because git has nothing to count
// against. Reading that as "nothing to push" would block the row at exactly the
// moment publishing is the point — this is the current alpha-48.8 branch.
{
  const actions = byId(repo());
  assert.equal(actions["commit-or-push"].enabled, true);
  assert.equal(actions["commit-or-push"].detail, "Publish this branch");
  assert.deepEqual(actions["commit-or-push"].intent, {
    kind: "git",
    actionId: "push",
  });
  assert.equal(actions["create-pull-request"].enabled, false);
  assert.equal(actions["create-pull-request"].detail, "Push the branch first");
}

// Committed but unpushed work pushes; a pull request would miss the commits.
{
  const actions = byId(repo({ upstream: "origin/main", ahead: 2 }));
  assert.deepEqual(actions["commit-or-push"].intent, {
    kind: "git",
    actionId: "push",
  });
  assert.equal(actions["commit-or-push"].detail, "2 commits to push");
  assert.equal(actions["create-pull-request"].enabled, false);
  assert.equal(
    actions["create-pull-request"].detail,
    "2 commits not pushed yet",
  );
}

// A published branch in sync is the one state where the pull request is real
// and there is nothing left to send.
{
  const actions = byId(repo({ upstream: "origin/main" }));
  assert.equal(actions["commit-or-push"].enabled, false);
  assert.equal(actions["commit-or-push"].detail, "Nothing to commit or push");
  assert.equal(actions["create-pull-request"].enabled, true);
  assert.deepEqual(actions["create-pull-request"].intent, {
    kind: "git",
    actionId: "open-pr",
  });
}

// Outside a repository neither row pretends to work.
for (const state of [undefined, repo({ available: false })]) {
  for (const action of environmentActions(state)) {
    assert.equal(action.enabled, false);
    assert.equal(action.detail, "No repository here");
  }
}

// A deleted remote branch reports no ahead count, but pushing is what restores
// it — and a pull request against a ref that is gone cannot open.
{
  const actions = byId(
    repo({ upstream: "origin/feature", upstreamGone: true }),
  );
  assert.equal(actions["commit-or-push"].enabled, true);
  assert.equal(actions["commit-or-push"].detail, "Publish this branch again");
  assert.equal(actions["create-pull-request"].enabled, false);
}

// Nothing can be pushed or proposed from a detached HEAD.
{
  const actions = byId(repo({ branch: "(detached)", detached: true }));
  assert.equal(actions["commit-or-push"].enabled, false);
  assert.equal(actions["create-pull-request"].enabled, false);
}

// Sync names where the branch stands, in the fewest characters.
assert.equal(environmentSync(undefined), undefined);
assert.equal(environmentSync(repo()).label, "Not published");
assert.equal(
  environmentSync(repo({ upstream: "origin/main" })).label,
  "Up to date",
);
assert.equal(
  environmentSync(repo({ upstream: "origin/main", ahead: 2 })).label,
  "↑2",
);
assert.equal(
  environmentSync(repo({ upstream: "origin/main", behind: 1 })).label,
  "↓1",
);
{
  const diverged = environmentSync(
    repo({ upstream: "origin/main", ahead: 2, behind: 1 }),
  );
  assert.equal(diverged.label, "↑2 ↓1");
  assert.equal(diverged.tone, "warning");
}
assert.equal(
  environmentSync(repo({ upstream: "origin/x", upstreamGone: true })).label,
  "Remote deleted",
);
assert.equal(environmentSync(repo({ detached: true })).label, "Detached");

// The notice surfaces the most blocking state first, and nothing when healthy.
assert.equal(environmentNotice(repo()), undefined);
assert.equal(
  environmentNotice(
    repo({
      operation: "rebase",
      files: [{ ...file("a.ts"), state: "conflicted" }],
    }),
  ),
  "Rebase in progress with 1 conflict",
);
assert.equal(
  environmentNotice(
    repo({ files: [{ ...file("a.ts"), state: "conflicted" }] }),
  ),
  "1 conflicted file",
);
assert.equal(
  environmentNotice(repo({ error: "git timed out" })),
  "git timed out",
);

// Long branches keep both their family and the part that tells them apart.
assert.equal(middleTruncate("main", 24), "main");
{
  const short = middleTruncate("release/v0.1.0-alpha.49.3-hotfix", 24);
  assert.equal(short.length, 24);
  assert.ok(short.startsWith("release/"));
  assert.ok(short.endsWith("hotfix"));
}

// The popover's readiness rule has to match the Review surface's git action
// strip: two places offering "push" must not disagree about whether it is
// possible. Both derive it from ahead > 0 || no upstream.
const workbenchState = readFileSync(
  new URL("../packages/ui/src/workbench-state.ts", import.meta.url),
  "utf8",
);
assert.ok(
  /sourceControl\.ahead > 0 \|\| !hasUpstream/.test(workbenchState),
  "Review's push readiness should still be ahead > 0 || no upstream",
);
const actionsModule = readFileSync(
  new URL("../packages/ui/src/environment-actions.ts", import.meta.url),
  "utf8",
);
assert.ok(
  /sourceControl\.ahead > 0 \|\| !sourceControl\.upstream/.test(actionsModule),
  "Environment's push readiness should match Review's",
);

// The rows have to be rendered, wired to the real git runner, and styled — a
// pure module nothing calls would pass every assertion above and ship nothing.
const surfaces = readRepoSource(
  new URL("../packages/ui/src/surfaces.tsx", import.meta.url),
  "utf8",
);
assert.ok(
  surfaces.includes("environmentActions(sourceControl)"),
  "The Environment popover should render the derived action rows",
);
assert.ok(
  surfaces.includes("onRunGitAction={railDiffTools?.onRunGitAction}"),
  "Environment git rows should run the same actions the Review surface runs",
);
assert.ok(
  /action\.intent\?\.kind === "review" \|\| Boolean\(onRunGitAction\)/.test(
    surfaces,
  ),
  "A git row with no handler behind it should read as unavailable",
);
const styles = readRepoSource(
  new URL("../packages/ui/src/styles.css", import.meta.url),
  "utf8",
);
for (const selector of [
  ".gyro-chat-environment-popover-actions {",
  ".gyro-chat-environment-popover-actions > button:disabled {",
]) {
  assert.ok(styles.includes(selector), `styles.css should define ${selector}`);
}

console.log("environment actions checks passed");

// The card follows the chat: work in flight leads and promotes nothing; a
// settled turn promotes exactly the next step.
{
  const { environmentFocus } = await import(
    "../packages/ui/src/environment-actions.ts"
  );
  const dirty = repo({
    upstream: "origin/feature",
    detailsLoaded: true,
    files: [file("src/a.ts")],
  });
  const running = environmentFocus({
    isRunning: true,
    planCurrent: 3,
    planDone: 2,
    planSteps: 4,
    sourceControl: dirty,
  });
  assert.equal(running.focus, "working");
  assert.equal(running.primaryAction, undefined);
  assert.equal(running.status, "Step 3 of 4");
  assert.equal(
    environmentFocus({ workingSubagents: 2, sourceControl: dirty }).status,
    "2 agents active",
  );
  // A step left in progress by a stopped turn is not work in flight.
  assert.equal(
    environmentFocus({ planCurrent: 3, planSteps: 4, sourceControl: dirty })
      .focus,
    "commit",
  );
  const commit = environmentFocus({ sourceControl: dirty });
  assert.equal(commit.primaryAction, "commit-or-push");
  assert.equal(commit.status, "Ready to commit");
  assert.equal(
    environmentFocus({
      sourceControl: repo({
        upstream: "origin/feature",
        ahead: 2,
        detailsLoaded: true,
      }),
    }).focus,
    "push",
  );
  const review = environmentFocus({
    sourceControl: repo({
      upstream: "origin/feature",
      detailsLoaded: true,
      comparedToMain: { additions: 10, deletions: 2, partial: false },
    }),
  });
  assert.equal(review.focus, "pull-request");
  assert.equal(review.primaryAction, "create-pull-request");
  // Without a git handler the row is drawn disabled, so it is not promoted.
  assert.equal(
    environmentFocus({
      canRunGitActions: false,
      sourceControl: repo({
        upstream: "origin/feature",
        detailsLoaded: true,
        comparedToMain: { additions: 10, deletions: 2, partial: false },
      }),
    }).focus,
    "idle",
  );
  // In sync with no branch diff (main itself): nothing to promote.
  const idle = environmentFocus({
    planDone: 2,
    planSteps: 4,
    sourceControl: repo({ upstream: "origin/main", detailsLoaded: true }),
  });
  assert.equal(idle.focus, "idle");
  assert.equal(idle.primaryAction, undefined);
  assert.equal(idle.status, "2 steps left");
  // A status read still landing promotes nothing.
  assert.equal(
    environmentFocus({
      sourceControl: { ...dirty, detailsLoaded: false },
    }).focus,
    "idle",
  );
}

{
  // A project's other folders each show their branch; the chat's own folder
  // is the card's existing row.
  const catalogs = new Map([
    ["/Users/me/Gyro", { available: true, current: "v0.2.2", worktrees: [{ path: "/w/gyro-wt" }] }],
    ["/Users/me/Documents/gyro-website", { available: true, current: "main" }],
    ["/Users/me/notes", { available: false }],
  ]);
  const folders = [...catalogs.keys()];
  const catalogFor = (folder) => catalogs.get(folder);
  const website = {
    folder: "/Users/me/Documents/gyro-website",
    name: "gyro-website",
    branch: "main",
  };
  assert.deepEqual(
    projectFolderBranches(folders, catalogFor, "/Users/me/Gyro/"),
    [website],
  );
  // A worktree chat belongs to the folder that owns the worktree.
  assert.deepEqual(projectFolderBranches(folders, catalogFor, "/w/gyro-wt"), [
    website,
  ]);
  assert.deepEqual(
    projectFolderBranches(folders, catalogFor, "/Users/me/Documents/gyro-website/src"),
    [{ folder: "/Users/me/Gyro", name: "Gyro", branch: "v0.2.2" }],
  );
  // One folder keeps the card as it was.
  assert.deepEqual(projectFolderBranches(["/Users/me/Gyro"], catalogFor, "/Users/me/Gyro"), []);
}

{
  // The +N is the backend's count, shown before any folder catalog is loaded.
  const heads = {
    chipBranch: "v0.2.2",
    otherBranchCount: 1,
    currents: ["v0.2.2", "main"],
  };
  assert.deepEqual(
    branchChipFromHeads({
      branchLabel: "main",
      openCatalogAvailable: false,
      folderCurrents: [],
      heads,
    }),
    { branch: "v0.2.2", otherCount: 1 },
  );
  // Once the catalogs agree, the chip still uses that backend count.
  assert.deepEqual(
    branchChipFromHeads({
      branchLabel: "v0.2.2",
      openCatalogAvailable: true,
      folderCurrents: ["v0.2.2", "main"],
      heads,
    }),
    { branch: "v0.2.2", otherCount: 1 },
  );
  // A checkout that the catalogs already show wins until the next backend read.
  assert.deepEqual(
    branchChipFromHeads({
      branchLabel: "main",
      openCatalogAvailable: true,
      folderCurrents: ["main"],
      heads,
    }),
    { branch: "main", otherCount: 0 },
  );
  // One folder, no backend read: the chip is the open branch with no +N.
  assert.deepEqual(
    branchChipFromHeads({
      branchLabel: "v0.2.2",
      openCatalogAvailable: true,
      folderCurrents: ["v0.2.2"],
    }),
    { branch: "v0.2.2", otherCount: 0 },
  );
}

{
  // The chip names what +N counts, and caps at +9; the tooltip has the rest.
  assert.equal(branchChipText({ branch: "main", otherCount: 0 }), "main");
  assert.equal(branchChipText({ branch: "main", otherCount: 1 }), "main +1 folder");
  assert.equal(branchChipText({ branch: "main", otherCount: 2 }), "main +2 folders");
  assert.equal(branchChipText({ branch: "main", otherCount: 14 }), "main +9 folders");
}

{
  // Folder groups open and close on their own, so several stay open.
  const open = toggleOpenFolder(["/w/web"], "/w/api");
  assert.deepEqual(open, ["/w/web", "/w/api"]);
  assert.deepEqual(toggleOpenFolder(open, "/w/web"), ["/w/api"]);
  assert.deepEqual(toggleOpenFolder([], "/w/docs"), ["/w/docs"]);
}

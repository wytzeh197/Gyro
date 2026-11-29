import { invoke } from "@tauri-apps/api/core";

export type JourneyStage =
  | "composer-usable"
  | "chat-resumed"
  | "turn-settled"
  | "workspace-usable";

const sent = new Set<JourneyStage>();
let enabled: boolean | null = null;
let workspace: string | null = null;

function normalize(path: string) {
  return path.replace(/\/+$/, "");
}

async function reportEnabled() {
  if (!("__TAURI_INTERNALS__" in window)) return false;
  if (enabled === null) {
    enabled = await invoke<boolean>("journey_report_enabled").catch(() => false);
  }
  return enabled;
}

export function markJourney(stage: JourneyStage) {
  if (sent.has(stage)) return;
  sent.add(stage);
  void reportEnabled().then((on) => {
    if (!on) return;
    void invoke("journey_report_mark", { stage }).catch(() => undefined);
  });
}

export function rememberJourneyWorkspace(path: string) {
  workspace = normalize(path);
}

export async function noteJourneyGitStatus(root: string) {
  if (!workspace || normalize(root) !== workspace) return;
  await invoke("git_diff", { request: { workspacePath: root } }).catch(
    () => undefined,
  );
  await new Promise<void>((resolve) => {
    requestAnimationFrame(() => requestAnimationFrame(() => resolve()));
  });
  markJourney("workspace-usable");
}


import { invoke } from "@tauri-apps/api/core";
import type { SessionEvent } from "@gyro-dev/ui";

export type AdvisorConsultResponse = {
  advisorSessionId: string;
  providerId: string;
  providerLabel: string;
  modelId?: string | null;
  assistantEvent: SessionEvent;
};

const ADVISOR_PREFIX = /^\/advisor(?:\s+([\s\S]+))?$/i;

/** Extracts the question from a `/advisor <question>` composer message, if any. */
export function parseAdvisorCommand(message: string): string | null {
  const match = ADVISOR_PREFIX.exec(message.trim());
  if (!match) return null;
  return (match[1] ?? "").trim();
}

export function runAdvisorConsult(args: {
  sessionId: string;
  question: string;
  context?: string;
  turnId?: string;
}): Promise<AdvisorConsultResponse> {
  return invoke<AdvisorConsultResponse>("run_advisor_consult", args);
}

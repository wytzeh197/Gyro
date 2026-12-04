import type { CommandProfile } from "./types.ts";

/**
 * Built-ins that left the picker, and the provider that takes over a saved
 * selection. Saved chats keep the old identity; sign-ins never transfer.
 * The native config migration (`normalize_legacy_state`) makes the same choice.
 */
const RETIRED_PROVIDERS: Record<string, string> = {
  gemini: "antigravity",
  cursor: "xai",
};

const RETIRED_PROFILE_IDS = ["gemini", "gemini-cli", "cursor", "cursor-agent"];

export function isRetiredProviderId(
  providerId: unknown,
): providerId is "gemini" | "cursor" {
  return typeof providerId === "string" && Object.hasOwn(RETIRED_PROVIDERS, providerId);
}

export function retiredProviderReplacement(providerId: string | null | undefined) {
  return providerId && isRetiredProviderId(providerId)
    ? RETIRED_PROVIDERS[providerId]
    : providerId;
}

export function isRetiredCommandProfile(
  profile: Pick<CommandProfile, "id" | "providerId">,
) {
  return (
    isRetiredProviderId(profile.providerId) ||
    RETIRED_PROFILE_IDS.includes(profile.id)
  );
}

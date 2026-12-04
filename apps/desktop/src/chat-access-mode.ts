import type { ApprovalMode, GyroConfig, Session } from "@gyro-dev/ui";

export type ChatFullAccessGrant = {
  providerId?: string;
  workspacePath?: string;
  workspaceRevision?: number;
};

export type ChatAccessOverride =
  | { mode: "gated" | "auto" }
  | { mode: "direct"; grant?: ChatFullAccessGrant };

export type ChatAccessOverrideMap = Record<string, ChatAccessOverride>;

export type EffectiveChatAccess = {
  requireCommandApproval: boolean;
  requireFileEditApproval: boolean;
  fullAccess: boolean;
};

export function isDefaultFullAccess(config: GyroConfig): boolean {
  return Boolean(
    config.fullAccess &&
      !config.requireCommandApproval &&
      !config.requireFileEditApproval,
  );
}

export function configWithDefaultApprovalMode(
  config: GyroConfig,
  mode: ApprovalMode,
): GyroConfig {
  if (mode === "direct") {
    return {
      ...config,
      requireCommandApproval: false,
      requireFileEditApproval: false,
      fullAccess: true,
    };
  }
  const ask = mode === "gated";
  return {
    ...config,
    requireCommandApproval: ask,
    requireFileEditApproval: ask,
    fullAccess: false,
  };
}

export function hasValidDirectGrant(
  override: ChatAccessOverride | undefined,
  session?: Session,
): boolean {
  if (override?.mode !== "direct") return false;
  if (!session) return true;
  const grant = override.grant;
  if (!grant) return false;
  return (
    grant.providerId === session.providerId &&
    grant.workspacePath === session.workspacePath &&
    grant.workspaceRevision === session.workspaceIdentity?.revision
  );
}

export function resolveEffectiveChatAccess(
  config: GyroConfig,
  overrides: ChatAccessOverrideMap,
  session?: Session,
  chatKey?: string,
): EffectiveChatAccess {
  const override =
    (session ? overrides[session.id] : undefined) ??
    (chatKey ? overrides[chatKey] : undefined);
  if (override?.mode === "gated") {
    return {
      requireCommandApproval: true,
      requireFileEditApproval: true,
      fullAccess: false,
    };
  }
  if (override?.mode === "auto") {
    return {
      requireCommandApproval: false,
      requireFileEditApproval: false,
      fullAccess: false,
    };
  }
  if (override?.mode === "direct") {
    if (
      !session ||
      hasValidDirectGrant(override, session) ||
      isDefaultFullAccess(config)
    ) {
      return {
        requireCommandApproval: false,
        requireFileEditApproval: false,
        fullAccess: true,
      };
    }
  }
  if (isDefaultFullAccess(config)) {
    return {
      requireCommandApproval: false,
      requireFileEditApproval: false,
      fullAccess: true,
    };
  }
  return {
    requireCommandApproval: config.requireCommandApproval,
    requireFileEditApproval: config.requireFileEditApproval,
    fullAccess: false,
  };
}

export function applyChatAccessToConfig(
  config: GyroConfig,
  overrides: ChatAccessOverrideMap,
  session?: Session,
  chatKey?: string,
): GyroConfig {
  const effective = resolveEffectiveChatAccess(
    config,
    overrides,
    session,
    chatKey,
  );
  if (
    Boolean(config.fullAccess) === effective.fullAccess &&
    config.requireCommandApproval === effective.requireCommandApproval &&
    config.requireFileEditApproval === effective.requireFileEditApproval
  ) {
    return config;
  }
  return { ...config, ...effective };
}

export function resolveTurnChatAccess(
  config: GyroConfig,
  overrides: ChatAccessOverrideMap,
  session: Session | undefined,
  chatKey: string | undefined,
  overrideContext?: {
    requireCommandApproval?: boolean;
    requireFileEditApproval?: boolean;
    fullAccess?: boolean;
    retryTurnId?: string;
    queuedDelivery?: boolean;
  },
): EffectiveChatAccess {
  const effective = resolveEffectiveChatAccess(
    config,
    overrides,
    session,
    chatKey,
  );
  const regularFullAccess = isDefaultFullAccess(config);
  const allowFullAccess =
    regularFullAccess ||
    (!overrideContext?.retryTurnId && !overrideContext?.queuedDelivery);
  const fullAccess = allowFullAccess
    ? (overrideContext?.fullAccess ?? effective.fullAccess)
    : false;
  if (fullAccess) {
    return {
      requireCommandApproval: false,
      requireFileEditApproval: false,
      fullAccess: true,
    };
  }
  // When a per-chat Full Access turn opts out on retry/queue, re-enter under
  // the regular saved approval flags rather than the cleared Full Access flags.
  if (effective.fullAccess && !allowFullAccess) {
    return {
      requireCommandApproval: config.requireCommandApproval,
      requireFileEditApproval: config.requireFileEditApproval,
      fullAccess: false,
    };
  }
  return {
    requireCommandApproval:
      overrideContext?.requireCommandApproval ??
      effective.requireCommandApproval,
    requireFileEditApproval:
      overrideContext?.requireFileEditApproval ??
      effective.requireFileEditApproval,
    fullAccess: false,
  };
}

export function withChatAccessOverride(
  overrides: ChatAccessOverrideMap,
  key: string,
  override: ChatAccessOverride | undefined,
): ChatAccessOverrideMap {
  if (!override) {
    if (!(key in overrides)) return overrides;
    const next = { ...overrides };
    delete next[key];
    return next;
  }
  return { ...overrides, [key]: override };
}

export function migrateDraftAccessOverride(
  overrides: ChatAccessOverrideMap,
  draftKey: string,
  sessionId: string,
  grant?: ChatFullAccessGrant,
): ChatAccessOverrideMap {
  const existing = overrides[draftKey];
  if (!existing) return overrides;
  const next = { ...overrides };
  delete next[draftKey];
  if (existing.mode === "direct") {
    if (grant) next[sessionId] = { mode: "direct", grant };
  } else {
    next[sessionId] = existing;
  }
  return next;
}

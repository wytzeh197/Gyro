import {
  getProviderModel,
  isPickerHiddenModel,
  providerDefaultModel,
  reasoningEffortLabel,
} from "./provider-catalog";
import { roleTargetSupportsFastMode } from "./model-roles";
import { SettingsChoice } from "./settings-controls";
import type {
  ModelProviderConfig,
  ModelRoleTarget,
  ProviderId,
  ReasoningEffort,
} from "./types";
import { ProviderLogo } from "./workspace-sidebar";

const TARGET_SEPARATOR = "\u0000";

export type RoleTargetPickerProps = {
  providers: ModelProviderConfig[];
  value?: ModelRoleTarget | null;
  label: string;
  /** Shown as the unset option when `allowEmpty` is true (e.g. "Active chat model"). */
  emptyLabel?: string;
  allowEmpty?: boolean;
  /** Optional provider filter (e.g. only providers supporting advisory code review). */
  filterProvider?: (provider: ModelProviderConfig) => boolean;
  onChange: (next: ModelRoleTarget | null) => void;
};

/**
 * Shared provider + model + optional reasoning effort + optional Fast toggle.
 * Used across Settings → Model Roles and Settings → Model Council.
 */
export function RoleTargetPicker({
  providers,
  value,
  label,
  emptyLabel = "Inherit default",
  allowEmpty = false,
  filterProvider,
  onChange,
}: RoleTargetPickerProps) {
  const visibleProviders = filterProvider
    ? providers.filter(filterProvider)
    : providers;
  const selectedProvider = value?.providerId
    ? providers.find((provider) => provider.id === value.providerId)
    : undefined;
  const effectiveModel = selectedProvider
    ? value?.modelId
      ? getProviderModel(selectedProvider, value.modelId)
      : providerDefaultModel(selectedProvider)
    : undefined;
  const effectiveModelId = value?.modelId ?? effectiveModel?.id ?? null;
  const supportedEfforts = effectiveModel?.supportedReasoningEfforts ?? [];
  const supportsFast = Boolean(
    value?.providerId &&
      roleTargetSupportsFastMode(value.providerId, effectiveModelId),
  );

  const groups = visibleProviders.map((provider) => {
    const fallback = providerDefaultModel(provider);
    return {
      id: provider.id,
      label:
        provider.authStatus === "connected"
          ? provider.displayName
          : `${provider.displayName} (not connected)`,
      items: [
        {
          value: `${provider.id}${TARGET_SEPARATOR}`,
          label: fallback
            ? `${fallback.displayName} (default)`
            : `${provider.displayName} default`,
        },
        ...provider.models
          .filter(
            (model) =>
              model.id !== fallback?.id &&
              ((provider.id === value?.providerId &&
                model.id === value?.modelId) ||
                !isPickerHiddenModel(provider.id, model.id)),
          )
          .map((model) => ({
            value: `${provider.id}${TARGET_SEPARATOR}${model.id}`,
            label: model.displayName,
          })),
      ],
    };
  });

  const options = allowEmpty
    ? [
        {
          id: "default",
          label: "Default",
          items: [{ value: "", label: emptyLabel }],
        },
        ...groups,
      ]
    : groups;

  const currentSelectValue = value?.providerId
    ? `${value.providerId}${TARGET_SEPARATOR}${value.modelId ?? ""}`
    : "";

  const handleModelSelect = (raw: string) => {
    if (!raw) {
      onChange(null);
      return;
    }
    const [nextProviderId = "", nextModelId = ""] = raw.split(TARGET_SEPARATOR);
    if (!nextProviderId) {
      onChange(null);
      return;
    }
    const nextProvider = providers.find((item) => item.id === nextProviderId);
    const nextModel = nextProvider
      ? nextModelId
        ? getProviderModel(nextProvider, nextModelId)
        : providerDefaultModel(nextProvider)
      : undefined;
    const nextEfforts = nextModel?.supportedReasoningEfforts ?? [];
    const keepEffort =
      value?.reasoningEffort && nextEfforts.includes(value.reasoningEffort)
        ? value.reasoningEffort
        : null;
    const nextEffectiveModelId = nextModelId || nextModel?.id || null;
    const keepFast =
      typeof value?.fastMode === "boolean" &&
      roleTargetSupportsFastMode(nextProviderId, nextEffectiveModelId)
        ? value.fastMode
        : null;
    onChange({
      providerId: nextProviderId,
      modelId: nextModelId || null,
      reasoningEffort: keepEffort,
      fastMode: keepFast,
    });
  };

  return (
    <span className="gyro-role-target-picker">
      <span className="gyro-council-seat-pick">
        {value?.providerId ? (
          <ProviderLogo providerId={value.providerId as ProviderId} />
        ) : null}
        <SettingsChoice
          aria-label={label}
          onValueChange={handleModelSelect}
          options={options}
          value={currentSelectValue}
        />
      </span>
      {value?.providerId && supportedEfforts.length > 0 ? (
        <SettingsChoice
          aria-label={`${label} reasoning effort`}
          onValueChange={(effort) =>
            onChange({
              ...value,
              reasoningEffort: (effort || null) as ReasoningEffort | null,
            })
          }
          options={[
            {
              id: "effort",
              label: "Effort",
              items: [
                {
                  value: "",
                  label: effectiveModel?.defaultReasoningEffort
                    ? `${reasoningEffortLabel(effectiveModel.defaultReasoningEffort)} (default)`
                    : "Default effort",
                },
                ...supportedEfforts.map((effort) => ({
                  value: effort,
                  label: reasoningEffortLabel(effort),
                })),
              ],
            },
          ]}
          value={value.reasoningEffort ?? ""}
        />
      ) : null}
      {value?.providerId && supportsFast ? (
        <button
          aria-label={`${label} fast mode`}
          aria-pressed={value.fastMode === true}
          className={`gyro-role-fast-toggle${value.fastMode === true ? " is-active" : ""}`}
          onClick={() =>
            onChange({
              ...value,
              fastMode: value.fastMode === true ? false : true,
            })
          }
          title={
            value.fastMode === true
              ? "Fast mode on for this role"
              : "Enable Fast mode for this role"
          }
          type="button"
        >
          Fast
        </button>
      ) : null}
    </span>
  );
}

import { Plus, X } from "./icons";
import { isSecondOpinionSupportedProvider } from "./composer-reviewer-picker";
import {
  DEFAULT_MAX_ADVISOR_CALLS_PER_TURN,
  MAX_ADVISOR_CALLS_PER_TURN,
  MAX_REVIEWER_ROLES,
  MIN_ADVISOR_CALLS_PER_TURN,
  configuredRoleSummary,
  normalizedModelRolesConfig,
} from "./model-roles";
import { RoleTargetPicker } from "./role-target-picker";
import {
  SettingsChoice,
  SettingsGroup,
  SettingsRow,
  SettingsSwitch,
} from "./settings-controls";
import type {
  GyroConfig,
  ModelProviderConfig,
  ModelRolesConfig,
  ModelRoleTarget,
} from "./types";
import "./model-roles-settings.css";

/**
 * Settings → Providers → Model Roles.
 *
 * Lives outside `surfaces.tsx` (which is guarded by an architecture line
 * ceiling). Configures optional per-role defaults across Gyro:
 * Orchestrator (new chats), Advisor (`gyro_ask_advisor` & `/advisor`),
 * Workers (subagents), and Review (1–4 parallel reviewers).
 */
export function ModelRolesSettings({
  config,
  providers,
  onConfigChange,
}: {
  config: GyroConfig;
  providers: ModelProviderConfig[];
  onConfigChange?: (config: GyroConfig) => void;
}) {
  const roles = normalizedModelRolesConfig(config.modelRoles);
  const save = (next: ModelRolesConfig) =>
    onConfigChange?.({
      ...config,
      modelRoles: normalizedModelRolesConfig(next),
    });

  const reviewerEligibleProviders = providers.filter(
    isSecondOpinionSupportedProvider,
  );
  const reviewers = roles.reviewers ?? [];
  const nextReviewerProvider =
    reviewerEligibleProviders.find(
      (provider) =>
        provider.authStatus === "connected" &&
        !reviewers.some((item) => item.providerId === provider.id),
    ) ??
    reviewerEligibleProviders.find(
      (provider) => provider.authStatus === "connected",
    ) ??
    reviewerEligibleProviders[0];

  const updateReviewer = (index: number, next: ModelRoleTarget | null) => {
    const copy = reviewers.slice();
    if (!next) {
      copy.splice(index, 1);
    } else {
      copy[index] = next;
    }
    save({ ...roles, reviewers: copy });
  };

  return (
    <SettingsGroup
      collapsible
      label="Model Roles"
      summary={configuredRoleSummary(config, providers)}
    >
      <div className="gyro-model-roles" data-setting-key="model-roles">
        <div className="gyro-model-role-row">
          <div className="gyro-model-role-meta">
            <strong>Orchestrator</strong>
            <span>Default model, effort, and speed for new chats.</span>
          </div>
          <div className="gyro-model-role-control">
            <RoleTargetPicker
              allowEmpty
              emptyLabel="Active chat model"
              label="Orchestrator model"
              onChange={(orchestrator) => save({ ...roles, orchestrator })}
              providers={providers}
              value={roles.orchestrator}
            />
          </div>
        </div>

        <div className="gyro-model-role-row">
          <div className="gyro-model-role-meta">
            <strong>Advisor</strong>
            <span>
              Read-only second opinion via <code>/advisor</code> or{" "}
              <code>gyro_ask_advisor</code>.
            </span>
          </div>
          <div className="gyro-model-role-control">
            <RoleTargetPicker
              allowEmpty
              emptyLabel="Off"
              filterProvider={isSecondOpinionSupportedProvider}
              label="Advisor model"
              onChange={(advisor) => save({ ...roles, advisor })}
              providers={providers}
              value={roles.advisor}
            />
          </div>
        </div>

        {roles.advisor ? (
          <div className="gyro-model-role-subrows">
            <SettingsRow
              detail="Let the Orchestrator call gyro_ask_advisor when stuck on hard decisions."
              label="Auto-consult Advisor"
            >
              <SettingsSwitch
                checked={roles.advisorAutoConsult !== false}
                label="Auto-consult Advisor"
                onChange={(advisorAutoConsult) =>
                  save({ ...roles, advisorAutoConsult })
                }
              />
            </SettingsRow>
            {roles.advisorAutoConsult !== false ? (
              <SettingsRow
                detail="Maximum automatic Advisor calls allowed in a single chat turn."
                label="Advisor calls per turn"
              >
                <SettingsChoice
                  aria-label="Advisor calls per turn"
                  onValueChange={(value) =>
                    save({
                      ...roles,
                      maxAdvisorCallsPerTurn:
                        Number(value) || DEFAULT_MAX_ADVISOR_CALLS_PER_TURN,
                    })
                  }
                  options={[
                    {
                      id: "advisor-cap",
                      label: "Max calls",
                      items: Array.from(
                        {
                          length:
                            MAX_ADVISOR_CALLS_PER_TURN -
                            MIN_ADVISOR_CALLS_PER_TURN +
                            1,
                        },
                        (_, idx) => {
                          const n = MIN_ADVISOR_CALLS_PER_TURN + idx;
                          return {
                            value: String(n),
                            label: `${n} ${n === 1 ? "call" : "calls"}`,
                          };
                        },
                      ),
                    },
                  ]}
                  value={String(
                    roles.maxAdvisorCallsPerTurn ??
                      DEFAULT_MAX_ADVISOR_CALLS_PER_TURN,
                  )}
                />
              </SettingsRow>
            ) : null}
          </div>
        ) : null}

        <div className="gyro-model-role-row">
          <div className="gyro-model-role-meta">
            <strong>Workers</strong>
            <span>Model for delegated subagents and research runs.</span>
          </div>
          <div className="gyro-model-role-control">
            <RoleTargetPicker
              allowEmpty
              emptyLabel="Same as Orchestrator"
              label="Workers model"
              onChange={(workers) => save({ ...roles, workers })}
              providers={providers}
              value={roles.workers}
            />
          </div>
        </div>

        <div className="gyro-model-role-row is-multi">
          <div className="gyro-model-role-meta">
            <strong>Review</strong>
            <span>
              One or more models to run in parallel for diff review and{" "}
              <code>/second-opinion</code>.
            </span>
          </div>
          <div className="gyro-model-role-reviewers">
            {reviewers.length === 0 ? (
              <span className="gyro-model-role-empty">Choose per review</span>
            ) : (
              reviewers.map((target, index) => (
                <div
                  className="gyro-council-seat-row"
                  key={`${index}-${target.providerId}-${target.modelId ?? ""}`}
                >
                  <RoleTargetPicker
                    filterProvider={isSecondOpinionSupportedProvider}
                    label={`Reviewer ${index + 1}`}
                    onChange={(next) => updateReviewer(index, next)}
                    providers={providers}
                    value={target}
                  />
                  <button
                    aria-label={`Remove reviewer ${index + 1}`}
                    className="gyro-council-icon-button"
                    onClick={() => updateReviewer(index, null)}
                    title="Remove reviewer"
                    type="button"
                  >
                    <X aria-hidden="true" size={13} />
                  </button>
                </div>
              ))
            )}
            {reviewers.length < MAX_REVIEWER_ROLES && nextReviewerProvider ? (
              <button
                className="gyro-council-link"
                onClick={() =>
                  save({
                    ...roles,
                    reviewers: [
                      ...reviewers,
                      { providerId: nextReviewerProvider.id, modelId: null },
                    ],
                  })
                }
                type="button"
              >
                <Plus aria-hidden="true" size={12} />
                Add reviewer
              </button>
            ) : null}
          </div>
        </div>
      </div>
    </SettingsGroup>
  );
}

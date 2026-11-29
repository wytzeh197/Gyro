import { useId, useState } from "react";
import { MAX_REVIEWER_ROLES } from "../model-roles";
import type { CodeReviewScope, ReviewerSetup } from "./types";

export type ExtraReviewSelection = {
  providerId: string;
  modelId: string;
  reasoningEffort?: string;
  fastMode?: boolean;
};

export type ReviewSetupValues = {
  rootId?: string;
  scopeKind: CodeReviewScope["kind"];
  base: string;
  providerId: string;
  modelId: string;
  reasoningEffort?: string;
  fastMode?: boolean;
  extraReviewers?: ExtraReviewSelection[];
  brief: string;
  paths: string;
};
export function ReviewSetupForm({
  setup,
  busy,
  value,
  turnId,
  onChange,
  onCapture,
}: {
  setup: ReviewerSetup;
  busy: boolean;
  value: ReviewSetupValues;
  turnId: string;
  onChange: (value: ReviewSetupValues) => void;
  onCapture: () => void;
}) {
  const {
    rootId: effectiveRoot,
    scopeKind,
    base,
    providerId,
    modelId,
    extraReviewers = [],
    brief,
    paths,
  } = value;
  const modelListId = useId();
  const [optionsOpen, setOptionsOpen] = useState(scopeKind === "branch");
  const provider = setup.reviewers.find((item) => item.id === providerId);
  const availableReviewers = setup.reviewers.filter((item) => item.available);
  const root = setup.roots.find((item) => item.id === effectiveRoot);
  const canAddReviewer =
    1 + extraReviewers.length < MAX_REVIEWER_ROLES &&
    availableReviewers.length > 0;
  const allExtrasValid = extraReviewers.every((extra) => {
    const p = setup.reviewers.find((item) => item.id === extra.providerId);
    return Boolean(p?.available && extra.modelId.trim());
  });
  const scopeLabel =
    scopeKind === "turn"
      ? "This task’s changes"
      : scopeKind === "branch"
        ? `Branch changes${base ? ` against ${base}` : ""}`
        : "Uncommitted changes";
  const set = (field: keyof ReviewSetupValues, next: string) =>
    onChange({ ...value, [field]: next });
  return (
    <fieldset disabled={busy}>
      <legend>Choose a reviewer</legend>
      <p className="gyro-review-context" title={root?.path}>
        <strong>{scopeLabel}</strong>
        <span>
          {root?.path.split("/").filter(Boolean).at(-1) ?? "Project"}
          {paths.trim()
            ? ` · ${paths.split("\n").filter((path) => path.trim()).length} selected paths`
            : " · all changed files"}
        </span>
      </p>
      <label>
        Reviewer
        <select
          value={providerId}
          onChange={(event) => {
            onChange({ ...value, providerId: event.target.value, modelId: "" });
          }}
        >
          <option value="">Choose a reviewer…</option>
          {setup.reviewers.map((item) => (
            <option key={item.id} value={item.id} disabled={!item.available}>
              {item.label}
              {item.reason ? ` — ${item.reason}` : ""}
            </option>
          ))}
        </select>
      </label>
      {!setup.reviewers.some((item) => item.available) ? (
        <p className="gyro-review-hint">
          Set up OpenAI, Anthropic, xAI, an API provider, or Ollama in Settings → Models &amp; accounts.
        </p>
      ) : null}
      {provider ? (
        <>
          <label>
            Model
            <input
              list={modelListId}
              value={modelId}
              onChange={(event) => set("modelId", event.target.value)}
              placeholder={provider.defaultModelId ?? "Choose or enter a model"}
            />
            <datalist id={modelListId}>
              {provider.modelIds.map((id) => (
                <option value={id} key={id} />
              ))}
            </datalist>
          </label>
          <p className="gyro-review-hint">
            {provider.transport === "local"
              ? "Runs locally on your machine."
              : provider.transport === "cli" ? `Uses your connected ${provider.label} account.` : "Uses this provider’s API credentials and billing."}
          </p>
        </>
      ) : null}
      {extraReviewers.map((extra, index) => {
        const extraProvider = setup.reviewers.find(
          (item) => item.id === extra.providerId,
        );
        const listId = `${modelListId}-extra-${index}`;
        return (
          <div className="gyro-review-extra-row" key={index}>
            <div className="gyro-review-extra-header">
              <span>Parallel reviewer {index + 2}</span>
              <button
                className="gyro-review-extra-remove"
                onClick={() =>
                  onChange({
                    ...value,
                    extraReviewers: extraReviewers.filter((_, i) => i !== index),
                  })
                }
                type="button"
              >
                Remove
              </button>
            </div>
            <label>
              Reviewer {index + 2}
              <select
                value={extra.providerId}
                onChange={(event) => {
                  const nextProvider = setup.reviewers.find(
                    (item) => item.id === event.target.value,
                  );
                  const next = extraReviewers.slice();
                  next[index] = {
                    providerId: event.target.value,
                    modelId: nextProvider?.defaultModelId ?? "",
                  };
                  onChange({ ...value, extraReviewers: next });
                }}
              >
                <option value="">Choose a reviewer…</option>
                {setup.reviewers.map((item) => (
                  <option
                    key={item.id}
                    value={item.id}
                    disabled={!item.available}
                  >
                    {item.label}
                    {item.reason ? ` — ${item.reason}` : ""}
                  </option>
                ))}
              </select>
            </label>
            {extraProvider ? (
              <label>
                Model {index + 2}
                <input
                  list={listId}
                  value={extra.modelId}
                  onChange={(event) => {
                    const next = extraReviewers.slice();
                    next[index] = { ...extra, modelId: event.target.value };
                    onChange({ ...value, extraReviewers: next });
                  }}
                  placeholder={
                    extraProvider.defaultModelId ?? "Choose or enter a model"
                  }
                />
                <datalist id={listId}>
                  {extraProvider.modelIds.map((id) => (
                    <option value={id} key={id} />
                  ))}
                </datalist>
              </label>
            ) : null}
          </div>
        );
      })}
      {provider && canAddReviewer ? (
        <button
          className="gyro-review-add-model"
          onClick={() => {
            const usedIds = new Set([
              providerId,
              ...extraReviewers.map((item) => item.providerId),
            ]);
            const nextProvider =
              availableReviewers.find((item) => !usedIds.has(item.id)) ??
              availableReviewers[0]!;
            onChange({
              ...value,
              extraReviewers: [
                ...extraReviewers,
                {
                  providerId: nextProvider.id,
                  modelId: nextProvider.defaultModelId ?? "",
                },
              ],
            });
          }}
          type="button"
        >
          + Add parallel reviewer
        </button>
      ) : null}
      <details
        open={optionsOpen}
        onToggle={(event) => setOptionsOpen(event.currentTarget.open)}
      >
        <summary>Options</summary>
        <div className="gyro-review-options">
          <label>
            Project
            <select
              value={effectiveRoot ?? ""}
              onChange={(event) => {
                set("rootId", event.target.value);
              }}
            >
              {setup.roots.map((root) => (
                <option key={root.id} value={root.id}>
                  {root.path}
                </option>
              ))}
            </select>
          </label>
          <label>
            Changes to review
            <select
              value={scopeKind}
              onChange={(event) => {
                set("scopeKind", event.target.value as CodeReviewScope["kind"]);
              }}
            >
              <option value="uncommitted">Uncommitted changes</option>
              <option value="branch">Branch against base</option>
              {turnId ? (
                <option value="turn">This task’s changes</option>
              ) : null}
            </select>
          </label>
          {scopeKind === "turn" ? (
            <p>
              Source task: <code>{turnId}</code>
            </p>
          ) : null}
          {scopeKind === "branch" ? (
            <label>
              Base branch or commit
              <input
                value={base}
                onChange={(event) => {
                  set("base", event.target.value);
                }}
              />
            </label>
          ) : null}
          <label>
            What should the reviewer focus on?
            <textarea
              value={brief}
              onChange={(event) => {
                set("brief", event.target.value);
              }}
              placeholder="Optional. Uses the task’s original request when available."
            />
          </label>
          <label>
            Limit to these file paths
            <textarea
              value={paths}
              onChange={(event) => {
                set("paths", event.target.value);
              }}
              placeholder="Optional, one relative path per line. Leave empty for all changed files."
            />
          </label>
        </div>
      </details>
      {scopeKind === "branch" && !base.trim() ? (
        <p className="gyro-review-hint">
          Choose a base branch in Options before previewing.
        </p>
      ) : null}
      <button
        className="gyro-review-primary"
        disabled={
          !provider?.available ||
          !modelId.trim() ||
          !allExtrasValid ||
          (scopeKind === "branch" && !base.trim())
        }
        onClick={onCapture}
      >
        {busy ? "Preparing preview…" : "Preview review"}
      </button>
    </fieldset>
  );
}

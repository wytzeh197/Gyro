//! Local usage ledger: one row per provider call.
//!
//! Gyro cannot rely on providers to say what a session cost. Codex, Kimi and
//! xAI report a used percentage against a plan window, Claude Code names its
//! windows without ever measuring them, and Gemini reports nothing at all. A
//! plan percentage is not a cost either way, so the ledger is written locally,
//! from what each run actually consumed.
//!
//! Rows are per *provider call*, not per user turn: one council turn is four
//! seats plus a synthesizer, and collapsing those into a single row is exactly
//! how quota disappears without a trace.
//!
//! A row records whether its token counts were measured or estimated, and the
//! two are never mixed into one number. An estimate is still counted — an
//! unmeasured provider is not a free one — but it is never presented as fact.

use anyhow::Result;
use chrono::{DateTime, Utc};
use rusqlite::{params, Connection};
use serde::{Deserialize, Serialize};
use uuid::Uuid;

pub(crate) mod queries;

/// What asked for the provider call. One user keypress can produce several.
#[derive(Clone, Copy, Debug, Eq, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum UsageOrigin {
    /// A turn the user sent from the composer.
    Chat,
    /// A scheduled automation run, spent while nobody is watching.
    Automation,
    /// One seat of a Council turn.
    CouncilSeat,
    /// The Council synthesizer pass over the seat answers.
    CouncilSynthesis,
    /// A synthesis the user asked to run again.
    CouncilResynthesis,
    /// The one-line "what changed" pass over a turn's edited files.
    ///
    /// Small and attended, but still a provider call: it is metered separately
    /// so a user can see what the review card costs rather than finding it
    /// folded into their chat total.
    ChangeSummary,
    CodeReview,
    BrowserTrace,
    WorkflowExtraction,
    /// The one model call a manual `/compact` spends on a provider that has no
    /// compact command of its own, to write the checkpoint the next turn
    /// starts from.
    ContextCompaction,
    /// A title-only repair when a model omitted the opening title marker.
    SessionTitle,
    /// A read-only research sub-agent started by a chat turn.
    SubAgent,
    /// An advisory consultation with the configured Advisor role model.
    Advisor,
    Optimization,
    /// A session an external agent started on this Mac.
    AgentSession,
}

impl UsageOrigin {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Chat => "chat",
            Self::Automation => "automation",
            Self::CouncilSeat => "council-seat",
            Self::CouncilSynthesis => "council-synthesis",
            Self::CouncilResynthesis => "council-resynthesis",
            Self::ChangeSummary => "change-summary",
            Self::CodeReview => "code-review",
            Self::BrowserTrace => "browser-trace",
            Self::WorkflowExtraction => "workflow-extraction",
            Self::ContextCompaction => "context-compaction",
            Self::SessionTitle => "session-title",
            Self::SubAgent => "sub-agent",
            Self::Advisor => "advisor",
            Self::Optimization => "optimization",
            Self::AgentSession => "agent-session",
        }
    }

    pub fn from_storage_value(value: &str) -> Self {
        match value {
            "automation" => Self::Automation,
            "council-seat" => Self::CouncilSeat,
            "council-synthesis" => Self::CouncilSynthesis,
            "council-resynthesis" => Self::CouncilResynthesis,
            "change-summary" => Self::ChangeSummary,
            "code-review" => Self::CodeReview,
            "browser-trace" => Self::BrowserTrace,
            "workflow-extraction" => Self::WorkflowExtraction,
            "context-compaction" => Self::ContextCompaction,
            "session-title" => Self::SessionTitle,
            "sub-agent" => Self::SubAgent,
            "advisor" => Self::Advisor,
            "optimization" => Self::Optimization,
            "agent-session" => Self::AgentSession,
            _ => Self::Chat,
        }
    }

    /// Human-facing name for the "where did it go" breakdown.
    pub fn label(self) -> &'static str {
        match self {
            Self::Chat => "Chat",
            Self::Automation => "Automations",
            Self::CouncilSeat => "Council seats",
            Self::CouncilSynthesis => "Council synthesis",
            Self::CouncilResynthesis => "Council re-synthesis",
            Self::ChangeSummary => "Change summaries",
            Self::CodeReview => "Code reviews",
            Self::BrowserTrace => "Browser traces",
            Self::WorkflowExtraction => "Workflow extraction",
            Self::ContextCompaction => "Context compaction",
            Self::SessionTitle => "Chat titles",
            Self::SubAgent => "Sub-agents",
            Self::Advisor => "Advisor",
            Self::Optimization => "Optimization",
            Self::AgentSession => "Agent sessions",
        }
    }
}

/// How the call ended. Failed and cancelled calls are recorded too: a run that
/// burned tokens and then timed out still spent them.
#[derive(Clone, Copy, Debug, Eq, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum UsageOutcome {
    Done,
    Failed,
    Cancelled,
}

impl UsageOutcome {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Done => "done",
            Self::Failed => "failed",
            Self::Cancelled => "cancelled",
        }
    }

    pub fn from_storage_value(value: &str) -> Self {
        match value {
            "failed" => Self::Failed,
            "cancelled" => Self::Cancelled,
            _ => Self::Done,
        }
    }
}

/// A reading carries its source and coverage separately from its numeric total.
#[derive(Clone, Copy, Debug, Eq, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum UsageSource {
    Provider,
    CharacterEstimate,
    Mixed,
    Legacy,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum UsageScope {
    Request,
    Turn,
    Session,
    Context,
    Task,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum UsageCoverage {
    Complete,
    Partial,
    Estimated,
    Unavailable,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum UsageReason {
    MissingBaseline,
    MissingUsage,
    UnsupportedRuntime,
    InconsistentCounts,
    Interrupted,
    ProviderIncomplete,
    UnverifiedRuntime,
    UnknownScope,
}

#[derive(Clone, Copy, Debug, Default, Eq, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UsageKnownCounts {
    pub input: bool,
    pub output: bool,
    pub cache_read: bool,
    pub cache_write: bool,
    pub reasoning: bool,
}

#[derive(Clone, Copy, Debug, Eq, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UsageAccounting {
    pub source: UsageSource,
    pub scope: UsageScope,
    pub coverage: UsageCoverage,
    pub known: UsageKnownCounts,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub reason: Option<UsageReason>,
}

/// Numeric buckets use inclusive input and output. Optional metadata distinguishes
/// absent breakdowns from reported zero without breaking old saved events.
#[derive(Clone, Copy, Debug, Default, Eq, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UsageTokens {
    pub input_tokens: u64,
    pub cached_input_tokens: u64,
    #[serde(default)]
    pub cache_write_tokens: u64,
    pub output_tokens: u64,
    pub reasoning_output_tokens: u64,
    pub total_tokens: u64,
    pub measured: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub accounting: Option<UsageAccounting>,
}

impl UsageTokens {
    pub fn measured(
        input_tokens: Option<u64>,
        cached_input_tokens: Option<u64>,
        output_tokens: Option<u64>,
        reasoning_output_tokens: Option<u64>,
        total_tokens: Option<u64>,
    ) -> Self {
        let input = input_tokens.unwrap_or(cached_input_tokens.unwrap_or_default());
        let output = output_tokens.unwrap_or(reasoning_output_tokens.unwrap_or_default());
        let sum = input.checked_add(output);
        let inconsistent = sum.is_none()
            || total_tokens.is_some_and(|total| {
                total < sum.unwrap_or(u64::MAX)
                    || (input_tokens.is_some() && output_tokens.is_some() && Some(total) != sum)
            })
            || input_tokens
                .zip(cached_input_tokens)
                .is_some_and(|(all, subset)| subset > all)
            || output_tokens
                .zip(reasoning_output_tokens)
                .is_some_and(|(all, subset)| subset > all);
        let complete = !inconsistent
            && (total_tokens.is_some() || (input_tokens.is_some() && output_tokens.is_some()));
        let available = total_tokens.is_some()
            || input_tokens.is_some()
            || output_tokens.is_some()
            || cached_input_tokens.is_some()
            || reasoning_output_tokens.is_some();
        Self {
            input_tokens: input,
            cached_input_tokens: cached_input_tokens.unwrap_or_default().min(input),
            cache_write_tokens: 0,
            output_tokens: output,
            reasoning_output_tokens: reasoning_output_tokens.unwrap_or_default().min(output),
            total_tokens: total_tokens
                .unwrap_or_default()
                .max(input.saturating_add(output)),
            measured: complete,
            accounting: Some(UsageAccounting {
                source: UsageSource::Provider,
                scope: UsageScope::Request,
                coverage: if inconsistent {
                    UsageCoverage::Estimated
                } else if complete {
                    UsageCoverage::Complete
                } else if available {
                    UsageCoverage::Partial
                } else {
                    UsageCoverage::Unavailable
                },
                known: UsageKnownCounts {
                    input: input_tokens.is_some(),
                    output: output_tokens.is_some(),
                    cache_read: cached_input_tokens.is_some()
                        && cached_input_tokens.unwrap_or_default() <= input,
                    cache_write: false,
                    reasoning: reasoning_output_tokens.is_some()
                        && reasoning_output_tokens.unwrap_or_default() <= output,
                },
                reason: if inconsistent {
                    Some(UsageReason::InconsistentCounts)
                } else if !complete {
                    Some(UsageReason::MissingUsage)
                } else {
                    None
                },
            }),
        }
    }

    /// Character counts describe observed text only, not hidden runtime work.
    pub fn estimated(prompt_chars: usize, response_chars: usize) -> Self {
        let input = estimate_tokens(prompt_chars);
        let output = estimate_tokens(response_chars);
        Self {
            input_tokens: input,
            output_tokens: output,
            total_tokens: input.saturating_add(output),
            accounting: Some(UsageAccounting {
                source: UsageSource::CharacterEstimate,
                scope: UsageScope::Request,
                coverage: UsageCoverage::Estimated,
                known: UsageKnownCounts {
                    input: true,
                    output: true,
                    ..UsageKnownCounts::default()
                },
                reason: Some(UsageReason::MissingUsage),
            }),
            ..Self::default()
        }
    }

    pub fn unavailable(reason: UsageReason) -> Self {
        Self {
            accounting: Some(UsageAccounting {
                source: UsageSource::Provider,
                scope: UsageScope::Turn,
                coverage: UsageCoverage::Unavailable,
                known: UsageKnownCounts::default(),
                reason: Some(reason),
            }),
            ..Self::default()
        }
    }

    /// Legacy readings are retained, but never promoted to verified complete totals.
    pub fn effective_accounting(&self) -> UsageAccounting {
        let mut accounting = self.accounting.unwrap_or(UsageAccounting {
            source: UsageSource::Legacy,
            scope: UsageScope::Turn,
            coverage: if self.measured {
                UsageCoverage::Unavailable
            } else {
                UsageCoverage::Estimated
            },
            known: UsageKnownCounts {
                input: self.input_tokens > 0,
                output: self.output_tokens > 0,
                cache_read: self.cached_input_tokens > 0,
                cache_write: self.cache_write_tokens > 0,
                reasoning: self.reasoning_output_tokens > 0,
            },
            reason: Some(UsageReason::UnverifiedRuntime),
        });
        if accounting.coverage == UsageCoverage::Complete && !self.measured {
            accounting.coverage = UsageCoverage::Partial;
            accounting.reason = Some(UsageReason::ProviderIncomplete);
        }
        accounting
    }

    pub fn with_scope(mut self, scope: UsageScope) -> Self {
        let mut accounting = self.effective_accounting();
        accounting.scope = scope;
        self.accounting = Some(accounting);
        self
    }

    pub fn partial(mut self, reason: UsageReason) -> Self {
        let mut accounting = self.effective_accounting();
        if accounting.coverage == UsageCoverage::Complete {
            accounting.coverage = UsageCoverage::Partial;
        }
        accounting.reason = Some(reason);
        self.measured = false;
        self.accounting = Some(accounting);
        self
    }

    /// Cache writes are an input subset after provider-specific normalization.
    pub fn with_cache_write(mut self, count: Option<u64>) -> Self {
        let mut accounting = self.effective_accounting();
        let write = count.unwrap_or_default();
        let mut inconsistent = false;
        if count.is_some() && !accounting.known.input {
            // Read and write caches are disjoint input subsets. A missing
            // inclusive input count still permits this observed lower bound.
            let floor = self.cached_input_tokens.checked_add(write);
            self.input_tokens = floor.unwrap_or(u64::MAX);
            let sum = self.input_tokens.checked_add(self.output_tokens);
            inconsistent = floor.is_none()
                || sum.is_none()
                || (accounting.coverage == UsageCoverage::Complete
                    && self.total_tokens < sum.unwrap_or(u64::MAX));
            self.total_tokens = self
                .total_tokens
                .max(self.input_tokens.saturating_add(self.output_tokens));
            if accounting.coverage == UsageCoverage::Unavailable {
                accounting.coverage = UsageCoverage::Partial;
                accounting.reason = Some(UsageReason::MissingUsage);
            }
        } else if count.is_some() {
            inconsistent = write > self.input_tokens
                || self
                    .cached_input_tokens
                    .checked_add(write)
                    .is_none_or(|sum| sum > self.input_tokens);
        }
        accounting.known.cache_write = count.is_some() && !inconsistent;
        self.cache_write_tokens = write.min(self.input_tokens);
        if inconsistent {
            accounting.coverage = UsageCoverage::Estimated;
            accounting.reason = Some(UsageReason::InconsistentCounts);
        }
        self.measured = accounting.coverage == UsageCoverage::Complete;
        self.accounting = Some(accounting);
        self
    }

    pub fn combine(self, other: Self) -> Self {
        let a = self.effective_accounting();
        let b = other.effective_accounting();
        let left = if a.coverage == UsageCoverage::Unavailable {
            Self::default()
        } else {
            self
        };
        let right = if b.coverage == UsageCoverage::Unavailable {
            Self::default()
        } else {
            other
        };
        let overflow = left.total_tokens.checked_add(right.total_tokens).is_none();
        let coverage = if overflow {
            UsageCoverage::Estimated
        } else if a.coverage == UsageCoverage::Unavailable
            && b.coverage == UsageCoverage::Unavailable
        {
            UsageCoverage::Unavailable
        } else if a.coverage == UsageCoverage::Estimated || b.coverage == UsageCoverage::Estimated {
            UsageCoverage::Estimated
        } else if a.coverage != UsageCoverage::Complete || b.coverage != UsageCoverage::Complete {
            UsageCoverage::Partial
        } else {
            UsageCoverage::Complete
        };
        Self {
            input_tokens: left.input_tokens.saturating_add(right.input_tokens),
            cached_input_tokens: left
                .cached_input_tokens
                .saturating_add(right.cached_input_tokens),
            cache_write_tokens: left
                .cache_write_tokens
                .saturating_add(right.cache_write_tokens),
            output_tokens: left.output_tokens.saturating_add(right.output_tokens),
            reasoning_output_tokens: left
                .reasoning_output_tokens
                .saturating_add(right.reasoning_output_tokens),
            total_tokens: left.total_tokens.saturating_add(right.total_tokens),
            measured: coverage == UsageCoverage::Complete,
            accounting: Some(UsageAccounting {
                source: if a.source == b.source {
                    a.source
                } else {
                    UsageSource::Mixed
                },
                scope: if a.scope == b.scope {
                    a.scope
                } else {
                    UsageScope::Turn
                },
                coverage,
                known: UsageKnownCounts {
                    input: a.known.input && b.known.input,
                    output: a.known.output && b.known.output,
                    cache_read: a.known.cache_read && b.known.cache_read,
                    cache_write: a.known.cache_write && b.known.cache_write,
                    reasoning: a.known.reasoning && b.known.reasoning,
                },
                reason: if overflow {
                    Some(UsageReason::InconsistentCounts)
                } else {
                    a.reason.or(b.reason)
                },
            }),
        }
    }

    pub fn is_empty(&self) -> bool {
        self.total_tokens == 0 && self.input_tokens == 0 && self.output_tokens == 0
    }
}

pub fn estimate_tokens(characters: usize) -> u64 {
    (characters as u64).div_ceil(4)
}

/// One provider call, as written to the ledger.
#[derive(Clone, Debug)]
pub struct UsageEntry {
    pub session_id: Uuid,
    pub turn_id: Option<Uuid>,
    /// Set for Council seats, so a seat's spend can be traced back to it.
    pub seat_id: Option<Uuid>,
    pub provider_id: String,
    pub model_id: Option<String>,
    pub reasoning_effort: Option<String>,
    pub origin: UsageOrigin,
    pub outcome: UsageOutcome,
    pub tokens: UsageTokens,
    pub wall_ms: u64,
    /// Provider-level retries folded into this call. A retry nobody counted is
    /// how quota vanishes silently.
    pub retry_count: u32,
}

/// Spend for one origin within a set of calls.
#[derive(Clone, Debug, Default, Eq, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UsageOriginTotals {
    pub origin: String,
    pub label: String,
    pub calls: u32,
    pub total_tokens: u64,
}

/// Aggregated spend, as the session cost line and later the budgets read it.
#[derive(Clone, Debug, Default, Eq, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UsageTotals {
    pub calls: u32,
    /// Calls whose tokens the provider reported.
    pub measured_calls: u32,
    /// Calls whose tokens Gyro estimated because the provider reported nothing.
    pub estimated_calls: u32,
    #[serde(default)]
    pub partial_calls: u32,
    #[serde(default)]
    pub unavailable_calls: u32,
    pub input_tokens: u64,
    /// The share of `input_tokens` that was context the call already had.
    ///
    /// Reported for the display only. `total_tokens` still counts it, because
    /// every budget and ceiling in this module was tuned against that figure
    /// and moving it would silently widen limits the user already set.
    pub cached_input_tokens: u64,
    pub output_tokens: u64,
    pub total_tokens: u64,
    /// Provider-reported consumption only. None means no trustworthy reading;
    /// an explicit provider zero remains Some(0). Budgets use total_tokens.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub reported_total_tokens: Option<u64>,
    /// Money Gyro measured for these calls, from the snapshot stored with each
    /// one. Empty until a metered call has a price.
    #[serde(default)]
    pub spend: crate::efficiency::pricing::Spend,
    pub by_origin: Vec<UsageOriginTotals>,
    pub first_call_at: Option<DateTime<Utc>>,
    pub last_call_at: Option<DateTime<Utc>>,
}

impl UsageTotals {
    /// Whether any part of this total rests on an estimate.
    pub fn has_estimates(&self) -> bool {
        self.estimated_calls > 0 || self.partial_calls > 0 || self.unavailable_calls > 0
    }
}

/// Ceilings that stop spending nobody chose.
///
/// Preflight covers the deliberate expensive send. These cover the rest: a
/// retry loop, an automation that reschedules itself, a turn that keeps
/// growing. They are counted from the ledger, so they apply to every provider
/// including the ones that report no usage of their own.
#[derive(Clone, Debug, Eq, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UsageGuardConfig {
    #[serde(default = "default_true")]
    pub enabled: bool,
    /// The current hold on provider runs, with its reason and expiry.
    #[serde(default)]
    pub pause: PauseState,
    /// Per-provider spend caps measured against the ledger.
    #[serde(default)]
    pub budgets: Vec<UsageBudget>,
    /// How far back the call-rate ceilings look.
    #[serde(default = "default_guard_window_minutes")]
    pub window_minutes: u32,
    /// Calls allowed in the window across all origins.
    #[serde(default = "default_max_calls_per_window")]
    pub max_calls_per_window: u32,
    /// Calls allowed in the window for unattended work.
    ///
    /// Lower than the overall ceiling on purpose: a schedule running while
    /// nobody watches is the spend most worth catching early.
    #[serde(default = "default_max_unattended_calls_per_window")]
    pub max_unattended_calls_per_window: u32,
    /// Tokens one call may bill before it is stopped. Zero disables it.
    #[serde(default = "default_max_tokens_per_call")]
    pub max_tokens_per_call: u64,
    /// Tool rounds one turn may run before it stops to summarise. Zero disables
    /// it, so a turn keeps working until the model stops or the user does.
    ///
    /// This is the runaway guard for a model that answers every result with
    /// another call. It is not a spend ceiling: `max_calls_per_window` and
    /// `max_tokens_per_call` remain the ceilings that bound cost, which is why
    /// switching this off leaves the turn finite and still rate-limited.
    #[serde(default = "default_max_tool_rounds")]
    pub max_tool_rounds: usize,
    /// Compact at 80–90% of a known model window, defaulting to 85%.
    /// API/local loops compact between tool rounds; native sessions compact
    /// at response boundaries. Old disabled/out-of-range settings are migrated.
    #[serde(
        default = "default_auto_compact_percent",
        deserialize_with = "deserialize_auto_compact_percent"
    )]
    pub auto_compact_percent: u32,
    /// Denominator for the usage percentages when no budget is configured.
    ///
    /// A percentage needs something to be a percentage *of*. Only Codex
    /// publishes an allowance, so without this the other providers could show
    /// spend but never a proportion. This is a display reference, not a limit:
    /// nothing is blocked by it, and a real budget overrides it.
    #[serde(default = "default_daily_reference_tokens")]
    pub daily_reference_tokens: u64,
    /// Council re-syntheses allowed in the window.
    ///
    /// Re-running a synthesis is a full provider call each time, and it is the
    /// one retry a user can trigger repeatedly by hand.
    #[serde(default = "default_max_resyntheses_per_window")]
    pub max_resyntheses_per_window: u32,
}

fn default_true() -> bool {
    true
}

fn default_guard_window_minutes() -> u32 {
    10
}

fn default_max_calls_per_window() -> u32 {
    40
}

fn default_max_unattended_calls_per_window() -> u32 {
    12
}

fn default_max_tokens_per_call() -> u64 {
    2_000_000
}

fn default_max_tool_rounds() -> usize {
    512
}

fn default_auto_compact_percent() -> u32 {
    85
}

fn normalized_auto_compact_percent(percent: u32) -> u32 {
    if percent == 0 {
        default_auto_compact_percent()
    } else {
        percent.clamp(80, 90)
    }
}

fn deserialize_auto_compact_percent<'de, D: serde::Deserializer<'de>>(
    value: D,
) -> Result<u32, D::Error> {
    Ok(normalized_auto_compact_percent(u32::deserialize(value)?))
}

fn default_max_resyntheses_per_window() -> u32 {
    3
}

fn default_daily_reference_tokens() -> u64 {
    2_000_000
}

impl Default for UsageGuardConfig {
    fn default() -> Self {
        Self {
            enabled: default_true(),
            pause: PauseState::default(),
            budgets: Vec::new(),
            window_minutes: default_guard_window_minutes(),
            max_calls_per_window: default_max_calls_per_window(),
            max_unattended_calls_per_window: default_max_unattended_calls_per_window(),
            max_tokens_per_call: default_max_tokens_per_call(),
            max_tool_rounds: default_max_tool_rounds(),
            auto_compact_percent: default_auto_compact_percent(),
            max_resyntheses_per_window: default_max_resyntheses_per_window(),
            daily_reference_tokens: default_daily_reference_tokens(),
        }
    }
}

/// Why Gyro is holding provider runs.
///
/// A pause carries its provenance so the user is told what stopped work and
/// when it resumes. A bare boolean could only say "no".
#[derive(Clone, Debug, Eq, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", tag = "kind")]
pub enum PauseReason {
    /// The user pressed stop.
    Manual,
    /// A budget ran out. Lifts by itself when the window rolls.
    BudgetExhausted { provider_id: String },
}

/// What a pause covers.
#[derive(Clone, Copy, Debug, Default, Eq, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum PauseScope {
    /// Every provider run.
    #[default]
    All,
    /// Only unattended work, so a schedule stops but the user can keep going.
    Automations,
}

/// A hold on provider runs, with its reason and its own expiry.
#[derive(Clone, Debug, Default, Eq, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct PauseState {
    #[serde(default)]
    pub active: bool,
    #[serde(default)]
    pub scope: PauseScope,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub reason: Option<PauseReason>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub since: Option<DateTime<Utc>>,
    /// When the pause lifts on its own. A budget pause ends when its window
    /// rolls; a manual pause has no expiry and waits for the user.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub auto_resume_at: Option<DateTime<Utc>>,
}

impl PauseState {
    pub fn manual(scope: PauseScope) -> Self {
        Self {
            active: true,
            scope,
            reason: Some(PauseReason::Manual),
            since: Some(Utc::now()),
            auto_resume_at: None,
        }
    }

    pub fn budget_exhausted(provider_id: &str, auto_resume_at: DateTime<Utc>) -> Self {
        Self {
            active: true,
            scope: PauseScope::All,
            reason: Some(PauseReason::BudgetExhausted {
                provider_id: provider_id.into(),
            }),
            since: Some(Utc::now()),
            auto_resume_at: Some(auto_resume_at),
        }
    }

    /// Whether the pause still applies at this instant.
    ///
    /// An expired auto-resume is not a pause: the window it was waiting on has
    /// rolled, so work continues without the user having to clear anything.
    pub fn is_active_at(&self, now: DateTime<Utc>) -> bool {
        self.active && self.auto_resume_at.map_or(true, |resume| now < resume)
    }

    pub fn covers(&self, origin: UsageOrigin) -> bool {
        match self.scope {
            PauseScope::All => true,
            PauseScope::Automations => {
                matches!(origin, UsageOrigin::Automation | UsageOrigin::AgentSession)
            }
        }
    }

    /// User-facing sentence for a blocked run.
    pub fn explain(&self) -> String {
        match &self.reason {
            Some(PauseReason::BudgetExhausted { provider_id }) => {
                let resume = self
                    .auto_resume_at
                    .map(|at| format!(" It resumes at {}.", at.format("%H:%M")))
                    .unwrap_or_default();
                format!("The {provider_id} budget is spent, so Gyro paused provider runs.{resume}")
            }
            Some(PauseReason::Manual) | None => match self.scope {
                PauseScope::Automations => "Automations are paused. Chat still runs.".into(),
                PauseScope::All => {
                    "Gyro is paused. Provider runs are on hold until you resume them.".into()
                }
            },
        }
    }
}

/// A cap on what one provider may spend in a rolling window.
#[derive(Clone, Debug, Eq, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct UsageBudget {
    pub provider_id: String,
    #[serde(default = "default_budget_window_hours")]
    pub window_hours: u32,
    /// Tokens allowed in the window. Zero means the budget is off.
    pub max_tokens: u64,
    #[serde(default = "default_notify_percent")]
    pub notify_percent: u8,
    #[serde(default = "default_throttle_percent")]
    pub throttle_percent: u8,
}

fn default_budget_window_hours() -> u32 {
    24
}

fn default_notify_percent() -> u8 {
    70
}

fn default_throttle_percent() -> u8 {
    90
}

/// Set, replace, or clear one provider's budget.
///
/// A zero cap removes the budget rather than storing a limit of nothing, and a
/// provider never ends up with two: the old entry is dropped before the new one
/// lands, so repeated edits cannot accumulate duplicates that disagree.
pub fn set_provider_budget(
    budgets: &mut Vec<UsageBudget>,
    provider_id: &str,
    max_tokens: u64,
    window_hours: Option<u32>,
) {
    let existing = budgets
        .iter()
        .find(|budget| budget.provider_id == provider_id)
        .cloned();
    budgets.retain(|budget| budget.provider_id != provider_id);
    if max_tokens == 0 {
        return;
    }
    budgets.push(UsageBudget {
        provider_id: provider_id.to_string(),
        window_hours: window_hours
            .or_else(|| existing.as_ref().map(|budget| budget.window_hours))
            .unwrap_or_else(default_budget_window_hours)
            .max(1),
        max_tokens,
        // Thresholds carry over from an existing budget so changing the cap
        // does not quietly reset how early it warns.
        notify_percent: existing
            .as_ref()
            .map_or_else(default_notify_percent, |budget| budget.notify_percent),
        throttle_percent: existing
            .as_ref()
            .map_or_else(default_throttle_percent, |budget| budget.throttle_percent),
    });
}

/// Set the share of the window at which a tool loop compacts what it carries.
///
/// Keep automatic compaction inside the supported 80–90% operating range.
pub fn set_auto_compact_percent(guard: &mut UsageGuardConfig, percent: u32) {
    guard.auto_compact_percent = normalized_auto_compact_percent(percent);
}

/// How close a budget is to its cap.
#[derive(Clone, Copy, Debug, Eq, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "kebab-case")]
pub enum BudgetLevel {
    Ok,
    /// Worth showing, not worth interrupting for.
    Notify,
    /// Expensive work needs to wait; ordinary turns continue.
    Throttle,
    /// Nothing more starts on this provider.
    Exhausted,
}

/// A budget measured against the ledger.
#[derive(Clone, Debug, Eq, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct BudgetState {
    pub provider_id: String,
    pub used_tokens: u64,
    pub max_tokens: u64,
    pub percent: u8,
    pub level: BudgetLevel,
    pub window_hours: u32,
    /// When the window this budget measures rolls past its oldest call.
    pub window_resets_at: DateTime<Utc>,
    /// Whether any spend counted here was estimated rather than reported.
    pub has_estimates: bool,
}

/// Measure one budget against what the ledger says was spent in its window.
pub fn budget_state(
    conn: &Connection,
    budget: &UsageBudget,
    now: DateTime<Utc>,
) -> Result<BudgetState> {
    let window_hours = budget.window_hours.max(1);
    let since = now - chrono::Duration::hours(i64::from(window_hours));
    let totals = provider_usage_totals_since(conn, &budget.provider_id, since)?;
    let percent = totals
        .total_tokens
        .saturating_mul(100)
        .checked_div(budget.max_tokens)
        .unwrap_or(0)
        .min(255) as u8;
    let level = if budget.max_tokens == 0 {
        BudgetLevel::Ok
    } else if percent >= 100 {
        BudgetLevel::Exhausted
    } else if percent >= budget.throttle_percent {
        BudgetLevel::Throttle
    } else if percent >= budget.notify_percent {
        BudgetLevel::Notify
    } else {
        BudgetLevel::Ok
    };
    // The window is rolling, so it frees up when its oldest call ages out.
    let window_resets_at = totals
        .first_call_at
        .map(|first| first + chrono::Duration::hours(i64::from(window_hours)))
        .unwrap_or(now);
    Ok(BudgetState {
        has_estimates: totals.has_estimates(),
        level,
        max_tokens: budget.max_tokens,
        percent: percent.min(100),
        provider_id: budget.provider_id.clone(),
        used_tokens: totals.total_tokens,
        window_hours,
        window_resets_at,
    })
}

/// Whether a budget lets this call start.
///
/// Exhausted stops everything on that provider. Throttle stops only the
/// expensive shapes — fan-out, synthesis, and unattended work — so the last
/// tenth of a budget stays available for the person at the keyboard.
pub fn budget_decision(state: &BudgetState, origin: UsageOrigin) -> GuardVerdict {
    match state.level {
        BudgetLevel::Ok | BudgetLevel::Notify => GuardVerdict::Allow,
        BudgetLevel::Throttle => {
            if matches!(origin, UsageOrigin::Chat) {
                GuardVerdict::Allow
            } else {
                GuardVerdict::Block(format!(
                    "The {} budget is {}% spent, so Gyro is holding council runs, automations, and change summaries until it frees up. Ordinary turns still work.",
                    state.provider_id, state.percent
                ))
            }
        }
        BudgetLevel::Exhausted => GuardVerdict::Block(format!(
            "The {} budget for the last {} hours is spent ({} of {} tokens).",
            state.provider_id, state.window_hours, state.used_tokens, state.max_tokens
        )),
    }
}

/// What the ledger says about the recent past, for a guard decision.
#[derive(Clone, Copy, Debug, Default, Eq, PartialEq)]
pub struct RecentUsage {
    pub calls: u32,
    pub unattended_calls: u32,
    pub resynthesis_calls: u32,
}

#[derive(Clone, Debug, Eq, PartialEq)]
pub enum GuardVerdict {
    Allow,
    /// The call must not start. The reason is user-facing.
    Block(String),
}

impl GuardVerdict {
    pub fn is_blocked(&self) -> bool {
        matches!(self, Self::Block(_))
    }
}

/// Decide whether one more provider call may start.
///
/// Deliberately pure: the counts come from the ledger and the thresholds from
/// config, so the rule itself can be tested without a database or a provider.
pub fn guard_decision(
    config: &UsageGuardConfig,
    origin: UsageOrigin,
    recent: RecentUsage,
) -> GuardVerdict {
    if config.pause.is_active_at(Utc::now()) && config.pause.covers(origin) {
        return GuardVerdict::Block(config.pause.explain());
    }
    if !config.enabled {
        return GuardVerdict::Allow;
    }
    let window = config.window_minutes.max(1);
    if origin == UsageOrigin::Automation
        && config.max_unattended_calls_per_window > 0
        && recent.unattended_calls >= config.max_unattended_calls_per_window
    {
        return GuardVerdict::Block(format!(
            "Automations have made {} provider calls in the last {window} minutes, which is the unattended limit. Gyro paused this run so a schedule cannot keep spending unattended.",
            recent.unattended_calls
        ));
    }
    if origin == UsageOrigin::CouncilResynthesis
        && config.max_resyntheses_per_window > 0
        && recent.resynthesis_calls >= config.max_resyntheses_per_window
    {
        return GuardVerdict::Block(format!(
            "This synthesis has already been re-run {} times in the last {window} minutes. Each re-run is a full provider call, so Gyro stopped here.",
            recent.resynthesis_calls
        ));
    }
    if config.max_calls_per_window > 0 && recent.calls >= config.max_calls_per_window {
        return GuardVerdict::Block(format!(
            "There have been {} provider calls in the last {window} minutes, which is the safety limit. Gyro stopped this run in case something is looping.",
            recent.calls
        ));
    }
    GuardVerdict::Allow
}

/// What one call has spent for the purposes of the per-call ceiling.
///
/// Deliberately not the billed total. Every request in a turn re-sends the
/// whole conversation, and providers report those re-sent tokens as input on
/// each one, so the billed total counts the same context once per tool call: a
/// measured turn here billed 567,771 input tokens of which 565,389 were the
/// conversation being read again. A ceiling measured against that number is
/// not catching runaway turns, it is catching tool use, and it cuts off
/// ordinary work after a couple of minutes.
///
/// Cached input is context the call already had. Only fresh input -- tool
/// results, new prompt content -- and generated output are work this call did,
/// and a call that keeps producing those is the runaway the ceiling is for.
pub fn call_ceiling_tokens(
    input_tokens: Option<u64>,
    cached_input_tokens: Option<u64>,
    output_tokens: Option<u64>,
) -> u64 {
    input_tokens
        .unwrap_or_default()
        .saturating_sub(cached_input_tokens.unwrap_or_default())
        .saturating_add(output_tokens.unwrap_or_default())
}

/// Whether a call that has spent this much should be cut short.
///
/// Takes the figure from [`call_ceiling_tokens`], not a billed total.
pub fn exceeds_call_ceiling(config: &UsageGuardConfig, spent_tokens: u64) -> bool {
    config.enabled && config.max_tokens_per_call > 0 && spent_tokens > config.max_tokens_per_call
}

/// Ledger counts for the guard window.
pub fn recent_usage(conn: &Connection, since: DateTime<Utc>) -> Result<RecentUsage> {
    let since = since.to_rfc3339();
    let mut stmt = conn.prepare(
        "select origin, count(*) from usage_ledger where occurred_at >= ?1 group by origin",
    )?;
    let rows = stmt.query_map([&since], |row| {
        Ok((row.get::<_, String>(0)?, row.get::<_, i64>(1)?))
    })?;
    let mut recent = RecentUsage::default();
    for row in rows {
        let (origin, count) = row?;
        let count = count.max(0) as u32;
        recent.calls += count;
        match UsageOrigin::from_storage_value(&origin) {
            UsageOrigin::Automation | UsageOrigin::AgentSession => recent.unattended_calls += count,
            UsageOrigin::CouncilResynthesis => recent.resynthesis_calls += count,
            _ => {}
        }
    }
    Ok(recent)
}

pub fn ensure_usage_schema(conn: &Connection) -> Result<()> {
    conn.execute_batch(
        "create table if not exists usage_ledger (
           id text primary key not null,
           occurred_at text not null,
           session_id text not null,
           turn_id text,
           seat_id text,
           provider_id text not null,
           model_id text,
           reasoning_effort text,
           origin text not null,
           outcome text not null,
           input_tokens integer not null default 0,
           cached_input_tokens integer not null default 0,
           output_tokens integer not null default 0,
           reasoning_output_tokens integer not null default 0,
           total_tokens integer not null default 0,
           measured integer not null default 0,
           wall_ms integer not null default 0,
           retry_count integer not null default 0
         );

         create index if not exists idx_usage_ledger_session
         on usage_ledger(session_id, occurred_at desc);

         create index if not exists idx_usage_ledger_session_turn
         on usage_ledger(session_id, turn_id);

         create index if not exists idx_usage_ledger_occurred_at
         on usage_ledger(occurred_at desc);

         create index if not exists idx_usage_ledger_provider_window
         on usage_ledger(provider_id, occurred_at desc);

         create table if not exists provider_rate_limits (
           provider_id text not null,
           window_id text not null,
           label text not null,
           status text not null,
           used_percent integer,
           resets_at text,
           observed_at text not null,
           primary key (provider_id, window_id)
         );",
    )?;
    crate::usage_receipts::ensure_schema(conn)?;
    ensure_spend_revision_tracking(conn)?;
    crate::efficiency::accounting::ensure_schema(conn)?;
    Ok(())
}

fn ensure_spend_revision_tracking(conn: &Connection) -> Result<()> {
    conn.execute_batch(
        "create table if not exists usage_spend_revision (
            singleton integer primary key check (singleton = 1),
            revision integer not null
         );
         insert or ignore into usage_spend_revision values (1, 0);",
    )?;
    // The ledger is shared with older desktop and CLI processes. Invalidate
    // in SQLite, in the same transaction as each ledger or receipt change.
    for table in ["usage_ledger", "usage_receipt_revisions"] {
        for event in ["insert", "update", "delete"] {
            conn.execute_batch(&format!(
                "create trigger if not exists {table}_spend_revision_{event}
                 after {event} on {table}
                 begin
                    update usage_spend_revision set revision = revision + 1 where singleton = 1;
                 end;"
            ))?;
        }
    }
    Ok(())
}

/// Append one call. The ledger and its accounting receipts are append-only.
pub fn insert_usage_entry(conn: &Connection, entry: &UsageEntry) -> Result<Uuid> {
    let id = Uuid::new_v4();
    let transaction = conn.unchecked_transaction()?;
    transaction.execute(
        "insert into usage_ledger (
           id, occurred_at, session_id, turn_id, seat_id, provider_id, model_id,
           reasoning_effort, origin, outcome, input_tokens, cached_input_tokens,
           output_tokens, reasoning_output_tokens, total_tokens, measured,
           wall_ms, retry_count
         ) values (
           ?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13, ?14, ?15,
           ?16, ?17, ?18
         )",
        params![
            id.to_string(),
            Utc::now().to_rfc3339(),
            entry.session_id.to_string(),
            entry.turn_id.map(|value| value.to_string()),
            entry.seat_id.map(|value| value.to_string()),
            entry.provider_id,
            entry.model_id,
            entry.reasoning_effort,
            entry.origin.as_str(),
            entry.outcome.as_str(),
            entry.tokens.input_tokens,
            entry.tokens.cached_input_tokens,
            entry.tokens.output_tokens,
            entry.tokens.reasoning_output_tokens,
            entry.tokens.total_tokens,
            i64::from(entry.tokens.measured),
            entry.wall_ms,
            entry.retry_count,
        ],
    )?;
    crate::usage_receipts::append_revision(&transaction, id, entry.tokens)?;
    transaction.commit()?;
    Ok(id)
}

/// Whether priced call metadata exists in this database.
///
/// The table is created by the efficiency accounting schema, which every store
/// open runs, but a hand-built database in a test may only have the ledger.
fn call_metadata_present(conn: &Connection) -> bool {
    conn.query_row(
        "select count(*) from sqlite_master where type = 'table' and name = 'efficiency_call_metadata'",
        [],
        |row| row.get::<_, i64>(0),
    )
    .map(|count| count > 0)
    .unwrap_or(false)
}

fn totals_from_rows(
    conn: &Connection,
    where_clause: &str,
    bind: &[&dyn rusqlite::ToSql],
) -> Result<UsageTotals> {
    let mut totals = UsageTotals::default();
    // Call metadata is a separate table. A database that predates it still
    // reads its tokens; only the money is missing there.
    let price_column = if call_metadata_present(conn) {
        "(select price_json from efficiency_call_metadata m where m.usage_id = usage_ledger.id)"
    } else {
        "null"
    };
    let mut stmt = conn.prepare(&format!(
        "select origin, measured, input_tokens, cached_input_tokens, output_tokens,
                total_tokens, occurred_at, provider_id,
                (select tokens_json from usage_receipt_revisions r
                 where r.usage_id = usage_ledger.id order by r.id desc limit 1),
                {price_column}
         from usage_ledger where {where_clause} order by occurred_at asc"
    ))?;
    let rows = stmt.query_map(bind, |row| {
        Ok((
            row.get::<_, String>(0)?,
            row.get::<_, i64>(1)?,
            row.get::<_, i64>(2)?,
            row.get::<_, i64>(3)?,
            row.get::<_, i64>(4)?,
            row.get::<_, i64>(5)?,
            row.get::<_, String>(6)?,
            row.get::<_, String>(7)?,
            row.get::<_, Option<String>>(8)?,
            row.get::<_, Option<String>>(9)?,
        ))
    })?;

    let mut by_origin: Vec<UsageOriginTotals> = Vec::new();
    for row in rows {
        let (
            origin,
            _legacy_measured,
            mut input_tokens,
            mut cached_input_tokens,
            mut output_tokens,
            mut total_tokens,
            occurred_at,
            provider_id,
            receipt,
            price,
        ) = row?;
        let coverage;
        // Only tokens the provider fully named can be priced; anything else is
        // counted as unpriced rather than costed from a guess.
        let mut spend_tokens = None;
        if let Some(tokens) = receipt
            .as_deref()
            .and_then(|value| serde_json::from_str::<UsageTokens>(value).ok())
        {
            input_tokens = tokens.input_tokens.min(i64::MAX as u64) as i64;
            cached_input_tokens = tokens.cached_input_tokens.min(i64::MAX as u64) as i64;
            output_tokens = tokens.output_tokens.min(i64::MAX as u64) as i64;
            total_tokens = tokens.total_tokens.min(i64::MAX as u64) as i64;
            let accounting = tokens.effective_accounting();
            if accounting.source == UsageSource::Provider
                && matches!(
                    accounting.coverage,
                    UsageCoverage::Complete | UsageCoverage::Partial
                )
                && matches!(
                    accounting.scope,
                    UsageScope::Request | UsageScope::Turn | UsageScope::Task
                )
            {
                totals.reported_total_tokens = Some(
                    totals
                        .reported_total_tokens
                        .unwrap_or_default()
                        .saturating_add(tokens.total_tokens),
                );
            }
            let unknown_consumption = receipt_consumption_unknown(accounting);
            if unknown_consumption {
                input_tokens = 0;
                cached_input_tokens = 0;
                output_tokens = 0;
                total_tokens = 0;
            } else {
                spend_tokens = Some(tokens);
            }
            coverage = if unknown_consumption {
                UsageCoverage::Unavailable
            } else if accounting.source == UsageSource::Legacy
                && accounting.coverage == UsageCoverage::Unavailable
            {
                // Historical numerical budgets stay conservative, with uncertainty explicit.
                UsageCoverage::Estimated
            } else {
                accounting.coverage
            };
        } else {
            // Retain old numerical budgets conservatively; their accuracy is unverified.
            coverage = UsageCoverage::Estimated;
        }
        totals.calls += 1;
        match coverage {
            UsageCoverage::Complete => totals.measured_calls += 1,
            UsageCoverage::Estimated => totals.estimated_calls += 1,
            UsageCoverage::Partial => totals.partial_calls += 1,
            UsageCoverage::Unavailable => totals.unavailable_calls += 1,
        }
        // Money comes from the snapshot recorded with the call, so a later
        // price change cannot rewrite what this window already spent. Calls a
        // subscription plan paid for carry no snapshot at all and stay out of
        // the spend line instead of reading as an unpriced estimate.
        if crate::efficiency::controls(&provider_id).owns_requests && provider_id != "ollama" {
            let priced = price
                .as_deref()
                .and_then(|value| {
                    serde_json::from_str::<crate::efficiency::pricing::PriceSnapshot>(value).ok()
                })
                .zip(spend_tokens)
                .and_then(|(snapshot, tokens)| snapshot.price(tokens));
            match priced {
                Some(cost) => totals.spend.add(&cost),
                None => totals.spend.add_unpriced(),
            }
        }
        totals.input_tokens += input_tokens.max(0) as u64;
        // Clamped to the input it is a share of: a provider that reports a
        // cache read larger than its own input would otherwise render as
        // "more cached than sent".
        totals.cached_input_tokens += cached_input_tokens.clamp(0, input_tokens.max(0)) as u64;
        totals.output_tokens += output_tokens.max(0) as u64;
        totals.total_tokens += total_tokens.max(0) as u64;

        let parsed = DateTime::parse_from_rfc3339(&occurred_at)
            .ok()
            .map(|value| value.with_timezone(&Utc));
        if let Some(parsed) = parsed {
            if totals.first_call_at.is_none() {
                totals.first_call_at = Some(parsed);
            }
            totals.last_call_at = Some(parsed);
        }

        match by_origin.iter_mut().find(|item| item.origin == origin) {
            Some(existing) => {
                existing.calls += 1;
                existing.total_tokens += total_tokens.max(0) as u64;
            }
            None => {
                let parsed_origin = UsageOrigin::from_storage_value(&origin);
                by_origin.push(UsageOriginTotals {
                    origin: parsed_origin.as_str().into(),
                    label: parsed_origin.label().into(),
                    calls: 1,
                    total_tokens: total_tokens.max(0) as u64,
                });
            }
        }
    }

    // Biggest spender first: the breakdown exists to answer "where did it go".
    by_origin.sort_by(|left, right| {
        right
            .total_tokens
            .cmp(&left.total_tokens)
            .then_with(|| right.calls.cmp(&left.calls))
    });
    totals.by_origin = by_origin;
    Ok(totals)
}

fn receipt_consumption_unknown(accounting: UsageAccounting) -> bool {
    matches!(accounting.scope, UsageScope::Context | UsageScope::Session)
        || (accounting.coverage == UsageCoverage::Unavailable
            && accounting.source != UsageSource::Legacy)
}

/// What one chat has cost, across every call it produced.
pub fn session_usage_totals(conn: &Connection, session_id: Uuid) -> Result<UsageTotals> {
    let session = session_id.to_string();
    // A reused child session can contain work owned by other chats. Follow
    // linked turn identities so only this chat's descendants are counted.
    let mut totals = totals_from_rows(
        conn,
        &format!("id in ({})", queries::SESSION_LEDGER_IDS),
        &[&session],
    )?;
    // A dispatched call can lose its terminal receipt. Keep known token
    // totals, but expose those missing calls instead of declaring full usage.
    let missing =
        crate::usage_receipts::session_missing_calls(conn, session_id)?.min(u32::MAX as u64) as u32;
    totals.calls = totals.calls.saturating_add(missing);
    totals.unavailable_calls = totals.unavailable_calls.saturating_add(missing);
    Ok(totals)
}

/// What every provider has cost since a point in time. The budgets in the next
/// layer read their windows from here.
pub fn usage_totals_since(conn: &Connection, since: DateTime<Utc>) -> Result<UsageTotals> {
    let since = since.to_rfc3339();
    totals_from_rows(conn, "occurred_at >= ?1", &[&since])
}

/// What a single provider has cost since a point in time.
pub fn provider_usage_totals_since(
    conn: &Connection,
    provider_id: &str,
    since: DateTime<Utc>,
) -> Result<UsageTotals> {
    let since = since.to_rfc3339();
    totals_from_rows(
        conn,
        "provider_id = ?1 and occurred_at >= ?2",
        &[&provider_id, &since],
    )
}

/// A single rolling total for this store connection. The cutoff and oldest
/// matching row use the same stored timestamp ordering as the ledger query.
pub(crate) struct ProviderSpendSnapshot {
    provider: String,
    since: String,
    oldest_included: Option<String>,
    revision: (i64, i64),
    tokens: u64,
}

fn spend_revision(conn: &Connection) -> Result<(i64, i64)> {
    let mut statement = conn.prepare_cached(
        "select revision, schema_version from usage_spend_revision, pragma_schema_version
         where singleton = 1",
    )?;
    Ok(statement.query_row([], |row| Ok((row.get(0)?, row.get(1)?)))?)
}

/// Refresh the guard's total as soon as an included receipt expires or any
/// connection commits a ledger change. Never cache an uncommitted view.
pub(crate) fn provider_token_spend_since(
    conn: &Connection,
    provider_id: &str,
    since: DateTime<Utc>,
    previous: &mut Option<ProviderSpendSnapshot>,
) -> Result<u64> {
    let since = since.to_rfc3339();
    if !conn.is_autocommit() {
        return scan_provider_spend(conn, provider_id, &since).map(|spend| spend.0);
    }
    if let Some(snapshot) = previous.as_ref().filter(|snapshot| {
        snapshot.provider == provider_id
            && since >= snapshot.since
            && snapshot
                .oldest_included
                .as_deref()
                .is_none_or(|oldest| since.as_str() <= oldest)
    }) {
        if spend_revision(conn).ok() == Some(snapshot.revision) {
            return Ok(snapshot.tokens);
        }
    }
    // Read the revision and its ledger contents from the same SQLite
    // snapshot. Releasing the transaction lets other writers keep using WAL.
    let reader = conn.unchecked_transaction()?;
    let revision = spend_revision(&reader).ok();
    let (tokens, oldest_included) = scan_provider_spend(&reader, provider_id, &since)?;
    reader.commit()?;
    *previous = revision.map(|revision| ProviderSpendSnapshot {
        provider: provider_id.to_owned(),
        since,
        oldest_included,
        revision,
        tokens,
    });
    Ok(tokens)
}

fn scan_provider_spend(
    conn: &Connection,
    provider_id: &str,
    since: &str,
) -> Result<(u64, Option<String>)> {
    let mut statement = conn.prepare_cached(
        "select l.total_tokens, l.occurred_at,
            (select tokens_json from usage_receipt_revisions r
             where r.usage_id = l.id order by r.id desc limit 1)
         from usage_ledger l where l.provider_id = ?1 and l.occurred_at >= ?2
         order by l.occurred_at",
    )?;
    let mut rows = statement.query(params![provider_id, since])?;
    let mut total = 0u64;
    let mut oldest_included = None;
    while let Some(row) = rows.next()? {
        if oldest_included.is_none() {
            oldest_included = Some(row.get(1)?);
        }
        let legacy = row.get::<_, i64>(0)?.max(0) as u64;
        let receipt = row
            .get_ref(2)?
            .as_str_or_null()?
            .and_then(|text| serde_json::from_str::<UsageTokens>(text).ok());
        total = total.saturating_add(match receipt {
            Some(tokens) if receipt_consumption_unknown(tokens.effective_accounting()) => 0,
            Some(tokens) => tokens.total_tokens.min(i64::MAX as u64),
            None => legacy,
        });
    }
    Ok((total, oldest_included))
}

/// Rolling spend from other turns. The active turn supplies its live receipt,
/// including any continuations already recorded in the ledger, separately.
pub fn provider_usage_outside_turn_since(
    conn: &Connection,
    provider_id: &str,
    since: DateTime<Utc>,
    session_id: Uuid,
    turn_id: Uuid,
) -> Result<UsageTotals> {
    let since = since.to_rfc3339();
    let session_id = session_id.to_string();
    let turn_id = turn_id.to_string();
    totals_from_rows(
        conn,
        "provider_id = ?1 and occurred_at >= ?2 and (session_id != ?3 or turn_id is null or turn_id != ?4)",
        &[&provider_id, &since, &session_id, &turn_id],
    )
}

/// A plan limit as a provider last described it.
///
/// Separate from the ledger above: the ledger counts what Gyro observed, this
/// records what the provider claimed about its own allowance. Kept per window
/// rather than appended, because only the newest reading is ever useful.
#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct ProviderRateLimitRecord {
    pub window_id: String,
    pub label: String,
    /// `ok`, `warning`, or `exhausted`.
    pub status: String,
    /// Absent for providers that name a window without measuring it.
    pub used_percent: Option<i32>,
    pub resets_at: Option<String>,
    /// When Gyro last heard this, so a stale reading can be shown as one.
    pub observed_at: String,
}

/// How far apart two reset times can be and still name the same window.
///
/// Sources round the same instant differently: the account API says
/// `13:59:59.836`, the chat stream says `14:00:00`. Comparing whole seconds
/// exactly treated those as two windows and threw the measured level away.
const SAME_RESET_TOLERANCE_SECONDS: i64 = 60;

/// Keep the newest reading for each window a provider named.
pub fn record_provider_rate_limits(
    conn: &Connection,
    provider_id: &str,
    windows: &[ProviderRateLimitRecord],
) -> Result<()> {
    for window in windows {
        conn.execute(
            "insert into provider_rate_limits (
               provider_id, window_id, label, status, used_percent, resets_at,
               observed_at
             ) values (?1, ?2, ?3, ?4, ?5, ?6, ?7)
             on conflict(provider_id, window_id) do update set
               label = excluded.label,
               status = case
                 when excluded.used_percent is null
                   and excluded.status = 'ok'
                   and provider_rate_limits.used_percent is not null
                   and abs(strftime('%s', excluded.resets_at) - strftime('%s', provider_rate_limits.resets_at)) < ?8
                 then provider_rate_limits.status
                 else excluded.status end,
               used_percent = case
                 when excluded.used_percent is null
                   and abs(strftime('%s', excluded.resets_at) - strftime('%s', provider_rate_limits.resets_at)) < ?8
                 then provider_rate_limits.used_percent
                 else excluded.used_percent end,
               resets_at = excluded.resets_at,
               observed_at = case
                 when excluded.used_percent is null
                   and provider_rate_limits.used_percent is not null
                   and abs(strftime('%s', excluded.resets_at) - strftime('%s', provider_rate_limits.resets_at)) < ?8
                 then provider_rate_limits.observed_at
                 else excluded.observed_at end
             where julianday(excluded.observed_at) >= julianday(provider_rate_limits.observed_at)",
            params![
                provider_id,
                window.window_id,
                window.label,
                window.status,
                window.used_percent,
                window.resets_at,
                window.observed_at,
                SAME_RESET_TOLERANCE_SECONDS,
            ],
        )?;
    }
    Ok(())
}

/// Replace a provider's stored windows with a complete fresh reading.
///
/// A poll answers with everything the account meters right now, so a window
/// missing from it is a window the plan no longer has — a renamed slot, or a
/// tier change. Upserting alone would leave that row behind until its old
/// reset passed, and a failed later poll would replay it as if it were real.
pub fn replace_provider_rate_limits(
    conn: &Connection,
    provider_id: &str,
    windows: &[ProviderRateLimitRecord],
) -> Result<()> {
    // One transaction, so a reader never sees the fresh rows next to windows
    // the same poll has just retired.
    let transaction =
        rusqlite::Transaction::new_unchecked(conn, rusqlite::TransactionBehavior::Immediate)?;
    record_provider_rate_limits(&transaction, provider_id, windows)?;
    let kept = windows
        .iter()
        .map(|window| window.window_id.as_str())
        .collect::<Vec<_>>();
    if kept.is_empty() {
        transaction.execute(
            "delete from provider_rate_limits where provider_id = ?1",
            params![provider_id],
        )?;
        transaction.commit()?;
        return Ok(());
    }
    let placeholders = (0..kept.len())
        .map(|index| format!("?{}", index + 2))
        .collect::<Vec<_>>()
        .join(", ");
    let mut values: Vec<&dyn rusqlite::ToSql> = Vec::with_capacity(kept.len() + 1);
    values.push(&provider_id);
    for window_id in &kept {
        values.push(window_id);
    }
    transaction.execute(
        &format!(
            "delete from provider_rate_limits
             where provider_id = ?1 and window_id not in ({placeholders})"
        ),
        values.as_slice(),
    )?;
    transaction.commit()?;
    Ok(())
}

/// The last reading for each of a provider's windows, expired ones unmarked.
///
/// A window past its reset time has rolled over, so the stored status describes
/// an allowance that no longer exists: an exhausted window must not keep
/// reading as exhausted into the fresh one. Dropping it was no better, since
/// the plan still meters that window and the composer lost the row until the
/// next message reopened it. The new window has not been measured yet, so the
/// row stays and its level is cleared until the next live reading.
pub fn provider_rate_limits(
    conn: &Connection,
    provider_id: &str,
    now: DateTime<Utc>,
) -> Result<Vec<ProviderRateLimitRecord>> {
    let now = now.to_rfc3339();
    // resets_at is the provider's own string, so its offset need not be UTC:
    // compare instants, not text. A value SQLite cannot read as a time keeps
    // the old text comparison.
    conn.execute(
        "update provider_rate_limits
         set status = 'ok', used_percent = null, resets_at = null
         where provider_id = ?1 and resets_at is not null
           and coalesce(julianday(resets_at) <= julianday(?2), resets_at <= ?2)",
        params![provider_id, now],
    )?;
    let mut stmt = conn.prepare(
        "select window_id, label, status, used_percent, resets_at, observed_at
         from provider_rate_limits
         where provider_id = ?1
         order by observed_at desc",
    )?;
    let rows = stmt
        .query_map(params![provider_id], |row| {
            Ok(ProviderRateLimitRecord {
                window_id: row.get(0)?,
                label: row.get(1)?,
                status: row.get(2)?,
                used_percent: row.get(3)?,
                resets_at: row.get(4)?,
                observed_at: row.get(5)?,
            })
        })?
        .collect::<std::result::Result<Vec<_>, _>>()?;
    Ok(rows)
}

#[cfg(test)]
mod tests {
    use super::*;
    use chrono::Timelike;

    fn memory_conn() -> Connection {
        let conn = Connection::open_in_memory().expect("open in-memory database");
        ensure_usage_schema(&conn).expect("create usage schema");
        conn
    }

    fn entry(session_id: Uuid, origin: UsageOrigin, tokens: UsageTokens) -> UsageEntry {
        UsageEntry {
            session_id,
            turn_id: None,
            seat_id: None,
            provider_id: "anthropic".into(),
            model_id: Some("claude-sonnet-5".into()),
            reasoning_effort: Some("high".into()),
            origin,
            outcome: UsageOutcome::Done,
            tokens,
            wall_ms: 1_200,
            retry_count: 0,
        }
    }

    /// Spend is read from the snapshot stored with the call, so a window total
    /// says what it cost and never invents a price for a plan-billed call.
    #[test]
    fn window_totals_carry_measured_spend() {
        let conn = memory_conn();
        let session_id = Uuid::new_v4();
        let prices = crate::efficiency::pricing::bundled_prices();
        let snapshot = crate::efficiency::pricing::snapshot(
            &prices,
            "deepseek",
            "deepseek-flash",
            &Utc::now().format("%Y-%m-%d").to_string(),
        )
        .expect("bundled deepseek rate");
        let tokens = UsageTokens::measured(
            Some(1_000_000),
            Some(0),
            Some(1_000_000),
            None,
            Some(2_000_000),
        );

        let mut metered = entry(session_id, UsageOrigin::Chat, tokens);
        metered.provider_id = "deepseek".into();
        metered.model_id = Some("deepseek-flash".into());
        let id = insert_usage_entry(&conn, &metered).expect("insert metered call");
        crate::efficiency::accounting::metadata(
            &conn,
            id,
            Some(snapshot),
            &crate::efficiency::context::Attribution::default(),
        )
        .expect("store the snapshot with the call");
        insert_usage_entry(&conn, &entry(session_id, UsageOrigin::Chat, tokens))
            .expect("insert plan call");

        let since = Utc::now() - chrono::Duration::hours(1);
        let metered_totals =
            provider_usage_totals_since(&conn, "deepseek", since).expect("metered totals");
        assert_eq!(metered_totals.spend.currency, "USD");
        assert_eq!(metered_totals.spend.priced_calls, 1);
        assert_eq!(metered_totals.spend.unpriced_calls, 0);
        assert_eq!(metered_totals.spend.micros, 700_000);

        // A plan-billed call carries no snapshot, and saying "0 unpriced" there
        // is what keeps a subscription from rendering as an unpaid bill.
        let plan = provider_usage_totals_since(&conn, "anthropic", since).expect("plan totals");
        assert_eq!(plan.calls, 1);
        assert!(plan.spend.is_empty());
    }

    #[test]
    fn measured_tokens_prefer_the_larger_of_total_and_the_pair() {
        let tokens = UsageTokens::measured(Some(900), Some(100), Some(300), Some(120), Some(50));
        assert_eq!(tokens.total_tokens, 1_200);
        assert!(
            !tokens.measured,
            "contradictory totals are not an exact measurement"
        );

        let trusted_total = UsageTokens::measured(Some(10), None, Some(10), None, Some(9_000));
        assert_eq!(trusted_total.total_tokens, 9_000);
        assert!(
            !trusted_total.measured,
            "an inflated total contradicts known inclusive input and output"
        );
        assert_eq!(
            trusted_total.effective_accounting().reason,
            Some(UsageReason::InconsistentCounts)
        );
    }

    #[test]
    fn missing_inclusive_input_keeps_reported_cache_subsets_as_a_lower_bound() {
        let tokens =
            UsageTokens::measured(None, Some(20), None, None, None).with_cache_write(Some(5));
        assert_eq!(
            (
                tokens.input_tokens,
                tokens.cache_write_tokens,
                tokens.total_tokens
            ),
            (25, 5, 25)
        );
        let accounting = tokens.effective_accounting();
        assert_eq!(accounting.coverage, UsageCoverage::Partial);
        assert!(
            !accounting.known.input && accounting.known.cache_read && accounting.known.cache_write
        );
        let writes_only =
            UsageTokens::measured(None, None, None, None, None).with_cache_write(Some(7));
        assert_eq!(writes_only.total_tokens, 7);
        assert_eq!(
            writes_only.effective_accounting().coverage,
            UsageCoverage::Partial
        );
        let invalid =
            UsageTokens::measured(Some(10), Some(8), Some(2), None, None).with_cache_write(Some(5));
        assert_eq!(
            invalid.effective_accounting().coverage,
            UsageCoverage::Estimated
        );
        assert_eq!(
            invalid.effective_accounting().reason,
            Some(UsageReason::InconsistentCounts)
        );
    }

    #[test]
    fn incomplete_zero_and_overflow_counts_keep_their_provenance() {
        assert!(!UsageTokens::measured(None, None, None, None, None).measured);
        assert!(!UsageTokens::measured(Some(12), None, None, None, None).measured);
        let zero = UsageTokens::measured(Some(0), None, Some(0), None, Some(0));
        assert!(zero.measured);
        assert!(zero.is_empty());
        let total_only = UsageTokens::measured(None, None, None, None, Some(150));
        assert_eq!(total_only.total_tokens, 150);
        assert!(total_only.measured);
        let overflow = UsageTokens::measured(Some(u64::MAX), None, Some(1), None, None);
        assert_eq!(overflow.total_tokens, u64::MAX);
        assert!(!overflow.measured);
        let subsets = UsageTokens::measured(Some(10), Some(99), Some(5), Some(99), None);
        assert_eq!(subsets.cached_input_tokens, 10);
        assert_eq!(subsets.reasoning_output_tokens, 5);
        assert_eq!(subsets.total_tokens, 15);
    }

    #[test]
    fn usage_counts_survive_disk_reopen_for_every_outcome() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("usage.db");
        let session_id = Uuid::new_v4();
        let mut audited = UsageTokens::measured(
            Some(3_879_281),
            Some(3_749_120),
            Some(15_708),
            Some(2_825),
            Some(3_894_989),
        );
        audited.measured = false; // The original turn lacked a verified baseline.
        {
            let conn = Connection::open(&path).unwrap();
            ensure_usage_schema(&conn).unwrap();
            for outcome in [
                UsageOutcome::Done,
                UsageOutcome::Failed,
                UsageOutcome::Cancelled,
            ] {
                let mut row = entry(session_id, UsageOrigin::Chat, audited);
                row.outcome = outcome;
                row.turn_id = Some(Uuid::new_v4());
                insert_usage_entry(&conn, &row).unwrap();
            }
            insert_usage_entry(
                &conn,
                &entry(
                    session_id,
                    UsageOrigin::Chat,
                    UsageTokens::measured(Some(0), None, Some(0), None, Some(0)),
                ),
            )
            .unwrap();
        }
        let conn = Connection::open(&path).unwrap();
        let totals = session_usage_totals(&conn, session_id).unwrap();
        assert_eq!(totals.calls, 4);
        assert_eq!(totals.total_tokens, 3 * 3_894_989);
        assert_eq!(totals.input_tokens, 3 * 3_879_281);
        assert_eq!(totals.cached_input_tokens, 3 * 3_749_120);
        assert_eq!(totals.output_tokens, 3 * 15_708);
        assert_eq!(totals.measured_calls, 1);
        assert_eq!(totals.estimated_calls, 0);
        assert_eq!(totals.partial_calls, 3);
    }

    #[test]
    fn auto_compaction_defaults_to_85_and_migrates_to_the_80_to_90_range() {
        assert_eq!(UsageGuardConfig::default().auto_compact_percent, 85);
        let missing: UsageGuardConfig = serde_json::from_value(serde_json::json!({
            "enabled": true,
        }))
        .unwrap();
        assert_eq!(missing.auto_compact_percent, 85);
        for (input, expected) in [
            (0, 85),
            (50, 80),
            (80, 80),
            (85, 85),
            (90, 90),
            (95, 90),
            (1_000, 90),
        ] {
            let loaded: UsageGuardConfig = serde_json::from_value(serde_json::json!({
                "autoCompactPercent": input,
            }))
            .unwrap();
            assert_eq!(loaded.auto_compact_percent, expected);
            let mut guard = UsageGuardConfig::default();
            set_auto_compact_percent(&mut guard, input);
            assert_eq!(guard.auto_compact_percent, expected);
        }
    }

    #[test]
    fn estimates_are_marked_as_estimates() {
        let tokens = UsageTokens::estimated(400, 800);
        assert_eq!(tokens.input_tokens, 100);
        assert_eq!(tokens.output_tokens, 200);
        assert_eq!(tokens.total_tokens, 300);
        assert!(!tokens.measured);
    }

    #[test]
    fn a_council_turn_is_recorded_as_one_row_per_seat() {
        let conn = memory_conn();
        let session_id = Uuid::new_v4();
        for _ in 0..4 {
            insert_usage_entry(
                &conn,
                &entry(
                    session_id,
                    UsageOrigin::CouncilSeat,
                    UsageTokens::measured(Some(1_000), None, Some(500), None, None),
                ),
            )
            .expect("insert seat");
        }
        insert_usage_entry(
            &conn,
            &entry(
                session_id,
                UsageOrigin::CouncilSynthesis,
                UsageTokens::measured(Some(2_000), None, Some(400), None, None),
            ),
        )
        .expect("insert synthesis");

        let totals = session_usage_totals(&conn, session_id).expect("totals");
        assert_eq!(totals.calls, 5);
        assert_eq!(totals.total_tokens, 4 * 1_500 + 2_400);
        assert_eq!(totals.by_origin.len(), 2);
        // Seats outspend the synthesizer, so they lead the breakdown.
        assert_eq!(totals.by_origin[0].origin, "council-seat");
        assert_eq!(totals.by_origin[0].calls, 4);
        assert!(!totals.has_estimates());
    }

    #[test]
    fn estimated_and_measured_calls_are_counted_apart() {
        let conn = memory_conn();
        let session_id = Uuid::new_v4();
        insert_usage_entry(
            &conn,
            &entry(
                session_id,
                UsageOrigin::Chat,
                UsageTokens::measured(Some(100), None, Some(50), None, None),
            ),
        )
        .expect("insert measured");
        insert_usage_entry(
            &conn,
            &entry(
                session_id,
                UsageOrigin::Chat,
                UsageTokens::estimated(400, 400),
            ),
        )
        .expect("insert estimated");

        let totals = session_usage_totals(&conn, session_id).expect("totals");
        assert_eq!(totals.calls, 2);
        assert_eq!(totals.measured_calls, 1);
        assert_eq!(totals.estimated_calls, 1);
        assert!(totals.has_estimates());
    }

    #[test]
    fn reported_session_subtotal_is_separate_from_estimated_budget_totals() {
        let conn = memory_conn();
        let mixed = Uuid::new_v4();
        insert_usage_entry(
            &conn,
            &entry(
                mixed,
                UsageOrigin::Chat,
                UsageTokens::measured(Some(100), None, Some(0), None, None),
            ),
        )
        .unwrap();
        insert_usage_entry(
            &conn,
            &entry(mixed, UsageOrigin::Chat, UsageTokens::estimated(36_000, 0)),
        )
        .unwrap();
        let totals = session_usage_totals(&conn, mixed).unwrap();
        assert_eq!(totals.total_tokens, 9_100);
        assert_eq!(totals.reported_total_tokens, Some(100));
        assert_eq!((totals.measured_calls, totals.estimated_calls), (1, 1));
        assert!(totals.has_estimates());

        let estimated = Uuid::new_v4();
        insert_usage_entry(
            &conn,
            &entry(
                estimated,
                UsageOrigin::Chat,
                UsageTokens::estimated(36_000, 0),
            ),
        )
        .unwrap();
        let totals = session_usage_totals(&conn, estimated).unwrap();
        assert_eq!(totals.total_tokens, 9_000);
        assert_eq!(totals.reported_total_tokens, None);
        assert!(serde_json::to_value(&totals)
            .unwrap()
            .get("reportedTotalTokens")
            .is_none());

        let zero = Uuid::new_v4();
        insert_usage_entry(
            &conn,
            &entry(
                zero,
                UsageOrigin::Chat,
                UsageTokens::measured(Some(0), None, Some(0), None, None),
            ),
        )
        .unwrap();
        let totals = session_usage_totals(&conn, zero).unwrap();
        assert_eq!(totals.reported_total_tokens, Some(0));
        assert_eq!(
            serde_json::to_value(&totals).unwrap()["reportedTotalTokens"],
            0
        );
    }

    #[test]
    fn reported_subtotals_include_partial_consumption_and_exclude_unverified_receipts() {
        let conn = memory_conn();
        let observed = Uuid::new_v4();
        let partial = UsageTokens::measured(Some(7), None, None, None, None);
        assert_eq!(
            partial.effective_accounting().coverage,
            UsageCoverage::Partial
        );
        for scope in [UsageScope::Request, UsageScope::Turn, UsageScope::Task] {
            insert_usage_entry(
                &conn,
                &entry(observed, UsageOrigin::Chat, partial.with_scope(scope)),
            )
            .unwrap();
        }
        let totals = session_usage_totals(&conn, observed).unwrap();
        assert_eq!(
            (totals.total_tokens, totals.reported_total_tokens),
            (21, Some(21))
        );
        assert_eq!(totals.partial_calls, 3);

        for (source, coverage, scope, budget) in [
            (
                UsageSource::Provider,
                UsageCoverage::Complete,
                UsageScope::Context,
                0,
            ),
            (
                UsageSource::Provider,
                UsageCoverage::Complete,
                UsageScope::Session,
                0,
            ),
            (
                UsageSource::Provider,
                UsageCoverage::Unavailable,
                UsageScope::Turn,
                0,
            ),
            (
                UsageSource::Provider,
                UsageCoverage::Estimated,
                UsageScope::Turn,
                100,
            ),
            (
                UsageSource::Mixed,
                UsageCoverage::Partial,
                UsageScope::Turn,
                100,
            ),
            (
                UsageSource::Legacy,
                UsageCoverage::Unavailable,
                UsageScope::Turn,
                100,
            ),
        ] {
            let session = Uuid::new_v4();
            let mut tokens = UsageTokens::measured(Some(100), None, Some(0), None, None);
            let accounting = tokens.accounting.as_mut().unwrap();
            accounting.source = source;
            accounting.coverage = coverage;
            accounting.scope = scope;
            insert_usage_entry(&conn, &entry(session, UsageOrigin::Chat, tokens)).unwrap();
            let totals = session_usage_totals(&conn, session).unwrap();
            assert_eq!(
                totals.reported_total_tokens, None,
                "{source:?}/{coverage:?}/{scope:?}"
            );
            assert_eq!(
                totals.total_tokens, budget,
                "existing budget treatment stays unchanged"
            );
        }
    }

    #[test]
    fn session_totals_keep_known_tokens_when_a_dispatched_call_has_no_receipt() {
        let conn = memory_conn();
        let session = Uuid::new_v4();
        let turn = Uuid::new_v4();
        let mut call = entry(
            session,
            UsageOrigin::Chat,
            UsageTokens::measured(Some(100), None, Some(0), None, None),
        );
        call.turn_id = Some(turn);
        crate::usage_receipts::note_call(&conn, session, turn).unwrap();
        insert_usage_entry(&conn, &call).unwrap();
        crate::usage_receipts::note_call(&conn, session, turn).unwrap();

        let partial = session_usage_totals(&conn, session).unwrap();
        assert_eq!(
            (
                partial.calls,
                partial.measured_calls,
                partial.unavailable_calls
            ),
            (2, 1, 1)
        );
        assert_eq!((partial.input_tokens, partial.total_tokens), (100, 100));
        assert_eq!(partial.reported_total_tokens, Some(100));
        assert!(partial.has_estimates());
        assert_eq!(partial.by_origin.len(), 1);
        assert_eq!(
            (
                partial.by_origin[0].calls,
                partial.by_origin[0].total_tokens
            ),
            (1, 100)
        );

        call.tokens = UsageTokens::measured(Some(20), None, Some(0), None, None);
        insert_usage_entry(&conn, &call).unwrap();
        let complete = session_usage_totals(&conn, session).unwrap();
        assert_eq!(
            (
                complete.calls,
                complete.measured_calls,
                complete.unavailable_calls
            ),
            (2, 2, 0)
        );
        assert_eq!(complete.total_tokens, 120);
        assert_eq!(complete.reported_total_tokens, Some(120));
        assert!(!complete.has_estimates());
    }

    #[test]
    fn session_totals_report_a_missing_only_call_as_unavailable() {
        let conn = memory_conn();
        let session = Uuid::new_v4();
        let turn = Uuid::new_v4();
        crate::usage_receipts::note_call(&conn, session, turn).unwrap();

        let missing = session_usage_totals(&conn, session).unwrap();
        assert_eq!(
            (
                missing.calls,
                missing.measured_calls,
                missing.unavailable_calls
            ),
            (1, 0, 1)
        );
        assert_eq!(missing.total_tokens, 0);
        assert_eq!(missing.reported_total_tokens, None);
        assert!(missing.has_estimates());
        assert!(missing.by_origin.is_empty());

        let mut call = entry(
            session,
            UsageOrigin::Chat,
            UsageTokens::measured(Some(0), None, Some(0), None, None),
        );
        call.turn_id = Some(turn);
        insert_usage_entry(&conn, &call).unwrap();
        let complete = session_usage_totals(&conn, session).unwrap();
        assert_eq!(
            (
                complete.calls,
                complete.measured_calls,
                complete.unavailable_calls
            ),
            (1, 1, 0)
        );
        assert_eq!(complete.total_tokens, 0);
        assert_eq!(complete.reported_total_tokens, Some(0));
        assert!(!complete.has_estimates());
    }

    #[test]
    fn session_missing_calls_count_exact_descendants_and_cyclic_roots_once() {
        let conn = memory_conn();
        let root = Uuid::new_v4();
        let root_turn = Uuid::new_v4();
        let child = Uuid::new_v4();
        let child_turn = Uuid::new_v4();
        let grandchild = Uuid::new_v4();
        let grandchild_turn = Uuid::new_v4();
        let mut root_call = entry(
            root,
            UsageOrigin::Chat,
            UsageTokens::measured(Some(100), None, Some(0), None, None),
        );
        root_call.turn_id = Some(root_turn);
        insert_usage_entry(&conn, &root_call).unwrap();
        let mut child_call = entry(
            child,
            UsageOrigin::SubAgent,
            UsageTokens::measured(Some(50), None, Some(0), None, None),
        );
        child_call.turn_id = Some(child_turn);
        insert_usage_entry(&conn, &child_call).unwrap();
        for _ in 0..2 {
            crate::usage_receipts::note_call(&conn, root, root_turn).unwrap();
        }
        for _ in 0..3 {
            crate::usage_receipts::note_call(&conn, child, child_turn).unwrap();
        }
        for _ in 0..10 {
            crate::usage_receipts::note_call(&conn, child, Uuid::nil()).unwrap();
        }
        crate::usage_receipts::link_turn(&conn, child, child_turn, root, root_turn).unwrap();
        crate::usage_receipts::link_turn(&conn, child, child_turn, root, root_turn).unwrap();
        crate::usage_receipts::link_turn(&conn, grandchild, grandchild_turn, child, child_turn)
            .unwrap();
        crate::usage_receipts::link_turn(&conn, root, root_turn, grandchild, grandchild_turn)
            .unwrap();

        // Root owes one receipt, child owes two, and the linked grandchild
        // owes one even though it never reached note_call. Unlinked work is excluded.
        assert_eq!(
            crate::usage_receipts::session_missing_calls(&conn, root).unwrap(),
            4
        );
        let partial = session_usage_totals(&conn, root).unwrap();
        assert_eq!(
            (
                partial.calls,
                partial.measured_calls,
                partial.unavailable_calls
            ),
            (6, 2, 4)
        );
        assert_eq!(partial.total_tokens, 150);
        assert_eq!(
            partial
                .by_origin
                .iter()
                .map(|origin| origin.calls)
                .sum::<u32>(),
            2
        );

        root_call.tokens = UsageTokens::measured(Some(10), None, Some(0), None, None);
        insert_usage_entry(&conn, &root_call).unwrap();
        for amount in [20, 30] {
            child_call.tokens = UsageTokens::measured(Some(amount), None, Some(0), None, None);
            insert_usage_entry(&conn, &child_call).unwrap();
        }
        child_call.session_id = grandchild;
        child_call.turn_id = Some(grandchild_turn);
        child_call.tokens = UsageTokens::measured(Some(7), None, Some(0), None, None);
        insert_usage_entry(&conn, &child_call).unwrap();
        let complete = session_usage_totals(&conn, root).unwrap();
        assert_eq!(
            (
                complete.calls,
                complete.measured_calls,
                complete.unavailable_calls
            ),
            (6, 6, 0)
        );
        assert_eq!(complete.total_tokens, 217);
        assert!(!complete.has_estimates());
    }

    #[test]
    fn cached_input_is_totalled_for_the_display_without_moving_the_budget() {
        let conn = memory_conn();
        let session_id = Uuid::new_v4();
        // A tool-using turn: nearly all of the input was the conversation the
        // call already had.
        insert_usage_entry(
            &conn,
            &entry(
                session_id,
                UsageOrigin::Chat,
                UsageTokens::measured(Some(567_771), Some(565_389), Some(2_000), None, None),
            ),
        )
        .expect("insert cached call");

        let totals = session_usage_totals(&conn, session_id).expect("totals");
        assert_eq!(totals.cached_input_tokens, 565_389);
        assert_eq!(totals.input_tokens, 567_771);
        // The billed figure still counts the re-read context, so a budget
        // measured against it fires exactly where it did before.
        assert_eq!(totals.total_tokens, 569_771);
    }

    #[test]
    fn cached_input_never_exceeds_the_input_it_is_a_share_of() {
        let conn = memory_conn();
        let session_id = Uuid::new_v4();
        insert_usage_entry(
            &conn,
            &entry(
                session_id,
                UsageOrigin::Chat,
                UsageTokens::measured(Some(1_000), Some(9_000), Some(100), None, None),
            ),
        )
        .expect("insert overreported cache");

        let totals = session_usage_totals(&conn, session_id).expect("totals");
        assert_eq!(totals.cached_input_tokens, 1_000);
    }

    #[test]
    fn failed_calls_still_count_against_spend() {
        let conn = memory_conn();
        let session_id = Uuid::new_v4();
        let mut failed = entry(
            session_id,
            UsageOrigin::Chat,
            UsageTokens::measured(Some(5_000), None, Some(0), None, None),
        );
        failed.outcome = UsageOutcome::Failed;
        insert_usage_entry(&conn, &failed).expect("insert failed call");

        let totals = session_usage_totals(&conn, session_id).expect("totals");
        assert_eq!(totals.calls, 1);
        assert_eq!(totals.total_tokens, 5_000);
    }

    #[test]
    fn a_pause_stops_every_origin() {
        let config = UsageGuardConfig {
            pause: PauseState::manual(PauseScope::All),
            ..UsageGuardConfig::default()
        };
        for origin in [
            UsageOrigin::Chat,
            UsageOrigin::Automation,
            UsageOrigin::CouncilSeat,
        ] {
            assert!(guard_decision(&config, origin, RecentUsage::default()).is_blocked());
        }
    }

    #[test]
    fn an_automations_pause_leaves_the_keyboard_working() {
        let config = UsageGuardConfig {
            pause: PauseState::manual(PauseScope::Automations),
            ..UsageGuardConfig::default()
        };
        assert!(
            guard_decision(&config, UsageOrigin::Automation, RecentUsage::default()).is_blocked()
        );
        assert_eq!(
            guard_decision(&config, UsageOrigin::Chat, RecentUsage::default()),
            GuardVerdict::Allow
        );
    }

    #[test]
    fn a_budget_pause_lifts_itself_when_its_window_rolls() {
        let expired =
            PauseState::budget_exhausted("anthropic", Utc::now() - chrono::Duration::minutes(1));
        assert!(!expired.is_active_at(Utc::now()));
        let config = UsageGuardConfig {
            pause: expired,
            ..UsageGuardConfig::default()
        };
        assert_eq!(
            guard_decision(&config, UsageOrigin::Chat, RecentUsage::default()),
            GuardVerdict::Allow
        );

        let live =
            PauseState::budget_exhausted("anthropic", Utc::now() + chrono::Duration::hours(2));
        assert!(live.is_active_at(Utc::now()));
        assert!(live.explain().contains("anthropic"));
        // A manual pause has no expiry and waits for the user.
        assert!(PauseState::manual(PauseScope::All)
            .is_active_at(Utc::now() + chrono::Duration::days(365)));
    }

    #[test]
    fn setting_a_budget_replaces_rather_than_accumulates() {
        let mut budgets = Vec::new();
        set_provider_budget(&mut budgets, "anthropic", 1_000_000, None);
        set_provider_budget(&mut budgets, "openai", 2_000_000, Some(12));
        assert_eq!(budgets.len(), 2);

        // Editing the cap keeps one entry and its window.
        set_provider_budget(&mut budgets, "openai", 5_000_000, None);
        let openai: Vec<_> = budgets
            .iter()
            .filter(|budget| budget.provider_id == "openai")
            .collect();
        assert_eq!(openai.len(), 1);
        assert_eq!(openai[0].max_tokens, 5_000_000);
        assert_eq!(openai[0].window_hours, 12);
        assert_eq!(openai[0].notify_percent, 70);

        // Thresholds a user tuned survive a later cap change.
        if let Some(budget) = budgets
            .iter_mut()
            .find(|budget| budget.provider_id == "openai")
        {
            budget.notify_percent = 50;
        }
        set_provider_budget(&mut budgets, "openai", 6_000_000, None);
        assert_eq!(
            budgets
                .iter()
                .find(|budget| budget.provider_id == "openai")
                .map(|budget| budget.notify_percent),
            Some(50)
        );

        // Zero clears it, and leaves other providers alone.
        set_provider_budget(&mut budgets, "openai", 0, None);
        assert!(!budgets.iter().any(|budget| budget.provider_id == "openai"));
        assert!(budgets
            .iter()
            .any(|budget| budget.provider_id == "anthropic"));

        // A window of zero would divide the ledger by nothing.
        set_provider_budget(&mut budgets, "kimi", 100, Some(0));
        assert_eq!(
            budgets
                .iter()
                .find(|budget| budget.provider_id == "kimi")
                .map(|budget| budget.window_hours),
            Some(1)
        );
    }

    #[test]
    fn a_budget_throttles_fan_out_before_it_stops_chat() {
        let conn = memory_conn();
        let session_id = Uuid::new_v4();
        // 9,500 of a 10,000 token budget: past throttle, not yet spent.
        insert_usage_entry(
            &conn,
            &entry(
                session_id,
                UsageOrigin::Chat,
                UsageTokens::measured(Some(9_000), None, Some(500), None, None),
            ),
        )
        .expect("insert call");
        let budget = UsageBudget {
            provider_id: "anthropic".into(),
            window_hours: 24,
            max_tokens: 10_000,
            notify_percent: 70,
            throttle_percent: 90,
        };
        let state = budget_state(&conn, &budget, Utc::now()).expect("budget state");
        assert_eq!(state.level, BudgetLevel::Throttle);
        assert_eq!(state.percent, 95);
        assert_eq!(
            budget_decision(&state, UsageOrigin::Chat),
            GuardVerdict::Allow
        );
        assert!(budget_decision(&state, UsageOrigin::CouncilSeat).is_blocked());
        assert!(budget_decision(&state, UsageOrigin::Automation).is_blocked());
    }

    #[test]
    fn an_exhausted_budget_stops_everything_on_that_provider() {
        let conn = memory_conn();
        let session_id = Uuid::new_v4();
        insert_usage_entry(
            &conn,
            &entry(
                session_id,
                UsageOrigin::Chat,
                UsageTokens::measured(Some(12_000), None, Some(0), None, None),
            ),
        )
        .expect("insert call");
        let budget = UsageBudget {
            provider_id: "anthropic".into(),
            window_hours: 24,
            max_tokens: 10_000,
            notify_percent: 70,
            throttle_percent: 90,
        };
        let state = budget_state(&conn, &budget, Utc::now()).expect("budget state");
        assert_eq!(state.level, BudgetLevel::Exhausted);
        assert_eq!(state.percent, 100);
        assert!(budget_decision(&state, UsageOrigin::Chat).is_blocked());
        // The rolling window frees up a day after the oldest call in it.
        assert!(state.window_resets_at > Utc::now() + chrono::Duration::hours(23));
    }

    #[test]
    fn a_budget_with_no_cap_never_blocks_and_estimates_are_flagged() {
        let conn = memory_conn();
        let session_id = Uuid::new_v4();
        insert_usage_entry(
            &conn,
            &entry(
                session_id,
                UsageOrigin::Chat,
                UsageTokens::estimated(4_000, 4_000),
            ),
        )
        .expect("insert call");
        let budget = UsageBudget {
            provider_id: "anthropic".into(),
            window_hours: 24,
            max_tokens: 0,
            notify_percent: 70,
            throttle_percent: 90,
        };
        let state = budget_state(&conn, &budget, Utc::now()).expect("budget state");
        assert_eq!(state.level, BudgetLevel::Ok);
        assert!(state.has_estimates);
        assert_eq!(
            budget_decision(&state, UsageOrigin::CouncilSeat),
            GuardVerdict::Allow
        );
    }

    #[test]
    fn automations_hit_a_lower_ceiling_than_the_person_at_the_keyboard() {
        let config = UsageGuardConfig::default();
        let recent = RecentUsage {
            calls: 12,
            unattended_calls: 12,
            resynthesis_calls: 0,
        };
        assert!(guard_decision(&config, UsageOrigin::Automation, recent).is_blocked());
        // The same history does not stop an interactive turn.
        assert_eq!(
            guard_decision(&config, UsageOrigin::Chat, recent),
            GuardVerdict::Allow
        );
    }

    #[test]
    fn a_runaway_call_rate_stops_everything() {
        let config = UsageGuardConfig::default();
        let recent = RecentUsage {
            calls: 40,
            unattended_calls: 0,
            resynthesis_calls: 0,
        };
        let verdict = guard_decision(&config, UsageOrigin::Chat, recent);
        assert!(verdict.is_blocked());
        match verdict {
            GuardVerdict::Block(reason) => assert!(reason.contains("looping")),
            GuardVerdict::Allow => unreachable!(),
        }
    }

    #[test]
    fn disabled_guards_allow_everything_but_a_pause_still_holds() {
        let config = UsageGuardConfig {
            enabled: false,
            ..UsageGuardConfig::default()
        };
        let recent = RecentUsage {
            calls: 9_999,
            unattended_calls: 9_999,
            resynthesis_calls: 9_999,
        };
        assert_eq!(
            guard_decision(&config, UsageOrigin::Automation, recent),
            GuardVerdict::Allow
        );
        assert!(!exceeds_call_ceiling(&config, u64::MAX));

        let paused = UsageGuardConfig {
            enabled: false,
            pause: PauseState::manual(PauseScope::All),
            ..UsageGuardConfig::default()
        };
        assert!(guard_decision(&paused, UsageOrigin::Chat, RecentUsage::default()).is_blocked());
    }

    #[test]
    fn the_per_call_ceiling_only_trips_above_the_limit() {
        let config = UsageGuardConfig {
            max_tokens_per_call: 1_000,
            ..UsageGuardConfig::default()
        };
        assert!(!exceeds_call_ceiling(&config, 1_000));
        assert!(exceeds_call_ceiling(&config, 1_001));

        let off = UsageGuardConfig {
            max_tokens_per_call: 0,
            ..UsageGuardConfig::default()
        };
        assert!(!exceeds_call_ceiling(&off, u64::MAX));
    }

    /// The counts here are a real turn that Gyro stopped as a runaway: a
    /// tool-using answer that re-read its own conversation on every request.
    /// Measured as billed it passes any sane ceiling; measured as work it is
    /// ten thousand tokens.
    #[test]
    fn a_conversation_read_back_on_every_request_is_not_work_the_call_did() {
        let spent = call_ceiling_tokens(Some(567_771), Some(565_389), Some(8_008));
        assert_eq!(spent, 10_390);
        assert!(!exceeds_call_ceiling(&UsageGuardConfig::default(), spent));
    }

    /// A call that keeps generating is what the ceiling is for, and it still
    /// trips with no cached input to discount.
    #[test]
    fn a_call_that_keeps_generating_still_trips_the_ceiling() {
        let config = UsageGuardConfig {
            max_tokens_per_call: 1_000,
            ..UsageGuardConfig::default()
        };
        assert!(exceeds_call_ceiling(
            &config,
            call_ceiling_tokens(Some(400), None, Some(900))
        ));
        // Cached input can exceed the reported input when a provider counts the
        // two separately. Saturating there keeps it from wrapping into a trip.
        assert_eq!(call_ceiling_tokens(Some(10), Some(4_000), Some(7)), 7);
    }

    #[test]
    fn re_synthesis_has_its_own_budget() {
        let config = UsageGuardConfig::default();
        let recent = RecentUsage {
            calls: 3,
            unattended_calls: 0,
            resynthesis_calls: 3,
        };
        let verdict = guard_decision(&config, UsageOrigin::CouncilResynthesis, recent);
        assert!(verdict.is_blocked());
        match verdict {
            GuardVerdict::Block(reason) => assert!(reason.contains("re-run 3 times")),
            GuardVerdict::Allow => unreachable!(),
        }
        // The same history leaves ordinary turns and fresh council runs alone.
        assert_eq!(
            guard_decision(&config, UsageOrigin::Chat, recent),
            GuardVerdict::Allow
        );
        assert_eq!(
            guard_decision(&config, UsageOrigin::CouncilSynthesis, recent),
            GuardVerdict::Allow
        );
    }

    #[test]
    fn recent_usage_counts_unattended_calls_apart() {
        let conn = memory_conn();
        let session_id = Uuid::new_v4();
        for origin in [
            UsageOrigin::Chat,
            UsageOrigin::Automation,
            UsageOrigin::Automation,
            UsageOrigin::CouncilSeat,
            UsageOrigin::CouncilResynthesis,
        ] {
            insert_usage_entry(
                &conn,
                &entry(session_id, origin, UsageTokens::estimated(40, 40)),
            )
            .expect("insert call");
        }

        let recent =
            recent_usage(&conn, Utc::now() - chrono::Duration::minutes(10)).expect("recent usage");
        assert_eq!(recent.calls, 5);
        assert_eq!(recent.unattended_calls, 2);
        assert_eq!(recent.resynthesis_calls, 1);

        let future =
            recent_usage(&conn, Utc::now() + chrono::Duration::minutes(10)).expect("future window");
        assert_eq!(future.calls, 0);
    }

    #[test]
    fn windows_scope_totals_by_time_and_provider() {
        let conn = memory_conn();
        let session_id = Uuid::new_v4();
        insert_usage_entry(
            &conn,
            &entry(
                session_id,
                UsageOrigin::Chat,
                UsageTokens::measured(Some(700), None, Some(300), None, None),
            ),
        )
        .expect("insert call");

        let since = Utc::now() - chrono::Duration::hours(1);
        assert_eq!(
            usage_totals_since(&conn, since)
                .expect("window totals")
                .total_tokens,
            1_000
        );
        assert_eq!(
            provider_usage_totals_since(&conn, "anthropic", since)
                .expect("provider totals")
                .total_tokens,
            1_000
        );
        assert_eq!(
            provider_usage_totals_since(&conn, "openai", since)
                .expect("other provider totals")
                .calls,
            0
        );
        let future = Utc::now() + chrono::Duration::hours(1);
        assert_eq!(
            usage_totals_since(&conn, future)
                .expect("future totals")
                .calls,
            0
        );
    }

    #[test]
    fn streaming_budget_reads_the_latest_spend_with_legacy_fallbacks() {
        let conn = memory_conn();
        let session = Uuid::new_v4();
        let since = Utc::now() - chrono::Duration::hours(1);
        let record = |count| {
            insert_usage_entry(
                &conn,
                &entry(
                    session,
                    UsageOrigin::Chat,
                    UsageTokens::measured(Some(count), None, Some(0), None, None),
                ),
            )
            .unwrap()
        };
        let corrected = record(90);
        let occupancy = record(300);
        let legacy = record(14);
        let malformed = record(6);
        let expired = record(200);
        conn.execute(
            "delete from usage_receipt_revisions where usage_id = ?1",
            [legacy.to_string()],
        )
        .unwrap();
        conn.execute(
            "update usage_receipt_revisions set tokens_json = 'bad json' where usage_id = ?1",
            [malformed.to_string()],
        )
        .unwrap();
        conn.execute(
            "update usage_ledger set occurred_at = ?1 where id = ?2",
            params![
                (since - chrono::Duration::minutes(1)).to_rfc3339(),
                expired.to_string()
            ],
        )
        .unwrap();
        crate::usage_receipts::append_revision(
            &conn,
            occupancy,
            UsageTokens::measured(Some(300), None, Some(0), None, None)
                .with_scope(UsageScope::Context),
        )
        .unwrap();

        let snapshot = std::cell::RefCell::new(None);
        let spend = || {
            provider_token_spend_since(&conn, "anthropic", since, &mut snapshot.borrow_mut())
                .unwrap()
        };
        assert_eq!(spend(), 110);
        crate::usage_receipts::append_revision(
            &conn,
            corrected,
            UsageTokens::measured(Some(37), None, Some(0), None, None),
        )
        .unwrap();
        assert_eq!(spend(), 57);
        assert_eq!(
            spend(),
            provider_usage_totals_since(&conn, "anthropic", since)
                .unwrap()
                .total_tokens
        );
        assert_eq!(
            provider_token_spend_since(&conn, "openai", since, &mut snapshot.borrow_mut()).unwrap(),
            0
        );
    }

    #[test]
    fn spend_snapshot_observes_other_connections_and_rolling_cutoff() {
        let temp = tempfile::tempdir().unwrap();
        let path = temp.path().join("ledger.sqlite");
        let writer = Connection::open(&path).unwrap();
        crate::sqlite::configure_connection(&writer).unwrap();
        ensure_usage_schema(&writer).unwrap();
        let reader = Connection::open(path).unwrap();
        let session = Uuid::new_v4();
        let record = |amount| {
            insert_usage_entry(
                &writer,
                &entry(
                    session,
                    UsageOrigin::Chat,
                    UsageTokens::measured(Some(amount), None, Some(0), None, None),
                ),
            )
            .unwrap()
        };
        let cutoff = Utc::now() - chrono::Duration::minutes(5);
        let early = record(50);
        let later = record(100);
        writer
            .execute(
                "update usage_ledger set occurred_at = ?1 where id = ?2",
                params![cutoff.to_rfc3339(), early.to_string()],
            )
            .unwrap();

        let mut previous = None;
        let spend = |since, previous: &mut _| {
            provider_token_spend_since(&reader, "anthropic", since, previous).unwrap()
        };
        let earlier = cutoff - chrono::Duration::seconds(1);
        let later_cutoff = cutoff + chrono::Duration::seconds(1);
        assert_eq!(spend(earlier, &mut previous), 150);
        assert_eq!(spend(cutoff, &mut previous), 150);
        assert_eq!(previous.as_ref().unwrap().since, earlier.to_rfc3339());
        assert_eq!(spend(later_cutoff, &mut previous), 100);
        assert_eq!(spend(cutoff, &mut previous), 150);

        record(12);
        assert_eq!(spend(cutoff, &mut previous), 162);
        crate::usage_receipts::append_revision(
            &writer,
            later,
            UsageTokens::unavailable(UsageReason::MissingUsage),
        )
        .unwrap();
        assert_eq!(spend(cutoff, &mut previous), 62);

        let writing = writer.unchecked_transaction().unwrap();
        writing
            .execute(
                "delete from usage_ledger where id = ?1",
                [early.to_string()],
            )
            .unwrap();
        assert_eq!(spend(cutoff, &mut previous), 62);
        writing.commit().unwrap();
        assert_eq!(spend(cutoff, &mut previous), 12);

        let temporary = reader.unchecked_transaction().unwrap();
        temporary.execute("delete from usage_ledger", []).unwrap();
        assert_eq!(
            provider_token_spend_since(&temporary, "anthropic", cutoff, &mut previous).unwrap(),
            0
        );
        temporary.rollback().unwrap();
        assert_eq!(spend(cutoff, &mut previous), 12);
    }

    fn window(window_id: &str, status: &str, resets_at: Option<&str>) -> ProviderRateLimitRecord {
        ProviderRateLimitRecord {
            window_id: window_id.into(),
            label: format!("{window_id} limit"),
            status: status.into(),
            used_percent: None,
            resets_at: resets_at.map(str::to_string),
            observed_at: Utc::now().to_rfc3339(),
        }
    }

    #[test]
    fn rate_limit_readings_survive_the_session_that_saw_them() {
        let conn = memory_conn();
        let now = Utc::now();
        let resets = (now + chrono::Duration::hours(3)).to_rfc3339();
        record_provider_rate_limits(
            &conn,
            "anthropic",
            &[window("five-hour", "ok", Some(&resets))],
        )
        .expect("record windows");

        let stored = provider_rate_limits(&conn, "anthropic", now).expect("read windows");
        assert_eq!(stored.len(), 1);
        assert_eq!(stored[0].window_id, "five-hour");
        assert_eq!(stored[0].status, "ok");

        // A second provider's windows are never mixed in.
        assert!(provider_rate_limits(&conn, "openai", now)
            .expect("read other provider")
            .is_empty());
    }

    #[test]
    fn a_newer_reading_replaces_the_window_it_describes() {
        let conn = memory_conn();
        let now = Utc::now();
        let resets = (now + chrono::Duration::hours(3)).to_rfc3339();
        record_provider_rate_limits(
            &conn,
            "anthropic",
            &[window("five-hour", "ok", Some(&resets))],
        )
        .expect("record first");
        record_provider_rate_limits(
            &conn,
            "anthropic",
            &[window("five-hour", "exhausted", Some(&resets))],
        )
        .expect("record second");

        let stored = provider_rate_limits(&conn, "anthropic", now).expect("read windows");
        assert_eq!(stored.len(), 1);
        assert_eq!(stored[0].status, "exhausted");
    }

    #[test]
    fn status_only_events_preserve_measurements_only_in_the_same_window() {
        let conn = memory_conn();
        let now = Utc::now();
        let reset = now + chrono::Duration::hours(3);
        let mut measured = window("five-hour", "ok", Some(&reset.to_rfc3339()));
        measured.used_percent = Some(93);
        measured.observed_at = (now - chrono::Duration::minutes(1)).to_rfc3339();
        record_provider_rate_limits(&conn, "anthropic", &[measured.clone()]).unwrap();
        // OAuth includes fractional seconds; stream resets are whole seconds.
        let stream_reset = reset.to_rfc3339_opts(chrono::SecondsFormat::Secs, true);
        record_provider_rate_limits(
            &conn,
            "anthropic",
            &[window("five-hour", "warning", Some(&stream_reset))],
        )
        .unwrap();
        let stored = provider_rate_limits(&conn, "anthropic", now).unwrap();
        assert_eq!(stored[0].used_percent, Some(93));
        assert_eq!(stored[0].observed_at, measured.observed_at);
        assert_eq!(stored[0].status, "warning");

        // A genuine new measurement still replaces the previous percentage.
        let mut updated = measured.clone();
        updated.used_percent = Some(95);
        updated.observed_at = now.to_rfc3339();
        record_provider_rate_limits(&conn, "anthropic", &[updated]).unwrap();
        assert_eq!(
            provider_rate_limits(&conn, "anthropic", now).unwrap()[0].used_percent,
            Some(95)
        );

        // A coalesced poll cannot overwrite a newer stream measurement.
        record_provider_rate_limits(&conn, "anthropic", &[measured]).unwrap();
        assert_eq!(
            provider_rate_limits(&conn, "anthropic", now).unwrap()[0].used_percent,
            Some(95)
        );

        // A new window cannot inherit the old allowance's percentage.
        let next_reset = (reset + chrono::Duration::hours(5)).to_rfc3339();
        record_provider_rate_limits(
            &conn,
            "anthropic",
            &[window("five-hour", "ok", Some(&next_reset))],
        )
        .unwrap();
        assert_eq!(
            provider_rate_limits(&conn, "anthropic", now).unwrap()[0].used_percent,
            None
        );
    }

    #[test]
    fn a_stream_reset_rounded_up_still_names_the_measured_window() {
        let conn = memory_conn();
        let now = Utc::now();
        // The account API said 13:59:59.836; the stream says 14:00:00.
        let stream_reset = (now + chrono::Duration::hours(3))
            .with_nanosecond(0)
            .unwrap();
        let api_reset = stream_reset - chrono::Duration::milliseconds(164);
        let mut measured = window("five-hour", "warning", Some(&api_reset.to_rfc3339()));
        measured.used_percent = Some(84);
        measured.observed_at = (now - chrono::Duration::minutes(1)).to_rfc3339();
        record_provider_rate_limits(&conn, "anthropic", &[measured]).unwrap();
        record_provider_rate_limits(
            &conn,
            "anthropic",
            &[window("five-hour", "ok", Some(&stream_reset.to_rfc3339()))],
        )
        .unwrap();
        let stored = provider_rate_limits(&conn, "anthropic", now).unwrap();
        assert_eq!(stored[0].used_percent, Some(84));
        // "Allowed" from the stream is not news against a measured warning.
        assert_eq!(stored[0].status, "warning");
    }

    #[test]
    fn a_window_past_its_reset_waits_for_the_next_reading() {
        let conn = memory_conn();
        let now = Utc::now();
        let expired = (now - chrono::Duration::minutes(1)).to_rfc3339();
        let live = (now + chrono::Duration::days(2)).to_rfc3339();
        record_provider_rate_limits(
            &conn,
            "anthropic",
            &[
                window("five-hour", "exhausted", Some(&expired)),
                window("weekly", "ok", Some(&live)),
            ],
        )
        .expect("record windows");

        let stored = provider_rate_limits(&conn, "anthropic", now).expect("read windows");
        let rolled = stored
            .iter()
            .find(|record| record.window_id == "five-hour")
            .expect("the plan still meters the rolled-over window");
        assert_eq!(rolled.status, "ok");
        assert_eq!(rolled.used_percent, None);
        assert!(rolled.resets_at.is_none());
        let weekly = stored
            .iter()
            .find(|record| record.window_id == "weekly")
            .expect("the live window is kept");
        assert_eq!(weekly.resets_at.as_deref(), Some(live.as_str()));
    }

    #[test]
    fn a_fresh_poll_drops_a_window_the_plan_no_longer_meters() {
        let conn = memory_conn();
        let now = Utc::now();
        let far_off = (now + chrono::Duration::days(30)).to_rfc3339();
        record_provider_rate_limits(
            &conn,
            "openai",
            &[
                window("five-hour", "ok", Some(&far_off)),
                window("weekly", "ok", Some(&far_off)),
            ],
        )
        .expect("record windows");

        // The account moved to a plan metered by the month. The old rows have
        // not expired yet, so only replacing can keep them from being replayed.
        replace_provider_rate_limits(&conn, "openai", &[window("monthly", "ok", Some(&far_off))])
            .expect("replace windows");

        let stored = provider_rate_limits(&conn, "openai", now).expect("read windows");
        assert_eq!(
            stored
                .iter()
                .map(|record| record.window_id.as_str())
                .collect::<Vec<_>>(),
            vec!["monthly"]
        );
    }

    #[test]
    fn replacing_one_provider_leaves_another_alone() {
        let conn = memory_conn();
        let now = Utc::now();
        let far_off = (now + chrono::Duration::days(30)).to_rfc3339();
        record_provider_rate_limits(
            &conn,
            "anthropic",
            &[window("weekly", "ok", Some(&far_off))],
        )
        .expect("record windows");
        replace_provider_rate_limits(&conn, "openai", &[window("monthly", "ok", Some(&far_off))])
            .expect("replace windows");
        assert_eq!(
            provider_rate_limits(&conn, "anthropic", now)
                .expect("read windows")
                .len(),
            1
        );
    }

    #[test]
    fn expiry_compares_reset_instants_across_utc_offsets() {
        let conn = memory_conn();
        let now = Utc::now();
        let offset = chrono::FixedOffset::east_opt(9 * 3600).unwrap();
        let offset_west = chrono::FixedOffset::west_opt(7 * 3600).unwrap();
        // Two hours ago, written in +09:00: as text it sorts after `now` in
        // UTC, so it used to be served as live.
        let expired = (now - chrono::Duration::hours(2))
            .with_timezone(&offset)
            .to_rfc3339();
        // Two hours ahead, written in -07:00: as text it sorts before `now`,
        // so it used to be deleted while still live.
        let live = (now + chrono::Duration::hours(2))
            .with_timezone(&offset_west)
            .to_rfc3339();
        record_provider_rate_limits(
            &conn,
            "anthropic",
            &[
                window("five-hour", "exhausted", Some(&expired)),
                window("weekly", "ok", Some(&live)),
            ],
        )
        .expect("record windows");

        let stored = provider_rate_limits(&conn, "anthropic", now).expect("read windows");
        let mut rolled = stored
            .iter()
            .map(|record| (record.window_id.as_str(), record.resets_at.is_some()))
            .collect::<Vec<_>>();
        rolled.sort();
        assert_eq!(rolled, vec![("five-hour", false), ("weekly", true)]);
    }

    #[test]
    fn a_failed_replace_leaves_the_previous_reading_whole() {
        let conn = memory_conn();
        let now = Utc::now();
        let far_off = (now + chrono::Duration::days(30)).to_rfc3339();
        record_provider_rate_limits(&conn, "openai", &[window("weekly", "ok", Some(&far_off))])
            .expect("record windows");
        // Make the delete half of the replace fail after its upsert ran.
        conn.execute_batch(
            "create trigger refuse_rate_limit_delete before delete on provider_rate_limits
             begin select raise(abort, 'refused'); end;",
        )
        .unwrap();

        assert!(replace_provider_rate_limits(
            &conn,
            "openai",
            &[window("monthly", "ok", Some(&far_off))]
        )
        .is_err());
        conn.execute_batch("drop trigger refuse_rate_limit_delete;")
            .unwrap();
        let stored = provider_rate_limits(&conn, "openai", now).expect("read windows");
        assert_eq!(
            stored
                .iter()
                .map(|record| record.window_id.as_str())
                .collect::<Vec<_>>(),
            vec!["weekly"]
        );
    }

    #[test]
    fn a_window_without_a_reset_time_is_kept() {
        let conn = memory_conn();
        let now = Utc::now();
        record_provider_rate_limits(&conn, "anthropic", &[window("five-hour", "warning", None)])
            .expect("record windows");
        assert_eq!(
            provider_rate_limits(&conn, "anthropic", now)
                .expect("read windows")
                .len(),
            1
        );
    }
}

use crate::usage::{UsageCoverage, UsageTokens};
use serde::{Deserialize, Serialize};
#[derive(Clone, Debug, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct PriceSnapshot {
    pub id: String,
    pub provider: String,
    pub model: String,
    pub effective_date: String,
    pub currency: String,
    /// Micro-units of currency per million tokens, avoiding floating-point ledger drift.
    pub input_micros_per_million: u64,
    pub cached_micros_per_million: Option<u64>,
    pub cache_write_micros_per_million: Option<u64>,
    pub output_micros_per_million: u64,
    /// What the provider billed for this call (OpenRouter `usage.cost`); only on
    /// call receipts, never on configured rate rows.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub reported_cost_micros: Option<u64>,
}
impl PriceSnapshot {
    pub fn validate(&self) -> anyhow::Result<()> {
        anyhow::ensure!(
            !self.id.trim().is_empty()
                && self.id.len() <= 160
                && !self.provider.trim().is_empty()
                && !self.model.trim().is_empty(),
            "Price snapshot needs an identity, provider and model"
        );
        let date = chrono::NaiveDate::parse_from_str(&self.effective_date, "%Y-%m-%d")?;
        anyhow::ensure!(
            date.format("%Y-%m-%d").to_string() == self.effective_date,
            "Effective date must be canonical YYYY-MM-DD"
        );
        anyhow::ensure!(
            self.currency.len() == 3 && self.currency.bytes().all(|b| b.is_ascii_uppercase()),
            "Currency must be a three-letter uppercase code"
        );
        anyhow::ensure!(
            self.reported_cost_micros.is_none(),
            "A billed cost belongs to one call, not to a price row"
        );
        Ok(())
    }
    pub fn price(&self, tokens: UsageTokens) -> Option<Cost> {
        if let Some(micros) = self.reported_cost_micros {
            return Some(Cost {
                snapshot_id: self.id.clone(),
                currency: self.currency.clone(),
                micros,
                estimated: false,
            });
        }
        let accounting = tokens.effective_accounting();
        if !matches!(
            accounting.coverage,
            UsageCoverage::Complete | UsageCoverage::Estimated
        ) || !accounting.known.input
            || !accounting.known.output
        {
            return None;
        }
        if tokens.input_tokens > 0
            && ((self.cached_micros_per_million.is_some() && !accounting.known.cache_read)
                || (self.cache_write_micros_per_million.is_some() && !accounting.known.cache_write))
        {
            return None;
        }
        // Reasoning is already a subset of output; cache reads/writes are input subsets.
        let cached = tokens.cached_input_tokens;
        let write = tokens.cache_write_tokens;
        let ordinary = tokens
            .input_tokens
            .checked_sub(cached)?
            .checked_sub(write)?;
        let cached_rate = if cached > 0 {
            self.cached_micros_per_million?
        } else {
            0
        };
        let write_rate = if write > 0 {
            self.cache_write_micros_per_million?
        } else {
            0
        };
        let amount = [
            (ordinary, self.input_micros_per_million),
            (cached, cached_rate),
            (write, write_rate),
            (tokens.output_tokens, self.output_micros_per_million),
        ]
        .into_iter()
        .try_fold(0u128, |total, (count, rate)| {
            total.checked_add(u128::from(count).checked_mul(u128::from(rate))?)
        })?;
        Some(Cost {
            snapshot_id: self.id.clone(),
            currency: self.currency.clone(),
            micros: u64::try_from(amount.div_ceil(1_000_000)).ok()?,
            estimated: true,
        })
    }
}
#[derive(Clone, Debug, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Cost {
    pub snapshot_id: String,
    pub currency: String,
    pub micros: u64,
    pub estimated: bool,
}
/// Reduce a provider id to the part a price row is keyed by.
///
/// Runtime ids carry an origin prefix (`custom:deepseek`), and a snapshot added
/// in Settings is typed by hand. `custom:DeepSeek` and `deepseek` are the same
/// account, so they have to reach the same row.
fn normalized_provider(provider: &str) -> String {
    provider
        .rsplit(':')
        .next()
        .unwrap_or(provider)
        .trim()
        .to_ascii_lowercase()
}

/// Reduce a model id to the part a price row is keyed by.
///
/// `/models/` prefixes, casing and a vendor segment that just repeats the
/// provider are noise. A vendor segment that names a different provider
/// (`openrouter` serving `anthropic/claude-...`) is not: those are different
/// prices, so it stays.
fn normalized_model(model: &str, provider: &str) -> String {
    let trimmed = model
        .trim()
        .trim_start_matches("models/")
        .to_ascii_lowercase();
    match trimmed.split_once('/') {
        Some((vendor, rest)) if vendor == provider => rest.to_string(),
        _ => trimmed,
    }
}

pub fn snapshot<'a>(
    prices: &'a [PriceSnapshot],
    provider: &str,
    model: &str,
    date: &str,
) -> Option<&'a PriceSnapshot> {
    let provider_id = normalized_provider(provider);
    let model_id = normalized_model(model, &provider_id);
    prices
        .iter()
        .filter(|p| {
            p.effective_date.as_str() <= date
                && normalized_provider(&p.provider) == provider_id
                && normalized_model(&p.model, &provider_id) == model_id
        })
        .max_by(|a, b| {
            a.effective_date
                .cmp(&b.effective_date)
                .then(a.id.cmp(&b.id))
        })
}

/// The bundled list-price table.
///
/// A metered call needs a number before anyone visits Settings, so Gyro ships
/// the published list rates for the API-billed providers it configures. These
/// are prices, not bills: `Cost::estimated` stays true, and a snapshot appended
/// later with a newer `effective_date` wins because selection takes the newest
/// rate that has already begun. Anything missing here stays unknown rather than
/// reading as free.
///
/// Rates are USD micro-units per million tokens, to match [`PriceSnapshot`].
/// `None` means the provider publishes no separate rate for that category.
const BUNDLED_PRICES: &[(&str, &str, u64, Option<u64>, Option<u64>, u64)] = &[
    // provider, model, input, cached input, cache write, output
    (
        "deepseek",
        "deepseek-flash",
        280_000,
        Some(28_000),
        None,
        420_000,
    ),
    (
        "deepseek",
        "deepseek-v4-pro",
        550_000,
        Some(55_000),
        None,
        2_190_000,
    ),
    (
        "mistral",
        "mistral-medium-latest",
        400_000,
        None,
        None,
        2_000_000,
    ),
    (
        "openrouter",
        "anthropic/claude-sonnet-5",
        3_000_000,
        Some(300_000),
        Some(3_750_000),
        15_000_000,
    ),
    (
        "openrouter",
        "anthropic/claude-opus-5",
        15_000_000,
        Some(1_500_000),
        Some(18_750_000),
        75_000_000,
    ),
    (
        "openrouter",
        "openai/gpt-6-astra",
        2_500_000,
        Some(1_250_000),
        None,
        10_000_000,
    ),
    (
        "openrouter",
        "google/gemini-3.8-flash",
        300_000,
        Some(75_000),
        None,
        2_500_000,
    ),
    (
        "openrouter",
        "x-ai/grok-4.7",
        3_000_000,
        Some(750_000),
        None,
        15_000_000,
    ),
    (
        "openrouter",
        "deepseek/deepseek-v4.1-flash",
        280_000,
        Some(28_000),
        None,
        420_000,
    ),
    (
        "openrouter",
        "moonshotai/kimi-k3.1-pro",
        600_000,
        Some(150_000),
        None,
        2_500_000,
    ),
    ("openrouter", "z-ai/glm-5.3", 600_000, None, None, 2_200_000),
    (
        "openrouter",
        "qwen/qwen3.8-max-0902",
        1_200_000,
        None,
        None,
        6_000_000,
    ),
    (
        "openrouter",
        "meta-llama/llama-3.3-70b-instruct",
        120_000,
        None,
        None,
        300_000,
    ),
];

/// First day a bundled rate covers.
///
/// Chosen as a floor, not a publication date: every bundled rate is understood
/// to apply to calls from this day until a newer snapshot replaces it, which
/// keeps old ledger rows priceable in a fresh install.
const BUNDLED_EFFECTIVE_DATE: &str = "2026-01-01";

/// Every bundled rate as an appendable snapshot.
pub fn bundled_prices() -> Vec<PriceSnapshot> {
    BUNDLED_PRICES
        .iter()
        .map(
            |&(provider, model, input, cached, write, output)| PriceSnapshot {
                id: format!("bundled:{provider}:{model}:{BUNDLED_EFFECTIVE_DATE}"),
                provider: provider.into(),
                model: model.into(),
                effective_date: BUNDLED_EFFECTIVE_DATE.into(),
                currency: "USD".into(),
                input_micros_per_million: input,
                cached_micros_per_million: cached,
                cache_write_micros_per_million: write,
                output_micros_per_million: output,
                reported_cost_micros: None,
            },
        )
        .collect()
}

/// Add any bundled snapshot this list is missing.
///
/// Idempotent by identity, so a config written before the bundled table existed
/// gains it on load while a snapshot the user already appended is left alone.
/// Returns how many rows were added.
pub fn adopt_bundled(prices: &mut Vec<PriceSnapshot>) -> usize {
    let mut added = 0;
    for snapshot in bundled_prices() {
        if prices.iter().any(|existing| existing.id == snapshot.id) {
            continue;
        }
        prices.push(snapshot);
        added += 1;
    }
    added
}

/// Money Gyro measured for a set of calls.
///
/// `priced_calls` and `unpriced_calls` travel with the amount so a partial
/// total can never be mistaken for the whole bill: a number here always says
/// how many calls it covers, and how many it does not.
#[derive(Clone, Debug, Default, Deserialize, Eq, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Spend {
    /// Currency of the snapshots that priced these calls; empty when none did.
    pub currency: String,
    /// Micro-units of `currency`, summed over `priced_calls`.
    pub micros: u64,
    /// Calls priced from a snapshot whose token coverage was complete.
    pub priced_calls: u32,
    /// Calls Gyro could not price: no snapshot, or tokens it could not cover.
    pub unpriced_calls: u32,
    /// Priced calls whose amount the provider billed rather than Gyro estimated.
    #[serde(default)]
    pub billed_calls: u32,
}

impl Spend {
    pub fn is_empty(&self) -> bool {
        self.priced_calls == 0 && self.unpriced_calls == 0
    }

    /// Fold one priced call in.
    ///
    /// A call priced in a different currency is counted as unpriced rather than
    /// added to a total it does not belong to; there is no exchange rate here.
    pub fn add(&mut self, cost: &Cost) {
        if !self.currency.is_empty() && self.currency != cost.currency {
            self.unpriced_calls += 1;
            return;
        }
        self.currency = cost.currency.clone();
        self.micros = self.micros.saturating_add(cost.micros);
        self.priced_calls += 1;
        self.billed_calls += u32::from(!cost.estimated);
    }

    pub fn add_unpriced(&mut self) {
        self.unpriced_calls += 1;
    }
}
pub fn validate_append(previous: &[PriceSnapshot], next: &[PriceSnapshot]) -> anyhow::Result<()> {
    let mut ids = std::collections::HashSet::new();
    anyhow::ensure!(next.len() <= 500, "Too many price snapshots");
    for p in next {
        p.validate()?;
        anyhow::ensure!(ids.insert(&p.id), "Duplicate snapshot identity");
    }
    for p in previous {
        anyhow::ensure!(
            next.iter().any(|n| n == p),
            "Existing price snapshots are immutable; append a new snapshot"
        );
    }
    Ok(())
}
#[cfg(test)]
mod tests {
    use super::*;
    fn p() -> PriceSnapshot {
        PriceSnapshot {
            id: "v1".into(),
            provider: "custom:a".into(),
            model: "m".into(),
            effective_date: "2026-10-12".into(),
            currency: "USD".into(),
            input_micros_per_million: 1_000_000,
            cached_micros_per_million: Some(100_000),
            cache_write_micros_per_million: Some(2_000_000),
            output_micros_per_million: 2_000_000,
            reported_cost_micros: None,
        }
    }
    #[test]
    fn a_billed_cost_wins_and_never_sits_in_a_rate_row() {
        let billed = PriceSnapshot {
            reported_cost_micros: Some(4_321),
            ..p()
        };
        let cost = billed.price(UsageTokens::default()).unwrap();
        assert_eq!((cost.micros, cost.estimated), (4_321, false));
        let mut spend = Spend::default();
        spend.add(&cost);
        assert_eq!(spend.billed_calls, 1);
        assert!(billed.validate().is_err());
    }
    #[test]
    fn subsets_are_not_double_counted() {
        let t = UsageTokens::measured(Some(100), Some(50), Some(20), Some(10), Some(120))
            .with_cache_write(Some(10));
        assert_eq!(p().price(t).unwrap().micros, 105);
    }
    #[test]
    fn incomplete_is_unknown() {
        assert!(p()
            .price(UsageTokens::unavailable(
                crate::usage::UsageReason::MissingUsage
            ))
            .is_none());
    }
    #[test]
    fn immutable() {
        let a = p();
        let mut b = a.clone();
        b.output_micros_per_million = 0;
        assert!(validate_append(&[a], &[b]).is_err());
    }
    #[test]
    fn missing_cache_categories_cannot_be_priced_as_zero() {
        let counts = UsageTokens::measured(Some(100), None, Some(10), None, Some(110));
        assert!(p().price(counts).is_none());
    }

    #[test]
    fn bundled_table_is_valid_and_unique() {
        let bundled = bundled_prices();
        assert!(validate_append(&[], &bundled).is_ok());
        assert!(bundled.len() >= 4);
        for snapshot in &bundled {
            assert_eq!(snapshot.currency, "USD");
            assert!(snapshot.effective_date.as_str() <= "2026-01-02");
        }
    }

    #[test]
    fn bundled_rates_price_a_metered_call_without_setup() {
        let prices = bundled_prices();
        let picked = snapshot(&prices, "deepseek", "deepseek-flash", "2026-11-30")
            .expect("bundled deepseek rate resolves");
        assert_eq!(picked.input_micros_per_million, 280_000);
        let tokens = UsageTokens::measured(
            Some(1_000_000),
            Some(0),
            Some(1_000_000),
            None,
            Some(2_000_000),
        );
        assert_eq!(picked.price(tokens).unwrap().micros, 700_000);
    }

    #[test]
    fn custom_origin_and_case_reach_the_same_row() {
        let prices = bundled_prices();
        for provider in ["deepseek", "custom:deepseek", "custom:DeepSeek"] {
            assert!(
                snapshot(&prices, provider, "DeepSeek-Flash", "2026-11-30").is_some(),
                "{provider}"
            );
        }
        // A vendor segment that names another vendor is a different price.
        assert!(snapshot(&prices, "openrouter", "deepseek-flash", "2026-11-30").is_none());
    }

    #[test]
    fn adopting_bundled_rates_is_idempotent() {
        let mut prices = Vec::new();
        assert_eq!(adopt_bundled(&mut prices), bundled_prices().len());
        assert_eq!(adopt_bundled(&mut prices), 0);
    }

    #[test]
    fn spend_keeps_unpriceable_calls_out_of_the_total() {
        let mut spend = Spend::default();
        spend.add(&Cost {
            snapshot_id: "v1".into(),
            currency: "USD".into(),
            micros: 40,
            estimated: true,
        });
        spend.add_unpriced();
        assert_eq!(spend.priced_calls, 1);
        assert_eq!(spend.unpriced_calls, 1);
        assert_eq!(spend.micros, 40);
        // A second currency cannot be summed into this total.
        spend.add(&Cost {
            snapshot_id: "v2".into(),
            currency: "EUR".into(),
            micros: 90,
            estimated: true,
        });
        assert_eq!(spend.micros, 40);
        assert_eq!(spend.unpriced_calls, 2);
    }
}

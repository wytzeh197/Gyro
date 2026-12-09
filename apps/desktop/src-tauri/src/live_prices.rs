//! Live OpenRouter list prices.
//!
//! The bundled table in `gyro_core::efficiency::pricing` is a release-time
//! floor. At launch Gyro reads OpenRouter's public model list (no key, nothing
//! about the user is sent) and appends a dated snapshot for every tracked
//! OpenRouter model whose rate differs from the one in effect today. Snapshots
//! stay append-only, so calls already priced keep the rate they were priced at.
//!
//! Direct keys (Mistral, MiniMax, DeepSeek) are priced from the same API's
//! per-model endpoint list, using only the endpoint the model's own company
//! serves, so the rate is that company's list price, not a reseller's.

use gyro_core::efficiency::pricing::{self, PriceSnapshot};
use gyro_core::{GyroConfig, GyroPaths};
use std::collections::BTreeSet;
use std::io::Read;
use std::time::Duration;

// Fixed public endpoint. Never accept a URL from the renderer.
const MODELS_URL: &str = "https://openrouter.ai/api/v1/models";
const MAX_BYTES: u64 = 8 * 1024 * 1024;
const PROVIDER: &str = "openrouter";
/// Same floor the bundled table uses, for a model Gyro had no rate for at all.
const FIRST_RATE_DATE: &str = "2026-01-01";
const MAX_SNAPSHOTS: usize = 500;
/// Direct model id, its OpenRouter id, and the endpoint provider that is the vendor itself.
// shortcut: `-latest` aliases are pinned by hand to the model they name today; update on new releases.
const DIRECT: &[(&str, &str, &str, &str)] = &[
    (
        "mistral",
        "mistral-medium-latest",
        "mistralai/mistral-medium-3-5",
        "Mistral",
    ),
    (
        "mistral",
        "mistral-large-latest",
        "mistralai/mistral-large-4-0",
        "Mistral",
    ),
    (
        "mistral",
        "mistral-small-latest",
        "mistralai/mistral-small-2603",
        "Mistral",
    ),
    ("minimax", "minimax-m4", "minimax/minimax-m4", "Minimax"),
    (
        "minimax",
        "minimax-m3.1-flash",
        "minimax/minimax-m3.1-flash",
        "Minimax",
    ),
    ("minimax", "minimax-m3", "minimax/minimax-m3", "Minimax"),
    // OpenRouter lists no DeepSeek-served endpoint for these today; picked up if it ever does.
    (
        "deepseek",
        "deepseek-flash",
        "deepseek/deepseek-v4.1-flash",
        "DeepSeek",
    ),
    (
        "deepseek",
        "deepseek-v4-pro",
        "deepseek/deepseek-v4-pro",
        "DeepSeek",
    ),
];

#[derive(serde::Deserialize)]
struct Models {
    data: Vec<Model>,
}

#[derive(Clone, serde::Deserialize)]
struct Model {
    id: String,
    pricing: Option<Pricing>,
}

#[derive(serde::Deserialize)]
struct EndpointsResponse {
    data: EndpointList,
}

#[derive(serde::Deserialize)]
struct EndpointList {
    endpoints: Vec<Endpoint>,
}

#[derive(serde::Deserialize)]
struct Endpoint {
    provider_name: String,
    pricing: Option<Pricing>,
}

#[derive(Clone, serde::Deserialize)]
struct Pricing {
    prompt: Option<String>,
    completion: Option<String>,
    input_cache_read: Option<String>,
    input_cache_write: Option<String>,
}

/// Fetch, append and backfill, off the launch thread. Failures only log.
pub(crate) fn start() {
    std::thread::spawn(|| {
        if let Err(error) = sync() {
            eprintln!("live price sync skipped: {error}");
        }
    });
}

fn sync() -> Result<(), String> {
    let raw = fetch(MODELS_URL)?;
    let live: Models = serde_json::from_str(&raw).map_err(|e| format!("bad models list: {e}"))?;
    let paths = GyroPaths::for_current_user().map_err(|e| e.to_string())?;
    let today = chrono::Utc::now().format("%Y-%m-%d").to_string();
    let mut tracked: BTreeSet<String> = crate::model_catalog::catalog_choice_models()
        .into_iter()
        .filter(|(provider, _, _)| provider == PROVIDER)
        .map(|(_, model, _)| model)
        .collect();
    let direct = direct_rates();
    let prices = GyroConfig::update(&paths, |config| {
        tracked.extend(
            config
                .efficiency
                .prices
                .iter()
                .filter(|p| p.provider.eq_ignore_ascii_case(PROVIDER))
                .map(|p| p.model.to_ascii_lowercase()),
        );
        tracked.extend(
            config
                .model_providers
                .iter()
                .filter(|p| p.id.rsplit(':').next() == Some(PROVIDER))
                .filter_map(|p| p.default_model_id.clone()),
        );
        let previous = config.efficiency.prices.clone();
        let mut added = append_changed(
            &mut config.efficiency.prices,
            PROVIDER,
            &live.data,
            &tracked,
            &today,
        );
        for (provider, models) in &direct {
            let ids = models.iter().map(|m| m.id.to_ascii_lowercase()).collect();
            added += append_changed(
                &mut config.efficiency.prices,
                provider,
                models,
                &ids,
                &today,
            );
        }
        pricing::validate_append(&previous, &config.efficiency.prices)?;
        if added > 0 {
            eprintln!("live price sync appended {added} rate(s)");
        }
        Ok(config.efficiency.prices.clone())
    })
    .map_err(|e| e.to_string())?;
    // Calls recorded before any rate existed for their model can be priced now.
    let store = crate::stores::open_store()?;
    store
        .backfill_call_prices(&prices)
        .map_err(|e| e.to_string())?;
    Ok(())
}

/// Each vendor's own rate, keyed by the direct provider id. A model whose list
/// fails to load or has no vendor-served endpoint is skipped, keeping its last rate.
fn direct_rates() -> Vec<(&'static str, Vec<Model>)> {
    let mut out: Vec<(&'static str, Vec<Model>)> = Vec::new();
    for &(provider, direct_id, openrouter_id, vendor) in DIRECT {
        let url = format!("https://openrouter.ai/api/v1/models/{openrouter_id}/endpoints");
        let Ok(list) = fetch(&url).and_then(|raw| {
            serde_json::from_str::<EndpointsResponse>(&raw).map_err(|e| e.to_string())
        }) else {
            continue;
        };
        let Some(pricing) = vendor_pricing(&list.data.endpoints, vendor) else {
            continue;
        };
        let model = Model {
            id: direct_id.into(),
            pricing: Some(pricing),
        };
        match out.iter_mut().find(|(p, _)| *p == provider) {
            Some((_, models)) => models.push(model),
            None => out.push((provider, vec![model])),
        }
    }
    out
}

fn vendor_pricing(endpoints: &[Endpoint], vendor: &str) -> Option<Pricing> {
    endpoints
        .iter()
        .find(|e| e.provider_name.eq_ignore_ascii_case(vendor))?
        .pricing
        .clone()
}

fn fetch(url: &str) -> Result<String, String> {
    let response = ureq::AgentBuilder::new()
        .timeout(Duration::from_secs(15))
        .redirects(0)
        .build()
        .get(url)
        .set("Accept", "application/json")
        .call()
        .map_err(|e| format!("models list unavailable: {e}"))?;
    let mut bytes = Vec::new();
    response
        .into_reader()
        .take(MAX_BYTES + 1)
        .read_to_end(&mut bytes)
        .map_err(|e| format!("models list read failed: {e}"))?;
    if bytes.len() as u64 > MAX_BYTES {
        return Err("models list exceeds size limit".into());
    }
    String::from_utf8(bytes).map_err(|_| "models list is not UTF-8".into())
}

/// USD per token as OpenRouter writes it ("0.00000028") to micros per million.
/// `None` for missing, negative (OpenRouter's "variable") or absurd rates.
fn micros_per_million(per_token: Option<&str>) -> Option<u64> {
    let value: f64 = per_token?.trim().parse().ok()?;
    let micros = (value * 1e12).round();
    // shortcut: rejects anything above $10,000 per million tokens as malformed.
    (value.is_finite() && (0.0..=1e10).contains(&micros)).then_some(micros as u64)
}

fn live_snapshot(provider: &str, model: &Model, today: &str, first: bool) -> Option<PriceSnapshot> {
    let pricing = model.pricing.as_ref()?;
    let date = if first { FIRST_RATE_DATE } else { today };
    Some(PriceSnapshot {
        id: format!("live:{provider}:{}:{today}", model.id.to_ascii_lowercase()),
        provider: provider.into(),
        model: model.id.to_ascii_lowercase(),
        effective_date: date.into(),
        currency: "USD".into(),
        input_micros_per_million: micros_per_million(pricing.prompt.as_deref())?,
        cached_micros_per_million: micros_per_million(pricing.input_cache_read.as_deref()),
        cache_write_micros_per_million: micros_per_million(pricing.input_cache_write.as_deref()),
        output_micros_per_million: micros_per_million(pricing.completion.as_deref())?,
        reported_cost_micros: None,
    })
}

fn same_rates(a: &PriceSnapshot, b: &PriceSnapshot) -> bool {
    a.currency == b.currency
        && a.input_micros_per_million == b.input_micros_per_million
        && a.cached_micros_per_million == b.cached_micros_per_million
        && a.cache_write_micros_per_million == b.cache_write_micros_per_million
        && a.output_micros_per_million == b.output_micros_per_million
}

fn append_changed(
    prices: &mut Vec<PriceSnapshot>,
    provider: &str,
    live: &[Model],
    tracked: &BTreeSet<String>,
    today: &str,
) -> usize {
    let mut added = 0;
    for model in live
        .iter()
        .filter(|m| tracked.contains(&m.id.to_ascii_lowercase()))
    {
        if prices.len() >= MAX_SNAPSHOTS {
            break;
        }
        let current = pricing::snapshot(prices, provider, &model.id, today).cloned();
        let Some(next) = live_snapshot(provider, model, today, current.is_none()) else {
            continue;
        };
        if current.as_ref().is_some_and(|c| same_rates(c, &next))
            || prices.iter().any(|p| p.id == next.id)
        {
            continue;
        }
        prices.push(next);
        added += 1;
    }
    added
}

#[cfg(test)]
mod tests {
    use super::*;

    fn model(id: &str, prompt: &str, completion: &str) -> Model {
        Model {
            id: id.into(),
            pricing: Some(Pricing {
                prompt: Some(prompt.into()),
                completion: Some(completion.into()),
                input_cache_read: None,
                input_cache_write: None,
            }),
        }
    }

    #[test]
    fn direct_rate_is_the_vendors_own_endpoint() {
        let list: EndpointsResponse = serde_json::from_value(serde_json::json!({"data": {"endpoints": [
            {"provider_name": "Venice", "pricing": {"prompt": "0.00000013", "completion": "0.0000005"}},
            {"provider_name": "Minimax", "pricing": {"prompt": "0.000000075", "completion": "0.0000003"}}
        ]}}))
        .unwrap();
        let own = vendor_pricing(&list.data.endpoints, "Minimax").unwrap();
        assert_eq!(micros_per_million(own.prompt.as_deref()), Some(75_000));
        assert!(vendor_pricing(&list.data.endpoints, "DeepSeek").is_none());
    }

    #[test]
    fn converts_openrouter_per_token_strings() {
        assert_eq!(micros_per_million(Some("0.00000028")), Some(280_000));
        assert_eq!(micros_per_million(Some("0.000015")), Some(15_000_000));
        assert_eq!(micros_per_million(Some("0")), Some(0));
        assert_eq!(micros_per_million(Some("-1")), None);
        assert_eq!(micros_per_million(Some("nope")), None);
        assert_eq!(micros_per_million(None), None);
    }

    #[test]
    fn appends_only_changed_tracked_rates_and_is_idempotent() {
        let mut prices = pricing::bundled_prices();
        let tracked: BTreeSet<String> = ["deepseek/deepseek-v4.1-flash", "new/model"]
            .into_iter()
            .map(String::from)
            .collect();
        let live = vec![
            model("deepseek/deepseek-v4.1-flash", "0.0000003", "0.00000042"),
            model("new/model", "0.000001", "0.000002"),
            model("untracked/model", "0.000001", "0.000002"),
        ];
        let before = prices.clone();
        assert_eq!(
            append_changed(&mut prices, PROVIDER, &live, &tracked, "2026-12-09"),
            2
        );
        assert_eq!(
            append_changed(&mut prices, PROVIDER, &live, &tracked, "2026-12-09"),
            0
        );
        pricing::validate_append(&before, &prices).unwrap();
        // A changed rate starts today; older calls keep the bundled rate.
        let today = pricing::snapshot(
            &prices,
            "openrouter",
            "deepseek/deepseek-v4.1-flash",
            "2026-12-09",
        )
        .unwrap();
        assert_eq!(today.input_micros_per_million, 300_000);
        let earlier = pricing::snapshot(
            &prices,
            "openrouter",
            "deepseek/deepseek-v4.1-flash",
            "2026-12-08",
        )
        .unwrap();
        assert_eq!(earlier.input_micros_per_million, 280_000);
        // A model with no prior rate gets the floor date so older calls can be backfilled.
        let first = pricing::snapshot(&prices, "openrouter", "new/model", "2026-06-01").unwrap();
        assert_eq!(first.output_micros_per_million, 2_000_000);
    }
}

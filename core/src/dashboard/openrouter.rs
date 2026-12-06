use std::sync::LazyLock;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use axum::extract::Query;
use axum::http::{HeaderMap, StatusCode};
use axum::response::Response;
use serde::{Deserialize, Serialize};
use tokio::sync::Mutex;

const MODELS_URL: &str = "https://openrouter.ai/api/v1/models";
const CACHE_TTL: Duration = Duration::from_secs(600);
const FETCH_TIMEOUT: Duration = Duration::from_secs(15);
const EFFORT_ORDER: &[&str] = &["off", "minimal", "low", "medium", "high", "xhigh", "max"];

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub(crate) struct OpenRouterReasoning {
    pub supported: bool,
    pub mandatory: bool,
    pub default_enabled: Option<bool>,
    pub supported_efforts: Vec<String>,
    pub default_effort: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
pub(crate) struct OpenRouterModel {
    pub id: String,
    pub name: String,
    pub context_length: Option<u64>,
    pub supports_images: bool,
    pub supports_tools: bool,
    pub reasoning: OpenRouterReasoning,
}

#[derive(Debug, Clone, Serialize)]
pub(crate) struct OpenRouterModelsView {
    pub models: Vec<OpenRouterModel>,
    pub fetched_at: u64,
}

#[derive(Deserialize)]
pub(crate) struct ModelsQuery {
    refresh: Option<String>,
}

#[derive(Deserialize)]
struct RawModelsResponse {
    #[serde(default)]
    data: Vec<RawModel>,
}

#[derive(Deserialize)]
struct RawModel {
    id: String,
    #[serde(default)]
    name: String,
    context_length: Option<u64>,
    #[serde(default)]
    architecture: Option<RawArchitecture>,
    #[serde(default)]
    supported_parameters: Vec<String>,
    #[serde(default)]
    reasoning: Option<RawReasoning>,
}

#[derive(Deserialize)]
struct RawArchitecture {
    #[serde(default)]
    input_modalities: Vec<String>,
}

#[derive(Deserialize)]
struct RawReasoning {
    #[serde(default)]
    mandatory: bool,
    default_enabled: Option<bool>,
    #[serde(default)]
    supported_efforts: Vec<String>,
    default_effort: Option<String>,
}

struct CachedModels {
    stored_at: Instant,
    view: OpenRouterModelsView,
}

static CACHE: LazyLock<Mutex<Option<CachedModels>>> = LazyLock::new(|| Mutex::new(None));

pub(crate) async fn models(headers: HeaderMap, Query(query): Query<ModelsQuery>) -> Response {
    if let Some(response) = super::reject(&headers, false) {
        return response;
    }
    let force_refresh = matches!(
        query.refresh.as_deref().map(str::trim),
        Some("1" | "true" | "yes")
    );
    if let Some(cached) = cached_view(!force_refresh, true).await {
        return super::json(StatusCode::OK, &cached);
    }
    match fetch_models().await {
        Ok(view) => {
            let mut guard = CACHE.lock().await;
            *guard = Some(CachedModels {
                stored_at: Instant::now(),
                view: view.clone(),
            });
            super::json(StatusCode::OK, &view)
        }
        Err(err) => {
            log::warn!("OpenRouter 모델 목록 조회 실패: {err:#}");
            if let Some(stale) = cached_view(!force_refresh, false).await {
                return super::json(StatusCode::OK, &stale);
            }
            super::error(
                StatusCode::BAD_GATEWAY,
                "OpenRouter 모델 목록을 불러오지 못했습니다.",
            )
        }
    }
}

async fn cached_view(allow_cache: bool, require_fresh: bool) -> Option<OpenRouterModelsView> {
    if !allow_cache {
        return None;
    }
    let guard = CACHE.lock().await;
    guard
        .as_ref()
        .filter(|entry| !require_fresh || entry.stored_at.elapsed() < CACHE_TTL)
        .map(|entry| entry.view.clone())
}

async fn fetch_models() -> anyhow::Result<OpenRouterModelsView> {
    let client = reqwest::Client::builder().timeout(FETCH_TIMEOUT).build()?;
    let response = client
        .get(MODELS_URL)
        .header("accept", "application/json")
        .send()
        .await?;
    let status = response.status();
    if !status.is_success() {
        anyhow::bail!("HTTP {status}");
    }
    let raw: RawModelsResponse = response.json().await?;
    let fetched_at = SystemTime::now()
        .duration_since(UNIX_EPOCH)
        .map(|duration| duration.as_millis() as u64)
        .unwrap_or(0);
    Ok(OpenRouterModelsView {
        models: parse_models(raw),
        fetched_at,
    })
}

fn parse_models(raw: RawModelsResponse) -> Vec<OpenRouterModel> {
    let mut models: Vec<OpenRouterModel> = raw
        .data
        .into_iter()
        .filter(|item| !item.id.trim().is_empty())
        .map(convert_model)
        .collect();
    models.sort_by(|a, b| a.id.cmp(&b.id));
    models.dedup_by(|a, b| a.id == b.id);
    models
}

fn convert_model(item: RawModel) -> OpenRouterModel {
    let supports_tools = item
        .supported_parameters
        .iter()
        .any(|param| param == "tools");
    let has_reasoning_param = item
        .supported_parameters
        .iter()
        .any(|param| param == "reasoning" || param == "reasoning_effort");
    let supports_images = item
        .architecture
        .as_ref()
        .is_some_and(|arch| arch.input_modalities.iter().any(|mode| mode == "image"));
    let reasoning = match item.reasoning {
        Some(raw) => OpenRouterReasoning {
            supported: true,
            mandatory: raw.mandatory,
            default_enabled: raw.default_enabled,
            supported_efforts: normalize_efforts(raw.supported_efforts),
            default_effort: raw
                .default_effort
                .and_then(|value| normalize_effort(&value)),
        },
        None => OpenRouterReasoning {
            supported: has_reasoning_param,
            mandatory: false,
            default_enabled: None,
            supported_efforts: Vec::new(),
            default_effort: None,
        },
    };
    let name = if item.name.trim().is_empty() {
        item.id.clone()
    } else {
        item.name
    };
    OpenRouterModel {
        id: item.id,
        name,
        context_length: item.context_length,
        supports_images,
        supports_tools,
        reasoning,
    }
}

fn normalize_effort(raw: &str) -> Option<String> {
    let normalized = raw.trim().to_ascii_lowercase();
    if normalized.is_empty() {
        return None;
    }
    if normalized == "none" {
        return Some("off".to_string());
    }
    Some(normalized)
}

fn normalize_efforts(raw: Vec<String>) -> Vec<String> {
    let mut normalized: Vec<String> = raw
        .into_iter()
        .filter_map(|value| normalize_effort(&value))
        .collect();
    normalized.sort_by_key(|value| {
        (
            EFFORT_ORDER
                .iter()
                .position(|known| known == value)
                .unwrap_or(EFFORT_ORDER.len()),
            value.clone(),
        )
    });
    normalized.dedup();
    normalized
}

#[cfg(test)]
mod tests {
    use super::{RawModelsResponse, normalize_efforts, parse_models};

    #[test]
    fn normalizes_efforts_in_ascending_order_and_maps_none_to_off() {
        let efforts = normalize_efforts(vec![
            "max".to_string(),
            "xhigh".to_string(),
            "high".to_string(),
            "medium".to_string(),
            "low".to_string(),
            "minimal".to_string(),
            "none".to_string(),
            "none".to_string(),
        ]);
        assert_eq!(
            efforts,
            vec!["off", "minimal", "low", "medium", "high", "xhigh", "max"]
        );
    }

    #[test]
    fn parses_openrouter_models_with_reasoning_and_modalities() {
        let raw: RawModelsResponse = serde_json::from_str(
            r#"{
              "data": [
                {
                  "id": "openai/gpt-5.4",
                  "name": "OpenAI: GPT-5.4",
                  "context_length": 400000,
                  "architecture": { "input_modalities": ["text", "image"] },
                  "supported_parameters": ["tools", "reasoning", "reasoning_effort"],
                  "reasoning": {
                    "mandatory": false,
                    "default_enabled": false,
                    "supported_efforts": ["xhigh", "high", "medium", "low", "none"],
                    "default_effort": "medium"
                  }
                },
                {
                  "id": "deepseek/deepseek-r1",
                  "name": "DeepSeek: R1",
                  "context_length": 163840,
                  "architecture": { "input_modalities": ["text"] },
                  "supported_parameters": ["reasoning"],
                  "reasoning": { "mandatory": true }
                },
                {
                  "id": "acme/plain-chat",
                  "name": "",
                  "supported_parameters": ["tools"]
                }
              ]
            }"#,
        )
        .unwrap();
        let models = parse_models(raw);
        assert_eq!(models.len(), 3);
        assert_eq!(models[0].id, "acme/plain-chat");
        assert_eq!(models[0].name, "acme/plain-chat");
        assert!(!models[0].reasoning.supported);
        assert!(models[0].supports_tools);
        assert!(!models[0].supports_images);

        assert_eq!(models[1].id, "deepseek/deepseek-r1");
        assert!(models[1].reasoning.supported);
        assert!(models[1].reasoning.mandatory);
        assert!(models[1].reasoning.supported_efforts.is_empty());

        assert_eq!(models[2].id, "openai/gpt-5.4");
        assert!(models[2].supports_images);
        assert!(models[2].supports_tools);
        assert_eq!(
            models[2].reasoning.supported_efforts,
            vec!["off", "low", "medium", "high", "xhigh"]
        );
        assert_eq!(
            models[2].reasoning.default_effort.as_deref(),
            Some("medium")
        );
        assert_eq!(models[2].reasoning.default_enabled, Some(false));
    }
}

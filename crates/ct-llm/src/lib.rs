//! Optional LLM backend for Crossthreads.
//!
//! Local-first: the index and core features never need this. It powers opt-in
//! niceties (e.g. naming theme clusters) and reuses the user's *existing* agent
//! login — Claude Code or Codex — rather than asking for a new key. See [`auth`].
//!
//! [`complete`] picks a provider (an explicit `CROSSTHREADS_LLM_PROVIDER`, else
//! whichever is available, Anthropic preferred) and walks that provider's
//! credentials in preference order until one succeeds.

pub mod auth;
pub mod secrets;
pub mod store;

pub use auth::{available_providers, resolve, Cred, Provider};

use anyhow::{bail, Context, Result};

/// A provider's resolved auth state, for the Settings UI / `llm-auth` (secret-free).
#[derive(Debug, Clone, serde::Serialize, serde::Deserialize)]
pub struct ProviderStatus {
    /// Stable id: `anthropic` | `openai`.
    pub id: String,
    /// Human label, e.g. "Anthropic (Claude)".
    pub label: String,
    /// Resolved credential methods, most-preferred first (e.g. "API key").
    pub methods: Vec<String>,
    /// Whether a BYO key is stored in the keychain for this provider.
    pub has_stored_key: bool,
}

/// Per-provider auth status plus the pinned active provider (if any). Secret-free.
pub fn status() -> (Vec<ProviderStatus>, Option<String>) {
    let providers = auth::ALL
        .into_iter()
        .map(|p| ProviderStatus {
            id: p.id().to_string(),
            label: p.label().to_string(),
            methods: auth::resolve(p)
                .iter()
                .map(|c| c.describe().to_string())
                .collect(),
            has_stored_key: store::get_key(p).is_some(),
        })
        .collect();
    let active = store::active_provider().map(|p| p.id().to_string());
    (providers, active)
}

/// Cheap defaults aimed at short labeling calls; override per provider.
const DEFAULT_ANTHROPIC_MODEL: &str = "claude-haiku-4-5";
const DEFAULT_OPENAI_MODEL: &str = "gpt-4o-mini";
const DEFAULT_GOOGLE_MODEL: &str = "gemini-2.0-flash";

/// True when at least one provider has a usable credential (for feature-gating).
pub fn available() -> bool {
    !auth::available_providers().is_empty()
}

/// Generate a short completion (~64 tokens) — for labels and names.
pub fn complete(system: &str, user: &str) -> Result<String> {
    complete_with(system, user, 64)
}

/// Generate a longer completion (~1024 tokens) — for synthesis (open loops,
/// knowledge cards, digests, …).
pub fn complete_long(system: &str, user: &str) -> Result<String> {
    complete_with(system, user, 1024)
}

/// Generate a completion of up to `max_tokens`, trying the selected provider's
/// credentials until one works; errors only when nothing is available or every
/// attempt failed.
pub fn complete_with(system: &str, user: &str, max_tokens: u32) -> Result<String> {
    let providers = provider_order();
    if providers.is_empty() {
        bail!(
            "no usable model credential. Easiest: paste an API key in Settings → Models, or set \
             ANTHROPIC_API_KEY / OPENAI_API_KEY / GEMINI_API_KEY. Reusing a login works for \
             Claude (sign into Claude Code) and via the Codex/Gemini CLIs — note an OpenAI/ChatGPT \
             *subscription* token can't call the API, so for Codex you need the `codex` CLI \
             installed or an OpenAI API key."
        );
    }
    let mut last_err = None;
    for provider in providers {
        for cred in auth::resolve(provider) {
            let attempt = match provider {
                Provider::Anthropic => anthropic_complete(&cred, system, user, max_tokens),
                Provider::OpenAi => openai_complete(&cred, system, user, max_tokens),
                Provider::Google => google_complete(&cred, system, user, max_tokens),
            };
            match attempt {
                Ok(text) => return Ok(text),
                Err(e) => {
                    last_err =
                        Some(e.context(format!("{} via {}", provider.label(), cred.describe())))
                }
            }
        }
    }
    Err(last_err.unwrap_or_else(|| anyhow::anyhow!("all providers failed")))
}

/// Provider attempt order: an explicit env override, else the keychain-pinned
/// provider first, else every available provider in default order.
fn provider_order() -> Vec<Provider> {
    if let Ok(name) = std::env::var("CROSSTHREADS_LLM_PROVIDER") {
        if let Some(p) = Provider::parse(&name) {
            return vec![p];
        }
    }
    let mut order = auth::available_providers();
    if let Some(pinned) = store::active_provider() {
        order.retain(|p| *p != pinned);
        order.insert(0, pinned);
    }
    order
}

fn env_or(key: &str, default: &str) -> String {
    std::env::var(key).unwrap_or_else(|_| default.to_string())
}

// --- Anthropic ------------------------------------------------------------

fn anthropic_complete(cred: &Cred, system: &str, user: &str, max_tokens: u32) -> Result<String> {
    if let Cred::Cli = cred {
        return claude_cli(system, user);
    }
    let base = env_or("ANTHROPIC_BASE_URL", "https://api.anthropic.com");
    let url = format!("{}/v1/messages", base.trim_end_matches('/'));
    let body = serde_json::json!({
        "model": env_or("CROSSTHREADS_ANTHROPIC_MODEL", DEFAULT_ANTHROPIC_MODEL),
        "max_tokens": max_tokens,
        "system": system,
        "messages": [{ "role": "user", "content": user }],
    });
    let mut req = ureq::post(&url).set("anthropic-version", "2023-06-01");
    req = match cred {
        Cred::ApiKey(k) => req.set("x-api-key", k),
        // OAuth tokens use Bearer + the oauth beta header.
        Cred::OAuthToken(t) => req
            .set("Authorization", &format!("Bearer {t}"))
            .set("anthropic-beta", "oauth-2025-04-20"),
        Cred::Cli => unreachable!(),
    };
    let resp = req
        .send_json(body)
        .map_err(|e| anyhow::anyhow!("request failed: {e}"))?;
    let v: serde_json::Value = resp.into_json().context("decoding response")?;
    let text = v["content"][0]["text"]
        .as_str()
        .context("no text content in response")?
        .trim()
        .to_string();
    if text.is_empty() {
        bail!("empty completion");
    }
    Ok(text)
}

/// Resolve a CLI to an absolute path when we can (so a GUI-launched daemon with
/// a stripped PATH still finds it); fall back to the bare name otherwise.
fn cli_program(name: &str) -> std::ffi::OsString {
    auth::cli_path(name)
        .map(std::ffi::OsString::from)
        .unwrap_or_else(|| name.into())
}

fn claude_cli(system: &str, user: &str) -> Result<String> {
    let mut cmd = std::process::Command::new(cli_program("claude"));
    cmd.arg("-p").arg(user);
    if !system.is_empty() {
        cmd.arg("--append-system-prompt").arg(system);
    }
    run_cli(cmd, "claude")
}

// --- OpenAI / Codex -------------------------------------------------------

fn openai_complete(cred: &Cred, system: &str, user: &str, max_tokens: u32) -> Result<String> {
    if let Cred::Cli = cred {
        return codex_cli(system, user);
    }
    let bearer = match cred {
        Cred::ApiKey(k) | Cred::OAuthToken(k) => k,
        Cred::Cli => unreachable!(),
    };
    let base = env_or("OPENAI_BASE_URL", "https://api.openai.com/v1");
    let url = format!("{}/chat/completions", base.trim_end_matches('/'));
    let body = serde_json::json!({
        "model": env_or("CROSSTHREADS_OPENAI_MODEL", DEFAULT_OPENAI_MODEL),
        "messages": [
            { "role": "system", "content": system },
            { "role": "user", "content": user },
        ],
        "max_tokens": max_tokens,
        "temperature": 0.2,
    });
    let resp = ureq::post(&url)
        .set("Authorization", &format!("Bearer {bearer}"))
        .send_json(body)
        .map_err(|e| anyhow::anyhow!("request failed: {e}"))?;
    let v: serde_json::Value = resp.into_json().context("decoding response")?;
    let text = v["choices"][0]["message"]["content"]
        .as_str()
        .context("no message content in response")?
        .trim()
        .to_string();
    if text.is_empty() {
        bail!("empty completion");
    }
    Ok(text)
}

// --- Google / Gemini ------------------------------------------------------

fn google_complete(cred: &Cred, system: &str, user: &str, max_tokens: u32) -> Result<String> {
    if let Cred::Cli = cred {
        return gemini_cli(system, user);
    }
    let key = match cred {
        Cred::ApiKey(k) | Cred::OAuthToken(k) => k,
        Cred::Cli => unreachable!(),
    };
    let base = env_or(
        "GOOGLE_BASE_URL",
        "https://generativelanguage.googleapis.com/v1beta",
    );
    let model = env_or("CROSSTHREADS_GOOGLE_MODEL", DEFAULT_GOOGLE_MODEL);
    let url = format!(
        "{}/models/{model}:generateContent?key={key}",
        base.trim_end_matches('/')
    );
    let body = serde_json::json!({
        "systemInstruction": { "parts": [{ "text": system }] },
        "contents": [{ "role": "user", "parts": [{ "text": user }] }],
        "generationConfig": { "maxOutputTokens": max_tokens, "temperature": 0.2 },
    });
    let resp = ureq::post(&url)
        .send_json(body)
        .map_err(|e| anyhow::anyhow!("request failed: {e}"))?;
    let v: serde_json::Value = resp.into_json().context("decoding response")?;
    let text = v["candidates"][0]["content"]["parts"][0]["text"]
        .as_str()
        .context("no text in response")?
        .trim()
        .to_string();
    if text.is_empty() {
        bail!("empty completion");
    }
    Ok(text)
}

fn gemini_cli(system: &str, user: &str) -> Result<String> {
    let prompt = if system.is_empty() {
        user.to_string()
    } else {
        format!("{system}\n\n{user}")
    };
    let mut cmd = std::process::Command::new(cli_program("gemini"));
    cmd.arg("-p").arg(&prompt);
    run_cli(cmd, "gemini")
}

fn codex_cli(system: &str, user: &str) -> Result<String> {
    let prompt = if system.is_empty() {
        user.to_string()
    } else {
        format!("{system}\n\n{user}")
    };
    let mut cmd = std::process::Command::new(cli_program("codex"));
    // `--skip-git-repo-check` so it runs from any cwd; output only the final
    // message so we get a clean completion rather than the agent's full log.
    cmd.arg("exec").arg("--skip-git-repo-check").arg(&prompt);
    run_cli(cmd, "codex")
}

fn run_cli(mut cmd: std::process::Command, name: &str) -> Result<String> {
    // These CLIs record every run as a session in the directory it ran from.
    // Run from a dedicated directory so the indexer can tell our own calls
    // from the user's work and leave them out (`ct_core::is_helper_project`).
    let scratch = std::env::temp_dir().join(ct_core::HELPER_PROJECT_DIR);
    if std::fs::create_dir_all(&scratch).is_ok() {
        cmd.current_dir(&scratch);
    }
    let out = cmd.output().with_context(|| format!("spawning {name}"))?;
    if !out.status.success() {
        bail!(
            "{name} failed: {}",
            String::from_utf8_lossy(&out.stderr).trim()
        );
    }
    let text = String::from_utf8_lossy(&out.stdout).trim().to_string();
    if text.is_empty() {
        bail!("{name} produced no output");
    }
    Ok(text)
}

/// Disable redirects and proxies for explicit room endpoints so a local model
/// and its credentials remain on the selected host.
fn room_request(method: &str, url: &str, timeout: u64, key: Option<&str>) -> ureq::Request {
    let req = ureq::AgentBuilder::new()
        .redirects(0)
        .try_proxy_from_env(false)
        .timeout(std::time::Duration::from_secs(timeout))
        .build()
        .request(method, url);
    match key {
        Some(token) => req.set("Authorization", &format!("Bearer {token}")),
        None => req,
    }
}

fn room_json(response: ureq::Response, limit: u64) -> Result<serde_json::Value> {
    use std::io::Read;
    if !(200..300).contains(&response.status()) {
        bail!("The provider redirected the request. Check the base URL.");
    }
    let mut data = Vec::new();
    response
        .into_reader()
        .take(limit + 1)
        .read_to_end(&mut data)?;
    if data.len() as u64 > limit {
        bail!("Provider response exceeded the size limit.");
    }
    serde_json::from_slice(&data).context("Invalid provider response")
}

/// A single text reply from the selected model. No tool or filesystem access.
pub fn room_completion(
    base: &str,
    model: &str,
    key: Option<&str>,
    messages: Vec<serde_json::Value>,
) -> Result<String> {
    let req = room_request("POST", &format!("{base}/chat/completions"), 55, key);
    let body = serde_json::json!({
        "model": model,
        "messages": messages,
        "stream": false,
        "max_tokens": 1024,
    });
    let response = req.send_json(body).map_err(|err| match err {
        ureq::Error::Status(code, _) => anyhow::anyhow!(
            "Provider returned HTTP {code}. Check the model, API key and account limits."
        ),
        ureq::Error::Transport(_) => anyhow::anyhow!(
            "Could not reach the provider. Check the endpoint or local model server and try again."
        ),
    })?;
    let json = room_json(response, 512 * 1024)?;
    let text = json["choices"][0]["message"]["content"]
        .as_str().map(str::trim).filter(|s| !s.is_empty())
        .context("The provider returned no text. Check that the selected model supports chat completions.")?;
    if text.len() > 32 * 1024 {
        bail!("Provider reply exceeded the room message limit.");
    }
    Ok(text.to_owned())
}

/// Fetch a bounded, non-redirecting OpenAI-compatible model catalog.
pub fn room_model_ids(base: &str, key: Option<&str>) -> Result<Vec<String>> {
    let req = room_request("GET", &format!("{base}/models"), 12, key);
    let res = req.call().map_err(|_| {
        anyhow::anyhow!(
            "Could not load the catalog. Check the endpoint or enter the model ID manually."
        )
    })?;
    let json = room_json(res, 4 * 1024 * 1024)?;
    let models = json["data"]
        .as_array()
        .context("The server did not return a model catalog.")?;
    Ok(models
        .iter()
        .filter_map(|m| m["id"].as_str())
        .take(5000)
        .map(str::to_owned)
        .collect())
}

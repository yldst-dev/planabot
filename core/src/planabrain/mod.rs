use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::process::Command as ProcessCommand;
use std::process::Stdio;
use std::sync::LazyLock;
use std::time::Duration;

use anyhow::{Context, Result, anyhow};
use serde::{Deserialize, Serialize};
use tokio::io::AsyncWriteExt;

use crate::persist::TempFile;

pub(crate) mod server;
use tokio::process::Command as TokioCommand;

const IMAGE_SUBDIR: &str = ".planabot/planabrain_images";
const MAX_ENV_VALUE_BYTES: usize = 32 * 1024;

#[derive(Debug, Deserialize)]
struct LocalMemoryResetOutput {
    removed: bool,
}

#[derive(Debug, Deserialize)]
pub(crate) struct MemoryItem {
    pub id: i64,
    pub content: String,
}

#[derive(Debug, Deserialize)]
struct MemoryListOutput {
    memories: Vec<MemoryItem>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct MemoryScopeRequest<'a> {
    user_id: &'a str,
    chat_scope: &'a str,
    #[serde(skip_serializing_if = "Option::is_none")]
    memory_id: Option<i64>,
}

#[derive(Debug, Deserialize)]
pub(crate) struct TodoListOutput {
    pub items: Vec<serde_json::Value>,
    pub markdown: String,
    pub context: String,
}

#[derive(Debug, Deserialize)]
pub(crate) struct TodoInterpretOutput {
    pub handled: bool,
    #[serde(default)]
    pub action: String,
    pub message: String,
}

#[derive(Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct ScheduleInterpretOutput {
    pub handled: bool,
    pub action: String,
    pub kind: Option<String>,
    pub title: Option<String>,
    pub due_at_ms: Option<i64>,
    pub duration_ms: Option<i64>,
    pub target: Option<String>,
    pub error: Option<String>,
}

#[derive(Debug, Clone)]
pub(crate) struct ImageInput {
    pub path: PathBuf,
    pub mime_type: String,
}

#[derive(Debug, Default)]
pub(crate) struct TurnImageInput {
    pub inputs: Vec<ImageInput>,
    pub notice: Option<String>,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Deserialize)]
#[serde(rename_all = "snake_case")]
pub(crate) enum PlanabrainErrorKind {
    CreditExhausted,
    AuthFailed,
    RateLimited,
    ProviderUnavailable,
    NetworkTimeout,
    InvalidRequest,
    EmptyOrFiltered,
    #[serde(other)]
    Unknown,
}

#[derive(Debug, Clone, Deserialize)]
pub(crate) struct PlanabrainError {
    pub kind: PlanabrainErrorKind,
    #[serde(default)]
    pub provider: Option<String>,
    #[serde(default)]
    pub status: Option<u16>,
    #[serde(default)]
    pub message: String,
    #[serde(default)]
    pub retryable: bool,
}

impl std::fmt::Display for PlanabrainError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "planabrain 오류[{:?}]", self.kind)?;
        if let Some(provider) = self.provider.as_deref() {
            write!(f, " provider={provider}")?;
        }
        if let Some(status) = self.status {
            write!(f, " status={status}")?;
        }
        write!(f, " retryable={}: {}", self.retryable, self.message)
    }
}

impl std::error::Error for PlanabrainError {}

const PLANABRAIN_ERROR_JSON_PREFIX: &str = "PLANABRAIN_ERROR_JSON:";
const COMMAND_TIMEOUT: Duration = Duration::from_secs(60);
const ASK_TIMEOUT: Duration = Duration::from_secs(200);
const MEMORY_WRITE_TIMEOUT: Duration = Duration::from_secs(120);
const MAX_RECENT_TURNS: usize = 40;

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct TurnPrepareInput {
    pub request_id: String,
    pub deadline_ms: i64,
    pub user_id: String,
    pub chat_scope: String,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub conversation_id: Option<String>,
    pub question: String,
    pub memory_query_text: String,
    pub now_ms: i64,
    pub memory_enabled: bool,
    #[serde(skip_serializing_if = "Option::is_none")]
    pub token_budget: Option<u32>,
    #[serde(skip_serializing_if = "std::ops::Not::not")]
    pub has_image: bool,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct AskContext<'a> {
    pub user_id: &'a str,
    pub chat_scope: &'a str,
    pub conversation_id: &'a str,
    pub request_id: &'a str,
    pub deadline_ms: i64,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct AskRequest<'a> {
    #[serde(flatten)]
    context: &'a AskContext<'a>,
    question: &'a str,
    current_turn_text: &'a str,
    #[serde(skip_serializing_if = "Option::is_none")]
    memory_context: Option<&'a str>,
    #[serde(skip_serializing_if = "Vec::is_empty")]
    images: Vec<AskImage>,
    #[serde(skip_serializing_if = "Option::is_none")]
    image_notice: Option<&'a str>,
    #[serde(skip_serializing_if = "<[serde_json::Value]>::is_empty")]
    recent_turns: &'a [serde_json::Value],
    #[serde(skip_serializing_if = "Option::is_none")]
    signals: Option<&'a serde_json::Value>,
}

#[derive(Debug, Clone, Deserialize, Serialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct AskTranscript {
    #[serde(default)]
    pub wire_messages: Vec<serde_json::Value>,
    #[serde(default)]
    pub epoch: u32,
}

#[derive(Debug)]
pub(crate) struct AskOutcome {
    pub answer: String,
    pub transcript: Option<AskTranscript>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct AskImage {
    path: String,
    mime_type: String,
}

#[derive(Debug, Deserialize)]
struct AskResponse {
    answer: String,
    #[serde(default)]
    transcript: Option<AskTranscript>,
}

#[derive(Debug, Serialize)]
#[serde(rename_all = "camelCase")]
struct ExchangeRequest<'a> {
    request_id: &'a str,
    user_id: &'a str,
    chat_scope: &'a str,
    #[serde(skip_serializing_if = "Option::is_none")]
    conversation_id: Option<&'a str>,
    user_text: &'a str,
    assistant_text: &'a str,
    #[serde(skip_serializing_if = "Option::is_none")]
    wire_messages: Option<&'a [serde_json::Value]>,
    #[serde(skip_serializing_if = "Option::is_none")]
    epoch: Option<u32>,
    turn_started_at: i64,
}

#[derive(Debug, Deserialize)]
struct ExchangeResponse {
    ok: bool,
}

#[derive(Debug, Deserialize)]
struct CliExchangeOutput {
    result: CliExchangeResult,
}

#[derive(Debug, Deserialize)]
struct CliExchangeResult {
    writer: String,
}

pub(crate) struct MemoryWrite {
    command: ProcessCommand,
    temp_files: Vec<TempFile>,
}

impl MemoryWrite {
    pub(crate) async fn run(self) -> Result<()> {
        let MemoryWrite {
            command,
            temp_files,
        } = self;
        let result =
            run_planabrain_output(command, None, MEMORY_WRITE_TIMEOUT, "memory-write").await;
        drop(temp_files);
        success_stdout(result?, "memory-write").map(drop)
    }
}

#[derive(Debug, Default, Deserialize)]
#[serde(rename_all = "camelCase")]
pub(crate) struct TurnPrepareOutput {
    #[serde(default)]
    pub todo: Option<TodoInterpretOutput>,
    #[serde(default)]
    pub schedule: Option<ScheduleInterpretOutput>,
    #[serde(default)]
    pub todo_list: Option<TodoListOutput>,
    #[serde(default)]
    pub memory_context: Option<String>,
    #[serde(default)]
    pub recent_turns: Vec<serde_json::Value>,
    #[serde(default)]
    pub signals: Option<serde_json::Value>,
    #[serde(default)]
    pub errors: HashMap<String, String>,
}

pub(crate) async fn prepare_turn(input: &TurnPrepareInput) -> Result<TurnPrepareOutput> {
    if !is_planabrain_enabled() {
        return Err(anyhow!("planabrain 비활성화"));
    }
    if let Some(output) =
        server::post_json::<_, TurnPrepareOutput>("/v1/turn-prepare", input, COMMAND_TIMEOUT)
            .await?
    {
        return Ok(output);
    }
    let root = find_planabrain_root().context("planabrain 디렉터리를 찾지 못했습니다")?;
    let mut command = build_planabrain_command(&root)?;
    command.current_dir(&root).arg("turn-prepare");
    apply_dotenv_path(&mut command, &root);
    let payload = serde_json::to_vec(input).context("turn-prepare 입력 직렬화 실패")?;
    let output =
        run_planabrain_output(command, Some(payload), COMMAND_TIMEOUT, "turn-prepare").await?;
    let stdout = success_stdout(output, "turn-prepare")?;
    serde_json::from_str(stdout.trim()).context("turn-prepare 결과 파싱 실패")
}

pub(crate) async fn run_planabrain_output(
    command: ProcessCommand,
    stdin_payload: Option<Vec<u8>>,
    timeout: Duration,
    label: &str,
) -> Result<std::process::Output> {
    let mut command = TokioCommand::from(command);
    command
        .kill_on_drop(true)
        .stdin(if stdin_payload.is_some() {
            Stdio::piped()
        } else {
            Stdio::null()
        })
        .stdout(Stdio::piped())
        .stderr(Stdio::piped());
    let run = async {
        let mut child = command
            .spawn()
            .with_context(|| format!("planabrain {label} 실행 실패"))?;
        if let Some((payload, mut stdin)) = stdin_payload.zip(child.stdin.take()) {
            stdin
                .write_all(&payload)
                .await
                .with_context(|| format!("planabrain {label} 입력 전달 실패"))?;
            let _ = stdin.shutdown().await;
        }
        child
            .wait_with_output()
            .await
            .with_context(|| format!("planabrain {label} 실행 실패"))
    };
    match tokio::time::timeout(timeout, run).await {
        Ok(result) => result,
        Err(_) => Err(anyhow!(
            "planabrain {label} 시간 초과 ({}초)",
            timeout.as_secs()
        )),
    }
}

fn success_stdout(output: std::process::Output, label: &str) -> Result<String> {
    if !output.status.success() {
        let stderr = String::from_utf8_lossy(&output.stderr);
        if let Some(mut structured) = parse_planabrain_error(&stderr) {
            if structured.message.trim().is_empty() {
                structured.message = stderr_without_error_json(&stderr);
            }
            return Err(anyhow::Error::new(structured));
        }
        return Err(anyhow!("planabrain {label} 오류: {}", stderr.trim()));
    }
    Ok(String::from_utf8_lossy(&output.stdout).to_string())
}

pub(crate) fn apply_dotenv_path(command: &mut ProcessCommand, root: &Path) {
    let repo_root = root.parent().unwrap_or(root);
    let dotenv_path = repo_root.join(".env");
    if dotenv_path.exists() {
        command.env("DOTENV_CONFIG_PATH", dotenv_path);
    }
}

fn parse_planabrain_error(stderr: &str) -> Option<PlanabrainError> {
    let json = stderr
        .lines()
        .rev()
        .find_map(|line| line.trim().strip_prefix(PLANABRAIN_ERROR_JSON_PREFIX))?;
    serde_json::from_str::<PlanabrainError>(json.trim()).ok()
}

fn stderr_without_error_json(stderr: &str) -> String {
    stderr
        .lines()
        .filter(|line| !line.trim().starts_with(PLANABRAIN_ERROR_JSON_PREFIX))
        .collect::<Vec<_>>()
        .join("\n")
        .trim()
        .to_string()
}

pub(crate) fn extract_plana_question(text: &str) -> Option<String> {
    let trimmed = text.trim_start();
    let prefixes = ["프라나야"];

    for prefix in prefixes {
        if let Some(rest) = trimmed.strip_prefix(prefix) {
            let question = rest
                .trim_start_matches(|c: char| {
                    matches!(
                        c,
                        ',' | '.' | '!' | '~' | '…' | '～' | '，' | '！' | ':' | '-' | '—'
                    )
                })
                .trim_start_matches(|c: char| c.is_whitespace() || matches!(c, ',' | '，'));
            let question = match question.strip_prefix([':', '-', '—']) {
                Some(after) if after.is_empty() || after.starts_with(char::is_whitespace) => after,
                _ => question,
            };
            return Some(question.trim().to_string());
        }
    }

    None
}

pub(crate) async fn run_planabrain_ask(
    question: &str,
    current_turn_text: &str,
    memory_context: Option<&str>,
    context: &AskContext<'_>,
    images: &TurnImageInput,
    recent_turns: &[serde_json::Value],
    signals: Option<&serde_json::Value>,
) -> Result<AskOutcome> {
    if !is_planabrain_enabled() {
        return Err(anyhow!("planabrain 비활성화"));
    }

    let recent_turns = &recent_turns[recent_turns.len().saturating_sub(MAX_RECENT_TURNS)..];
    let _image_cleanup = ImageCleanup(
        images
            .inputs
            .iter()
            .map(|image| image.path.clone())
            .collect(),
    );
    let request = AskRequest {
        context,
        question,
        current_turn_text,
        memory_context,
        images: ask_images(&images.inputs),
        image_notice: images.notice.as_deref(),
        recent_turns,
        signals,
    };
    let served = server::post_json::<_, AskResponse>("/v1/ask", &request, ASK_TIMEOUT).await;
    match served {
        Ok(Some(response)) => {
            return Ok(AskOutcome {
                answer: response.answer,
                transcript: response.transcript,
            });
        }
        Ok(None) => {}
        Err(err) => return Err(err),
    }

    let mut prepared = prepare_planabrain_ask(
        question,
        current_turn_text,
        memory_context,
        context,
        images,
        recent_turns,
        signals,
    )?;
    let command = prepared
        .command
        .take()
        .context("planabrain 실행 명령이 없습니다")?;
    let output = run_planabrain_output(command, None, ASK_TIMEOUT, "ask").await?;
    let response: AskResponse = serde_json::from_str(success_stdout(output, "ask")?.trim())
        .context("planabrain CLI 답변 결과 파싱 실패")?;
    Ok(AskOutcome {
        answer: response.answer,
        transcript: response.transcript,
    })
}

fn ask_images(inputs: &[ImageInput]) -> Vec<AskImage> {
    inputs
        .iter()
        .map(|image| AskImage {
            path: absolute_path(&image.path).to_string_lossy().into_owned(),
            mime_type: image.mime_type.clone(),
        })
        .collect()
}

fn absolute_path(path: &Path) -> PathBuf {
    if path.is_absolute() {
        path.to_path_buf()
    } else {
        std::env::current_dir()
            .map(|cwd| cwd.join(path))
            .unwrap_or_else(|_| path.to_path_buf())
    }
}

#[allow(clippy::too_many_arguments)]
pub(crate) async fn remember_planabrain_exchange(
    current_turn_text: &str,
    answer: &str,
    user_id: &str,
    chat_id: i64,
    conversation_scope_id: Option<&str>,
    transcript: Option<&AskTranscript>,
    request_id: &str,
    turn_started_at: i64,
) -> Result<Option<MemoryWrite>> {
    if !is_local_memory_enabled() {
        return Ok(None);
    }

    let chat_scope = format!("chat_{chat_id}");
    let request = ExchangeRequest {
        request_id,
        user_id,
        chat_scope: &chat_scope,
        conversation_id: conversation_scope_id,
        user_text: current_turn_text,
        assistant_text: answer,
        wire_messages: transcript
            .map(|value| value.wire_messages.as_slice())
            .filter(|messages| !messages.is_empty()),
        epoch: transcript.map(|value| value.epoch),
        turn_started_at,
    };
    if let Some(response) =
        server::post_json::<_, ExchangeResponse>("/v1/memory-exchange", &request, COMMAND_TIMEOUT)
            .await?
    {
        if response.ok {
            return Ok(None);
        }
        return Err(anyhow!("planabrain 서버가 메모리 교환을 거부했습니다"));
    }

    let root = find_planabrain_root().context("planabrain 디렉터리를 찾지 못했습니다")?;
    let step_command = |step: &str| {
        build_memory_exchange_command(
            &root,
            current_turn_text,
            answer,
            user_id,
            &chat_scope,
            conversation_scope_id,
            step,
            turn_started_at,
        )
    };
    let (mut command, mut temp_files) = step_command("record")?;
    command
        .env("PLANABRAIN_REQUEST_ID", request_id)
        .env_remove("PLANABRAIN_TRANSCRIPT_JSON")
        .env_remove("PLANABRAIN_TRANSCRIPT_JSON_FILE");
    if let Some(transcript) = transcript {
        temp_files.extend(env_or_file(
            &mut command,
            "PLANABRAIN_TRANSCRIPT_JSON",
            &serde_json::to_string(transcript)?,
        )?);
    }
    let result = run_planabrain_output(command, None, COMMAND_TIMEOUT, "memory-exchange").await;
    drop(temp_files);
    let stdout = success_stdout(result?, "memory-exchange")?;
    if !memory_writer_queued(&stdout) {
        return Ok(None);
    }
    let (command, temp_files) = step_command("write")?;
    Ok(Some(MemoryWrite {
        command,
        temp_files,
    }))
}

fn memory_writer_queued(stdout: &str) -> bool {
    serde_json::from_str::<CliExchangeOutput>(stdout.trim())
        .is_ok_and(|output| output.result.writer == "queued")
}

pub(crate) async fn reset_user_memory(user_id: &str) -> Result<bool> {
    if !is_planabrain_enabled() {
        return Err(anyhow!("planabrain 비활성화"));
    }
    let request = serde_json::json!({ "userId": user_id });
    if let Some(output) = server::post_json::<_, LocalMemoryResetOutput>(
        "/v1/memory-reset",
        &request,
        COMMAND_TIMEOUT,
    )
    .await?
    {
        return Ok(output.removed);
    }
    let root = find_planabrain_root().context("planabrain 디렉터리를 찾지 못했습니다")?;
    Ok(run_planabrain_memory_reset_user(&root, user_id)
        .await?
        .removed)
}

pub(crate) async fn list_memories(user_id: &str, chat_id: i64) -> Result<Vec<MemoryItem>> {
    let chat_scope = format!("chat_{chat_id}");
    let request = MemoryScopeRequest {
        user_id,
        chat_scope: &chat_scope,
        memory_id: None,
    };
    if let Some(output) =
        server::post_json::<_, MemoryListOutput>("/v1/memory-list", &request, COMMAND_TIMEOUT)
            .await?
    {
        return Ok(output.memories);
    }
    let stdout = run_memory_cli(&["memory-list", user_id, &chat_scope]).await?;
    let output: MemoryListOutput =
        serde_json::from_str(stdout.trim()).context("memory-list 결과 파싱 실패")?;
    Ok(output.memories)
}

pub(crate) async fn forget_memory(user_id: &str, chat_id: i64, memory_id: i64) -> Result<bool> {
    let chat_scope = format!("chat_{chat_id}");
    let request = MemoryScopeRequest {
        user_id,
        chat_scope: &chat_scope,
        memory_id: Some(memory_id),
    };
    if let Some(output) = server::post_json::<_, LocalMemoryResetOutput>(
        "/v1/memory-forget",
        &request,
        COMMAND_TIMEOUT,
    )
    .await?
    {
        return Ok(output.removed);
    }
    let memory_id = memory_id.to_string();
    let stdout = run_memory_cli(&["memory-forget", user_id, &chat_scope, &memory_id]).await?;
    let output: LocalMemoryResetOutput =
        serde_json::from_str(stdout.trim()).context("memory-forget 결과 파싱 실패")?;
    Ok(output.removed)
}

async fn run_memory_cli(args: &[&str]) -> Result<String> {
    if !is_planabrain_enabled() {
        return Err(anyhow!("planabrain 비활성화"));
    }
    let root = find_planabrain_root().context("planabrain 디렉터리를 찾지 못했습니다")?;
    let mut command = build_planabrain_command(&root)?;
    command.current_dir(&root).args(args);
    apply_dotenv_path(&mut command, &root);
    let label = args.first().copied().unwrap_or("memory");
    let output = run_planabrain_output(command, None, COMMAND_TIMEOUT, label).await?;
    success_stdout(output, label)
}

pub(crate) async fn interpret_schedule_request(text: &str) -> Result<ScheduleInterpretOutput> {
    const MAX_CLI_TEXT_CHARS: usize = 2000;
    if !is_planabrain_enabled() {
        return Err(anyhow!("planabrain 비활성화"));
    }
    let request = serde_json::json!({ "text": text, "nowMs": crate::schedule::now_ms() });
    if let Some(output) = server::post_json::<_, ScheduleInterpretOutput>(
        "/v1/schedule-interpret",
        &request,
        COMMAND_TIMEOUT,
    )
    .await?
    {
        return Ok(output);
    }

    let root = find_planabrain_root().context("planabrain 디렉터리를 찾지 못했습니다")?;
    let mut command = build_planabrain_command(&root)?;
    command
        .current_dir(&root)
        .arg("schedule-interpret")
        .env("PLANABRAIN_NOW_MS", crate::schedule::now_ms().to_string());
    apply_dotenv_path(&mut command, &root);

    let mut text_file = None;
    if text.chars().count() > MAX_CLI_TEXT_CHARS {
        let file = TempFile::create("planabrain_schedule_text", text.as_bytes())
            .context("planabrain 텍스트 파일 저장 실패")?;
        command.env("PLANABRAIN_SCHEDULE_TEXT_FILE", file.path());
        text_file = Some(file);
    } else {
        command.arg(text);
    }

    let result = run_planabrain_output(command, None, COMMAND_TIMEOUT, "schedule-interpret").await;
    drop(text_file);
    let stdout = success_stdout(result?, "schedule-interpret")?;
    serde_json::from_str(stdout.trim()).context("schedule-interpret 결과 파싱 실패")
}

pub(crate) async fn list_user_todos(user_id: &str) -> Result<TodoListOutput> {
    if !is_planabrain_enabled() {
        return Err(anyhow!("planabrain 비활성화"));
    }
    let request = serde_json::json!({ "userId": user_id });
    if let Some(output) =
        server::post_json::<_, TodoListOutput>("/v1/todo-list", &request, COMMAND_TIMEOUT).await?
    {
        return Ok(output);
    }

    let root = find_planabrain_root().context("planabrain 디렉터리를 찾지 못했습니다")?;
    let stdout = run_planabrain_simple_command(&root, &["todo-list", user_id]).await?;
    serde_json::from_str(stdout.trim()).context("todo-list 결과 파싱 실패")
}

pub(crate) fn is_planabrain_allowed(chat_id: i64, user_id: Option<i64>, is_private: bool) -> bool {
    is_planabrain_enabled()
        && is_allowed_by_lists(
            chat_id,
            user_id,
            is_private,
            &ALLOWED_CHAT_IDS,
            ALLOWED_USER_IDS.as_ref(),
        )
}

fn is_allowed_by_lists(
    chat_id: i64,
    user_id: Option<i64>,
    is_private: bool,
    allowed_chats: &HashSet<i64>,
    allowed_users: Option<&HashSet<i64>>,
) -> bool {
    if allowed_chats.contains(&chat_id) {
        return true;
    }
    if !is_private {
        return false;
    }
    let Some(allowed_users) = allowed_users else {
        return false;
    };
    allowed_users.is_empty() || user_id.is_some_and(|id| allowed_users.contains(&id))
}

pub(crate) fn id_list_tokens(raw: &str) -> impl Iterator<Item = &str> {
    raw.split(|ch: char| ch == ',' || ch == ';' || ch.is_whitespace())
        .filter(|token| !token.is_empty())
}

pub(crate) fn parse_id_list(raw: &str) -> HashSet<i64> {
    id_list_tokens(raw)
        .filter_map(|token| token.parse().ok())
        .collect()
}

pub(crate) fn truncate_message(text: &str, limit: usize) -> String {
    if text.chars().count() <= limit {
        return text.to_string();
    }
    if limit == 0 {
        return String::new();
    }

    if let Some(source_start) = source_suffix_start(text) {
        let source = text[source_start..].trim();
        let separator = "…\n\n";
        let source_len = source.chars().count();
        let separator_len = separator.chars().count();
        if source_len + separator_len < limit {
            let body_limit = limit - source_len - separator_len;
            let body = take_chars(text[..source_start].trim_end(), body_limit);
            return format!("{body}{separator}{source}");
        }
    }

    let mut out = take_chars(text, limit.saturating_sub(1));
    out.push('…');
    out
}

pub(crate) fn find_planabrain_root() -> Option<PathBuf> {
    let cwd = std::env::current_dir().ok()?;
    let candidates = [cwd.join("planabrain"), cwd.join("..").join("planabrain")];
    candidates
        .into_iter()
        .find(|candidate| candidate.join("package.json").exists())
}

fn data_dir_inputs() -> (Option<String>, PathBuf) {
    (
        std::env::var("PLANABRAIN_DATA_DIR").ok(),
        std::env::current_dir().unwrap_or_else(|_| PathBuf::from(".")),
    )
}

fn planabrain_data_root(planabrain_root: &Path) -> PathBuf {
    let (explicit, cwd) = data_dir_inputs();
    data_root_from(explicit.as_deref(), &cwd, planabrain_root)
}

pub(crate) fn planabrain_image_dir() -> Option<PathBuf> {
    let root = find_planabrain_root()?;
    let (explicit, cwd) = data_dir_inputs();
    Some(image_dir_from(explicit.as_deref(), &cwd, &root))
}

fn image_dir_from(explicit: Option<&str>, cwd: &Path, planabrain_root: &Path) -> PathBuf {
    data_root_from(explicit, cwd, planabrain_root).join(IMAGE_SUBDIR)
}

fn data_root_from(explicit: Option<&str>, cwd: &Path, planabrain_root: &Path) -> PathBuf {
    match explicit.map(str::trim).filter(|value| !value.is_empty()) {
        Some(value) => resolve_relative(cwd, value),
        None => planabrain_root
            .parent()
            .map(Path::to_path_buf)
            .unwrap_or_else(|| planabrain_root.to_path_buf()),
    }
}

fn resolve_relative(base: &Path, raw: &str) -> PathBuf {
    let path = PathBuf::from(raw);
    if path.is_absolute() {
        path
    } else {
        base.join(path)
    }
}

static PLANABRAIN_ENABLED: LazyLock<bool> = LazyLock::new(|| is_flag_on("PLANABRAIN_ENABLED"));

fn is_flag_on(key: &str) -> bool {
    let raw = std::env::var(key).unwrap_or_default();
    !matches!(
        raw.trim().to_ascii_lowercase().as_str(),
        "0" | "false" | "off" | "no"
    )
}

pub(crate) fn is_planabrain_enabled() -> bool {
    *PLANABRAIN_ENABLED
}

static ALLOWED_CHAT_IDS: LazyLock<HashSet<i64>> = LazyLock::new(|| {
    parse_id_list(&std::env::var("PLANABRAIN_ALLOWED_CHAT_IDS").unwrap_or_default())
});

static ALLOWED_USER_IDS: LazyLock<Option<HashSet<i64>>> = LazyLock::new(|| {
    let raw = std::env::var("PLANABRAIN_ALLOWED_USER_IDS").unwrap_or_default();
    let ids = parse_id_list(&raw);
    if ids.is_empty() && !raw.trim().is_empty() {
        log::error!("PLANABRAIN_ALLOWED_USER_IDS 값을 읽지 못해 개인 채팅의 AI 사용을 막습니다.");
        return None;
    }
    Some(ids)
});

struct ImageCleanup(Vec<PathBuf>);

impl Drop for ImageCleanup {
    fn drop(&mut self) {
        for path in &self.0 {
            let _ = std::fs::remove_file(path);
        }
    }
}

struct PreparedPlanabrainAsk {
    command: Option<ProcessCommand>,
    _question_file: Option<TempFile>,
    _recent_turns_file: Option<TempFile>,
    _env_files: Vec<TempFile>,
}

fn env_or_file(command: &mut ProcessCommand, key: &str, value: &str) -> Result<Option<TempFile>> {
    if value.len() <= MAX_ENV_VALUE_BYTES {
        command.env(key, value);
        return Ok(None);
    }
    let file = TempFile::create(&key.to_ascii_lowercase(), value.as_bytes())
        .with_context(|| format!("{key} 파일 저장 실패"))?;
    command
        .env(format!("{key}_FILE"), file.path())
        .env_remove(key);
    Ok(Some(file))
}

fn prepare_planabrain_ask(
    question: &str,
    current_turn_text: &str,
    memory_context: Option<&str>,
    context: &AskContext<'_>,
    images: &TurnImageInput,
    recent_turns: &[serde_json::Value],
    signals: Option<&serde_json::Value>,
) -> Result<PreparedPlanabrainAsk> {
    const MAX_CLI_QUESTION_CHARS: usize = 2000;
    let root = find_planabrain_root().context("planabrain 디렉터리를 찾지 못했습니다")?;

    let mut command = build_planabrain_command(&root)?;
    apply_dotenv_path(&mut command, &root);

    let mut question_file = None;
    command
        .current_dir(&root)
        .env("PLANABRAIN_USER_ID", context.user_id)
        .env("PLANABRAIN_CHAT_SCOPE", context.chat_scope)
        .env("PLANABRAIN_CONVERSATION_ID", context.conversation_id)
        .env("PLANABRAIN_REQUEST_ID", context.request_id)
        .env("PLANABRAIN_DEADLINE_MS", context.deadline_ms.to_string())
        .env("PLANABRAIN_OUTPUT_JSON", "1")
        .env_remove("PLANABRAIN_CURRENT_TURN_TEXT")
        .env_remove("PLANABRAIN_CURRENT_TURN_TEXT_FILE")
        .env_remove("PLANABRAIN_MEMORY_CONTEXT")
        .env_remove("PLANABRAIN_MEMORY_CONTEXT_FILE")
        .env_remove("PLANABRAIN_TURN_SIGNALS")
        .env_remove("PLANABRAIN_TURN_SIGNALS_FILE")
        .env_remove("PLANABRAIN_IMAGE_FILE")
        .env_remove("PLANABRAIN_IMAGE_FILES")
        .env_remove("PLANABRAIN_IMAGE_NOTICE");
    let mut env_files = Vec::new();
    env_files.extend(env_or_file(
        &mut command,
        "PLANABRAIN_CURRENT_TURN_TEXT",
        current_turn_text,
    )?);
    if let Some(signals) = signals {
        env_files.extend(env_or_file(
            &mut command,
            "PLANABRAIN_TURN_SIGNALS",
            &signals.to_string(),
        )?);
    }
    if let Some(memory_context) = memory_context {
        env_files.extend(env_or_file(
            &mut command,
            "PLANABRAIN_MEMORY_CONTEXT",
            memory_context,
        )?);
    }
    if !images.inputs.is_empty() {
        command.env(
            "PLANABRAIN_IMAGE_FILES",
            serde_json::to_string(&ask_images(&images.inputs))?,
        );
    }
    if let Some(notice) = images.notice.as_deref() {
        command.env("PLANABRAIN_IMAGE_NOTICE", notice);
    }
    let mut recent_turns_file = None;
    if !recent_turns.is_empty() {
        let file = TempFile::create(
            "planabrain_recent_turns",
            &serde_json::to_vec(recent_turns)?,
        )
        .context("planabrain 최근 턴 파일 저장 실패")?;
        command.env("PLANABRAIN_RECENT_TURNS_FILE", file.path());
        recent_turns_file = Some(file);
    }

    if question.chars().count() > MAX_CLI_QUESTION_CHARS {
        let file = TempFile::create("planabrain_question", question.as_bytes())
            .context("planabrain 질문 파일 저장 실패")?;
        command.env("PLANABRAIN_QUESTION_FILE", file.path());
        question_file = Some(file);
        command.arg("ask");
    } else {
        command.arg("ask").arg(question);
    }

    Ok(PreparedPlanabrainAsk {
        command: Some(command),
        _question_file: question_file,
        _recent_turns_file: recent_turns_file,
        _env_files: env_files,
    })
}

pub(crate) fn build_planabrain_command(root: &Path) -> Result<ProcessCommand> {
    let dist_entry = root.join("dist/cli/index.js");
    let src_entry = root.join("src/cli/index.ts");
    let mut cmd = if dist_entry.exists() {
        let mut cmd = ProcessCommand::new("node");
        cmd.arg(dist_entry);
        cmd
    } else {
        let tsx_path = root.join("node_modules/.bin/tsx");
        if !tsx_path.exists() {
            return Err(anyhow!(
                "planabrain 실행 파일이 없습니다. dist 빌드 또는 tsx 설치가 필요합니다."
            ));
        }
        let mut cmd = ProcessCommand::new(tsx_path);
        cmd.arg(src_entry);
        cmd
    };
    cmd.env("PLANABRAIN_DATA_DIR", planabrain_data_root(root));
    Ok(cmd)
}

async fn run_planabrain_simple_command(root: &Path, args: &[&str]) -> Result<String> {
    let label = args.first().copied().unwrap_or("command");
    let mut command = build_planabrain_command(root)?;
    command.current_dir(root);
    for arg in args {
        command.arg(arg);
    }
    apply_dotenv_path(&mut command, root);
    let output = run_planabrain_output(command, None, COMMAND_TIMEOUT, label).await?;
    success_stdout(output, label)
}

#[allow(clippy::too_many_arguments)]
fn build_memory_exchange_command(
    planabrain_root: &Path,
    current_turn_text: &str,
    answer: &str,
    user_id: &str,
    chat_scope: &str,
    conversation_scope_id: Option<&str>,
    step: &str,
    turn_started_at: i64,
) -> Result<(ProcessCommand, Vec<TempFile>)> {
    const MAX_LOCAL_MEMORY_TEXT_CHARS: usize = 2000;
    let mut command = build_planabrain_command(planabrain_root)?;
    apply_dotenv_path(&mut command, planabrain_root);
    command
        .current_dir(planabrain_root)
        .arg("memory-exchange")
        .arg(format!("--step={step}"))
        .arg(user_id)
        .arg(chat_scope)
        .env("PLANABRAIN_TURN_STARTED_AT", turn_started_at.to_string());
    if let Some(conversation_scope_id) = conversation_scope_id {
        command.env("PLANABRAIN_CONVERSATION_ID", conversation_scope_id);
    }

    let mut temp_files = Vec::new();
    if current_turn_text.chars().count() > MAX_LOCAL_MEMORY_TEXT_CHARS
        || answer.chars().count() > MAX_LOCAL_MEMORY_TEXT_CHARS
    {
        let user_file = TempFile::create("local_memory_user", current_turn_text.as_bytes())
            .context("로컬 장기 메모리 사용자 질문 파일 저장 실패")?;
        let assistant_file = TempFile::create("local_memory_assistant", answer.as_bytes())
            .context("로컬 장기 메모리 응답 파일 저장 실패")?;
        command
            .env("PLANABRAIN_LOCAL_MEMORY_USER_TEXT_FILE", user_file.path())
            .env(
                "PLANABRAIN_LOCAL_MEMORY_ASSISTANT_TEXT_FILE",
                assistant_file.path(),
            );
        temp_files.push(user_file);
        temp_files.push(assistant_file);
    } else {
        command.arg(current_turn_text).arg(answer);
    }

    Ok((command, temp_files))
}

pub(crate) fn source_suffix_start(text: &str) -> Option<usize> {
    text.match_indices("출처:")
        .filter(|(index, _)| *index == 0 || text[..*index].ends_with('\n'))
        .map(|(index, _)| index)
        .last()
}

fn take_chars(text: &str, limit: usize) -> String {
    text.chars().take(limit).collect()
}

async fn run_planabrain_memory_reset_user(
    planabrain_root: &Path,
    user_id: &str,
) -> Result<LocalMemoryResetOutput> {
    let mut command = build_planabrain_command(planabrain_root)?;
    apply_dotenv_path(&mut command, planabrain_root);
    command
        .current_dir(planabrain_root)
        .arg("memory-reset-user")
        .arg(user_id);
    let output = run_planabrain_output(command, None, COMMAND_TIMEOUT, "memory-reset-user").await?;
    let stdout = success_stdout(output, "memory-reset-user")?;
    serde_json::from_str(stdout.trim()).context("memory-reset-user 결과 파싱 실패")
}

pub(crate) fn is_local_memory_enabled() -> bool {
    is_flag_on("PLANABOT_LOCAL_MEMORY_ENABLED")
}

pub(crate) fn resolve_local_memory_token_budget() -> Option<u32> {
    std::env::var("PLANABOT_LOCAL_MEMORY_TOKEN_BUDGET")
        .ok()
        .and_then(|raw| raw.trim().parse::<u32>().ok())
        .filter(|value| *value > 0)
}

#[cfg(test)]
mod tests {
    use super::{
        TurnPrepareInput, TurnPrepareOutput, data_root_from, is_allowed_by_lists, prepare_turn,
        run_planabrain_output, truncate_message,
    };
    use std::collections::{HashMap, HashSet};
    use std::path::{Path, PathBuf};
    use std::process::Command as ProcessCommand;

    #[test]
    fn question_after_the_name_drops_separators_but_keeps_symbols_that_start_a_word() {
        for text in [
            "프라나야, 할 일 보여줘",
            "프라나야,할 일 보여줘",
            "프라나야~ 할 일 보여줘",
            "프라나야! 할 일 보여줘",
            "프라나야: 할 일 보여줘",
            "프라나야… 할 일 보여줘",
            "프라나야～ 할 일 보여줘",
            "프라나야， 할 일 보여줘",
            "프라나야！ 할 일 보여줘",
            "프라나야 , 할 일 보여줘",
            "프라나야 ,할 일 보여줘",
            "프라나야 ， 할 일 보여줘",
        ] {
            assert_eq!(
                super::extract_plana_question(text).as_deref(),
                Some("할 일 보여줘"),
                "{text}"
            );
        }
        for (text, question) in [
            ("프라나야 .env 파일이 뭐야", ".env 파일이 뭐야"),
            ("프라나야 ~부터 뜻이 뭐야", "~부터 뜻이 뭐야"),
            ("프라나야 !important 뜻", "!important 뜻"),
            ("프라나야 -3도면 패딩 입어야 해?", "-3도면 패딩 입어야 해?"),
            ("프라나야 :D 고마워", ":D 고마워"),
            ("프라나야 -h 옵션 뭐야", "-h 옵션 뭐야"),
            ("프라나야 - 할 일 보여줘", "할 일 보여줘"),
            ("프라나야 — 할 일 보여줘", "할 일 보여줘"),
            ("프라나야:할 일 보여줘", "할 일 보여줘"),
            ("프라나야 : 할 일 보여줘", "할 일 보여줘"),
        ] {
            assert_eq!(
                super::extract_plana_question(text).as_deref(),
                Some(question),
                "{text}"
            );
        }
        for text in ["프라나야", "프라나야!", "프라나야~~", "프라나야 -"] {
            assert_eq!(
                super::extract_plana_question(text).as_deref(),
                Some(""),
                "{text}"
            );
        }
        assert_eq!(super::extract_plana_question("안녕 프라나야"), None);
    }

    #[test]
    fn the_memory_writer_runs_only_when_the_record_step_queued_it() {
        assert!(super::memory_writer_queued(
            "{\"ok\":true,\"result\":{\"recorded\":true,\"writer\":\"queued\"}}\n"
        ));
        for stdout in [
            r#"{"ok":true,"result":{"recorded":false,"writer":"skipped"}}"#,
            r#"{"ok":true,"result":{"recorded":true,"writer":"done"}}"#,
            "not json",
        ] {
            assert!(!super::memory_writer_queued(stdout), "{stdout}");
        }
    }

    #[test]
    fn both_memory_exchange_steps_carry_the_step_and_the_turn_start_time() {
        let root = std::env::temp_dir().join(format!("planabrain-step-{}", std::process::id()));
        std::fs::create_dir_all(root.join("dist/cli")).expect("dir");
        std::fs::write(root.join("dist/cli/index.js"), "").expect("entry");
        for step in ["record", "write"] {
            let (command, _temp_files) = super::build_memory_exchange_command(
                &root,
                "q",
                "a",
                "1",
                "chat_1",
                Some("c"),
                step,
                1_700_000_000_000,
            )
            .expect("command");
            let envs: HashMap<_, _> = command
                .get_envs()
                .filter_map(|(key, value)| Some((key.to_str()?, value?.to_str()?)))
                .collect();
            assert!(
                command
                    .get_args()
                    .any(|arg| arg.to_str() == Some(&format!("--step={step}"))),
                "{step}"
            );
            assert_eq!(
                envs.get("PLANABRAIN_TURN_STARTED_AT"),
                Some(&"1700000000000")
            );
        }
        let _ = std::fs::remove_dir_all(&root);
    }

    #[tokio::test]
    async fn a_memory_write_reports_a_failed_writer() {
        let mut ok = ProcessCommand::new("sh");
        ok.arg("-c").arg("exit 0");
        super::MemoryWrite {
            command: ok,
            temp_files: Vec::new(),
        }
        .run()
        .await
        .expect("writer succeeds");
        let mut failed = ProcessCommand::new("sh");
        failed.arg("-c").arg("echo boom >&2; exit 1");
        let error = super::MemoryWrite {
            command: failed,
            temp_files: Vec::new(),
        }
        .run()
        .await
        .expect_err("writer fails");
        assert!(error.to_string().contains("boom"), "{error}");
    }

    #[test]
    fn memory_exchange_sends_the_turn_start_time() {
        let request = super::ExchangeRequest {
            request_id: "r",
            user_id: "1",
            chat_scope: "chat_1",
            conversation_id: None,
            user_text: "q",
            assistant_text: "a",
            wire_messages: None,
            epoch: None,
            turn_started_at: 1_700_000_000_000,
        };
        let body = serde_json::to_value(&request).expect("json");
        assert_eq!(body["turnStartedAt"], 1_700_000_000_000_i64);
    }
    use std::time::Duration;

    #[test]
    fn private_chats_are_open_when_the_user_list_is_empty() {
        let chats: HashSet<i64> = [-100].into_iter().collect();
        let empty = HashSet::new();
        let users: HashSet<i64> = [7].into_iter().collect();
        assert!(is_allowed_by_lists(
            42,
            Some(42),
            true,
            &chats,
            Some(&empty)
        ));
        assert!(is_allowed_by_lists(42, None, true, &chats, Some(&empty)));
        assert!(!is_allowed_by_lists(
            -200,
            Some(42),
            false,
            &chats,
            Some(&empty)
        ));
        assert!(is_allowed_by_lists(
            -100,
            Some(42),
            false,
            &chats,
            Some(&empty)
        ));
        assert!(is_allowed_by_lists(7, Some(7), true, &chats, Some(&users)));
        assert!(!is_allowed_by_lists(
            42,
            Some(42),
            true,
            &chats,
            Some(&users)
        ));
    }

    #[test]
    fn an_unreadable_user_list_closes_private_chats() {
        let chats: HashSet<i64> = [-100].into_iter().collect();
        assert!(!is_allowed_by_lists(42, Some(42), true, &chats, None));
        assert!(is_allowed_by_lists(-100, Some(42), false, &chats, None));
        assert!(super::parse_id_list("\"123456789\"").is_empty());
        assert_eq!(
            super::parse_id_list("123, -100;7 8"),
            [123, -100, 7, 8].into_iter().collect()
        );
    }

    #[tokio::test]
    async fn run_planabrain_output_pipes_stdin_and_captures_stdout() {
        let mut command = ProcessCommand::new("sh");
        command.arg("-c").arg("cat");
        let output = run_planabrain_output(
            command,
            Some(b"hello turn".to_vec()),
            Duration::from_secs(5),
            "echo",
        )
        .await
        .expect("command succeeds");
        assert!(output.status.success());
        assert_eq!(String::from_utf8_lossy(&output.stdout), "hello turn");
    }

    #[tokio::test]
    async fn run_planabrain_output_times_out_and_kills_the_child() {
        let mut command = ProcessCommand::new("sh");
        command.arg("-c").arg("sleep 5; echo late");
        let started = std::time::Instant::now();
        let error = run_planabrain_output(command, None, Duration::from_millis(200), "sleep")
            .await
            .expect_err("timeout expected");
        assert!(error.to_string().contains("시간 초과"), "{error}");
        assert!(started.elapsed() < Duration::from_secs(3));
    }

    #[test]
    fn turn_prepare_output_parses_cli_contract() {
        let raw = r#"{"todo":{"handled":false,"action":"none","message":"","items":[]},"schedule":{"handled":true,"action":"add","kind":"timer","title":"요청하신 내용","dueAtMs":1788800600000,"durationMs":600000},"todoList":null,"memoryContext":null,"errors":{}}"#;
        let parsed: TurnPrepareOutput = serde_json::from_str(raw).expect("parse");
        assert!(
            !parsed
                .todo
                .as_ref()
                .map(|todo| todo.handled)
                .unwrap_or(true)
        );
        let schedule = parsed.schedule.expect("schedule");
        assert!(schedule.handled);
        assert_eq!(schedule.action, "add");
        assert_eq!(schedule.kind.as_deref(), Some("timer"));
        assert_eq!(schedule.duration_ms, Some(600_000));
        assert!(parsed.todo_list.is_none());
        assert!(parsed.memory_context.is_none());
        assert!(parsed.errors.is_empty());

        let with_errors: TurnPrepareOutput =
            serde_json::from_str(r#"{"errors":{"memory":"sqlite locked"}}"#).expect("parse");
        assert_eq!(
            with_errors.errors.get("memory").map(String::as_str),
            Some("sqlite locked")
        );
    }

    #[test]
    fn turn_prepare_input_serializes_camel_case_and_skips_empty_options() {
        let input = TurnPrepareInput {
            request_id: "test-request".into(),
            deadline_ms: 200_000,
            user_id: "u1".into(),
            chat_scope: "chat_1".into(),
            conversation_id: None,
            question: "q".into(),
            memory_query_text: "q".into(),
            now_ms: 5,
            memory_enabled: false,
            token_budget: None,
            has_image: false,
        };
        let json = serde_json::to_string(&input).expect("serialize");
        assert!(json.contains("\"userId\":\"u1\""));
        assert!(json.contains("\"chatScope\":\"chat_1\""));
        assert!(json.contains("\"nowMs\":5"));
        assert!(!json.contains("conversationId"));
        assert!(!json.contains("tokenBudget"));
        assert!(!json.contains("hasImage"));
        let with_image = serde_json::to_string(&TurnPrepareInput {
            has_image: true,
            ..input
        })
        .expect("serialize");
        assert!(with_image.contains("\"hasImage\":true"));
    }

    #[tokio::test]
    #[ignore]
    async fn prepare_turn_runs_against_real_cli() {
        let input = TurnPrepareInput {
            request_id: "test-request".into(),
            deadline_ms: crate::schedule::now_ms() + 200_000,
            user_id: "turn_test_user".into(),
            chat_scope: "chat_turn_test".into(),
            conversation_id: None,
            question: "10분 타이머 맞춰줘".into(),
            memory_query_text: "10분 타이머 맞춰줘".into(),
            now_ms: crate::schedule::now_ms(),
            memory_enabled: false,
            token_budget: None,
            has_image: false,
        };
        let prepared = prepare_turn(&input).await.expect("turn-prepare");
        eprintln!("prepared: {prepared:?}");
        assert!(
            prepared
                .schedule
                .map(|schedule| schedule.handled)
                .unwrap_or(false)
        );
    }

    #[test]
    fn data_root_defaults_to_parent_of_planabrain_root() {
        let root = Path::new("/app/planabrain");
        let cwd = Path::new("/somewhere");
        assert_eq!(data_root_from(None, cwd, root), PathBuf::from("/app"));
        assert_eq!(data_root_from(Some("  "), cwd, root), PathBuf::from("/app"));
    }

    #[test]
    fn data_root_honors_explicit_absolute_or_cwd_relative_value() {
        let root = Path::new("/app/planabrain");
        let cwd = Path::new("/srv");
        assert_eq!(
            data_root_from(Some("/var/planabot"), cwd, root),
            PathBuf::from("/var/planabot")
        );
        assert_eq!(
            data_root_from(Some("state"), cwd, root),
            PathBuf::from("/srv/state")
        );
    }

    fn env_of(command: &ProcessCommand, key: &str) -> Option<Option<String>> {
        command
            .get_envs()
            .find(|(name, _)| name.to_str() == Some(key))
            .map(|(_, value)| value.and_then(|v| v.to_str()).map(str::to_string))
    }

    #[test]
    fn a_value_within_the_limit_stays_in_env() {
        let mut command = ProcessCommand::new("true");
        let value = "a".repeat(super::MAX_ENV_VALUE_BYTES);
        let file = super::env_or_file(&mut command, "PLANABRAIN_MEMORY_CONTEXT", &value)
            .expect("env value");
        assert!(file.is_none());
        assert_eq!(
            env_of(&command, "PLANABRAIN_MEMORY_CONTEXT"),
            Some(Some(value))
        );
        assert_eq!(env_of(&command, "PLANABRAIN_MEMORY_CONTEXT_FILE"), None);
    }

    #[test]
    fn a_value_over_the_limit_goes_through_a_private_file_counted_in_bytes() {
        let mut command = ProcessCommand::new("true");
        let value = "가".repeat(super::MAX_ENV_VALUE_BYTES / 3 + 1);
        assert!(value.chars().count() < super::MAX_ENV_VALUE_BYTES);
        let file = super::env_or_file(&mut command, "PLANABRAIN_TRANSCRIPT_JSON", &value)
            .expect("file value")
            .expect("temp file");
        assert_eq!(env_of(&command, "PLANABRAIN_TRANSCRIPT_JSON"), Some(None));
        let path = env_of(&command, "PLANABRAIN_TRANSCRIPT_JSON_FILE")
            .flatten()
            .expect("file env");
        assert_eq!(Path::new(&path), file.path());
        assert_eq!(std::fs::read_to_string(&path).expect("file"), value);
        drop(file);
        assert!(!Path::new(&path).exists());
    }

    #[test]
    fn image_dir_pins_the_folder_the_resident_server_accepts() {
        let image_dir = |explicit: Option<&str>, cwd: &str, root: &str| {
            super::image_dir_from(explicit, Path::new(cwd), Path::new(root))
        };
        assert_eq!(
            image_dir(None, "/repo", "/repo/planabrain"),
            PathBuf::from("/repo/.planabot/planabrain_images")
        );
        assert_eq!(
            image_dir(Some("/app"), "/app", "/app/planabrain"),
            PathBuf::from("/app/.planabot/planabrain_images")
        );
        assert_eq!(
            image_dir(Some("/var/planabot"), "/repo", "/repo/planabrain"),
            PathBuf::from("/var/planabot/.planabot/planabrain_images")
        );
        assert_eq!(
            image_dir(Some("state"), "/srv", "/srv/planabrain"),
            PathBuf::from("/srv/state/.planabot/planabrain_images")
        );
        assert_eq!(
            image_dir(None, "/repo/core", "/repo/core/../planabrain"),
            PathBuf::from("/repo/core/../.planabot/planabrain_images")
        );
    }

    #[test]
    fn truncate_message_keeps_text_within_limit() {
        let truncated = truncate_message("가나다라마바사", 5);

        assert_eq!(truncated, "가나다라…");
        assert_eq!(truncated.chars().count(), 5);
    }

    #[test]
    fn truncate_message_preserves_source_suffix() {
        let text = format!("{}\n\n출처: https://example.com", "본문".repeat(30));
        let truncated = truncate_message(&text, 35);

        assert!(truncated.ends_with("출처: https://example.com"));
        assert!(truncated.contains('…'));
        assert!(truncated.chars().count() <= 35);
    }

    #[test]
    fn truncate_message_handles_zero_limit() {
        assert_eq!(truncate_message("본문", 0), "");
    }
}

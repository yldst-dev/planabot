use anyhow::{Result, anyhow};
use serde::{Deserialize, Serialize};
use teloxide::prelude::*;
use teloxide::sugar::request::RequestLinkPreviewExt;
use teloxide::types::{
    InlineKeyboardMarkup, InputFile, Message, ParseMode, ReplyParameters, ThreadId,
};

pub(crate) trait RichMessageSender {
    fn telegram_api_url(&self) -> reqwest::Url;
    fn telegram_token(&self) -> &str;
    fn telegram_client(&self) -> &reqwest::Client;
}

impl RichMessageSender for teloxide::Bot {
    fn telegram_api_url(&self) -> reqwest::Url {
        self.api_url()
    }

    fn telegram_token(&self) -> &str {
        self.token()
    }

    fn telegram_client(&self) -> &reqwest::Client {
        self.client()
    }
}

#[derive(Serialize)]
struct InputRichMessage<'a> {
    markdown: &'a str,
}

#[derive(Serialize)]
struct SendRichMessageRequest<'a> {
    chat_id: i64,
    #[serde(skip_serializing_if = "Option::is_none")]
    message_thread_id: Option<ThreadId>,
    rich_message: InputRichMessage<'a>,
    #[serde(skip_serializing_if = "Option::is_none")]
    disable_notification: Option<bool>,
    #[serde(skip_serializing_if = "Option::is_none")]
    reply_parameters: Option<ReplyParameters>,
    #[serde(skip_serializing_if = "Option::is_none")]
    reply_markup: Option<&'a InlineKeyboardMarkup>,
}

#[derive(Deserialize)]
struct TelegramApiResponse<T> {
    ok: bool,
    result: Option<T>,
    error_code: Option<i32>,
    description: Option<String>,
}

#[derive(Clone, Default)]
pub(crate) struct SendOptions {
    pub reply_markup: Option<InlineKeyboardMarkup>,
    pub disable_preview: Option<bool>,
    pub disable_notification: Option<bool>,
    pub parse_mode: Option<ParseMode>,
    pub video_size: Option<(u32, u32)>,
}

pub(crate) fn send_in_thread<B>(bot: &B, msg: &Message, text: impl Into<String>) -> B::SendMessage
where
    B: Requester + ?Sized,
{
    let mut req = bot.send_message(msg.chat.id, text.into());
    if let Some(thread_id) = msg.thread_id {
        req = req.message_thread_id(thread_id);
    }
    req
}

pub(crate) fn send_in_chat<B>(bot: &B, msg: &Message, text: impl Into<String>) -> B::SendMessage
where
    B: Requester + ?Sized,
{
    bot.send_message(msg.chat.id, text.into())
}

pub(crate) fn reply_in_thread<B>(bot: &B, msg: &Message, text: impl Into<String>) -> B::SendMessage
where
    B: Requester + ?Sized,
{
    let mut req = bot
        .send_message(msg.chat.id, text.into())
        .reply_parameters(ReplyParameters::new(msg.id).allow_sending_without_reply());
    if let Some(thread_id) = msg.thread_id {
        req = req.message_thread_id(thread_id);
    }
    req
}

pub(crate) fn reply_in_chat<B>(bot: &B, msg: &Message, text: impl Into<String>) -> B::SendMessage
where
    B: Requester + ?Sized,
{
    bot.send_message(msg.chat.id, text.into())
        .reply_parameters(ReplyParameters::new(msg.id).allow_sending_without_reply())
}

pub(crate) async fn send_reply_with_fallback<B>(
    bot: &B,
    msg: &Message,
    text: impl Into<String>,
    opts: SendOptions,
) -> Result<Message>
where
    B: Requester + ?Sized,
    B::Err: std::error::Error + Send + Sync + 'static,
{
    let text = text.into();
    let text = if opts.parse_mode.is_none() {
        crate::planabrain::truncate_message(&text, 4000)
    } else {
        text
    };
    let request = apply_send_options::<B>(reply_in_thread(bot, msg, text.clone()), &opts);

    match request.await {
        Ok(message) => Ok(message),
        Err(err) => {
            let err_text = err.to_string().to_lowercase();
            if err_text.contains("message thread not found") {
                let fallback =
                    apply_send_options::<B>(reply_in_chat(bot, msg, text.clone()), &opts);
                return match fallback.await {
                    Ok(message) => Ok(message),
                    Err(err) => {
                        if err
                            .to_string()
                            .to_lowercase()
                            .contains("message to be replied not found")
                        {
                            let fallback =
                                apply_send_options::<B>(send_in_chat(bot, msg, text), &opts);
                            Ok(fallback.await?)
                        } else {
                            Err(err.into())
                        }
                    }
                };
            }

            if err_text.contains("message to be replied not found") {
                let fallback = apply_send_options::<B>(send_in_thread(bot, msg, text), &opts);
                return Ok(fallback.await?);
            }

            Err(err.into())
        }
    }
}

pub(crate) async fn send_reply_rich_markdown_with_fallback<B>(
    bot: &B,
    msg: &Message,
    markdown: &str,
    opts: &SendOptions,
) -> Result<Message>
where
    B: RichMessageSender + ?Sized,
{
    let reply = ReplyParameters::new(msg.id).allow_sending_without_reply();
    match post_rich_message(
        bot,
        msg.chat.id.0,
        msg.thread_id,
        markdown,
        Some(reply.clone()),
        opts,
    )
    .await
    {
        Ok(message) => Ok(message),
        Err(err) => {
            let err_text = err.to_string().to_lowercase();
            if is_thread_not_found(&err_text) {
                return match post_rich_message(
                    bot,
                    msg.chat.id.0,
                    None,
                    markdown,
                    Some(reply),
                    opts,
                )
                .await
                {
                    Ok(message) => Ok(message),
                    Err(err) => {
                        if is_reply_target_missing(&err.to_string().to_lowercase()) {
                            post_rich_message(bot, msg.chat.id.0, None, markdown, None, opts).await
                        } else {
                            Err(err)
                        }
                    }
                };
            }

            if is_reply_target_missing(&err_text) {
                return post_rich_message(bot, msg.chat.id.0, msg.thread_id, markdown, None, opts)
                    .await;
            }

            Err(err)
        }
    }
}

async fn post_rich_message<B>(
    bot: &B,
    chat_id: i64,
    message_thread_id: Option<ThreadId>,
    markdown: &str,
    reply_parameters: Option<ReplyParameters>,
    opts: &SendOptions,
) -> Result<Message>
where
    B: RichMessageSender + ?Sized,
{
    let url = rich_message_url(bot.telegram_api_url(), bot.telegram_token())?;
    let payload = SendRichMessageRequest {
        chat_id,
        message_thread_id,
        rich_message: InputRichMessage { markdown },
        disable_notification: opts.disable_notification,
        reply_parameters,
        reply_markup: opts.reply_markup.as_ref(),
    };
    let response = bot
        .telegram_client()
        .post(url)
        .json(&payload)
        .send()
        .await?;
    let status = response.status();
    let body = response.text().await?;
    let parsed: TelegramApiResponse<Message> = serde_json::from_str(&body).map_err(|err| {
        anyhow!(
            "Telegram sendRichMessage 응답 파싱 실패 (HTTP {}): {}",
            status.as_u16(),
            err
        )
    })?;
    if parsed.ok {
        parsed
            .result
            .ok_or_else(|| anyhow!("Telegram sendRichMessage 응답에 result가 없습니다"))
    } else {
        let code = parsed.error_code.unwrap_or(status.as_u16() as i32);
        let description = parsed
            .description
            .unwrap_or_else(|| "알 수 없는 오류".to_string());
        Err(anyhow!(
            "Telegram sendRichMessage 오류 ({code}): {description}"
        ))
    }
}

fn rich_message_url(mut base: reqwest::Url, token: &str) -> Result<reqwest::Url> {
    {
        let mut segments = base
            .path_segments_mut()
            .map_err(|()| anyhow!("유효하지 않은 Telegram API URL입니다"))?;
        segments.pop_if_empty();
        segments.push(&format!("bot{token}"));
        segments.push("sendRichMessage");
    }
    Ok(base)
}

pub(crate) async fn send_reply_html_with_fallback<B>(
    bot: &B,
    msg: &Message,
    html_text: String,
    plain_text: String,
    mut opts: SendOptions,
) -> Result<Message>
where
    B: Requester + ?Sized,
    B::Err: std::error::Error + Send + Sync + 'static,
{
    opts.parse_mode = Some(ParseMode::Html);
    match send_reply_with_fallback(bot, msg, html_text, opts.clone()).await {
        Ok(message) => Ok(message),
        Err(err) => {
            if is_parse_entities_error(&err) {
                opts.parse_mode = None;
                return send_reply_with_fallback(bot, msg, plain_text, opts).await;
            }
            Err(err)
        }
    }
}

fn apply_send_options<B>(mut req: B::SendMessage, opts: &SendOptions) -> B::SendMessage
where
    B: Requester + ?Sized,
{
    if let Some(markup) = &opts.reply_markup {
        req = req.reply_markup(markup.clone());
    }
    if let Some(disable_preview) = opts.disable_preview {
        req = req.disable_link_preview(disable_preview);
    }
    if let Some(disable_notification) = opts.disable_notification {
        req = req.disable_notification(disable_notification);
    }
    if let Some(parse_mode) = opts.parse_mode {
        req = req.parse_mode(parse_mode);
    }
    req
}

fn is_parse_entities_error(err: &anyhow::Error) -> bool {
    let text = err.to_string().to_lowercase();
    text.contains("can't parse entities") || text.contains("cannot parse entities")
}

pub(crate) fn send_photo_in_thread<B>(bot: &B, msg: &Message, photo: InputFile) -> B::SendPhoto
where
    B: Requester + ?Sized,
{
    let mut req = bot.send_photo(msg.chat.id, photo);
    if let Some(thread_id) = msg.thread_id {
        req = req.message_thread_id(thread_id);
    }
    req
}

pub(crate) fn send_video_in_thread<B>(bot: &B, msg: &Message, video: InputFile) -> B::SendVideo
where
    B: Requester + ?Sized,
{
    let mut req = bot.send_video(msg.chat.id, video);
    if let Some(thread_id) = msg.thread_id {
        req = req.message_thread_id(thread_id);
    }
    req
}

fn send_photo_in_chat<B>(bot: &B, msg: &Message, photo: InputFile) -> B::SendPhoto
where
    B: Requester + ?Sized,
{
    bot.send_photo(msg.chat.id, photo)
}

fn reply_photo_in_thread<B>(bot: &B, msg: &Message, photo: InputFile) -> B::SendPhoto
where
    B: Requester + ?Sized,
{
    send_photo_in_thread(bot, msg, photo)
        .reply_parameters(ReplyParameters::new(msg.id).allow_sending_without_reply())
}

fn reply_photo_in_chat<B>(bot: &B, msg: &Message, photo: InputFile) -> B::SendPhoto
where
    B: Requester + ?Sized,
{
    bot.send_photo(msg.chat.id, photo)
        .reply_parameters(ReplyParameters::new(msg.id).allow_sending_without_reply())
}

pub(crate) async fn send_photo_reply_with_fallback<B>(
    bot: &B,
    msg: &Message,
    photo: InputFile,
    caption: impl Into<String>,
    opts: SendOptions,
) -> Result<Message>
where
    B: Requester + ?Sized,
    B::Err: std::error::Error + Send + Sync + 'static,
{
    let caption = caption.into();
    let request = apply_photo_send_options::<B>(
        reply_photo_in_thread(bot, msg, photo.clone()),
        &caption,
        &opts,
    );

    match request.await {
        Ok(message) => Ok(message),
        Err(err) => {
            let err_text = err.to_string().to_lowercase();
            if is_thread_not_found(&err_text) {
                let fallback = apply_photo_send_options::<B>(
                    reply_photo_in_chat(bot, msg, photo.clone()),
                    &caption,
                    &opts,
                );
                return match fallback.await {
                    Ok(message) => Ok(message),
                    Err(err) => {
                        if is_reply_target_missing(&err.to_string().to_lowercase()) {
                            let fallback = apply_photo_send_options::<B>(
                                send_photo_in_chat(bot, msg, photo),
                                &caption,
                                &opts,
                            );
                            Ok(fallback.await?)
                        } else {
                            Err(err.into())
                        }
                    }
                };
            }

            if is_reply_target_missing(&err_text) {
                let fallback = apply_photo_send_options::<B>(
                    send_photo_in_thread(bot, msg, photo),
                    &caption,
                    &opts,
                );
                return Ok(fallback.await?);
            }

            Err(err.into())
        }
    }
}

fn apply_photo_send_options<B>(
    mut req: B::SendPhoto,
    caption: &str,
    opts: &SendOptions,
) -> B::SendPhoto
where
    B: Requester + ?Sized,
{
    if !caption.is_empty() {
        req = req.caption(caption.to_string());
    }
    if let Some(markup) = &opts.reply_markup {
        req = req.reply_markup(markup.clone());
    }
    if let Some(disable_notification) = opts.disable_notification {
        req = req.disable_notification(disable_notification);
    }
    if let Some(parse_mode) = opts.parse_mode {
        req = req.parse_mode(parse_mode);
    }
    req
}

fn send_video_in_chat<B>(bot: &B, msg: &Message, video: InputFile) -> B::SendVideo
where
    B: Requester + ?Sized,
{
    bot.send_video(msg.chat.id, video)
}

fn reply_video_in_thread<B>(bot: &B, msg: &Message, video: InputFile) -> B::SendVideo
where
    B: Requester + ?Sized,
{
    send_video_in_thread(bot, msg, video)
        .reply_parameters(ReplyParameters::new(msg.id).allow_sending_without_reply())
}

fn reply_video_in_chat<B>(bot: &B, msg: &Message, video: InputFile) -> B::SendVideo
where
    B: Requester + ?Sized,
{
    bot.send_video(msg.chat.id, video)
        .reply_parameters(ReplyParameters::new(msg.id).allow_sending_without_reply())
}

pub(crate) async fn send_video_reply_with_fallback<B>(
    bot: &B,
    msg: &Message,
    video: InputFile,
    caption: impl Into<String>,
    opts: SendOptions,
) -> Result<Message>
where
    B: Requester + ?Sized,
    B::Err: std::error::Error + Send + Sync + 'static,
{
    let caption = caption.into();
    let request = apply_video_send_options::<B>(
        reply_video_in_thread(bot, msg, video.clone()),
        &caption,
        &opts,
    );

    match request.await {
        Ok(message) => Ok(message),
        Err(err) => {
            let err_text = err.to_string().to_lowercase();
            if is_thread_not_found(&err_text) {
                let fallback = apply_video_send_options::<B>(
                    reply_video_in_chat(bot, msg, video.clone()),
                    &caption,
                    &opts,
                );
                return match fallback.await {
                    Ok(message) => Ok(message),
                    Err(err) => {
                        if is_reply_target_missing(&err.to_string().to_lowercase()) {
                            let fallback = apply_video_send_options::<B>(
                                send_video_in_chat(bot, msg, video),
                                &caption,
                                &opts,
                            );
                            Ok(fallback.await?)
                        } else {
                            Err(err.into())
                        }
                    }
                };
            }

            if is_reply_target_missing(&err_text) {
                let fallback = apply_video_send_options::<B>(
                    send_video_in_thread(bot, msg, video),
                    &caption,
                    &opts,
                );
                return Ok(fallback.await?);
            }

            Err(err.into())
        }
    }
}

fn apply_video_send_options<B>(
    mut req: B::SendVideo,
    caption: &str,
    opts: &SendOptions,
) -> B::SendVideo
where
    B: Requester + ?Sized,
{
    req = req.supports_streaming(true);
    if let Some((width, height)) = opts.video_size {
        req = req.width(width).height(height);
    }
    if !caption.is_empty() {
        req = req.caption(caption.to_string());
    }
    if let Some(markup) = &opts.reply_markup {
        req = req.reply_markup(markup.clone());
    }
    if let Some(disable_notification) = opts.disable_notification {
        req = req.disable_notification(disable_notification);
    }
    if let Some(parse_mode) = opts.parse_mode {
        req = req.parse_mode(parse_mode);
    }
    req
}

fn is_thread_not_found(err_text: &str) -> bool {
    err_text.contains("message thread not found")
}

fn is_reply_target_missing(err_text: &str) -> bool {
    err_text.contains("message to be replied not found")
}

#[cfg(test)]
mod tests {
    use std::sync::{Arc, Mutex};

    use super::{SendOptions, rich_message_url, send_reply_rich_markdown_with_fallback};

    #[test]
    fn rich_message_url_handles_trailing_slash() {
        let with_slash = rich_message_url(
            reqwest::Url::parse("http://127.0.0.1:8080/").unwrap(),
            "1:abc",
        )
        .unwrap();
        let without_slash = rich_message_url(
            reqwest::Url::parse("https://api.telegram.org").unwrap(),
            "1:abc",
        )
        .unwrap();
        assert_eq!(
            with_slash.as_str(),
            "http://127.0.0.1:8080/bot1:abc/sendRichMessage"
        );
        assert_eq!(
            without_slash.as_str(),
            "https://api.telegram.org/bot1:abc/sendRichMessage"
        );
    }

    #[tokio::test]
    async fn rich_message_retries_without_missing_thread() {
        let requests = Arc::new(Mutex::new(Vec::<serde_json::Value>::new()));
        let seen = requests.clone();
        let api = axum::Router::new().fallback(move |body: String| {
            let seen = seen.clone();
            async move {
                let payload: serde_json::Value = serde_json::from_str(&body).unwrap_or_default();
                let has_thread = payload.get("message_thread_id").is_some();
                seen.lock().unwrap().push(payload);
                if has_thread {
                    return axum::Json(serde_json::json!({
                        "ok": false,
                        "error_code": 400,
                        "description": "Bad Request: message thread not found"
                    }));
                }
                axum::Json(serde_json::json!({
                    "ok": true,
                    "result": {
                        "message_id": 91,
                        "date": 0,
                        "chat": {"id": -100, "title": "g", "type": "supergroup"},
                        "rich_message": {"blocks": []}
                    }
                }))
            }
        });
        let listener = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
        let url = format!("http://{}/", listener.local_addr().unwrap());
        tokio::spawn(async move { axum::serve(listener, api).await });
        let bot = teloxide::Bot::new("1:test").set_api_url(url.parse().unwrap());
        let msg: teloxide::types::Message = serde_json::from_value(serde_json::json!({
            "message_id": 9, "date": 0, "text": "프라나야 표", "message_thread_id": 3,
            "is_topic_message": true,
            "chat": {"id": -100, "title": "g", "type": "supergroup", "is_forum": true},
            "from": {"id": 42, "is_bot": false, "first_name": "A"}
        }))
        .unwrap();
        let sent = send_reply_rich_markdown_with_fallback(
            &bot,
            &msg,
            "| A | B |\n| --- | --- |\n| 1 | 2 |",
            &SendOptions::default(),
        )
        .await
        .unwrap();
        assert_eq!(sent.id.0, 91);
        let requests = requests.lock().unwrap();
        assert_eq!(requests.len(), 2);
        assert_eq!(requests[0]["message_thread_id"], 3);
        assert!(requests[1].get("message_thread_id").is_none());
    }
}

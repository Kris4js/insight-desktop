//! 用哪个模型、从哪里调用。
//!
//! 两类模型分开设置：判断模型（Jev 这类，走 /systemone）和文本模型（起标题、看图、纪要、找需求，
//! 走 /chat/completions）。每类可以用本机的 Magpie，也可以填自己的地址和 API Key；
//! Key 只存在系统钥匙串里。

use std::{path::PathBuf, process::Stdio};

use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use tokio::{io::AsyncWriteExt, process::Command};

use crate::store::{KEYRING_SERVICE, Store};

const SETTING: &str = "ai_models";
const MAGPIE: &str = "magpie";
const CUSTOM: &str = "custom";
/// 文本模型最多填几个，前面的失败了换下一个
const MAX_MODELS: usize = 2;

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Choice {
    /// magpie 或 custom
    source: String,
    /// 自己填的接口地址
    #[serde(default)]
    base: String,
    /// 依次尝试
    models: Vec<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(default)]
struct Config {
    judge: Choice,
    text: Choice,
}

impl Default for Config {
    fn default() -> Self {
        let magpie = |models: &[&str]| Choice {
            source: MAGPIE.into(),
            base: String::new(),
            models: models.iter().map(|m| m.to_string()).collect(),
        };
        Self {
            judge: magpie(&["typesafe/jev-latest"]),
            text: magpie(&["workbuddy-ai/kimi-k3.2-flash", "workbuddy-ai/hy4.1-flash"]),
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum Kind {
    Judge,
    Text,
}

impl Kind {
    fn name(self) -> &'static str {
        match self {
            Self::Judge => "judge",
            Self::Text => "text",
        }
    }

    fn account(self) -> &'static str {
        match self {
            Self::Judge => "ai-judge",
            Self::Text => "ai-text",
        }
    }

    fn has_key(self) -> &'static str {
        match self {
            Self::Judge => "ai_judge_has_key",
            Self::Text => "ai_text_has_key",
        }
    }

    fn entry(self) -> Result<keyring::Entry, String> {
        keyring::Entry::new(KEYRING_SERVICE, self.account())
            .map_err(|e| format!("无法访问系统钥匙串：{e}"))
    }
}

#[derive(Debug, Serialize)]
pub struct Shown {
    #[serde(flatten)]
    choice: Choice,
    has_key: bool,
}

#[derive(Debug, Serialize)]
pub struct Status {
    judge: Shown,
    text: Shown,
    /// 这台电脑上有没有 Magpie
    magpie: bool,
}

/// 一个模型从开始记录到现在用了多少 Token
#[derive(Debug, PartialEq, Serialize)]
pub struct Spent {
    /// judge 或 text
    kind: String,
    model: String,
    calls: i64,
    input: i64,
    output: i64,
}

impl Store {
    fn add_tokens(&self, kind: Kind, model: &str, input: i64, output: i64) -> Result<(), String> {
        self.with(|c| {
            c.execute(
                "insert into token_use (kind, model, input, output) values (?1, ?2, ?3, ?4)",
                rusqlite::params![kind.name(), model, input, output],
            )
        })?;
        Ok(())
    }

    pub fn tokens(&self) -> Result<Vec<Spent>, String> {
        self.with(|c| {
            c.prepare(
                "select kind, model, count(*) as calls, sum(input) as input, sum(output) as output
                 from token_use group by kind, model order by kind, model",
            )?
            .query_map([], |r| {
                Ok(Spent {
                    kind: r.get("kind")?,
                    model: r.get("model")?,
                    calls: r.get("calls")?,
                    input: r.get("input")?,
                    output: r.get("output")?,
                })
            })?
            .collect()
        })
    }

    fn ai_config(&self) -> Result<Config, String> {
        let Some(text) = self.setting(SETTING)? else {
            return Ok(Config::default());
        };
        serde_json::from_str(&text).map_err(|e| format!("模型设置无法识别：{e}"))
    }

    /// 正在用的判断模型和文本模型，给流程图显示
    pub fn ai_names(&self) -> Result<(String, Vec<String>), String> {
        let config = self.ai_config()?;
        Ok((config.judge.models.concat(), config.text.models))
    }
}

pub fn status(store: &Store) -> Result<Status, String> {
    let config = store.ai_config()?;
    let shown = |kind: Kind, choice: Choice| -> Result<Shown, String> {
        Ok(Shown {
            choice,
            has_key: store.setting(kind.has_key())?.as_deref() == Some("1"),
        })
    };
    Ok(Status {
        judge: shown(Kind::Judge, config.judge)?,
        text: shown(Kind::Text, config.text)?,
        magpie: magpie().is_ok(),
    })
}

/// 没有加密的地址只允许是本机
fn is_local(base: &str) -> bool {
    ["http://127.0.0.1", "http://localhost"].iter().any(|h| {
        let rest = base.strip_prefix(h);
        rest.is_some_and(|r| r.is_empty() || r.starts_with([':', '/']))
    })
}

fn clean_base(base: &str) -> Result<String, String> {
    let mut base = base.trim().trim_end_matches('/');
    // 常有人把完整的接口地址贴进来
    for tail in ["/chat/completions", "/systemone", "/models"] {
        base = base.strip_suffix(tail).unwrap_or(base);
    }
    if !base.chars().all(|c| c.is_ascii_graphic()) || base.contains(['"', '\\', '@']) {
        return Err("接口地址里有不该有的字符".into());
    }
    let secure = base.strip_prefix("https://").is_some_and(|r| !r.is_empty());
    // 阿里云百炼的 /api/v1 是另一套格式，这里用的接口都在 /compatible-mode/v1 下
    if let Some(host) = base.strip_suffix("/api/v1")
        && secure
        && host.ends_with(".aliyuncs.com")
    {
        return Ok(format!("{host}/compatible-mode/v1"));
    }
    if secure || is_local(base) {
        Ok(base.into())
    } else {
        Err("接口地址要以 https:// 开头，本机的可以用 http://localhost".into())
    }
}

/// 地址和密钥取自 Magpie 为 Pi 写的配置，不另存一份。
fn magpie() -> Result<(String, String), String> {
    let missing = "没有找到本机的 Magpie，请到“设置 › 模型”里填接口地址和 API Key";
    let home = std::env::var_os("HOME").or_else(|| std::env::var_os("USERPROFILE"));
    let path = PathBuf::from(home.unwrap_or_default()).join(".pi/agent/models.json");
    let text = std::fs::read_to_string(path).map_err(|_| missing.to_string())?;
    let config: Value = serde_json::from_str(&text).map_err(|_| missing.to_string())?;
    let magpie = &config["providers"]["magpie"];
    let field = |name: &str| magpie[name].as_str().map(str::to_owned).ok_or(missing);
    let base = field("baseUrl")?;
    if !is_local(&base) {
        return Err("Magpie 地址不是本机，已停止发送".into());
    }
    Ok((base, field("apiKey")?))
}

struct Endpoint {
    /// 用量记在这里
    store: Store,
    kind: Kind,
    /// 报错时怎么称呼它
    name: &'static str,
    base: String,
    key: String,
    models: Vec<String>,
}

impl Endpoint {
    /// key 是刚填的；没填就用存着的
    fn new(store: &Store, kind: Kind, choice: &Choice, key: Option<&str>) -> Result<Self, String> {
        let models = choice.models.clone();
        if choice.source == MAGPIE {
            let (base, key) = magpie()?;
            return Ok(Self {
                store: store.clone(),
                kind,
                name: "Magpie",
                base,
                key,
                models,
            });
        }
        let key = match key {
            Some(key) => key.to_owned(),
            None if store.setting(kind.has_key())?.as_deref() == Some("1") => kind
                .entry()?
                .get_password()
                .map_err(|e| format!("读取 API Key 失败：{e}"))?,
            None => String::new(),
        };
        Ok(Self {
            store: store.clone(),
            kind,
            name: "模型接口",
            base: choice.base.clone(),
            key,
            models,
        })
    }

    /// 记不上只留一条日志，不影响这次调用
    fn record(&self, model: &str, usage: &Value) {
        // 判断模型和文本模型的叫法不同
        let count = |a: &str, b: &str| usage[a].as_i64().or(usage[b].as_i64());
        let input = count("input_tokens", "prompt_tokens");
        let output = count("output_tokens", "completion_tokens");
        if input.is_none() && output.is_none() {
            return;
        }
        let (input, output) = (input.unwrap_or(0), output.unwrap_or(0));
        if let Err(e) = self.store.add_tokens(self.kind, model, input, output) {
            eprintln!("用量没有记上：{e}");
        }
    }

    /// 有正文就用 POST，没有就用 GET
    async fn send(
        &self,
        path: &str,
        body: Option<&Value>,
        seconds: u32,
    ) -> Result<tokio::process::Child, String> {
        // 密钥和正文从标准输入传给 curl，不会出现在进程列表里
        let quote = |s: &str| s.replace('\\', "\\\\").replace('"', "\\\"");
        let mut config = format!(
            "silent\nno-buffer\nmax-time = {seconds}\nurl = \"{}{path}\"\nheader = \"Content-Type: application/json\"\n",
            quote(&self.base),
        );
        // 状态码接在正文后面，单独一行
        config += "write-out = \"\\n%{http_code}\"\n";
        if cfg!(windows) {
            config += "ssl-revoke-best-effort\n";
        }
        if is_local(&self.base) {
            config += "noproxy = \"*\"\n";
        }
        if !self.key.is_empty() {
            config += &format!("header = \"Authorization: Bearer {}\"\n", quote(&self.key));
        }
        if let Some(body) = body {
            config += &format!("data = \"{}\"\n", quote(&body.to_string()));
        }
        let name = self.name;
        let failed = |e: std::io::Error| format!("无法调用{name}：{e}");
        let curl = if cfg!(windows) {
            "curl.exe"
        } else {
            "/usr/bin/curl"
        };
        let mut command = Command::new(curl);
        #[cfg(windows)]
        command.creation_flags(0x0800_0000); // 不弹出命令行窗口
        let mut child = command
            .args(["-q", "-K", "-"])
            .stdin(Stdio::piped())
            .stdout(Stdio::piped())
            .stderr(Stdio::null())
            .kill_on_drop(true)
            .spawn()
            .map_err(failed)?;
        let mut stdin = child.stdin.take().ok_or("无法调用模型")?;
        stdin.write_all(config.as_bytes()).await.map_err(failed)?;
        drop(stdin);
        Ok(child)
    }

    fn offline(&self) -> String {
        if self.name == "Magpie" {
            "连不上 Magpie，请确认它正在运行".into()
        } else {
            "连不上模型接口，请检查地址和网络".into()
        }
    }

    async fn call(&self, path: &str, body: Option<Value>) -> Result<Value, String> {
        let name = self.name;
        let model = body.as_ref().and_then(|b| b["model"].as_str());
        let model = model.unwrap_or_default().to_owned();
        let child = self.send(path, body.as_ref(), 60).await?;
        let output = child.wait_with_output().await;
        let output = output.map_err(|e| format!("无法调用{name}：{e}"))?;
        if !output.status.success() {
            return Err(self.offline());
        }
        let text = String::from_utf8_lossy(&output.stdout);
        let (text, status) = text.rsplit_once('\n').unwrap_or((&text, ""));
        let reply = read_reply(name, status.parse().unwrap_or(0), text)?;
        self.record(&model, &reply["usage"]);
        Ok(reply)
    }

    /// 边写边把到目前为止的全文交给 show，最后返回全文
    async fn stream(
        &self,
        mut body: Value,
        show: &mut (dyn FnMut(&str) + Send),
    ) -> Result<String, String> {
        use tokio::io::AsyncBufReadExt;
        body["stream"] = json!(true);
        body["stream_options"] = json!({ "include_usage": true });
        let mut child = self.send("/chat/completions", Some(&body), 180).await?;
        let stdout = child.stdout.take().ok_or("无法调用模型")?;
        let mut lines = tokio::io::BufReader::new(stdout).lines();
        let (mut text, mut usage) = (String::new(), Value::Null);
        // 不是流式格式的内容：报错，和最后一行状态码
        let mut rest: Vec<String> = Vec::new();
        while let Some(line) = lines.next_line().await.map_err(|_| self.offline())? {
            let Some(data) = line.strip_prefix("data:") else {
                rest.push(line);
                continue;
            };
            let Ok(part) = serde_json::from_str::<Value>(data) else {
                continue;
            };
            if !part["error"].is_null() {
                read_reply(self.name, 0, data)?;
            }
            if part["usage"].is_object() {
                usage = part["usage"].clone();
            }
            if let Some(more) = part["choices"][0]["delta"]["content"].as_str()
                && !more.is_empty()
            {
                text += more;
                show(&text);
            }
        }
        let ended = child.wait().await.is_ok_and(|s| s.success());
        self.record(body["model"].as_str().unwrap_or_default(), &usage);
        if !ended {
            return Err(self.offline());
        }
        if text.trim().is_empty() {
            let status = rest.pop().and_then(|s| s.trim().parse().ok()).unwrap_or(0);
            let reply = rest.join("\n");
            if !reply.trim().is_empty() {
                read_reply(self.name, status, &reply)?;
            }
            return Err("模型没有写出回答，请重试".into());
        }
        Ok(text)
    }

    /// 真的问一次，确认能用；内容固定，不含任何消息
    async fn test(&self, kind: Kind) -> Result<(), String> {
        for model in &self.models {
            let ok = match kind {
                Kind::Judge => {
                    let question = json!({ "ok": {
                        "type": "noul", "instructions": "Is this message a greeting?",
                        "criteria": { "true": "A greeting", "false": "Anything else" },
                    } });
                    let body = json!({ "model": model, "state": { "messages": ["你好"] }, "questions": question });
                    let reply = self.call("/systemone", Some(body)).await;
                    reply.map(|r| r["answers"]["ok"]["noul"].is_number())
                }
                Kind::Text => {
                    let body = json!({
                        "model": model, "stream": false, "max_tokens": 3000,
                        "messages": [{ "role": "user", "content": "只回复两个字：可以" }],
                    });
                    let reply = self.call("/chat/completions", Some(body)).await;
                    reply.map(|r| {
                        let text = r["choices"][0]["message"]["content"].as_str();
                        text.is_some_and(|t| !t.trim().is_empty())
                    })
                }
            };
            match ok {
                Ok(true) => {}
                Ok(false) => return Err(format!("{model} 没有给出能用的回答")),
                Err(e) => return Err(format!("{model}：{e}")),
            }
        }
        Ok(())
    }
}

/// 各家报错的写法不同，有的只看状态码才知道失败
fn read_reply(name: &str, status: u16, text: &str) -> Result<Value, String> {
    let reply: Option<Value> = serde_json::from_str(text).ok();
    let body = reply.as_ref().unwrap_or(&Value::Null);
    let error = [&body["error"], &body["detail"]]
        .into_iter()
        .find(|e| !e.is_null());
    if error.is_none() && status < 400 {
        return reply.ok_or_else(|| format!("{name}返回的内容无法识别，请检查地址"));
    }
    let error = error.unwrap_or(body);
    let message = error["message"].as_str().or(error.as_str());
    let message: String = message.unwrap_or("原因未知").chars().take(300).collect();
    Err(match status {
        401 | 403 => format!("API Key 不对，或没有权限用这个模型：{message}"),
        404 => format!("没有找到这个接口或模型，请检查接口地址和模型名：{message}"),
        _ => format!("模型调用失败：{message}"),
    })
}

/// 检查填的内容；自己的接口还要确认 Key 是给这个地址用的
fn check(
    store: &Store,
    kind: Kind,
    mut choice: Choice,
    key: Option<String>,
) -> Result<(Choice, Option<String>), String> {
    choice.models = choice.models.iter().map(|m| m.trim().to_owned()).collect();
    choice.models.retain(|m| !m.is_empty());
    choice.models.dedup();
    let limit = if kind == Kind::Judge { 1 } else { MAX_MODELS };
    choice.models.truncate(limit);
    if choice.models.iter().any(|m| m.chars().count() > 200) {
        return Err("模型名太长".into());
    }
    if choice.source == MAGPIE {
        choice.base.clear();
        return Ok((choice, None));
    }
    if choice.source != CUSTOM {
        return Err("没有这种来源".into());
    }
    choice.base = clean_base(&choice.base)?;
    let key = key.map(|k| k.trim().to_owned()).filter(|k| !k.is_empty());
    if key
        .as_ref()
        .is_some_and(|k| !k.chars().all(|c| c.is_ascii_graphic()))
    {
        return Err("API Key 里有空格或中文，请重新复制".into());
    }
    let config = store.ai_config()?;
    let saved = match kind {
        Kind::Judge => config.judge,
        Kind::Text => config.text,
    };
    let has_key = store.setting(kind.has_key())?.as_deref() == Some("1");
    // 存着的 Key 不能发给另一个地址
    if key.is_none() && has_key && saved.base != choice.base {
        return Err("换了接口地址，要重新填 API Key".into());
    }
    if key.is_none() && !has_key && !is_local(&choice.base) {
        return Err("请填 API Key".into());
    }
    Ok((choice, key))
}

/// 试过能用才保存
pub async fn save(
    store: &Store,
    kind: Kind,
    choice: Choice,
    key: Option<String>,
) -> Result<Status, String> {
    let (choice, key) = check(store, kind, choice, key)?;
    if choice.models.is_empty() {
        return Err("请填模型名".into());
    }
    let endpoint = Endpoint::new(store, kind, &choice, key.as_deref())?;
    endpoint.test(kind).await?;
    if choice.source == CUSTOM {
        if let Some(key) = &key {
            kind.entry()?
                .set_password(key)
                .map_err(|e| format!("API Key 写入钥匙串失败：{e}"))?;
            store.set_setting(kind.has_key(), "1")?;
        }
    } else if store.setting(kind.has_key())?.as_deref() == Some("1") {
        // 地址已经不留了，Key 也一起清掉
        let _ = kind.entry()?.delete_credential();
        store.set_setting(kind.has_key(), "0")?;
    }
    let mut config = store.ai_config()?;
    match kind {
        Kind::Judge => config.judge = choice,
        Kind::Text => config.text = choice,
    }
    let text = serde_json::to_string(&config).map_err(|e| e.to_string())?;
    store.set_setting(SETTING, &text)?;
    status(store)
}

/// 这个接口有哪些模型可以选
pub async fn list(
    store: &Store,
    kind: Kind,
    choice: Choice,
    key: Option<String>,
) -> Result<Vec<String>, String> {
    let (choice, key) = check(store, kind, choice, key)?;
    let endpoint = Endpoint::new(store, kind, &choice, key.as_deref())?;
    let reply = endpoint.call("/models", None).await?;
    let all = reply["data"].as_array().into_iter().flatten();
    Ok(all
        .filter_map(|m| m["id"].as_str().map(str::to_owned))
        .collect())
}

/// 按当前设置准备好的两类模型
pub struct Gateway {
    judge: Endpoint,
    text: Endpoint,
}

impl Gateway {
    /// 真实模型的测试用：设了 INSIGHT_JUDGE_BASE、_MODEL、_KEY 就换成那个判断模型
    #[cfg(test)]
    pub fn for_real_tests() -> Self {
        let store = Store::in_memory();
        let mut gateway = Self::load(&store).unwrap();
        if let Ok(base) = std::env::var("INSIGHT_JUDGE_BASE") {
            let choice = Choice {
                source: CUSTOM.into(),
                base: clean_base(&base).unwrap(),
                models: vec![std::env::var("INSIGHT_JUDGE_MODEL").unwrap()],
            };
            let key = std::env::var("INSIGHT_JUDGE_KEY").unwrap();
            gateway.judge = Endpoint::new(&store, Kind::Judge, &choice, Some(&key)).unwrap();
            if let Ok(model) = std::env::var("INSIGHT_TEXT_MODEL") {
                let choice = Choice {
                    models: vec![model],
                    ..choice
                };
                gateway.text = Endpoint::new(&store, Kind::Text, &choice, Some(&key)).unwrap();
            }
        }
        gateway
    }

    pub fn load(store: &Store) -> Result<Self, String> {
        let config = store.ai_config()?;
        Ok(Self {
            judge: Endpoint::new(store, Kind::Judge, &config.judge, None)?,
            text: Endpoint::new(store, Kind::Text, &config.text, None)?,
        })
    }

    pub fn writers(&self) -> &[String] {
        &self.text.models
    }

    /// 正文里不用写模型名
    pub async fn decide(&self, mut body: Value) -> Result<Value, String> {
        body["model"] = json!(self.judge.models.first().ok_or("还没有设置判断模型")?);
        self.judge.call("/systemone", Some(body)).await
    }

    /// 有的模型默认先思考再写，问答等不起；各家的开关不同，别家的接口不认识就不带
    fn no_thinking(&self, mut body: Value) -> Value {
        if self.text.base.contains(".aliyuncs.com") {
            body["enable_thinking"] = json!(false);
        } else if self.text.name == "Magpie" {
            body["reasoning_effort"] = json!("low");
        }
        body
    }

    pub async fn quick(&self, body: Value) -> Result<Value, String> {
        self.chat(self.no_thinking(body)).await
    }

    pub async fn stream(
        &self,
        body: Value,
        show: &mut (dyn FnMut(&str) + Send),
    ) -> Result<String, String> {
        self.text.stream(self.no_thinking(body), show).await
    }

    pub async fn chat(&self, body: Value) -> Result<Value, String> {
        self.text.call("/chat/completions", Some(body)).await
    }
}

#[cfg(test)]
mod tests {
    use tokio::{
        io::{AsyncBufReadExt, AsyncReadExt, BufReader},
        net::TcpListener,
    };

    use super::*;

    fn custom(base: &str, models: &[&str]) -> Choice {
        Choice {
            source: CUSTOM.into(),
            base: base.into(),
            models: models.iter().map(|m| m.to_string()).collect(),
        }
    }

    #[test]
    fn addresses_must_be_secure_or_local() {
        for (typed, saved) in [
            (
                " https://api.typesafe.ai/v1/ ",
                "https://api.typesafe.ai/v1",
            ),
            ("https://a.cn/v1/chat/completions", "https://a.cn/v1"),
            ("http://localhost:3425/v1", "http://localhost:3425/v1"),
            (
                "https://ws-1.cn-beijing.maas.aliyuncs.com/api/v1/",
                "https://ws-1.cn-beijing.maas.aliyuncs.com/compatible-mode/v1",
            ),
            ("https://a.cn/api/v1", "https://a.cn/api/v1"),
        ] {
            assert_eq!(clean_base(typed).unwrap(), saved);
        }
        for bad in [
            "http://a.cn/v1",
            "http://localhost.a.cn/v1",
            "http://127.0.0.1@a.cn",
            "https://",
            "https://a.cn/\"\nurl",
            "",
        ] {
            assert!(clean_base(bad).is_err(), "{bad}");
        }
    }

    #[test]
    fn failures_say_what_went_wrong() {
        let read = |status, text| read_reply("模型接口", status, text);
        // 阿里云填错地址时只有 code 和 message
        let wrong = read(404, r#"{"code":"NotFound","message":"Api not found."}"#).unwrap_err();
        assert!(wrong.contains("接口地址") && wrong.contains("Api not found."));
        assert!(read(404, "").unwrap_err().contains("接口地址"));
        let key = read(401, r#"{"error":{"message":"Invalid API-key"}}"#).unwrap_err();
        assert!(key.contains("API Key") && key.contains("Invalid API-key"));
        assert!(
            read(200, r#"{"error":"busy"}"#)
                .unwrap_err()
                .contains("busy")
        );
        assert!(read(200, "<html>").unwrap_err().contains("无法识别"));
        assert!(read(200, r#"{"error":null,"message":"ok","answers":{}}"#).is_ok());
    }

    #[test]
    fn a_saved_key_never_goes_to_another_address() {
        let store = Store::in_memory();
        assert_eq!(store.ai_config().unwrap(), Config::default());
        let text = |base: &str, key: Option<&str>| {
            let choice = custom(base, &[" m ", "", "m"]);
            check(&store, Kind::Text, choice, key.map(str::to_owned))
        };
        assert!(text("https://a.cn", None).is_err(), "没有 Key");
        assert!(text("https://a.cn", Some("中文")).is_err());
        assert_eq!(text("https://a.cn", Some("k")).unwrap().0.models, ["m"]);
        assert!(
            text("http://localhost:1", None).is_ok(),
            "本机的可以没有 Key"
        );

        let config = Config {
            text: custom("https://a.cn", &["m"]),
            ..Config::default()
        };
        let saved = serde_json::to_string(&config).unwrap();
        store.set_setting(SETTING, &saved).unwrap();
        store.set_setting(Kind::Text.has_key(), "1").unwrap();
        assert!(text("https://a.cn/", None).is_ok());
        assert!(text("https://b.cn", None).unwrap_err().contains("重新填"));
        assert!(text("http://localhost:1", None).is_err());
    }

    /// 假接口：按路径回答，记下收到的请求头
    #[tokio::test]
    async fn custom_endpoints_are_tried_before_saving() {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let base = format!("http://{}/v1", listener.local_addr().unwrap());
        let server = tokio::spawn(async move {
            let mut seen = Vec::new();
            for _ in 0..5 {
                let (stream, _) = listener.accept().await.unwrap();
                let mut stream = BufReader::new(stream);
                let (mut head, mut size) = (String::new(), 0);
                loop {
                    let mut line = String::new();
                    stream.read_line(&mut line).await.unwrap();
                    if let Some(n) = line.to_lowercase().strip_prefix("content-length:") {
                        size = n.trim().parse().unwrap();
                    }
                    if line.trim().is_empty() {
                        break;
                    }
                    head += &line;
                }
                let mut body = vec![0; size];
                stream.read_exact(&mut body).await.unwrap();
                let body = String::from_utf8(body).unwrap();
                let reply = if head.contains("/models") {
                    r#"{"data":[{"id":"a"},{"id":"b"}]}"#
                } else if body.contains("\"bad\"") {
                    r#"{"error":{"message":"no such model"}}"#
                } else if head.contains("/systemone") {
                    r#"{"answers":{"ok":{"noul":0.9}},"usage":{"input_tokens":301,"output_tokens":20}}"#
                } else {
                    r#"{"choices":[{"message":{"content":"可以"}}],"usage":{"prompt_tokens":112,"completion_tokens":23}}"#
                };
                let text = format!(
                    "HTTP/1.1 200 OK\r\ncontent-length: {}\r\nconnection: close\r\n\r\n{reply}",
                    reply.len()
                );
                stream.get_mut().write_all(text.as_bytes()).await.unwrap();
                seen.push(head);
            }
            seen
        });
        let store = Store::in_memory();
        let found = list(&store, Kind::Text, custom(&base, &[]), None).await;
        assert_eq!(found.unwrap(), ["a", "b"]);
        save(&store, Kind::Judge, custom(&base, &["jev"]), None)
            .await
            .unwrap();
        // 第二个不能用，整个不保存
        let failed = save(&store, Kind::Text, custom(&base, &["a", "bad"]), None).await;
        assert!(failed.unwrap_err().contains("no such model"));
        assert_eq!(store.ai_config().unwrap().text, Config::default().text);
        assert_eq!(store.ai_names().unwrap().0, "jev");
        // 填的 Key 要带上
        let endpoint = Endpoint::new(&store, Kind::Text, &custom(&base, &["a"]), Some("k\"1"));
        endpoint.unwrap().test(Kind::Text).await.unwrap();
        // 列模型和失败的不算
        let tokens = store.tokens().unwrap();
        let shown: Vec<_> = tokens
            .iter()
            .map(|s| {
                (
                    s.kind.as_str(),
                    s.model.as_str(),
                    s.calls,
                    s.input,
                    s.output,
                )
            })
            .collect();
        assert_eq!(
            shown,
            [("judge", "jev", 1, 301, 20), ("text", "a", 2, 224, 46)]
        );
        let seen = server.await.unwrap();
        assert!(!seen[0].contains("Authorization") && seen[0].starts_with("GET /v1/models"));
        assert!(
            seen[4].contains("Authorization: Bearer k\"1"),
            "{}",
            seen[4]
        );
    }

    #[tokio::test]
    #[ignore = "需要正在运行的 Magpie"]
    async fn magpie_still_works() {
        let store = Store::in_memory();
        let config = Config::default();
        for (kind, choice) in [(Kind::Judge, config.judge), (Kind::Text, config.text)] {
            println!(
                "{kind:?} models {}",
                list(&store, kind, choice.clone(), None)
                    .await
                    .unwrap()
                    .len()
            );
            save(&store, kind, choice, None).await.unwrap();
        }
    }
}

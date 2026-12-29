//! 飞书 CLI：找到它、登录、换账号。
//!
//! 默认沿用本机飞书 CLI 已有的登录。在 Insight 里登录时用数据目录下单独的 lark 目录，
//! 先在 lark-new 里走完，成功了才换过来，中途取消不影响现在的。
//! 目录虽然分开，飞书 CLI 却把令牌和应用密钥按“应用 + 人”存在同一处，
//! 所以和终端用同一个应用时，不能改它的密钥、不能少要权限、也不能替它退出。

use std::{
    fs,
    path::{Path, PathBuf},
    process::Stdio,
    sync::{Mutex, RwLock},
    time::Duration,
};

use serde::Serialize;
use serde_json::{Value, json};
use tauri::{AppHandle, Manager, async_runtime::JoinHandle};
use tokio::{
    io::{AsyncBufReadExt, AsyncWriteExt, BufReader},
    process::Command,
    time::timeout,
};

use crate::{feishu::Feishu, store::Store};

const SETTING: &str = "feishu_login";
const OWN_LOGIN: &str = "own";
const HOME_ENV: &str = "LARKSUITE_CLI_CONFIG_DIR";
const QUICK: Duration = Duration::from_secs(40);
/// 飞书给的确认链接 10 分钟有效
const CONFIRM: Duration = Duration::from_secs(11 * 60);

/// 读消息、读群和群成员要用的权限
const SCOPES: [(&str, &str); 5] = [
    ("im:chat:read", "读取聊天列表"),
    ("im:chat.members:read", "读取群成员"),
    ("im:message:readonly", "读取消息"),
    ("im:message.p2p_msg:get_as_user", "读取单聊消息"),
    ("im:message.group_msg:get_as_user", "读取群聊消息"),
];

/// 用哪个登录目录；None 是本机飞书 CLI 自己的
static OWN: RwLock<Option<PathBuf>> = RwLock::new(None);

fn user_home() -> PathBuf {
    let home = std::env::var_os("HOME").or_else(|| std::env::var_os("USERPROFILE"));
    home.map(PathBuf::from).unwrap_or_default()
}

fn find() -> Result<PathBuf, String> {
    // 从启动台打开的应用没有 node，直接用包里的原生程序
    let name = format!("lark-cli{}", std::env::consts::EXE_SUFFIX);
    let package = Path::new("node_modules/@larksuite/cli/bin").join(&name);
    let mut places = Vec::new();
    if let Ok(exe) = std::env::current_exe() {
        places.push(exe.with_file_name(&name));
    }
    places.push(user_home().join(".bun/install/global").join(&package));
    places.push(Path::new("/opt/homebrew/lib").join(&package));
    places.push(Path::new("/usr/local/lib").join(&package));
    if let Some(roaming) = std::env::var_os("APPDATA") {
        places.push(PathBuf::from(roaming).join("npm").join(&package));
    }
    let found = places.into_iter().find(|p| p.is_file());
    found.ok_or_else(|| "找不到飞书 CLI，请先安装 @larksuite/cli".into())
}

#[derive(Debug, Clone)]
struct Cli {
    exe: PathBuf,
    home: Option<PathBuf>,
}

impl Cli {
    fn current() -> Result<Self, String> {
        let home = OWN.read().map_err(|_| "飞书登录状态不可用")?.clone();
        Ok(Self { exe: find()?, home })
    }

    fn command(&self) -> Command {
        let mut command = Command::new(&self.exe);
        if let Some(home) = &self.home {
            command.env(HOME_ENV, home);
        }
        #[cfg(windows)]
        command.creation_flags(0x0800_0000); // 不弹出命令行窗口
        command.stdin(Stdio::null()).kill_on_drop(true);
        command
    }

    /// 成功返回输出的 JSON，失败返回飞书给的原因
    async fn run(&self, args: &[&str], limit: Duration) -> Result<Value, String> {
        let output = timeout(limit, self.command().args(args).output())
            .await
            .map_err(|_| "飞书没有回应，请重试")?
            .map_err(|e| format!("无法运行飞书 CLI：{e}"))?;
        if output.status.success() {
            return Ok(serde_json::from_slice(&output.stdout).unwrap_or_default());
        }
        Err(reason(&output.stderr))
    }

    async fn account(&self) -> Account {
        let limit = QUICK;
        let reply = self.run(&["auth", "status"], limit).await;
        Account::read(reply.unwrap_or_default())
    }
}

fn reason(stderr: &[u8]) -> String {
    let text = String::from_utf8_lossy(stderr);
    let reply: Value = serde_json::from_str(&text).unwrap_or_default();
    let message = reply["error"]["message"].as_str().unwrap_or(text.trim());
    if message.is_empty() {
        "飞书 CLI 没有说明原因".into()
    } else {
        message.chars().take(300).collect()
    }
}

/// 给读消息的代码用：已经带上该用的登录
pub fn command() -> Result<Command, String> {
    Ok(Cli::current()?.command())
}

/// 启动时调用
pub fn restore(store: &Store) -> Result<(), String> {
    let own = store.setting(SETTING)?.as_deref() == Some(OWN_LOGIN);
    set_home(own.then(|| store.dir.join("lark")))
}

fn set_home(home: Option<PathBuf>) -> Result<(), String> {
    *OWN.write().map_err(|_| "飞书登录状态不可用")? = home;
    Ok(())
}

/// 问答另外要用的权限；没有也不影响记任务
const ASK_SCOPES: [(&str, &str); 6] = [
    ("search:docs:read", "搜索文档"),
    ("docx:document:readonly", "读取文档"),
    ("docs:document.media:download", "读取文档里的图片"),
    ("wiki:node:read", "读取知识库"),
    ("search:message", "搜索聊天记录"),
    ("contact:user.basic_profile:readonly", "读取同事姓名"),
];

#[derive(Debug, Default, PartialEq)]
struct Account {
    app: String,
    user: String,
    user_id: String,
    ready: bool,
    lacking: Vec<&'static str>,
    ask_lacking: Vec<&'static str>,
    /// 已经有的权限，空格隔开
    scopes: String,
}

impl Account {
    fn read(v: Value) -> Self {
        let text = |key: &str| v[key].as_str().unwrap_or_default().to_owned();
        let user_id = text("userOpenId");
        let granted: Vec<&str> = v["scope"].as_str().unwrap_or_default().split(' ').collect();
        let has = |scope: &str| {
            granted.contains(&scope)
                || (scope == "im:message:readonly" && granted.contains(&"im:message"))
        };
        let ready = !user_id.is_empty()
            && matches!(v["tokenStatus"].as_str(), Some("valid" | "needs_refresh"));
        let missing = |wanted: &[(&'static str, &'static str)]| {
            let lost = wanted.iter().filter(|(scope, _)| ready && !has(scope));
            lost.map(|(_, title)| *title).collect()
        };
        Self {
            app: text("appId"),
            user: text("userName"),
            ready,
            lacking: missing(&SCOPES),
            ask_lacking: missing(&ASK_SCOPES),
            scopes: text("scope"),
            user_id,
        }
    }
}

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct Step {
    /// app 建飞书应用，user 确认登录
    kind: &'static str,
    /// 要在浏览器里打开的网页
    url: Option<String>,
}

#[derive(Debug, Serialize)]
pub struct Status {
    /// missing 没装 CLI，no_app 没有应用，no_user 没登录或过期，ready 可以用
    state: &'static str,
    /// Insight 单独登录的；否则是本机飞书 CLI 的
    own: bool,
    app: String,
    user: String,
    /// 还缺的权限
    lacking: Vec<&'static str>,
    /// 问答还缺的权限
    ask_lacking: Vec<&'static str>,
    /// 退出后，还能改回本机飞书 CLI 的登录
    machine: bool,
    step: Option<Step>,
    error: Option<String>,
}

#[derive(Default)]
pub struct Login {
    step: Mutex<Option<Step>>,
    error: Mutex<Option<String>>,
    task: Mutex<Option<JoinHandle<()>>>,
}

/// 怎么登录
pub enum How {
    /// 沿用现在的飞书应用
    Same,
    /// 新建一个飞书应用
    New,
    /// 填已有应用的编号和密钥
    App { id: String, secret: String },
}

const LOCKED: &str = "飞书登录状态不可用";

fn machine_home() -> PathBuf {
    let set = std::env::var_os(HOME_ENV).map(PathBuf::from);
    set.unwrap_or_else(|| user_home().join(".lark-cli"))
}

fn apps(home: &Path) -> Vec<Value> {
    let text = fs::read(home.join("config.json")).unwrap_or_default();
    let config: Value = serde_json::from_slice(&text).unwrap_or_default();
    config["apps"].as_array().cloned().unwrap_or_default()
}

impl Login {
    pub async fn status(&self) -> Result<Status, String> {
        let step = self.step.lock().map_err(|_| LOCKED)?.clone();
        let error = self.error.lock().map_err(|_| LOCKED)?.clone();
        let cli = Cli::current();
        let own = OWN.read().map_err(|_| LOCKED)?.is_some();
        let account = match &cli {
            Ok(cli) => cli.account().await,
            Err(_) => Account::default(),
        };
        let state = match &cli {
            Err(_) => "missing",
            Ok(_) if account.ready => "ready",
            Ok(_) if account.app.is_empty() => "no_app",
            Ok(_) => "no_user",
        };
        let used = |a: &Value| a["users"].as_array().is_some_and(|u| !u.is_empty());
        Ok(Status {
            state,
            own,
            app: account.app,
            user: account.user,
            lacking: account.lacking,
            ask_lacking: account.ask_lacking,
            machine: own && apps(&machine_home()).iter().any(used),
            step,
            error,
        })
    }

    pub fn start(&self, app: &AppHandle, how: How) -> Result<(), String> {
        self.cancel()?;
        let exe = find()?;
        *self.step.lock().map_err(|_| LOCKED)? = Some(Step {
            kind: "app",
            url: None,
        });
        let app = app.clone();
        let task = tauri::async_runtime::spawn(async move {
            let result = replace(&app, exe, how).await;
            let login = app.state::<Login>();
            if let Ok(mut error) = login.error.lock() {
                *error = result.err();
            }
            if let Ok(mut step) = login.step.lock() {
                *step = None;
            };
        });
        *self.task.lock().map_err(|_| LOCKED)? = Some(task);
        Ok(())
    }

    pub fn cancel(&self) -> Result<(), String> {
        if let Some(task) = self.task.lock().map_err(|_| LOCKED)?.take() {
            task.abort();
        }
        *self.step.lock().map_err(|_| LOCKED)? = None;
        *self.error.lock().map_err(|_| LOCKED)? = None;
        Ok(())
    }

    /// 再打开一次确认网页
    pub fn reopen(&self) -> Result<(), String> {
        let step = self.step.lock().map_err(|_| LOCKED)?.clone();
        open_url(&step.and_then(|s| s.url).ok_or("现在没有要确认的网页")?)
    }
}

async fn replace(app: &AppHandle, exe: PathBuf, how: How) -> Result<(), String> {
    let store = app.state::<Store>();
    let from = Cli::current()?;
    let before = from.account().await;
    if let How::App { id, .. } = &how
        && apps(&machine_home())
            .iter()
            .any(|a| a["appId"] == id.trim())
    {
        return Err("终端里的飞书 CLI 正在用这个应用，请改用它的登录，或选“用现在的应用”".into());
    }
    let show = |step: Step| {
        if let Some(url) = &step.url
            && let Err(e) = open_url(url)
        {
            eprintln!("{e}");
        }
        if let Ok(mut now) = app.state::<Login>().step.lock() {
            *now = Some(step);
        }
    };
    let home = store.dir.join("lark-new");
    let source = from.home.unwrap_or_else(machine_home);
    let after = sign_in(exe, &home, &source, &before, how, show).await?;
    // 等正在进行的检查结束，不在中途换人
    let feishu = app.state::<Feishu>();
    let _pause = feishu.pause().await;
    adopt(&store, &home)?;
    if after.user_id != before.user_id {
        store.feishu_start_now()?;
    }
    feishu.clear_error();
    Ok(())
}

/// 在 home 里登录好一个账号；不碰现在用的登录
async fn sign_in(
    exe: PathBuf,
    home: &Path,
    source: &Path,
    before: &Account,
    how: How,
    show: impl Fn(Step),
) -> Result<Account, String> {
    let failed = |e: std::io::Error| format!("准备登录目录失败：{e}");
    let _ = fs::remove_dir_all(home);
    fs::create_dir_all(home).map_err(failed)?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        fs::set_permissions(home, fs::Permissions::from_mode(0o700)).map_err(failed)?;
    }
    let cli = Cli {
        exe,
        home: Some(home.to_owned()),
    };
    match how {
        How::Same => {
            let mut apps = apps(source);
            if apps.is_empty() {
                return Err("还没有飞书应用，请新建一个或填已有的".into());
            }
            for app in &mut apps {
                app["users"] = json!([]);
            }
            let text = json!({ "apps": apps }).to_string();
            fs::write(home.join("config.json"), text).map_err(failed)?;
        }
        How::App { id, secret } => set_app(&cli, id.trim(), secret.trim()).await?,
        How::New => new_app(&cli, &show).await?,
    }
    let mut scopes: Vec<&str> = SCOPES.iter().map(|(scope, _)| *scope).collect();
    // 应用没开通的先不要，免得整次登录失败；查不到就都要
    let open = cli.run(&["auth", "scopes"], QUICK).await.ok();
    let open = open.as_ref().and_then(|v| v["userScopes"].as_array());
    let usable = |scope: &str| open.is_none_or(|all| all.iter().any(|s| s == scope));
    scopes.extend(ASK_SCOPES.iter().map(|(s, _)| *s).filter(|s| usable(s)));
    scopes.push("offline_access");
    // 同一个应用再登录会换掉原来的令牌，已有的权限要一起带上
    if apps(home).iter().any(|a| a["appId"] == before.app.as_str()) {
        let had = before.scopes.split(' ').filter(|s| !s.is_empty());
        let more: Vec<&str> = had.filter(|s| !scopes.contains(s)).collect();
        scopes.extend(more);
    }
    let scopes = scopes.join(" ");
    let args = ["auth", "login", "--no-wait", "--json", "--scope", &scopes];
    let begun = cli
        .run(&args, QUICK)
        .await
        .map_err(|e| format!("飞书没有同意登录：{e}"))?;
    let field = |key: &str| begun[key].as_str().ok_or("飞书没有给出登录网页");
    let (url, code) = (field("verification_url")?, field("device_code")?);
    show(Step {
        kind: "user",
        url: Some(url.into()),
    });
    let args = ["auth", "login", "--device-code", code, "--json"];
    let done = cli.run(&args, CONFIRM).await;
    // 以实际登录状态为准：少给几个权限时，命令也可能报错
    let account = cli.account().await;
    if account.ready {
        return Ok(account);
    }
    Err(match done {
        Err(e) => format!("登录没有完成：{e}"),
        Ok(_) => "登录没有完成，请重试".into(),
    })
}

async fn set_app(cli: &Cli, id: &str, secret: &str) -> Result<(), String> {
    let plain = |s: &str| !s.is_empty() && s.chars().all(|c| c.is_ascii_graphic());
    if !id.starts_with("cli_") || !plain(id) {
        return Err("App ID 不对，应该以 cli_ 开头".into());
    }
    if !plain(secret) {
        return Err("App Secret 不对，请重新复制".into());
    }
    let failed = |e: std::io::Error| format!("无法运行飞书 CLI：{e}");
    // 密钥从标准输入传，不出现在进程列表里
    let mut child = cli
        .command()
        .args(["config", "init", "--app-id", id, "--app-secret-stdin"])
        .args(["--brand", "feishu"])
        .stdin(Stdio::piped())
        .stdout(Stdio::null())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(failed)?;
    let mut input = child.stdin.take().ok_or("无法运行飞书 CLI")?;
    let line = format!("{secret}\n");
    input.write_all(line.as_bytes()).await.map_err(failed)?;
    drop(input);
    let output = timeout(QUICK, child.wait_with_output())
        .await
        .map_err(|_| "飞书没有回应，请重试")?
        .map_err(failed)?;
    if output.status.success() {
        Ok(())
    } else {
        Err(format!("应用没有保存：{}", reason(&output.stderr)))
    }
}

async fn new_app(cli: &Cli, show: &impl Fn(Step)) -> Result<(), String> {
    let mut child = cli
        .command()
        .args(["config", "init", "--new"])
        .stdout(Stdio::null())
        .stderr(Stdio::piped())
        .spawn()
        .map_err(|e| format!("无法运行飞书 CLI：{e}"))?;
    let output = child.stderr.take().ok_or("无法运行飞书 CLI")?;
    let work = async {
        let mut lines = BufReader::new(output).lines();
        // 前面是二维码，网址单独占一行；读到结束，免得它写不出去卡住
        while let Ok(Some(line)) = lines.next_line().await {
            let line = line.trim();
            if line.starts_with("https://") {
                show(Step {
                    kind: "app",
                    url: Some(line.into()),
                });
            }
        }
        child.wait().await
    };
    let ended = timeout(CONFIRM, work)
        .await
        .map_err(|_| "等了太久没有确认，请重试")?;
    let home = cli.home.as_deref().unwrap_or(Path::new(""));
    if ended.is_ok_and(|s| s.success()) && !apps(home).is_empty() {
        Ok(())
    } else {
        Err("飞书应用没有建好，请重试".into())
    }
}

/// 换成刚登录好的
fn adopt(store: &Store, fresh: &Path) -> Result<(), String> {
    let failed = |e: std::io::Error| format!("保存登录失败：{e}");
    let (home, old) = (store.dir.join("lark"), store.dir.join("lark-old"));
    let _ = fs::remove_dir_all(&old);
    if home.exists() {
        fs::rename(&home, &old).map_err(failed)?;
    }
    fs::rename(fresh, &home).map_err(failed)?;
    let _ = fs::remove_dir_all(&old);
    store.set_setting(SETTING, OWN_LOGIN)?;
    set_home(Some(home))
}

/// 清掉这个登录存下的令牌和密钥；终端也在用的部分留着
async fn forget(cli: &Cli, terminal: &[Value]) -> Result<(), String> {
    let own = apps(cli.home.as_deref().unwrap_or(Path::new("")));
    let users = |a: &Value| -> Vec<String> {
        let all = a["users"].as_array().into_iter().flatten();
        all.filter_map(|u| u["userOpenId"].as_str().map(str::to_owned))
            .collect()
    };
    let shared: Vec<(&Value, &Value)> = own
        .iter()
        .filter_map(|a| Some((a, terminal.iter().find(|t| t["appId"] == a["appId"])?)))
        .collect();
    if own.is_empty() {
        return Ok(());
    }
    if shared.is_empty() {
        cli.run(&["config", "remove"], QUICK).await?;
    } else if shared
        .iter()
        .all(|(a, t)| !users(a).iter().any(|u| users(t).contains(u)))
    {
        cli.run(&["auth", "logout"], QUICK).await?;
    }
    Ok(())
}

/// 退出后不再读飞书。终端里的登录不动
pub async fn log_out(store: &Store) -> Result<(), String> {
    let home = store.dir.join("lark");
    if let Ok(exe) = find() {
        let cli = Cli {
            exe,
            home: Some(home.clone()),
        };
        forget(&cli, &apps(&machine_home())).await?;
    }
    if home.exists() {
        fs::remove_dir_all(&home).map_err(|e| format!("退出登录失败：{e}"))?;
    }
    store.set_setting(SETTING, OWN_LOGIN)?;
    set_home(Some(home))
}

/// 改回本机飞书 CLI 的登录
pub fn use_machine(store: &Store) -> Result<(), String> {
    store.set_setting(SETTING, "machine")?;
    set_home(None)
}

/// 只打开飞书的网页
pub fn open_url(url: &str) -> Result<(), String> {
    let rest = url.strip_prefix("https://").unwrap_or_default();
    let host = rest.split(['/', '?', '#']).next().unwrap_or_default();
    let known = ["feishu.cn", "larksuite.com"];
    if !known
        .iter()
        .any(|k| host == *k || host.ends_with(&format!(".{k}")))
    {
        return Err("这不是飞书的网页，没有打开".into());
    }
    crate::system::open_url(url)
}

#[cfg(all(test, unix))]
mod tests {
    use std::os::unix::fs::PermissionsExt;

    use super::*;

    /// 假的飞书 CLI：输出格式照 1.0.33 的来
    const FAKE: &str = r#"#!/bin/sh
H="$LARKSUITE_CLI_CONFIG_DIR"
case "$1 $2 $3" in
"auth status "*)
  if [ -f "$H/user" ]; then echo '{"appId":"cli_a","userName":"小王","userOpenId":"ou_1","tokenStatus":"valid","scope":"im:chat:read im:chat.members:read im:message im:message.p2p_msg:get_as_user"}'
  elif [ -f "$H/config.json" ]; then echo '{"appId":"cli_a","identity":"bot"}'
  else echo '{"error":{"message":"not configured"}}' >&2; exit 2; fi;;
"auth login --no-wait") echo "$6" > "$H/scope"; echo '{"verification_url":"https://accounts.feishu.cn/x","device_code":"d1"}';;
"auth login --device-code")
  if grep -q refuse "$H/config.json"; then echo '{"error":{"message":"access denied"}}' >&2; exit 3; fi
  [ "$4" = d1 ] && touch "$H/user";;
"config init --new") printf '██\n\n  https://open.feishu.cn/page/cli?user_code=1\n\n' >&2; echo '{"apps":[{"appId":"cli_a","users":[]}]}' > "$H/config.json";;
"config init --app-id") read S; echo "{\"apps\":[{\"appId\":\"$4\",\"note\":\"$S\",\"users\":[]}]}" > "$H/config.json";;
"config remove "*|"auth logout "*) echo "$1 $2" >> "$H/cleared";;
*) exit 9;;
esac
"#;

    #[tokio::test]
    async fn signing_in_leaves_the_current_login_alone_until_done() {
        let root = std::env::temp_dir().join(format!("insight-lark-{}", std::process::id()));
        let _ = fs::remove_dir_all(&root);
        fs::create_dir_all(root.join("machine")).unwrap();
        let exe = root.join("lark-cli");
        fs::write(&exe, FAKE).unwrap();
        fs::set_permissions(&exe, fs::Permissions::from_mode(0o755)).unwrap();
        let machine = root.join("machine");
        let config = r#"{"apps":[{"appId":"cli_a","users":[{"userOpenId":"ou_0"}]}]}"#;
        fs::write(machine.join("config.json"), config).unwrap();
        let fresh = root.join("lark-new");
        let steps = Mutex::new(Vec::new());
        let before = Account {
            app: "cli_a".into(),
            scopes: "calendar:old im:chat:read".into(),
            ..Account::default()
        };
        let sign = |how| {
            let show = |s: Step| steps.lock().unwrap().push((s.kind, s.url.unwrap()));
            sign_in(exe.clone(), &fresh, &machine, &before, how, show)
        };
        let asked = || fs::read_to_string(fresh.join("scope")).unwrap();

        let account = sign(How::Same).await.unwrap();
        assert_eq!((account.user.as_str(), account.ready), ("小王", true));
        assert_eq!(account.lacking, ["读取群聊消息"], "缺的权限要说出来");
        assert!(asked().contains("search:message"), "问答的权限一起要");
        assert!(
            asked().contains("calendar:old"),
            "同一个应用，原有权限不能丢"
        );
        assert_eq!(asked().matches("im:chat:read").count(), 1);
        assert!(apps(&fresh)[0]["users"].as_array().unwrap().is_empty());

        sign(How::New).await.unwrap();
        let seen: Vec<_> = steps.lock().unwrap().iter().map(|s| s.0).collect();
        assert_eq!(seen, ["user", "app", "user"]);

        let app = |id: &str, secret: &str| How::App {
            id: id.into(),
            secret: secret.into(),
        };
        assert!(sign(app("x", "s")).await.unwrap_err().contains("App ID"));
        let refused = sign(app("cli_refuse", "s")).await.unwrap_err();
        assert!(refused.contains("access denied"), "{refused}");
        sign(app(" cli_b ", " s1 ")).await.unwrap();
        assert_eq!(apps(&fresh)[0]["note"], "s1");
        assert!(!asked().contains("calendar:old"), "换了应用，不多要权限");
        let kept = fs::read_to_string(machine.join("config.json")).unwrap();
        assert_eq!(kept, config, "终端里的登录没有动");

        // 退出时，终端也在用的不能清
        let mine = root.join("mine");
        fs::create_dir_all(&mine).unwrap();
        let own = r#"{"apps":[{"appId":"cli_a","users":[{"userOpenId":"ou_1"}]}]}"#;
        fs::write(mine.join("config.json"), own).unwrap();
        let cli = Cli {
            exe: exe.clone(),
            home: Some(mine.clone()),
        };
        let app = |id: &str, user: &str| json!({ "appId": id, "users": [{ "userOpenId": user }] });
        let cleared = || fs::read_to_string(mine.join("cleared")).unwrap_or_default();
        forget(&cli, &[app("cli_a", "ou_1")]).await.unwrap();
        assert_eq!(cleared(), "", "同一个应用同一个人，什么都不清");
        forget(&cli, &[app("cli_a", "ou_2")]).await.unwrap();
        assert_eq!(cleared(), "auth logout\n", "只清自己的令牌，留着应用密钥");
        forget(&cli, &[app("cli_z", "ou_1")]).await.unwrap();
        assert_eq!(cleared(), "auth logout\nconfig remove\n");

        let mut store = Store::in_memory();
        store.dir = root.clone();
        adopt(&store, &fresh).unwrap();
        assert!(root.join("lark/user").is_file() && !fresh.exists());
        assert_eq!(*OWN.read().unwrap(), Some(root.join("lark")));
        use_machine(&store).unwrap();
        assert_eq!(*OWN.read().unwrap(), None);
        restore(&store).unwrap();
        assert_eq!(*OWN.read().unwrap(), None);
        fs::remove_dir_all(root).unwrap();
    }

    #[test]
    fn only_feishu_pages_are_opened() {
        for bad in [
            "http://open.feishu.cn/x",
            "https://feishu.cn.evil.com/x",
            "https://evilfeishu.cn/",
            "file:///etc/hosts",
        ] {
            assert!(open_url(bad).unwrap_err().contains("不是飞书"), "{bad}");
        }
    }

    /// 真的向飞书要一次登录网页，不确认就取消。只打印有没有拿到，不打印网址。
    #[tokio::test]
    #[ignore = "需要装好的飞书 CLI 和网络"]
    async fn real_login_pages_can_be_requested() {
        let root = std::env::temp_dir().join(format!("insight-lark-real-{}", std::process::id()));
        let exe = find().unwrap();
        let machine = machine_home();
        let mine = Cli {
            exe: exe.clone(),
            home: None,
        };
        let before = mine.account().await;
        for how in [How::Same, How::New] {
            let got = Mutex::new(Vec::new());
            let show = |s: Step| {
                let host = s.url.unwrap_or_default();
                let host = host.split('/').nth(2).unwrap_or_default().to_owned();
                got.lock().unwrap().push((s.kind, host));
            };
            let work = sign_in(exe.clone(), &root, &machine, &before, how, show);
            let ended = timeout(Duration::from_secs(12), work).await;
            println!(
                "pages {:?}, still waiting {}",
                got.lock().unwrap(),
                ended.is_err()
            );
        }
        let _ = fs::remove_dir_all(&root);
        let now = mine.account().await;
        println!("my login ready {}, unchanged {}", now.ready, now == before);
    }
}

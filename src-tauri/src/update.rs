//! 静默更新：后台下载新版，退出时装好，下次打开就是新版。只用于 Windows 安装包。
//!
//! 下载地址和验签公钥在 tauri.windows.conf.json；签名对不上的安装包不会装。
//! 装之前先记一笔，下次启动发现还是旧版就算失败；同一版失败两次后不再自动装，只在设置里提示。

use std::{
    sync::{Mutex, OnceLock},
    time::Duration,
};

use serde::{Deserialize, Serialize};
use tauri::{AppHandle, Manager};
use tauri_plugin_updater::{Update, UpdaterExt};

use crate::store::Store;

const TRIED: &str = "update_tried";
const MAX_TRIES: u32 = 2;
const FIRST_CHECK: Duration = Duration::from_secs(20);
const CHECK_EVERY: Duration = Duration::from_secs(4 * 3600);
const LOCKED: &str = "更新状态不可用";

/// 上次想装的版本和装过几次
#[derive(Debug, Default, Clone, PartialEq, Serialize, Deserialize)]
struct Tried {
    version: String,
    times: u32,
}

#[derive(Debug, Clone, Serialize)]
pub struct Status {
    current: String,
    /// idle 没有新版，downloading 正在下载，ready 退出时会装，blocked 自动装没成功
    state: &'static str,
    /// 新版本号
    version: Option<String>,
    error: Option<String>,
}

#[derive(Default)]
struct Now {
    state: &'static str,
    version: Option<String>,
    error: Option<String>,
    /// 下载好、验过签名的安装包
    ready: Option<(Update, Vec<u8>)>,
}

#[derive(Default)]
pub struct Updates {
    now: Mutex<Now>,
    /// 同时只查一次
    one: tokio::sync::Mutex<()>,
}

impl Store {
    fn tried(&self) -> Tried {
        let text = self.setting(TRIED).ok().flatten().unwrap_or_default();
        serde_json::from_str(&text).unwrap_or_default()
    }

    fn set_tried(&self, tried: &Tried) -> Result<(), String> {
        let text = serde_json::to_string(tried).map_err(|e| e.to_string())?;
        self.set_setting(TRIED, &text)
    }

    /// 装这一版之前记一笔
    fn note_try(&self, version: &str) -> Result<(), String> {
        let before = self.tried();
        let times = if before.version == version {
            before.times + 1
        } else {
            1
        };
        self.set_tried(&Tried {
            version: version.into(),
            times,
        })
    }

    fn gave_up(&self, version: &str) -> bool {
        let tried = self.tried();
        tried.version == version && tried.times >= MAX_TRIES
    }
}

/// 直接运行的编译产物不是装出来的，更新它会另外装一份
fn installed() -> bool {
    static INSTALLED: OnceLock<bool> = OnceLock::new();
    *INSTALLED.get_or_init(|| {
        let exe = std::env::current_exe().ok();
        exe.is_some_and(|e| e.with_file_name("uninstall.exe").is_file())
    })
}

/// 启动时调用，之后每隔几小时查一次
pub fn watch(app: &AppHandle) {
    if !installed() {
        return;
    }
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        tokio::time::sleep(FIRST_CHECK).await;
        loop {
            // 出错会记在状态里，下次照常重试
            if let Err(e) = check(&app).await {
                eprintln!("检查更新失败：{e}");
            }
            tokio::time::sleep(CHECK_EVERY).await;
        }
    });
}

async fn check(app: &AppHandle) -> Result<(), String> {
    let updates = app.state::<Updates>();
    let Ok(_one) = updates.one.try_lock() else {
        return Ok(());
    };
    let result = download(app, &updates).await;
    let mut now = updates.now.lock().map_err(|_| LOCKED)?;
    now.error = result.clone().err();
    if result.is_err() && now.state == "downloading" {
        now.state = if now.ready.is_some() { "ready" } else { "idle" };
    }
    result
}

async fn download(app: &AppHandle, updates: &Updates) -> Result<(), String> {
    let failed = |e: tauri_plugin_updater::Error| format!("没有查到更新：{e}");
    let updater = app.updater().map_err(failed)?;
    let Some(update) = updater.check().await.map_err(failed)? else {
        return Ok(());
    };
    let version = update.version.clone();
    {
        let mut now = updates.now.lock().map_err(|_| LOCKED)?;
        let same = now
            .ready
            .as_ref()
            .is_some_and(|(u, _)| u.version == version);
        if same {
            return Ok(());
        }
        now.version = Some(version.clone());
        now.state = "downloading";
    }
    let bytes = update
        .download(|_, _| {}, || {})
        .await
        .map_err(|e| format!("新版没有下载成功：{e}"))?;
    let mut now = updates.now.lock().map_err(|_| LOCKED)?;
    now.state = if app.state::<Store>().gave_up(&version) {
        "blocked"
    } else {
        "ready"
    };
    now.ready = Some((update, bytes));
    Ok(())
}

pub fn status(app: &AppHandle) -> Result<Status, String> {
    let updates = app.state::<Updates>();
    let now = updates.now.lock().map_err(|_| LOCKED)?;
    Ok(Status {
        current: app.package_info().version.to_string(),
        state: if now.state.is_empty() {
            "idle"
        } else {
            now.state
        },
        version: now.version.clone(),
        error: now.error.clone(),
    })
}

/// 设置里点“检查更新”
pub async fn look(app: &AppHandle) -> Result<Status, String> {
    if !installed() {
        return Err("这一份不是安装包装的，不能自动更新".into());
    }
    let _ = check(app).await;
    status(app)
}

/// 装上并退出。restart 是用户点了“重启更新”，装好后会重新打开
pub fn install(app: &AppHandle, restart: bool) -> Result<(), String> {
    let updates = app.state::<Updates>();
    let mut now = updates.now.lock().map_err(|_| LOCKED)?;
    // 用户自己点的，之前失败过也再试一次
    if !restart && now.state != "ready" {
        return Ok(());
    }
    let Some((update, bytes)) = now.ready.take() else {
        return Ok(());
    };
    let version = update.version.clone();
    app.state::<Store>().note_try(&version)?;
    // 成功时安装程序已经启动，这个进程会直接结束，不会返回
    let result = update
        .clone()
        .restart_after_install(restart)
        .install(&bytes);
    let failed = result.err().map(|e| format!("新版没有装上：{e}"));
    now.ready = Some((update, bytes));
    now.error = failed.clone();
    failed.map_or(Ok(()), Err)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_version_that_keeps_failing_is_left_alone() {
        let store = Store::in_memory();
        assert!(!store.gave_up("0.2.0"));
        store.note_try("0.2.0").unwrap();
        assert!(!store.gave_up("0.2.0"));
        store.note_try("0.2.0").unwrap();
        assert!(store.gave_up("0.2.0"));
        // 更新的版本重新算
        assert!(!store.gave_up("0.2.1"));
        store.note_try("0.2.1").unwrap();
        assert!(!store.gave_up("0.2.1"));
    }
}

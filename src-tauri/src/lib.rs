mod ai;
mod ask;
mod attachments;
mod feishu;
mod lark;
mod mcp;
mod moved;
mod planner;
mod store;
mod system;
mod update;

use tauri::{AppHandle, Manager, State, Theme};

use feishu::Feishu;
use mcp::Mcp;
use planner::{Project, Task, TaskDetail, TaskItem, TaskLog};
use store::Store;

const THEME_KEY: &str = "theme";

/// 浅色、深色之外的值都视为跟随系统。
fn parse_theme(value: &str) -> Option<Theme> {
    match value {
        "light" => Some(Theme::Light),
        "dark" => Some(Theme::Dark),
        _ => None,
    }
}

#[tauri::command]
fn update_status(app: AppHandle) -> Result<update::Status, String> {
    update::status(&app)
}

#[tauri::command]
async fn check_update(app: AppHandle) -> Result<update::Status, String> {
    update::look(&app).await
}

#[tauri::command]
async fn install_update(app: AppHandle) -> Result<(), String> {
    update::install(&app, true)
}

#[tauri::command]
fn load_theme(store: State<'_, Store>) -> Result<String, String> {
    Ok(store.setting(THEME_KEY)?.unwrap_or_else(|| "auto".into()))
}

#[tauri::command]
fn set_theme(app: AppHandle, store: State<'_, Store>, theme: String) -> Result<(), String> {
    store.set_setting(THEME_KEY, &theme)?;
    app.set_theme(parse_theme(&theme));
    Ok(())
}

#[tauri::command]
fn feishu_status(
    store: State<'_, Store>,
    feishu: State<'_, Feishu>,
) -> Result<feishu::Status, String> {
    feishu.status(&store)
}

#[tauri::command]
fn configure_feishu(
    store: State<'_, Store>,
    feishu: State<'_, Feishu>,
    enabled: bool,
    project_id: i64,
    flow: feishu::Flow,
) -> Result<feishu::Status, String> {
    feishu.configure(&store, enabled, project_id, &flow)?;
    feishu.status(&store)
}

#[tauri::command]
async fn sync_feishu(
    store: State<'_, Store>,
    feishu: State<'_, Feishu>,
) -> Result<feishu::Status, String> {
    feishu.sync(&store).await?;
    feishu.status(&store)
}

#[tauri::command]
async fn feishu_login_status(login: State<'_, lark::Login>) -> Result<lark::Status, String> {
    login.status().await
}

/// how：same 沿用现在的应用，new 新建应用，app 填已有应用
#[tauri::command]
fn start_feishu_login(
    app: AppHandle,
    how: String,
    id: Option<String>,
    secret: Option<String>,
) -> Result<(), String> {
    let how = match how.as_str() {
        "same" => lark::How::Same,
        "new" => lark::How::New,
        "app" => lark::How::App {
            id: id.unwrap_or_default(),
            secret: secret.unwrap_or_default(),
        },
        _ => return Err("没有这种登录方式".into()),
    };
    app.state::<lark::Login>().start(&app, how)
}

#[tauri::command]
fn cancel_feishu_login(login: State<'_, lark::Login>) -> Result<(), String> {
    login.cancel()
}

#[tauri::command]
fn open_feishu_login(login: State<'_, lark::Login>) -> Result<(), String> {
    login.reopen()
}

#[tauri::command]
async fn log_out_feishu(
    store: State<'_, Store>,
    feishu: State<'_, Feishu>,
    login: State<'_, lark::Login>,
) -> Result<(), String> {
    login.cancel()?;
    let _pause = feishu.pause().await;
    lark::log_out(&store).await
}

#[tauri::command]
async fn use_machine_feishu(
    store: State<'_, Store>,
    feishu: State<'_, Feishu>,
) -> Result<(), String> {
    let _pause = feishu.pause().await;
    lark::use_machine(&store)?;
    store.feishu_start_now()?;
    feishu.clear_error();
    Ok(())
}

#[tauri::command]
fn ai_status(store: State<'_, Store>) -> Result<ai::Status, String> {
    ai::status(&store)
}

#[tauri::command]
async fn save_ai(
    store: State<'_, Store>,
    kind: ai::Kind,
    choice: ai::Choice,
    key: Option<String>,
) -> Result<ai::Status, String> {
    ai::save(&store, kind, choice, key).await
}

#[tauri::command]
async fn list_ai_models(
    store: State<'_, Store>,
    kind: ai::Kind,
    choice: ai::Choice,
    key: Option<String>,
) -> Result<Vec<String>, String> {
    ai::list(&store, kind, choice, key).await
}

#[tauri::command]
async fn list_feishu_groups() -> Result<Vec<feishu::Chat>, String> {
    feishu::groups().await
}

#[tauri::command]
async fn mcp_status(app: AppHandle) -> Result<mcp::Status, String> {
    app.state::<Mcp>().status(&app.state::<Store>()).await
}

#[tauri::command]
async fn configure_mcp(app: AppHandle, enabled: bool, port: u16) -> Result<mcp::Status, String> {
    app.state::<Mcp>().configure(&app, enabled, port).await?;
    mcp_status(app).await
}

#[tauri::command]
async fn reset_mcp_token(app: AppHandle) -> Result<mcp::Status, String> {
    app.state::<Mcp>().reset_token(&app.state::<Store>())?;
    mcp_status(app).await
}

#[tauri::command]
fn open_feishu_event(store: State<'_, Store>, id: i64) -> Result<(), String> {
    feishu::open_event(&store, id)
}

#[tauri::command]
async fn load_feishu_talk(store: State<'_, Store>, id: i64) -> Result<Vec<feishu::Said>, String> {
    feishu::talk(&store, id).await
}

#[tauri::command]
async fn load_feishu_image(
    store: State<'_, Store>,
    message_id: String,
    key: String,
) -> Result<tauri::ipc::Response, String> {
    let bytes = feishu::talk_image(&store, &message_id, &key).await?;
    Ok(tauri::ipc::Response::new(bytes))
}

#[tauri::command]
async fn ask_feishu(
    store: State<'_, Store>,
    talk: Option<i64>,
    question: String,
    on_event: tauri::ipc::Channel<ask::Event>,
) -> Result<ask::Turn, String> {
    let tell = |event| {
        // 界面已经关掉就不用告诉它了，回答照样会存下来
        let _ = on_event.send(event);
    };
    ask::ask(&store, talk, &question, tell).await
}

#[tauri::command]
fn list_asks(store: State<'_, Store>) -> Result<Vec<ask::Talk>, String> {
    store.ask_talks()
}

#[tauri::command]
fn load_ask(store: State<'_, Store>, talk: i64) -> Result<Vec<ask::Turn>, String> {
    store.asked(talk)
}

#[tauri::command]
fn delete_ask(store: State<'_, Store>, talk: i64) -> Result<(), String> {
    store.delete_ask(talk)
}

#[tauri::command]
async fn load_ask_image(
    store: State<'_, Store>,
    token: String,
) -> Result<tauri::ipc::Response, String> {
    let bytes = ask::image(&store, &token).await?;
    Ok(tauri::ipc::Response::new(bytes))
}

#[tauri::command]
fn open_feishu_page(url: String) -> Result<(), String> {
    lark::open_url(&url)
}

#[tauri::command]
fn open_feishu_chat(store: State<'_, Store>, task_id: i64) -> Result<(), String> {
    feishu::open_chat(&store, task_id)
}

#[tauri::command]
fn list_projects(store: State<'_, Store>) -> Result<Vec<Project>, String> {
    store.projects()
}

#[tauri::command]
fn save_project(store: State<'_, Store>, project: Project) -> Result<i64, String> {
    store.save_project(&project)
}

#[tauri::command]
fn delete_project(store: State<'_, Store>, id: i64) -> Result<(), String> {
    store.delete_project(id)
}

#[tauri::command]
fn list_tasks(store: State<'_, Store>) -> Result<Vec<Task>, String> {
    store.tasks()
}

#[tauri::command]
fn save_task(store: State<'_, Store>, task: Task) -> Result<i64, String> {
    store.save_task(&task)
}

#[tauri::command]
fn set_task_parent(store: State<'_, Store>, id: i64, parent: Option<i64>) -> Result<(), String> {
    store.set_task_parent(id, parent)
}

#[tauri::command]
fn delete_task(store: State<'_, Store>, id: i64) -> Result<(), String> {
    store.delete_task(id)
}

#[tauri::command]
fn load_task_detail(store: State<'_, Store>, id: i64) -> Result<TaskDetail, String> {
    store.task_detail(id)
}

/// 图片内容，直接以二进制返回
#[tauri::command]
async fn load_attachment(store: State<'_, Store>, id: i64) -> Result<tauri::ipc::Response, String> {
    let path = store.attachment_path(id)?;
    let bytes = std::fs::read(path).map_err(|e| format!("读取附件失败：{e}"))?;
    Ok(tauri::ipc::Response::new(bytes))
}

/// 文件内容直接放在请求正文里；任务编号和文件名（写成 JSON）放在请求头
#[tauri::command]
async fn add_task_attachment(
    store: State<'_, Store>,
    request: tauri::ipc::Request<'_>,
) -> Result<i64, String> {
    const BAD: &str = "附件信息不完整";
    let header = |name: &str| {
        let value = request.headers().get(name);
        value.and_then(|v| v.to_str().ok()).ok_or(BAD)
    };
    let task_id: i64 = header("x-task")?.parse().map_err(|_| BAD)?;
    let name: String = serde_json::from_str(header("x-name")?).map_err(|_| BAD)?;
    let tauri::ipc::InvokeBody::Raw(bytes) = request.body() else {
        return Err(BAD.into());
    };
    store.add_attachment(task_id, &name, bytes)
}

#[tauri::command]
fn delete_task_attachment(store: State<'_, Store>, id: i64) -> Result<(), String> {
    store.delete_attachment(id)
}

/// 只在访达里选中，不打开：文件是别人发来的
#[tauri::command]
fn reveal_attachment(store: State<'_, Store>, id: i64) -> Result<(), String> {
    system::reveal(&store.attachment_path(id)?)
}

#[tauri::command]
fn save_task_item(store: State<'_, Store>, item: TaskItem) -> Result<i64, String> {
    store.save_task_item(&item)
}

#[tauri::command]
fn delete_task_item(store: State<'_, Store>, id: i64) -> Result<(), String> {
    store.delete_task_item(id)
}

#[tauri::command]
fn add_task_note(store: State<'_, Store>, task_id: i64, text: String) -> Result<(), String> {
    store.add_task_note(task_id, &text)
}

#[tauri::command]
fn delete_task_note(store: State<'_, Store>, id: i64) -> Result<(), String> {
    store.delete_task_note(id)
}

#[tauri::command]
fn token_use(store: State<'_, Store>) -> Result<Vec<ai::Spent>, String> {
    store.tokens()
}

#[tauri::command]
fn recent_task_logs(store: State<'_, Store>) -> Result<Vec<TaskLog>, String> {
    store.recent_logs()
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .manage(Feishu::default())
        .manage(lark::Login::default())
        .manage(Mcp::default())
        .manage(update::Updates::default())
        .plugin(tauri_plugin_updater::Builder::new().build())
        .setup(|app| {
            let dir = app.path().app_data_dir()?;
            let dir = moved::data_dir(dir);
            let store = Store::open(&dir.join("insight.db"))?;
            if let Some(theme) = store.setting(THEME_KEY)? {
                app.handle().set_theme(parse_theme(&theme));
            }
            // 上次看图中途退出时留下的临时图片
            let _ = std::fs::remove_dir_all(store.dir.join("viewing"));
            let _ = std::fs::remove_dir_all(store.dir.join(feishu::TALK_DIR));
            if let Err(e) = store.prune_attachments() {
                eprintln!("{e}");
            }
            lark::restore(&store)?;
            app.manage(store);
            let app = app.handle().clone();
            update::watch(&app);
            let handle = app.clone();
            tauri::async_runtime::spawn(async move {
                if let Err(e) = handle.state::<Mcp>().apply(&handle).await {
                    eprintln!("{e}");
                }
            });
            tauri::async_runtime::spawn(async move {
                loop {
                    // 出错会记在状态里，下次照常重试
                    if let Err(e) = app.state::<Feishu>().sync(&app.state::<Store>()).await {
                        eprintln!("飞书检查失败：{e}");
                    }
                    let flow = app.state::<Store>().feishu_flow().unwrap_or_default();
                    tokio::time::sleep(flow.interval()).await;
                }
            });
            Ok(())
        })
        .invoke_handler(tauri::generate_handler![
            update_status,
            check_update,
            install_update,
            load_theme,
            set_theme,
            feishu_status,
            feishu_login_status,
            start_feishu_login,
            cancel_feishu_login,
            open_feishu_login,
            log_out_feishu,
            use_machine_feishu,
            ai_status,
            save_ai,
            list_ai_models,
            configure_feishu,
            sync_feishu,
            list_feishu_groups,
            open_feishu_event,
            load_feishu_talk,
            load_feishu_image,
            ask_feishu,
            list_asks,
            load_ask,
            delete_ask,
            load_ask_image,
            open_feishu_page,
            open_feishu_chat,
            mcp_status,
            configure_mcp,
            reset_mcp_token,
            list_projects,
            save_project,
            delete_project,
            list_tasks,
            save_task,
            set_task_parent,
            delete_task,
            load_task_detail,
            load_attachment,
            add_task_attachment,
            delete_task_attachment,
            reveal_attachment,
            save_task_item,
            delete_task_item,
            add_task_note,
            delete_task_note,
            recent_task_logs,
            token_use,
        ])
        .build(tauri::generate_context!())
        .expect("Insight 启动失败")
        .run(|app, event| {
            if let tauri::RunEvent::Exit = event
                && let Err(e) = update::install(app, false)
            {
                eprintln!("{e}");
            }
        });
}

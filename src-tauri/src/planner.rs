//! 项目与任务。

use rusqlite::{Row, params};
use serde::{Deserialize, Serialize};

use crate::{
    attachments::{self, Attachment},
    store::Store,
};

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Project {
    /// 0 表示新建
    pub id: i64,
    pub name: String,
    pub note: String,
    pub color: String,
    pub due: Option<String>,
}

/// 验收清单里的一条
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct TaskItem {
    /// 0 表示新建
    pub id: i64,
    pub task_id: i64,
    pub text: String,
    pub done: bool,
    pub position: f64,
}

/// 过程记录：手写的备注，或由触发器写入的状态变化（内容是新状态）。
/// 最近动态里还有 created：飞书来的新任务，内容是群名，单聊为空
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct TaskLog {
    pub id: i64,
    pub task_id: i64,
    pub kind: String,
    pub text: String,
    pub created_at: String,
}

/// 任务从哪句话来：谁、在哪个平台、什么时候说的
#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct TaskMessage {
    pub id: i64,
    pub platform: String,
    pub sender: String,
    /// 群名；单聊为空
    pub chat: Option<String>,
    /// YYYY-MM-DD HH:MM
    pub sent_at: String,
    pub text: String,
    /// 模型认为要做的概率
    pub score: f64,
    /// 当时低于“把握不大”的界线
    pub unsure: bool,
    /// 来自哪场会议的第几秒；会议删掉后为空
    pub meeting_id: Option<i64>,
    pub meeting_at: Option<f64>,
}

#[derive(Debug, Serialize)]
pub struct TaskDetail {
    pub messages: Vec<TaskMessage>,
    pub attachments: Vec<Attachment>,
    pub items: Vec<TaskItem>,
    pub logs: Vec<TaskLog>,
}

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Task {
    /// 0 表示新建
    pub id: i64,
    pub project_id: i64,
    pub title: String,
    pub note: String,
    /// 忽略和归档的是 ignored、archived；库里另存在 shelf，原来的状态不丢
    pub status: String,
    pub priority: String,
    pub kind: String,
    /// 从哪里来：manual、online 或 feishu；创建后不再改变
    pub source: String,
    pub due: Option<String>,
    /// 由线上链路转来时的链路编号
    pub trace_id: Option<String>,
    /// 关联的设计画布
    pub board: Option<String>,
    /// 看板列内的顺序，越小越靠前
    pub position: f64,
    #[serde(default)]
    pub created_at: String,
    #[serde(default)]
    pub updated_at: String,
    /// 验收清单的总数与完成数，只读
    #[serde(default)]
    pub items_total: i64,
    #[serde(default)]
    pub items_done: i64,
    /// 提出人和原话，只读；手动建的没有
    #[serde(default)]
    pub sender: Option<String>,
    #[serde(default)]
    pub quote: Option<String>,
    /// 并入了哪个任务，只读；用 set_task_parent 改
    #[serde(default)]
    pub parent_id: Option<i64>,
}

/// 放到一边的两种状态，对应 shelf 字段
const SHELVES: [&str; 2] = ["ignored", "archived"];

fn project(row: &Row) -> rusqlite::Result<Project> {
    Ok(Project {
        id: row.get("id")?,
        name: row.get("name")?,
        note: row.get("note")?,
        color: row.get("color")?,
        due: row.get("due")?,
    })
}

fn task(row: &Row) -> rusqlite::Result<Task> {
    Ok(Task {
        id: row.get("id")?,
        project_id: row.get("project_id")?,
        title: row.get("title")?,
        note: row.get("note")?,
        status: match row.get("shelf")? {
            Some(shelf) => shelf,
            None => row.get("status")?,
        },
        priority: row.get("priority")?,
        kind: row.get("kind")?,
        source: row.get("source")?,
        due: row.get("due")?,
        trace_id: row.get("trace_id")?,
        board: row.get("board")?,
        position: row.get("position")?,
        created_at: row.get("created_at")?,
        updated_at: row.get("updated_at")?,
        items_total: row.get("items_total")?,
        items_done: row.get("items_done")?,
        sender: row.get("sender")?,
        quote: row.get("quote")?,
        parent_id: row.get("parent_id")?,
    })
}

fn log(row: &Row) -> rusqlite::Result<TaskLog> {
    Ok(TaskLog {
        id: row.get("id")?,
        task_id: row.get("task_id")?,
        kind: row.get("kind")?,
        text: row.get("text")?,
        created_at: row.get("created_at")?,
    })
}

impl Store {
    pub fn projects(&self) -> Result<Vec<Project>, String> {
        self.with(|c| {
            c.prepare("select * from project order by id")?
                .query_map([], project)?
                .collect()
        })
    }

    pub fn save_project(&self, p: &Project) -> Result<i64, String> {
        self.with(|c| {
            c.query_row(
                "insert into project (id, name, note, color, due) values (nullif(?1, 0), ?2, ?3, ?4, ?5)
                 on conflict (id) do update set
                   name = excluded.name, note = excluded.note, color = excluded.color,
                   due = excluded.due
                 returning id",
                params![p.id, p.name.trim(), p.note, p.color, p.due],
                |r| r.get(0),
            )
        })
    }

    /// 连同项目里的任务一起删除。
    pub fn delete_project(&self, id: i64) -> Result<(), String> {
        self.with(|c| c.execute("delete from project where id = ?1", [id]))?;
        self.feishu_forget_project(id)?;
        // 项目已经删了，文件没删掉就等下次启动再清
        if let Err(e) = self.prune_attachments() {
            eprintln!("{e}");
        }
        Ok(())
    }

    pub fn tasks(&self) -> Result<Vec<Task>, String> {
        self.with(|c| {
            c.prepare(
                "select t.*,
                        (select count(*) from task_item i where i.task_id = t.id) as items_total,
                        (select count(*) from task_item i where i.task_id = t.id and i.done) as items_done,
                        (select sender from task_message m where m.task_id = t.id order by m.id limit 1) as sender,
                        (select group_concat(text, char(10)) from task_message m where m.task_id = t.id) as quote
                 from task t order by t.position, t.id",
            )?
                .query_map([], task)?
                .collect()
        })
    }

    pub fn save_task(&self, t: &Task) -> Result<i64, String> {
        let shelf = SHELVES.contains(&t.status.as_str()).then_some(&t.status);
        let status = if shelf.is_some() {
            "backlog"
        } else {
            &t.status
        };
        self.with(|c| {
            c.query_row(
                "insert into task
                   (id, project_id, title, note, status, priority, due, trace_id, board, position, kind, source, shelf)
                 values (nullif(?1, 0), ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11, ?12, ?13)
                 on conflict (id) do update set
                   project_id = excluded.project_id, title = excluded.title, note = excluded.note,
                   status = case when excluded.shelf is null then excluded.status else task.status end,
                   shelf = excluded.shelf, priority = excluded.priority, due = excluded.due,
                   trace_id = excluded.trace_id, board = excluded.board, kind = excluded.kind,
                   position = excluded.position, updated_at = excluded.updated_at
                 returning id",
                params![
                    t.id,
                    t.project_id,
                    t.title.trim(),
                    t.note,
                    status,
                    t.priority,
                    t.due,
                    t.trace_id,
                    t.board,
                    t.position,
                    t.kind,
                    t.source,
                    shelf
                ],
                |r| r.get(0),
            )
        })
    }

    /// 只改状态，别的字段不动；过程记录由触发器写入。
    pub fn set_task_status(&self, id: i64, status: &str) -> Result<(), String> {
        let shelf = SHELVES.contains(&status).then_some(status);
        self.with(|c| {
            c.execute(
                "update task set status = case when ?3 is null then ?2 else status end, shelf = ?3,
                   updated_at = strftime('%Y-%m-%d %H:%M', 'now', 'localtime')
                 where id = ?1",
                params![id, status, shelf],
            )
        })
        .map(|_| ())
    }

    /// 并入另一个任务，或者拆出来（parent 为空）。两边的内容都不动；只有一层，自己的子任务跟着过去
    pub fn set_task_parent(&self, id: i64, parent: Option<i64>) -> Result<(), String> {
        let tasks = self.tasks()?;
        let find = |id: i64| {
            let found = tasks.iter().find(|t| t.id == id);
            found.ok_or_else(|| format!("没有编号为 {id} 的任务"))
        };
        let child = find(id)?;
        if child.parent_id == parent {
            return Ok(());
        }
        let mut notes = Vec::new();
        if let Some(to) = parent {
            if to == id {
                return Err("不能并入自己".into());
            }
            let target = find(to)?;
            if let Some(top) = target.parent_id {
                return Err(format!("#{to} 已经并入 #{top}，请直接并入 #{top}"));
            }
            notes.push((to, format!("并入了 #{id} {}", child.title)));
            notes.push((id, format!("并入 #{to} {}", target.title)));
        } else if let Some(from) = child.parent_id {
            notes.push((from, format!("拆出了 #{id} {}", child.title)));
            notes.push((id, format!("从 #{from} 拆出来")));
        }
        self.with(|c| {
            let tx = c.unchecked_transaction()?;
            tx.execute("update task set parent_id = ?2 where id = ?1", params![id, parent])?;
            if parent.is_some() {
                tx.execute("update task set parent_id = ?2 where parent_id = ?1", params![id, parent])?;
            }
            for (task, text) in &notes {
                tx.execute(
                    "insert into task_log (task_id, kind, text) values (?1, 'note', ?2)",
                    params![task, text],
                )?;
                tx.execute(
                    "update task set updated_at = strftime('%Y-%m-%d %H:%M', 'now', 'localtime') where id = ?1",
                    [task],
                )?;
            }
            tx.commit()
        })
    }

    pub fn delete_task(&self, id: i64) -> Result<(), String> {
        self.with(|c| c.execute("delete from task where id = ?1", [id]))?;
        // 任务已经删了，文件没删掉就等下次启动再清
        if let Err(e) = self.prune_attachments() {
            eprintln!("{e}");
        }
        Ok(())
    }

    pub fn task_detail(&self, id: i64) -> Result<TaskDetail, String> {
        self.with(|c| {
            let messages = c
                .prepare("select * from task_message where task_id = ?1 order by id")?
                .query_map([id], |r| {
                    Ok(TaskMessage {
                        id: r.get("id")?,
                        platform: r.get("platform")?,
                        sender: r.get("sender")?,
                        chat: r.get("chat")?,
                        sent_at: r.get("sent_at")?,
                        text: r.get("text")?,
                        score: r.get("score")?,
                        unsure: r.get("unsure")?,
                        meeting_id: r.get("meeting_id")?,
                        meeting_at: r.get("meeting_at")?,
                    })
                })?
                .collect::<rusqlite::Result<_>>()?;
            let items = c
                .prepare("select * from task_item where task_id = ?1 order by position, id")?
                .query_map([id], |r| {
                    Ok(TaskItem {
                        id: r.get("id")?,
                        task_id: r.get("task_id")?,
                        text: r.get("text")?,
                        done: r.get("done")?,
                        position: r.get("position")?,
                    })
                })?
                .collect::<rusqlite::Result<_>>()?;
            let logs = c
                .prepare("select * from task_log where task_id = ?1 order by id desc")?
                .query_map([id], log)?
                .collect::<rusqlite::Result<_>>()?;
            Ok(TaskDetail {
                messages,
                attachments: attachments::list(c, id)?,
                items,
                logs,
            })
        })
    }

    pub fn save_task_item(&self, i: &TaskItem) -> Result<i64, String> {
        self.with(|c| {
            c.query_row(
                "insert into task_item (id, task_id, text, done, position)
                 values (nullif(?1, 0), ?2, ?3, ?4, ?5)
                 on conflict (id) do update set
                   text = excluded.text, done = excluded.done, position = excluded.position
                 returning id",
                params![i.id, i.task_id, i.text.trim(), i.done, i.position],
                |r| r.get(0),
            )
        })
    }

    pub fn delete_task_item(&self, id: i64) -> Result<(), String> {
        self.with(|c| c.execute("delete from task_item where id = ?1", [id]))
            .map(|_| ())
    }

    pub fn add_task_note(&self, task_id: i64, text: &str) -> Result<(), String> {
        self.with(|c| {
            c.execute(
                "insert into task_log (task_id, kind, text) values (?1, 'note', ?2)",
                params![task_id, text.trim()],
            )
        })
        .map(|_| ())
    }

    /// 只能删手写的备注，状态变化保留。
    pub fn delete_task_note(&self, id: i64) -> Result<(), String> {
        self.with(|c| c.execute("delete from task_log where id = ?1 and kind = 'note'", [id]))
            .map(|_| ())
    }

    /// 每个任务只取最新一条，来回拖动不会刷屏；飞书来的新任务还没有记录时，显示它的创建。
    pub fn recent_logs(&self) -> Result<Vec<TaskLog>, String> {
        self.with(|c| {
            c.prepare(
                "select id, task_id, kind, text, created_at from task_log
                 where id in (select max(id) from task_log group by task_id)
                 union all
                 select -t.id, t.id, 'created',
                        coalesce((select chat from task_message m where m.task_id = t.id order by m.id limit 1), ''),
                        t.created_at
                 from task t
                 where t.source = 'feishu' and not exists (select 1 from task_log l where l.task_id = t.id)
                 order by created_at desc, id desc limit 200",
            )?
            .query_map([], log)?
            .collect()
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn new_task(project_id: i64) -> Task {
        Task {
            id: 0,
            project_id,
            title: " 修复超时 ".into(),
            note: String::new(),
            status: "todo".into(),
            priority: "high".into(),
            kind: "bug".into(),
            source: "online".into(),
            due: None,
            trace_id: Some("tr_1".into()),
            board: None,
            position: 1.0,
            created_at: String::new(),
            updated_at: String::new(),
            items_total: 0,
            items_done: 0,
            sender: None,
            quote: None,
            parent_id: None,
        }
    }

    #[test]
    fn shelved_tasks_remember_where_they_were() {
        let (store, project_id) = with_project();
        let id = store.save_task(&new_task(project_id)).unwrap();
        let status = || store.tasks().unwrap()[0].status.clone();
        store.set_task_status(id, "ignored").unwrap();
        assert_eq!(status(), "ignored");
        // 任务页自动保存时带着 ignored，也不能把原来的状态冲掉
        let shown = store.tasks().unwrap().remove(0);
        store.save_task(&shown).unwrap();
        let kept: String = store
            .with(|c| c.query_row("select status from task", [], |r| r.get(0)))
            .unwrap();
        assert_eq!((status().as_str(), kept.as_str()), ("ignored", "todo"));
        let done = Task {
            status: "done".into(),
            ..shown
        };
        store.save_task(&done).unwrap();
        store.set_task_status(id, "archived").unwrap();
        let logs = store.task_detail(id).unwrap().logs;
        let moves: Vec<_> = logs.iter().rev().map(|l| l.text.as_str()).collect();
        assert_eq!(moves, ["ignored", "done", "archived"]);
        assert!(store.set_task_status(id, "nowhere").is_err());
    }

    #[test]
    fn merged_tasks_keep_everything_and_can_be_split() {
        let (store, project_id) = with_project();
        let ids: Vec<i64> = (0..3)
            .map(|_| store.save_task(&new_task(project_id)).unwrap())
            .collect();
        let (a, b, c) = (ids[0], ids[1], ids[2]);
        let parents = || -> Vec<_> {
            let mut all = store.tasks().unwrap();
            all.sort_by_key(|t| t.id);
            all.iter().map(|t| t.parent_id).collect()
        };
        assert!(store.set_task_parent(a, Some(a)).is_err());
        assert!(store.set_task_parent(a, Some(99)).is_err());
        store.set_task_parent(c, Some(b)).unwrap();
        assert!(store.set_task_parent(a, Some(c)).is_err(), "只有一层");
        store.set_task_parent(b, Some(a)).unwrap();
        assert_eq!(parents(), [None, Some(a), Some(a)], "子任务跟着过去");

        // 任务页开着时自动保存，不能把合并冲掉
        let stale = Task {
            id: b,
            ..new_task(project_id)
        };
        store.save_task(&stale).unwrap();
        assert_eq!(parents(), [None, Some(a), Some(a)]);

        store.set_task_parent(b, None).unwrap();
        assert_eq!(parents(), [None, None, Some(a)]);
        store.delete_task(a).unwrap();
        assert_eq!(parents(), [None, None], "删掉主任务，子任务回到看板");
    }

    fn with_project() -> (Store, i64) {
        let store = Store::in_memory();
        let id = store
            .save_project(&Project {
                id: 0,
                name: "示例".into(),
                note: String::new(),
                color: "blue".into(),
                due: None,
            })
            .unwrap();
        (store, id)
    }

    fn new_project() -> Project {
        Project {
            id: 0,
            name: "示例".into(),
            note: String::new(),
            color: "blue".into(),
            due: None,
        }
    }

    #[test]
    fn tasks_are_created_updated_and_removed_with_their_project() {
        let store = Store::in_memory();
        let project_id = store.save_project(&new_project()).unwrap();
        let id = store.save_task(&new_task(project_id)).unwrap();

        let mut saved = store.tasks().unwrap().remove(0);
        assert_eq!((saved.id, saved.title.as_str()), (id, "修复超时"));
        assert!(!saved.created_at.is_empty());

        saved.status = "done".into();
        assert_eq!(store.save_task(&saved).unwrap(), id);
        let all = store.tasks().unwrap();
        assert_eq!((all.len(), all[0].status.as_str()), (1, "done"));

        store.delete_project(project_id).unwrap();
        assert!(store.tasks().unwrap().is_empty());
    }

    #[test]
    fn checklist_and_log_follow_the_task() {
        let store = Store::in_memory();
        let project_id = store.save_project(&new_project()).unwrap();
        let id = store.save_task(&new_task(project_id)).unwrap();
        let mut item = TaskItem {
            id: 0,
            task_id: id,
            text: " 有回归测试 ".into(),
            done: false,
            position: 1.0,
        };
        item.id = store.save_task_item(&item).unwrap();
        item.done = true;
        assert_eq!(store.save_task_item(&item).unwrap(), item.id);

        let mut saved = store.tasks().unwrap().remove(0);
        assert_eq!((saved.items_total, saved.items_done), (1, 1));
        // 只有状态真的变了才记录
        store.save_task(&saved).unwrap();
        assert!(store.task_detail(id).unwrap().logs.is_empty());
        saved.status = "progress".into();
        store.save_task(&saved).unwrap();
        store.add_task_note(id, "先看日志").unwrap();
        assert!(store.add_task_note(id, "  ").is_err());

        let detail = store.task_detail(id).unwrap();
        assert_eq!(detail.items[0].text, "有回归测试");
        let kinds: Vec<_> = detail.logs.iter().map(|l| l.kind.as_str()).collect();
        assert_eq!(kinds, ["note", "status"]);
        assert_eq!(detail.logs[1].text, "progress");
        let recent = store.recent_logs().unwrap();
        assert_eq!(recent.len(), 1, "每个任务只留最新一条");
        assert_eq!(recent[0].text, "先看日志");
        for l in &detail.logs {
            store.delete_task_note(l.id).unwrap();
        }
        assert_eq!(store.recent_logs().unwrap().len(), 1, "状态变化不能删");

        store.delete_task(id).unwrap();
        let detail = store.task_detail(id).unwrap();
        assert!(detail.items.is_empty() && detail.logs.is_empty());
    }

    #[test]
    fn source_is_fixed_at_creation() {
        let store = Store::in_memory();
        let project_id = store.save_project(&new_project()).unwrap();
        store.save_task(&new_task(project_id)).unwrap();
        let mut saved = store.tasks().unwrap().remove(0);
        saved.source = "manual".into();
        store.save_task(&saved).unwrap();
        assert_eq!(store.tasks().unwrap()[0].source, "online");

        let mut unknown = new_task(project_id);
        unknown.source = "mail".into();
        assert!(store.save_task(&unknown).is_err());
    }

    #[test]
    fn invalid_tasks_are_rejected() {
        let store = Store::in_memory();
        assert!(store.save_task(&new_task(99)).is_err(), "项目不存在");
        let project_id = store.save_project(&new_project()).unwrap();
        for change in [
            |t: &mut Task| t.title = "  ".into(),
            |t: &mut Task| t.status = "unknown".into(),
            |t: &mut Task| t.priority = "unknown".into(),
        ] {
            let mut t = new_task(project_id);
            change(&mut t);
            assert!(store.save_task(&t).is_err());
        }
    }
}

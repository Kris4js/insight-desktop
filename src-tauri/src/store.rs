//! 本机 SQLite：设置、项目任务和问答记录，所有写入都落在这里。

use std::{fs, path::Path, sync::Mutex};

use rusqlite::{Connection, OptionalExtension};

/// 建表脚本，下标 + 1 即版本号。只追加，不修改已发布的条目。
const MIGRATIONS: &[&str] = &[
    "
    create table setting (key text primary key, value text not null) strict;
    create table review (
      trace_id   text primary key,
      verdict    text not null check (verdict in ('good', 'bad')),
      note       text not null,
      agent      text not null,
      question   text,
      answer     text,
      updated_at text not null default (strftime('%Y-%m-%d %H:%M', 'now', 'localtime'))
    ) strict;
",
    "
    create table project (
      id         integer primary key,
      name       text not null check (name <> ''),
      note       text not null,
      color      text not null,
      created_at text not null default (strftime('%Y-%m-%d %H:%M', 'now', 'localtime'))
    ) strict;
    create table task (
      id         integer primary key,
      project_id integer not null references project (id) on delete cascade,
      title      text not null check (title <> ''),
      note       text not null,
      status     text not null check (status in ('backlog', 'todo', 'progress', 'review', 'done')),
      priority   text not null check (priority in ('urgent', 'high', 'medium', 'low', 'none')),
      due        text,
      trace_id   text,
      board      text,
      position   real not null,
      created_at text not null default (strftime('%Y-%m-%d %H:%M', 'now', 'localtime')),
      updated_at text not null default (strftime('%Y-%m-%d %H:%M', 'now', 'localtime'))
    ) strict;
    create index task_project on task (project_id);
    create table design_mark (
      board   text not null,
      variant text not null,
      verdict text not null check (verdict in ('adopted', 'rejected', 'kept')),
      primary key (board, variant)
    ) strict;
    create table design_comment (
      id         integer primary key,
      board      text not null,
      variant    text not null,
      text       text not null check (text <> ''),
      created_at text not null default (strftime('%Y-%m-%d %H:%M', 'now', 'localtime'))
    ) strict;
",
    "
    alter table project add column due text;
    alter table task add column kind text not null default 'feature'
      check (kind in ('feature', 'bug', 'improve', 'chore'));
    update task set kind = 'bug' where trace_id is not null;
    create table task_item (
      id       integer primary key,
      task_id  integer not null references task (id) on delete cascade,
      text     text not null check (text <> ''),
      done     integer not null check (done in (0, 1)),
      position real not null
    ) strict;
    create index task_item_task on task_item (task_id);
    create table task_log (
      id         integer primary key,
      task_id    integer not null references task (id) on delete cascade,
      kind       text not null check (kind in ('note', 'status')),
      text       text not null check (text <> ''),
      created_at text not null default (strftime('%Y-%m-%d %H:%M', 'now', 'localtime'))
    ) strict;
    create index task_log_task on task_log (task_id);
    create trigger task_status_log after update of status on task when old.status <> new.status
    begin
      insert into task_log (task_id, kind, text) values (new.id, 'status', new.status);
    end;
",
    "
    alter table task add column source text not null default 'manual'
      check (source in ('manual', 'online', 'feishu'));
    update task set source = 'online' where trace_id is not null;
",
    // 处理过的飞书单聊：不留正文；任务删掉后编号仍在，不会重复建
    "
    create table feishu_message (
      message_id text primary key,
      chat_id    text not null,
      score      real not null,
      task_id    integer references task (id) on delete set null,
      created_at text not null default (strftime('%Y-%m-%d %H:%M', 'now', 'localtime'))
    ) strict;
    create index feishu_message_task on feishu_message (task_id);
    create index feishu_message_chat on feishu_message (chat_id);
",
    // 这件事走到了哪一步，只记在每件事的第一句上
    "
    alter table feishu_message add column result text
      check (result in ('ignored', 'merged', 'created'));
",
    // 任务的原始消息：谁、在哪个平台、什么时候说的；以前这些都写在说明里，一并拆出来
    "
    create table task_message (
      id       integer primary key,
      task_id  integer not null references task (id) on delete cascade,
      platform text not null,
      sender   text not null,
      sent_at  text not null,
      text     text not null,
      score    real not null,
      unsure   integer not null check (unsure in (0, 1))
    ) strict;
    create index task_message_task on task_message (task_id);
    insert into task_message (task_id, platform, sender, sent_at, text, score, unsure)
    select id, 'feishu', substr(note, 1, p - 13),
           substr(created_at, 1, 5) || substr(note, p - 11, 11),
           case when q > 0 then substr(note, p + 2, q - p - 2) else substr(note, p + 2) end,
           coalesce((select max(score) from feishu_message m where m.task_id = t.id), 0),
           q > 0
    from (select id, note, created_at, source,
                 instr(note, '：' || char(10)) as p,
                 instr(note, char(10, 10) || '模型只有 ') as q
          from task) t
    where source = 'feishu' and p > 13
      and substr(note, p - 12, 12) glob '，[0-9][0-9]-[0-9][0-9] [0-9][0-9]:[0-9][0-9]';
    update task set note = '' where id in (select task_id from task_message);
",
    // 从哪个群来的；单聊为空
    "
    alter table task_message add column chat text;
",
    // 编号不重复使用，免得新附件指到旧文件；size 为空表示还没下载好
    "
    create table task_attachment (
      id         integer primary key autoincrement,
      task_id    integer not null references task (id) on delete cascade,
      kind       text not null check (kind in ('image', 'file')),
      name       text not null,
      message_id text not null,
      file_key   text not null,
      size       integer,
      attempts   integer not null default 0,
      error      text,
      unique (task_id, message_id, file_key)
    ) strict;
",
    // 模型从图里读出的内容
    "
    alter table task_attachment add column caption text;
",
    // 最近处理的每件事走了哪条路；不留正文，只留是谁、在哪、怎么判的
    "
    create table feishu_event (
      id         integer primary key autoincrement,
      created_at text not null default (strftime('%Y-%m-%d %H:%M:%S', 'now', 'localtime')),
      chat_id    text not null,
      sender     text not null,
      chat       text,
      messages   integer not null,
      images     integer not null,
      viewed     integer not null,
      score      real,
      likely     real not null,
      result     text not null check (result in ('ignored', 'merged', 'created', 'attached')),
      task_id    integer references task (id) on delete set null
    ) strict;
",
    // 会议：录音文稿、说话人名字、找到的需求；任务能跳回会议的那一句
    "
    create table meeting (
      id         integer primary key autoincrement,
      title      text not null,
      renamed    integer not null default 0,
      started_at text not null default (strftime('%Y-%m-%d %H:%M:%S', 'now', 'localtime')),
      seconds    real,
      summary    text not null default '',
      read_to    integer not null default 0
    ) strict;
    create table meeting_line (
      id         integer primary key autoincrement,
      meeting_id integer not null references meeting (id) on delete cascade,
      start_s    real not null,
      end_s      real not null,
      voice      integer,
      track      text not null,
      text       text not null
    ) strict;
    create index meeting_line_meeting on meeting_line (meeting_id);
    create table meeting_name (
      meeting_id integer not null references meeting (id) on delete cascade,
      voice      integer not null,
      name       text not null,
      primary key (meeting_id, voice)
    ) strict;
    create table meeting_need (
      id         integer primary key autoincrement,
      meeting_id integer not null references meeting (id) on delete cascade,
      title      text not null,
      kind       text not null,
      score      real not null,
      quote      text not null,
      voice      integer,
      at_s       real not null,
      state      text not null default 'new' check (state in ('new', 'added', 'dismissed')),
      task_id    integer references task (id) on delete set null
    ) strict;
    create index meeting_need_meeting on meeting_need (meeting_id);
    alter table task_message add column meeting_id integer references meeting (id) on delete set null;
    alter table task_message add column meeting_at real;
",
    // 会议词汇；heard 是常被听成的写法，用顿号隔开
    "
    create table word (
      id    integer primary key autoincrement,
      word  text not null unique,
      heard text not null default ''
    ) strict;
    create table word_hint (
      id         integer primary key autoincrement,
      meeting_id integer not null references meeting (id) on delete cascade,
      word       text not null,
      heard      text not null,
      times      integer not null,
      state      text not null default 'new' check (state in ('new', 'added', 'dismissed')),
      unique (word, heard)
    ) strict;
",
    // 忽略和归档单独记，status 保留原来的；parent_id 是并入了哪个任务
    "
    alter table task add column shelf text check (shelf in ('ignored', 'archived'));
    alter table task add column parent_id integer references task (id) on delete set null;
    create index task_parent on task (parent_id);
    drop trigger task_status_log;
    create trigger task_status_log after update of status, shelf on task
      when coalesce(old.shelf, old.status) <> coalesce(new.shelf, new.status)
    begin
      insert into task_log (task_id, kind, text) values (new.id, 'status', coalesce(new.shelf, new.status));
    end;
",
    // 每次调用模型用掉的 Token
    "
    create table token_use (
      id         integer primary key,
      kind       text not null check (kind in ('judge', 'text')),
      model      text not null,
      input      integer not null,
      output     integer not null,
      created_at text not null default (strftime('%Y-%m-%d %H:%M', 'now', 'localtime'))
    ) strict;
",
    // 一件事由哪几条飞书消息组成，点开时按编号去读；以前的按先后和分数对上
    "
    alter table feishu_event add column message_ids text not null default '[]';
    with starts as (
      select rowid as first, chat_id, created_at as minute, score,
             row_number() over (partition by chat_id, created_at, score order by rowid) as nth
      from feishu_message where result is not null
    ), things as (
      select id, chat_id, messages, substr(created_at, 1, 16) as minute, coalesce(score, 1) as score,
             row_number() over (partition by chat_id, substr(created_at, 1, 16), coalesce(score, 1) order by id) as nth
      from feishu_event
    )
    update feishu_event set message_ids = (
      select json_group_array(m.message_id)
      from things t
      join starts s using (chat_id, minute, score, nth)
      join feishu_message m on m.rowid >= s.first and m.rowid < s.first + t.messages and m.chat_id = t.chat_id
      where t.id = feishu_event.id
    );
",
    // 问答记录；reply 是界面要用的整份回答
    "
    create table ask (
      id         integer primary key,
      talk       integer not null,
      question   text not null,
      reply      text not null,
      created_at text not null default (strftime('%Y-%m-%d %H:%M', 'now', 'localtime'))
    ) strict;
    create index ask_talk on ask (talk);
",
];

/// 评价会连同当时的问题和回答一起保存，平台侧数据清理后仍可查看。
/// 系统钥匙串里的名称
pub const KEYRING_SERVICE: &str = "io.github.kris4js.insight";

/// 克隆出来的用同一个连接
#[derive(Clone)]
pub struct Store {
    /// 数据目录，附件放在里面
    pub(crate) dir: std::path::PathBuf,
    conn: std::sync::Arc<Mutex<Connection>>,
}

impl Store {
    pub fn open(path: &Path) -> Result<Self, String> {
        if let Some(dir) = path.parent() {
            fs::create_dir_all(dir).map_err(|e| format!("创建数据目录失败：{e}"))?;
        }
        let mut store = Self::init(Connection::open(path).map_err(describe)?)?;
        if let Some(dir) = path.parent() {
            store.dir = dir.to_owned();
        }
        Ok(store)
    }

    fn init(mut conn: Connection) -> Result<Self, String> {
        let version: usize = conn
            .query_row("pragma user_version", [], |r| r.get::<_, i64>(0))
            .map_err(describe)? as usize;
        for (i, sql) in MIGRATIONS.iter().enumerate().skip(version) {
            let tx = conn.transaction().map_err(describe)?;
            tx.execute_batch(sql).map_err(describe)?;
            tx.pragma_update(None, "user_version", (i + 1) as i64)
                .map_err(describe)?;
            tx.commit().map_err(describe)?;
        }
        Ok(Self {
            dir: std::env::temp_dir().join(format!("insight-{}", std::process::id())),
            conn: std::sync::Arc::new(Mutex::new(conn)),
        })
    }

    #[cfg(test)]
    pub fn in_memory() -> Self {
        Self::init(Connection::open_in_memory().unwrap()).unwrap()
    }

    pub(crate) fn with<T>(
        &self,
        f: impl FnOnce(&Connection) -> rusqlite::Result<T>,
    ) -> Result<T, String> {
        let conn = self.conn.lock().map_err(|_| "本机数据库不可用")?;
        f(&conn).map_err(describe)
    }

    pub fn setting(&self, key: &str) -> Result<Option<String>, String> {
        self.with(|c| {
            c.query_row("select value from setting where key = ?1", [key], |r| {
                r.get(0)
            })
            .optional()
        })
    }

    pub fn set_setting(&self, key: &str, value: &str) -> Result<(), String> {
        self.with(|c| {
            c.execute(
                "insert into setting (key, value) values (?1, ?2)
                 on conflict (key) do update set value = excluded.value",
                [key, value],
            )
        })
        .map(|_| ())
    }
}

fn describe(error: rusqlite::Error) -> String {
    format!("本机数据库出错：{error}")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn settings_and_reviews_survive_reopen() {
        let dir = std::env::temp_dir().join(format!("insight-store-{}", std::process::id()));
        let path = dir.join("insight.db");
        let store = Store::open(&path).unwrap();
        assert_eq!(store.setting("theme").unwrap(), None);
        store.set_setting("theme", "light").unwrap();
        store.set_setting("theme", "dark").unwrap();
        drop(store);

        let store = Store::open(&path).unwrap();
        assert_eq!(store.setting("theme").unwrap().as_deref(), Some("dark"));
        drop(store);
        fs::remove_dir_all(dir).unwrap();
    }

    #[test]
    fn older_feishu_events_find_their_messages() {
        let conn = Connection::open_in_memory().unwrap();
        for sql in &MIGRATIONS[..15] {
            conn.execute_batch(sql).unwrap();
        }
        conn.pragma_update(None, "user_version", 15).unwrap();
        conn.execute_batch(
            "insert into feishu_message (message_id, chat_id, score, result, created_at) values
               ('a1', 'oc_1', 0.2, 'ignored', '2026-12-29 09:00'),
               ('a2', 'oc_1', 0.2, null, '2026-12-29 09:00'),
               ('b1', 'oc_1', 0.2, 'ignored', '2026-12-29 09:00'),
               ('c1', 'oc_2', 1, 'merged', '2026-12-29 09:00');
             insert into feishu_event (chat_id, sender, messages, images, viewed, score, likely, result, created_at) values
               ('oc_1', '小王', 2, 0, 0, 0.2, 0.5, 'ignored', '2026-12-29 09:00:01'),
               ('oc_1', '小李', 1, 0, 0, 0.2, 0.5, 'ignored', '2026-12-29 09:00:02'),
               ('oc_2', '小赵', 1, 1, 0, null, 0.5, 'attached', '2026-12-29 09:00:03'),
               ('oc_3', '小钱', 1, 0, 0, 0.9, 0.5, 'created', '2026-12-29 09:00:04');",
        )
        .unwrap();
        let store = Store::init(conn).unwrap();
        let ids: Vec<String> = store
            .with(|c| {
                c.prepare("select message_ids from feishu_event order by id")?
                    .query_map([], |r| r.get(0))?
                    .collect()
            })
            .unwrap();
        assert_eq!(ids, [r#"["a1","a2"]"#, r#"["b1"]"#, r#"["c1"]"#, "[]"]);
    }

    #[test]
    fn feishu_notes_are_split_into_fields() {
        let conn = Connection::open_in_memory().unwrap();
        for sql in &MIGRATIONS[..6] {
            conn.execute_batch(sql).unwrap();
        }
        conn.pragma_update(None, "user_version", 6).unwrap();
        conn.execute_batch(
            "insert into project (id, name, note, color) values (1, '示例', '', 'blue');
             insert into task (id, project_id, title, note, status, priority, kind, source, position, created_at)
             values
               (1, 1, 'a', '小王，12-24 13:43：' || char(10) || '页面打不开' || char(10) || '看下', 'backlog', 'none', 'bug', 'feishu', 1, '2026-12-24 13:45'),
               (2, 1, 'b', '小李，12-24 09:00：' || char(10) || '加个按钮' || char(10, 10) || '模型只有 62% 的把握，可能不用处理。', 'backlog', 'none', 'bug', 'feishu', 2, '2026-12-24 09:02'),
               (3, 1, 'c', '自己改写过的说明', 'backlog', 'none', 'bug', 'feishu', 3, '2026-12-24 09:02'),
               (4, 1, 'd', '小赵，12-24 09:00：' || char(10) || '手动写的', 'todo', 'none', 'bug', 'manual', 4, '2026-12-24 09:02');
             insert into feishu_message (message_id, chat_id, score, task_id) values ('om_1', 'oc_1', 0.97, 1);",
        )
        .unwrap();
        let store = Store::init(conn).unwrap();
        let tasks = store.tasks().unwrap();
        let notes: Vec<_> = tasks.iter().map(|t| t.note.is_empty()).collect();
        assert_eq!(notes, [true, true, false, false]);
        let first = store.task_detail(1).unwrap().messages.remove(0);
        assert_eq!(
            (
                first.sender.as_str(),
                first.sent_at.as_str(),
                first.text.as_str()
            ),
            ("小王", "2026-12-24 13:43", "页面打不开\n看下")
        );
        assert_eq!(
            (first.platform.as_str(), first.score, first.unsure),
            ("feishu", 0.97, false)
        );
        let second = store.task_detail(2).unwrap().messages.remove(0);
        assert_eq!((second.text.as_str(), second.unsure), ("加个按钮", true));
    }
}

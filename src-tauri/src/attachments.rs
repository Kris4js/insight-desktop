//! 任务的附件：信息在 `task_attachment`，文件在数据目录的 `attachments/<编号>/<文件名>`。
//!
//! 先记下要下载什么，再慢慢下载；断网或中途退出，下次接着下。

use std::{collections::HashSet, fs, path::PathBuf};

use rusqlite::{Connection, params};
use serde::Serialize;

use crate::store::Store;

/// 失败这么多次就不再自动重试
const MAX_ATTEMPTS: i64 = 5;
/// 自己上传的没有飞书消息，message_id 写这个
const UPLOAD: &str = "upload";
const MAX_UPLOAD: usize = 100 * 1024 * 1024;

/// 消息里带的图片或文件，还没有下载
#[derive(Debug, Clone, PartialEq)]
pub struct Remote {
    /// image 或 file
    pub kind: &'static str,
    pub key: String,
    pub name: String,
    /// 模型从图里读出的内容
    pub caption: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
pub struct Attachment {
    pub id: i64,
    pub kind: String,
    pub name: String,
    /// 字节数；空表示还没下载好
    pub size: Option<i64>,
    /// 不再自动重试时的原因
    pub error: Option<String>,
    /// 模型从图里读出的内容
    pub caption: Option<String>,
    /// 自己上传的，可以单独移除
    pub own: bool,
}

#[derive(Debug)]
pub struct Pending {
    pub id: i64,
    pub kind: String,
    pub name: String,
    pub message_id: String,
    pub key: String,
}

/// 只认界面能直接显示的图片格式
pub fn image_extension(head: &[u8]) -> Option<&'static str> {
    match head {
        [0x89, b'P', b'N', b'G', ..] => Some("png"),
        [0xff, 0xd8, 0xff, ..] => Some("jpg"),
        [b'G', b'I', b'F', b'8', ..] => Some("gif"),
        [
            b'R',
            b'I',
            b'F',
            b'F',
            _,
            _,
            _,
            _,
            b'W',
            b'E',
            b'B',
            b'P',
            ..,
        ] => Some("webp"),
        _ => None,
    }
}

/// 文件名来自别人，去掉路径和不可见字符，长度也要限制。
fn safe_name(name: &str) -> String {
    let clean: String = name
        .chars()
        .map(|c| {
            if c.is_control() || "/\\:<>\"|?*".contains(c) {
                '_'
            } else {
                c
            }
        })
        .collect();
    let clean = clean.trim().trim_start_matches('.');
    // 从后往前留，扩展名才不会丢
    let skip = clean.chars().count().saturating_sub(80);
    let short: String = clean.chars().skip(skip).collect();
    // 结尾的点和空格，Windows 会悄悄去掉
    let short = short.trim_start_matches('.').trim_end_matches(['.', ' ']);
    let stem = short.split('.').next().unwrap_or_default().to_uppercase();
    let device = ["CON", "PRN", "AUX", "NUL"].contains(&stem.as_str())
        || (stem.len() == 4
            && (stem.starts_with("COM") || stem.starts_with("LPT"))
            && stem.ends_with(|c: char| c.is_ascii_digit()));
    if short.is_empty() {
        "文件".into()
    } else if device {
        // Windows 不能用这些名字存文件
        format!("_{short}")
    } else {
        short.into()
    }
}

/// 和任务写在同一个事务里
pub fn add(
    c: &Connection,
    task_id: i64,
    message_id: &str,
    files: &[Remote],
) -> rusqlite::Result<()> {
    for f in files {
        c.execute(
            "insert or ignore into task_attachment (task_id, kind, name, message_id, file_key, caption)
             values (?1, ?2, ?3, ?4, ?5, ?6)",
            params![
                task_id,
                f.kind,
                safe_name(&f.name),
                message_id,
                f.key,
                f.caption
            ],
        )?;
    }
    Ok(())
}

pub fn list(c: &Connection, task_id: i64) -> rusqlite::Result<Vec<Attachment>> {
    c.prepare(
        "select id, kind, name, size, caption, message_id = 'upload' as own, case when attempts >= ?2 then error end as error
         from task_attachment where task_id = ?1 order by id",
    )?
    .query_map([task_id, MAX_ATTEMPTS], |r| {
        Ok(Attachment {
            id: r.get("id")?,
            kind: r.get("kind")?,
            name: r.get("name")?,
            size: r.get("size")?,
            error: r.get("error")?,
            caption: r.get("caption")?,
            own: r.get("own")?,
        })
    })?
    .collect()
}

impl Store {
    fn attachment_dir(&self, id: i64) -> PathBuf {
        self.dir.join("attachments").join(id.to_string())
    }

    /// 保存自己上传的文件。先记下大小，后台下载才不会把它当成没下载的
    pub fn add_attachment(&self, task_id: i64, name: &str, bytes: &[u8]) -> Result<i64, String> {
        if bytes.is_empty() {
            return Err("文件是空的".into());
        }
        if bytes.len() > MAX_UPLOAD {
            return Err("文件超过 100 MB".into());
        }
        let mut name = safe_name(name);
        let extension = image_extension(bytes);
        if let Some(ext) = extension {
            let lower = name.to_lowercase();
            // 界面按扩展名显示图片
            if !lower.ends_with(&format!(".{ext}")) && !(ext == "jpg" && lower.ends_with(".jpeg")) {
                name = format!("{name}.{ext}");
            }
        }
        let kind = if extension.is_some() { "image" } else { "file" };
        let id: i64 = self.with(|c| {
            c.query_row(
                "insert into task_attachment (task_id, kind, name, message_id, file_key, size)
                 values (?1, ?2, ?3, ?4, lower(hex(randomblob(16))), ?5) returning id",
                params![task_id, kind, name, UPLOAD, bytes.len() as i64],
                |r| r.get(0),
            )
        })?;
        let saved = self.prepare_attachment(id).and_then(|dir| {
            fs::write(dir.join(&name), bytes).map_err(|e| format!("保存附件失败：{e}"))
        });
        if let Err(e) = saved {
            self.delete_attachment(id)?;
            return Err(e);
        }
        Ok(id)
    }

    /// 只能移除自己上传的；飞书来的跟着任务走
    pub fn delete_attachment(&self, id: i64) -> Result<(), String> {
        let deleted = self.with(|c| {
            c.execute(
                "delete from task_attachment where id = ?1 and message_id = ?2",
                params![id, UPLOAD],
            )
        })?;
        let dir = self.attachment_dir(id);
        if deleted > 0 && dir.exists() {
            fs::remove_dir_all(dir).map_err(|e| format!("删除附件失败：{e}"))?;
        }
        Ok(())
    }

    pub fn pending_attachments(&self) -> Result<Vec<Pending>, String> {
        self.with(|c| {
            c.prepare(
                "select id, kind, name, message_id, file_key from task_attachment
                 where size is null and attempts < ?1 order by id",
            )?
            .query_map([MAX_ATTEMPTS], |r| {
                Ok(Pending {
                    id: r.get(0)?,
                    kind: r.get(1)?,
                    name: r.get(2)?,
                    message_id: r.get(3)?,
                    key: r.get(4)?,
                })
            })?
            .collect()
        })
    }

    /// 给下载准备一个空目录
    pub fn prepare_attachment(&self, id: i64) -> Result<PathBuf, String> {
        let dir = self.attachment_dir(id);
        let _ = fs::remove_dir_all(&dir);
        fs::create_dir_all(&dir).map_err(|e| format!("创建附件目录失败：{e}"))?;
        Ok(dir)
    }

    /// 目录里只有刚下载的那个文件：认出格式，改成正式的名字。
    pub fn finish_attachment(&self, p: &Pending) -> Result<(), String> {
        let failed = |e: std::io::Error| format!("保存附件失败：{e}");
        let dir = self.attachment_dir(p.id);
        let raw = fs::read_dir(&dir)
            .map_err(failed)?
            .flatten()
            .map(|e| e.path())
            .find(|f| f.is_file() && !f.ends_with(".DS_Store"))
            .ok_or("没有下载到文件")?;
        let mut head = Vec::new();
        std::io::Read::read_to_end(
            &mut std::io::Read::take(fs::File::open(&raw).map_err(failed)?, 16),
            &mut head,
        )
        .map_err(failed)?;
        let extension = image_extension(&head);
        let name = match extension {
            Some(ext) if p.kind == "image" => format!("图片-{}.{ext}", p.id),
            _ => p.name.clone(),
        };
        let kind = if extension.is_some() { "image" } else { "file" };
        let target = dir.join(&name);
        fs::rename(&raw, &target).map_err(failed)?;
        let size = fs::metadata(&target).map_err(failed)?.len() as i64;
        let updated = self.with(|c| {
            c.execute(
                "update task_attachment set kind = ?2, name = ?3, size = ?4, error = null where id = ?1",
                params![p.id, kind, name, size],
            )
        })?;
        // 下载期间任务被删了，文件也不留
        if updated == 0 {
            fs::remove_dir_all(&dir).map_err(failed)?;
        }
        Ok(())
    }

    pub fn fail_attachment(&self, id: i64, reason: &str) -> Result<(), String> {
        let _ = fs::remove_dir_all(self.attachment_dir(id));
        self.with(|c| {
            c.execute(
                "update task_attachment set attempts = attempts + 1, error = ?2 where id = ?1",
                params![id, reason],
            )
        })
        .map(|_| ())
    }

    /// 已下载的附件在哪里
    pub fn attachment_path(&self, id: i64) -> Result<PathBuf, String> {
        let name: String = self.with(|c| {
            c.query_row(
                "select name from task_attachment where id = ?1 and size is not null",
                [id],
                |r| r.get(0),
            )
        })?;
        let path = self.attachment_dir(id).join(name);
        if path.is_file() {
            Ok(path)
        } else {
            Err("附件文件不见了；飞书来的可以到聊天里看原图".into())
        }
    }

    /// 删掉没有任务的附件文件。删任务、启动和每次检查飞书时都会执行。
    pub fn prune_attachments(&self) -> Result<(), String> {
        let Ok(dirs) = fs::read_dir(self.dir.join("attachments")) else {
            return Ok(());
        };
        let keep: HashSet<String> = self.with(|c| {
            c.prepare("select cast(id as text) from task_attachment")?
                .query_map([], |r| r.get(0))?
                .collect()
        })?;
        for dir in dirs.flatten() {
            // 用访达看过附件后，这里会多一个 .DS_Store
            if !dir.file_type().is_ok_and(|t| t.is_dir()) {
                continue;
            }
            if !keep.contains(dir.file_name().to_string_lossy().as_ref()) {
                fs::remove_dir_all(dir.path()).map_err(|e| format!("删除附件失败：{e}"))?;
            }
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn names_from_others_are_safe() {
        for (raw, safe) in [
            ("需求.docx", "需求.docx"),
            ("../../a/b.sh", "_.._a_b.sh"),
            (".zshrc", "zshrc"),
            ("a\nb:c", "a_b_c"),
            (" .. ", "文件"),
            ("a<b>|\"c\"?.txt", "a_b___c__.txt"),
            ("结尾. ", "结尾"),
            ("con.txt", "_con.txt"),
            ("contract.txt", "contract.txt"),
        ] {
            assert_eq!(safe_name(raw), safe);
        }
        let long = safe_name(&format!("{}.pdf", "长".repeat(200)));
        assert!(long.chars().count() == 80 && long.ends_with(".pdf"));
    }

    #[test]
    fn uploads_are_saved_and_leave_with_the_task() {
        let mut store = Store::in_memory();
        store.dir = std::env::temp_dir().join(format!("insight-upload-{}", std::process::id()));
        let _ = fs::remove_dir_all(&store.dir);
        store
            .with(|c| {
                c.execute_batch(
                    "insert into project (id, name, note, color) values (1, '示例', '', 'blue');
                     insert into task (id, project_id, title, note, status, priority, position)
                     values (1, 1, '任务', '', 'todo', 'none', 1);
                     insert into task_attachment (id, task_id, kind, name, message_id, file_key)
                     values (50, 1, 'image', '图片', 'om_1', 'k');",
                )
            })
            .unwrap();
        let png = b"\x89PNG\r\n\x1a\n0000";
        let a = store.add_attachment(1, "../截图", png).unwrap();
        let b = store.add_attachment(1, "需求.docx", b"PK00").unwrap();
        // 同名的也各存各的
        let c = store.add_attachment(1, "需求.docx", b"PK11").unwrap();
        assert!(store.add_attachment(1, "空.txt", b"").is_err());
        assert!(
            store.add_attachment(99, "a.txt", b"a").is_err(),
            "没有这个任务"
        );

        let all = store.task_detail(1).unwrap().attachments;
        let own: Vec<_> = all.iter().filter(|f| f.own).collect();
        assert_eq!(own.len(), 3);
        assert_eq!((own[0].kind.as_str(), own[0].size), ("image", Some(12)));
        assert!(own[0].name.ends_with("截图.png"), "{}", own[0].name);
        assert_eq!(
            fs::read(store.attachment_path(b).unwrap()).unwrap(),
            b"PK00"
        );
        assert_eq!(
            fs::read(store.attachment_path(c).unwrap()).unwrap(),
            b"PK11"
        );
        let waiting = store.pending_attachments().unwrap();
        assert_eq!(waiting.len(), 1, "上传的不会再去飞书下载");

        let path = store.attachment_path(a).unwrap();
        store.delete_attachment(a).unwrap();
        store.delete_attachment(50).unwrap();
        assert!(!path.exists());
        assert_eq!(
            store.task_detail(1).unwrap().attachments.len(),
            3,
            "飞书来的不能单独删"
        );

        let path = store.attachment_path(b).unwrap();
        let finder = store.dir.join("attachments/.DS_Store");
        fs::write(&finder, b"x").unwrap();
        store.prune_attachments().unwrap();
        assert!(finder.exists() && path.exists(), "访达留下的文件不影响清理");
        store.delete_task(1).unwrap();
        assert!(!path.exists(), "任务没了，文件一起清理");
        fs::remove_dir_all(&store.dir).unwrap();
    }

    #[test]
    fn only_displayable_images_are_images() {
        assert_eq!(image_extension(b"\x89PNG\r\n"), Some("png"));
        assert_eq!(image_extension(b"RIFF0000WEBPVP8"), Some("webp"));
        assert_eq!(image_extension(b"<svg xmlns"), None);
        assert_eq!(image_extension(b""), None);
    }
}

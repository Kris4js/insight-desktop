//! 0.1.x 的 Windows 版用的是另一个应用标识。第一次打开新版时，把数据和 API Key 搬过来。

use std::{
    fs,
    path::{Path, PathBuf},
};

use crate::store::KEYRING_SERVICE;

const OLD: &str = "com.chaoyang.insight";
const KEYS: [&str; 2] = ["ai-judge", "ai-text"];

/// 这次用哪个数据目录
pub fn data_dir(new: PathBuf) -> PathBuf {
    // 旧标识只在 Windows 上发过安装包
    if !cfg!(windows) {
        return new;
    }
    KEYS.into_iter().for_each(move_key);
    adopt(&new.with_file_name(OLD), new)
}

/// 整个目录改名；搬不动就接着用旧的，下次打开再试
fn adopt(old: &Path, new: PathBuf) -> PathBuf {
    let used = |dir: &Path| dir.join("insight.db").is_file();
    if used(&new) || !used(old) {
        return new;
    }
    // 只删得掉空目录，里面有东西时改名会失败
    let _ = fs::remove_dir(&new);
    match fs::rename(old, &new) {
        Ok(()) => new,
        Err(e) => {
            eprintln!("旧数据没有搬过来，继续用原来的目录：{e}");
            old.to_owned()
        }
    }
}

fn move_key(account: &str) {
    let entry = |service: &str| keyring::Entry::new(service, account).ok();
    let (Some(old), Some(new)) = (entry(OLD), entry(KEYRING_SERVICE)) else {
        return;
    };
    let Ok(key) = old.get_password() else { return };
    // 新的已经有了就不覆盖；确认写进去了才删旧的
    if new.get_password().is_ok() || new.set_password(&key).is_ok() {
        let _ = old.delete_credential();
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn old_data_is_moved_once_and_never_overwrites() {
        let root = std::env::temp_dir().join(format!("insight-moved-{}", std::process::id()));
        let _ = fs::remove_dir_all(&root);
        let (old, new) = (root.join("old"), root.join("new"));
        // 都没有：新用户
        assert_eq!(adopt(&old, new.clone()), new);

        fs::create_dir_all(old.join("attachments/1")).unwrap();
        fs::write(old.join("insight.db"), "旧").unwrap();
        fs::write(old.join("attachments/1/a.png"), "图").unwrap();
        // 新目录里已经有别的东西，搬不动就用旧的
        fs::create_dir_all(new.join("别的")).unwrap();
        assert_eq!(adopt(&old, new.clone()), old);
        assert!(old.join("insight.db").is_file());

        fs::remove_dir(new.join("别的")).unwrap();
        assert_eq!(adopt(&old, new.clone()), new);
        assert!(new.join("attachments/1/a.png").is_file() && !old.exists());

        // 又出现了旧目录，也不动现在的数据
        fs::create_dir_all(&old).unwrap();
        fs::write(old.join("insight.db"), "更旧").unwrap();
        assert_eq!(adopt(&old, new.clone()), new);
        assert_eq!(fs::read_to_string(new.join("insight.db")).unwrap(), "旧");
        fs::remove_dir_all(root).unwrap();
    }
}

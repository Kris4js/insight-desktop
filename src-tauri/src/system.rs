//! 各系统做法不同的几件事：打开网页、选中文件、缩小图片。

use std::path::Path;

use tokio::process::Command;

/// 用默认浏览器打开；调用前要确认地址可信
pub fn open_url(url: &str) -> Result<(), String> {
    #[cfg(windows)]
    let mut command = {
        let mut c = std::process::Command::new("rundll32");
        c.arg("url.dll,FileProtocolHandler");
        c
    };
    #[cfg(not(windows))]
    let mut command = std::process::Command::new("/usr/bin/open");
    command
        .arg(url)
        .spawn()
        .map(|_| ())
        .map_err(|e| format!("无法打开浏览器：{e}"))
}

/// 在访达或资源管理器里选中，不打开
pub fn reveal(path: &Path) -> Result<(), String> {
    #[cfg(windows)]
    let mut command = {
        use std::os::windows::process::CommandExt;
        let mut c = std::process::Command::new("explorer");
        // explorer 只认这种写法；文件名里的引号保存时已经去掉
        c.raw_arg(format!("/select,\"{}\"", path.display()));
        c
    };
    #[cfg(not(windows))]
    let mut command = {
        let mut c = std::process::Command::new("/usr/bin/open");
        c.arg("-R").arg(path);
        c
    };
    command
        .spawn()
        .map(|_| ())
        .map_err(|e| format!("无法打开文件夹：{e}"))
}

/// 用系统自带的工具，把图片转成长边不超过 2400 的 JPEG
pub fn shrink(from: &Path, to: &Path) -> Command {
    #[cfg(windows)]
    {
        const SCRIPT: &str = "$ErrorActionPreference='Stop'; Add-Type -AssemblyName System.Drawing; \
            $i=[Drawing.Image]::FromFile($env:INSIGHT_FROM); \
            $s=[Math]::Min(1,2400/[Math]::Max($i.Width,$i.Height)); \
            $w=[Math]::Max(1,[int]($i.Width*$s)); $h=[Math]::Max(1,[int]($i.Height*$s)); \
            $b=New-Object Drawing.Bitmap $w,$h; $g=[Drawing.Graphics]::FromImage($b); \
            $g.Clear([Drawing.Color]::White); $g.InterpolationMode='HighQualityBicubic'; \
            $g.DrawImage($i,0,0,$w,$h); $b.Save($env:INSIGHT_TO,[Drawing.Imaging.ImageFormat]::Jpeg)";
        let mut c = Command::new("powershell");
        c.args(["-NoProfile", "-NonInteractive", "-Command", SCRIPT])
            .env("INSIGHT_FROM", from)
            .env("INSIGHT_TO", to)
            .creation_flags(0x0800_0000); // 不弹出命令行窗口
        c
    }
    #[cfg(not(windows))]
    {
        let mut c = Command::new("/usr/bin/sips");
        c.args(["-Z", "2400", "-s", "format", "jpeg"])
            .arg(from)
            .arg("--out")
            .arg(to);
        c
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn pictures_become_jpeg() {
        let dir = std::env::temp_dir().join(format!("insight-图片 {}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let to = dir.join("small.jpg");
        let from = Path::new(env!("CARGO_MANIFEST_DIR")).join("icons/icon.png");
        let output = shrink(&from, &to).output().await.unwrap();
        assert!(output.status.success(), "{output:?}");
        assert!(std::fs::read(&to).unwrap().starts_with(&[0xff, 0xd8, 0xff]));
        std::fs::remove_dir_all(dir).unwrap();
    }
}

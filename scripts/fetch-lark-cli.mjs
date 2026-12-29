// 下载要打进 Windows 安装包的飞书 CLI，校验后放到 src-tauri/binaries。
import { createHash } from "node:crypto";
import { execFileSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const VERSION = "1.0.33";
const FILE = `lark-cli-${VERSION}-windows-amd64.zip`;
const SHA256 = "78e02a2b819eb27c413edf7cc33eeac853d97523bc48c6e0be7f618ec4e62599";
const TARGET = "src-tauri/binaries/lark-cli-x86_64-pc-windows-msvc.exe";

const reply = await fetch(`https://github.com/larksuite/cli/releases/download/v${VERSION}/${FILE}`);
if (!reply.ok) throw new Error(`飞书 CLI 下载失败：${reply.status}`);
const bytes = Buffer.from(await reply.arrayBuffer());
const actual = createHash("sha256").update(bytes).digest("hex");
if (actual !== SHA256) throw new Error(`飞书 CLI 校验不通过：${actual}`);

const dir = mkdtempSync(join(tmpdir(), "lark-cli-"));
writeFileSync(join(dir, FILE), bytes);
// Windows 自带的 tar 能解 zip；在目录里运行，免得盘符里的冒号被当成主机名
const tar = process.platform === "win32" ? join(process.env.SystemRoot, "System32", "tar.exe") : "bsdtar";
execFileSync(tar, ["-xf", FILE], { cwd: dir });
mkdirSync("src-tauri/binaries", { recursive: true });
copyFileSync(join(dir, "lark-cli.exe"), TARGET);
rmSync(dir, { recursive: true });
console.log(`已放好 ${TARGET}`);

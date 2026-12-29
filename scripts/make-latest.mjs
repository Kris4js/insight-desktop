// 把安装包和更新索引 latest.json 放到 release-out。
// 下载地址默认是 GitHub Releases；放到别的下载站时用 INSIGHT_DOWNLOAD_BASE 指定。
import { copyFileSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const { version } = JSON.parse(readFileSync("package.json", "utf8"));
const file = `Insight_${version}_x64-setup.exe`;
const built = join(process.env.CARGO_TARGET_DIR ?? "src-tauri/target", "release/bundle/nsis", file);
const repo = process.env.GITHUB_REPOSITORY ?? "Kris4js/insight-desktop";
const base = process.env.INSIGHT_DOWNLOAD_BASE ?? `https://github.com/${repo}/releases/download/v${version}`;

mkdirSync("release-out", { recursive: true });
copyFileSync(built, join("release-out", file));
const latest = {
  version,
  pub_date: new Date().toISOString(),
  platforms: { "windows-x86_64": { signature: readFileSync(`${built}.sig`, "utf8").trim(), url: `${base}/${file}` } },
};
writeFileSync("release-out/latest.json", `${JSON.stringify(latest, null, 2)}\n`);
console.log(`已生成 release-out/${file} 和 latest.json`);

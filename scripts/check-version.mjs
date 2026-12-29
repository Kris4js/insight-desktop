// 版本号写在三个地方，必须一致；打标签发布时还要和标签一致。
import { readFileSync } from "node:fs";

const read = (path) => readFileSync(path, "utf8");
const versions = {
  "package.json": JSON.parse(read("package.json")).version,
  "src-tauri/tauri.conf.json": JSON.parse(read("src-tauri/tauri.conf.json")).version,
  "src-tauri/Cargo.toml": read("src-tauri/Cargo.toml").match(/^version = "(.+)"$/m)?.[1],
};
if (process.env.GITHUB_REF_TYPE === "tag") versions["标签"] = process.env.GITHUB_REF_NAME.replace(/^v/, "");
if (new Set(Object.values(versions)).size !== 1) {
  console.error("版本号不一致：", versions);
  process.exit(1);
}
console.log(`版本 ${versions["package.json"]}`);

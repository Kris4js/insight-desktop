# Insight

把飞书里别人提的事整理成任务，再用看板管起来；也能直接问飞书里的文档和聊天。

- **看板**：项目、优先级、截止日期、子任务、附件、验收清单和过程记录。
- **飞书待办**：读取单聊和你选的群聊，由模型判断哪些要做，自动记成任务并保留原话。默认关闭。
- **问答**：提问时现去飞书搜、现读原文，回答带出处和配图，可以连续追问。
- **MCP 服务**：让本机的 Agent 读取任务、更新状态。

技术栈：Tauri 2、Rust、React。

## 安装

Windows 10 和 11（64 位）：从 Releases 下载 `Insight_x.y.z_x64-setup.exe`。安装包没有代码签名证书，系统可能会提示拦截。装好以后会在后台下载新版，退出时自动装好。

macOS：需要 Rust、Node 和 pnpm，在本目录执行 `make install`。飞书功能要先装好[飞书 CLI](https://github.com/larksuite/cli)；Windows 安装包里已经带了。

## 设置

1. “设置 › 飞书”：登录飞书，可以新建应用，也可以填已有应用。
2. “设置 › 模型”：判断模型的接口要支持 `/systemone`，文本模型的接口要兼容 OpenAI。
3. 项目页点“飞书”，打开自动整理，选要关注的群聊。

只用看板的话，这几步都不用做。

## 数据和隐私

- 任务、附件、问答记录只存在本机。Windows 在 `%APPDATA%\io.github.kris4js.insight`，macOS 在 `~/Library/Application Support/io.github.kris4js.insight`。
- 打开自动整理后，相关消息会发给你设置的模型；常见写法的密码、密钥和手机号会先遮掉，图片无法遮盖。问答读到的段落也会发给模型。
- 判断为不用做的消息，本机只留编号和分数，不留正文。
- API Key 存在系统的凭据管理器或钥匙串里。

## 开发

```bash
make dev     # 热重载开发
make test    # 类型检查与单元测试
```

发布：把 `package.json`、`src-tauri/Cargo.toml` 和 `src-tauri/tauri.conf.json` 的版本号改成一样，推送 `v版本号` 标签。流水线会打包并建一个草稿版本，点“发布”后用户才会收到更新。

## 许可证

[MIT](LICENSE)。用到的第三方内容见 [NOTICE](NOTICE)。

import { invoke } from "@tauri-apps/api/core";
import { useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { Bot, MessageSquare, Rocket, Route, Settings, X } from "./icons";
import { FeishuSettings, ModelSettings } from "./accounts";
import { WINDOWS } from "./platform";
import { NumberField, Segments } from "./ui";
import { UpdateSettings } from "./update";

interface McpStatus {
  enabled: boolean;
  port: number;
  token: string;
  running: boolean;
  error: string | null;
}

/** 停止输入端口后多久生效 */
const SAVE_MS = 600;
const COPIED_MS = 2000;

const CLIENTS = [
  {
    value: "claude",
    title: "Claude Code",
    where: "在终端执行",
    config: (url: string, token: string) =>
      `claude mcp add --transport http --scope user insight ${url} --header "Authorization: Bearer ${token}"`,
  },
  {
    value: "codex",
    title: "Codex",
    where: "加到 ~/.codex/config.toml",
    config: (url: string, token: string) =>
      `[mcp_servers.insight]\nurl = "${url}"\nhttp_headers = { Authorization = "Bearer ${token}" }`,
  },
  {
    value: "json",
    title: "其他",
    where: "加到客户端的 MCP 配置文件",
    config: (url: string, token: string) =>
      JSON.stringify({ mcpServers: { insight: { type: "http", url, headers: { Authorization: `Bearer ${token}` } } } }, null, 2),
  },
] as const;
type Client = (typeof CLIENTS)[number]["value"];

const TOOLS = [
  { name: "list_tasks", title: "读取任务" },
  { name: "update_task_status", title: "更新任务状态" },
];

const ALL_TABS = [
  { value: "feishu", title: "飞书", Icon: MessageSquare, Page: FeishuSettings },
  { value: "ai", title: "模型", Icon: Bot, Page: ModelSettings },
  { value: "mcp", title: "MCP 服务", Icon: Route, Page: McpSettings },
  { value: "update", title: "更新", Icon: Rocket, Page: UpdateSettings },
] as const;
type Tab = (typeof ALL_TABS)[number]["value"];
const TABS = ALL_TABS.filter((t) => WINDOWS || t.value !== "update");

export function SettingsButton() {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button className="rail-item" onClick={() => setOpen(true)}>
        <Settings size={20} trigger="auto" aria-hidden />
        设置
      </button>
      {open && <SettingsPage onClose={() => setOpen(false)} />}
    </>
  );
}

/** 盖住整个窗口：左边选分类，右边是内容；按 Esc 关闭 */
function SettingsPage({ onClose }: { onClose: () => void }) {
  const [tab, setTab] = useState<Tab>("feishu");
  const close = useRef(onClose);
  close.current = onClose;
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") close.current();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);
  const { title, Page } = TABS.find((t) => t.value === tab)!;
  return createPortal(
    <div className="settings-page" role="dialog" aria-label="设置">
      <nav aria-label="设置分类" data-tauri-drag-region>
        <h2 data-tauri-drag-region>设置</h2>
        {TABS.map(({ value, title: label, Icon }) => (
          <button key={value} className="nav-item" aria-current={value === tab ? "page" : undefined} onClick={() => setTab(value)}>
            <Icon size={18} trigger="auto" aria-hidden />
            {label}
          </button>
        ))}
      </nav>
      <div className="settings-main">
        <header data-tauri-drag-region>
          <h1 data-tauri-drag-region>{title}</h1>
          <button className="icon-button" aria-label="关闭设置" data-tip="关闭" onClick={onClose}>
            <X size={16} aria-hidden />
          </button>
        </header>
        <div className="settings-body">
          <Page />
        </div>
      </div>
    </div>,
    document.body,
  );
}

function McpSettings() {
  const [status, setStatus] = useState<McpStatus | null>(null);
  const [failure, setFailure] = useState("");
  const [client, setClient] = useState<Client>("claude");
  const [copied, setCopied] = useState(false);
  /** 已经点过一次“重新生成” */
  const [armed, setArmed] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);

  const run = (command: string, args?: Record<string, unknown>) =>
    invoke<McpStatus>(command, args).then(
      (next) => {
        setStatus(next);
        setFailure("");
      },
      (e) => setFailure(String(e)),
    );
  useEffect(() => {
    void run("mcp_status");
  }, []);
  // 关掉面板时，把还没生效的端口存进去
  const pending = useRef<(() => void) | null>(null);
  useEffect(
    () => () => {
      clearTimeout(timer.current);
      pending.current?.();
    },
    [],
  );
  useEffect(() => {
    if (!copied) return;
    const reset = setTimeout(() => setCopied(false), COPIED_MS);
    return () => clearTimeout(reset);
  }, [copied]);

  if (!status) return <p className={failure ? "error" : "empty"}>{failure || "加载中…"}</p>;

  const configure = (patch: Partial<Pick<McpStatus, "enabled" | "port">>, wait = 0) => {
    const { enabled, port } = { ...status, ...patch };
    setStatus({ ...status, ...patch });
    setCopied(false);
    clearTimeout(timer.current);
    pending.current = () => {
      pending.current = null;
      void run("configure_mcp", { enabled, port });
    };
    timer.current = setTimeout(() => pending.current?.(), wait);
  };

  const { where, config } = CLIENTS.find((c) => c.value === client)!;
  const url = `http://127.0.0.1:${status.port}/mcp`;
  const error = failure || status.error;
  return (
    <section className="form mcp" aria-label="MCP 服务">
      <header>
        <span className="note" role="status">
          <span className={`dot ${status.error ? "rose" : status.running ? "green" : "off"}`} />
          {status.error ? "没有启动" : status.running ? "运行中" : "已关闭"}
        </span>
        <Segments
          label="MCP 服务"
          options={[
            { value: "off", title: "关闭" },
            { value: "on", title: "打开" },
          ]}
          value={status.enabled ? "on" : "off"}
          onChange={(value) => configure({ enabled: value === "on" })}
        />
      </header>
      {error && <p className="error">{error}</p>}

      <div className="form-row">
        <NumberField label="端口" unit="" min={1024} max={65535} value={status.port} onChange={(port) => configure({ port }, SAVE_MS)} />
        <div className="field">
          地址
          <code className="mcp-url">{url}</code>
        </div>
      </div>

      <div className="field">
        接入 Agent
        <Segments
          label="接入 Agent"
          options={CLIENTS}
          value={client}
          onChange={(value) => {
            setClient(value);
            setCopied(false);
          }}
        />
        <div className="mcp-config">
          <span className="note">{where}</span>
          <button
            type="button"
            className="link"
            onClick={() =>
              navigator.clipboard.writeText(config(url, status.token)).then(
                () => setCopied(true),
                (e) => setFailure(`没有复制成功：${String(e)}`),
              )
            }
          >
            {copied ? "已复制" : "复制"}
          </button>
          {/* 界面上不显示密钥，复制时才带上 */}
          <pre>{config(url, "••••••••")}</pre>
        </div>
      </div>

      <div className="field">
        可用工具
        <ul className="mcp-tools">
          {TOOLS.map((t) => (
            <li key={t.name}>
              {t.title}
              <code>{t.name}</code>
            </li>
          ))}
        </ul>
      </div>

      <div className="mcp-key">
        <button
          type="button"
          className={`link ${armed ? "danger" : ""}`}
          onBlur={() => setArmed(false)}
          onClick={() => {
            if (!armed) return setArmed(true);
            setArmed(false);
            setCopied(false);
            void run("reset_mcp_token");
          }}
        >
          {armed ? "旧密钥会失效，再点一次确认" : "重新生成密钥"}
        </button>
      </div>
    </section>
  );
}

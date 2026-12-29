import { invoke } from "@tauri-apps/api/core";
import { useCallback, useEffect, useRef, useState } from "react";
import { Select } from "./menu";
import { DeleteButton } from "./projects";
import { Segments } from "./ui";

/* ---------- 飞书登录 ---------- */

interface LoginStatus {
  /** missing 没装 CLI，no_app 没有应用，no_user 没登录或过期，ready 可以用 */
  state: "missing" | "no_app" | "no_user" | "ready";
  /** Insight 单独登录的；否则是本机飞书 CLI 的 */
  own: boolean;
  app: string;
  user: string;
  /** 还缺的权限 */
  lacking: string[];
  /** 问答还缺的权限 */
  ask_lacking: string[];
  /** 能不能改回本机飞书 CLI 的登录 */
  machine: boolean;
  step: { kind: "app" | "user"; url: string | null } | null;
  error: string | null;
}

/** 等浏览器里确认时，多久看一次结果 */
const WAIT_MS = 1500;

const STATE_TEXT = {
  missing: "没有安装飞书 CLI",
  no_app: "还没有登录",
  no_user: "还没有登录，或登录已过期",
  ready: "已登录",
};

const WAYS = [
  { value: "same", title: "用现在的应用" },
  { value: "new", title: "新建应用" },
  { value: "app", title: "填已有应用" },
] as const;
type Way = (typeof WAYS)[number]["value"];

export function FeishuSettings() {
  const [status, setStatus] = useState<LoginStatus | null>(null);
  const [way, setWay] = useState<Way | null>(null);
  const [id, setId] = useState("");
  const [secret, setSecret] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const load = useCallback(() => invoke<LoginStatus>("feishu_login_status").then(setStatus, (e) => setError(String(e))), []);
  useEffect(() => void load(), [load]);
  const waiting = !!status?.step;
  useEffect(() => {
    if (!waiting) return;
    const timer = setInterval(() => void load(), WAIT_MS);
    return () => clearInterval(timer);
  }, [waiting, load]);

  const run = async (command: string, args: Record<string, unknown> = {}) => {
    setBusy(true);
    setError("");
    try {
      await invoke(command, args);
      setSecret("");
    } catch (e) {
      setError(String(e));
    }
    await load();
    setBusy(false);
  };

  if (!status) return <p className={error ? "error" : "empty"}>{error || "加载中…"}</p>;
  const { state, step } = status;
  const ways = WAYS.filter((w) => w.value !== "same" || status.app);
  const chosen = way && ways.some((w) => w.value === way) ? way : ways[0].value;
  const shown = error || status.error;
  return (
    <form
      className="form mcp"
      aria-label="飞书登录"
      onSubmit={(e) => {
        e.preventDefault();
        void run("start_feishu_login", chosen === "app" ? { how: chosen, id, secret } : { how: chosen });
      }}
    >
      <header>
        <span className="note" role="status">
          <span className={`dot ${state === "ready" ? "green" : "rose"}`} />
          {STATE_TEXT[state]}
          {state === "ready" && `：${status.user}`}
        </span>
        {state === "ready" && !step && <DeleteButton label="退出登录" confirm="确认退出" onDelete={() => void run("log_out_feishu")} />}
      </header>
      {shown && <p className="error">{shown}</p>}
      {state === "ready" && (
        <p className="note">
          应用 {status.app}，{status.own ? "只在 Insight 里用" : "来自本机的飞书 CLI"}
        </p>
      )}
      {status.ask_lacking?.length > 0 && <p className="note">问答还缺权限：{status.ask_lacking.join("、")}。请在飞书开放平台给应用开通后重新登录。</p>}
      {status.lacking.length > 0 && <p className="warning">还缺权限：{status.lacking.join("、")}。请在飞书开放平台给应用开通后重新登录。</p>}

      {step ? (
        <div className="login-step">
          <span>{!step.url ? "正在准备…" : step.kind === "app" ? "请在浏览器里建好飞书应用" : "请在浏览器里确认登录"}</span>
          {step.url && (
            <button type="button" className="link" onClick={() => void run("open_feishu_login")}>
              重新打开网页
            </button>
          )}
          <button type="button" className="link" onClick={() => void run("cancel_feishu_login")}>
            取消
          </button>
        </div>
      ) : (
        state !== "missing" && (
          <>
            <div className="field">
              {state === "ready" ? "换账号登录" : "登录方式"}
              <Segments label="登录方式" options={ways} value={chosen} onChange={setWay} />
            </div>
            {chosen === "app" && (
              <div className="form-row">
                <label>
                  App ID
                  <input value={id} autoComplete="off" placeholder="cli_…" onChange={(e) => setId(e.target.value)} />
                </label>
                <label>
                  App Secret
                  <input type="password" autoComplete="off" value={secret} onChange={(e) => setSecret(e.target.value)} />
                </label>
              </div>
            )}
            <div className="speech-actions">
              <button className="primary" disabled={busy || (chosen === "app" && (!id.trim() || !secret.trim()))}>
                {state === "ready" ? "重新登录" : "登录飞书"}
              </button>
              {status.machine && (
                <button type="button" className="link" disabled={busy} onClick={() => void run("use_machine_feishu")}>
                  改用本机飞书 CLI 的登录
                </button>
              )}
            </div>
          </>
        )
      )}
    </form>
  );
}

/* ---------- 模型 ---------- */

type Kind = "judge" | "text";

interface Choice {
  source: "magpie" | "custom";
  base: string;
  models: string[];
}

interface AiStatus {
  judge: Choice & { has_key: boolean };
  text: Choice & { has_key: boolean };
  /** 这台电脑上有没有 Magpie */
  magpie: boolean;
}

const SOURCES = [
  { value: "magpie", title: "本机 Magpie" },
  { value: "custom", title: "自己填接口" },
] as const;

const KINDS = {
  judge: {
    title: "判断模型",
    note: "判断消息要不要记成任务，接口要支持 /systemone",
    base: "https://api.typesafe.ai/v1",
    magpie: ["typesafe/jev-latest"],
    custom: ["jev-latest"],
    labels: ["模型"],
  },
  text: {
    title: "文本模型",
    note: "起标题、看图、回答问题，接口要兼容 OpenAI；要看图就选支持图片的模型",
    base: "https://…/v1",
    magpie: ["workbuddy-ai/kimi-k3.2-flash", "workbuddy-ai/hy4.1-flash"],
    custom: ["", ""],
    labels: ["首选模型", "备用模型（可不填）"],
  },
};

export function ModelSettings() {
  const [status, setStatus] = useState<AiStatus | null>(null);
  const [error, setError] = useState("");
  useEffect(() => {
    invoke<AiStatus>("ai_status").then(setStatus, (e) => setError(String(e)));
  }, []);
  if (!status) return <p className={error ? "error" : "empty"}>{error || "加载中…"}</p>;
  return (
    <div className="ai-forms">
      <ModelForm kind="judge" status={status} onSaved={setStatus} />
      <ModelForm kind="text" status={status} onSaved={setStatus} />
    </div>
  );
}

function ModelForm({ kind, status, onSaved }: { kind: Kind; status: AiStatus; onSaved: (status: AiStatus) => void }) {
  const about = KINDS[kind];
  const used = status[kind];
  const [choice, setChoice] = useState<Choice>({ source: used.source, base: used.base, models: used.models });
  const [key, setKey] = useState("");
  const [busy, setBusy] = useState<"save" | "list" | null>(null);
  const [found, setFound] = useState<string[]>([]);
  const [error, setError] = useState("");
  const [saved, setSaved] = useState(false);
  const alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);

  const change = (patch: Partial<Choice>) => {
    setChoice((c) => ({ ...c, ...patch }));
    setSaved(false);
    setError("");
  };
  const setModel = (at: number, value: string) => change({ models: about.labels.map((_, i) => (i === at ? value : (choice.models[i] ?? ""))) });
  const switchTo = (source: Choice["source"]) => {
    setFound([]);
    setKey("");
    // 换回正在用的来源时，恢复原来填的
    if (source === used.source) change({ source, base: used.base, models: used.models });
    else change({ source, base: source === "custom" && kind === "judge" ? about.base : "", models: about[source] });
  };
  const call = async (what: "save" | "list") => {
    setBusy(what);
    setError("");
    setSaved(false);
    const args = { kind, choice, key: key || null };
    try {
      if (what === "list") {
        const all = await invoke<string[]>("list_ai_models", args);
        if (!alive.current) return;
        setFound(all);
        if (!all.length) setError("这个接口没有列出模型，请直接填模型名");
      } else {
        const next = await invoke<AiStatus>("save_ai", args);
        if (!alive.current) return;
        onSaved(next);
        setChoice({ source: next[kind].source, base: next[kind].base, models: next[kind].models });
        setKey("");
        setSaved(true);
      }
    } catch (e) {
      if (alive.current) setError(String(e));
    }
    if (alive.current) setBusy(null);
  };

  const custom = choice.source === "custom";
  const keeps = custom && used.has_key && used.source === "custom" && choice.base === used.base;
  return (
    <form
      className="form mcp"
      aria-label={about.title}
      onSubmit={(e) => {
        e.preventDefault();
        void call("save");
      }}
    >
      <header>
        <h3>{about.title}</h3>
        <span className="note" />
        <Segments label={`${about.title}来源`} options={SOURCES} value={choice.source} onChange={switchTo} />
      </header>
      <p className="note">{about.note}</p>
      {!custom && !status.magpie && <p className="warning">这台电脑上没有找到 Magpie，请选“自己填接口”。</p>}
      {custom && (
        <div className="form-row">
          <label>
            接口地址
            <input value={choice.base} autoComplete="off" placeholder={about.base} onChange={(e) => change({ base: e.target.value })} />
          </label>
          <label>
            API Key
            <input
              type="password"
              autoComplete="off"
              value={key}
              placeholder={keeps ? "已保存，留空就用原来的" : ""}
              onChange={(e) => {
                setKey(e.target.value);
                setSaved(false);
              }}
            />
          </label>
        </div>
      )}
      <div className="form-row">
        {about.labels.map((label, i) => (
          <div key={label} className="field">
            {label}
            <input aria-label={label} value={choice.models[i] ?? ""} autoComplete="off" onChange={(e) => setModel(i, e.target.value)} />
            {found.length > 0 && (
              <Select
                label={`从列表里选${label}`}
                options={[{ value: "", title: "从列表里选" }, ...found.map((m) => ({ value: m, title: m }))]}
                value={found.includes(choice.models[i] ?? "") ? choice.models[i] : ""}
                onChange={(m) => m && setModel(i, m)}
              />
            )}
          </div>
        ))}
      </div>
      {error && <p className="error">{error}</p>}
      <div className="speech-actions">
        <button className="primary" disabled={!!busy || !choice.models[0]?.trim() || (custom && !choice.base.trim())}>
          {busy === "save" ? "正在试用…" : "试用并保存"}
        </button>
        {kind === "text" && (
          <button type="button" className="link" disabled={!!busy || (custom && !choice.base.trim())} onClick={() => void call("list")}>
            {busy === "list" ? "正在读取…" : "读取可用模型"}
          </button>
        )}
        {saved && (
          <span className="note" role="status">
            已保存，下次处理时生效
          </span>
        )}
      </div>
    </form>
  );
}

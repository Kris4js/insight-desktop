import { invoke } from "@tauri-apps/api/core";
import { useCallback, useEffect, useState } from "react";

interface UpdateStatus {
  current: string;
  /** idle 没有新版，downloading 正在下载，ready 退出时会装，blocked 自动装没成功 */
  state: "idle" | "downloading" | "ready" | "blocked";
  version: string | null;
  error: string | null;
}

const REFRESH_MS = 3000;

export function UpdateSettings() {
  const [status, setStatus] = useState<UpdateStatus | null>(null);
  const [busy, setBusy] = useState(false);
  const [checked, setChecked] = useState(false);
  const [error, setError] = useState("");
  const load = useCallback(() => invoke<UpdateStatus>("update_status").then(setStatus, (e) => setError(String(e))), []);
  useEffect(() => {
    void load();
    const timer = setInterval(() => void load(), REFRESH_MS);
    return () => clearInterval(timer);
  }, [load]);

  const run = async (command: string) => {
    setBusy(true);
    setError("");
    try {
      await invoke(command);
      setChecked(true);
    } catch (e) {
      setError(String(e));
    }
    await load();
    setBusy(false);
  };

  if (!status) return <p className={error ? "error" : "empty"}>{error || "加载中…"}</p>;
  const { state, version } = status;
  const shown = error || status.error;
  const waiting = state === "ready" || state === "blocked";
  const text = {
    idle: checked && !shown ? "已经是最新版" : "",
    downloading: `正在下载 ${version}`,
    ready: `${version} 已下载，退出时自动装好`,
    blocked: `${version} 自动安装没有成功，可能被安全软件拦住了`,
  }[state];
  return (
    <div className="form mcp">
      <header>
        <span className="note" role="status">
          当前版本 {status.current}
          {text && `，${text}`}
        </span>
      </header>
      {shown && <p className="error">{shown}</p>}
      <div className="speech-actions">
        {waiting ? (
          <button type="button" className="primary" disabled={busy} onClick={() => void run("install_update")}>
            重启更新
          </button>
        ) : (
          <button type="button" className="primary" disabled={busy || state === "downloading"} onClick={() => void run("check_update")}>
            {busy ? "正在检查…" : "检查更新"}
          </button>
        )}
      </div>
    </div>
  );
}

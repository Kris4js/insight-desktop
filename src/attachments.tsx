import { invoke } from "@tauri-apps/api/core";
import { useEffect, useRef, useState } from "react";
import { File as FileIcon, FileAlert, X } from "./icons";
import { FOLDER } from "./platform";
import type { TaskAttachment } from "./planner";
import { Middle } from "./text";

const readable = (bytes: number) => (bytes < 1024 * 1024 ? `${Math.max(1, Math.round(bytes / 1024))} KB` : `${(bytes / 1024 / 1024).toFixed(1)} MB`);

const MAX_BYTES = 100 * 1024 * 1024;
const PREVIEWS = ["image/png", "image/jpeg", "image/gif", "image/webp"];

/** 选好了还没存的文件；新任务要等创建后才有地方放 */
export interface Waiting {
  key: number;
  file: File;
  failed?: boolean;
}

let lastKey = 0;
/** 太大的不收，返回原因 */
export function accept(files: File[]): { waiting: Waiting[]; refused: string } {
  const big = files.filter((f) => f.size > MAX_BYTES);
  return {
    waiting: files.filter((f) => f.size <= MAX_BYTES).map((file) => ({ key: ++lastKey, file })),
    refused: big.length ? `${big.map((f) => f.name).join("、")} 超过 100 MB` : "",
  };
}

/** 在页面任何地方粘贴或拖入文件都算；返回是否正拖着文件 */
export function useIncomingFiles(onFiles: (files: File[]) => void): boolean {
  const [over, setOver] = useState(false);
  const handle = useRef(onFiles);
  handle.current = onFiles;
  useEffect(() => {
    const hasFiles = (e: DragEvent) => !!e.dataTransfer?.types.includes("Files");
    const paste = (e: ClipboardEvent) => {
      const data = e.clipboardData;
      const files = [...(data?.files ?? [])];
      // 从表格、文档复制的文字会附带一张图，按文字粘贴
      if (!data || !files.length || (data.types.includes("text/html") && data.types.includes("text/plain"))) return;
      e.preventDefault();
      handle.current(files);
    };
    const drag = (e: DragEvent) => {
      if (!hasFiles(e)) return;
      e.preventDefault();
      setOver(true);
    };
    const leave = (e: DragEvent) => {
      if (!e.relatedTarget) setOver(false);
    };
    const drop = (e: DragEvent) => {
      if (!hasFiles(e)) return;
      // 不拦下来，整个窗口会跳去打开这个文件
      e.preventDefault();
      setOver(false);
      handle.current([...e.dataTransfer!.files]);
    };
    window.addEventListener("paste", paste);
    window.addEventListener("dragover", drag);
    window.addEventListener("dragleave", leave);
    window.addEventListener("drop", drop);
    return () => {
      window.removeEventListener("paste", paste);
      window.removeEventListener("dragover", drag);
      window.removeEventListener("dragleave", leave);
      window.removeEventListener("drop", drop);
    };
  }, []);
  return over;
}

function WaitingFile({ item, saving, onRemove }: { item: Waiting; saving: boolean; onRemove: () => void }) {
  const [url, setUrl] = useState("");
  useEffect(() => {
    if (!PREVIEWS.includes(item.file.type)) return;
    const made = URL.createObjectURL(item.file);
    setUrl(made);
    return () => URL.revokeObjectURL(made);
  }, [item.file]);
  const note = item.failed ? "没有存成" : saving ? "正在保存…" : readable(item.file.size);
  return (
    <li>
      {url && !item.failed ? (
        <span className="attachment-image waiting">
          <img src={url} alt={item.file.name} />
        </span>
      ) : (
        <span className={`attachment-file ${item.failed ? "late" : ""}`}>
          <FileIcon size={18} aria-hidden />
          <Middle text={item.file.name} />
          <span className="note">{note}</span>
        </span>
      )}
      <button type="button" className="icon-button small attachment-remove" aria-label={`移除 ${item.file.name}`} data-tip="移除" onClick={onRemove}>
        <X size={12} />
      </button>
    </li>
  );
}

/** 已经存下的要点两次才移除 */
function RemoveButton({ name, onRemove }: { name: string; onRemove: () => void }) {
  const [asking, setAsking] = useState(false);
  return (
    <button
      type="button"
      className={`icon-button small attachment-remove ${asking ? "asking" : ""}`}
      aria-label={asking ? `确认移除 ${name}` : `移除 ${name}`}
      data-tip={asking ? "再点一次移除" : "移除"}
      onBlur={() => setAsking(false)}
      onClick={() => (asking ? onRemove() : setAsking(true))}
    >
      <X size={12} />
    </button>
  );
}

interface AttachmentsProps {
  items: TaskAttachment[];
  waiting: Waiting[];
  /** 任务已经建好，等着的文件正在存 */
  saving: boolean;
  onDrop: (key: number) => void;
  onRemove: (id: number) => void;
  onError: (message: string) => void;
}

/** 图片点开看大图，文件在访达里显示；别人发来的文件不直接打开。 */
export function Attachments({ items, waiting, saving, onDrop, onRemove, onError }: AttachmentsProps) {
  const reveal = (id: number) => void invoke("reveal_attachment", { id }).catch((e) => onError(String(e)));
  return (
    <ul className="attachments">
      {items.map((a) => (
        <li key={a.id}>
          {a.size == null ? (
            <span className="attachment-file" data-tip={a.error ?? undefined}>
              <FileAlert size={18} aria-hidden />
              <Middle text={a.kind === "image" ? "图片" : a.name} tip={!a.error} />
              <span className="note">{a.error ? "没有下载成功，请到飞书里看" : "等待下载…"}</span>
            </span>
          ) : a.kind === "image" ? (
            <Picture item={a} onReveal={() => reveal(a.id)} />
          ) : (
            <button type="button" className="attachment-file" data-tip={`${a.name}\n点击在${FOLDER}中显示`} onClick={() => reveal(a.id)}>
              <FileIcon size={18} aria-hidden />
              <Middle text={a.name} tip={false} />
              <span className="note">{readable(a.size)}</span>
            </button>
          )}
          {a.own && <RemoveButton name={a.name} onRemove={() => onRemove(a.id)} />}
        </li>
      ))}
      {waiting.map((w) => (
        <WaitingFile key={w.key} item={w} saving={saving} onRemove={() => onDrop(w.key)} />
      ))}
    </ul>
  );
}

function Picture({ item, onReveal }: { item: TaskAttachment; onReveal: () => void }) {
  const [url, setUrl] = useState("");
  const [error, setError] = useState("");
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    let made = "";
    let stale = false;
    invoke<ArrayBuffer>("load_attachment", { id: item.id }).then(
      (bytes) => {
        if (stale) return;
        const type = item.name.split(".").pop()!.toLowerCase();
        made = URL.createObjectURL(new Blob([bytes], { type: `image/${type === "jpg" ? "jpeg" : type}` }));
        setUrl(made);
      },
      (e) => !stale && setError(String(e)),
    );
    return () => {
      stale = true;
      if (made) URL.revokeObjectURL(made);
    };
  }, [item.id, item.name]);

  if (error) return <span className="attachment-file late">{error}</span>;
  return (
    <>
      <button type="button" className="attachment-image" aria-label="看大图" onClick={() => dialog.current?.showModal()}>
        {url && <img src={url} alt={item.name} />}
      </button>
      <dialog
        ref={dialog}
        className="lightbox"
        aria-label={item.name}
        onClick={(e) => {
          // 点图片以外的地方关闭
          if (e.target === e.currentTarget) e.currentTarget.close();
        }}
      >
        {url && <img src={url} alt={item.name} />}
        {item.caption && <p>{item.caption}</p>}
        <footer>
          <button type="button" className="link" onClick={onReveal}>
            在{FOLDER}中显示
          </button>
          <button type="button" className="icon-button" aria-label="关闭大图" onClick={() => dialog.current?.close()}>
            <X size={16} />
          </button>
        </footer>
      </dialog>
    </>
  );
}

import { invoke } from "@tauri-apps/api/core";
import { Fragment, useEffect, useLayoutEffect, useRef, useState } from "react";
import { File as FileIcon, X } from "./icons";

interface SaidFile {
  kind: string;
  key: string;
  name: string;
}

/** 聊天里的一条消息；每次从飞书现读，本机不存 */
interface Said {
  id: string;
  /** 毫秒时间戳 */
  at: number;
  mine: boolean;
  /** 说话人的编号，用来分组 */
  from: string;
  sender: string;
  text: string;
  files: SaidFile[];
  /** 属于点开的这件事；其余是前后的聊天 */
  counted: boolean;
}

/** 同一个人隔这么久再说话，就另起一组 */
const PAUSE_MS = 5 * 60_000;
const FORWARD = "[转发的会话记录]";
const PICTURE = "[图片]";
const day = (at: number) => new Date(at).toLocaleDateString("zh-CN", { month: "long", day: "numeric" });
const clock = (at: number) => new Date(at).toLocaleTimeString("zh-CN", { hour: "2-digit", minute: "2-digit" });

/** 飞书不给图片格式，看开头几个字节 */
function imageType(bytes: ArrayBuffer): string {
  const [a, b] = new Uint8Array(bytes.slice(0, 2));
  if (a === 0x89) return "image/png";
  if (a === 0xff && b === 0xd8) return "image/jpeg";
  if (a === 0x47) return "image/gif";
  return a === 0x52 ? "image/webp" : "";
}

interface PhotoProps {
  /** 换了编号才重新读 */
  id: string;
  alt: string;
  load: () => Promise<ArrayBuffer>;
}

export function Photo({ id, alt, load }: PhotoProps) {
  const [url, setUrl] = useState("");
  const [failed, setFailed] = useState("");
  const dialog = useRef<HTMLDialogElement>(null);
  const latest = useRef(load);
  latest.current = load;
  useEffect(() => {
    let made = "";
    let stale = false;
    latest.current().then(
      (bytes) => {
        if (stale) return;
        made = URL.createObjectURL(new Blob([bytes], { type: imageType(bytes) }));
        setUrl(made);
      },
      (e) => !stale && setFailed(String(e)),
    );
    return () => {
      stale = true;
      if (made) URL.revokeObjectURL(made);
    };
  }, [id]);

  if (failed) {
    return (
      <span className="talk-file" data-tip={failed}>
        图片没有读到
      </span>
    );
  }
  return (
    <>
      <button type="button" className="talk-photo" aria-label="看大图" disabled={!url} onClick={() => dialog.current?.showModal()}>
        {url && <img src={url} alt={alt} />}
      </button>
      <dialog
        ref={dialog}
        className="lightbox"
        aria-label={alt}
        // 不让 Esc 顺带关掉下面的抽屉
        onKeyDown={(e) => e.stopPropagation()}
        onClick={(e) => {
          if (e.target === e.currentTarget) e.currentTarget.close();
        }}
      >
        {url && <img src={url} alt={alt} />}
        <footer>
          <span />
          <button type="button" className="icon-button" aria-label="关闭大图" onClick={() => dialog.current?.close()}>
            <X size={16} />
          </button>
        </footer>
      </dialog>
    </>
  );
}

/** 正文里的占位换成真的图片和文件 */
function Words({ said }: { said: Said }) {
  const images = said.files.filter((f) => f.kind === "image");
  const files = said.files.filter((f) => f.kind !== "image");
  const forwarded = said.text.startsWith(FORWARD);
  let text = forwarded ? said.text.slice(FORWARD.length) : said.text;
  for (const f of files) text = text.replace(`[文件 ${f.name}]`, "").replace("[视频]", "");
  const parts = text.split(PICTURE);
  return (
    <>
      {forwarded && <strong className="talk-forward">转发的会话记录</strong>}
      {parts.map((part, i) => (
        <Fragment key={i}>
          {part.trim() && <span>{part.trim()}</span>}
          {i < parts.length - 1 && (images[i] ? <Photo id={images[i].key} alt="聊天里的图片" load={() => invoke<ArrayBuffer>("load_feishu_image", { messageId: said.id, key: images[i].key })} /> : <span>{PICTURE}</span>)}
        </Fragment>
      ))}
      {files.map((f) => (
        <span key={f.key} className="talk-file">
          <FileIcon size={16} aria-hidden />
          {f.name}
        </span>
      ))}
    </>
  );
}

/** 一件事前后的聊天：自己的在右边，别人的在左边 */
export function Talk({ id, group, onReplay }: { id: number; group: boolean; onReplay: () => void }) {
  const [all, setAll] = useState<Said[] | null>(null);
  const [error, setError] = useState("");
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    let stale = false;
    invoke<Said[]>("load_feishu_talk", { id }).then(
      (next) => !stale && setAll(next),
      (e) => !stale && setError(String(e)),
    );
    return () => {
      stale = true;
    };
  }, [id]);
  // 停在这件事的第一句，上面留一点前文
  useLayoutEffect(() => {
    const first = box.current?.querySelector<HTMLElement>(".counted");
    if (box.current && first) box.current.scrollTop = first.offsetTop - 72;
  }, [all]);

  return (
    <div className="talk">
      {error ? (
        <p className="error">{error}</p>
      ) : !all ? (
        <p className="empty">正在读取聊天…</p>
      ) : (
        <div ref={box} className="talk-room" role="log" aria-label="聊天记录" tabIndex={0}>
          {all.map((m, i) => {
            const before = all[i - 1];
            const after = all[i + 1];
            const newDay = !before || day(before.at) !== day(m.at);
            const joins = (a: Said | undefined, b: Said | undefined) => !!a && !!b && a.from === b.from && b.at - a.at < PAUSE_MS && day(a.at) === day(b.at);
            const head = !joins(before, m);
            const last = !joins(m, after);
            return (
              <Fragment key={m.id}>
                {newDay && <span className="talk-day">{day(m.at)}</span>}
                <div className={["talk-line", m.mine && "mine", head && "head", last && "last", m.counted && "counted"].filter(Boolean).join(" ")}>
                  <div className="talk-bubble" data-tip={group && !m.mine ? m.sender : undefined}>
                    <span className="sr-only">{m.mine ? "我" : m.sender}：</span>
                    <Words said={m} />
                    <time>{clock(m.at)}</time>
                  </div>
                  {m.counted && <span className="pill warn">相关</span>}
                </div>
              </Fragment>
            );
          })}
        </div>
      )}
      <footer>
        <button type="button" className="link" onClick={onReplay}>
          看处理过程
        </button>
      </footer>
    </div>
  );
}

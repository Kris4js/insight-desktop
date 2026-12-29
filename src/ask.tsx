import { Channel, invoke } from "@tauri-apps/api/core";
import { Fragment, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { ChevronRight, File as FileIcon, MessageSquare, Plus, Scroll, Search, Sparkles } from "./icons";
import { DeleteButton } from "./projects";
import { Photo } from "./talk";
import { Middle } from "./text";

interface Source {
  /** other 是暂时读不了的表格、文件等 */
  kind: "doc" | "chat" | "other";
  title: string;
  url: string;
  owner: string;
  updated: string;
}

interface Reply {
  words: string[];
  found: Source[];
  /** [1] 是 sources 的编号，图片单独一行 */
  text: string;
  sources: Source[];
  /** 正文引用到的编号，从 1 开始 */
  cited: number[];
  no_chats: string | null;
}

interface Turn {
  id: number;
  talk: number;
  question: string;
  reply: Reply;
  created_at: string;
}

interface TalkItem {
  id: number;
  title: string;
  updated_at: string;
}

type AskEvent =
  | { type: "words"; words: string[] }
  | { type: "found"; found: Source[]; no_chats: string | null }
  | { type: "text"; text: string; sources: Source[] };

/** 正在回答的问题 */
interface Live {
  talk: number | null;
  question: string;
  words: string[];
  found: Source[] | null;
  no_chats: string | null;
  text: string;
  sources: Source[];
  error: string;
}

interface State {
  talks: TalkItem[];
  /** 打开的对话；null 是新问题 */
  talk: number | null;
  turns: Turn[];
  live: Live | null;
  error: string;
}

/* 放在组件外面：回答到一半切到别的页面，回来还能接着看 */
let state: State = { talks: [], talk: null, turns: [], live: null, error: "" };
const watchers = new Set<() => void>();
function update(patch: Partial<State>) {
  state = { ...state, ...patch };
  watchers.forEach((w) => w());
}
function watch(watcher: () => void) {
  watchers.add(watcher);
  return () => void watchers.delete(watcher);
}
const failed = (e: unknown) => update({ error: String(e) });

const loadTalks = () => invoke<TalkItem[]>("list_asks").then((talks) => update({ talks }), failed);

async function openTalk(talk: number | null) {
  update({ talk, turns: [], error: "" });
  if (talk === null) return;
  try {
    const turns = await invoke<Turn[]>("load_ask", { talk });
    if (state.talk === talk) update({ turns });
  } catch (e) {
    failed(e);
  }
}

async function removeTalk(talk: number) {
  try {
    await invoke("delete_ask", { talk });
    if (state.talk === talk) await openTalk(null);
    await loadTalks();
  } catch (e) {
    failed(e);
  }
}

async function start(question: string) {
  const talk = state.talk;
  const patch = (next: Partial<Live>) => state.live && update({ live: { ...state.live, ...next } });
  update({ error: "", live: { talk, question, words: [], found: null, no_chats: null, text: "", sources: [], error: "" } });
  const onEvent = new Channel<AskEvent>();
  onEvent.onmessage = ({ type: _, ...next }) => patch(next);
  try {
    const turn = await invoke<Turn>("ask_feishu", { talk, question, onEvent });
    // 回答时换到了别的对话，就不把人拉回来
    if (state.talk === talk) update({ talk: turn.talk, turns: [...state.turns, turn], live: null });
    else update({ live: null });
    await loadTalks();
  } catch (e) {
    patch({ error: String(e) });
  }
}

const openSource = (s: Source) => void invoke("open_feishu_page", { url: s.url }).catch(failed);

const ICONS = { doc: Scroll, chat: MessageSquare, other: FileIcon };

function SourceChip({ source }: { source: Source }) {
  const Icon = ICONS[source.kind];
  return (
    <button type="button" className={`ask-chip is-${source.kind}`} onClick={() => openSource(source)}>
      <Icon size={14} aria-hidden />
      <Middle text={source.title} tail={6} />
    </button>
  );
}

/* ---------- 正文 ---------- */

const INLINE = /(\*\*.+?\*\*|`[^`]+`|\[\d+\]|\[[^\]]+\]\([^)\s]+\))/g;

function inline(text: string, sources: Source[]): ReactNode[] {
  return text.split(INLINE).map((part, i) => {
    if (part.startsWith("**") && part.endsWith("**") && part.length > 4) return <strong key={i}>{inline(part.slice(2, -2), sources)}</strong>;
    if (part.startsWith("`") && part.endsWith("`") && part.length > 2) return <code key={i}>{part.slice(1, -1)}</code>;
    const source = /^\[\d+\]$/.test(part) ? sources[Number(part.slice(1, -1)) - 1] : undefined;
    if (source) {
      return (
        <button key={i} type="button" className="ask-cite" aria-label={`打开${source.title}`} data-tip={source.title} onClick={() => openSource(source)}>
          {part.slice(1, -1)}
        </button>
      );
    }
    const link = part.match(/^\[([^\]]+)\]\(([^)\s]+)\)$/);
    return link ? (
      <span key={i} data-tip={link[2]}>
        {link[1]}
      </span>
    ) : (
      part
    );
  });
}

/** 只认回答里会出现的几种 Markdown */
function Answer({ text, sources }: { text: string; sources: Source[] }) {
  const lines = text.split("\n");
  const blocks: ReactNode[] = [];
  /** 从 i 起连续符合条件的行 */
  const run = (i: number, fits: (line: string) => boolean) => {
    let end = i;
    while (end < lines.length && fits(lines[end])) end++;
    return lines.slice(i, end);
  };
  const image = (line: string) => line.match(/^!\[([^\]]*)\]\(([\w-]+)\)$/);
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (!line.trim()) continue;
    if (image(line)) {
      const all = run(i, (l) => !!image(l));
      blocks.push(
        <div key={i} className="ask-images">
          {all.map((l) => {
            const [, alt, token] = image(l)!;
            return <Photo key={token} id={token} alt={alt || "文档里的图片"} load={() => invoke<ArrayBuffer>("load_ask_image", { token })} />;
          })}
        </div>,
      );
      i += all.length - 1;
      continue;
    }
    if (line.startsWith("```")) {
      const body = run(i + 1, (l) => !l.startsWith("```"));
      blocks.push(<pre key={i}>{body.join("\n")}</pre>);
      i += body.length + 1;
      continue;
    }
    if (line.trim().startsWith("|")) {
      const all = run(i, (l) => l.trim().startsWith("|"));
      const rows = all.filter((l) => !/^[\s|:-]+$/.test(l)).map((l) => l.trim().replace(/^\||\|$/g, "").split("|"));
      blocks.push(
        <div key={i} className="ask-table">
          <table>
            <tbody>
              {rows.map((cells, r) => (
                <tr key={r}>{cells.map((c, n) => (r ? <td key={n}>{inline(c.trim(), sources)}</td> : <th key={n}>{inline(c.trim(), sources)}</th>))}</tr>
              ))}
            </tbody>
          </table>
        </div>,
      );
      i += all.length - 1;
      continue;
    }
    const heading = line.match(/^#{1,6}\s+(.*)/);
    const item = line.match(/^(\s*)([-*•]|\d+[.、)])\s+(.*)/);
    if (heading) blocks.push(<h3 key={i}>{inline(heading[1], sources)}</h3>);
    else if (item) {
      blocks.push(
        <div key={i} className="ask-item" style={{ marginLeft: Math.min(3, Math.floor(item[1].length / 2)) * 18 }}>
          <span>{/\d/.test(item[2]) ? item[2] : "•"}</span>
          <p>{inline(item[3], sources)}</p>
        </div>,
      );
    } else blocks.push(<p key={i}>{inline(line, sources)}</p>);
  }
  return <div className="ask-answer">{blocks}</div>;
}

/* ---------- 一问一答 ---------- */

interface StepsProps {
  words: string[];
  found: Source[] | null;
  noChats: string | null;
  /** 还在回答 */
  busy: string;
}

function Steps({ words, found, noChats, busy }: StepsProps) {
  const [open, setOpen] = useState(false);
  const shown = open || !!busy;
  return (
    <section className="ask-steps">
      <button type="button" aria-expanded={shown} disabled={!!busy} onClick={() => setOpen(!open)}>
        <ChevronRight size={14} aria-hidden />
        {busy || `搜了 ${words.length} 组词，找到 ${found?.length ?? 0} 份资料`}
      </button>
      {shown && words.length > 0 && (
        <div className="ask-chips">
          {words.map((w) => (
            <span key={w} className="ask-chip">
              <Search size={12} aria-hidden />
              {w}
            </span>
          ))}
        </div>
      )}
      {shown && found && found.length > 0 && (
        <div className="ask-chips">
          {found.map((s) => (
            <SourceChip key={s.url} source={s} />
          ))}
        </div>
      )}
      {noChats && <p className="note">这次没有搜聊天记录：{noChats}</p>}
    </section>
  );
}

function Past({ turn: { question, reply } }: { turn: Turn }) {
  return (
    <article className="ask-turn">
      <p className="ask-question">{question}</p>
      <Steps words={reply.words} found={reply.found} noChats={reply.no_chats} busy="" />
      <Answer text={reply.text} sources={reply.sources} />
      {reply.cited.length > 0 && (
        <section className="ask-sources">
          <h4>参考资料</h4>
          {reply.cited.map((n) => {
            const s = reply.sources[n - 1];
            const Icon = ICONS[s.kind];
            return (
              <button key={n} type="button" onClick={() => openSource(s)}>
                <span className="ask-cite">{n}</span>
                <Icon size={16} aria-hidden />
                <Middle text={s.title} tail={8} />
                <span className="note">{[s.owner, s.updated].filter(Boolean).join("，")}</span>
              </button>
            );
          })}
        </section>
      )}
    </article>
  );
}

function Now({ live }: { live: Live }) {
  const busy = live.error ? "没有答完" : live.text ? "正在回答…" : live.found ? "正在读原文…" : live.words.length ? "正在搜索飞书…" : "正在理解问题…";
  return (
    <article className="ask-turn" aria-busy={!live.error}>
      <p className="ask-question">{live.question}</p>
      <Steps words={live.words} found={live.found} noChats={live.no_chats} busy={busy} />
      {live.text && <Answer text={live.text} sources={live.sources} />}
      {live.error && (
        <p className="error">
          {live.error}
          <button type="button" className="link" onClick={() => void start(live.question)}>
            重试
          </button>
        </p>
      )}
    </article>
  );
}

/** 离底部这么近，就跟着新出的字往下滚 */
const NEAR = 80;

export function Ask() {
  const { talks, talk, turns, live, error } = useSyncExternalStore(watch, () => state);
  const [question, setQuestion] = useState("");
  const room = useRef<HTMLDivElement>(null);
  const follow = useRef(true);
  const here = live && live.talk === talk ? live : null;
  const running = !!live && !live.error;

  useEffect(() => void loadTalks(), []);
  useLayoutEffect(() => {
    if (room.current && follow.current) room.current.scrollTop = room.current.scrollHeight;
  }, [here, turns]);
  // 图片读完会变高，也要跟着
  useEffect(() => {
    const r = room.current;
    if (!r) return;
    const onLoad = () => {
      if (follow.current) r.scrollTop = r.scrollHeight;
    };
    r.addEventListener("load", onLoad, true);
    return () => r.removeEventListener("load", onLoad, true);
  }, []);

  const send = () => {
    const text = question.trim();
    if (!text || running) return;
    follow.current = true;
    setQuestion("");
    void start(text);
  };
  const open = (id: number | null) => {
    follow.current = true;
    void openTalk(id);
  };
  const empty = !turns.length && !here;

  return (
    <>
      <aside className="ask-side" aria-label="问过的问题">
        <button type="button" className="nav-item" aria-current={talk === null ? "page" : undefined} onClick={() => open(null)}>
          <Plus size={16} aria-hidden />
          新问题
        </button>
        <div className="ask-talks">
          {talks.map((t) => (
            <button key={t.id} type="button" className="nav-item" aria-current={t.id === talk ? "page" : undefined} onClick={() => open(t.id)}>
              <Middle text={t.title} tail={4} />
            </button>
          ))}
        </div>
        {talk !== null && <DeleteButton key={talk} label="删除这次对话" confirm="确认删除" onDelete={() => void removeTalk(talk)} />}
      </aside>
      <section className="ask-main">
        <div
          ref={room}
          className="ask-room"
          onScroll={({ currentTarget: r }) => {
            follow.current = r.scrollHeight - r.scrollTop - r.clientHeight < NEAR;
          }}
        >
          {empty && (
            <div className="empty-state">
              <Sparkles size={32} aria-hidden />
              <h2>问问飞书里的内容</h2>
            </div>
          )}
          {turns.map((t) => (
            <Fragment key={t.id}>
              <Past turn={t} />
            </Fragment>
          ))}
          {here && <Now live={here} />}
        </div>
        {error && <p className="error">{error}</p>}
        <form
          className="ask-form"
          onSubmit={(e) => {
            e.preventDefault();
            send();
          }}
        >
          <div className="grow-text" data-value={question}>
            <textarea
              aria-label="问题"
              placeholder={turns.length ? "接着问" : "想了解什么"}
              rows={1}
              maxLength={2000}
              autoFocus
              value={question}
              onChange={(e) => setQuestion(e.target.value)}
              onKeyDown={(e) => {
                // 输入法选字时的回车不算；WebKit 选完字那一下是 229
                if (e.key !== "Enter" || e.shiftKey || e.nativeEvent.isComposing || e.keyCode === 229) return;
                e.preventDefault();
                send();
              }}
            />
          </div>
          <button className="primary" disabled={running || !question.trim()}>
            {running ? "回答中" : "提问"}
          </button>
        </form>
      </section>
    </>
  );
}

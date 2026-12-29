import { invoke } from "@tauri-apps/api/core";
import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent, type ReactNode, type RefObject } from "react";
import { createPortal } from "react-dom";
import type { FeishuStatus } from "./feishu";
import { ago } from "./format";
import { Bell, Hourglass, Search, type IconType } from "./icons";
import { place } from "./menu";
import { isClosed, matches, type Planner, type Project, type Task } from "./planner";
import { FeishuIcon, StatusTag } from "./tags";

interface PopoverProps {
  label: string;
  anchor: RefObject<HTMLElement | null>;
  onClose: () => void;
  children: ReactNode;
}

/** 贴着控件弹出，点别处或按 Esc 关闭；不挡住控件本身，搜索时还能继续输入 */
function Popover({ label, anchor, onClose, children }: PopoverProps) {
  const box = useRef<HTMLDivElement>(null);
  const close = useRef(onClose);
  close.current = onClose;
  // 内容变了高度也会变，每次都重新摆放
  useLayoutEffect(() => {
    if (box.current && anchor.current) place(box.current, anchor.current);
  });
  useEffect(() => {
    const onDown = (e: PointerEvent) => {
      const target = e.target as Node;
      if (!box.current?.contains(target) && !anchor.current?.contains(target)) close.current();
    };
    const onKey = (e: globalThis.KeyboardEvent) => {
      if (e.key === "Escape") close.current();
    };
    const onResize = () => close.current();
    document.addEventListener("pointerdown", onDown, true);
    window.addEventListener("keydown", onKey);
    window.addEventListener("resize", onResize);
    return () => {
      document.removeEventListener("pointerdown", onDown, true);
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("resize", onResize);
    };
  }, [anchor]);
  return createPortal(
    <div ref={box} className="popover" role="dialog" aria-label={label}>
      {children}
    </div>,
    document.body,
  );
}

/* ---------- 搜索 ---------- */

/** 每类最多显示几条 */
const MAX_TASKS = 8;
const MAX_OTHERS = 4;

interface Found {
  key: string;
  group: string;
  view: ReactNode;
  open: () => void;
}

interface SearchBarProps {
  planner: Planner;
  onOpenTask: (task: Task) => void;
  onOpenProject: (project: Project) => void;
}

export function SearchBar({ planner, onOpenTask, onOpenProject }: SearchBarProps) {
  const [query, setQuery] = useState("");
  const [open, setOpen] = useState(false);
  const [active, setActive] = useState(0);
  const box = useRef<HTMLLabelElement>(null);
  const input = useRef<HTMLInputElement>(null);

  const word = query.trim().toLowerCase();
  const has = (...texts: string[]) => texts.join("\n").toLowerCase().includes(word);
  const found: Found[] = !word
    ? []
    : [
        // 没做完的排前面
        ...planner.tasks
          .filter((t) => matches(t, query))
          .toSorted((a, b) => Number(isClosed(a)) - Number(isClosed(b)) || b.id - a.id)
          .slice(0, MAX_TASKS)
          .map((t) => ({
            key: `t${t.id}`,
            group: "任务",
            view: (
              <>
                <span className="note">#{t.id}</span>
                <span className="popover-title">{t.title}</span>
                <StatusTag value={t.status} />
              </>
            ),
            open: () => onOpenTask(t),
          })),
        ...(planner.projects ?? [])
          .filter((p) => has(p.name, p.note))
          .slice(0, MAX_OTHERS)
          .map((p) => ({
            key: `p${p.id}`,
            group: "项目",
            view: (
              <>
                <span className={`dot ${p.color}`} />
                <span className="popover-title">{p.name}</span>
              </>
            ),
            open: () => onOpenProject(p),
          })),
      ];
  const index = Math.min(active, found.length - 1);

  const pick = (item: Found) => {
    setQuery("");
    setOpen(false);
    input.current?.blur();
    item.open();
  };
  const onKeyDown = (e: KeyboardEvent) => {
    // 输入法选字时的回车和方向键不算
    if (e.nativeEvent.isComposing || e.keyCode === 229) return;
    if (e.key === "Tab") setOpen(false);
    if (!open || !found.length) return;
    if (e.key === "Enter") pick(found[index]);
    else if (e.key === "ArrowDown") setActive((index + 1) % found.length);
    else if (e.key === "ArrowUp") setActive((index - 1 + found.length) % found.length);
    else return;
    e.preventDefault();
  };

  return (
    <>
      <label ref={box} className="search search-all">
        <Search size={15} aria-hidden />
        <input
          ref={input}
          type="search"
          role="combobox"
          aria-label="搜索"
          aria-expanded={open && !!word}
          aria-controls="search-results"
          aria-activedescendant={open && found.length ? `found-${found[index].key}` : undefined}
          placeholder="Search Anything"
          value={query}
          onFocus={() => {
            setOpen(true);
          }}
          onChange={(e) => {
            setQuery(e.target.value);
            setActive(0);
            setOpen(true);
          }}
          onKeyDown={onKeyDown}
        />
      </label>
      {open && word && (
        <Popover label="搜索结果" anchor={box} onClose={() => setOpen(false)}>
          <div id="search-results" role="listbox" aria-label="搜索结果">
            {found.length === 0 && <p className="empty">没有找到</p>}
            {found.map((item, i) => (
              <div key={item.key} role="presentation">
                {item.group !== found[i - 1]?.group && <span className="note popover-group">{item.group}</span>}
                <button
                  type="button"
                  id={`found-${item.key}`}
                  role="option"
                  aria-selected={i === index}
                  tabIndex={-1}
                  ref={(el) => {
                    if (i === index) el?.scrollIntoView({ block: "nearest" });
                  }}
                  onPointerMove={() => setActive(i)}
                  onClick={() => pick(item)}
                >
                  {item.view}
                </button>
              </div>
            ))}
          </div>
        </Popover>
      )}
    </>
  );
}

/* ---------- 通知 ---------- */

const REFRESH_MS = 30_000;
const SEEN_KEY = "notices-seen";
/** 记住多少条看过的 */
const MAX_SEEN = 200;
const MAX_NOTICES = 20;

const SAID = { created: "提了新任务", merged: "又提到了这件事", attached: "补发了附件" };

interface Notice {
  key: string;
  Icon: IconType | typeof FeishuIcon;
  title: string;
  text: string;
  late?: boolean;
  time?: string;
  open: () => void;
}

function readSeen(): string[] {
  try {
    return JSON.parse(localStorage.getItem(SEEN_KEY) ?? "[]");
  } catch {
    return [];
  }
}

interface NoticesProps {
  planner: Planner;
  onOpenTask: (task: Task) => void;
}

/** 到期的任务、飞书里新来的事、会议里等确认的需求 */
export function Notices({ planner, onOpenTask }: NoticesProps) {
  const [events, setEvents] = useState<FeishuStatus["events"]>([]);
  const [error, setError] = useState("");
  const [seen, setSeen] = useState(readSeen);
  /** 打开时还没看过的，打开期间一直标着 */
  const [fresh, setFresh] = useState<string[] | null>(null);
  const button = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    const load = () => {
      invoke<FeishuStatus>("feishu_status").then(
        (status) => {
          setEvents(status.events);
          setError("");
        },
        (e) => setError(String(e)),
      );
    };
    load();
    const timer = setInterval(load, REFRESH_MS);
    return () => clearInterval(timer);
  }, []);

  const { tasks } = planner;
  const today = new Date().toLocaleDateString("sv-SE");
  const due: Notice[] = tasks.flatMap((t) => {
    const parent = tasks.find((p) => p.id === t.parent_id);
    if (!t.due || t.due > today || isClosed(t) || (parent && isClosed(parent))) return [];
    const days = Math.round((Date.parse(today) - Date.parse(t.due)) / 86_400_000);
    return [
      {
        key: `d${t.id}:${t.due}:${days > 0}`,
        Icon: Hourglass,
        title: t.title,
        text: days ? `逾期 ${days} 天` : "今天到期",
        late: days > 0,
        open: () => onOpenTask(t),
      },
    ];
  });
  const news: Notice[] = [
    ...events.flatMap((e) => {
      const task = tasks.find((t) => t.id === e.task_id);
      if (e.result === "ignored" || !task) return [];
      return [{ key: `e${e.id}`, Icon: FeishuIcon, title: task.title, text: e.sender + SAID[e.result], time: e.created_at, open: () => onOpenTask(task) }];
    }),
  ].toSorted((a, b) => b.time.localeCompare(a.time));
  const all = [...due, ...news].slice(0, MAX_NOTICES);
  const unread = all.filter((x) => !seen.includes(x.key)).map((x) => x.key);

  const toggle = () => {
    if (fresh) {
      setFresh(null);
      return;
    }
    setFresh(unread);
    const next = [...new Set([...unread, ...seen])].slice(0, MAX_SEEN);
    localStorage.setItem(SEEN_KEY, JSON.stringify(next));
    setSeen(next);
  };

  return (
    <>
      <button
        ref={button}
        type="button"
        className="icon-button notices-button"
        aria-label={unread.length ? `通知，${unread.length} 条没看` : "通知"}
        aria-haspopup="dialog"
        aria-expanded={!!fresh}
        data-tip="通知"
        onClick={toggle}
      >
        <Bell size={16} aria-hidden />
        {unread.length > 0 && <span className="badge-count">{unread.length > 9 ? "9+" : unread.length}</span>}
      </button>
      {fresh && (
        <Popover label="通知" anchor={button} onClose={() => setFresh(null)}>
          {error && <p className="error">{error}</p>}
          {all.length === 0 && !error && <p className="empty">没有通知</p>}
          {all.map((x) => (
            <button
              key={x.key}
              type="button"
              className="notice"
              onClick={() => {
                setFresh(null);
                x.open();
              }}
            >
              <x.Icon size={16} aria-hidden />
              <span className="popover-title">
                {x.title}
                <span className={x.late ? "note late" : "note"}>{x.text}</span>
              </span>
              {x.time && <span className="note">{ago(x.time)}</span>}
              {fresh.includes(x.key) && <span className="dot unread" aria-label="没看过" />}
            </button>
          ))}
        </Popover>
      )}
    </>
  );
}

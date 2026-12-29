import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent } from "react";
import { createPortal } from "react-dom";
import { Calendar, ChevronDown, ChevronLeft, ChevronRight } from "./icons";
import { place } from "./menu";

const DAY_MS = 86_400_000;
const WEEKDAYS = ["一", "二", "三", "四", "五", "六", "日"];

// 日期都是 YYYY-MM-DD，按 UTC 加减，不受时区和夏令时影响；只有“今天”取本地时间
const today = () => new Date().toLocaleDateString("sv-SE");
const format = (time: number) => new Date(time).toISOString().slice(0, 10);
const addDays = (date: string, n: number) => format(Date.parse(date) + n * DAY_MS);
/** 周一是 0 */
const weekday = (date: string) => (new Date(date).getUTCDay() + 6) % 7;

/** 目标月份没有这一天时，取那个月的最后一天 */
function addMonths(date: string, n: number): string {
  const [y, m, d] = date.split("-").map(Number);
  const last = new Date(Date.UTC(y, m + n, 0)).getUTCDate();
  return format(Date.UTC(y, m - 1 + n, Math.min(d, last)));
}

interface CalendarPopupProps {
  label: string;
  anchor: HTMLElement;
  value: string | null;
  onPick: (value: string | null) => void;
  onClose: () => void;
}

function CalendarPopup({ label, anchor, value, onPick, onClose }: CalendarPopupProps) {
  const now = today();
  const [cursor, setCursor] = useState(value ?? now);
  const box = useRef<HTMLDivElement>(null);
  /** 点箭头翻月时，焦点留在箭头上 */
  const follow = useRef(true);
  const latestClose = useRef(onClose);
  latestClose.current = onClose;

  useLayoutEffect(() => place(box.current!, anchor), [anchor]);
  useLayoutEffect(() => {
    if (follow.current) box.current!.querySelector<HTMLElement>('.calendar-days [tabindex="0"]')?.focus({ preventScroll: true });
  }, [cursor]);
  useEffect(() => {
    const onResize = () => latestClose.current();
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, []);

  const turn = (n: number) => {
    follow.current = false;
    setCursor(addMonths(cursor, n));
  };
  const onKeyDown = (e: KeyboardEvent) => {
    // 不让 Esc 顺带关掉下面的抽屉
    e.stopPropagation();
    if (e.key === "Escape") {
      e.preventDefault();
      onClose();
      return;
    }
    if (e.key === "Tab") {
      // 焦点在日历里循环
      const stops = [...box.current!.querySelectorAll<HTMLElement>('button:not([tabindex="-1"])')];
      const index = stops.indexOf(document.activeElement as HTMLElement);
      e.preventDefault();
      stops[(index + (e.shiftKey ? -1 : 1) + stops.length) % stops.length].focus();
      return;
    }
    if (!(e.target as HTMLElement).closest(".calendar-days")) return;
    const next = {
      ArrowLeft: () => addDays(cursor, -1),
      ArrowRight: () => addDays(cursor, 1),
      ArrowUp: () => addDays(cursor, -7),
      ArrowDown: () => addDays(cursor, 7),
      PageUp: () => addMonths(cursor, -1),
      PageDown: () => addMonths(cursor, 1),
    }[e.key];
    if (!next) return;
    e.preventDefault();
    follow.current = true;
    setCursor(next());
  };

  const month = cursor.slice(0, 7);
  const first = `${month}-01`;
  const start = addDays(first, -weekday(first));
  // 固定六行，翻月时高度不跳
  const days = Array.from({ length: 42 }, (_, i) => addDays(start, i));
  return createPortal(
    <div
      className="menu-mask"
      onClick={(e) => {
        e.stopPropagation();
        onClose();
      }}
    >
      <div ref={box} className="calendar" role="dialog" aria-label={label} onKeyDown={onKeyDown} onClick={(e) => e.stopPropagation()}>
        <header>
          <b aria-live="polite">
            {Number(month.slice(0, 4))} 年 {Number(month.slice(5))} 月
          </b>
          <button type="button" className="icon-button small" aria-label="上个月" onClick={() => turn(-1)}>
            <ChevronLeft size={14} aria-hidden />
          </button>
          <button type="button" className="icon-button small" aria-label="下个月" onClick={() => turn(1)}>
            <ChevronRight size={14} aria-hidden />
          </button>
        </header>
        <div className="calendar-days">
          {WEEKDAYS.map((d) => (
            <span key={d} className="note">
              {d}
            </span>
          ))}
          {days.map((d) => (
            <button
              key={d}
              type="button"
              data-day={d}
              className={d.startsWith(month) ? undefined : "outside"}
              tabIndex={d === cursor ? 0 : -1}
              aria-label={d}
              aria-pressed={d === value}
              aria-current={d === now ? "date" : undefined}
              onClick={() => onPick(d)}
            >
              {Number(d.slice(8))}
            </button>
          ))}
        </div>
        <footer>
          <button type="button" className="link" onClick={() => onPick(now)}>
            今天
          </button>
          <button type="button" className="link" onClick={() => onPick(addDays(now, 1))}>
            明天
          </button>
          {value && (
            <button type="button" className="link" onClick={() => onPick(null)}>
              清除
            </button>
          )}
        </footer>
      </div>
    </div>,
    document.body,
  );
}

interface DatePickerProps {
  label: string;
  /** YYYY-MM-DD */
  value: string | null;
  onChange: (value: string | null) => void;
}

/** 日期选择：替代系统原生的日期输入框 */
export function DatePicker({ label, value, onChange }: DatePickerProps) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLButtonElement>(null);
  const text = value ? `${value} 周${WEEKDAYS[weekday(value)]}` : "默认";
  const close = () => {
    setOpen(false);
    ref.current?.focus({ preventScroll: true });
  };
  return (
    <>
      <button
        ref={ref}
        type="button"
        className="select"
        aria-label={`${label}：${text}`}
        aria-haspopup="dialog"
        aria-expanded={open}
        onClick={() => setOpen(true)}
      >
        <span className="select-view">
          <Calendar size={14} aria-hidden />
          {text}
        </span>
        <ChevronDown size={14} aria-hidden />
      </button>
      {open && (
        <CalendarPopup
          label={label}
          anchor={ref.current!}
          value={value}
          onClose={close}
          onPick={(next) => {
            close();
            if (next !== value) onChange(next);
          }}
        />
      )}
    </>
  );
}

import { ChevronLeft, ChevronRight, X } from "./icons";
import { Fragment, useEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { ms, statusText } from "./format";
import { openContextMenu, type MenuGroup } from "./menu";
import { Middle } from "./text";

export function Status({ value }: { value: string }) {
  const tone =
    value === "success" || value === "completed"
      ? "ok"
      : value === "failure" || value === "failed"
        ? "bad"
        : "muted";
  return <span className={`pill ${tone}`}>{statusText(value)}</span>;
}

/** 工具耗时偏慢与很慢的界线，单位毫秒。 */
const SLOW = [3000, 10_000];

/** 分位耗时：偏慢标橙，很慢标红。 */
export function Latency({ value }: { value: number | null }) {
  const [warn, bad] = SLOW;
  if (value == null || value < warn) return ms(value);
  return <span className={`pill ${value >= bad ? "bad" : "warn"}`}>{ms(value)}</span>;
}

interface NumberFieldProps {
  label: string;
  unit: string;
  min: number;
  max: number;
  value: number;
  onChange: (value: number) => void;
}

/** 输入过程中可以是空的或超出范围，只有合格的数字才会保存 */
export function NumberField({ label, unit, min, max, value, onChange }: NumberFieldProps) {
  const [draft, setDraft] = useState(String(value));
  const valid = /^\d+$/.test(draft) && Number(draft) >= min && Number(draft) <= max;
  return (
    <label>
      {label}
      <span className="with-unit">
        <input
          inputMode="numeric"
          value={draft}
          aria-invalid={!valid}
          onChange={(e) => {
            const text = e.target.value.trim();
            setDraft(text);
            if (/^\d+$/.test(text) && Number(text) >= min && Number(text) <= max) onChange(Number(text));
          }}
          onBlur={() => {
            if (!valid) setDraft(String(value));
          }}
        />
        {unit}
      </span>
      {!valid && (
        <span className="late">
          请填 {min} 到 {max}
        </span>
      )}
    </label>
  );
}

interface SegmentsProps<T extends string> {
  label: string;
  options: readonly { value: T; title: string }[];
  value: T;
  onChange: (value: T) => void;
}

/** 苹果风格的分段控件 */
export function Segments<T extends string>({ label, options, value, onChange }: SegmentsProps<T>) {
  return (
    <div className="segments" role="group" aria-label={label}>
      {options.map((o) => (
        <button key={o.value} type="button" aria-pressed={o.value === value} onClick={() => onChange(o.value)}>
          {o.title}
        </button>
      ))}
    </div>
  );
}

interface PanelProps {
  title?: string;
  note?: string;
  icon?: ReactNode;
  actions?: ReactNode;
  className?: string;
  children: ReactNode;
}

export function Panel({ title, note, icon, actions, className = "", children }: PanelProps) {
  return (
    <section className={`panel ${className}`}>
      {title && (
        <header>
          {icon && <span className="panel-icon">{icon}</span>}
          <div className="panel-title">
            <h2>{title}</h2>
            {note && <p className="note">{note}</p>}
          </div>
          {actions}
        </header>
      )}
      {children}
    </section>
  );
}

interface DrawerProps {
  title: string;
  code?: string;
  label: string;
  onClose: () => void;
  children: ReactNode;
}

/** 右侧详情面板；按 Esc 或点击空白处关闭。 */
export function Drawer({ title, code, label, onClose, children }: DrawerProps) {
  const close = useRef(onClose);
  close.current = onClose;
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") close.current();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, []);
  // 挂到 body：页面容器启用了容器查询，会改变固定定位的参照
  return createPortal(
    <div className="drawer-mask" onClick={onClose}>
      <aside className="drawer" role="dialog" aria-label={label} onClick={(e) => e.stopPropagation()}>
        <header>
          <div>
            <h2>{title}</h2>
            {code && <code>{code}</code>}
          </div>
          <button className="icon-button" aria-label="关闭" data-tip="关闭" onClick={onClose}>
            <X size={16} aria-hidden />
          </button>
        </header>
        <div className="drawer-body">{children}</div>
      </aside>
    </div>,
    document.body,
  );
}

export interface Column<T> {
  title: string;
  render: (row: T) => ReactNode;
  align?: "right";
  grow?: boolean;
  /** 表格变窄时先隐藏；只用于点开详情还能看到的内容 */
  drop?: boolean;
}

interface LoadState<T> {
  rows: T[] | null;
  error: string | null;
  loading: boolean;
}

/** 出错、加载中和空数据的统一提示；有数据时返回 null。 */
export function placeholder<T>({ rows, error }: LoadState<T>, empty = "这段时间没有数据"): ReactNode {
  if (error) return <p className="error">{error}</p>;
  if (!rows) return <p className="empty">加载中…</p>;
  if (rows.length === 0) return <p className="empty">{empty}</p>;
  return null;
}

interface TableProps<T> extends LoadState<T> {
  empty?: string;
  columns: Column<T>[];
  rowKey: (row: T) => string;
  onRowClick?: (row: T) => void;
  /** 行的右键菜单 */
  menu?: (row: T) => MenuGroup[];
  /** 在这一行下面展开的内容；没有就不展开 */
  detail?: (row: T) => ReactNode;
}

/** 横向滚动区：哪一侧还有内容，哪一侧就渐隐并显示箭头。 */
function ScrollX({ className, children }: { className: string; children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  const [left, setLeft] = useState(false);
  const [right, setRight] = useState(false);

  useEffect(() => {
    const el = ref.current!;
    const update = () => {
      setLeft(el.scrollLeft > 1);
      setRight(el.scrollWidth - el.clientWidth - el.scrollLeft > 1);
    };
    const observer = new ResizeObserver(update);
    observer.observe(el);
    observer.observe(el.firstElementChild!);
    el.addEventListener("scroll", update, { passive: true });
    return () => {
      observer.disconnect();
      el.removeEventListener("scroll", update);
    };
  }, []);

  const move = (direction: number) =>
    ref.current!.scrollBy({ left: direction * ref.current!.clientWidth * 0.7, behavior: "smooth" });
  return (
    <div className="scroll-x">
      <div ref={ref} className={className} data-left={left || undefined} data-right={right || undefined}>
        {children}
      </div>
      {left && (
        <button className="edge left" aria-label="向左滚动" onClick={() => move(-1)}>
          <ChevronLeft size={16} aria-hidden />
        </button>
      )}
      {right && (
        <button className="edge right" aria-label="向右滚动" onClick={() => move(1)}>
          <ChevronRight size={16} aria-hidden />
        </button>
      )}
    </div>
  );
}

/**
 * 变窄时的让步顺序：收紧单元格间距和名称列，隐藏标了 drop 的列，最后才横向滚动。
 */
export function Table<T>({ columns, rowKey, onRowClick, menu, detail, empty, ...state }: TableProps<T>) {
  const fallback = placeholder(state, empty);
  if (fallback) return fallback;
  return (
    <ScrollX className={`table-wrap ${state.loading ? "loading" : ""}`}>
      <table>
        <thead>
          <tr>
            {columns.map((c) => (
              <th key={c.title} className={[c.align, c.drop && "drop"].filter(Boolean).join(" ")}>
                {c.title}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {state.rows!.map((row) => {
            const more = detail?.(row);
            return (
              <Fragment key={rowKey(row)}>
                <tr
                  className={onRowClick ? "clickable" : undefined}
                  tabIndex={onRowClick ? 0 : undefined}
                  aria-expanded={detail && !!more}
                  onClick={onRowClick && (() => onRowClick(row))}
                  onContextMenu={menu && ((e) => openContextMenu(e, menu(row)))}
                  onKeyDown={
                    onRowClick &&
                    ((e) => {
                      if (e.key === "Enter") onRowClick(row);
                    })
                  }
                >
                  {columns.map((c) => (
                    <td key={c.title} className={[c.align, c.grow && "grow", c.drop && "drop"].filter(Boolean).join(" ")}>
                      {c.render(row)}
                    </td>
                  ))}
                </tr>
                {more && (
                  <tr className="detail">
                    <td colSpan={columns.length}>{more}</td>
                  </tr>
                )}
              </Fragment>
            );
          })}
        </tbody>
      </table>
    </ScrollX>
  );
}

interface FactProps {
  icon: ReactNode;
  label: string;
  /** 显示的是缩写时，提示里给出完整数字 */
  full?: string;
  children: ReactNode;
}

/** 次要信息：图标加数值，名称放在提示里并给读屏使用；并排时用间距分隔，不用符号连接。 */
export function Fact({ icon, label, full, children }: FactProps) {
  return (
    <span className="fact" data-tip={full ? `${label} ${full}` : label}>
      {icon}
      <span className="sr-only">{label}</span>
      {children}
    </span>
  );
}

/** 表格里的智能体名称：限宽，保留结尾的人名或编号。 */
export function AgentCell({ name }: { name: string }) {
  return (
    <span className="cell-clip">
      <Middle text={name} tail={6} />
    </span>
  );
}

/** 列表行里的占比条，相对本列表最大值。 */
export function Meter({ value, max }: { value: number; max: number }) {
  return (
    <span className="meter" aria-hidden="true">
      <span style={{ width: max ? `${(value / max) * 100}%` : 0 }} />
    </span>
  );
}

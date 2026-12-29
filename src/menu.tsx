import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent, type MouseEvent, type ReactNode } from "react";
import { Check, ChevronDown, Copy, type IconType } from "./icons";
import { Middle } from "./text";

export interface MenuItem {
  title: string;
  /** 代替文字显示的内容，比如带颜色的标签 */
  view?: ReactNode;
  icon?: IconType;
  /** 单选项才填，选中的打勾 */
  checked?: boolean;
  /** 没选中时放在勾的位置，比如项目的色点 */
  mark?: ReactNode;
  danger?: boolean;
  /** 填了就要点两次，第一次点完显示这句话 */
  confirm?: string;
  onSelect: () => void;
}

/** 组与组之间用细线分开 */
export interface MenuGroup {
  title?: string;
  items: MenuItem[];
}

interface OpenMenu {
  groups: MenuGroup[];
  /** 贴着某个控件弹出，或在鼠标位置弹出 */
  at: HTMLElement | { x: number; y: number };
  onClose?: () => void;
}

const GAP = 8;
let present: (menu: OpenMenu) => void = () => {};
/** 按下右键之前是否已经选中了文字；WebKit 右键会自动选中一个词，不能等菜单事件时再看 */
let hadSelection = false;

/** 输入框和已选中的文字保留系统菜单，方便复制粘贴 */
function keepsNative(target: EventTarget | null): boolean {
  if (!(target instanceof Element)) return false;
  if (target.closest("input, textarea")) return true;
  return hadSelection && !!getSelection()?.containsNode(target, true);
}

/** 用在 onContextMenu 上 */
export function openContextMenu(e: MouseEvent, groups: MenuGroup[]) {
  if (keepsNative(e.target)) return;
  e.preventDefault();
  getSelection()?.removeAllRanges();
  present({ groups, at: { x: e.clientX, y: e.clientY } });
}

/** 没有内容可复制时返回空数组 */
export const copyItem = (title: string, text: string | null | undefined): MenuItem[] =>
  text ? [{ title, icon: Copy, onSelect: () => void navigator.clipboard.writeText(text).catch(console.error) }] : [];

/** 贴着控件或鼠标摆放弹层；放不下时向上或向左弹，始终不超出窗口。 */
export function place(el: HTMLElement, at: OpenMenu["at"]) {
  const rect = at instanceof HTMLElement ? at.getBoundingClientRect() : null;
  if (rect) el.style.minWidth = `${rect.width}px`;
  const { offsetWidth: w, offsetHeight: h } = el;
  const clamp = (v: number, max: number) => Math.max(GAP, Math.min(v, max - GAP));
  let left: number;
  let top: number;
  if (rect) {
    left = rect.left;
    top = rect.bottom + 4 + h > innerHeight - GAP ? rect.top - 4 - h : rect.bottom + 4;
  } else {
    const { x, y } = at as { x: number; y: number };
    left = x + w > innerWidth - GAP ? x - w : x;
    top = y + h > innerHeight - GAP ? y - h : y;
  }
  el.style.left = `${clamp(left, innerWidth - w)}px`;
  el.style.top = `${clamp(top, innerHeight - h)}px`;
}

/** 全局唯一的菜单，挂在应用根部；右键菜单和下拉框共用。 */
export function Menus() {
  const [menu, setMenu] = useState<OpenMenu | null>(null);
  const [asking, setAsking] = useState<MenuItem | null>(null);
  const box = useRef<HTMLDivElement>(null);
  const previous = useRef<Element | null>(null);

  useEffect(() => {
    present = (next) => {
      previous.current = document.activeElement;
      setAsking(null);
      setMenu(next);
    };
    const onDown = () => {
      hadSelection = getSelection()?.isCollapsed === false;
    };
    // 没有自己菜单的地方，也不弹出浏览器的 Reload
    const onMenu = (e: Event) => {
      if (!keepsNative(e.target)) e.preventDefault();
    };
    document.addEventListener("mousedown", onDown, true);
    document.addEventListener("contextmenu", onMenu);
    return () => {
      present = () => {};
      document.removeEventListener("mousedown", onDown, true);
      document.removeEventListener("contextmenu", onMenu);
    };
  }, []);

  const close = () => {
    setMenu(null);
    menu?.onClose?.();
    if (previous.current instanceof HTMLElement) previous.current.focus({ preventScroll: true });
  };
  const latestClose = useRef(close);
  latestClose.current = close;

  useEffect(() => {
    if (!menu) return;
    const onResize = () => latestClose.current();
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, [menu]);

  useLayoutEffect(() => {
    const el = box.current;
    if (!menu || !el) return;
    place(el, menu.at);
  }, [menu, asking]);

  // 下拉框停在当前选项上；右键菜单先不高亮任何一项
  useLayoutEffect(() => {
    if (!menu) return;
    const current = menu.at instanceof HTMLElement && box.current?.querySelector<HTMLElement>('[aria-checked="true"]');
    (current || box.current)?.focus({ preventScroll: !current });
  }, [menu]);

  if (!menu) return null;

  const select = (item: MenuItem) => {
    if (item.confirm && asking !== item) {
      setAsking(item);
      return;
    }
    close();
    item.onSelect();
  };
  const onKeyDown = (e: KeyboardEvent) => {
    // 不让 Esc 顺带关掉下面的抽屉
    e.stopPropagation();
    if (e.key === "Escape" || e.key === "Tab") {
      e.preventDefault();
      close();
      return;
    }
    const all = [...box.current!.querySelectorAll<HTMLElement>("button")];
    const index = all.indexOf(document.activeElement as HTMLElement);
    const next = {
      ArrowDown: (index + 1) % all.length,
      ArrowUp: index <= 0 ? all.length - 1 : index - 1,
      Home: 0,
      End: all.length - 1,
    }[e.key];
    if (next == null) return;
    e.preventDefault();
    all[next].focus();
  };

  return (
    <div
      className="menu-mask"
      onClick={close}
      onContextMenu={(e) => {
        e.preventDefault();
        close();
      }}
    >
      <div ref={box} className="menu" role="menu" tabIndex={-1} onKeyDown={onKeyDown} onClick={(e) => e.stopPropagation()}>
        {menu.groups
          .filter((g) => g.items.length > 0)
          .map((g, i) => (
            <div key={i} role="group" aria-label={g.title}>
              {g.title && <span className="note">{g.title}</span>}
              {g.items.map((item, j) => (
                <button
                  key={j}
                  type="button"
                  role={item.checked == null ? "menuitem" : "menuitemradio"}
                  aria-checked={item.checked}
                  className={item.danger ? "danger" : undefined}
                  onPointerMove={(e) => e.currentTarget.focus({ preventScroll: true })}
                  onClick={() => select(item)}
                >
                  {item.checked != null && <span className="menu-check">{item.checked ? <Check size={14} aria-hidden /> : item.mark}</span>}
                  {item.icon && <item.icon size={14} aria-hidden />}
                  {asking === item ? item.confirm : (item.view ?? item.title)}
                </button>
              ))}
            </div>
          ))}
      </div>
    </div>
  );
}

export interface SelectProps<T extends string> {
  label: string;
  options: readonly { value: T; title: string; view?: ReactNode; mark?: ReactNode }[];
  value: T;
  onChange: (value: T) => void;
  className?: string;
  /** 右侧文字，默认是下拉箭头 */
  hint?: string;
  /** 选项下面用细线隔开的操作 */
  actions?: MenuItem[];
}

/** 下拉框：替代系统原生的 select */
export function Select<T extends string>({ label, options, value, onChange, className = "select", hint, actions = [] }: SelectProps<T>) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLButtonElement>(null);
  const current = options.find((o) => o.value === value);
  const title = current?.title ?? "";
  const show = () => {
    setOpen(true);
    present({
      at: ref.current!,
      onClose: () => setOpen(false),
      groups: [
        {
          items: options.map((o) => ({
            title: o.title,
            view: o.view,
            mark: o.mark,
            checked: o.value === value,
            onSelect: () => {
              if (o.value !== value) onChange(o.value);
            },
          })),
        },
        { items: actions },
      ],
    });
  };
  return (
    <button
      ref={ref}
      type="button"
      className={className}
      aria-label={`${label}：${title}`}
      aria-haspopup="menu"
      aria-expanded={open}
      onClick={show}
      onKeyDown={(e) => {
        if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
        e.preventDefault();
        show();
      }}
    >
      {current?.view || current?.mark ? (
        <span className="select-view">
          {current.mark}
          {current.view ?? <Middle text={title} tail={4} />}
        </span>
      ) : (
        <Middle text={title} tail={4} />
      )}
      {hint ? <span className="note">{hint}</span> : <ChevronDown size={14} aria-hidden />}
    </button>
  );
}

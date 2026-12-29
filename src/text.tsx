import { useEffect, useLayoutEffect, useRef, useState } from "react";

const graphemes = new Intl.Segmenter("zh-CN", { granularity: "grapheme" });

interface MiddleProps {
  text: string;
  /** 结尾至少保留几个字 */
  tail?: number;
  /** 外层已有提示时传 false */
  tip?: boolean;
}

/**
 * 放不下时从中间省略，保留能区分彼此的结尾（型号、人名、编号）。
 * 开头那段由 CSS 收缩，不需要测量；页面里始终是全文。
 */
export function Middle({ text, tail = 8, tip = true }: MiddleProps) {
  const chars = [...graphemes.segment(text)].map((s) => s.segment);
  const cut = chars.length - Math.min(tail, Math.floor(chars.length / 2));
  return (
    <span className="middle" data-tip={tip ? text : undefined}>
      <span className="middle-head">{chars.slice(0, cut).join("")}</span>
      <span className="middle-tail">{chars.slice(cut).join("")}</span>
    </span>
  );
}

/** 显示的文字与提示不同，或任何一段被截断，才需要提示。 */
function needsTip(el: HTMLElement): boolean {
  if (el.textContent !== el.dataset.tip) return true;
  return [el, ...el.querySelectorAll<HTMLElement>("*")].some(
    (n) => n.scrollWidth - n.clientWidth > 1 || n.scrollHeight - n.clientHeight > 4,
  );
}

const WAIT_MS = 400;
/** 刚看过一个提示，移到下一个时立即显示 */
const WARM_MS = 300;
const MAX_CHARS = 1000;
const GAP = 8;
const PADDING = 10;

/**
 * 全局唯一的提示气泡，挂在应用根部。
 * 用法：给元素加 data-tip="全文"；文字完整显示时不会弹出。
 */
export function Tips() {
  const [tip, setTip] = useState<{ text: string; rect: DOMRect } | null>(null);
  const box = useRef<HTMLDivElement>(null);

  useEffect(() => {
    let timer = 0;
    let current: HTMLElement | null = null;
    let visible = false;
    let hiddenAt = -Infinity;

    const hide = () => {
      clearTimeout(timer);
      if (visible) hiddenAt = performance.now();
      visible = false;
      current = null;
      setTip(null);
    };
    const enter = (el: HTMLElement | null, atOnce: boolean) => {
      if (el && el === current) return;
      hide();
      if (!el || !needsTip(el)) return;
      current = el;
      const warm = performance.now() - hiddenAt < WARM_MS;
      timer = window.setTimeout(
        () => {
          if (!el.isConnected) return;
          visible = true;
          setTip({ text: el.dataset.tip!, rect: el.getBoundingClientRect() });
        },
        atOnce || warm ? 0 : WAIT_MS,
      );
    };
    const onOver = (e: PointerEvent) => {
      if (e.target instanceof Element) enter(e.target.closest<HTMLElement>("[data-tip]"), false);
    };
    const onFocus = (e: FocusEvent) => {
      const target = e.target;
      if (!(target instanceof HTMLElement) || !target.matches(":focus-visible")) return;
      // 聚焦整行时，提示行内第一处被截断的文字
      const inside = [...target.querySelectorAll<HTMLElement>("[data-tip]")].find(needsTip);
      enter(target.closest<HTMLElement>("[data-tip]") ?? inside ?? null, true);
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") hide();
    };

    const root = document.documentElement;
    document.addEventListener("pointerover", onOver);
    document.addEventListener("focusin", onFocus);
    document.addEventListener("focusout", hide);
    document.addEventListener("pointerdown", hide);
    document.addEventListener("scroll", hide, true);
    document.addEventListener("keydown", onKey);
    root.addEventListener("pointerleave", hide);
    return () => {
      clearTimeout(timer);
      document.removeEventListener("pointerover", onOver);
      document.removeEventListener("focusin", onFocus);
      document.removeEventListener("focusout", hide);
      document.removeEventListener("pointerdown", hide);
      document.removeEventListener("scroll", hide, true);
      document.removeEventListener("keydown", onKey);
      root.removeEventListener("pointerleave", hide);
    };
  }, []);

  // 默认贴在文字上方、与文字左对齐；上方放不下就放下方，始终不超出窗口
  useLayoutEffect(() => {
    const el = box.current;
    if (!tip || !el) return;
    const { rect } = tip;
    const clamp = (v: number, max: number) => Math.max(GAP, Math.min(v, max - GAP));
    const left = clamp(rect.left - PADDING, window.innerWidth - el.offsetWidth);
    const above = rect.top - el.offsetHeight - GAP;
    const below = above < GAP;
    el.style.left = `${left}px`;
    el.style.top = `${below ? clamp(rect.bottom + GAP, window.innerHeight - el.offsetHeight) : above}px`;
    el.style.setProperty("--arrow", `${rect.left - left + Math.min(rect.width / 2, 12)}px`);
    el.toggleAttribute("data-below", below);
  }, [tip]);

  if (!tip) return null;
  return (
    <div ref={box} className="tip" role="tooltip">
      {tip.text.length > MAX_CHARS ? `${tip.text.slice(0, MAX_CHARS)}…` : tip.text}
    </div>
  );
}

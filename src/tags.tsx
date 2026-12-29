import type { ReactNode } from "react";
import feishu from "./assets/platforms/feishu.svg";
import { Archive, Broom, Bug, CircleCheck, Clipboard, ClipboardCheck, EyeOff, Inbox, Rocket, Sparkles, Timer, type IconType } from "./icons";
import { PRIORITIES, STATUSES, TASK_KINDS, type Priority, type TaskKind, type TaskStatus } from "./planner";

export type Tone = "muted" | "blue" | "green" | "orange" | "red" | "violet";

/** 带图标和底色的标签；状态、类型、优先级在各处都用同一套 */
export function Tag({ tone, icon, children }: { tone: Tone; icon: ReactNode; children: ReactNode }) {
  return (
    <span className={`tag is-${tone}`}>
      {icon}
      {children}
    </span>
  );
}

/** 飞书官方标志，取自飞书开放平台的网站图标；保持原色，不跟随文字颜色 */
export function FeishuIcon({ size = 14 }: { size?: number | string }) {
  // 标志四周自带留白，放大一点才和旁边的图标一样大
  const side = Number(size) + 4;
  return <img className="platform-icon" src={feishu} width={side} height={side} alt="" />;
}

/** 圆环加数字：good 绿色，unsure 橙色，low 灰色 */
export function Confidence({ score, tone }: { score: number; tone: "good" | "unsure" | "low" }) {
  const percent = Math.round(score * 100);
  return (
    <span className={`confidence is-${tone}`}>
      <svg viewBox="0 0 20 20" width={20} height={20} aria-hidden="true">
        <circle cx={10} cy={10} r={8} />
        <circle cx={10} cy={10} r={8} pathLength={100} strokeDasharray={`${percent} 100`} />
      </svg>
      {percent}%
    </span>
  );
}

const STATUS_STYLE: Record<TaskStatus, { tone: Tone; Icon: IconType }> = {
  ignored: { tone: "muted", Icon: EyeOff },
  backlog: { tone: "muted", Icon: Inbox },
  todo: { tone: "blue", Icon: Clipboard },
  progress: { tone: "orange", Icon: Timer },
  review: { tone: "violet", Icon: ClipboardCheck },
  done: { tone: "green", Icon: CircleCheck },
  archived: { tone: "muted", Icon: Archive },
};

export function StatusTag({ value }: { value: TaskStatus }) {
  const { tone, Icon } = STATUS_STYLE[value];
  return (
    <Tag tone={tone} icon={<Icon size={14} aria-hidden />}>
      {STATUSES.find((s) => s.value === value)!.title}
    </Tag>
  );
}

const KIND_STYLE: Record<TaskKind, { tone: Tone; Icon: IconType }> = {
  feature: { tone: "blue", Icon: Sparkles },
  bug: { tone: "red", Icon: Bug },
  improve: { tone: "green", Icon: Rocket },
  chore: { tone: "muted", Icon: Broom },
};

export function KindTag({ value }: { value: TaskKind }) {
  const { tone, Icon } = KIND_STYLE[value];
  return (
    <Tag tone={tone} icon={<Icon size={14} aria-hidden />}>
      {TASK_KINDS.find((k) => k.value === value)!.title}
    </Tag>
  );
}

const PRIORITY_TONE: Record<Priority, Tone> = { urgent: "red", high: "orange", medium: "blue", low: "muted", none: "muted" };
const LEVELS: Priority[] = ["low", "medium", "high", "urgent"];
const priorityTitle = (value: Priority) => PRIORITIES.find((p) => p.value === value)!.title;

/** 信号格：越急格数越多 */
function Bars({ value }: { value: Priority }) {
  const level = LEVELS.indexOf(value);
  return (
    <span className={`signal is-${value}`} aria-hidden="true">
      {LEVELS.map((s, i) => (
        <i key={s} className={i <= level ? "on" : undefined} />
      ))}
    </span>
  );
}

/** 只有信号格，用在位置紧的卡片上；没设优先级就不显示 */
export function Signal({ value }: { value: Priority }) {
  if (value === "none") return null;
  return (
    <span className="with-icon" data-tip={`优先级：${priorityTitle(value)}`}>
      <Bars value={value} />
      <span className="sr-only">优先级：{priorityTitle(value)}</span>
    </span>
  );
}

export function PriorityTag({ value }: { value: Priority }) {
  return (
    <Tag tone={PRIORITY_TONE[value]} icon={<Bars value={value} />}>
      {priorityTitle(value)}
    </Tag>
  );
}

/** 下拉框选项 */
export const STATUS_OPTIONS = STATUSES.map((s) => ({ ...s, view: <StatusTag value={s.value} /> }));
export const KIND_OPTIONS = TASK_KINDS.map((k) => ({ ...k, view: <KindTag value={k.value} /> }));
export const PRIORITY_OPTIONS = PRIORITIES.map((p) => ({ ...p, view: <PriorityTag value={p.value} /> }));

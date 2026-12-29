import { invoke } from "@tauri-apps/api/core";
import { useEffect, useState, type ReactNode } from "react";
import { exact } from "./format";
import { ArrowDownRight, ArrowRight, ArrowUpRight } from "./icons";
import { PRIORITIES, isClosed, type Priority, type Task } from "./planner";
import { Tag } from "./tags";
import { Segments } from "./ui";

interface Spent {
  kind: "judge" | "text";
  model: string;
  calls: number;
  input: number;
  output: number;
}

/** 1 美元兑人民币，2026-12-28 */
const CNY = 6.69;

/** 每百万 Token 的美元单价（输入、输出），2026-12-28 查自各家公开价格；没列出的不算金额 */
const PRICES: [RegExp, number, number][] = [
  [/(^|\/)jev-(latest|\d)/, 0.042, 0],
  // 阿里云百炼，每百万输入 0.3 元，2026-12-29
  [/^decision-model$/, 0.3 / CNY, 0],
  [/(^|\/)kimi-k3\.2-flash$/, 0.3, 1.2],
  // WorkBuddy 上免费
  [/^workbuddy-ai\/hy4\.1-flash$/, 0, 0],
];
function dollars(s: Spent): number | null {
  const price = PRICES.find(([name]) => name.test(s.model));
  return price ? (s.input * price[1] + s.output * price[2]) / 1e6 : null;
}

/** 金额很小时多留两位，免得显示成 0 */
const cash = (v: number) => {
  const digits = v > 0 && v < 0.01 ? 4 : 2;
  return v.toLocaleString("en-US", { minimumFractionDigits: digits, maximumFractionDigits: digits });
};

/** 414.9K、1.2M、3B */
function short(v: number): string {
  // 从 999.95 起进位到下一个单位，不出现 1000K
  const step = [
    [1e9, "B"],
    [1e6, "M"],
    [1e3, "K"],
  ].find(([size]) => v >= (size as number) * (size === 1e3 ? 1 : 0.99995)) as [number, string] | undefined;
  return step ? `${+(v / step[0]).toFixed(1)}${step[1]}` : String(v);
}

const PERIODS = [
  { value: "day", title: "今天" },
  { value: "week", title: "本周" },
] as const;
type Period = (typeof PERIODS)[number]["value"];
const PERIOD_KEY = "feishu-period";

const at = (time: string) => Date.parse(time.replace(" ", "T"));

/** 这段时间和上一段的同一时刻为止，各来了几个；一周从周一开始 */
function compare(tasks: Task[], period: Period): [number, number] {
  const now = new Date();
  const start = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  if (period === "week") start.setDate(start.getDate() - ((start.getDay() + 6) % 7));
  const back = (d: Date) => new Date(d).setDate(d.getDate() - (period === "week" ? 7 : 1));
  const count = (from: number, to: number) => tasks.filter((t) => at(t.created_at) >= from && at(t.created_at) <= to).length;
  return [count(start.getTime(), now.getTime()), count(back(start), back(now))];
}

function Change({ value, tip }: { value: number; tip: string }) {
  const Icon = value > 0 ? ArrowUpRight : value < 0 ? ArrowDownRight : ArrowRight;
  return (
    <span className="metric-change" data-tip={tip}>
      <Tag tone={value > 0 ? "orange" : value < 0 ? "green" : "muted"} icon={<Icon size={12} strokeWidth={2.5} aria-hidden />}>
        {value > 0 ? `+${value}` : value || "持平"}
      </Tag>
    </span>
  );
}

function Metric({ title, extra, tip, value, children }: { title: string; extra?: ReactNode; tip?: string; value: ReactNode; children: ReactNode }) {
  return (
    <div data-tip={tip}>
      <span className="metric-title note">
        {title}
        {extra}
      </span>
      <div className="metric-value">{value}</div>
      <span className="note">{children}</span>
    </div>
  );
}

/** 都不算已忽略的和子任务，和下面的进度一致；Token 是所有项目合计 */
export function Metrics({ tasks }: { tasks: Task[] }) {
  const [tokens, setTokens] = useState<Spent[] | null>(null);
  const [error, setError] = useState("");
  const [period, setPeriod] = useState<Period>(() => (localStorage.getItem(PERIOD_KEY) === "week" ? "week" : "day"));
  useEffect(() => {
    invoke<Spent[]>("token_use").then(setTokens, (e) => setError(String(e)));
  }, [tasks]);

  const kept = tasks.filter((t) => t.status !== "ignored");
  const open = kept.filter((t) => !isClosed(t));
  const level = (value: Priority) => open.filter((t) => t.priority === value).length;
  const [came, before] = compare(
    kept.filter((t) => t.source === "feishu"),
    period,
  );
  const last = period === "week" ? "上周同期" : "昨天同期";
  const total = (kind?: Spent["kind"]) => (tokens ?? []).filter((s) => !kind || s.kind === kind).reduce((n, s) => n + s.input + s.output, 0);
  const costs = (tokens ?? []).map(dollars);
  const known = costs.filter((c) => c != null);
  const cost = known.reduce((a, b) => a + b, 0);
  const detail = tokens?.map((s, i) => {
    const price = costs[i] == null ? "没有单价，未计入金额" : `$${cash(costs[i])}`;
    return `${s.model}：${s.calls} 次，输入 ${exact(s.input)}，输出 ${exact(s.output)}，${price}`;
  });

  return (
    <section className="metrics" aria-label="指标">
      <Metric title="总任务" value={<strong>{kept.length}</strong>}>
        {open.length} 个未完成
      </Metric>
      <Metric title="紧急和高优先级" value={<strong>{level("urgent") + level("high")}</strong>}>
        <span className="metric-levels">
          {PRIORITIES.filter((p) => p.value !== "none").map((p) => (
            <span key={p.value}>
              {p.title} <b className={level(p.value) ? `is-${p.value}` : undefined}>{level(p.value)}</b>
            </span>
          ))}
        </span>
      </Metric>
      <Metric
        title="飞书任务"
        extra={
          <Segments
            label="统计时间"
            options={PERIODS}
            value={period}
            onChange={(next) => {
              localStorage.setItem(PERIOD_KEY, next);
              setPeriod(next);
            }}
          />
        }
        value={
          <>
            <strong>{came}</strong>
            <Change value={came - before} tip={`比${last}${came === before ? "没有变化" : came > before ? "多" : "少"}${came === before ? "" : ` ${Math.abs(came - before)} 个`}`} />
          </>
        }
      >
        {last} {before} 个
      </Metric>
      <Metric
        title="总消耗 Token"
        tip={detail?.length ? [...detail, "所有项目合计"].join("\n") : undefined}
        value={
          <>
            <strong>{tokens ? short(total()) : "–"}</strong>
            {known.length > 0 && (
              <span className="metric-cost">
                ≈ ${cash(cost)} ≈ ¥{cash(cost * CNY)}
              </span>
            )}
          </>
        }
      >
        {error ? <span className="late">{error}</span> : tokens && `判断 ${short(total("judge"))}，文本 ${short(total("text"))}`}
      </Metric>
    </section>
  );
}

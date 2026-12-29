import { invoke } from "@tauri-apps/api/core";
import { useEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";
import { ago } from "./format";
import { type IconType, Ban, Bot, ChevronRight, CircleCheck, ExternalLink, GitMerge, Hourglass, Inbox, MessageSquare, Pencil, Search, Users, X } from "./icons";
import { Select } from "./menu";
import type { Planner, Project, Task } from "./planner";
import { Confidence, FeishuIcon, Tag, type Tone } from "./tags";
import { Talk } from "./talk";
import { Middle } from "./text";
import { Drawer, NumberField, Segments, Table } from "./ui";

interface Group {
  id: string;
  name: string;
  /** 从什么时候开始关注，由后端填写 */
  since: number;
  /** 这个群里的事放进哪个项目；0 是默认项目 */
  project: number;
}

/** 让模型看哪里的图片 */
const LOOKS = [
  { value: "off", title: "不看", fact: "不看图片" },
  { value: "direct", title: "只看单聊", fact: "看单聊图片" },
  { value: "all", title: "单聊和群聊", fact: "看所有图片" },
] as const;
type Look = (typeof LOOKS)[number]["value"];

interface Flow {
  every: number;
  lookbackDays: number;
  groups: Group[];
  /** 新加的群往回看几小时 */
  groupLookback: number;
  look: Look;
  skipPeople: string[];
  gap: number;
  settle: number;
  hint: string;
  likely: number;
  sure: number;
  merge: boolean;
  same: number;
  status: "backlog" | "todo";
}

export interface FeishuStatus {
  enabled: boolean;
  /** 0 表示还没有项目 */
  project_id: number;
  /** YYYY-MM-DD HH:MM */
  checked_at: string | null;
  error: string | null;
  flow: Flow;
  /** 最近 7 天 */
  counts: { judged: number; ignored: number; merged: number; created: number };
  /** 正在处理什么；没在检查时为 null */
  stage: { step: "read" | "group" | "judge" | "title"; sender: string | null; chat: string | null } | null;
  /** 应用启动后最近一次检查的结果 */
  last: { messages: number; waiting: { sender: string; chat: string | null; until: number }[] } | null;
  events: FlowEvent[];
  /** 判断模型，和依次尝试的文本模型 */
  judge: string;
  writers: string[];
}

/** 处理过的一件事，不含正文 */
interface FlowEvent {
  id: number;
  /** YYYY-MM-DD HH:MM:SS */
  created_at: string;
  sender: string;
  chat: string | null;
  messages: number;
  images: number;
  viewed: number;
  score: number | null;
  likely: number;
  result: "ignored" | "merged" | "created" | "attached";
  task_id: number | null;
  title: string | null;
}

const RESULTS: Record<FlowEvent["result"], { title: string; tone: Tone; Icon: IconType }> = {
  created: { title: "新建任务", tone: "green", Icon: CircleCheck },
  merged: { title: "补到原任务", tone: "blue", Icon: GitMerge },
  attached: { title: "补发附件", tone: "blue", Icon: GitMerge },
  ignored: { title: "忽略", tone: "muted", Icon: Ban },
};

/** 图上从头到尾依次经过的节点和箭头 */
const TO_JUDGE = ["read", "a1", "group", "a2", "judge"];
const TO_TITLE = [...TO_JUDGE, "down1", "same", "down2", "title"];
const PATHS: Record<FlowEvent["result"], string[]> = {
  ignored: [...TO_JUDGE, "d1", "o1"],
  merged: [...TO_JUDGE, "down1", "same", "d2", "o2"],
  attached: ["read", "a1", "group", "down0", "o2"],
  created: [...TO_TITLE, "a3", "save"],
};
const LIVE_PATHS = { read: ["read"], group: ["read", "a1", "group"], judge: TO_JUDGE, title: TO_TITLE };

const place = (sender: string, chat: string | null) => (chat ? `${sender}，${chat}` : sender);

/** 后台按设置的间隔检查，这里跟着更新显示 */
const REFRESH_MS = 30_000;
/** 面板打开时读得勤一些，才看得到处理到哪一步 */
const LIVE_MS = 1000;
/** 停止输入后多久保存 */
const SAVE_MS = 500;

/** 模型名太长，只留最后一段 */
const short = (model: string) => model.split("/").at(-1) || "还没设置";
const TARGETS = [
  { value: "backlog", title: "待规划" },
  { value: "todo", title: "待办" },
] as const;

export const openFeishuChat = (taskId: number) => invoke<void>("open_feishu_chat", { taskId });

export function FeishuButton({ planner, onOpenTask }: { planner: Planner; onOpenTask: (task: Task) => void }) {
  const [status, setStatus] = useState<FeishuStatus | null>(null);
  const [failure, setFailure] = useState("");
  const [open, setOpen] = useState(false);
  /** 正在改设置时，定时读取的旧值不能盖掉它 */
  const editing = useRef(false);
  const { reload } = planner;

  useEffect(() => {
    const load = () =>
      invoke<FeishuStatus>("feishu_status").then(
        (next) => {
          if (!editing.current) setStatus(next);
        },
        (e) => setFailure(String(e)),
      );
    void load();
    const timer = setInterval(() => void load(), open ? LIVE_MS : REFRESH_MS);
    return () => clearInterval(timer);
  }, [open]);

  // 有新的检查结果，就把新任务显示出来
  const checked = status?.checked_at;
  const newest = status?.events[0]?.id;
  useEffect(() => {
    if (checked) void reload();
  }, [checked, newest, reload]);

  const error = failure || status?.error;
  const enabled = status?.enabled ?? false;
  const title = !enabled ? "飞书待办没有打开" : error ? "飞书待办出错了" : "飞书待办已打开";
  return (
    <>
      <button className="link with-icon feishu-button" data-tip={title} onClick={() => setOpen(true)}>
        <FeishuIcon size={16} />
        飞书
        <span className={`dot ${enabled ? (error ? "rose" : "green") : "off"}`} />
        <span className="sr-only">{title}</span>
      </button>
      {open && (
        <Drawer title="飞书待办" label="飞书待办" onClose={() => setOpen(false)}>
          {status ? (
            <FlowEditor
              status={status}
              failure={failure}
              planner={planner}
              editing={editing}
              setStatus={setStatus}
              setFailure={setFailure}
              onOpenTask={(task) => {
                setOpen(false);
                onOpenTask(task);
              }}
            />
          ) : (
            <p className={failure ? "error" : "empty"}>{failure || "加载中…"}</p>
          )}
        </Drawer>
      )}
    </>
  );
}

type StepId = "read" | "group" | "judge" | "same" | "title" | "save";
const percent = (v: number) => `${Math.round(v * 100)}%`;

interface FlowEditorProps {
  status: FeishuStatus;
  failure: string;
  planner: Planner;
  editing: { current: boolean };
  setStatus: (status: FeishuStatus) => void;
  setFailure: (failure: string) => void;
  onOpenTask: (task: Task) => void;
}

function FlowEditor({ status, failure, planner, editing, setStatus, setFailure, onOpenTask }: FlowEditorProps) {
  const [tab, setTab] = useState<"flow" | "recent">("flow");
  const [step, setStep] = useState<StepId>("judge");
  const [reading, setReading] = useState<"rules" | "groups">("rules");
  const [busy, setBusy] = useState(false);
  const [saved, setSaved] = useState("");
  /** 选中的那件事；没选就跟着最新的走 */
  const [picked, setPicked] = useState<number | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  /** 还没存进去的改动 */
  const pending = useRef<FeishuStatus | null>(null);
  const { flow, counts, enabled } = status;
  const projects = planner.projects ?? [];

  const save = async () => {
    clearTimeout(timer.current);
    const next = pending.current;
    if (!next) return true;
    pending.current = null;
    try {
      const stored = await invoke<FeishuStatus>("configure_feishu", {
        enabled: next.enabled,
        projectId: next.project_id,
        flow: next.flow,
      });
      setFailure("");
      // 保存期间又改了，就以新的为准
      if (!pending.current) {
        editing.current = false;
        setStatus(stored);
        setSaved("已保存");
      }
      return true;
    } catch (e) {
      setSaved("");
      setFailure(`没有保存：${String(e)}`);
      return false;
    }
  };
  const latest = useRef(save);
  latest.current = save;
  // 关掉面板时，把还没保存的存进去
  useEffect(
    () => () => {
      void latest.current().then(() => (editing.current = false));
    },
    [editing],
  );

  const change = (patch: Partial<FeishuStatus>, wait = 0) => {
    const next = { ...(pending.current ?? status), ...patch };
    pending.current = next;
    editing.current = true;
    setStatus(next);
    setSaved("");
    clearTimeout(timer.current);
    timer.current = setTimeout(() => void latest.current(), wait);
  };
  const set = (patch: Partial<Flow>, wait = SAVE_MS) => change({ flow: { ...(pending.current ?? status).flow, ...patch } }, wait);

  const check = async () => {
    if (!(await save())) return;
    setBusy(true);
    try {
      setStatus(await invoke<FeishuStatus>("sync_feishu"));
      await planner.reload();
    } catch (e) {
      setFailure(String(e));
    }
    setBusy(false);
  };

  const project = projects.find((p) => p.id === status.project_id);
  const bound = flow.groups.filter((g) => g.project !== status.project_id && projects.some((p) => p.id === g.project)).length;
  const target = TARGETS.find((t) => t.value === flow.status)!.title;
  const [writer, other] = status.writers;
  const { stage, last, events } = status;
  const shown = events.find((e) => e.id === picked) ?? events[0];
  const path = !enabled ? [] : stage ? LIVE_PATHS[stage.step] : shown ? PATHS[shown.result] : [];
  // 换一件事就从头再亮一遍：两套同样的动画轮流用，浏览器才会重播
  const played = useRef({ key: "", round: 0 });
  const key = stage ? "live" : String(shown?.id ?? "");
  if (played.current.key !== key) played.current = { key, round: played.current.round + 1 };
  const lit = (id: string) => {
    const at = path.indexOf(id);
    if (at < 0) return {};
    return { "data-lit": stage && at === path.length - 1 ? "now" : "on", style: { "--at": at } as CSSProperties };
  };
  const node = (id: StepId, Icon: IconType, title: string, facts: string[]) => (
    <button type="button" className={`flow-node at-${id}`} aria-pressed={step === id} onClick={() => setStep(id)} {...lit(id)}>
      <span className="flow-head">
        <span className="flow-icon">
          <Icon size={16} aria-hidden />
        </span>
        {title}
      </span>
      {facts.map((f) => (
        <span key={f} className="note">
          {f}
        </span>
      ))}
    </button>
  );

  return (
    <div className="flow-editor">
      <div className="flow-bar">
        <Segments
          label="查看"
          options={[
            { value: "flow", title: "流程" },
            { value: "recent", title: "最近处理" },
          ]}
          value={tab}
          onChange={setTab}
        />
        <span className="note flow-state" role="status">
          {saved ||
            (!enabled
              ? "关闭时不读取，也不发送"
              : stage
                ? `正在处理${stage.sender ? `：${place(stage.sender, stage.chat)}` : "…"}`
                : status.checked_at
                  ? `上次检查：${ago(status.checked_at)}${last && !last.messages ? "，没有新消息" : ""}`
                  : "还没有检查过")}
        </span>
        <button className="link" disabled={!enabled || busy} onClick={() => void check()}>
          {busy ? "检查中…" : "现在检查"}
        </button>
        <Segments
          label="自动整理"
          options={[
            { value: "off", title: "关闭" },
            { value: "on", title: "打开" },
          ]}
          value={enabled ? "on" : "off"}
          onChange={(value) => change({ enabled: value === "on" })}
        />
      </div>
      {(failure || status.error) && <p className="error">{failure || status.error}</p>}

      {tab === "flow" ? (
        <>
          <div className={`flow round-${played.current.round % 2} ${enabled ? "" : "paused"}`} role="group" aria-label="处理流程">
            {node("read", MessageSquare, "读取消息", [
              `每 ${flow.every} 分钟一次`,
              `${flow.groups.length ? `单聊和 ${flow.groups.length} 个群` : "只读单聊"}，${LOOKS.find((l) => l.value === flow.look)!.fact}`,
              ...(flow.skipPeople.length ? [`跳过 ${flow.skipPeople.length} 个人`] : []),
            ])}
            <Arrow at="a1" lit={lit("a1")} />
            {node("group", Users, "合并成一件事", [`间隔不超过 ${flow.gap} 分钟`, flow.settle ? `说完等 ${flow.settle} 分钟` : "说完马上处理"])}
            <Arrow at="a2" lit={lit("a2")} />
            <Arrow at="down0" label="补发附件" down lit={lit("down0")} />
            {node("judge", Bot, "判断要不要做", [short(status.judge), `达到 ${percent(flow.likely)} 算待办`, `7 天内判断 ${counts.judged} 件`])}
            <Arrow at="down1" label="要做" down lit={lit("down1")} />
            <Arrow at="d1" label="不用做" lit={lit("d1")} />
            <Outcome at="o1" title="忽略" count={counts.ignored} lit={lit("o1")} />
            {node("same", Search, "找相同任务", flow.merge ? [`相似达到 ${percent(flow.same)}`, "只比同一个聊天的"] : ["已关闭", "每件事都新建"])}
            {flow.merge && <Arrow at="d2" label="已有" lit={lit("d2")} />}
            <Outcome at="o2" title="补到原任务" count={counts.merged} lit={lit("o2")} />
            <Arrow at="down2" label="没有" down lit={lit("down2")} />
            {node("title", Pencil, "起标题", [short(writer ?? ""), ...(other ? [`失败换 ${short(other)}`] : [])])}
            <Arrow at="a3" lit={lit("a3")} />
            {node("save", Inbox, "放进项目", [
              `${project?.name ?? "还没有项目"}，${target}`,
              ...(bound ? [`${bound} 个群放进别的项目`] : []),
              `7 天内新建 ${counts.created} 件`,
            ])}
            {!stage && picked != null && shown?.id === picked && (
              <div className="flow-picked">
                <span>{place(shown.sender, shown.chat)}</span>
                <span className="note">{shown.created_at.slice(5, 16)}</span>
                <button type="button" className="link" onClick={() => setPicked(null)}>
                  回到最新
                </button>
              </div>
            )}
          </div>

          <section className="flow-settings form" aria-label="步骤设置">
            {step === "read" && (
              <>
                <header>
                  <h3>读取消息</h3>
                  <Segments
                    label="读取消息的设置"
                    options={[
                      { value: "rules", title: "读取规则" },
                      { value: "groups", title: flow.groups.length ? `群聊 ${flow.groups.length}` : "群聊" },
                    ]}
                    value={reading}
                    onChange={setReading}
                  />
                </header>
                {reading === "rules" ? (
                  <>
                    <div className="form-row">
                      <NumberField label="多久检查一次" unit="分钟" min={1} max={60} value={flow.every} onChange={(every) => set({ every })} />
                      <NumberField label="应用关着时最多补读" unit="天" min={1} max={30} value={flow.lookbackDays} onChange={(lookbackDays) => set({ lookbackDays })} />
                    </div>
                    <div className="field">
                      让模型看图片
                      <Segments label="让模型看图片" options={LOOKS} value={flow.look} onChange={(look) => set({ look }, 0)} />
                    </div>
                    <People value={flow.skipPeople} onChange={(skipPeople) => set({ skipPeople }, 0)} />
                  </>
                ) : (
                  <>
                    <Groups value={flow.groups} projects={projects} main={project} onChange={(groups) => set({ groups }, 0)} />
                    <NumberField label="新加的群往回看" unit="小时" min={0} max={168} value={flow.groupLookback} onChange={(groupLookback) => set({ groupLookback })} />
                  </>
                )}
              </>
            )}
            {step === "group" && (
              <>
                <h3>合并成一件事</h3>
                <div className="form-row">
                  <NumberField label="间隔不超过多久，算同一件事" unit="分钟" min={1} max={120} value={flow.gap} onChange={(gap) => set({ gap })} />
                  <NumberField label="对方说完后等多久再处理" unit="分钟" min={0} max={30} value={flow.settle} onChange={(settle) => set({ settle })} />
                </div>
              </>
            )}
            {step === "judge" && (
              <>
                <h3>判断要不要做</h3>
                <div className="form-row">
                  <Rate
                    label="达到多少就记下来"
                    value={flow.likely}
                    onChange={(likely) => set({ likely, sure: Math.max(likely, flow.sure) })}
                    low="记得多，误记也多"
                    high="记得准，可能漏"
                  />
                  <Rate
                    label="低于多少注明把握不大"
                    value={flow.sure}
                    min={flow.likely}
                    onChange={(sure) => set({ sure })}
                    low="少提醒"
                    high="多提醒"
                  />
                </div>
                <label>
                  补充说明
                  <textarea
                    rows={3}
                    maxLength={500}
                    value={flow.hint}
                    placeholder="比如：问进度的不算；提到发版的都算"
                    onChange={(e) => set({ hint: e.target.value })}
                  />
                </label>
                <p className="note">消息会先遮掉常见写法的密码、密钥、手机号和证件号，再发给 {status.judge}。补充说明也会一起发，别写敏感内容。</p>
              </>
            )}
            {step === "same" && (
              <>
                <h3>找相同任务</h3>
                <div className="field">
                  同一个聊天里再说起没做完的事
                  <Segments
                    label="重复时"
                    options={[
                      { value: "merge", title: "补到原任务" },
                      { value: "new", title: "总是新建" },
                    ]}
                    value={flow.merge ? "merge" : "new"}
                    onChange={(value) => set({ merge: value === "merge" }, 0)}
                  />
                </div>
                {flow.merge && (
                  <Rate label="相似达到多少算同一件事" value={flow.same} onChange={(same) => set({ same })} low="容易合并" high="容易新建" />
                )}
              </>
            )}
            {step === "title" && (
              <>
                <h3>起标题</h3>
                <p className="note">依次用 {status.writers.join("、")}，在“设置 › 模型”里换。</p>
              </>
            )}
            {step === "save" && (
              <>
                <h3>放进项目</h3>
                {projects.length > 0 && (
                  <label>
                    默认项目
                    <Select
                      label="默认项目"
                      options={projects.map(projectOption)}
                      value={String(status.project_id)}
                      onChange={(id) => change({ project_id: Number(id) })}
                    />
                  </label>
                )}
                <div className="field">
                  新任务的状态
                  <Segments label="新任务的状态" options={TARGETS} value={flow.status} onChange={(value) => set({ status: value }, 0)} />
                </div>
              </>
            )}
          </section>
        </>
      ) : (
        <Recent
          status={status}
          tasks={planner.tasks}
          onReplay={(id) => {
            setPicked(id);
            setTab("flow");
          }}
          onOpenTask={onOpenTask}
          onError={setFailure}
        />
      )}
    </div>
  );
}

interface RecentProps {
  status: FeishuStatus;
  tasks: Task[];
  /** 在流程图上重放这件事走过的路 */
  onReplay: (id: number) => void;
  onOpenTask: (task: Task) => void;
  onError: (message: string) => void;
}

function Recent({ status, tasks, onReplay, onOpenTask, onError }: RecentProps) {
  const [opened, setOpened] = useState<number | null>(null);
  const waiting = status.last?.waiting ?? [];
  // 还在等的排在最前面
  const rows = [
    ...waiting.map((w, i) => ({ key: `w${i}`, sender: w.sender, chat: w.chat, until: w.until, event: null })),
    ...status.events.map((e) => ({ key: String(e.id), sender: e.sender, chat: e.chat, until: 0, event: e })),
  ];
  return (
    <div className="flow-recent">
      <Table
        rows={rows}
        error={null}
        loading={false}
        empty="有新消息处理后会出现在这里"
        rowKey={(r) => r.key}
        onRowClick={(r) => r.event && setOpened(r.event.id === opened ? null : r.event.id)}
        detail={({ event: e }) => e && e.id === opened && <Talk id={e.id} group={!!e.chat} onReplay={() => onReplay(e.id)} />}
        columns={[
          {
            title: "时间",
            render: ({ event: e }) => (
              <span className="flow-time">
                {e ? <ChevronRight size={12} aria-hidden /> : null}
                {e?.created_at.slice(5, 16) ?? "等待中"}
              </span>
            ),
          },
          { title: "提出人", render: (r) => <span className="flow-name">{r.sender}</span> },
          { title: "来自", render: (r) => <span className="flow-name">{r.chat ?? "单聊"}</span> },
          { title: "消息", align: "right", render: (r) => r.event?.messages ?? "–" },
          {
            title: "图片",
            align: "right",
            render: ({ event: e }) => {
              if (!e?.images) return "–";
              return e.viewed < e.images ? <span data-tip={`模型看了 ${e.viewed} 张`}>{`${e.viewed}/${e.images}`}</span> : e.images;
            },
          },
          {
            title: "把握 / 门槛",
            render: ({ event: e }) =>
              e?.score == null ? (
                "–"
              ) : (
                <span className="flow-score">
                  <Confidence score={e.score} tone={e.score >= e.likely ? "good" : "low"} />
                  <span className="note">/ {percent(e.likely)}</span>
                </span>
              ),
          },
          {
            title: "结果",
            render: ({ event: e, until }) => {
              if (!e) {
                const time = new Date(until).toLocaleTimeString("zh-CN", { hour: "2-digit", minute: "2-digit" });
                return (
                  <Tag tone="orange" icon={<Hourglass size={14} aria-hidden />}>
                    {time} 处理
                  </Tag>
                );
              }
              const { title, tone, Icon } = RESULTS[e.result];
              return (
                <Tag tone={tone} icon={<Icon size={14} aria-hidden />}>
                  {title}
                </Tag>
              );
            },
          },
          {
            title: "任务",
            grow: true,
            render: ({ event: e }) => {
              if (!e || e.result === "ignored") return "–";
              const task = tasks.find((t) => t.id === e.task_id);
              if (!task) return <span className="note">{e.title ?? "已删除"}</span>;
              return (
                <button
                  type="button"
                  className="flow-task"
                  onKeyDown={(x) => x.stopPropagation()}
                  onClick={(x) => {
                    x.stopPropagation();
                    onOpenTask(task);
                  }}
                >
                  {task.title}
                </button>
              );
            },
          },
          {
            title: "",
            render: ({ event: e }) =>
              e && (
                <button
                  type="button"
                  className="icon-button small"
                  aria-label="打开飞书聊天"
                  data-tip="打开飞书聊天"
                  onKeyDown={(x) => x.stopPropagation()}
                  onClick={(x) => {
                    x.stopPropagation();
                    invoke("open_feishu_event", { id: e.id }).catch((err) => onError(String(err)));
                  }}
                >
                  <ExternalLink size={14} aria-hidden />
                </button>
              ),
          },
        ]}
      />
    </div>
  );
}

type Lit = { "data-lit"?: string; style?: CSSProperties };

function Arrow({ at, label, down, lit }: { at: string; label?: string; down?: boolean; lit: Lit }) {
  return (
    <span className={`flow-arrow at-${at} ${down ? "down" : ""}`} aria-hidden="true" {...lit}>
      {label && <span>{label}</span>}
    </span>
  );
}

function Outcome({ at, title, count, lit }: { at: string; title: string; count: number; lit: Lit }) {
  return (
    <div className={`flow-end at-${at}`} {...lit}>
      <span className="flow-head">{title}</span>
      <span className="note">7 天内 {count} 件</span>
    </div>
  );
}

interface RateProps {
  label: string;
  value: number;
  min?: number;
  onChange: (value: number) => void;
  low: string;
  high: string;
}

function Rate({ label, value, min = 0.05, onChange, low, high }: RateProps) {
  const text = percent(value);
  return (
    <label className="rate">
      <span>
        {label}
        <strong>{text}</strong>
      </span>
      <input
        type="range"
        min={5}
        max={95}
        step={5}
        value={Math.round(value * 100)}
        aria-valuetext={text}
        onChange={(e) => onChange(Math.max(min, Number(e.target.value) / 100))}
      />
      <span className="note">
        <span>{low}</span>
        <span>{high}</span>
      </span>
    </label>
  );
}

interface Chat {
  id: string;
  name: string;
  external: boolean;
}

/** 输入时最多列出几个匹配的群 */
const MAX_MATCHES = 6;

/** 只能从自己所在的群里选，避免名字写错了却以为在关注 */
const projectOption = (p: Project) => ({ value: String(p.id), title: p.name, mark: <span className={`dot ${p.color}`} /> });

interface GroupsProps {
  value: Group[];
  projects: Project[];
  /** 没单独选时用的项目 */
  main?: Project;
  onChange: (value: Group[]) => void;
}

function Groups({ value, projects, main, onChange }: GroupsProps) {
  const [chats, setChats] = useState<Chat[] | null>(null);
  const [error, setError] = useState("");
  const [draft, setDraft] = useState("");
  useEffect(() => {
    invoke<Chat[]>("list_feishu_groups").then(setChats, (e) => setError(String(e)));
  }, []);

  const word = draft.trim().toLowerCase();
  const matches = word ? (chats ?? []).filter((c) => c.name.toLowerCase().includes(word) && !value.some((g) => g.id === c.id)) : [];
  const add = (chat: Chat) => {
    onChange([...value, { id: chat.id, name: chat.name, since: 0, project: 0 }]);
    setDraft("");
  };
  return (
    <div className="field">
      关注的群聊，和各自放进的项目
      {value.length > 0 && (
        <ul className="group-list">
          {value.map((g) => (
            <li key={g.id}>
              <Middle text={g.name} tail={4} />
              <Select
                label={`${g.name}放进的项目`}
                options={[{ value: "0", title: main ? `默认（${main.name}）` : "默认" }, ...projects.map(projectOption)]}
                value={projects.some((p) => p.id === g.project) ? String(g.project) : "0"}
                onChange={(id) => onChange(value.map((v) => (v.id === g.id ? { ...v, project: Number(id) } : v)))}
              />
              <button type="button" className="icon-button small" aria-label={`不再关注${g.name}`} data-tip="不再关注" onClick={() => onChange(value.filter((v) => v.id !== g.id))}>
                <X size={12} aria-hidden />
              </button>
            </li>
          ))}
        </ul>
      )}
      <input
        value={draft}
        aria-label="要关注的群聊"
        placeholder="输入群聊名称，回车添加"
        onChange={(e) => setDraft(e.target.value)}
        onKeyDown={(e) => {
          if (e.key !== "Enter" || e.nativeEvent.isComposing) return;
          e.preventDefault();
          const exact = matches.filter((c) => c.name.toLowerCase() === word);
          const [only, second] = exact.length ? exact : matches;
          if (only && !second) add(only);
        }}
      />
      {error && <span className="late">{error}</span>}
      {word && !error && (
        <span className="group-matches">
          {matches.slice(0, MAX_MATCHES).map((c) => (
            <button key={c.id} type="button" onClick={() => add(c)}>
              {c.name}
              {c.external && <span className="pill warn">外部群</span>}
            </button>
          ))}
          {matches.length > MAX_MATCHES && <span className="note">还有 {matches.length - MAX_MATCHES} 个，再多输几个字</span>}
          {matches.length === 0 && <span className="note">{chats ? "你所在的群里没有找到" : "正在读取群列表…"}</span>}
        </span>
      )}
    </div>
  );
}

function People({ value, onChange }: { value: string[]; onChange: (value: string[]) => void }): ReactNode {
  const [draft, setDraft] = useState("");
  const add = () => {
    const name = draft.trim();
    if (name && !value.includes(name)) onChange([...value, name]);
    setDraft("");
  };
  return (
    <div className="field">
      不看这些人发的消息
      {value.length > 0 && (
        <span className="tags people">
          {value.map((name) => (
            <button key={name} type="button" className="tag" aria-label={`不再跳过${name}`} onClick={() => onChange(value.filter((v) => v !== name))}>
              {name} ×
            </button>
          ))}
        </span>
      )}
      <input
        value={draft}
        aria-label="要跳过的人"
        placeholder="飞书里显示的名字，回车添加"
        onChange={(e) => setDraft(e.target.value)}
        onKeyDown={(e) => {
          if (e.key !== "Enter" || e.nativeEvent.isComposing) return;
          e.preventDefault();
          add();
        }}
        onBlur={add}
      />
    </div>
  );
}

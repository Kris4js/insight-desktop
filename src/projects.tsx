import { useEffect, useState, type ComponentType, type DragEvent, type ReactNode } from "react";
import { Activity, ArrowRight, ChevronLeft, ChevronRight, ClipboardCheck, Columns, Hourglass, Kanban, LayoutDashboard, List, Merge, Pencil, Plus, Trash, TriangleAlert } from "./icons";
import { DatePicker } from "./date";
import { Select, copyItem, openContextMenu, type MenuGroup } from "./menu";
import type { PageProps } from "./page";
import {
  EMPTY_TASK,
  STATUSES,
  TASK_KINDS,
  deleteProject,
  isClosed,
  isShelf,
  recentTaskLogs,
  saveProject,
  type Planner,
  type Project,
  type Task,
  type TaskLog,
  type TaskSource,
  type TaskStatus,
} from "./planner";
import { FeishuIcon, KindTag, PriorityTag, Signal, StatusTag } from "./tags";
import { TaskPicker } from "./merge";
import { Metrics } from "./metrics";
import { ago } from "./format";
import { Middle } from "./text";
import { Drawer, Panel, Table } from "./ui";

export const COLORS = ["blue", "green", "orange", "rose", "violet", "teal"];
/** 侧栏里“项目”下面的子项 */
export const VIEWS = [
  { value: "overview", title: "概览", Icon: LayoutDashboard },
  { value: "board", title: "看板", Icon: Columns },
  { value: "list", title: "列表", Icon: List },
] as const;
export type ProjectView = (typeof VIEWS)[number]["value"];

/** 最近动态最多显示几条 */
const MAX_RECENT = 5;

/** 今天起第几天，格式 YYYY-MM-DD */
const day = (offset = 0) => new Date(Date.now() + offset * 86_400_000).toLocaleDateString("sv-SE");
const statusTitle = (s: string) => STATUSES.find((x) => x.value === s)?.title ?? s;
export const logText = (l: TaskLog) => (l.kind === "status" ? `移到「${statusTitle(l.text)}」` : l.text);

/** 飞书来的新任务写成“谁在哪里新增了一个需求” */
const activityText = (l: TaskLog, task: Task) => {
  if (l.kind !== "created") return logText(l);
  const kind = TASK_KINDS.find((k) => k.value === task.kind)!.title;
  return `${task.sender ?? ""}在${l.text ? `飞书群「${l.text}」` : "飞书"}新增了一个${kind}`;
};

interface TaskActions {
  onOpen: (task: Task) => void;
  /** 选一个任务并进去 */
  onMerge: (task: Task) => void;
}

const taskMenu = (t: Task, planner: Planner, { onOpen, onMerge }: TaskActions): MenuGroup[] => [
  {
    items: [
      { title: "打开", icon: ArrowRight, onSelect: () => onOpen(t) },
      ...copyItem("复制标题", t.title),
      ...(t.parent_id == null ? [{ title: "并入另一个任务", icon: Merge, onSelect: () => onMerge(t) }] : []),
    ],
  },
  {
    title: "移到",
    items: STATUSES.map((s) => ({
      title: s.title,
      view: <StatusTag value={s.value} />,
      checked: s.value === t.status,
      onSelect: () => {
        if (s.value !== t.status) void planner.move({ ...t, status: s.value });
      },
    })),
  },
  { items: [{ title: "删除", icon: Trash, danger: true, confirm: "确认删除", onSelect: () => void planner.remove(t.id) }] },
];

const SOURCES: Record<TaskSource, { title: string; Icon: ComponentType<{ size?: number | string }> }> = {
  manual: { title: "手动创建", Icon: Pencil },
  online: { title: "来自线上问题", Icon: TriangleAlert },
  feishu: { title: "来自飞书", Icon: FeishuIcon },
};

/** 离截止还有几天，逾期为负数；没设日期或不用再处理的返回 null */
function daysLeft(task: Task): number | null {
  if (!task.due || isClosed(task)) return null;
  return Math.round((Date.parse(task.due) - Date.parse(day())) / 86_400_000);
}

function Due({ task }: { task: Task }) {
  if (!task.due) return null;
  const days = daysLeft(task);
  const late = days != null && days < 0;
  const text = late ? `逾期 ${-days} 天` : days === 0 ? "今天" : days === 1 ? "明天" : task.due.slice(5);
  return (
    <span className={late ? "late" : undefined} data-tip={`截止 ${task.due}`}>
      {text}
    </span>
  );
}

/** 验收进度，卡片与列表共用 */
function Checked({ task }: { task: Task }) {
  if (!task.items_total) return null;
  return (
    <span className="task-project" data-tip="验收清单">
      <ClipboardCheck size={14} />
      {task.items_done}/{task.items_total}
    </span>
  );
}

/** 并进来的任务的编号 */
function Subtasks({ tasks }: { tasks: Task[] }) {
  if (!tasks.length) return null;
  return (
    <span className="task-project" data-tip={tasks.map((t) => `#${t.id} ${t.title}`).join("\n")}>
      <Merge size={14} aria-hidden />
      {tasks.slice(0, 2).map((t) => `#${t.id}`).join(" ")}
      {tasks.length > 2 && ` 等 ${tasks.length} 个`}
    </span>
  );
}

/** 空状态：一句现状、一句怎么开始、一个按钮。 */
export function Empty({ icon, title, note, children }: { icon: ReactNode; title: string; note: string; children?: ReactNode }) {
  return (
    <div className="empty-state">
      {icon}
      <h2>{title}</h2>
      <p className="note">{note}</p>
      {children}
    </div>
  );
}

/** 删除要点两次；移开焦点就取消。 */
export function DeleteButton({ label = "删除", confirm, onDelete }: { label?: string; confirm: string; onDelete: () => void }) {
  const [asking, setAsking] = useState(false);
  return (
    <button
      type="button"
      className={`delete-button ${asking ? "asking" : ""}`}
      onBlur={() => setAsking(false)}
      onClick={() => (asking ? onDelete() : setAsking(true))}
    >
      <Trash size={14} aria-hidden />
      {asking ? confirm : label}
    </button>
  );
}

/* ---------- 任务页 ---------- */

/** 顶部标题旁边的项目下拉框 */
export function ProjectSelect({ planner, value, onChange, onEdit }: { planner: Planner; value: number; onChange: (id: number) => void; onEdit: PageProps["editProject"] }) {
  const { projects, tasks } = planner;
  if (!projects?.length) return null;
  const open = tasks.filter((t) => t.parent_id == null && !isClosed(t));
  const project = projects.find((p) => p.id === value);
  const option = (id: number, title: string, color: string | null, count: number) => ({
    value: String(id),
    title,
    mark: color && <span className={`dot ${color}`} />,
    view: (
      <>
        <Middle text={title} tail={4} />
        <span className="note menu-count">{count}</span>
      </>
    ),
  });
  return (
    <>
      <Select
        label="项目"
        className="select project-select"
        options={[option(0, "全部", null, open.length), ...projects.map((p) => option(p.id, p.name, p.color, open.filter((t) => t.project_id === p.id).length))]}
        value={String(project?.id ?? 0)}
        onChange={(id) => onChange(Number(id))}
        actions={[{ title: "新建项目", icon: Plus, onSelect: () => onEdit() }]}
      />
      {project && (
        <button type="button" className="icon-button" aria-label="编辑项目" data-tip="编辑项目" onClick={() => onEdit(project)}>
          <Pencil size={14} aria-hidden />
        </button>
      )}
    </>
  );
}

export function Projects({ planner, openTask, projectId, projectView: view, editProject }: PageProps) {
  const { projects, tasks, error } = planner;
  const [merging, setMerging] = useState<Task | null>(null);

  if (error && !projects) return <p className="error">{error}</p>;
  if (!projects) return <p className="empty">加载中…</p>;

  const project = projects.find((p) => p.id === projectId);
  // 并进别的任务的不单独列出来
  const top = tasks.filter((t) => t.parent_id == null);
  const shown = project ? top.filter((t) => t.project_id === project.id) : top;
  const create = (status: TaskStatus) => openTask({ status, project_id: project?.id ?? projects[0].id });

  return (
    <>
      {error && <p className="error">{error}</p>}
      {projects.length === 0 ? (
        <Panel>
          <Empty icon={<Kanban size={48} />} title="还没有项目" note="先建一个项目，再往里面加任务。">
            <button className="primary" onClick={() => editProject()}>
              新建项目
            </button>
          </Empty>
        </Panel>
      ) : view === "overview" ? (
        <ProjectOverview tasks={shown} project={project} planner={planner} onOpen={openTask} onMerge={setMerging} />
      ) : view === "board" ? (
        <TaskBoard tasks={shown} projects={projects} showProject={!project} planner={planner} onOpen={openTask} onMerge={setMerging} onCreate={create} />
      ) : (
        <TaskList tasks={shown} projects={projects} planner={planner} onOpen={openTask} onMerge={setMerging} />
      )}
      {merging && (
        <TaskPicker
          title="并入另一个任务"
          task={merging}
          tasks={tasks}
          onClose={() => setMerging(null)}
          onPick={(target) => {
            setMerging(null);
            void planner.merge(merging.id, target.id);
          }}
        />
      )}
    </>
  );
}

interface ProjectOverviewProps extends TaskActions {
  tasks: Task[];
  project?: Project;
  planner: Planner;
}

/** 进度、该处理的任务和最近动态。 */
function ProjectOverview({ tasks, project, planner, onOpen, onMerge }: ProjectOverviewProps) {
  const [logs, setLogs] = useState<TaskLog[]>([]);
  const [error, setError] = useState("");
  useEffect(() => {
    recentTaskLogs().then(setLogs, (e) => setError(String(e)));
  }, [tasks]);

  const count = (s: TaskStatus) => tasks.filter((t) => t.status === s).length;
  // 忽略的不算进度，归档的算完成
  const total = tasks.length - count("ignored");
  const done = count("done") + count("archived");
  const parentOf = (t: Task) => tasks.find((p) => p.id === t.parent_id);
  // 子任务的截止日期和动态也要看得到
  const family = planner.tasks.filter((t) => tasks.some((p) => p.id === t.id) || parentOf(t));
  const soon = day(7);
  const attention = family
    .filter((t) => {
      const parent = parentOf(t);
      return !isClosed(t) && !(parent && isClosed(parent)) && ((t.due && t.due <= soon) || t.priority === "urgent");
    })
    .toSorted((a, b) => (a.due ?? "9999").localeCompare(b.due ?? "9999"));
  const recent = logs.flatMap((l) => {
    const task = family.find((t) => t.id === l.task_id);
    return task ? [{ ...l, task }] : [];
  });

  return (
    <>
      {error && <p className="error">{error}</p>}
      <Metrics tasks={tasks} />
      <Panel
        title={project?.name ?? "全部项目"}
        note={[project?.note, project?.due && `截止 ${project.due}`].filter(Boolean).join("，") || undefined}
        icon={<Kanban size={18} />}
      >
        <div className="tray progress">
          <strong>{total ? Math.round((done / total) * 100) : 0}%</strong>
          <span className="note">
            已完成 {done}，共 {total} 个任务
          </span>
          <div className="progress-bar" aria-hidden="true">
            {STATUSES.filter((s) => s.value !== "ignored").toReversed().map((s) => (
              <span key={s.value} className={`is-${s.value}`} style={{ flexGrow: count(s.value) }} />
            ))}
          </div>
          <ul>
            {STATUSES.filter((s) => !isShelf(s.value) || count(s.value) > 0).map((s) => (
              <li key={s.value}>
                <span className={`status-dot is-${s.value}`} />
                {s.title} {count(s.value)}
              </li>
            ))}
          </ul>
        </div>
      </Panel>
      <div className="split">
        <Panel title="该处理了" icon={<Hourglass size={18} />}>
          <div className="tray list attention">
            {attention.length === 0 && <p className="empty">没有着急的任务</p>}
            {attention.map((t) => (
              <button
                key={t.id}
                className="task-row"
                onClick={() => onOpen(t)}
                onContextMenu={(e) => openContextMenu(e, taskMenu(t, planner, { onOpen, onMerge }))}
              >
                <span className="task-title">{t.title}</span>
                <span>
                  <Signal value={t.priority} />
                </span>
                <span>
                  <Due task={t} />
                </span>
              </button>
            ))}
          </div>
        </Panel>
        <Panel title="最近动态" icon={<Activity size={18} />}>
          <div className="tray list">
            {recent.length === 0 && <p className="empty">还没有动态</p>}
            {recent.slice(0, MAX_RECENT).map((l) => (
              <button
                key={l.id}
                className="task-row"
                onClick={() => onOpen(l.task)}
                onContextMenu={(e) => openContextMenu(e, taskMenu(l.task, planner, { onOpen, onMerge }))}
              >
                {l.kind === "created" && <FeishuIcon size={16} />}
                <span className="task-title">
                  {l.task.title}
                  <span className="note">{activityText(l, l.task)}</span>
                </span>
                <span className="note">{l.created_at.slice(5)}</span>
              </button>
            ))}
          </div>
        </Panel>
      </div>
    </>
  );
}

interface TaskBoardProps extends TaskActions {
  tasks: Task[];
  projects: Project[];
  showProject: boolean;
  planner: Planner;
  onCreate: (status: TaskStatus) => void;
}

/** 记住展开了哪几列 */
const UNFOLDED = "board-unfolded";

function TaskBoard({ tasks, projects, showProject, planner, onOpen, onMerge, onCreate }: TaskBoardProps) {
  const [unfolded, setUnfolded] = useState(() => (localStorage.getItem(UNFOLDED) ?? "").split(",").filter(Boolean));
  const toggle = (status: TaskStatus) => {
    const next = unfolded.includes(status) ? unfolded.filter((s) => s !== status) : [...unfolded, status];
    localStorage.setItem(UNFOLDED, next.join(","));
    setUnfolded(next);
  };
  const [dragged, setDragged] = useState<Task | null>(null);
  const [drop, setDrop] = useState<{ status: TaskStatus; index: number } | null>(null);
  // 每分钟重画一次，“几分钟前”才不会停住
  const [, tick] = useState(0);
  useEffect(() => {
    const timer = setInterval(() => tick((n) => n + 1), 60_000);
    return () => clearInterval(timer);
  }, []);
  const end = () => {
    setDragged(null);
    setDrop(null);
  };

  const over = (e: DragEvent<HTMLElement>, status: TaskStatus) => {
    if (!dragged) return;
    e.preventDefault();
    const cards = [...e.currentTarget.querySelectorAll<HTMLElement>("[data-task]")].filter(
      (c) => c.dataset.task !== String(dragged.id),
    );
    const found = cards.findIndex((c) => {
      const r = c.getBoundingClientRect();
      return e.clientY < r.top + r.height / 2;
    });
    const index = found < 0 ? cards.length : found;
    if (drop?.status !== status || drop.index !== index) setDrop({ status, index });
  };

  const release = (e: DragEvent, rest: Task[], status: TaskStatus) => {
    e.preventDefault();
    if (dragged && drop) {
      const before = rest[drop.index - 1]?.position;
      const after = rest[drop.index]?.position;
      const position =
        before != null && after != null ? (before + after) / 2 : before != null ? before + 1 : after != null ? after - 1 : 0;
      void planner.move({ ...dragged, status, position });
    }
    end();
  };

  return (
    <div className="board">
      {STATUSES.map(({ value: status, title }) => {
        const column = tasks.filter((t) => t.status === status);
        // 落点按去掉被拖卡片后的顺序计算
        const rest = column.filter((t) => t.id !== dragged?.id);
        const line = drop?.status === status ? drop.index : -1;
        const shelf = isShelf(status);
        if (shelf && !unfolded.includes(status)) {
          return (
            <section
              key={status}
              className={`board-column folded ${line >= 0 ? "drop-on" : ""}`}
              aria-label={title}
              onDragOver={(e) => over(e, status)}
              onDrop={(e) => release(e, rest, status)}
            >
              <button aria-expanded={false} aria-label={`展开${title}，${column.length} 个`} onClick={() => toggle(status)}>
                {status === "ignored" ? <ChevronRight size={14} aria-hidden /> : <ChevronLeft size={14} aria-hidden />}
                <span>{title}</span>
                <span className="note">{column.length}</span>
              </button>
            </section>
          );
        }
        return (
          <section
            key={status}
            className={`board-column ${shelf || status === "done" ? "settled" : ""}`}
            aria-label={title}
            onDragOver={(e) => over(e, status)}
            onDrop={(e) => release(e, rest, status)}
          >
            <header>
              <h2>
                <StatusTag value={status} />
              </h2>
              <span className="note">{column.length}</span>
              {shelf ? (
                <button className="icon-button small" aria-label={`收起${title}`} data-tip="收起" onClick={() => toggle(status)}>
                  {status === "ignored" ? <ChevronLeft size={14} /> : <ChevronRight size={14} />}
                </button>
              ) : (
                <button className="icon-button small" aria-label={`在${title}新建任务`} data-tip="新建任务" onClick={() => onCreate(status)}>
                  <Plus size={14} />
                </button>
              )}
            </header>
            <div className="board-cards">
              {column.map((t) => {
                const project = projects.find((p) => p.id === t.project_id);
                const source = SOURCES[t.source];
                const days = daysLeft(t);
                const pressing = days != null && days <= 0;
                return (
                  <button
                    key={t.id}
                    data-task={t.id}
                    className={`task-card ${dragged?.id === t.id ? "dragging" : ""} ${rest[line]?.id === t.id ? "drop-before" : ""}`}
                    draggable
                    onDragStart={(e) => {
                      e.dataTransfer.effectAllowed = "move";
                      // WebKit 没有数据就不会开始拖动
                      e.dataTransfer.setData("text/plain", t.title);
                      setDragged(t);
                    }}
                    onDragEnd={end}
                    onClick={() => onOpen(t)}
                    onContextMenu={(e) => openContextMenu(e, taskMenu(t, planner, { onOpen, onMerge }))}
                  >
                    <span className="task-head note">
                      <span className={`task-source is-${t.source}`} data-tip={source.title}>
                        <source.Icon size={14} aria-hidden />
                        <span className="sr-only">{source.title}</span>
                      </span>
                      #{t.id}
                      <span className="task-ago" data-tip={`更新于 ${t.updated_at}\n创建于 ${t.created_at}`}>
                        {ago(t.updated_at)}
                      </span>
                    </span>
                    <span className="task-title">{t.title}</span>
                    <span className="task-meta note">
                      <Signal value={t.priority} />
                      <KindTag value={t.kind} />
                      {t.sender && (
                        <span className="task-sender" data-tip={`${source.title}，${t.sender}提出`}>
                          {t.sender}
                        </span>
                      )}
                      {showProject && project && (
                        <span className="task-project">
                          <span className={`dot ${project.color}`} />
                          {project.name}
                        </span>
                      )}
                      <Subtasks tasks={planner.tasks.filter((c) => c.parent_id === t.id)} />
                      <Checked task={t} />
                      {!pressing && <Due task={t} />}
                    </span>
                    {pressing && (
                      <span className="task-foot">
                        <span className={`pill ${days < 0 ? "bad" : "warn"}`} data-tip={`截止 ${t.due}`}>
                          {days < 0 ? `逾期 ${-days} 天` : "今天到期"}
                        </span>
                      </span>
                    )}
                  </button>
                );
              })}
              {line >= rest.length && <span className="drop-line" />}
            </div>
          </section>
        );
      })}
    </div>
  );
}

interface TaskListProps extends TaskActions {
  tasks: Task[];
  projects: Project[];
  planner: Planner;
}

function TaskList({ tasks, projects, planner, onOpen, onMerge }: TaskListProps) {
  // 忽略和归档的排到最后
  const order = STATUSES.map((s) => s.value).toSorted((a, b) => Number(isShelf(a)) - Number(isShelf(b)));
  const rows = tasks.toSorted((a, b) => order.indexOf(a.status) - order.indexOf(b.status) || a.position - b.position);
  return (
    <Panel>
      <Table
        rows={rows}
        error={null}
        loading={false}
        empty="还没有任务"
        rowKey={(t) => String(t.id)}
        onRowClick={onOpen}
        menu={(t) => taskMenu(t, planner, { onOpen, onMerge })}
        columns={[
          { title: "任务", grow: true, render: (t) => <span className="task-title">{t.title}</span> },
          { title: "类型", render: (t) => <KindTag value={t.kind} /> },
          { title: "提出人", render: (t) => t.sender ?? "–", drop: true },
          { title: "验收", render: (t) => (t.items_total ? <Checked task={t} /> : "–"), drop: true },
          { title: "项目", render: (t) => projects.find((p) => p.id === t.project_id)?.name ?? "–" },
          { title: "状态", render: (t) => <StatusTag value={t.status} /> },
          { title: "优先级", render: (t) => (t.priority === "none" ? "–" : <PriorityTag value={t.priority} />) },
          { title: "截止", render: (t) => (t.due ? <Due task={t} /> : "–") },
          { title: "更新", render: (t) => t.updated_at.slice(5), drop: true },
        ]}
      />
    </Panel>
  );
}

/* ---------- 编辑 ---------- */

interface ProjectDrawerProps {
  project: Project;
  count: number;
  onClose: () => void;
  /** 删除后传 0 */
  onSaved: (id: number) => Promise<void>;
}

export function ProjectDrawer({ project, count, onClose, onSaved }: ProjectDrawerProps) {
  const [value, setValue] = useState(project);
  const [error, setError] = useState("");
  const run = (action: () => Promise<number>) => action().then(onSaved, (e) => setError(String(e)));
  return (
    <Drawer title={project.id ? "编辑项目" : "新建项目"} label="项目" onClose={onClose}>
      <form
        className="form"
        onSubmit={(e) => {
          e.preventDefault();
          if (value.name.trim()) void run(() => saveProject(value));
          else setError("请填写项目名称");
        }}
      >
        <label>
          名称
          <input autoFocus value={value.name} onChange={(e) => setValue({ ...value, name: e.target.value })} />
        </label>
        <label>
          说明
          <textarea rows={3} value={value.note} onChange={(e) => setValue({ ...value, note: e.target.value })} />
        </label>
        <label>
          截止日期
          <DatePicker label="截止日期" value={value.due} onChange={(due) => setValue({ ...value, due })} />
        </label>
        <div className="colors" role="group" aria-label="颜色">
          {COLORS.map((c) => (
            <button
              key={c}
              type="button"
              aria-label={c}
              aria-pressed={c === value.color}
              onClick={() => setValue({ ...value, color: c })}
            >
              <span className={`dot ${c}`} />
            </button>
          ))}
        </div>
        {error && <p className="error">{error}</p>}
        <footer>
          {project.id > 0 && (
            <DeleteButton
              confirm={count ? `连同 ${count} 个任务一起删除` : "确认删除"}
              onDelete={() => void run(() => deleteProject(project.id).then(() => 0))}
            />
          )}
          <button className="primary">保存</button>
        </footer>
      </form>
    </Drawer>
  );
}

export const newProject = (count: number): Project => ({ id: 0, name: "", note: "", color: COLORS[count % COLORS.length], due: null });
export const newTask = (patch: Partial<Task>): Task => ({ ...EMPTY_TASK, ...patch });

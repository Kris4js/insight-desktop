import { Kanban, Monitor, Moon, Sparkles, Sun, type IconType } from "./icons";
import { Fragment, useEffect, useRef, useState, type ReactNode } from "react";
import { loadTheme, setTheme, type Theme } from "./api";
import { Ask } from "./ask";
import { FeishuButton } from "./feishu";
import { Menus } from "./menu";
import type { PageId, PageProps } from "./page";
import { usePlanner, type Project, type Task, type TaskStatus } from "./planner";
import { ProjectDrawer, ProjectSelect, Projects, VIEWS, newProject, newTask, type ProjectView } from "./projects";
import { Scenery } from "./Scenery";
import { SettingsButton } from "./settings";
import { TaskPage } from "./task";
import { Tips } from "./text";
import { Notices, SearchBar } from "./topbar";

interface PageEntry {
  id: PageId;
  title: string;
  /** 只写数据范围，不写功能说明 */
  note?: string;
  Icon: IconType;
  Page: (props: PageProps) => ReactNode;
}

/** 侧栏按开发顺序排列：先规划，再设计、开发，上线后观测，最后评测。只有一个页面、也没有子项的阶段不展开右列。 */
const ALL_STAGES: { title: string; Icon: IconType; pages: PageEntry[] }[] = [
  {
    title: "规划",
    Icon: Kanban,
    pages: [
      { id: "projects", title: "项目", Icon: Kanban, Page: Projects },
    ],
  },
  { title: "问答", Icon: Sparkles, pages: [{ id: "ask", title: "问答", Icon: Sparkles, Page: Ask }] },
];
const STAGES = ALL_STAGES;
const PAGES = STAGES.flatMap((s) => s.pages);

/** 撤销提示停留多久 */
const UNDO_MS = 8000;

const THEMES: { value: Theme; title: string; Icon: IconType }[] = [
  { value: "auto", title: "自动", Icon: Monitor },
  { value: "light", title: "浅色", Icon: Sun },
  { value: "dark", title: "深色", Icon: Moon },
];

function ThemeSwitch() {
  const [theme, update] = useState<Theme>("auto");
  useEffect(() => {
    loadTheme().then(update, console.error);
  }, []);
  const index = THEMES.findIndex((t) => t.value === theme);
  const { title, Icon } = THEMES[index];
  const next = THEMES[(index + 1) % THEMES.length];
  return (
    <button
      className="rail-item rail-end"
      aria-label={`外观：${title}`}
      data-tip={`外观：${title}，点击换成${next.title}`}
      onClick={() => {
        setTheme(next.value).then(() => update(next.value), console.error);
      }}
    >
      <Icon size={20} trigger="auto" aria-hidden />
      {title}
    </button>
  );
}

export default function App() {
  const planner = usePlanner();
  /** 打开的任务，编号为 0 是新建；打开时原页面只是隐藏，返回后筛选和位置都在 */
  const [task, setTask] = useState<Task | null>(null);
  const [completed, setCompleted] = useState<{ task: Task; previous: TaskStatus } | null>(null);
  const guard = useRef<(() => Promise<boolean>) | null>(null);
  /** 每个阶段上次停在哪一页 */
  const visited = useRef<Record<string, PageId>>({});
  const [projectId, setProjectId] = useState(0);
  const [projectView, setProjectView] = useState<ProjectView>("overview");
  const [editing, setEditing] = useState<Project | null>(null);
  const [page, setPage] = useState<PageId>("projects");

  useEffect(() => {
    if (!completed) return;
    const timer = setTimeout(() => setCompleted(null), UNDO_MS);
    return () => clearTimeout(timer);
  }, [completed]);

  /** 任务页有没保存的内容就先保存；没存成返回 false */
  const settle = async () => !guard.current || guard.current();
  const showTask = async (next: Task | null) => {
    if (!(await settle())) return;
    setTask(next);
  };
  const goTo = async (next: PageId) => {
    if (!(await settle())) return;
    setTask(null);
    setPage(next);
  };

  const project = planner.projects?.find((p) => p.id === projectId);
  const openTask = (patch: Partial<Task>) =>
    void showTask(newTask({ project_id: (project ?? planner.projects?.[0])?.id ?? 0, ...patch }));
  const editProject = (current?: Project) => setEditing(current ?? newProject(planner.projects?.length ?? 0));
  const undoComplete = async () => {
    if (!completed || !(await settle())) return;
    setCompleted(null);
    const current = planner.tasks.find((t) => t.id === completed.task.id);
    // 完成后又被删掉的，不能再写回来
    if (!current) return;
    const restored = { ...current, status: completed.previous };
    await planner.move(restored);
    setTask(restored);
  };

  const stage = STAGES.find((s) => s.pages.some((p) => p.id === page))!;
  visited.current[stage.title] = page;
  const { title, note, Page } = PAGES.find((p) => p.id === page)!;
  const props: PageProps = {
    goTo,
    planner,
    openTask,
    projectId,
    projectView,
    editProject,
  };
  const planning = stage.pages.some((p) => p.id === "projects");
  // “项目”有子项，就算只有它一页也要展开右列
  const wide = planning || stage.pages.length > 1;
  const pageKey = page;

  return (
    <div className={wide ? "shell with-pages" : "shell"}>
      <nav data-tauri-drag-region>
        <div className="nav-rail" data-tauri-drag-region>
          {STAGES.map((s) => (
            <button
              key={s.title}
              className="rail-item"
              aria-current={s === stage ? "step" : undefined}
              onClick={() => void goTo(visited.current[s.title] ?? s.pages[0].id)}
            >
              <s.Icon size={20} trigger="auto" aria-hidden />
              {s.title}
            </button>
          ))}
          <ThemeSwitch />
          <SettingsButton />
        </div>
        {wide && (
          <div className="nav-pages" data-tauri-drag-region>
            {stage.pages.map(({ id, title: label, Icon }) => (
              <Fragment key={id}>
                <button className="nav-item" aria-current={id !== page ? undefined : id === "projects" ? "true" : "page"} onClick={() => void goTo(id)}>
                  <Icon size={18} trigger="auto" aria-hidden />
                  {label}
                </button>
                {id === "projects" && (
                  <div className="nav-sub" role="group" aria-label={label}>
                    {VIEWS.map((v) => (
                      <button
                        key={v.value}
                        className="nav-item"
                        aria-current={id === page && v.value === projectView ? "page" : undefined}
                        onClick={() => {
                          setProjectView(v.value);
                          void goTo(id);
                        }}
                      >
                        <v.Icon size={16} trigger="auto" aria-hidden />
                        {v.title}
                      </button>
                    ))}
                  </div>
                )}
              </Fragment>
            ))}
          </div>
        )}
      </nav>
      <main>
        <Scenery />
        <div className="toolbar" data-tauri-drag-region>
          <div className={page === "projects" && !task ? "toolbar-title with-select" : "toolbar-title"} data-tauri-drag-region>
            <h1 data-tauri-drag-region>{task ? (task.id ? `任务 #${task.id}` : "新建任务") : title}</h1>
            {!task && note && (
              <p className="note" data-tauri-drag-region>
                {note}
              </p>
            )}
            {page === "projects" && !task && <ProjectSelect planner={planner} value={projectId} onChange={setProjectId} onEdit={editProject} />}
          </div>
          {planning && (
            <>
              {page === "projects" && !task && <FeishuButton planner={planner} onOpenTask={openTask} />}
              <SearchBar
                planner={planner}
                onOpenTask={openTask}
                onOpenProject={(p) => {
                  setProjectId(p.id);
                  void goTo("projects");
                }}
              />
              <Notices
                planner={planner}
                onOpenTask={openTask}
              />
              {task?.id !== 0 && (
                <button className="primary" onClick={() => openTask({ status: "todo" })}>
                  新建任务
                </button>
              )}
            </>
          )}
        </div>
        <div className={`content ${page}`} key={pageKey} hidden={!!task}>
          <Page {...props} />
        </div>
        {task && (
          <div className="content" key={`${task.id}-${task.status}`}>
            <TaskPage
              draft={task}
              planner={planner}
              from={title}
              guard={guard}
              onBack={() => void showTask(null)}
              onClose={() => setTask(null)}
              onOpen={(next) => void showTask(next)}
              onComplete={(done, previous, next) => {
                setCompleted({ task: done, previous });
                setTask(next ?? null);
              }}
            />
          </div>
        )}
      </main>
      {editing && (
        <ProjectDrawer
          key={editing.id}
          project={editing}
          count={planner.tasks.filter((t) => t.project_id === editing.id).length}
          onClose={() => setEditing(null)}
          onSaved={async (id) => {
            await planner.reload();
            setProjectId(id);
            setEditing(null);
          }}
        />
      )}
      {completed && (
        <div className="toast" role="status">
          <span>已完成「{completed.task.title}」</span>
          <button className="link" onClick={() => void undoComplete()}>
            撤销
          </button>
        </div>
      )}
      <Menus />
      <Tips />
    </div>
  );
}

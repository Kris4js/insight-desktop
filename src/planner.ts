import { invoke } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { useCallback, useEffect, useMemo, useState } from "react";

export interface Project {
  id: number;
  name: string;
  note: string;
  color: string;
  /** YYYY-MM-DD */
  due: string | null;
}

export const TASK_KINDS = [
  { value: "feature", title: "需求" },
  { value: "bug", title: "缺陷" },
  { value: "improve", title: "优化" },
  { value: "chore", title: "杂项" },
] as const;
export type TaskKind = (typeof TASK_KINDS)[number]["value"];

/** 任务从哪里来，创建后不再改变 */
export type TaskSource = "manual" | "online" | "feishu";

/** 验收清单里的一条 */
export interface TaskItem {
  /** 0 表示还没保存 */
  id: number;
  task_id: number;
  text: string;
  done: boolean;
  position: number;
}

/** 任务从哪句话来 */
export interface TaskMessage {
  id: number;
  platform: string;
  sender: string;
  /** 群名；单聊为空 */
  chat: string | null;
  /** YYYY-MM-DD HH:MM */
  sent_at: string;
  text: string;
  /** 模型认为要做的概率 */
  score: number;
  unsure: boolean;
  /** 来自哪场会议的第几秒 */
  meeting_id: number | null;
  meeting_at: number | null;
}

export interface TaskAttachment {
  id: number;
  kind: "image" | "file";
  name: string;
  /** 字节数；null 表示还没下载好 */
  size: number | null;
  /** 不再自动重试时的原因 */
  error: string | null;
  /** 模型从图里读出的内容 */
  caption: string | null;
  /** 自己上传的，可以单独移除 */
  own: boolean;
}

export interface TaskLog {
  id: number;
  task_id: number;
  /** status 的 text 是新状态，由数据库自动记录；created 只出现在最近动态，text 是群名，单聊为空 */
  kind: "note" | "status" | "created";
  text: string;
  created_at: string;
}

/** 按看板从左到右的顺序 */
export const STATUSES = [
  { value: "ignored", title: "已忽略" },
  { value: "backlog", title: "待规划" },
  { value: "todo", title: "待办" },
  { value: "progress", title: "进行中" },
  { value: "review", title: "待验收" },
  { value: "done", title: "已完成" },
  { value: "archived", title: "已归档" },
] as const;
export type TaskStatus = (typeof STATUSES)[number]["value"];

/** 放到一边的：看板上默认收起 */
export const isShelf = (s: TaskStatus) => s === "ignored" || s === "archived";
/** 不用再处理的 */
export const isClosed = (t: Task) => t.status === "done" || isShelf(t.status);

export const PRIORITIES = [
  { value: "urgent", title: "紧急" },
  { value: "high", title: "高" },
  { value: "medium", title: "中" },
  { value: "low", title: "低" },
  { value: "none", title: "不设" },
] as const;
export type Priority = (typeof PRIORITIES)[number]["value"];

export interface Task {
  /** 0 表示新建 */
  id: number;
  project_id: number;
  title: string;
  note: string;
  status: TaskStatus;
  priority: Priority;
  kind: TaskKind;
  source: TaskSource;
  /** YYYY-MM-DD */
  due: string | null;
  trace_id: string | null;
  board: string | null;
  position: number;
  created_at: string;
  updated_at: string;
  items_total: number;
  items_done: number;
  /** 提出人和原话，只读；手动建的没有 */
  sender: string | null;
  quote: string | null;
  /** 并入了哪个任务，只读；用 planner.merge 改 */
  parent_id: number | null;
}

export const EMPTY_TASK: Task = {
  id: 0,
  project_id: 0,
  title: "",
  note: "",
  status: "todo",
  priority: "none",
  kind: "feature",
  source: "manual",
  due: null,
  trace_id: null,
  board: null,
  position: 0,
  created_at: "",
  updated_at: "",
  items_total: 0,
  items_done: 0,
  sender: null,
  quote: null,
  parent_id: null,
};

/** 编号、标题、说明、提出人和原话里有没有这个词；空的都算 */
export function matches(t: Task, search: string) {
  const word = search.trim().toLowerCase();
  return !word || [`#${t.id}`, t.title, t.note, t.sender, t.quote].join("\n").toLowerCase().includes(word);
}

/** 接下来做哪件：先看同一项目；紧急的在前，再按截止日期、优先级、是否已在进行。待规划的和子任务不算。 */
export function nextTask(tasks: Task[], current: Task): Task | undefined {
  const open = tasks.filter((t) => t.id !== current.id && t.parent_id == null && !isClosed(t) && t.status !== "backlog");
  const same = open.filter((t) => t.project_id === current.project_id);
  const rank = (t: Task) => PRIORITIES.findIndex((p) => p.value === t.priority);
  const compare = (a: Task, b: Task) =>
    Number(b.priority === "urgent") - Number(a.priority === "urgent") ||
    (a.due ?? "9999").localeCompare(b.due ?? "9999") ||
    rank(a) - rank(b) ||
    Number(b.status === "progress") - Number(a.status === "progress") ||
    a.position - b.position;
  return (same.length ? same : open).toSorted(compare)[0];
}

export const saveProject = (project: Project) => invoke<number>("save_project", { project });
export const deleteProject = (id: number) => invoke<void>("delete_project", { id });
export const saveTask = (task: Task) => invoke<number>("save_task", { task });
export const deleteTask = (id: number) => invoke<void>("delete_task", { id });
export const loadTaskDetail = (id: number) => invoke<{ messages: TaskMessage[]; attachments: TaskAttachment[]; items: TaskItem[]; logs: TaskLog[] }>("load_task_detail", { id });
export const saveTaskItem = (item: TaskItem) => invoke<number>("save_task_item", { item });
export async function uploadAttachment(taskId: number, file: File) {
  const bytes = new Uint8Array(await file.arrayBuffer());
  // 请求头只能放英文字符，中文写成 \uXXXX
  const name = JSON.stringify(file.name).replace(/[\u007f-\uffff]/g, (c) => `\\u${c.charCodeAt(0).toString(16).padStart(4, "0")}`);
  return invoke<number>("add_task_attachment", bytes, { headers: { "x-task": String(taskId), "x-name": name } });
}
export const deleteAttachment = (id: number) => invoke<void>("delete_task_attachment", { id });
export const deleteTaskItem = (id: number) => invoke<void>("delete_task_item", { id });
export const addTaskNote = (taskId: number, text: string) => invoke<void>("add_task_note", { taskId, text });
export const deleteTaskNote = (id: number) => invoke<void>("delete_task_note", { id });
export const recentTaskLogs = () => invoke<TaskLog[]>("recent_task_logs");

/** Agent 通过 MCP 改了任务状态 */
export function onAgentStatus(handle: (change: { id: number; status: TaskStatus }) => void) {
  const off = listen<{ id: number; status: TaskStatus }>("task-status", (e) => handle(e.payload));
  off.catch(console.error);
  return () => void off.then((stop) => stop(), () => {});
}

export interface Planner {
  /** null 表示还在加载 */
  projects: Project[] | null;
  tasks: Task[];
  error: string | null;
  reload: () => Promise<void>;
  /** 先更新界面再保存；保存失败会恢复成库里的内容 */
  move: (task: Task) => Promise<void>;
  remove: (id: number) => Promise<void>;
  /** 并入 parent；传 null 是拆出来 */
  merge: (id: number, parent: number | null) => Promise<void>;
}

export function usePlanner(): Planner {
  const [projects, setProjects] = useState<Project[] | null>(null);
  const [tasks, setTasks] = useState<Task[]>([]);
  const [error, setError] = useState<string | null>(null);

  const reload = useCallback(async () => {
    try {
      const [p, t] = await Promise.all([invoke<Project[]>("list_projects"), invoke<Task[]>("list_tasks")]);
      setProjects(p);
      setTasks(t);
      setError(null);
    } catch (e) {
      setError(String(e));
    }
  }, []);

  const move = useCallback(
    async (task: Task) => {
      setTasks((all) => all.map((t) => (t.id === task.id ? task : t)).sort((a, b) => a.position - b.position));
      try {
        await saveTask(task);
        // 状态变化由数据库记录，重新读取后动态才是最新的
        await reload();
      } catch (e) {
        await reload();
        setError(String(e));
      }
    },
    [reload],
  );

  const remove = useCallback(
    async (id: number) => {
      const failure = await deleteTask(id).then(
        () => null,
        (e) => String(e),
      );
      await reload();
      if (failure) setError(failure);
    },
    [reload],
  );

  const merge = useCallback(
    async (id: number, parent: number | null) => {
      const failure = await invoke("set_task_parent", { id, parent }).then(
        () => null,
        (e) => String(e),
      );
      await reload();
      if (failure) setError(failure);
    },
    [reload],
  );

  useEffect(() => {
    void reload();
  }, [reload]);
  useEffect(() => onAgentStatus(() => void reload()), [reload]);

  return useMemo(
    () => ({ projects, tasks, error, reload, move, remove, merge }),
    [projects, tasks, error, reload, move, remove, merge],
  );
}

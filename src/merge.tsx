import { useState } from "react";
import { Plus, Search } from "./icons";
import { isClosed, matches, type Task } from "./planner";
import { StatusTag } from "./tags";
import { Drawer } from "./ui";

interface TaskPickerProps {
  title: string;
  /** 正在合并的任务，不出现在列表里 */
  task: Task;
  tasks: Task[];
  onPick: (task: Task) => void;
  /** 填了就能用输入的文字新建一个 */
  onCreate?: (title: string) => void;
  onClose: () => void;
}

/** 选一个任务来合并；没做完的、同一项目的、最近动过的排在前面。已经是子任务的不能选。 */
export function TaskPicker({ title, task, tasks, onPick, onCreate, onClose }: TaskPickerProps) {
  const [search, setSearch] = useState("");
  const fresh = onCreate ? search.trim() : "";
  const rows = tasks
    .filter((t) => t.id !== task.id && t.parent_id == null && matches(t, search))
    .toSorted(
      (a, b) =>
        Number(isClosed(a)) - Number(isClosed(b)) ||
        Number(b.project_id === task.project_id) - Number(a.project_id === task.project_id) ||
        b.updated_at.localeCompare(a.updated_at),
    );
  return (
    <Drawer title={title} code={`#${task.id} ${task.title}`} label={title} onClose={onClose}>
      <div className="task-picker">
        <label className="search">
          <Search size={15} aria-hidden />
          <input type="search" autoFocus aria-label="搜索任务" placeholder={onCreate ? "搜索已有任务，或输入新任务的标题" : "编号、标题或原话"} value={search} onChange={(e) => setSearch(e.target.value)} />
        </label>
        <div className="tray list">
          {fresh && (
            <button type="button" className="task-row" onClick={() => onCreate!(fresh)}>
              <Plus size={14} aria-hidden />
              <span className="task-title">新建「{fresh}」</span>
            </button>
          )}
          {rows.length === 0 && !fresh && <p className="empty">没有找到任务</p>}
          {rows.map((t) => (
            <button key={t.id} type="button" className="task-row" onClick={() => onPick(t)}>
              <span className="note">#{t.id}</span>
              <span className="task-title">{t.title}</span>
              <StatusTag value={t.status} />
            </button>
          ))}
        </div>
      </div>
    </Drawer>
  );
}

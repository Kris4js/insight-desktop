import { useCallback, useEffect, useRef, useState, type KeyboardEvent, type RefObject } from "react";
import { ChevronLeft, ExternalLink, Merge, MessageSquare, Mic, Paperclip, Plus, Unlink, X } from "./icons";
import { TaskPicker } from "./merge";
import { Attachments, accept, useIncomingFiles, type Waiting } from "./attachments";
import { DatePicker } from "./date";
import { Select, type SelectProps } from "./menu";
import {
  EMPTY_TASK,
  addTaskNote,
  deleteAttachment,
  deleteTask,
  deleteTaskItem,
  deleteTaskNote,
  isClosed,
  loadTaskDetail,
  nextTask,
  onAgentStatus,
  saveProject,
  saveTask,
  saveTaskItem,
  uploadAttachment,
  type Planner,
  type Task,
  type TaskAttachment,
  type TaskItem,
  type TaskLog,
  type TaskMessage,
  type TaskStatus,
} from "./planner";
import { COLORS, DeleteButton, logText } from "./projects";
import { Confidence, FeishuIcon, KIND_OPTIONS, PRIORITY_OPTIONS, STATUS_OPTIONS, StatusTag, Tag } from "./tags";
import { openFeishuChat } from "./feishu";

/** 停止输入多久后自动保存 */
const SAVE_DELAY_MS = 600;
const ATTACHMENT_POLL_MS = 5000;
/** 刚切到下一件时按钮先不响应，避免连点把两件都标成完成 */
const ARM_DELAY_MS = 600;

const PLATFORMS: Record<string, string> = { feishu: "飞书", meeting: "会议" };

/** 原话里的占位换成标签：转发的会话记录、文件 */
function Quote({ text }: { text: string }) {
  return text.split("\n").map((line, i) => {
    if (line === "[转发的会话记录]") {
      return (
        <span key={i} className="quote-mark">
          <MessageSquare size={14} aria-hidden />
          转发的会话记录
        </span>
      );
    }
    const file = /^(.*)\[文件 (.+)\]$/.exec(line);
    if (!file) return <span key={i}>{line || " "}</span>;
    return (
      <span key={i}>
        {file[1]}
        <span className="quote-file">
          <Paperclip size={13} aria-hidden />
          {file[2]}
        </span>
      </span>
    );
  });
}

/** 谁在哪里提的，以及原话；只读，自己的补充写在说明里。 */
function Origin({ messages, onOpenChat }: { messages: TaskMessage[]; onOpenChat: () => void }) {
  const [first] = messages;
  const inMeeting = first.platform === "meeting";
  const open = inMeeting ? "打开会议里的这一句" : "打开飞书聊天";
  const go = onOpenChat;
  return (
    <section className="origin" aria-label="来源">
      <dl>
        <div>
          <dt>提出人</dt>
          <dd>{first.sender}</dd>
        </div>
        <div>
          <dt>平台</dt>
          <dd>
            <Tag tone="blue" icon={inMeeting ? <Mic size={14} aria-hidden /> : first.platform === "feishu" && <FeishuIcon />}>
              {PLATFORMS[first.platform] ?? first.platform}
            </Tag>
          </dd>
        </div>
        {first.chat && (
          <div>
            <dt>{inMeeting ? "会议" : "群聊"}</dt>
            <dd>{first.chat}</dd>
          </div>
        )}
        <div>
          <dt>提出时间</dt>
          <dd>{first.sent_at}</dd>
        </div>
        <div>
          <dt>模型把握</dt>
          <dd>
            <Confidence score={first.score} tone={first.unsure ? "unsure" : "good"} />
            {first.unsure && <span className="note">可能不用处理</span>}
          </dd>
        </div>
      </dl>
      <div className="origin-head">
        原话{messages.length > 1 && `（提了 ${messages.length} 次）`}
        {(!inMeeting || first.meeting_id != null) && (
          <button
            type="button"
            className="icon-button small"
            aria-label={open}
            data-tip={open}
            onClick={go}
          >
            <ExternalLink size={14} aria-hidden />
          </button>
        )}
      </div>
      {messages.map((m) => (
        <blockquote key={m.id}>
          <Quote text={m.text} />
          {messages.length > 1 && <span className="note">{[m.chat && m.sender, m.sent_at.slice(5)].filter(Boolean).join("，")}</span>}
        </blockquote>
      ))}
    </section>
  );
}

/** 单行输入，回车添加；拼音选词时的回车不算。 */
function AddLine({ placeholder, onAdd }: { placeholder: string; onAdd: (text: string) => void }) {
  const [text, setText] = useState("");
  const add = () => {
    if (!text.trim()) return;
    onAdd(text.trim());
    setText("");
  };
  const onKeyDown = (e: KeyboardEvent) => {
    if (e.key !== "Enter") return;
    // 不让回车提交整个表单
    e.preventDefault();
    if (!e.nativeEvent.isComposing && e.keyCode !== 229) add();
  };
  return (
    <div className="add-line">
      <Plus size={14} aria-hidden />
      <input aria-label={placeholder} placeholder={placeholder} value={text} onChange={(e) => setText(e.target.value)} onKeyDown={onKeyDown} />
      {text.trim() && (
        <button type="button" className="link" onClick={add}>
          添加
        </button>
      )}
    </div>
  );
}

function Choice<T extends string>(props: SelectProps<T>) {
  return (
    <label>
      {props.label}
      <Select {...props} />
    </label>
  );
}

/** 离开任务页前调用；返回 false 表示没存成，应留在原地 */
export type LeaveGuard = RefObject<(() => Promise<boolean>) | null>;

interface TaskPageProps {
  draft: Task;
  planner: Planner;
  /** 从哪个页面打开的 */
  from: string;
  guard: LeaveGuard;
  /** 保存后返回 */
  onBack: () => void;
  /** 不保存，直接关闭 */
  onClose: () => void;
  onOpen: (task: Task) => void;
  onComplete: (task: Task, previous: TaskStatus, next: Task | undefined) => void;
}

/** 任务单独一页：正文在左，属性在右。已有任务自动保存，新任务点“创建”。 */
export function TaskPage({ draft, planner, from, guard, onBack, onClose, onOpen, onComplete }: TaskPageProps) {
  const projects = planner.projects ?? [];
  const [task, setTask] = useState(draft);
  const [firstProject, setFirstProject] = useState("我的项目");
  const [error, setError] = useState("");
  const [items, setItems] = useState<TaskItem[]>([]);
  const [logs, setLogs] = useState<TaskLog[]>([]);
  const [messages, setMessages] = useState<TaskMessage[]>([]);
  const [attachments, setAttachments] = useState<TaskAttachment[]>([]);
  const [waiting, setWaiting] = useState<Waiting[]>([]);
  const chooser = useRef<HTMLInputElement>(null);
  const [armed, setArmed] = useState(false);
  /** into 是并入别的任务，from 是把别的任务并进来 */
  const [picking, setPicking] = useState<"into" | "from" | null>(null);
  // 保存是排队执行的，取值要用最新内容，不能用某次渲染时的
  const latest = useRef(draft);
  const saved = useRef(draft.id ? JSON.stringify(draft) : "");
  const queue = useRef(Promise.resolve(true));
  const deleted = useRef(false);
  const unsent = useRef<Waiting[]>([]);

  const change = (patch: Partial<Task>) => {
    latest.current = { ...latest.current, ...patch };
    setTask(latest.current);
  };

  const loadDetail = useCallback(async () => {
    // 新任务创建后还留在这一页时，要用新的编号
    if (!latest.current.id) return;
    const detail = await loadTaskDetail(latest.current.id);
    setItems(detail.items);
    setLogs(detail.logs);
    setMessages(detail.messages);
    setAttachments(detail.attachments);
  }, []);
  useEffect(() => {
    loadDetail().catch((e) => setError(String(e)));
  }, [loadDetail]);
  // 任务开着时 Agent 改了状态：这里也换成新的，否则下次自动保存会把旧状态写回去
  useEffect(
    () =>
      onAgentStatus(({ id, status }) => {
        if (id !== latest.current.id) return;
        change({ status });
        loadDetail().catch((e) => setError(String(e)));
      }),
    [loadDetail],
  );
  // 附件在后台下载，没好之前隔几秒看一次
  useEffect(() => {
    if (!attachments.some((a) => a.size == null && !a.error)) return;
    const timer = setTimeout(() => {
      loadTaskDetail(draft.id).then(
        (detail) => setAttachments(detail.attachments),
        (e) => setError(String(e)),
      );
    }, ATTACHMENT_POLL_MS);
    return () => clearTimeout(timer);
  }, [attachments, draft.id]);
  useEffect(() => {
    const timer = setTimeout(() => setArmed(true), ARM_DELAY_MS);
    return () => clearTimeout(timer);
  }, []);

  const putWaiting = (list: Waiting[]) => {
    unsent.current = list;
    setWaiting(list);
  };
  /** 存不成的留在界面上，返回原因 */
  const sendFiles = async (id: number): Promise<string> => {
    const failures: string[] = [];
    for (const w of [...unsent.current]) {
      // 排队时可能已经移除
      if (!unsent.current.includes(w)) continue;
      try {
        await uploadAttachment(id, w.file);
        putWaiting(unsent.current.filter((x) => x.key !== w.key));
      } catch (e) {
        putWaiting(unsent.current.map((x) => (x.key === w.key ? { ...x, failed: true } : x)));
        failures.push(`${w.file.name} 没有存成：${e instanceof Error ? e.message : String(e)}`);
      }
    }
    return failures.join("；");
  };

  const write = async (): Promise<boolean> => {
    const value = latest.current;
    const unchanged = JSON.stringify(value) === saved.current;
    // 已删除的任务不能再写，否则会被重新创建
    if (deleted.current || (unchanged && !unsent.current.length)) return true;
    if (!value.title.trim()) {
      setError("请填写任务标题");
      return false;
    }
    try {
      let { id, project_id, position } = value;
      if (!unchanged) {
        if (!project_id) {
          if (!firstProject.trim()) throw new Error("请填写项目名称");
          project_id = await saveProject({ id: 0, name: firstProject, note: "", color: COLORS[0], due: null });
          change({ project_id });
        }
        if (!value.id) position = Math.max(0, ...planner.tasks.map((t) => t.position)) + 1;
        id = await saveTask({ ...value, project_id, position });
        saved.current = JSON.stringify({ ...value, project_id, position, id });
        if (!value.id) {
          change({ id, position });
          for (const item of items) await saveTaskItem({ ...item, task_id: id });
        }
      }
      const failure = await sendFiles(id);
      if (value.id || failure) await loadDetail();
      await planner.reload();
      setError(failure);
      return !failure;
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
      return false;
    }
  };
  const save = () => (queue.current = queue.current.then(write));

  useEffect(() => {
    if (!task.id || JSON.stringify(task) === saved.current) return;
    const timer = setTimeout(() => void save(), SAVE_DELAY_MS);
    return () => clearTimeout(timer);
  }, [task]);

  useEffect(() => {
    guard.current = async () => {
      // 没动过的新任务直接丢弃
      const untouched = !task.id && items.length === 0 && unsent.current.length === 0 && JSON.stringify(latest.current) === JSON.stringify(draft);
      return untouched || save();
    };
    return () => {
      guard.current = null;
    };
  });

  const addFiles = (files: File[]) => {
    const { waiting: fresh, refused } = accept(files);
    setError(refused);
    if (!fresh.length) return;
    putWaiting([...unsent.current, ...fresh]);
    if (latest.current.id) void save();
  };
  const dropping = useIncomingFiles(addFiles);

  /** 清单和备注改了就存 */
  const persist = (action: Promise<unknown>) =>
    action
      .then(loadDetail)
      .then(planner.reload)
      .catch((e) => setError(String(e)));
  // 新任务还没有编号，清单先留在界面上，创建时一起保存
  const putItem = (item: TaskItem) => {
    setItems((all) => (all.some((i) => i.position === item.position) ? all.map((i) => (i.position === item.position ? item : i)) : [...all, item]));
    if (task.id) void persist(saveTaskItem(item));
  };
  const dropItem = (item: TaskItem) => {
    setItems((all) => all.filter((i) => i.position !== item.position));
    if (item.id) void persist(deleteTaskItem(item.id));
  };

  const remove = async () => {
    deleted.current = true;
    try {
      await queue.current;
      await deleteTask(task.id);
      await planner.reload();
      onClose();
    } catch (e) {
      deleted.current = false;
      setError(String(e));
    }
  };

  const next = nextTask(planner.tasks, task);
  const complete = async () => {
    const previous = latest.current.status;
    change({ status: "done" });
    if (await save()) onComplete(latest.current, previous, next);
    else change({ status: previous });
  };

  const project = projects.find((p) => p.id === task.project_id);
  // 合并关系以列表为准，这里的草稿可能是旧的
  const parentId = planner.tasks.find((t) => t.id === task.id)?.parent_id;
  const parent = parentId == null ? undefined : planner.tasks.find((t) => t.id === parentId);
  const children = task.id ? planner.tasks.filter((t) => t.parent_id === task.id) : [];
  const merge = (id: number, to: number | null) => void persist(planner.merge(id, to));
  const addChild = (title: string) => {
    setPicking(null);
    const position = Math.max(0, ...planner.tasks.map((t) => t.position)) + 1;
    void persist(saveTask({ ...EMPTY_TASK, title, project_id: task.project_id, position }).then((id) => planner.merge(id, task.id)));
  };
  const closed = isClosed(task);
  const left = items.filter((i) => !i.done).length;
  return (
    <form
      className={`form task-page ${dropping ? "dropping" : ""}`}
      onSubmit={async (e) => {
        e.preventDefault();
        if (!task.id && (await save())) onClose();
      }}
    >
      <button type="button" className="crumb" onClick={onBack}>
        <ChevronLeft size={14} aria-hidden />
        {[from, project?.name].filter(Boolean).join(" / ")}
      </button>
      {error && <p className="error wide">{error}</p>}
      <section className="panel task-main">
        <div className="grow-text task-name" data-value={task.title}>
          <textarea
            rows={1}
            aria-label="标题"
            placeholder="要做什么"
            autoFocus={!task.id}
            value={task.title}
            onChange={(e) => change({ title: e.target.value.replace(/\n/g, " ") })}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.nativeEvent.isComposing && e.keyCode !== 229) e.preventDefault();
            }}
          />
        </div>
        {parent && (
          <div className="field">
            属于
            <div className="subtasks">
              <div>
                <button type="button" className="subtask" onClick={() => onOpen(parent)}>
                  <span className="note">#{parent.id}</span> {parent.title}
                </button>
                <button type="button" className="icon-button small" aria-label="拆出来，单独成任务" data-tip="拆出来，单独成任务" onClick={() => merge(task.id, null)}>
                  <Unlink size={13} />
                </button>
              </div>
            </div>
          </div>
        )}
        {messages.length > 0 && (
          <Origin
            messages={messages}
            onOpenChat={() => void openFeishuChat(task.id).catch((e) => setError(String(e)))} />
        )}
        <div className="field">
          <span className="field-head">
            附件{attachments.length + waiting.length > 0 && `（${attachments.length + waiting.length}）`}
            <button type="button" className="link with-icon" data-tip="也可以直接粘贴或拖进来" onClick={() => chooser.current?.click()}>
              <Paperclip size={13} aria-hidden />
              添加
            </button>
          </span>
          <input
            ref={chooser}
            type="file"
            multiple
            hidden
            aria-label="添加附件"
            onChange={(e) => {
              addFiles([...(e.target.files ?? [])]);
              // 清空后，同一个文件还能再选一次
              e.target.value = "";
            }}
          />
          {attachments.length + waiting.length > 0 && (
            <Attachments
              items={attachments}
              waiting={waiting}
              saving={task.id > 0}
              onDrop={(key) => putWaiting(unsent.current.filter((w) => w.key !== key))}
              onRemove={(id) => void persist(deleteAttachment(id))}
              onError={setError}
            />
          )}
        </div>
        <div className="field">
          说明
          <div className="grow-text" data-value={task.note}>
            <textarea
              rows={3}
              aria-label="说明"
              placeholder={messages.length ? "自己补充：原因、范围、怎么处理" : "要解决什么问题，为什么现在做"}
              value={task.note}
              onChange={(e) => change({ note: e.target.value })}
            />
          </div>
        </div>
        <div className="field">
          验收清单{items.length > 0 && `（${items.length - left}/${items.length}）`}
          <ul className="checklist">
            {items.map((i) => (
              <li key={i.position} className={i.done ? "done" : undefined}>
                <input type="checkbox" aria-label={i.text} checked={i.done} onChange={(e) => putItem({ ...i, done: e.target.checked })} />
                <span>{i.text}</span>
                <button type="button" className="icon-button small" aria-label="删除这一条" data-tip="删除这一条" onClick={() => dropItem(i)}>
                  <X size={12} />
                </button>
              </li>
            ))}
            <li>
              <AddLine
                placeholder="做到什么算完成，回车添加"
                onAdd={(text) =>
                  putItem({ id: 0, task_id: task.id, text, done: false, position: Math.max(0, ...items.map((i) => i.position)) + 1 })
                }
              />
            </li>
          </ul>
        </div>
        {task.id > 0 && !parent && (
          <div className="field">
            子任务{children.length > 0 && `（${children.filter(isClosed).length}/${children.length}）`}
            <div className="subtasks">
              {children.map((c) => (
                <div key={c.id}>
                  <button type="button" className="subtask" onClick={() => onOpen(c)}>
                    <span className="note">#{c.id}</span> {c.title}
                  </button>
                  <StatusTag value={c.status} />
                  <button type="button" className="icon-button small" aria-label={`把 #${c.id} 拆出来`} data-tip="拆出来，单独成任务" onClick={() => merge(c.id, null)}>
                    <Unlink size={13} />
                  </button>
                </div>
              ))}
              <button type="button" className="subtask-add" onClick={() => setPicking("from")}>
                <Plus size={14} aria-hidden />
                添加/绑定子任务
              </button>
            </div>
          </div>
        )}
        {task.id > 0 && (
          <div className="field">
            过程记录
            <ul className="checklist">
              <li>
                <AddLine placeholder="记一句进展或决定，回车添加" onAdd={(text) => void persist(addTaskNote(task.id, text))} />
              </li>
              {logs.map((l) => (
                <li key={l.id}>
                  <span className={l.kind === "status" ? "note" : undefined}>{logText(l)}</span>
                  <span className="note">{l.created_at.slice(5)}</span>
                  {l.kind === "note" && (
                    <button type="button" className="icon-button small" aria-label="删除备注" data-tip="删除备注" onClick={() => void persist(deleteTaskNote(l.id))}>
                      <X size={12} />
                    </button>
                  )}
                </li>
              ))}
            </ul>
          </div>
        )}
      </section>
      <aside className="panel task-side" aria-label="属性">
        <Choice label="状态" options={STATUS_OPTIONS} value={task.status} onChange={(status) => change({ status })} />
        <Choice label="类型" options={KIND_OPTIONS} value={task.kind} onChange={(kind) => change({ kind })} />
        <Choice label="优先级" options={PRIORITY_OPTIONS} value={task.priority} onChange={(priority) => change({ priority })} />
        <label>
          截止日期
          <DatePicker label="截止日期" value={task.due} onChange={(due) => change({ due })} />
        </label>
        {projects.length ? (
          <Choice
            label="项目"
            options={projects.map((p) => ({
              value: String(p.id),
              title: p.name,
              mark: <span className={`dot ${p.color}`} />,
            }))}
            value={String(task.project_id)}
            onChange={(id) => change({ project_id: Number(id) })}
          />
        ) : (
          <label>
            项目
            <input value={firstProject} onChange={(e) => setFirstProject(e.target.value)} />
          </label>
        )}
        {task.id > 0 && !parent && (
          <footer>
            <button type="button" className="link with-icon" onClick={() => setPicking("into")}>
              <Merge size={14} aria-hidden />
              并入另一个任务
            </button>
          </footer>
        )}
        {task.id > 0 && (
          <footer className="task-created">
            <span className="note">创建于 {task.created_at}</span>
            <DeleteButton confirm="确认" onDelete={() => void remove()} />
          </footer>
        )}
      </aside>
      {task.id === 0 ? (
        <footer className="panel next-bar">
          <span className="next-title" />
          <button type="button" className="link" onClick={onClose}>
            取消
          </button>
          <button className="primary">创建</button>
        </footer>
      ) : (
        <footer className="panel next-bar">
          <span className="note">接下来</span>
          <span className="next-title">{next?.title ?? "没有别的任务了"}</span>
          {!closed && left > 0 && <span className="note">还有 {left} 条没验收</span>}
          {!closed ? (
            <button type="button" className="primary" disabled={!armed} onClick={() => void complete()}>
              {next ? "完成并继续" : "完成"}
            </button>
          ) : (
            next && (
              <button type="button" className="primary" disabled={!armed} onClick={() => onOpen(next)}>
                去下一件
              </button>
            )
          )}
        </footer>
      )}
      {picking && (
        <TaskPicker
          title={picking === "into" ? "并入另一个任务" : "添加/绑定子任务"}
          task={task}
          tasks={planner.tasks}
          onClose={() => setPicking(null)}
          onPick={(t) => {
            setPicking(null);
            if (picking === "into") merge(task.id, t.id);
            else merge(t.id, task.id);
          }}
          onCreate={picking === "from" ? addChild : undefined}
        />
      )}
    </form>
  );
}

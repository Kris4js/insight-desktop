import type { Planner, Project, Task } from "./planner";
import type { ProjectView } from "./projects";

export type PageId = "projects" | "ask";

export interface PageProps {
  planner: Planner;
  /** 打开任务；没有编号就是新建 */
  openTask: (task: Partial<Task>) => void;
  /** 选中的项目，0 是全部 */
  projectId: number;
  projectView: ProjectView;
  /** 不填就是新建 */
  editProject: (project?: Project) => void;
  /** search 会填进日志页或流水线页的搜索框 */
  goTo: (page: PageId, search?: string) => void;
}

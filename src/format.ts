const EMPTY = "–";

export function num(v: number | null | undefined): string {
  if (v == null) return EMPTY;
  if (Math.abs(v) >= 1e8) return `${(v / 1e8).toFixed(2)} 亿`;
  if (Math.abs(v) >= 1e5) return `${(v / 1e4).toFixed(1)} 万`;
  return v.toLocaleString("zh-CN");
}

/** 完整数字，用在提示里 */
export const exact = (v: number | null | undefined) => (v == null ? EMPTY : v.toLocaleString("zh-CN"));

/** metering_trace.cost 的单位是美元（平台监控页同口径）。 */
export function money(v: number | null | undefined): string {
  if (v == null) return EMPTY;
  if (v > 0 && v < 0.01) return "<$0.01";
  return `$${v.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}

/** 主卡用：十万美元以上改用“万”，完整金额放在提示里 */
export function moneyShort(v: number | null | undefined): string {
  return v != null && v >= 1e5 ? `$${(v / 1e4).toFixed(1)} 万` : money(v);
}

/** 问题描述去掉各条都一样的开头，直接显示原因 */
export const issueText = (message: string) => message.replace(/^模型供应商调用失败[^：]{0,20}：\s*(?=\S)/, "");

export function pct(v: number | null | undefined): string {
  return v == null ? EMPTY : `${v.toFixed(1)}%`;
}

export function seconds(v: number | null | undefined): string {
  if (v == null) return EMPTY;
  if (v < 60) return `${v.toFixed(1)} 秒`;
  const total = Math.round(v);
  const minutes = Math.floor(total / 60);
  if (minutes < 60) return `${minutes} 分 ${total % 60} 秒`;
  return `${Math.floor(minutes / 60)} 小时 ${minutes % 60} 分`;
}

/** 坐标轴用的短写法 */
export function axisSeconds(v: number): string {
  return v < 60 ? `${v} 秒` : `${+(v / 60).toFixed(1)} 分`;
}

export const axisMoney = (v: number) => `$${v.toLocaleString("en-US")}`;

export function ms(v: number | null | undefined): string {
  if (v == null) return EMPTY;
  return v < 1000 ? `${Math.round(v)} 毫秒` : seconds(v / 1000);
}

const localDay = (d: Date) => d.toLocaleDateString("sv-SE");

/** 多久以前。不带时区的按本地时间算（本机库的格式是 YYYY-MM-DD HH:MM） */
export function ago(time: string): string {
  const then = new Date(time.replace(" ", "T"));
  const minutes = Math.floor((Date.now() - then.getTime()) / 60_000);
  if (minutes < 1) return "刚刚";
  if (minutes < 60) return `${minutes} 分钟前`;
  const date = localDay(then);
  if (date === localDay(new Date())) return `${Math.floor(minutes / 60)} 小时前`;
  if (date === localDay(new Date(Date.now() - 86_400_000))) return "昨天";
  return date.slice(0, 4) === localDay(new Date()).slice(0, 4) ? date.slice(5) : date;
}

const STATUS: Record<string, string> = {
  success: "成功",
  completed: "成功",
  failure: "失败",
  failed: "失败",
  cancelled: "已取消",
  running: "运行中",
  interrupted: "已中断",
  uncertain: "结果未知",
};
export const statusText = (s: string) => STATUS[s] ?? s;

const MODE: Record<string, string> = { published: "正式", draft: "草稿", delegated: "委派", general: "通用对话", agent: "智能体" };
export const modeText = (m: string) => MODE[m] ?? m;

const SCENE: Record<string, string> = {
  agent: "智能体",
  agent_draft: "智能体草稿",
  agent_context_compaction: "上下文压缩",
  workflow: "工作流",
  mcp_tool_invoke: "MCP 工具",
  canvas: "画布",
  skill_review: "技能审核",
  knowledge: "知识库",
  desktop: "桌面端",
};
export const sceneText = (s: string | null) => (s ? (SCENE[s] ?? s) : "–");

/** Windows 版只有项目、飞书待办、问答和设置 */
export const WINDOWS = navigator.userAgent.includes("Windows");
/** 系统里看文件的地方 */
export const FOLDER = WINDOWS ? "文件夹" : "访达";

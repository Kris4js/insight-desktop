import { invoke } from "@tauri-apps/api/core";

export type Theme = "auto" | "light" | "dark";
export const loadTheme = () => invoke<Theme>("load_theme");
export const setTheme = (theme: Theme) => invoke<void>("set_theme", { theme });


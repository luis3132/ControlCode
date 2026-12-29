import type { TFunction } from "i18next";

/** Los textos de la barra de menú, por el id que usa `mac/menu.rs`. */
export function menuLabels(t: TFunction): Record<string, string> {
  const own = [
    "about", "services", "hide", "hideOthers", "showAll", "quit",
    "file", "newAgent", "newWindow", "closeTab", "closeWindow",
    "edit", "undo", "redo", "cut", "copy", "paste", "selectAll",
    "view", "leftPanel", "rightPanel", "fullscreen",
    "go", "goToTab", "window", "minimize", "zoom",
    "help", "releases", "repo", "issue",
  ];
  const labels: Record<string, string> = Object.fromEntries(own.map((id) => [id, t(`menu.${id}`)]));
  for (let n = 1; n <= 9; n++) labels[`tab${n}`] = t("menu.tabN", { n });
  return {
    ...labels,
    settings: `${t("settings.title")}…`,
    addFolder: `${t("folders.add")}…`,
    shortcuts: t("settings.shortcuts"),
    nextTab: t("shortcuts.nextTab"),
    prevTab: t("shortcuts.prevTab"),
    "goto:/": t("sidebar.home"),
    "goto:/sessions": t("sidebar.sessions"),
    "goto:/skills": t("sidebar.skills"),
    "goto:/marketplace": t("sidebar.marketplace"),
    "goto:/fleet": t("sidebar.fleet"),
    "goto:/processes": t("sidebar.processes"),
    "goto:/forge": t("sidebar.forge"),
    "goto:/extensions": t("sidebar.extensions"),
  };
}

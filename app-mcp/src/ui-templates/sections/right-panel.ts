import * as BUI from "@thatopen/ui";
import * as OBC from "@thatopen/components";
import * as TEMPLATES from "..";
import { appIcons } from "../../globals";
import { toggleRightColumn } from "../grids/content";
import { refreshDashboard } from "./dashboard";

export interface RightPanelState {
  components: OBC.Components;
}

type TabId = "data" | "charts";

const _win = window as any;
if (!_win.__rightPanelState) {
  _win.__rightPanelState = { activeTab: "data" as TabId };
}
const rpState = _win.__rightPanelState;

export const rightPanelTemplate: BUI.StatefullComponent<RightPanelState> = (
  state,
) => {
  const { components } = state;

  let dataContainer: HTMLElement | null = null;
  let chartsContainer: HTMLElement | null = null;
  let dataTabBtn: HTMLElement | null = null;
  let chartsTabBtn: HTMLElement | null = null;

  function switchTab(tab: TabId) {
    rpState.activeTab = tab;
    if (dataContainer) dataContainer.style.display = tab === "data" ? "" : "none";
    if (chartsContainer) chartsContainer.style.display = tab === "charts" ? "" : "none";
    // When switching to Charts tab, force refresh (charts need visible container to render)
    if (tab === "charts") {
      setTimeout(() => refreshDashboard(), 50);
    }
    if (dataTabBtn) {
      dataTabBtn.style.background = tab === "data" ? "rgba(101,40,215,0.2)" : "transparent";
      dataTabBtn.style.borderBottom = tab === "data" ? "2px solid var(--bim-ui_accent-base, #6528d7)" : "2px solid transparent";
    }
    if (chartsTabBtn) {
      chartsTabBtn.style.background = tab === "charts" ? "rgba(101,40,215,0.2)" : "transparent";
      chartsTabBtn.style.borderBottom = tab === "charts" ? "2px solid var(--bim-ui_accent-base, #6528d7)" : "2px solid transparent";
    }
  }

  const onCreated = (e?: Element) => {
    if (!e) return;
    const root = e as HTMLElement;

    // Tab bar
    const tabBar = document.createElement("div");
    tabBar.style.cssText = `
      display: flex; align-items: center; gap: 0;
      border-bottom: 1px solid rgba(255,255,255,0.08);
      flex-shrink: 0; background: var(--bim-ui_bg-base, #1a1d23);
    `;

    // Data tab
    dataTabBtn = document.createElement("div");
    dataTabBtn.style.cssText = `
      flex: 1; display: flex; align-items: center; justify-content: center;
      gap: 0.3rem; padding: 0.45rem 0.5rem; cursor: pointer;
      font-size: 0.72rem; color: #ccc; user-select: none;
      transition: background 0.15s;
    `;
    dataTabBtn.innerHTML = `<iconify-icon icon="${appIcons.TAB_DATA}" width="14"></iconify-icon> Datos`;
    dataTabBtn.addEventListener("click", () => switchTab("data"));
    tabBar.appendChild(dataTabBtn);

    // Charts tab
    chartsTabBtn = document.createElement("div");
    chartsTabBtn.style.cssText = `
      flex: 1; display: flex; align-items: center; justify-content: center;
      gap: 0.3rem; padding: 0.45rem 0.5rem; cursor: pointer;
      font-size: 0.72rem; color: #ccc; user-select: none;
      transition: background 0.15s;
    `;
    chartsTabBtn.innerHTML = `<iconify-icon icon="${appIcons.DASHBOARD}" width="14"></iconify-icon> Charts`;
    chartsTabBtn.addEventListener("click", () => switchTab("charts"));
    tabBar.appendChild(chartsTabBtn);

    // Close button
    const closeBtn = document.createElement("div");
    closeBtn.style.cssText = `
      padding: 0.45rem 0.6rem; cursor: pointer; color: #666;
      font-size: 0.8rem; flex-shrink: 0;
      transition: color 0.15s;
    `;
    closeBtn.innerHTML = `<iconify-icon icon="${appIcons.CLOSE}" width="14"></iconify-icon>`;
    closeBtn.addEventListener("mouseenter", () => { closeBtn.style.color = "#ef5350"; });
    closeBtn.addEventListener("mouseleave", () => { closeBtn.style.color = "#666"; });
    closeBtn.addEventListener("click", () => toggleRightColumn());
    tabBar.appendChild(closeBtn);

    root.appendChild(tabBar);

    // Content: Data panel (overflow-y for scroll on long property lists)
    dataContainer = document.createElement("div");
    dataContainer.style.cssText = "flex: 1; overflow-y: auto; overflow-x: hidden; min-height: 0; max-height: calc(100vh - 50px);";
    root.appendChild(dataContainer);

    // Render Selection Data panel inside dataContainer
    const dataRendered = BUI.Component.create<BUI.Panel>(() => {
      const noop = () => {};
      return TEMPLATES.elementsDataPanelTemplate({ components }, noop as any);
    });
    dataContainer.appendChild(dataRendered);

    // Content: Charts panel
    chartsContainer = document.createElement("div");
    chartsContainer.style.cssText = "flex: 1; overflow: auto; min-height: 0;";
    root.appendChild(chartsContainer);

    // Render Dashboard panel inside chartsContainer
    const chartsRendered = BUI.Component.create<BUI.Panel>(() => {
      const noop = () => {};
      return TEMPLATES.dashboardPanelTemplate({ components }, noop as any);
    });
    chartsContainer.appendChild(chartsRendered);

    // Apply initial tab state
    switchTab(rpState.activeTab);
  };

  return BUI.html`
    <div ${BUI.ref(onCreated)} style="
      display: flex; flex-direction: column; height: 100%; overflow: hidden;
      background: var(--bim-ui_bg-base, #1a1d23);
      border-radius: 8px; border: 1px solid rgba(255,255,255,0.08);
    "></div>
  `;
};

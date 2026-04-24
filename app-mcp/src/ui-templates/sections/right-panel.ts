import * as BUI from "@thatopen/ui";
import * as OBC from "@thatopen/components";
import * as TEMPLATES from "..";
import { appIcons } from "../../globals";
import { toggleRightColumn } from "../grids/content";
import { refreshDashboard } from "./dashboard";

export interface RightPanelState {
  components: OBC.Components;
}

type TabId = "data" | "charts" | "explorer" | "globe";

const _win = window as any;
if (!_win.__rightPanelState) {
  _win.__rightPanelState = { activeTab: "data" as TabId };
}
const rpState = _win.__rightPanelState;

function makeTabBtn(icon: string, label: string): HTMLElement {
  const btn = document.createElement("div");
  btn.style.cssText = `
    flex: 1; display: flex; align-items: center; justify-content: center;
    gap: 0.25rem; padding: 0.45rem 0.3rem; cursor: pointer;
    font-size: 0.68rem; color: #ccc; user-select: none;
    transition: background 0.15s; border-bottom: 2px solid transparent;
    white-space: nowrap;
  `;
  btn.innerHTML = `<iconify-icon icon="${icon}" width="13"></iconify-icon> ${label}`;
  return btn;
}

export const rightPanelTemplate: BUI.StatefullComponent<RightPanelState> = (
  state,
) => {
  const { components } = state;

  let dataContainer: HTMLElement | null = null;
  let chartsContainer: HTMLElement | null = null;
  let explorerContainer: HTMLElement | null = null;
  let globeContainer: HTMLElement | null = null;

  let dataTabBtn: HTMLElement | null = null;
  let chartsTabBtn: HTMLElement | null = null;
  let explorerTabBtn: HTMLElement | null = null;
  let globeTabBtn: HTMLElement | null = null;

  const allTabs: () => Array<{ btn: HTMLElement | null; id: TabId; container: HTMLElement | null }> = () => [
    { btn: dataTabBtn, id: "data", container: dataContainer },
    { btn: chartsTabBtn, id: "charts", container: chartsContainer },
    { btn: explorerTabBtn, id: "explorer", container: explorerContainer },
    { btn: globeTabBtn, id: "globe", container: globeContainer },
  ];

  function switchTab(tab: TabId) {
    rpState.activeTab = tab;
    for (const { btn, id, container } of allTabs()) {
      if (container) container.style.display = tab === id ? "" : "none";
      if (!btn) continue;
      btn.style.background = tab === id ? "rgba(101,40,215,0.2)" : "transparent";
      btn.style.borderBottom = tab === id ? "2px solid var(--bim-ui_accent-base, #6528d7)" : "2px solid transparent";
    }
    if (tab === "charts") setTimeout(() => refreshDashboard(), 50);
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

    dataTabBtn = makeTabBtn(appIcons.TAB_DATA, "Datos");
    dataTabBtn.addEventListener("click", () => switchTab("data"));
    tabBar.appendChild(dataTabBtn);

    chartsTabBtn = makeTabBtn(appIcons.DASHBOARD, "Charts");
    chartsTabBtn.addEventListener("click", () => switchTab("charts"));
    tabBar.appendChild(chartsTabBtn);

    explorerTabBtn = makeTabBtn("mdi:file-tree-outline", "IFC");
    explorerTabBtn.addEventListener("click", () => switchTab("explorer"));
    tabBar.appendChild(explorerTabBtn);

    globeTabBtn = makeTabBtn(appIcons.GLOBE, "Globo");
    globeTabBtn.addEventListener("click", () => switchTab("globe"));
    tabBar.appendChild(globeTabBtn);

    // Close button
    const closeBtn = document.createElement("div");
    closeBtn.style.cssText = `
      padding: 0.45rem 0.5rem; cursor: pointer; color: #666;
      font-size: 0.8rem; flex-shrink: 0; transition: color 0.15s;
    `;
    closeBtn.innerHTML = `<iconify-icon icon="${appIcons.CLOSE}" width="14"></iconify-icon>`;
    closeBtn.addEventListener("mouseenter", () => { closeBtn.style.color = "#ef5350"; });
    closeBtn.addEventListener("mouseleave", () => { closeBtn.style.color = "#666"; });
    closeBtn.addEventListener("click", () => toggleRightColumn());
    tabBar.appendChild(closeBtn);

    root.appendChild(tabBar);

    const makeContainer = (scroll = true) => {
      const el = document.createElement("div");
      el.style.cssText = `flex: 1; min-height: 0; ${scroll ? "overflow-y: auto; overflow-x: hidden;" : "overflow: auto;"}`;
      root.appendChild(el);
      return el;
    };

    // Data tab
    dataContainer = makeContainer();
    dataContainer.appendChild(BUI.Component.create<BUI.Panel>(() => {
      const noop = () => {};
      return TEMPLATES.elementsDataPanelTemplate({ components }, noop as any);
    }));

    // Charts tab
    chartsContainer = makeContainer(false);
    chartsContainer.appendChild(BUI.Component.create<BUI.Panel>(() => {
      const noop = () => {};
      return TEMPLATES.dashboardPanelTemplate({ components }, noop as any);
    }));

    // Explorer tab
    explorerContainer = makeContainer();
    explorerContainer.appendChild(BUI.Component.create<BUI.Panel>(() => {
      const noop = () => {};
      return TEMPLATES.modelExplorerTemplate({ components }, noop as any);
    }));

    // Globe tab (Cesium)
    globeContainer = makeContainer();
    globeContainer.appendChild(BUI.Component.create<BUI.Panel>(() => {
      const noop = () => {};
      return TEMPLATES.cesiumPanelTemplate({ components }, noop as any);
    }));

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

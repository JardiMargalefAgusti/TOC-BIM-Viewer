/**
 * Left panel — tabbed: Modelos | BC3
 */
import * as BUI from "@thatopen/ui";
import * as OBC from "@thatopen/components";
import * as TEMPLATES from "..";
import { appIcons } from "../../globals";
import { toggleLeftColumn } from "../grids/content";

export interface LeftPanelState {
  components: OBC.Components;
}

type LeftTabId = "models" | "bc3";

const _win = window as any;
if (!_win.__leftPanelState) {
  _win.__leftPanelState = { activeTab: "models" as LeftTabId };
}
const lpState = _win.__leftPanelState;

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

export const leftPanelTemplate: BUI.StatefullComponent<LeftPanelState> = (state) => {
  const { components } = state;

  let modelsContainer: HTMLElement | null = null;
  let bc3Container: HTMLElement | null = null;
  let modelsTabBtn: HTMLElement | null = null;
  let bc3TabBtn: HTMLElement | null = null;

  const allTabs = () => [
    { btn: modelsTabBtn, id: "models" as LeftTabId, container: modelsContainer },
    { btn: bc3TabBtn,    id: "bc3"    as LeftTabId, container: bc3Container    },
  ];

  function switchTab(tab: LeftTabId) {
    lpState.activeTab = tab;
    for (const { btn, id, container } of allTabs()) {
      if (container) container.style.display = tab === id ? "" : "none";
      if (!btn) continue;
      btn.style.background    = tab === id ? "rgba(101,40,215,0.2)" : "transparent";
      btn.style.borderBottom  = tab === id ? "2px solid var(--bim-ui_accent-base, #6528d7)" : "2px solid transparent";
    }
  }

  const onCreated = (e?: Element) => {
    if (!e) return;
    const root = e as HTMLElement;

    // ── Tab bar ──────────────────────────────────────────────────────────────
    const tabBar = document.createElement("div");
    tabBar.style.cssText = `
      display: flex; align-items: center; gap: 0;
      border-bottom: 1px solid rgba(255,255,255,0.08);
      flex-shrink: 0; background: var(--bim-ui_bg-base, #1a1d23);
    `;

    modelsTabBtn = makeTabBtn(appIcons.MODEL, "Modelos");
    modelsTabBtn.addEventListener("click", () => switchTab("models"));
    tabBar.appendChild(modelsTabBtn);

    bc3TabBtn = makeTabBtn(appIcons.BC3, "BC3");
    bc3TabBtn.addEventListener("click", () => switchTab("bc3"));
    tabBar.appendChild(bc3TabBtn);

    // Close button
    const closeBtn = document.createElement("div");
    closeBtn.style.cssText = `
      padding: 0.45rem 0.5rem; cursor: pointer; color: #666;
      font-size: 0.8rem; flex-shrink: 0; transition: color 0.15s;
    `;
    closeBtn.innerHTML = `<iconify-icon icon="${appIcons.CLOSE}" width="14"></iconify-icon>`;
    closeBtn.addEventListener("mouseenter", () => { closeBtn.style.color = "#ef5350"; });
    closeBtn.addEventListener("mouseleave", () => { closeBtn.style.color = "#666"; });
    closeBtn.addEventListener("click", () => toggleLeftColumn());
    tabBar.appendChild(closeBtn);

    root.appendChild(tabBar);

    // ── Tab containers ────────────────────────────────────────────────────────
    const makeContainer = () => {
      const el = document.createElement("div");
      el.style.cssText = "flex: 1; min-height: 0; overflow-y: auto; overflow-x: hidden; display: flex; flex-direction: column;";
      root.appendChild(el);
      return el;
    };

    modelsContainer = makeContainer();
    modelsContainer.appendChild(BUI.Component.create<BUI.Panel>(() => {
      const noop = () => {};
      return TEMPLATES.modelsPanelTemplate({ components }, noop as any);
    }));

    bc3Container = makeContainer();
    bc3Container.appendChild(BUI.Component.create<BUI.Panel>(() => {
      const noop = () => {};
      return TEMPLATES.bc3PanelTemplate({ components }, noop as any);
    }));

    switchTab(lpState.activeTab);
  };

  return BUI.html`
    <div ${BUI.ref(onCreated)} style="
      display: flex; flex-direction: column; height: 100%; overflow: hidden;
      background: var(--bim-ui_bg-base, #1a1d23);
      border-radius: 8px; border: 1px solid rgba(255,255,255,0.08);
    "></div>
  `;
};

import * as OBC from "@thatopen/components";
import * as BUI from "@thatopen/ui";
import * as TEMPLATES from "..";
import {
  CONTENT_GRID_GAP,
  CONTENT_GRID_ID,
  SMALL_COLUMN_WIDTH,
} from "../../globals";
import { createSplitter, getPanelWidths } from "../utils/splitter";

type Viewer = "viewer";
type LeftPanel = { name: "leftPanel"; state: TEMPLATES.LeftPanelState };
type ElementData = { name: "elementData"; state: TEMPLATES.RightPanelState };

export type ContentGridElements = [Viewer, LeftPanel, ElementData];
export type ContentGridLayouts = ["Viewer"];

export interface ContentGridState {
  components: OBC.Components;
  id: string;
  viewportTemplate: BUI.StatelessComponent;
}

// Panel visibility state
let leftColumnVisible = true;
let rightColumnVisible = true;

// Splitter DOM elements
let leftSplitterEl: HTMLElement | null = null;
let rightSplitterEl: HTMLElement | null = null;

export const contentGridTemplate: BUI.StatefullComponent<ContentGridState> = (
  state,
) => {
  const { components } = state;

  const onCreated = (e?: Element) => {
    if (!e) return;
    const grid = e as BUI.Grid<ContentGridLayouts, ContentGridElements>;

    grid.elements = {
      leftPanel: {
        template: TEMPLATES.leftPanelTemplate,
        initialState: { components },
      },
      elementData: {
        template: TEMPLATES.rightPanelTemplate,
        initialState: { components },
      },
      viewer: state.viewportTemplate,
    };

    grid.layouts = {
      Viewer: { template: buildBuiTemplate() },
    };

    requestAnimationFrame(() => {
      requestAnimationFrame(() => {
        applyColumnWidths(grid);
        insertSplitters(grid);
      });
    });
  };

  return BUI.html`
    <bim-grid id=${state.id} style="padding: ${CONTENT_GRID_GAP}; row-gap: ${CONTENT_GRID_GAP}; column-gap: 0" ${BUI.ref(onCreated)}></bim-grid>
  `;
};

function buildBuiTemplate(): string {
  if (leftColumnVisible && rightColumnVisible) {
    return `
      "leftPanel viewer elementData" 1fr
      /${SMALL_COLUMN_WIDTH} 1fr ${SMALL_COLUMN_WIDTH}
    `;
  } else if (leftColumnVisible && !rightColumnVisible) {
    return `
      "leftPanel viewer viewer" 1fr
      /${SMALL_COLUMN_WIDTH} 1fr 0px
    `;
  } else if (!leftColumnVisible && rightColumnVisible) {
    return `
      "viewer viewer elementData" 1fr
      /0px 1fr ${SMALL_COLUMN_WIDTH}
    `;
  } else {
    return `
      "viewer viewer viewer" 1fr
      /0px 1fr 0px
    `;
  }
}

// Observer to re-apply column widths after BUI Grid overwrites them
let columnObserver: MutationObserver | null = null;
let suppressObserver = false;

function applyColumnWidths(grid: HTMLElement): void {
  const widths = getPanelWidths();
  const lw = leftColumnVisible ? `${widths.left}px` : "0px";
  const rw = rightColumnVisible ? `${widths.right}px` : "0px";
  const desired = `${lw} 1fr ${rw}`;

  suppressObserver = true;
  grid.style.gridTemplateColumns = desired;
  suppressObserver = false;

  if (!columnObserver) {
    columnObserver = new MutationObserver((mutations) => {
      if (suppressObserver) return;
      for (const m of mutations) {
        if (m.attributeName === "style") {
          const current = grid.style.gridTemplateColumns;
          if (current && !current.includes("1fr")) {
            suppressObserver = true;
            const w = getPanelWidths();
            const l = leftColumnVisible ? `${w.left}px` : "0px";
            const r = rightColumnVisible ? `${w.right}px` : "0px";
            grid.style.gridTemplateColumns = `${l} 1fr ${r}`;
            suppressObserver = false;
          }
        }
      }
    });
    columnObserver.observe(grid, { attributes: true, attributeFilter: ["style"] });
  }
}

function insertSplitters(grid: HTMLElement): void {
  grid.querySelectorAll(".panel-splitter").forEach(el => el.remove());
  leftSplitterEl = null;
  rightSplitterEl = null;

  grid.style.position = "relative";

  if (leftColumnVisible) {
    leftSplitterEl = createSplitter("left", (width) => {
      grid.style.gridTemplateColumns = `${width}px 1fr ${rightColumnVisible ? getPanelWidths().right + "px" : "0px"}`;
      leftSplitterEl!.style.left = `${width}px`;
      triggerViewportResize();
    });
    leftSplitterEl.style.cssText += `
      position: absolute; top: 0; bottom: 0;
      left: ${getPanelWidths().left}px;
    `;
    grid.appendChild(leftSplitterEl);
  }

  if (rightColumnVisible) {
    rightSplitterEl = createSplitter("right", (width) => {
      grid.style.gridTemplateColumns = `${leftColumnVisible ? getPanelWidths().left + "px" : "0px"} 1fr ${width}px`;
      rightSplitterEl!.style.right = `${width}px`;
      triggerViewportResize();
    });
    rightSplitterEl.style.cssText += `
      position: absolute; top: 0; bottom: 0;
      right: ${getPanelWidths().right}px;
    `;
    grid.appendChild(rightSplitterEl);
  }
}

function triggerViewportResize(): void {
  requestAnimationFrame(() => {
    const viewport = document.querySelector("bim-viewport");
    if (viewport) viewport.dispatchEvent(new Event("resize"));
  });
}

export const getContentGrid = () => {
  return document.getElementById(CONTENT_GRID_ID) as BUI.Grid<
    ContentGridLayouts,
    ContentGridElements
  > | null;
};

export function toggleLeftColumn(): boolean {
  leftColumnVisible = !leftColumnVisible;
  const grid = getContentGrid();
  if (!grid) return leftColumnVisible;

  const children = Array.from(grid.children) as HTMLElement[];
  for (const child of children) {
    const area = child.style.gridArea || getComputedStyle(child).gridArea;
    if (area === "leftPanel") {
      child.style.display = leftColumnVisible ? "" : "none";
    }
  }

  (grid as any).layouts = { Viewer: { template: buildBuiTemplate() } };
  (grid as any).layout = "Viewer";

  requestAnimationFrame(() => {
    applyColumnWidths(grid);
    insertSplitters(grid);
    triggerViewportResize();
  });

  return leftColumnVisible;
}

export function toggleRightColumn(): boolean {
  rightColumnVisible = !rightColumnVisible;
  const grid = getContentGrid();
  if (!grid) return rightColumnVisible;

  const children = Array.from(grid.children) as HTMLElement[];
  for (const child of children) {
    const area = child.style.gridArea || getComputedStyle(child).gridArea;
    if (area === "elementData") {
      child.style.display = rightColumnVisible ? "" : "none";
    }
  }

  (grid as any).layouts = { Viewer: { template: buildBuiTemplate() } };
  (grid as any).layout = "Viewer";

  requestAnimationFrame(() => {
    applyColumnWidths(grid);
    insertSplitters(grid);
    triggerViewportResize();
  });

  return rightColumnVisible;
}

export function isLeftColumnVisible(): boolean {
  return leftColumnVisible;
}

export function isRightColumnVisible(): boolean {
  return rightColumnVisible;
}

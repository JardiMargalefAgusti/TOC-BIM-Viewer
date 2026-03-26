import * as BUI from "@thatopen/ui";
import * as OBC from "@thatopen/components";
import * as OBF from "@thatopen/components-front";
import { appIcons } from "../../globals";
import { parseBC3, decodeBC3Buffer, type BC3Tree, type BC3Concept, type BC3MeasurementLine } from "../../bc3";
import { bindingStore } from "../../bc3/binding-store";
import { resolveGuidsForAllModels } from "../../dashboard/guid-resolver";

export interface BC3PanelState {
  components: OBC.Components;
}

// Use window-level shared state so HMR / dynamic imports share the same refs
const _win = window as any;
if (!_win.__bc3State) {
  _win.__bc3State = {
    tree: null as BC3Tree | null,
    selectedId: null as string | null,
    tableContainer: null as HTMLElement | null,
    statsEl: null as HTMLElement | null,
    components: null as OBC.Components | null,
  };
}
const bc3State = _win.__bc3State;

export function getBC3Tree(): BC3Tree | null {
  return bc3State.tree;
}

export function setBC3Tree(tree: BC3Tree): void {
  bc3State.tree = tree;
  if (bc3State.tableContainer && bc3State.components) {
    renderBC3Table(bc3State.tableContainer, tree, bc3State.components);
    updateStats();
  }
  // Notify dashboard that BC3 tree changed
  window.dispatchEvent(new CustomEvent("bc3-tree-changed"));
}

export function getSelectedMeasurementId(): string | null {
  return bc3State.selectedId;
}

function updateStats() {
  if (!bc3State.statsEl) return;
  if (!bc3State.tree) {
    bc3State.statsEl.textContent = "Sin datos";
    return;
  }
  const bindings = bindingStore.size;
  bc3State.statsEl.textContent = `${bc3State.tree.totalConcepts} conceptos · ${bc3State.tree.totalMeasurements} mediciones${bindings > 0 ? ` · ${bindings} vinculos` : ""}`;
}

export const bc3PanelTemplate: BUI.StatefullComponent<BC3PanelState> = (
  state,
) => {
  const { components } = state;
  bc3State.components = components;

  const onImportBC3 = async ({ target }: { target: BUI.Button }) => {
    const input = document.createElement("input");
    input.type = "file";
    input.multiple = false;
    input.accept = ".bc3,.BC3";

    input.addEventListener("change", async () => {
      const file = input.files?.[0];
      if (!file) return;
      target.loading = true;

      try {
        const buffer = await file.arrayBuffer();
        const text = decodeBC3Buffer(buffer);
        bc3State.tree = parseBC3(text);

        if (bc3State.tableContainer) {
          renderBC3Table(bc3State.tableContainer, bc3State.tree, components);
          updateStats();
        }
      } catch (error) {
        console.error("Error importing BC3:", error);
      } finally {
        target.loading = false;
        BUI.ContextMenu.removeMenus();
      }
    });

    input.addEventListener("cancel", () => (target.loading = false));
    input.click();
  };

  const onBindSelection = () => {
    if (!bc3State.selectedId || !bc3State.tree) return;

    const highlighter = components.get(OBF.Highlighter);
    const selection = highlighter.selection.select;

    if (!selection || Object.keys(selection).length === 0) return;

    const elementIds: { [modelId: string]: number[] } = {};
    for (const [modelId, idsSet] of Object.entries(selection)) {
      elementIds[modelId] = Array.from(idsSet);
    }

    const parts = bc3State.selectedId.split(":");
    const conceptCode = parts[0];
    const concept = bc3State.tree.concepts.get(conceptCode);
    const measurementIndex = parseInt(parts[1]) || 0;
    const measurement = concept?.measurements[measurementIndex];

    bindingStore.bind(
      bc3State.selectedId,
      conceptCode,
      measurement?.comment || concept?.summary || "",
      elementIds,
    );

    if (bc3State.tableContainer && bc3State.tree) {
      renderBC3Table(bc3State.tableContainer, bc3State.tree, components);
      updateStats();
    }
  };

  const onUnbindSelection = () => {
    if (!bc3State.selectedId) return;
    bindingStore.unbind(bc3State.selectedId);
    bc3State.selectedId = null;

    if (bc3State.tableContainer && bc3State.tree) {
      renderBC3Table(bc3State.tableContainer, bc3State.tree, components);
      updateStats();
    }
  };

  const onContainerCreated = (e?: Element) => {
    if (!e) return;
    bc3State.tableContainer = e as HTMLElement;
    if (bc3State.tree) {
      renderBC3Table(bc3State.tableContainer, bc3State.tree, components);
    }
  };

  const onStatsCreated = (e?: Element) => {
    if (!e) return;
    bc3State.statsEl = e as HTMLElement;
    updateStats();
  };

  const onSearch = (e: Event) => {
    const input = e.target as BUI.TextInput;
    const query = input.value.toLowerCase();
    if (!bc3State.tableContainer) return;

    const rows = bc3State.tableContainer.querySelectorAll("[data-search-text]");
    rows.forEach((row: Element) => {
      const text = (row as HTMLElement).dataset.searchText || "";
      (row as HTMLElement).style.display = text.includes(query) ? "" : "none";
    });
  };

  return BUI.html`
    <div style="display: flex; flex-direction: column; height: 100%; overflow: hidden; background: var(--bim-ui_bg-base, #1a1d23); border-radius: 8px; border: 1px solid rgba(255,255,255,0.08);">
      <div style="display: flex; align-items: center; gap: 0.375rem; padding: 0.5rem 0.65rem; border-bottom: 1px solid rgba(255,255,255,0.06); flex-shrink: 0;">
        <bim-label style="color: var(--bim-ui_accent-base, #6528d7); font-weight: 600; font-size: 0.85rem;" icon=${appIcons.BC3}>BC3 Presupuesto</bim-label>
        <span style="flex:1;"></span>
        <bim-button style="flex: 0;" icon=${appIcons.ADD} tooltip-title="Importar BC3" tooltip-text="Cargar archivo BC3 (FIEBDC)" @click=${onImportBC3}></bim-button>
      </div>
      <div style="display: flex; gap: 0.375rem; padding: 0.35rem 0.65rem; flex-shrink: 0;">
        <bim-text-input @input=${onSearch} vertical placeholder="Buscar..." debounce="200" style="flex: 1;"></bim-text-input>
        <bim-button style="flex: 0;" icon=${appIcons.LINK} tooltip-title="Vincular" tooltip-text="Vincula medicion BC3 a elementos IFC" @click=${onBindSelection}></bim-button>
        <bim-button style="flex: 0;" icon=${appIcons.UNLINK} tooltip-title="Desvincular" @click=${onUnbindSelection}></bim-button>
      </div>
      <div ${BUI.ref(onStatsCreated)} style="font-size: 0.68rem; color: #666; padding: 0 0.65rem 0.2rem; flex-shrink: 0;"></div>
      <div ${BUI.ref(onContainerCreated)} style="overflow-y: auto; flex: 1; min-height: 0;"></div>
    </div>
  `;
};

// ---- Rendering ----

function renderBC3Table(
  container: HTMLElement,
  tree: BC3Tree,
  components: OBC.Components,
): void {
  container.innerHTML = "";

  if (!tree.root) {
    container.innerHTML = `<p style="color: #666; padding: 0.5rem; text-align: center; font-size: 0.75rem;">Importa un archivo BC3 para ver el presupuesto</p>`;
    return;
  }

  renderConceptNode(container, tree.root, tree, components, 0);
}

function renderConceptNode(
  container: HTMLElement,
  concept: BC3Concept,
  tree: BC3Tree,
  components: OBC.Components,
  depth: number,
): void {
  const hasChildren = concept.children.length > 0;
  const hasMeasurements = concept.measurements.length > 0;
  const isExpandable = hasChildren || hasMeasurements;

  // -- Concept Row --
  const row = document.createElement("div");
  row.dataset.searchText = `${concept.code} ${concept.summary} ${concept.unit}`.toLowerCase();

  const indent = depth * 0.75;
  const typeColors: Record<string, string> = {
    root: "#b39ddb",
    chapter: "#4fc3f7",
    item: "#81c784",
    basic: "#ffb74d",
  };
  const bgColors: Record<string, string> = {
    root: "rgba(179,157,219,0.08)",
    chapter: "rgba(79,195,247,0.06)",
    item: "transparent",
    basic: "transparent",
  };

  const typeColor = typeColors[concept.type] || "#aaa";

  row.style.cssText = `
    padding: 0.3rem 0.5rem 0.3rem ${indent + 0.5}rem;
    border-bottom: 1px solid rgba(255,255,255,0.04);
    cursor: ${isExpandable ? "pointer" : "default"};
    display: flex;
    align-items: center;
    gap: 0.4rem;
    font-size: 0.78rem;
    background: ${bgColors[concept.type]};
    user-select: none;
  `;

  row.addEventListener("mouseenter", () => { row.style.background = "rgba(255,255,255,0.06)"; });
  row.addEventListener("mouseleave", () => { row.style.background = bgColors[concept.type]; });

  // Expand icon
  const expandIcon = document.createElement("span");
  expandIcon.style.cssText = "width: 0.9rem; text-align: center; color: #555; font-size: 0.65rem; flex-shrink: 0; font-family: monospace;";
  expandIcon.textContent = isExpandable ? "▶" : "";
  row.appendChild(expandIcon);

  // Code badge
  const codeBadge = document.createElement("span");
  codeBadge.style.cssText = `
    color: ${typeColor}; font-weight: 600; font-size: 0.72rem;
    min-width: 3rem; flex-shrink: 0;
    font-family: 'Consolas', 'Monaco', monospace;
  `;
  codeBadge.textContent = concept.code;
  row.appendChild(codeBadge);

  // Summary
  const summarySpan = document.createElement("span");
  summarySpan.style.cssText = "flex: 1; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: #ddd;";
  summarySpan.textContent = concept.summary;
  summarySpan.title = concept.summary;
  row.appendChild(summarySpan);

  // Unit
  if (concept.unit) {
    const unitBadge = document.createElement("span");
    unitBadge.style.cssText = `
      color: #888; font-size: 0.68rem; padding: 0.05rem 0.3rem;
      border: 1px solid rgba(255,255,255,0.08); border-radius: 3px;
      flex-shrink: 0; font-family: monospace;
    `;
    unitBadge.textContent = concept.unit;
    row.appendChild(unitBadge);
  }

  // Measurement total (inline on the concept row)
  if (hasMeasurements) {
    const totalPartial = concept.measurements.reduce((sum, m) => sum + m.partial, 0);
    const unitStr = concept.unit ? ` ${concept.unit}` : "";
    const totalSpan = document.createElement("span");
    totalSpan.style.cssText = `
      color: #81c784; font-weight: 600; font-family: monospace;
      font-size: 0.72rem; flex-shrink: 0;
      padding: 0.05rem 0.4rem; border-radius: 3px;
      background: rgba(76,175,80,0.1); border: 1px solid rgba(76,175,80,0.2);
    `;
    totalSpan.textContent = `${totalPartial.toLocaleString("es-ES", { minimumFractionDigits: 3, maximumFractionDigits: 3 })}${unitStr}`;
    totalSpan.title = `${concept.measurements.length} línea${concept.measurements.length !== 1 ? "s" : ""} de medición`;
    row.appendChild(totalSpan);
  }

  // Price
  if (concept.price > 0) {
    const priceSpan = document.createElement("span");
    priceSpan.style.cssText = `
      color: #aaa; min-width: 4.5rem; text-align: right;
      font-family: monospace; font-size: 0.72rem; flex-shrink: 0;
    `;
    priceSpan.textContent = concept.price.toLocaleString("es-ES", { minimumFractionDigits: 2, maximumFractionDigits: 2 }) + " €";
    row.appendChild(priceSpan);
  }

  container.appendChild(row);

  // Children container
  const childrenContainer = document.createElement("div");
  childrenContainer.style.display = "none";
  container.appendChild(childrenContainer);

  if (isExpandable) {
    let expanded = depth < 1;
    if (expanded) {
      childrenContainer.style.display = "";
      expandIcon.textContent = "▼";
    }

    row.addEventListener("click", async () => {
      expanded = !expanded;
      childrenContainer.style.display = expanded ? "" : "none";
      expandIcon.textContent = expanded ? "▼" : "▶";

      // If concept has measurements with GUIDs → highlight + isolate + focus all elements
      if (hasMeasurements && concept.measurements.some(m => m.ifcGuids.length > 0)) {
        const allGuids = concept.measurements.flatMap(m => m.ifcGuids);
        const uniqueGuids = [...new Set(allGuids)];
        if (uniqueGuids.length > 0) {
          const modelIdMap = await resolveGuidsForAllModels(components, uniqueGuids);
          if (Object.keys(modelIdMap).length > 0) {
            const highlighter = components.get(OBF.Highlighter);
            await highlighter.highlightByID("select", modelIdMap);
            const hider = components.get(OBC.Hider);
            await hider.set(false);
            await hider.set(true, modelIdMap);
            const worlds = components.get(OBC.Worlds);
            const world = worlds.list.values().next().value;
            if (world?.camera instanceof OBC.SimpleCamera) {
              await world.camera.fitToItems(modelIdMap);
            }
          }
        }
      }
    });

    // Render child concepts
    for (const childRef of concept.children) {
      const childConcept = tree.concepts.get(childRef.code);
      if (childConcept) {
        renderConceptNode(childrenContainer, childConcept, tree, components, depth + 1);
      }
    }

    // Render measurement lines (no separate summary row — total is inline on concept row)
    if (hasMeasurements) {
      for (const measurement of concept.measurements) {
        renderMeasurementLine(childrenContainer, measurement, components, depth + 1);
      }
    }
  }
}

function renderMeasurementLine(
  container: HTMLElement,
  measurement: BC3MeasurementLine,
  components: OBC.Components,
  depth: number,
): void {
  const isBound = bindingStore.isBound(measurement.id);
  const indent = depth * 0.75;
  const isSelected = bc3State.selectedId === measurement.id;

  const row = document.createElement("div");
  row.dataset.searchText = `${measurement.comment} ${measurement.id}`.toLowerCase();
  row.dataset.measurementId = measurement.id;

  row.style.cssText = `
    padding: 0.2rem 0.5rem 0.2rem ${indent + 0.5}rem;
    border-bottom: 1px solid rgba(255,255,255,0.02);
    display: flex;
    align-items: center;
    gap: 0.4rem;
    font-size: 0.72rem;
    cursor: pointer;
    background: ${isSelected ? "rgba(76,175,80,0.15)" : "transparent"};
    border-left: 2px solid ${isSelected ? "#4caf50" : isBound ? "#2196f3" : "transparent"};
    user-select: none;
  `;

  row.addEventListener("mouseenter", () => {
    if (!isSelected) row.style.background = "rgba(255,255,255,0.04)";
  });
  row.addEventListener("mouseleave", () => {
    if (!isSelected) row.style.background = "transparent";
  });

  // Click to select + auto-highlight IFC elements via GUIDs
  row.addEventListener("click", async (e) => {
    e.stopPropagation();

    // Deselect all measurement rows
    const allMeasRows = document.querySelectorAll("[data-measurement-id]");
    allMeasRows.forEach((el: Element) => {
      const htmlEl = el as HTMLElement;
      htmlEl.style.background = "transparent";
      htmlEl.style.borderLeft = `2px solid ${bindingStore.isBound(htmlEl.dataset.measurementId || "") ? "#2196f3" : "transparent"}`;
    });

    bc3State.selectedId = measurement.id;
    row.style.background = "rgba(76,175,80,0.15)";
    row.style.borderLeft = "2px solid #4caf50";

    // Notify dashboard of selection change
    window.dispatchEvent(new CustomEvent("bc3-selection-changed", {
      detail: { measurementId: measurement.id, conceptCode: measurement.conceptCode },
    }));

    // Auto-highlight: resolve IFC GUIDs from BC3 measurement comment to model elements
    const highlighter = components.get(OBF.Highlighter);

    let modelIdMap: { [modelId: string]: Set<number> } = {};

    if (measurement.ifcGuids && measurement.ifcGuids.length > 0) {
      // Resolve GUIDs across all models (IFC + .frags via cached guid-resolver)
      modelIdMap = await resolveGuidsForAllModels(components, measurement.ifcGuids);
    } else if (isBound) {
      // Fallback: use manual binding if no GUIDs in comment
      const binding = bindingStore.getBinding(measurement.id);
      if (binding) {
        for (const [modelId, ids] of Object.entries(binding.elementIds)) {
          modelIdMap[modelId] = new Set(ids);
        }
      }
    }

    if (Object.keys(modelIdMap).length > 0) {
      // Highlight + Isolate + Focus
      await highlighter.highlightByID("select", modelIdMap);
      const hider = components.get(OBC.Hider);
      await hider.set(false);
      await hider.set(true, modelIdMap);
      const worlds = components.get(OBC.Worlds);
      const world = worlds.list.values().next().value;
      if (world?.camera instanceof OBC.SimpleCamera) {
        await world.camera.fitToItems(modelIdMap);
      }
    }
  });

  // Binding/GUID indicator
  const hasGuids = measurement.ifcGuids && measurement.ifcGuids.length > 0;
  const bindDot = document.createElement("span");
  bindDot.style.cssText = `
    width: 0.5rem; height: 0.5rem; border-radius: 50%; flex-shrink: 0;
    background: ${isBound ? "#2196f3" : hasGuids ? "#4caf50" : "rgba(255,255,255,0.08)"};
  `;
  bindDot.title = isBound
    ? "Vinculado manualmente"
    : hasGuids
      ? `${measurement.ifcGuids.length} elemento(s) IFC enlazado(s) - click para seleccionar`
      : "Sin vinculo IFC";
  row.appendChild(bindDot);

  // Comment
  const commentSpan = document.createElement("span");
  commentSpan.style.cssText = "flex: 1; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: #bbb;";
  commentSpan.textContent = measurement.comment || `Linea ${measurement.position}`;
  commentSpan.title = measurement.comment;
  row.appendChild(commentSpan);

  // Quantity
  if (measurement.units !== 0) {
    const qtySpan = document.createElement("span");
    qtySpan.style.cssText = "color: #888; font-family: monospace; font-size: 0.68rem; flex-shrink: 0;";
    qtySpan.textContent = measurement.units.toFixed(3);
    row.appendChild(qtySpan);
  }

  // Partial result
  const partialSpan = document.createElement("span");
  partialSpan.style.cssText = `
    color: #ffb74d; min-width: 4rem; text-align: right;
    font-weight: 600; font-family: monospace; font-size: 0.72rem; flex-shrink: 0;
  `;
  partialSpan.textContent = measurement.partial.toFixed(3);
  row.appendChild(partialSpan);

  container.appendChild(row);
}

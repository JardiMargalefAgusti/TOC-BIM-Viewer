import * as BUI from "@thatopen/ui";
import * as OBC from "@thatopen/components";
import * as OBF from "@thatopen/components-front";
import { appIcons } from "../../globals";
import { parseBC3, decodeBC3Buffer, type BC3Tree, type BC3Concept, type BC3MeasurementLine } from "../../bc3";
import { bindingStore } from "../../bc3/binding-store";
import { resolveAllStrategies } from "../../dashboard/guid-resolver";
import { Bc3Manager } from "../../bim-components/Bc3Manager";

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

// Edit mode toggle — module-level so it persists across re-renders
let editModeActive = false;

// Expansion state — persists across re-renders so the tree doesn't collapse
// after addMeasurement / bind / any other action that triggers renderBC3Table
if (!_win.__bc3ExpandedCodes) _win.__bc3ExpandedCodes = new Set<string>();
const expandedCodes: Set<string> = _win.__bc3ExpandedCodes;

export function getBC3Tree(): BC3Tree | null {
  return bc3State.tree;
}

export function setBC3Tree(tree: BC3Tree): void {
  bc3State.tree = tree;
  expandedCodes.clear(); // reset expansion for new tree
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

// ---------------------------------------------------------------------------
// extractValue — unwrap IFC attribute wrapper objects
// ---------------------------------------------------------------------------

function extractValue(attr: any): any {
  if (attr === null || attr === undefined) return null;
  if (typeof attr === "object" && "value" in attr) return attr.value;
  return attr;
}

// ---------------------------------------------------------------------------
// addMeasurementWithAutoBind — captures current IFC selection, extracts
// quantity via 3 strategies, creates measurement + binding in one step
// ---------------------------------------------------------------------------

async function addMeasurementWithAutoBind(
  conceptCode: string,
  components: OBC.Components,
): Promise<void> {
  const bc3Manager = getBc3Manager(components);
  if (!bc3Manager?.tree) return;
  const concept = bc3Manager.tree.concepts.get(conceptCode);
  if (!concept) return;

  const highlighter = components.get(OBF.Highlighter);
  const selection = highlighter.selection.select;
  const hasSelection =
    selection &&
    Object.values(selection).some((s) => (s as Set<number>).size > 0);

  if (!hasSelection) {
    // No selection: add a single blank measurement
    bc3Manager.addMeasurement(conceptCode);
    return;
  }

  const fragments = components.get(OBC.FragmentsManager);
  const unit = (concept.unit || "").toLowerCase().trim();

  // Build localId→guid reverse map from all models (same source the GUID resolver uses)
  const localIdToGuid = new Map<number, string>();
  for (const [, group] of fragments.list) {
    const guidMap = (group as any).globalToLocalIDs as Map<string, number> | undefined;
    if (!guidMap) continue;
    for (const [guid, lid] of guidMap) {
      localIdToGuid.set(lid, guid);
    }
  }

  // Flatten selection into individual (modelId, localId) pairs
  const elements: { modelId: string; localId: number }[] = [];
  for (const [modelId, idsSet] of Object.entries(selection)) {
    if (idsSet && (idsSet as Set<number>).size > 0) {
      for (const localId of idsSet as Set<number>) {
        elements.push({ modelId, localId });
      }
    }
  }

  // Process each element → one measurement line per element
  type ElemResult = { comment: string; units: number; modelId: string; localId: number };
  const collected: ElemResult[] = [];

  for (const { modelId, localId } of elements) {
    const model = fragments.list.get(modelId);
    if (!model) continue;

    try {
      // attributesDefault: false + explicit attributes list (same pattern as MCP component)
      // GlobalId MUST be in the explicit list to be returned reliably.
      const [data] = await (model as any).getItemsData([localId], {
        attributesDefault: false,
        attributes: ["Name", "GlobalId", "ObjectType", "Tag", "NominalValue"],
        relations: { IsDefinedBy: { attributes: true, relations: true } },
      });
      if (!data) continue;

      const name = extractValue(data.Name) || data.type || "Element";
      const objectType = extractValue(data.ObjectType);
      const tag = extractValue(data.Tag);

      // GlobalId is stored as data._guid (not data.GlobalId) in ThatOpen components
      const globalId = extractValue(data._guid) ?? extractValue(data.GlobalId) ?? localIdToGuid.get(localId) ?? null;

      // FIEBDC comment format:
      // "Nivel 1: MB_Capa_Rodadura:MB_Capa_Rodadura:73 IFCBUILDINGELEMENTPROXY #276tNuG5mlAm00000005Ql"
      const tagStr = tag != null ? String(tag) : String(localId);
      const nameParts: string[] = [name];
      if (objectType && objectType !== name) nameParts.push(objectType);
      nameParts.push(tagStr);
      const classStr = data.type && typeof data.type === "string" ? ` ${data.type}` : " IFCBUILDINGELEMENTPROXY";
      const guidInline = globalId ? ` #${globalId}` : "";
      const comment = nameParts.join(":") + classStr + guidInline;

      // Build property map from IsDefinedBy PSets
      const propMap: Record<string, Record<string, any>> = {};
      if (data.IsDefinedBy && Array.isArray(data.IsDefinedBy)) {
        for (const pset of data.IsDefinedBy) {
          const psetName = extractValue(pset.Name);
          if (!psetName) continue;
          propMap[psetName] = {};
          const props = pset.HasProperties || pset.Quantities || [];
          if (Array.isArray(props)) {
            for (const p of props) {
              const n = extractValue(p.Name);
              const v = extractValue(p.NominalValue);
              if (n != null && v != null) propMap[psetName][n] = v;
            }
          }
        }
      }

      let quantityValue = 0;

      // Strategy 1: PartXX_Codigo matches concept code → use PartXX_Medicion
      outer1: for (const [, props] of Object.entries(propMap)) {
        const partPrefixes = new Set<string>();
        for (const propName of Object.keys(props)) {
          const match = propName.match(/^(Part\d+)_/i);
          if (match) partPrefixes.add(match[1]);
        }
        for (const prefix of partPrefixes) {
          const codigo = props[`${prefix}_Codigo`];
          const medicion = props[`${prefix}_Medicion`];
          if (codigo && medicion) {
            const codigoStr = String(codigo).trim();
            if (
              conceptCode === codigoStr ||
              conceptCode.endsWith(`.${codigoStr}`) ||
              conceptCode.endsWith(codigoStr)
            ) {
              const v = parseFloat(String(medicion).replace(",", "."));
              if (!isNaN(v) && v > 0) { quantityValue = v; break outer1; }
            }
          }
        }
      }

      // Strategy 2: First PartXX_Medicion found
      if (quantityValue === 0) {
        outer2: for (const [, props] of Object.entries(propMap)) {
          for (const [propName, propValue] of Object.entries(props)) {
            if (/^Part\d+_Medicion$/i.test(propName)) {
              const v = parseFloat(String(propValue).replace(",", "."));
              if (!isNaN(v) && v > 0) { quantityValue = v; break outer2; }
            }
          }
        }
      }

      // Strategy 3: Unit-based keyword search in standard IFC property names
      if (quantityValue === 0) {
        const areaKeys = ["area", "superficie", "grossarea", "netarea"];
        const volKeys = ["volume", "volumen", "grossvolume", "netvolume"];
        const lenKeys = ["length", "longitud", "perimeter", "perímetro"];
        const weightKeys = ["weight", "mass", "peso"];
        let targetKeys = areaKeys;
        if (unit === "m3" || unit === "m³") targetKeys = volKeys;
        else if (unit === "m" || unit === "ml") targetKeys = lenKeys;
        else if (unit === "kg" || unit === "t") targetKeys = weightKeys;

        for (const [, props] of Object.entries(propMap)) {
          for (const [propName, propValue] of Object.entries(props)) {
            if (targetKeys.some((k) => propName.toLowerCase().includes(k))) {
              const v = parseFloat(String(propValue).replace(",", "."));
              if (!isNaN(v) && v > 0) quantityValue += v;
            }
          }
        }
      }

      collected.push({ comment, units: quantityValue > 0 ? quantityValue : 1, modelId, localId });
    } catch (err) {
      console.warn(`[BC3] Error reading element ${localId}:`, err);
    }
  }

  if (collected.length === 0) {
    bc3Manager.addMeasurement(conceptCode);
    return;
  }

  // Add all measurements in one batch → single re-render
  const added = bc3Manager.addMeasurements(
    conceptCode,
    collected.map(({ comment, units }) => ({ comment, units })),
  );

  // Bind each measurement to its IFC element (one binding per element)
  for (let i = 0; i < added.length; i++) {
    const { modelId, localId } = collected[i];
    bindingStore.bind(added[i].id, conceptCode, added[i].comment, { [modelId]: [localId] });
  }
}

// ---------------------------------------------------------------------------
// attachClickToEdit — inline editing helper
// ---------------------------------------------------------------------------

function attachClickToEdit(
  element: HTMLElement,
  currentValue: string,
  onCommit: (newValue: string) => void,
  inputType = "text",
  inputWidth = "100%",
): void {
  element.addEventListener("click", (e) => {
    if (!editModeActive) return;
    e.stopPropagation();
    e.preventDefault();
    if (element.dataset.editing === "true") return;
    element.dataset.editing = "true";

    const input = document.createElement("input");
    input.type = inputType;
    if (inputType === "number") input.step = "any";
    input.value = currentValue;
    input.style.cssText = `width: ${inputWidth}; background: rgba(255,255,255,0.08); border: 1px solid #6528d7; border-radius: 3px; color: #e0e0e0; font-size: inherit; font-family: inherit; padding: 0.1rem 0.25rem; outline: none;`;

    element.replaceWith(input);
    input.focus();
    input.select();

    let committed = false;
    const commit = () => {
      if (committed) return;
      committed = true;
      input.replaceWith(element);
      element.dataset.editing = "";
      const newVal = input.value.trim();
      if (newVal !== currentValue) onCommit(newVal);
    };
    const cancel = () => {
      if (committed) return;
      committed = true;
      input.replaceWith(element);
      element.dataset.editing = "";
    };

    input.addEventListener("keydown", (ev) => {
      if (ev.key === "Enter") { ev.preventDefault(); commit(); }
      if (ev.key === "Escape") { ev.preventDefault(); cancel(); }
    });
    input.addEventListener("blur", commit);
  });
}

// ---------------------------------------------------------------------------
// Inline binding helpers — used by both concept and measurement rows
// ---------------------------------------------------------------------------

/**
 * Bind a single measurement to the current IFC highlighter selection.
 * Returns true if a binding was created.
 */
function bindMeasurement(
  measurementId: string,
  description: string,
  components: OBC.Components,
): boolean {
  const highlighter = components.get(OBF.Highlighter);
  const selection = highlighter.selection.select;
  if (!selection || Object.keys(selection).length === 0) return false;

  const conceptCode = measurementId.split(":")[0];
  const elementIds: { [modelId: string]: number[] } = {};
  for (const [modelId, idsSet] of Object.entries(selection)) {
    elementIds[modelId] = Array.from(idsSet);
  }

  bindingStore.bind(measurementId, conceptCode, description, elementIds);
  return true;
}

/**
 * Build the small inline link/unlink button appended to rows.
 * Clicking bound → unbinds; clicking unbound → binds current selection.
 * `onChanged` is called after the state change so the row can re-render.
 */
function makeBindButton(
  isBound: boolean,
  onClick: (e: MouseEvent) => void,
): HTMLElement {
  const btn = document.createElement("span");
  btn.style.cssText = `
    cursor: pointer; flex-shrink: 0;
    display: flex; align-items: center; justify-content: center;
    width: 1.2rem; height: 1.2rem; border-radius: 3px;
    font-size: 0.75rem;
    color: ${isBound ? "#2196f3" : "#555"};
    transition: color 0.15s, background 0.15s;
  `;
  btn.title = isBound ? "Desvincular" : "Vincular selección IFC";
  btn.innerHTML = `<iconify-icon icon="${isBound ? "mdi:link" : "mdi:link-off"}" width="13"></iconify-icon>`;
  btn.addEventListener("mouseenter", () => {
    btn.style.color = isBound ? "#ef5350" : "#4caf50";
    btn.style.background = "rgba(255,255,255,0.06)";
  });
  btn.addEventListener("mouseleave", () => {
    btn.style.color = isBound ? "#2196f3" : "#555";
    btn.style.background = "";
  });
  btn.addEventListener("click", (e) => {
    e.stopPropagation();
    onClick(e);
  });
  return btn;
}

export const bc3PanelTemplate: BUI.StatefullComponent<BC3PanelState> = (
  state,
) => {
  const { components } = state;
  bc3State.components = components;

  // Ensure Bc3Manager is registered in components
  if (!components.list.has(Bc3Manager.uuid)) {
    new Bc3Manager(components);
  }
  const bc3Manager = components.get(Bc3Manager);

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
        bc3Manager.loadFromText(text); // register in Bc3Manager for CRUD

        if (bc3State.tableContainer) {
          renderBC3Table(bc3State.tableContainer, bc3State.tree, components);
          updateStats();
        }
        // Notify dashboard that BC3 tree changed
        window.dispatchEvent(new CustomEvent("bc3-tree-changed"));
      } catch (error) {
        console.error("Error importing BC3:", error);
        // Still notify dashboard if tree was parsed successfully
        if (bc3State.tree) {
          window.dispatchEvent(new CustomEvent("bc3-tree-changed"));
        }
      } finally {
        target.loading = false;
        BUI.ContextMenu.removeMenus();
      }
    });

    input.addEventListener("cancel", () => (target.loading = false));
    input.click();
  };

  // Subscribe to tree modifications once (guard with a flag on the manager)
  if (!(bc3Manager as any).__treeModifiedBound) {
    (bc3Manager as any).__treeModifiedBound = true;
    bc3Manager.onTreeModified.add(() => {
      // Sync bc3State.tree with Bc3Manager's tree (same object reference after edits)
      if (bc3Manager.tree) bc3State.tree = bc3Manager.tree;
      if (bc3State.tableContainer && bc3State.tree) {
        renderBC3Table(bc3State.tableContainer, bc3State.tree, components);
        updateStats();
      }
      window.dispatchEvent(new CustomEvent("bc3-tree-changed"));
    });
  }

  const onToggleEditMode = (e: Event) => {
    const btn = e.currentTarget as HTMLElement;
    editModeActive = !editModeActive;
    btn.style.color = editModeActive ? "#6528d7" : "";
    btn.setAttribute("tooltip-title", editModeActive ? "Modo edición ACTIVO" : "Activar modo edición");
    // Re-render so delete buttons and cursor styles update
    if (bc3State.tableContainer && bc3State.tree) {
      renderBC3Table(bc3State.tableContainer, bc3State.tree, components);
    }
  };

  const onExportBC3 = async () => {
    await bc3Manager.exportToFile();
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
        <bim-button style="flex: 0;" icon="mdi:pencil-outline" tooltip-title="Activar modo edición" tooltip-text="Permite editar conceptos y mediciones inline" @click=${onToggleEditMode}></bim-button>
        <bim-button style="flex: 0;" icon="mdi:download-outline" tooltip-title="Exportar BC3" tooltip-text="Descargar presupuesto como archivo .bc3" @click=${onExportBC3}></bim-button>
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

/** Get the Bc3Manager instance if registered (may not exist yet) */
function getBc3Manager(components: OBC.Components): Bc3Manager | null {
  return components.list.has(Bc3Manager.uuid) ? components.get(Bc3Manager) : null;
}

/**
 * Collect all GUIDs, prefixes, and revitIds from a concept's measurements.
 */
function collectConceptIds(
  root: BC3Concept, tree: BC3Tree,
): { guids: string[]; prefixes: string[]; revitIds: string[] } {
  const guids: string[] = [];
  const prefixes: string[] = [];
  const revitIds: string[] = [];
  const visited = new Set<string>();
  const queue: BC3Concept[] = [root];
  let childrenFound = 0;
  let childrenMissing = 0;
  while (queue.length > 0) {
    const concept = queue.shift()!;
    if (visited.has(concept.code)) continue;
    visited.add(concept.code);
    for (const m of concept.measurements) {
      guids.push(...m.ifcGuids);
      if (m.ifcGuidPrefixes) prefixes.push(...m.ifcGuidPrefixes);
      if (m.revitIds) revitIds.push(...m.revitIds);
    }
    for (const child of concept.children) {
      const c = tree.concepts.get(child.code);
      if (c && !visited.has(c.code)) {
        queue.push(c);
        childrenFound++;
      } else if (!c) {
        childrenMissing++;
      }
    }
  }
  console.log(`[BC3-Collect] ${root.code}: visited ${visited.size} concepts, ${childrenFound} children found, ${childrenMissing} missing, ${root.children.length} direct children, ${root.measurements.length} measurements, ${guids.length} GUIDs`);
  if (guids.length === 0) {
    // Show measurement details to debug GUID extraction
    for (const m of root.measurements.slice(0, 3)) {
      console.log(`[BC3-Collect] Measurement "${m.comment?.substring(0, 80)}" → ifcGuids: [${m.ifcGuids.join(",")}], prefixes: [${m.ifcGuidPrefixes?.join(",")}]`);
    }
    if (root.children.length > 0) {
      console.log(`[BC3-Collect] ${root.code} children:`, root.children.slice(0, 5).map(c => c.code));
      // Check first child's measurements too
      const firstChild = tree.concepts.get(root.children[0].code);
      if (firstChild) {
        console.log(`[BC3-Collect] First child ${firstChild.code}: ${firstChild.measurements.length} measurements, ${firstChild.children.length} children`);
        for (const m of firstChild.measurements.slice(0, 2)) {
          console.log(`[BC3-Collect]   "${m.comment?.substring(0, 80)}" → guids: [${m.ifcGuids.join(",")}]`);
        }
      }
    }
  }
  return { guids, prefixes, revitIds };
}

function renderAddMeasurementRow(
  container: HTMLElement,
  conceptCode: string,
  components: OBC.Components,
  depth: number,
): void {
  const indent = depth * 0.75;
  const row = document.createElement("div");
  row.style.cssText = `
    padding: 0.2rem 0.5rem 0.2rem ${indent + 0.5}rem;
    display: flex; align-items: center; gap: 0.3rem;
    font-size: 0.68rem; cursor: pointer;
    color: rgba(101,40,215,0.6);
    border-bottom: 1px solid rgba(255,255,255,0.02);
    transition: color 0.15s;
    user-select: none;
  `;
  const icon = document.createElement("iconify-icon");
  icon.setAttribute("icon", "mdi:plus-circle-outline");
  icon.setAttribute("width", "12");
  const label = document.createElement("span");
  label.textContent = "Añadir medición";
  row.appendChild(icon);
  row.appendChild(label);

  row.addEventListener("mouseenter", () => { row.style.color = "#6528d7"; });
  row.addEventListener("mouseleave", () => { row.style.color = "rgba(101,40,215,0.6)"; });
  row.addEventListener("click", async (e) => {
    e.stopPropagation();
    await addMeasurementWithAutoBind(conceptCode, components);
  });

  container.appendChild(row);
}

function renderConceptNode(
  container: HTMLElement,
  concept: BC3Concept,
  tree: BC3Tree,
  components: OBC.Components,
  depth: number,
  ancestors?: Set<string>,
): void {
  // Guard against circular references and excessive depth
  const chain = ancestors ?? new Set<string>();
  if (chain.has(concept.code) || depth > 15) return;
  chain.add(concept.code);
  const hasChildren = concept.children.length > 0;
  const hasMeasurements = concept.measurements.length > 0;
  const canAddMeasurement = concept.type === "basic" || hasMeasurements;
  const isExpandable = hasChildren || hasMeasurements || canAddMeasurement;

  // -- Concept Row --
  const row = document.createElement("div");
  row.dataset.searchText = `${concept.code} ${concept.summary} ${concept.unit}`.toLowerCase();

  const indent = depth * 0.75;
  const typeColors: Record<string, string> = {
    root: "#b39ddb",
    chapter: "#4fc3f7",
    basic: "#81c784",
  };
  const bgColors: Record<string, string> = {
    root: "rgba(179,157,219,0.08)",
    chapter: "rgba(79,195,247,0.06)",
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
  expandIcon.style.cssText = "width: 0.9rem; text-align: center; color: #555; font-size: 0.65rem; flex-shrink: 0; font-family: monospace; cursor: pointer; padding: 0.1rem;";
  expandIcon.textContent = isExpandable ? "▶" : "";
  row.appendChild(expandIcon);

  // Navigation/bind button for concepts
  if (concept.type !== "root") {
    // Quick check: does this concept (directly) have any bound measurements?
    const directMeasIds = concept.measurements.map(m => m.id);
    const anyBound = directMeasIds.some(id => bindingStore.isBound(id));
    // Check if this concept or any descendants have GUIDs in measurements
    const hasDirectGuids = concept.measurements.some(m =>
      m.ifcGuids.length > 0 || (m.ifcGuidPrefixes && m.ifcGuidPrefixes.length > 0) || (m.revitIds && m.revitIds.length > 0)
    );
    // Chapters/subcapítulos with children: assume they have descendant GUIDs
    const hasDescendantContent = concept.children.length > 0;
    const conceptNavBtn = document.createElement("span");
    conceptNavBtn.style.cssText = `
      cursor: pointer; flex-shrink: 0;
      display: flex; align-items: center; justify-content: center;
      width: 1.2rem; height: 1.2rem; border-radius: 3px;
      font-size: 0.75rem;
      color: ${hasDirectGuids || anyBound || hasDescendantContent ? "#2196f3" : "#555"};
      transition: color 0.15s, background 0.15s;
    `;
    conceptNavBtn.title = hasDirectGuids || anyBound || hasDescendantContent ? "Navegar a elementos IFC" : "Vincular selección IFC";
    conceptNavBtn.innerHTML = `<iconify-icon icon="${hasDirectGuids || anyBound || hasDescendantContent ? "mdi:crosshairs-gps" : "mdi:link-off"}" width="13"></iconify-icon>`;
    conceptNavBtn.addEventListener("mouseenter", () => {
      conceptNavBtn.style.color = "#4fc3f7";
      conceptNavBtn.style.background = "rgba(255,255,255,0.06)";
    });
    conceptNavBtn.addEventListener("mouseleave", () => {
      conceptNavBtn.style.color = hasDirectGuids || anyBound || hasDescendantContent ? "#2196f3" : "#555";
      conceptNavBtn.style.background = "";
    });
    conceptNavBtn.addEventListener("click", async (e) => {
      e.stopPropagation();
      // Lazy: only collect all descendant IDs when user actually clicks
      const { guids: cGuids, prefixes: cPrefixes, revitIds: cRevitIds } = collectConceptIds(concept, tree);
      console.log(`[BC3-Bind] Concept ${concept.code}: ${cGuids.length} GUIDs, ${cPrefixes.length} prefixes, ${cRevitIds.length} revitIds, anyBound=${anyBound}`);
      if (cGuids.length > 0) console.log(`[BC3-Bind] Sample GUIDs:`, cGuids.slice(0, 3));
      const hasIds = cGuids.length > 0 || cPrefixes.length > 0 || cRevitIds.length > 0 || anyBound;
      if (hasIds) {
        let modelIdMap: { [modelId: string]: Set<number> } = {};
        if (cGuids.length > 0 || cPrefixes.length > 0 || cRevitIds.length > 0) {
          // Cap GUIDs to prevent freezing on large chapters
          const MAX = 2000;
          const t0 = performance.now();
          modelIdMap = await resolveAllStrategies(
            components,
            [...new Set(cGuids)].slice(0, MAX),
            [...new Set(cPrefixes)].slice(0, MAX),
            [...new Set(cRevitIds)].slice(0, MAX),
          );
          const elapsed = (performance.now() - t0).toFixed(0);
          const totalResolved = Object.values(modelIdMap).reduce((s, set) => s + set.size, 0);
          console.log(`[BC3-Bind] Resolution: ${totalResolved} elements in ${elapsed}ms`, Object.keys(modelIdMap));
        }
        if (anyBound) {
          for (const id of directMeasIds) {
            const binding = bindingStore.getBinding(id);
            if (binding) {
              for (const [modelId, ids] of Object.entries(binding.elementIds)) {
                if (!modelIdMap[modelId]) modelIdMap[modelId] = new Set();
                for (const lid of ids) (modelIdMap[modelId] as Set<number>).add(lid);
              }
            }
          }
        }
        if (Object.keys(modelIdMap).length > 0) {
          const highlighter = components.get(OBF.Highlighter);
          const hider = components.get(OBC.Hider);
          // Run highlight + isolate in parallel for faster response
          await Promise.all([
            highlighter.highlightByID("select", modelIdMap as any),
            hider.isolate(modelIdMap as any),
          ]);
          const worlds = components.get(OBC.Worlds);
          const world = worlds.list.values().next().value;
          if (world?.camera) await (world.camera as any).fitToItems?.(modelIdMap);
        }
      } else {
        for (const m of concept.measurements) {
          bindMeasurement(m.id, m.comment || concept.summary, components);
        }
        if (bc3State.tableContainer && bc3State.tree) {
          renderBC3Table(bc3State.tableContainer, bc3State.tree, components);
          updateStats();
        }
      }
    });
    row.appendChild(conceptNavBtn);
  }

  // Code badge (editable in edit mode → renameConcept)
  const codeBadge = document.createElement("span");
  codeBadge.style.cssText = `
    color: ${typeColor}; font-weight: 600; font-size: 0.72rem;
    min-width: 3rem; flex-shrink: 0;
    font-family: 'Consolas', 'Monaco', monospace;
    ${editModeActive ? "cursor: text;" : ""}
  `;
  codeBadge.textContent = concept.code;
  codeBadge.title = editModeActive ? "Click para editar código" : concept.code;
  attachClickToEdit(codeBadge, concept.code, (newVal) => {
    const mgr = getBc3Manager(components);
    mgr?.renameConcept(concept.code, newVal);
  }, "text", "5rem");
  row.appendChild(codeBadge);

  // Summary (editable in edit mode)
  const summarySpan = document.createElement("span");
  summarySpan.style.cssText = "flex: 1; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: #ddd;";
  summarySpan.textContent = concept.summary;
  summarySpan.title = concept.summary;
  if (editModeActive) {
    summarySpan.style.cursor = "text";
    summarySpan.title = "Click para editar";
  }
  attachClickToEdit(summarySpan, concept.summary, (newVal) => {
    const mgr = getBc3Manager(components);
    mgr?.updateConcept(concept.code, { summary: newVal });
  });
  row.appendChild(summarySpan);

  // Unit (editable in edit mode)
  if (concept.unit) {
    const unitBadge = document.createElement("span");
    unitBadge.style.cssText = `
      color: #888; font-size: 0.68rem; padding: 0.05rem 0.3rem;
      border: 1px solid rgba(255,255,255,0.08); border-radius: 3px;
      flex-shrink: 0; font-family: monospace;
      ${editModeActive ? "cursor: text;" : ""}
    `;
    unitBadge.textContent = concept.unit;
    unitBadge.title = editModeActive ? "Click para editar unidad" : concept.unit;
    attachClickToEdit(unitBadge, concept.unit, (newVal) => {
      const mgr = getBc3Manager(components);
      mgr?.updateConcept(concept.code, { unit: newVal });
    }, "text", "3rem");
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

  // Price (editable in edit mode)
  if (concept.price > 0) {
    const priceSpan = document.createElement("span");
    priceSpan.style.cssText = `
      color: #aaa; min-width: 4.5rem; text-align: right;
      font-family: monospace; font-size: 0.72rem; flex-shrink: 0;
      ${editModeActive ? "cursor: text;" : ""}
    `;
    priceSpan.textContent = concept.price.toLocaleString("es-ES", { minimumFractionDigits: 2, maximumFractionDigits: 2 }) + " €";
    priceSpan.title = editModeActive ? "Click para editar precio" : "";
    attachClickToEdit(priceSpan, String(concept.price), (newVal) => {
      const num = parseFloat(newVal.replace(",", "."));
      if (!isNaN(num)) {
        const mgr = getBc3Manager(components);
        mgr?.updateConcept(concept.code, { price: num });
      }
    }, "number", "5rem");
    row.appendChild(priceSpan);
  }

  container.appendChild(row);

  // Children container (lazy — content rendered on first expand)
  const childrenContainer = document.createElement("div");
  childrenContainer.style.display = "none";
  container.appendChild(childrenContainer);

  if (isExpandable) {
    let expanded = false;
    let childrenRendered = false;

    /** Populate children container on demand */
    const ensureChildrenRendered = () => {
      if (childrenRendered) return;
      childrenRendered = true;
      for (const childRef of concept.children) {
        const childConcept = tree.concepts.get(childRef.code);
        if (childConcept) {
          renderConceptNode(childrenContainer, childConcept, tree, components, depth + 1, new Set(chain));
        }
      }
      for (const measurement of concept.measurements) {
        renderMeasurementLine(childrenContainer, measurement, components, depth + 1);
      }
      if (canAddMeasurement) {
        renderAddMeasurementRow(childrenContainer, concept.code, components, depth + 1);
      }
    };

    const doExpand = () => {
      expanded = true;
      ensureChildrenRendered();
      childrenContainer.style.display = "";
      expandIcon.textContent = "▼";
      expandedCodes.add(concept.code);
    };

    const doCollapse = () => {
      expanded = false;
      childrenContainer.style.display = "none";
      expandIcon.textContent = "▶";
      expandedCodes.delete(concept.code);
    };

    // Restore from persistent state; default to open at root depth
    if (expandedCodes.has(concept.code) || (expandedCodes.size === 0 && depth < 1)) {
      doExpand();
    }

    // Expand icon toggles open/close exclusively
    expandIcon.style.cursor = "pointer";
    expandIcon.addEventListener("click", (e) => {
      e.stopPropagation();
      if (expanded) doCollapse(); else doExpand();
    });

    // Row click → only highlight IFC, never collapse
    row.addEventListener("click", async () => {
      if (editModeActive) return;

      // If not yet expanded, open on first click
      if (!expanded) doExpand();

      // Highlight + isolate + focus: collect IDs from this concept AND all descendants
      {
        const { guids, prefixes, revitIds } = collectConceptIds(concept, tree);
        const hasAnyIds = guids.length > 0 || prefixes.length > 0 || revitIds.length > 0;

        if (hasAnyIds) {
          const MAX = 2000;
          const modelIdMap = await resolveAllStrategies(
            components,
            [...new Set(guids)].slice(0, MAX),
            [...new Set(prefixes)].slice(0, MAX),
            [...new Set(revitIds)].slice(0, MAX),
          );

          if (Object.keys(modelIdMap).length > 0) {
            const highlighter = components.get(OBF.Highlighter);
            const hider = components.get(OBC.Hider);
            await Promise.all([
              highlighter.highlightByID("select", modelIdMap as any),
              hider.isolate(modelIdMap as any),
            ]);
            const worlds = components.get(OBC.Worlds);
            const world = worlds.list.values().next().value;
            if (world?.camera) {
              await (world.camera as any).fitToItems?.(modelIdMap);
            }
          }
        }
      }
    });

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

  // Click to select + auto-highlight IFC elements via GUIDs/prefixes/revitIds
  row.addEventListener("click", async (e) => {
    e.stopPropagation();
    if (editModeActive) return; // handled by inline editors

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

    // Auto-highlight: resolve IFC elements from BC3 measurement comment
    const highlighter = components.get(OBF.Highlighter);

    let modelIdMap: { [modelId: string]: Set<number> } = {};

    const hasGuids = measurement.ifcGuids && measurement.ifcGuids.length > 0;
    const hasPrefixes = measurement.ifcGuidPrefixes && measurement.ifcGuidPrefixes.length > 0;
    const hasRevitIds = measurement.revitIds && measurement.revitIds.length > 0;

    if (hasGuids || hasPrefixes || hasRevitIds) {
      // Use cascading resolution: full GUIDs → prefixes → Revit IDs
      modelIdMap = await resolveAllStrategies(
        components,
        measurement.ifcGuids || [],
        measurement.ifcGuidPrefixes || [],
        measurement.revitIds || [],
      );
    } else if (isBound) {
      // Fallback: use manual binding if no IDs in comment
      const binding = bindingStore.getBinding(measurement.id);
      if (binding) {
        for (const [modelId, ids] of Object.entries(binding.elementIds)) {
          modelIdMap[modelId] = new Set(ids);
        }
      }
    }

    if (Object.keys(modelIdMap).length > 0) {
      // Highlight + Isolate in parallel, then focus
      const hider = components.get(OBC.Hider);
      await Promise.all([
        highlighter.highlightByID("select", modelIdMap as any),
        hider.isolate(modelIdMap as any),
      ]);
      const worlds = components.get(OBC.Worlds);
      const world = worlds.list.values().next().value;
      if (world?.camera) {
        await (world.camera as any).fitToItems?.(modelIdMap);
      }
    }
  });

  // GUID presence dot (purely informational — not clickable)
  const hasGuids = measurement.ifcGuids && measurement.ifcGuids.length > 0;
  const hasPrefixes = measurement.ifcGuidPrefixes && measurement.ifcGuidPrefixes.length > 0;
  const hasRevitIds = measurement.revitIds && measurement.revitIds.length > 0;
  const guidDot = document.createElement("span");
  guidDot.style.cssText = `
    width: 0.45rem; height: 0.45rem; border-radius: 50%; flex-shrink: 0; margin-right: 0.1rem;
    background: ${hasGuids ? "#4caf50" : hasPrefixes ? "#ff9800" : hasRevitIds ? "#ff9800" : "rgba(255,255,255,0.08)"};
  `;
  guidDot.title = hasGuids
    ? `${measurement.ifcGuids.length} GUID(s) en comentario`
    : hasPrefixes
      ? `${measurement.ifcGuidPrefixes!.length} prefijo(s) GUID (8 chars)`
      : hasRevitIds
        ? `${measurement.revitIds!.length} Revit ID(s)`
        : "Sin GUID en comentario";
  row.appendChild(guidDot);

  // Navigation/bind button for measurement
  const isLinked = hasGuids || hasPrefixes || hasRevitIds || isBound;
  const measBindBtn = makeBindButton(isLinked, async () => {
    if (isLinked) {
      let modelIdMap: { [modelId: string]: Set<number> } = {};
      if (hasGuids || hasPrefixes || hasRevitIds) {
        modelIdMap = await resolveAllStrategies(
          components,
          measurement.ifcGuids || [],
          measurement.ifcGuidPrefixes || [],
          measurement.revitIds || [],
        );
      } else {
        const binding = bindingStore.getBinding(measurement.id);
        if (binding) {
          for (const [modelId, ids] of Object.entries(binding.elementIds)) {
            modelIdMap[modelId] = new Set(ids);
          }
        }
      }
      if (Object.keys(modelIdMap).length > 0) {
        const highlighter = components.get(OBF.Highlighter);
        const hider = components.get(OBC.Hider);
        await Promise.all([
          highlighter.highlightByID("select", modelIdMap as any),
          hider.isolate(modelIdMap as any),
        ]);
        const worlds = components.get(OBC.Worlds);
        const world = worlds.list.values().next().value;
        if (world?.camera) await (world.camera as any).fitToItems?.(modelIdMap);
      }
    } else {
      bindMeasurement(measurement.id, measurement.comment, components);
      if (bc3State.tableContainer && bc3State.tree) {
        renderBC3Table(bc3State.tableContainer, bc3State.tree, components);
        updateStats();
      }
    }
  });
  measBindBtn.title = isLinked ? "Navegar a elementos IFC" : "Vincular selección IFC";
  row.appendChild(measBindBtn);

  // Comment (editable in edit mode)
  const commentSpan = document.createElement("span");
  commentSpan.style.cssText = "flex: 1; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; color: #bbb;";
  commentSpan.textContent = measurement.comment || `Linea ${measurement.position}`;
  commentSpan.title = measurement.comment;
  if (editModeActive) commentSpan.style.cursor = "text";
  attachClickToEdit(commentSpan, measurement.comment, (newVal) => {
    const mgr = getBc3Manager(components);
    mgr?.updateMeasurement(measurement.id, { comment: newVal });
  });
  row.appendChild(commentSpan);

  // Quantity (editable in edit mode)
  const qtySpan = document.createElement("span");
  qtySpan.style.cssText = `color: #888; font-family: monospace; font-size: 0.68rem; flex-shrink: 0;${editModeActive ? " cursor: text;" : ""}`;
  qtySpan.textContent = measurement.units !== 0 ? measurement.units.toFixed(3) : "—";
  if (editModeActive) {
    attachClickToEdit(qtySpan, String(measurement.units), (newVal) => {
      const mgr = getBc3Manager(components);
      mgr?.updateMeasurement(measurement.id, { units: parseFloat(newVal) || 0 });
    }, "number", "5rem");
  }
  row.appendChild(qtySpan);

  // Partial result
  const partialSpan = document.createElement("span");
  partialSpan.style.cssText = `
    color: #ffb74d; min-width: 4rem; text-align: right;
    font-weight: 600; font-family: monospace; font-size: 0.72rem; flex-shrink: 0;
  `;
  partialSpan.textContent = measurement.partial.toFixed(3);
  row.appendChild(partialSpan);

  // "×" delete button (edit mode only)
  if (editModeActive) {
    const delBtn = document.createElement("span");
    delBtn.textContent = "×";
    delBtn.title = "Eliminar línea";
    delBtn.style.cssText = `
      cursor: pointer; color: #e57373; font-weight: 700; font-size: 1rem;
      padding: 0 0.25rem; flex-shrink: 0; opacity: 0.6;
      transition: opacity 0.15s;
    `;
    delBtn.addEventListener("mouseenter", () => { delBtn.style.opacity = "1"; });
    delBtn.addEventListener("mouseleave", () => { delBtn.style.opacity = "0.6"; });
    delBtn.addEventListener("click", (e) => {
      e.stopPropagation();
      const mgr = getBc3Manager(components);
      mgr?.removeMeasurement(measurement.id);
    });
    row.appendChild(delBtn);
  }

  container.appendChild(row);
}

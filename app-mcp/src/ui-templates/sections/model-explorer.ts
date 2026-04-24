/**
 * Model Properties panel — scans all loaded models and builds a
 * PSet → Property → Value → Elements index displayed in a bim-table.
 * Matches the properties-section pattern from the reference project.
 */
import * as BUI from "@thatopen/ui";
import * as OBC from "@thatopen/components";
import * as OBF from "@thatopen/components-front";

export interface ModelExplorerState {
  components: OBC.Components;
}

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

type ElementRef = { modelId: string; localId: number };
type PropValuesMap = Map<string, Set<ElementRef>>;
type PropMap = Map<string, PropValuesMap>;
type PropertyIndex = Map<string, PropMap>;

type PropertyTreeRow = {
  Name: string;
  Count: string;
  Actions: string;
  Level: string; // "pset" | "prop" | "value"
  PsetName: string;
  PropName: string;
  Value: string;
};

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function extractValue(attr: any): any {
  if (attr === null || attr === undefined) return null;
  if (typeof attr === "object" && "value" in attr) return attr.value;
  return attr;
}

function buildModelIdMap(refs: Set<ElementRef>): { [modelId: string]: Set<number> } {
  const map: { [modelId: string]: Set<number> } = {};
  for (const ref of refs) {
    if (!map[ref.modelId]) map[ref.modelId] = new Set();
    map[ref.modelId].add(ref.localId);
  }
  return map;
}

function getRefsForRow(
  index: PropertyIndex,
  rowData: Partial<PropertyTreeRow>,
): Set<ElementRef> | null {
  if (rowData.Level !== "value") return null;
  const pset = index.get(rowData.PsetName ?? "");
  if (!pset) return null;
  const prop = pset.get(rowData.PropName ?? "");
  if (!prop) return null;
  return prop.get(rowData.Value ?? "") ?? null;
}

// ---------------------------------------------------------------------------
// Index builder
// ---------------------------------------------------------------------------

async function collectElementIds(modelId: string, model: any): Promise<number[]> {
  // Strategy 1: getItemsIdsWithGeometry — most reliable
  try {
    if (typeof model.getItemsIdsWithGeometry === "function") {
      let result = model.getItemsIdsWithGeometry();
      if (result instanceof Promise) result = await result;
      const ids: number[] = [];
      if (result && typeof result[Symbol.iterator] === "function") {
        for (const id of result) {
          if (typeof id === "number") ids.push(id);
          else if (id && typeof id[Symbol.iterator] === "function") {
            for (const v of id) if (typeof v === "number") ids.push(v);
          }
        }
      }
      if (ids.length > 0) {
        console.log(`[PropertyIndex] ${modelId}: ${ids.length} elements via getItemsIdsWithGeometry`);
        return ids;
      }
    }
  } catch (err) {
    console.warn(`[PropertyIndex] getItemsIdsWithGeometry failed for ${modelId}:`, err);
  }

  // Strategy 2: globalToLocalIDs map
  const guidMap = model.globalToLocalIDs as Map<string, number> | undefined;
  if (guidMap && guidMap.size > 0) {
    const ids = [...guidMap.values()];
    console.log(`[PropertyIndex] ${modelId}: ${ids.length} elements via globalToLocalIDs`);
    return ids;
  }

  console.warn(`[PropertyIndex] ${modelId}: no element IDs found`);
  return [];
}

function addToIndex(
  index: PropertyIndex,
  psetName: string,
  propName: string,
  valueStr: string,
  ref: ElementRef,
): void {
  if (!index.has(psetName)) index.set(psetName, new Map());
  const propMap = index.get(psetName)!;
  if (!propMap.has(propName)) propMap.set(propName, new Map());
  const valMap = propMap.get(propName)!;
  if (!valMap.has(valueStr)) valMap.set(valueStr, new Set());
  valMap.get(valueStr)!.add(ref);
}

/**
 * Pre-build classification map for ALL elements in a single pass through
 * IfcRelAssociatesClassification. Uses MCP's web-ifc API directly for O(relations)
 * instead of O(elements × relations).
 */
function buildClassificationMap(
  _components: OBC.Components,
  modelElements: Map<string, number[]>,
): Map<string, Record<string, string>> {
  const map = new Map<string, Record<string, string>>();
  const mcp = (window as any).__bim?.mcp;
  if (!mcp) return map;

  // Access web-ifc internals (TypeScript private, but accessible at runtime)
  const ifcApi = mcp.ifcApi;
  const ifcModelIds: Map<string, number> = mcp.ifcModelIds;
  if (!ifcApi || !ifcModelIds || ifcModelIds.size === 0) {
    console.log("[PropertyIndex] No web-ifc data available (ifcApi or ifcModelIds empty)");
    return map;
  }

  for (const [modelId, localIds] of modelElements) {
    const wid = ifcModelIds.get(modelId);
    if (wid === undefined) {
      console.log(`[PropertyIndex] Model "${modelId}" not in ifcModelIds (keys: ${[...ifcModelIds.keys()].join(", ")})`);
      continue;
    }

    try {
      const elementSet = new Set(localIds);
      // web-ifc type ID for IfcRelAssociatesClassification (919958153)
      const relLines = ifcApi.GetLineIDsWithType(wid, 919958153);
      console.log(`[PropertyIndex] Found ${relLines.size()} IfcRelAssociatesClassification relations for model "${modelId}"`);

      for (let i = 0; i < relLines.size(); i++) {
        try {
          const rel = ifcApi.GetLine(wid, relLines.get(i));
          if (!rel?.RelatedObjects || !rel?.RelatingClassification) continue;

          // Get classification reference
          const classRefId = rel.RelatingClassification?.value ?? rel.RelatingClassification;
          if (!classRefId || typeof classRefId !== "number") continue;
          const classRef = ifcApi.GetLine(wid, classRefId);
          if (!classRef) continue;

          const name: string = classRef.Name?.value ?? classRef.Name ?? "";
          const code: string = classRef.Identification?.value ?? classRef.ItemReference?.value ?? "";

          // Get parent classification system name
          let systemName = name;
          const sourceId = classRef.ReferencedSource?.value ?? classRef.ReferencedSource;
          if (sourceId && typeof sourceId === "number") {
            try {
              const source = ifcApi.GetLine(wid, sourceId);
              if (source?.Name) systemName = source.Name.value ?? source.Name;
            } catch { /* skip */ }
          }

          const label = systemName || "Classification";
          const value = code && name ? `${code}, ${name}` : code || name || "–";

          // Apply to all related elements that are in our element set
          const refs = Array.isArray(rel.RelatedObjects) ? rel.RelatedObjects : [rel.RelatedObjects];
          for (const r of refs) {
            const eid = r?.value ?? r;
            if (typeof eid !== "number" || !elementSet.has(eid)) continue;
            const key = `${modelId}:${eid}`;
            if (!map.has(key)) map.set(key, {});
            map.get(key)![label] = value;
          }
        } catch { /* skip individual relation */ }
      }
    } catch (err) {
      console.warn(`[PropertyIndex] Classification scan error for ${modelId}:`, err);
    }
  }

  console.log(`[PropertyIndex] Classifications indexed: ${map.size} elements`);
  return map;
}

/**
 * Process one chunk of elements and add to the shared index.
 * Pure data work — no DOM or async overhead.
 */
function processChunk(
  items: any[],
  chunk: number[],
  modelId: string,
  index: PropertyIndex,
  classificationMap: Map<string, Record<string, string>>,
): void {
  for (let j = 0; j < items.length; j++) {
    const data = items[j];
    if (!data?.IsDefinedBy || !Array.isArray(data.IsDefinedBy)) {
      // Even if no PSets, check classifications
      const localId = chunk[j];
      const elemClass = classificationMap.get(`${modelId}:${localId}`);
      if (elemClass) {
        const ref: ElementRef = { modelId, localId };
        for (const [system, value] of Object.entries(elemClass)) {
          addToIndex(index, `🏷 ${system}`, system, String(value), ref);
        }
      }
      continue;
    }
    const localId = chunk[j];
    const ref: ElementRef = { modelId, localId };

    for (const pset of data.IsDefinedBy) {
      const psetName = extractValue(pset.Name);
      if (!psetName) continue;

      if (Array.isArray(pset.HasProperties)) {
        for (const p of pset.HasProperties) {
          const propName = extractValue(p.Name);
          const propVal = extractValue(p.NominalValue);
          if (!propName || propVal === null || propVal === undefined) continue;
          addToIndex(index, psetName, propName, String(propVal), ref);
        }
      }

      const quantities = pset.HasQuantities ?? pset.Quantities;
      if (Array.isArray(quantities)) {
        for (const q of quantities) {
          const propName = extractValue(q.Name);
          const propVal = extractValue(q.LengthValue)
            ?? extractValue(q.AreaValue)
            ?? extractValue(q.VolumeValue)
            ?? extractValue(q.WeightValue)
            ?? extractValue(q.CountValue)
            ?? extractValue(q.NominalValue);
          if (!propName || propVal === null || propVal === undefined) continue;
          addToIndex(index, psetName, propName, String(propVal), ref);
        }
      }
    }

    const elemClass = classificationMap.get(`${modelId}:${localId}`);
    if (elemClass) {
      for (const [system, value] of Object.entries(elemClass)) {
        addToIndex(index, `🏷 ${system}`, system, String(value), ref);
      }
    }
  }
}

/**
 * Scan a single model's elements and add to the shared index.
 * Returns number of elements processed.
 */
async function scanModel(
  modelId: string,
  model: any,
  localIds: number[],
  index: PropertyIndex,
  classificationMap: Map<string, Record<string, string>>,
  onChunkDone: (count: number) => void,
): Promise<number> {
  const CHUNK = 1000;
  let processed = 0;

  for (let i = 0; i < localIds.length; i += CHUNK) {
    const chunk = localIds.slice(i, i + CHUNK);
    try {
      const items: any[] = await (model as any).getItemsData(chunk, {
        attributesDefault: false,
        attributes: ["NominalValue", "Name"],
        relations: { IsDefinedBy: { attributes: true, relations: true } },
      });
      processChunk(items, chunk, modelId, index, classificationMap);
    } catch (err) {
      console.warn(`[PropertyIndex] chunk error at ${i} for ${modelId}:`, err);
    }

    processed += chunk.length;
    onChunkDone(chunk.length);

    // Yield every 3000 elements to keep UI responsive without excessive yields
    if (i % (CHUNK * 3) === 0) {
      await new Promise<void>((r) => setTimeout(r, 0));
    }
  }
  return processed;
}

async function buildPropertyIndex(
  components: OBC.Components,
  onProgress: (msg: string) => void,
): Promise<PropertyIndex> {
  const fragments = components.get(OBC.FragmentsManager);
  const index: PropertyIndex = new Map();
  const t0 = performance.now();

  // Collect all element IDs first
  const modelEntries: { modelId: string; model: any; ids: number[] }[] = [];
  let total = 0;
  for (const [modelId, model] of fragments.list) {
    const ids = await collectElementIds(modelId, model);
    if (ids.length > 0) { modelEntries.push({ modelId, model, ids }); total += ids.length; }
  }

  if (total === 0) {
    console.warn("[PropertyIndex] No elements found in any model");
    return index;
  }

  onProgress(`${modelEntries.length} modelos · ${total} elementos`);

  // Pre-build classification index
  const modelElements = new Map<string, number[]>();
  for (const e of modelEntries) modelElements.set(e.modelId, e.ids);
  const classificationMap = buildClassificationMap(components, modelElements);

  // Scan models in parallel (up to 3 concurrent)
  let scanned = 0;
  const updateProgress = (n: number) => {
    scanned += n;
    onProgress(`Escaneando… ${scanned}/${total}`);
  };

  const CONCURRENCY = 3;
  for (let i = 0; i < modelEntries.length; i += CONCURRENCY) {
    const batch = modelEntries.slice(i, i + CONCURRENCY);
    await Promise.all(
      batch.map((entry) =>
        scanModel(entry.modelId, entry.model, entry.ids, index, classificationMap, updateProgress),
      ),
    );
  }

  const elapsed = ((performance.now() - t0) / 1000).toFixed(1);
  console.log(`[PropertyIndex] Scan complete: ${index.size} PSets from ${scanned} elements in ${elapsed}s`);
  return index;
}

// ---------------------------------------------------------------------------
// Index → TableGroupData
// ---------------------------------------------------------------------------

function indexToTableData(
  index: PropertyIndex,
): BUI.TableGroupData<PropertyTreeRow>[] {
  const groups: BUI.TableGroupData<PropertyTreeRow>[] = [];

  // Separate classification entries from PSets
  const classificationKeys: string[] = [];
  const psetKeys: string[] = [];
  for (const key of index.keys()) {
    if (key.startsWith("🏷")) classificationKeys.push(key);
    else psetKeys.push(key);
  }
  classificationKeys.sort((a, b) => a.localeCompare(b, undefined, { sensitivity: "base" }));
  psetKeys.sort((a, b) => a.localeCompare(b, undefined, { sensitivity: "base" }));

  // Helper: build children for a PSet/classification system entry
  function buildPsetChildren(psetName: string): BUI.TableGroupData<PropertyTreeRow>[] {
    const propsMap = index.get(psetName)!;
    const propChildren: BUI.TableGroupData<PropertyTreeRow>[] = [];
    const propNames = [...propsMap.keys()].sort((a, b) =>
      a.localeCompare(b, undefined, { sensitivity: "base" }),
    );

    for (const propName of propNames) {
      const valuesMap = propsMap.get(propName)!;
      const valueChildren: BUI.TableGroupData<PropertyTreeRow>[] = [];
      const sortedValues = [...valuesMap.keys()].sort((a, b) => {
        const na = Number(a);
        const nb = Number(b);
        if (!isNaN(na) && !isNaN(nb)) return na - nb;
        return a.localeCompare(b, undefined, { sensitivity: "base" });
      });

      for (const value of sortedValues) {
        const refs = valuesMap.get(value)!;
        valueChildren.push({
          data: {
            Name: value,
            Count: `(${refs.size})`,
            Actions: "",
            Level: "value",
            PsetName: psetName,
            PropName: propName,
            Value: value,
          },
        });
      }

      propChildren.push({
        data: {
          Name: propName,
          Count: String(valuesMap.size),
          Actions: "",
          Level: "prop",
          PsetName: psetName,
          PropName: propName,
          Value: "",
        },
        children: valueChildren,
      });
    }
    return propChildren;
  }

  // --- Classifications: single root node "🏷 Clasificaciones" ---
  if (classificationKeys.length > 0) {
    const classSystemChildren: BUI.TableGroupData<PropertyTreeRow>[] = [];
    for (const classKey of classificationKeys) {
      const systemName = classKey.replace("🏷 ", "");
      const propsMap = index.get(classKey)!;
      classSystemChildren.push({
        data: {
          Name: systemName,
          Count: String(propsMap.size),
          Actions: "",
          Level: "pset",
          PsetName: classKey,
          PropName: "",
          Value: "",
        },
        children: buildPsetChildren(classKey),
      });
    }

    groups.push({
      data: {
        Name: "🏷 Clasificaciones",
        Count: String(classificationKeys.length),
        Actions: "",
        Level: "classification-root",
        PsetName: "",
        PropName: "",
        Value: "",
      },
      children: classSystemChildren,
    });
  }

  // --- PSets ---
  for (const psetName of psetKeys) {
    const propsMap = index.get(psetName)!;
    groups.push({
      data: {
        Name: psetName,
        Count: String(propsMap.size),
        Actions: "",
        Level: "pset",
        PsetName: psetName,
        PropName: "",
        Value: "",
      },
      children: buildPsetChildren(psetName),
    });
  }

  return groups;
}

// ---------------------------------------------------------------------------
// Template
// ---------------------------------------------------------------------------

export const modelExplorerTemplate: BUI.StatefullComponent<ModelExplorerState> = (
  state,
) => {
  const { components } = state;

  let tableEl: BUI.Table<PropertyTreeRow> | null = null;
  let statusEl: HTMLElement | null = null;
  let currentIndex: PropertyIndex = new Map();
  let isScanning = false;

  // -------------------------------------------------------------------------
  // dataTransform
  // -------------------------------------------------------------------------

  const dataTransform: BUI.TableDataTransform<PropertyTreeRow> = {
    Name: (value, rowData) => {
      const el = document.createElement("span");
      el.textContent = String(value);
      el.title = String(value);
      el.style.cssText =
        "overflow: hidden; display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; word-break: break-word; line-height: 1.3;";

      const isClassification = rowData.PsetName?.startsWith("🏷") || rowData.Level === "classification-root";
      if (rowData.Level === "classification-root") {
        el.style.fontWeight = "700";
        el.style.color = "#66bb6a";
        el.style.fontSize = "0.7rem";
      } else if (rowData.Level === "pset" && isClassification) {
        el.style.fontWeight = "600";
        el.style.color = "#81c784";
        el.style.fontSize = "0.65rem";
      } else if (rowData.Level === "pset") {
        el.style.fontWeight = "600";
        el.style.color = "#4fc3f7";
        el.style.fontSize = "0.65rem";
      } else if (rowData.Level === "prop") {
        el.style.color = isClassification ? "#a5d6a7" : "#81c784";
        el.style.fontSize = "0.65rem";
      } else {
        el.style.color = "#ccc";
        el.style.fontSize = "0.63rem";
      }
      return el;
    },

    Count: (value) => {
      const el = document.createElement("span");
      el.textContent = String(value);
      el.style.cssText =
        "font-size: 0.6rem; color: var(--app-text-secondary, #888); background: var(--app-bg-subtle, rgba(255,255,255,0.06)); border-radius: 8px; padding: 0 0.3rem; white-space: nowrap;";
      return el;
    },

    Actions: (_value, rowData) => {
      if (rowData.Level !== "value") return document.createElement("span");

      const container = document.createElement("span");
      container.style.cssText = "display: flex; gap: 0.15rem; flex-shrink: 0;";

      const btnStyle =
        "font-size: 0.6rem; cursor: pointer; padding: 0.1rem 0.2rem; border-radius: 3px; background: var(--app-bg-subtle, rgba(255,255,255,0.06)); color: var(--app-text-secondary, #888); border: none;";

      const selectBtn = document.createElement("button");
      selectBtn.textContent = "▣";
      selectBtn.title = "Seleccionar en 3D";
      selectBtn.style.cssText = btnStyle;
      selectBtn.addEventListener("click", async (ev) => {
        ev.stopPropagation();
        const refs = getRefsForRow(currentIndex, rowData);
        if (!refs) return;
        const highlighter = components.get(OBF.Highlighter);
        await highlighter.highlightByID("select", buildModelIdMap(refs), true, true);
      });
      container.appendChild(selectBtn);

      const isolateBtn = document.createElement("button");
      isolateBtn.textContent = "◎";
      isolateBtn.title = "Aislar";
      isolateBtn.style.cssText = btnStyle;
      isolateBtn.addEventListener("click", async (ev) => {
        ev.stopPropagation();
        const refs = getRefsForRow(currentIndex, rowData);
        if (!refs) return;
        const hider = components.get(OBC.Hider);
        await hider.isolate(buildModelIdMap(refs));
      });
      container.appendChild(isolateBtn);

      const zoomBtn = document.createElement("button");
      zoomBtn.textContent = "⊕";
      zoomBtn.title = "Seleccionar, aislar y hacer zoom";
      zoomBtn.style.cssText = btnStyle;
      zoomBtn.addEventListener("click", async (ev) => {
        ev.stopPropagation();
        const refs = getRefsForRow(currentIndex, rowData);
        if (!refs) return;
        const modelIdMap = buildModelIdMap(refs);
        const highlighter = components.get(OBF.Highlighter);
        await highlighter.highlightByID("select", modelIdMap, true, true);
        const hider = components.get(OBC.Hider);
        await hider.isolate(modelIdMap);
        const worlds = components.get(OBC.Worlds);
        const world = worlds.list.values().next().value;
        if (world?.camera) {
          await (world.camera as any).fitToItems?.(modelIdMap);
        }
      });
      container.appendChild(zoomBtn);

      return container;
    },
  };

  // -------------------------------------------------------------------------
  // Table setup
  // -------------------------------------------------------------------------

  const onTableCreated = (el: BUI.Table<PropertyTreeRow>) => {
    tableEl = el;
    el.headersHidden = true;
    el.preserveStructureOnFilter = true;
    el.columns = [
      { name: "Name", width: "1fr" },
      { name: "Count", width: "auto" },
      { name: "Actions", width: "auto" },
    ];
    el.hiddenColumns = ["Level", "PsetName", "PropName", "Value"];
    el.dataTransform = dataTransform;

    // Click on value row → select elements
    el.addEventListener("data-selected", ((e: CustomEvent) => {
      const { data } = (e as any).detail as { data: Partial<PropertyTreeRow> };
      if (data.Level !== "value") return;
      const refs = getRefsForRow(currentIndex, data);
      if (!refs) return;
      const highlighter = components.get(OBF.Highlighter);
      highlighter
        .highlightByID("select", buildModelIdMap(refs), true, true)
        .catch(console.warn);
    }) as EventListener);
  };

  // -------------------------------------------------------------------------
  // Status / scan
  // -------------------------------------------------------------------------

  const updateStatus = (msg?: string) => {
    if (!statusEl) return;
    if (msg) { statusEl.textContent = msg; return; }
    if (isScanning) { statusEl.textContent = "Escaneando…"; return; }
    if (currentIndex.size > 0) {
      let totalProps = 0;
      let classCount = 0;
      for (const [name, props] of currentIndex) {
        totalProps += props.size;
        if (name.startsWith("🏷")) classCount++;
      }
      const psetCount = currentIndex.size - classCount;
      const parts = [`${psetCount} PSets`, `${totalProps} propiedades`];
      if (classCount > 0) parts.push(`${classCount} clasificaciones`);
      statusEl.textContent = parts.join(" · ");
    } else {
      statusEl.textContent = "Carga un modelo y pulsa Escanear";
    }
  };

  const onScan = async ({ target }: { target: BUI.Button }) => {
    if (isScanning) return;
    isScanning = true;
    target.loading = true;

    // Progressive table refresh: update UI every 2s during scan
    let progressiveTimer: ReturnType<typeof setInterval> | null = null;

    try {
      let lastTableSize = 0;
      progressiveTimer = setInterval(() => {
        if (tableEl && currentIndex.size !== lastTableSize) {
          lastTableSize = currentIndex.size;
          tableEl.data = indexToTableData(currentIndex);
        }
      }, 2000);

      currentIndex = await buildPropertyIndex(components, (msg) => updateStatus(msg));
      if (tableEl) tableEl.data = indexToTableData(currentIndex);
      updateStatus();
    } catch (err) {
      console.error("[PropertyIndex] scan error:", err);
      updateStatus("Error al escanear");
    } finally {
      if (progressiveTimer) clearInterval(progressiveTimer);
      isScanning = false;
      target.loading = false;
    }
  };

  const onSearch = ({ target }: { target: BUI.TextInput }) => {
    if (tableEl) tableEl.queryString = target.value || null;
  };

  const onShowAll = async () => {
    const hider = components.get(OBC.Hider);
    await hider.set(true);
  };

  return BUI.html`
    <bim-panel-section icon="mdi:format-list-text" label="Propiedades">
      <div style="display: flex; align-items: center; gap: 0.25rem;">
        <bim-text-input
          @input=${onSearch}
          placeholder="Buscar PSet / Propiedad / Valor..."
          debounce="200"
          style="flex: 1; min-width: 0;"
        ></bim-text-input>
        <bim-button
          style="flex: 0;"
          icon="mdi:refresh"
          tooltip-title="Escanear modelos"
          tooltip-text="Indexa todas las propiedades de los modelos cargados"
          @click=${onScan}
        ></bim-button>
        <bim-button
          style="flex: 0;"
          icon="mdi:eye-outline"
          tooltip-title="Mostrar todo"
          tooltip-text="Restaurar visibilidad de todos los elementos"
          @click=${onShowAll}
        ></bim-button>
      </div>
      <div
        ${BUI.ref((el?: Element) => { if (el) { statusEl = el as HTMLElement; updateStatus(); } })}
        style="font-size: 0.68rem; color: var(--app-text-muted, #666); padding: 0.1rem 0;"
      ></div>
      <bim-table
        ${BUI.ref((el?: Element) => { if (el) onTableCreated(el as BUI.Table<PropertyTreeRow>); })}
        style="overflow-y: auto; flex: 1; min-height: 0;"
      ></bim-table>
    </bim-panel-section>
  `;
};

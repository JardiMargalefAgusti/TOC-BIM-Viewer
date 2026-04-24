import * as BUI from "@thatopen/ui";
import * as OBC from "@thatopen/components";
import * as OBF from "@thatopen/components-front";
import { appIcons } from "../../globals";

export interface ElementsDataPanelState {
  components: OBC.Components;
}

// ---------------------------------------------------------------------------
// Row type for bim-table
// ---------------------------------------------------------------------------

type ElementDataRow = {
  Name: string;
  Value: string;
  // Hidden metadata
  Level: string; // "element" | "attr" | "pset" | "prop" | "class-header" | "class-item"
  ModelId: string;
  ElementExpressId: string;
};

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function extractValue(attr: any): any {
  if (attr === null || attr === undefined) return null;
  if (typeof attr === "object" && "value" in attr) return attr.value;
  return attr;
}

function formatValue(val: any): string {
  if (val === null || val === undefined) return "";
  if (typeof val === "number")
    return val.toLocaleString("es-ES", { maximumFractionDigits: 4 });
  if (typeof val === "boolean") return val ? "Yes" : "No";
  return String(val);
}

function makeRow(partial: Partial<ElementDataRow>): ElementDataRow {
  return {
    Name: "",
    Value: "",
    Level: "",
    ModelId: "",
    ElementExpressId: "",
    ...partial,
  };
}

// ---------------------------------------------------------------------------
// Data builder
// ---------------------------------------------------------------------------

function buildElementGroup(
  modelId: string,
  localId: number,
  data: any,
): BUI.TableGroupData<ElementDataRow> {
  const children: BUI.TableGroupData<ElementDataRow>[] = [];

  // Basic attributes
  const basicAttrs: Array<[string, any]> = [
    ["Category", data.type],
    ["GlobalId", extractValue(data._guid) ?? extractValue(data.GlobalId)],
    ["Name", extractValue(data.Name)],
    ["ObjectType", extractValue(data.ObjectType)],
    ["Tag", extractValue(data.Tag)],
    ["PredefinedType", extractValue(data.PredefinedType)],
    ["Model", modelId],
  ];
  for (const [key, val] of basicAttrs) {
    if (val === null || val === undefined || val === "") continue;
    children.push({
      data: makeRow({
        Name: key,
        Value: formatValue(val),
        Level: "attr",
        ModelId: modelId,
        ElementExpressId: String(localId),
      }),
    });
  }

  // Classifications via MCP global
  const mcp = (window as any).__bim?.mcp;
  if (mcp) {
    const classifications = mcp.getClassificationsForElement(modelId, localId);
    const classKeys = Object.keys(classifications);
    if (classKeys.length > 0) {
      const classChildren: BUI.TableGroupData<ElementDataRow>[] = [];
      for (const [system, value] of Object.entries(classifications)) {
        classChildren.push({
          data: makeRow({
            Name: system,
            Value: String(value),
            Level: "class-item",
            ModelId: modelId,
            ElementExpressId: String(localId),
          }),
        });
      }
      children.push({
        data: makeRow({
          Name: "Classifications",
          Value: String(classKeys.length),
          Level: "class-header",
          ModelId: modelId,
          ElementExpressId: String(localId),
        }),
        children: classChildren,
      });
    }
  }

  // Property Sets
  if (data.IsDefinedBy && Array.isArray(data.IsDefinedBy)) {
    for (const pset of data.IsDefinedBy) {
      const psetName = extractValue(pset.Name);
      if (!psetName || !pset.HasProperties) continue;

      const entries: Array<[string, any]> = [];
      if (Array.isArray(pset.HasProperties)) {
        for (const p of pset.HasProperties) {
          const name = extractValue(p.Name);
          const val = extractValue(p.NominalValue);
          if (name && val !== undefined && val !== null) {
            entries.push([name, val]);
          }
        }
      }
      if (entries.length === 0) continue;

      const propChildren: BUI.TableGroupData<ElementDataRow>[] = entries.map(
        ([k, v]) => ({
          data: makeRow({
            Name: k,
            Value: formatValue(v),
            Level: "prop",
            ModelId: modelId,
            ElementExpressId: String(localId),
          }),
        }),
      );

      children.push({
        data: makeRow({
          Name: psetName,
          Value: String(entries.length),
          Level: "pset",
          ModelId: modelId,
          ElementExpressId: String(localId),
        }),
        children: propChildren,
      });
    }
  }

  const name = extractValue(data.Name) || data.type || "Element";
  return {
    data: makeRow({
      Name: `${name} [${localId}]`,
      Level: "element",
      ModelId: modelId,
      ElementExpressId: String(localId),
    }),
    children,
  };
}

// ---------------------------------------------------------------------------
// dataTransform
// ---------------------------------------------------------------------------

const dataTransform: BUI.TableDataTransform<ElementDataRow> = {
  Name: (value, rowData) => {
    const el = document.createElement("span");
    el.textContent = String(value);
    el.title = String(value);
    el.style.cssText =
      "overflow: hidden; display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; word-break: break-word; line-height: 1.3;";

    if (rowData.Level === "element") {
      el.style.fontWeight = "600";
      el.style.color = "#c9b0ff";
      el.style.fontSize = "0.65rem";
    } else if (rowData.Level === "pset") {
      el.style.fontWeight = "600";
      el.style.color = "#4fc3f7";
      el.style.fontSize = "0.63rem";
    } else if (rowData.Level === "class-header") {
      el.style.fontWeight = "600";
      el.style.color = "#66bb6a";
      el.style.fontSize = "0.63rem";
    } else {
      el.style.color = "#aaa";
      el.style.fontSize = "0.63rem";
    }
    return el;
  },

  Value: (value, rowData) => {
    const el = document.createElement("span");
    el.textContent = String(value);
    el.style.cssText =
      "font-family: monospace; font-size: 0.63rem; word-break: break-word; text-align: right; line-height: 1.3;";

    if (rowData.Level === "pset" || rowData.Level === "class-header") {
      el.style.cssText =
        "font-size: 0.6rem; color: var(--app-text-secondary, #888); background: var(--app-bg-subtle, rgba(255,255,255,0.06)); border-radius: 8px; padding: 0 0.3rem;";
    } else if (rowData.Level === "element") {
      el.textContent = "";
    } else {
      el.style.color = "#ddd";
    }
    return el;
  },
};

// ---------------------------------------------------------------------------
// Template
// ---------------------------------------------------------------------------

export const elementsDataPanelTemplate: BUI.StatefullComponent<
  ElementsDataPanelState
> = (state) => {
  const { components } = state;
  const highlighter = components.get(OBF.Highlighter);
  const fragments = components.get(OBC.FragmentsManager);

  let tableEl: BUI.Table<ElementDataRow> | null = null;
  let statusEl: HTMLElement | null = null;
  let currentTableData: BUI.TableGroupData<ElementDataRow>[] = [];

  // -------------------------------------------------------------------------
  // Build table data from modelIdMap
  // -------------------------------------------------------------------------

  const buildTableData = async (modelIdMap: {
    [modelId: string]: Set<number>;
  }): Promise<BUI.TableGroupData<ElementDataRow>[]> => {
    const groups: BUI.TableGroupData<ElementDataRow>[] = [];

    for (const [modelId, idsSet] of Object.entries(modelIdMap)) {
      const model = fragments.list.get(modelId);
      if (!model) continue;

      const localIds = Array.from(idsSet);
      for (const localId of localIds) {
        try {
          const [data] = await model.getItemsData([localId], {
            attributesDefault: true,
            relationsDefault: { attributes: false, relations: false },
            relations: {
              IsDefinedBy: { attributes: true, relations: true },
              HasAssociations: { attributes: true, relations: true },
            },
          });
          if (!data) continue;
          groups.push(buildElementGroup(modelId, localId, data));
        } catch (err) {
          console.warn(`[ElementData] Error reading element ${localId}:`, err);
        }
      }
    }

    return groups;
  };

  // -------------------------------------------------------------------------
  // Helpers
  // -------------------------------------------------------------------------

  const updateStatus = (modelIdMap?: { [modelId: string]: Set<number> }) => {
    if (!statusEl) return;
    if (!modelIdMap) {
      statusEl.textContent = "Selecciona elementos para ver sus propiedades";
      return;
    }
    const total = Object.values(modelIdMap).reduce((s, set) => s + set.size, 0);
    statusEl.textContent =
      total > 0 ? `${total} elemento(s) seleccionado(s)` : "";
  };

  const applyData = async (modelIdMap: { [modelId: string]: Set<number> }) => {
    currentTableData = await buildTableData(modelIdMap);
    if (tableEl) tableEl.data = currentTableData;
    updateStatus(modelIdMap);
  };

  const clearData = () => {
    currentTableData = [];
    if (tableEl) tableEl.data = [];
    updateStatus();
  };

  // -------------------------------------------------------------------------
  // Highlighter events
  // -------------------------------------------------------------------------

  highlighter.events.select.onHighlight.add((modelIdMap) => {
    applyData(modelIdMap);
  });

  highlighter.events.select.onClear.add(() => {
    clearData();
  });

  // -------------------------------------------------------------------------
  // Table setup
  // -------------------------------------------------------------------------

  const onTableCreated = (el: BUI.Table<ElementDataRow>) => {
    tableEl = el;
    el.headersHidden = true;
    el.preserveStructureOnFilter = true;
    el.columns = [
      { name: "Name", width: "1fr" },
      { name: "Value", width: "auto" },
    ];
    el.hiddenColumns = ["Level", "ModelId", "ElementExpressId"];
    el.dataTransform = dataTransform;
  };

  // -------------------------------------------------------------------------
  // Toolbar handlers
  // -------------------------------------------------------------------------

  const onSearch = ({ target }: { target: BUI.TextInput }) => {
    if (tableEl) tableEl.queryString = target.value || null;
  };

  const onExport = () => {
    const lines = ["Name\tValue"];
    const collectRows = (groups: BUI.TableGroupData<ElementDataRow>[]) => {
      for (const group of groups) {
        const d = group.data;
        if (
          d?.Level === "prop" ||
          d?.Level === "attr" ||
          d?.Level === "class-item"
        ) {
          lines.push(`${d.Name}\t${d.Value}`);
        }
        if (group.children) collectRows(group.children);
      }
    };
    collectRows(currentTableData);

    const blob = new Blob([lines.join("\n")], {
      type: "text/tab-separated-values",
    });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = "ElementData.tsv";
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);
  };

  return BUI.html`
    <bim-panel-section icon=${appIcons.TASK} label="Properties">
      <div style="display: flex; align-items: center; gap: 0.25rem;">
        <bim-text-input
          @input=${onSearch}
          placeholder="Buscar..."
          debounce="200"
          style="flex: 1; min-width: 0;"
        ></bim-text-input>
        <bim-button
          style="flex: 0;"
          @click=${onExport}
          icon=${appIcons.EXPORT}
          tooltip-title="Export TSV"
          tooltip-text="Export the shown properties to TSV."
        ></bim-button>
      </div>
      <div
        ${BUI.ref((el?: Element) => { if (el) statusEl = el as HTMLElement; updateStatus(); })}
        style="font-size: 0.68rem; color: var(--app-text-muted, #666); padding: 0.1rem 0;"
      ></div>
      <bim-table
        ${BUI.ref((el?: Element) => { if (el) onTableCreated(el as BUI.Table<ElementDataRow>); })}
        style="overflow-y: auto; flex: 1; min-height: 0;"
      ></bim-table>
    </bim-panel-section>
  `;
};

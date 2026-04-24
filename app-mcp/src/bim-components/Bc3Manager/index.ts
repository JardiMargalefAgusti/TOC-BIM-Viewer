import * as OBC from "@thatopen/components";
import { parseBC3, decodeBC3Buffer } from "../../bc3/parser";
import { serializeBC3, encodeToLatin1 } from "../../bc3/serializer";
import type { BC3Tree, BC3Concept, BC3MeasurementLine } from "../../bc3/types";

// ---------------------------------------------------------------------------
// Helpers (inlined to avoid adding exports to parser.ts)
// ---------------------------------------------------------------------------

function computePartial(units: number, length: number, width: number, height: number): number {
  let p = units;
  if (length !== 0) p *= length;
  if (width !== 0) p *= width;
  if (height !== 0) p *= height;
  return p;
}

function extractIfcGuids(comment: string): string[] {
  const guids: string[] = [];
  for (const m of comment.matchAll(/#([0-9A-Za-z_$]{22})/g)) guids.push(m[1]);
  return guids;
}

function extractIfcGuidPrefixes(comment: string): string[] {
  // Only if no full GUIDs found
  if (/#[0-9A-Za-z_$]{22}/.test(comment)) return [];
  const prefixes: string[] = [];
  for (const m of comment.matchAll(/#([0-9A-Za-z_$]{8})(?![0-9A-Za-z_$])/g)) prefixes.push(m[1]);
  return prefixes;
}

function extractRevitIds(comment: string): string[] {
  const ids: string[] = [];
  for (const m of comment.matchAll(/[: ](\d{5,8}) #/g)) ids.push(m[1]);
  return ids;
}

// ---------------------------------------------------------------------------
// Bc3Manager OBC.Component
// ---------------------------------------------------------------------------

export class Bc3Manager extends OBC.Component {
  static readonly uuid = "fa2babd2-d59a-4ae7-9737-4e069d9a2c9c" as const;

  enabled = true;

  readonly onTreeLoaded = new OBC.Event<BC3Tree>();
  readonly onTreeModified = new OBC.Event<{ type: string; code: string; measurementId?: string }>();
  readonly onSelectionChanged = new OBC.Event<string | null>();

  private _tree: BC3Tree | null = null;
  private _selectedMeasurementId: string | null = null;

  get tree(): BC3Tree | null {
    return this._tree;
  }

  get selectedMeasurementId(): string | null {
    return this._selectedMeasurementId;
  }

  constructor(components: OBC.Components) {
    super(components);
    components.add(Bc3Manager.uuid, this);
  }

  async loadFromFile(file: File): Promise<BC3Tree> {
    const buffer = await file.arrayBuffer();
    const text = decodeBC3Buffer(buffer);
    this._tree = parseBC3(text);
    this.onTreeLoaded.trigger(this._tree);
    return this._tree;
  }

  loadFromText(content: string): BC3Tree {
    this._tree = parseBC3(content);
    this.onTreeLoaded.trigger(this._tree);
    return this._tree;
  }

  getConcept(code: string): BC3Concept | undefined {
    return this._tree?.concepts.get(code);
  }

  selectMeasurement(measurementId: string | null): void {
    this._selectedMeasurementId = measurementId;
    this.onSelectionChanged.trigger(measurementId);
  }

  // ---------------------------------------------------------------------------
  // Editing methods
  // ---------------------------------------------------------------------------

  /**
   * Rename a concept code. Cascades to: concepts Map key, children refs, measurement IDs.
   * Returns false if the new code is empty, already taken, or the old code doesn't exist.
   */
  renameConcept(oldCode: string, newCode: string): boolean {
    if (!this._tree) return false;
    newCode = newCode.trim();
    if (!newCode || newCode === oldCode) return false;
    if (this._tree.concepts.has(newCode)) {
      console.warn(`[Bc3Manager] renameConcept: code "${newCode}" already exists`);
      return false;
    }

    const concept = this._tree.concepts.get(oldCode);
    if (!concept) return false;

    // 1. Re-key in the concepts Map
    this._tree.concepts.delete(oldCode);
    concept.code = newCode;
    this._tree.concepts.set(newCode, concept);

    // 2. Update child references in all parent concepts
    for (const c of this._tree.concepts.values()) {
      for (const child of c.children) {
        if (child.code === oldCode) child.code = newCode;
      }
    }

    // 3. Re-index measurement IDs and conceptCode
    for (let i = 0; i < concept.measurements.length; i++) {
      const m = concept.measurements[i];
      m.id = `${newCode}:${i}`;
      m.conceptCode = newCode;
    }

    this.onTreeModified.trigger({ type: "concept-renamed", code: newCode });
    return true;
  }

  /** Update concept fields (summary, unit, price, description). Does NOT change the code. */
  updateConcept(
    code: string,
    updates: Partial<Pick<BC3Concept, "summary" | "unit" | "price" | "description">>,
  ): boolean {
    const concept = this._tree?.concepts.get(code);
    if (!concept) return false;

    if (updates.summary !== undefined) concept.summary = updates.summary;
    if (updates.unit !== undefined) concept.unit = updates.unit;
    if (updates.price !== undefined) concept.price = updates.price;
    if (updates.description !== undefined) concept.description = updates.description;

    this.onTreeModified.trigger({ type: "concept-updated", code });
    return true;
  }

  /** Update a measurement line's values. Recomputes partial and re-extracts GUIDs. */
  updateMeasurement(
    measurementId: string,
    updates: Partial<Pick<BC3MeasurementLine, "comment" | "units" | "length" | "width" | "height">>,
  ): boolean {
    const m = this._findMeasurement(measurementId);
    if (!m) return false;

    if (updates.comment !== undefined) m.comment = updates.comment;
    if (updates.units !== undefined) m.units = updates.units;
    if (updates.length !== undefined) m.length = updates.length;
    if (updates.width !== undefined) m.width = updates.width;
    if (updates.height !== undefined) m.height = updates.height;

    m.partial = computePartial(m.units, m.length, m.width, m.height);
    m.ifcGuids = extractIfcGuids(m.comment);
    m.ifcGuidPrefixes = extractIfcGuidPrefixes(m.comment);
    m.revitIds = extractRevitIds(m.comment);

    const colonIdx = measurementId.indexOf(":");
    const code = colonIdx >= 0 ? measurementId.substring(0, colonIdx) : measurementId;
    this.onTreeModified.trigger({ type: "measurement-updated", code, measurementId });
    return true;
  }

  /** Add a new measurement line to a concept. */
  addMeasurement(
    conceptCode: string,
    data: { comment?: string; units?: number; length?: number; width?: number; height?: number } = {},
  ): BC3MeasurementLine | null {
    const added = this.addMeasurements(conceptCode, [data]);
    return added[0] ?? null;
  }

  /**
   * Add multiple measurement lines in a single batch.
   * Triggers ONE onTreeModified event regardless of how many lines are added.
   */
  addMeasurements(
    conceptCode: string,
    items: Array<{ comment?: string; units?: number; length?: number; width?: number; height?: number }>,
  ): BC3MeasurementLine[] {
    if (!this._tree || items.length === 0) return [];
    const concept = this._tree.concepts.get(conceptCode);
    if (!concept) return [];

    const added: BC3MeasurementLine[] = [];
    for (const data of items) {
      const units = data.units ?? 0;
      const length = data.length ?? 0;
      const width = data.width ?? 0;
      const height = data.height ?? 0;
      const comment = data.comment ?? "";

      const line: BC3MeasurementLine = {
        id: `${conceptCode}:${concept.measurements.length}`,
        conceptCode,
        position: concept.measurements.length + 1,
        comment,
        units,
        length,
        width,
        height,
        partial: computePartial(units, length, width, height),
        ifcGuids: extractIfcGuids(comment),
        ifcGuidPrefixes: extractIfcGuidPrefixes(comment),
        revitIds: extractRevitIds(comment),
      };

      concept.measurements.push(line);
      this._tree.totalMeasurements++;
      added.push(line);
    }

    this.onTreeModified.trigger({ type: "measurement-added", code: conceptCode });
    return added;
  }

  /** Remove a measurement line. Re-indexes remaining measurements. */
  removeMeasurement(measurementId: string): boolean {
    if (!this._tree) return false;

    // Use lastIndexOf so concept codes containing ":" are handled correctly
    const colonIdx = measurementId.lastIndexOf(":");
    if (colonIdx < 0) return false;
    const conceptCode = measurementId.substring(0, colonIdx);
    const idx = parseInt(measurementId.substring(colonIdx + 1));

    const concept = this._tree.concepts.get(conceptCode);
    if (!concept || idx < 0 || idx >= concept.measurements.length) return false;

    concept.measurements.splice(idx, 1);
    this._tree.totalMeasurements--;

    // Re-index remaining measurements
    for (let i = 0; i < concept.measurements.length; i++) {
      const m = concept.measurements[i];
      m.id = `${conceptCode}:${i}`;
      m.position = i + 1;
    }

    this.onTreeModified.trigger({ type: "measurement-removed", code: conceptCode, measurementId });
    return true;
  }

  /** Serialize the current BC3 tree to FIEBDC-3/2016 text. */
  exportAsText(): string | null {
    if (!this._tree) return null;
    return serializeBC3(this._tree);
  }

  /** Export the BC3 tree to a downloadable .bc3 file */
  async exportToFile(suggestedName = "presupuesto_export.bc3"): Promise<void> {
    const text = this.exportAsText();
    if (!text) {
      console.warn("[Bc3Manager] exportToFile: no tree loaded");
      return;
    }

    const bytes = encodeToLatin1(text);
    const blob = new Blob([bytes], { type: "application/octet-stream" });
    const url = URL.createObjectURL(blob);

    // Strategy 1: File System Access API
    if ("showSaveFilePicker" in window) {
      try {
        const handle = await (window as any).showSaveFilePicker({
          suggestedName,
          types: [{ description: "BC3 File", accept: { "application/octet-stream": [".bc3"] } }],
        });
        const writable = await handle.createWritable();
        await writable.write(blob);
        await writable.close();
        URL.revokeObjectURL(url);
        return;
      } catch (e: any) {
        if (e.name === "AbortError") { URL.revokeObjectURL(url); return; }
        console.warn("[Bc3Manager] showSaveFilePicker failed, trying fallback:", e);
      }
    }

    // Strategy 2: Anchor click
    try {
      const link = document.createElement("a");
      link.href = url;
      link.download = suggestedName;
      link.style.display = "none";
      document.body.appendChild(link);
      link.click();
      setTimeout(() => { document.body.removeChild(link); URL.revokeObjectURL(url); }, 1000);
      return;
    } catch (e) {
      console.warn("[Bc3Manager] Anchor click failed:", e);
    }

    // Strategy 3: window.open fallback
    window.open(url, "_blank");
    setTimeout(() => URL.revokeObjectURL(url), 5000);
  }

  // ---------------------------------------------------------------------------
  // Private helpers
  // ---------------------------------------------------------------------------

  private _findMeasurement(measurementId: string): BC3MeasurementLine | null {
    if (!this._tree) return null;
    const colonIdx = measurementId.lastIndexOf(":");
    if (colonIdx < 0) return null;
    const conceptCode = measurementId.substring(0, colonIdx);
    const idx = parseInt(measurementId.substring(colonIdx + 1));
    const concept = this._tree.concepts.get(conceptCode);
    if (!concept || idx < 0 || idx >= concept.measurements.length) return null;
    return concept.measurements[idx];
  }
}

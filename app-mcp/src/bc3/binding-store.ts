import type { BC3BindingData } from "./types";

/** A binding between a BC3 measurement line and IFC elements */
export interface BC3Binding {
  /** Measurement line ID: "{conceptCode}:{index}" */
  measurementId: string;
  /** Parent concept code */
  conceptCode: string;
  /** Description/comment from the measurement line */
  description: string;
  /** Map of modelId → array of local IFC element IDs */
  elementIds: { [modelId: string]: number[] };
  /** Timestamp of when binding was created */
  createdAt: number;
}

/**
 * Store for BC3 ↔ IFC element bindings.
 * Provides bidirectional lookup.
 */
export class BC3BindingStore {
  /** Measurement ID → Binding */
  private bindings = new Map<string, BC3Binding>();

  /** Reverse index: "modelId:elementId" → Set of measurement IDs */
  private elementToMeasurements = new Map<string, Set<string>>();

  /** Create a binding between a measurement line and IFC elements */
  bind(
    measurementId: string,
    conceptCode: string,
    description: string,
    elementIds: { [modelId: string]: number[] },
  ): BC3Binding {
    // Remove existing binding for this measurement if any
    this.unbind(measurementId);

    const binding: BC3Binding = {
      measurementId,
      conceptCode,
      description,
      elementIds,
      createdAt: Date.now(),
    };

    this.bindings.set(measurementId, binding);

    // Update reverse index
    for (const [modelId, ids] of Object.entries(elementIds)) {
      for (const id of ids) {
        const key = `${modelId}:${id}`;
        if (!this.elementToMeasurements.has(key)) {
          this.elementToMeasurements.set(key, new Set());
        }
        this.elementToMeasurements.get(key)!.add(measurementId);
      }
    }

    return binding;
  }

  /** Remove a binding by measurement ID */
  unbind(measurementId: string): boolean {
    const binding = this.bindings.get(measurementId);
    if (!binding) return false;

    // Clean reverse index
    for (const [modelId, ids] of Object.entries(binding.elementIds)) {
      for (const id of ids) {
        const key = `${modelId}:${id}`;
        const set = this.elementToMeasurements.get(key);
        if (set) {
          set.delete(measurementId);
          if (set.size === 0) this.elementToMeasurements.delete(key);
        }
      }
    }

    this.bindings.delete(measurementId);
    return true;
  }

  /** Get binding for a measurement ID */
  getBinding(measurementId: string): BC3Binding | undefined {
    return this.bindings.get(measurementId);
  }

  /** Get all measurement IDs bound to a specific IFC element */
  getMeasurementsForElement(
    modelId: string,
    elementId: number,
  ): string[] {
    const key = `${modelId}:${elementId}`;
    const set = this.elementToMeasurements.get(key);
    return set ? Array.from(set) : [];
  }

  /** Check if a measurement has a binding */
  isBound(measurementId: string): boolean {
    return this.bindings.has(measurementId);
  }

  /** Get all bindings */
  getAllBindings(): BC3Binding[] {
    return Array.from(this.bindings.values());
  }

  /** Get total number of bindings */
  get size(): number {
    return this.bindings.size;
  }

  /** Serialize all bindings to JSON */
  toJSON(): object[] {
    return this.getAllBindings();
  }

  /** Restore bindings from JSON */
  fromJSON(data: object[]): void {
    this.bindings.clear();
    this.elementToMeasurements.clear();

    for (const item of data) {
      const b = item as BC3Binding;
      this.bind(b.measurementId, b.conceptCode, b.description, b.elementIds);
    }
  }

  /** Get BC3 binding data for writing to IFC */
  getBindingData(measurementId: string): BC3BindingData | null {
    const binding = this.bindings.get(measurementId);
    if (!binding) return null;

    return {
      measurementId: binding.measurementId,
      conceptCode: binding.conceptCode,
      conceptSummary: binding.description,
      unit: "",
      partial: 0,
      comment: binding.description,
    };
  }
}

/** Global singleton binding store */
export const bindingStore = new BC3BindingStore();

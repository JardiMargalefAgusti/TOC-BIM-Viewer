/** BC3 (FIEBDC) file format types */

/** A single measurement line within a concept */
export interface BC3MeasurementLine {
  /** Unique ID: "{conceptCode}:{index}" */
  id: string;
  /** Parent concept code */
  conceptCode: string;
  /** Line position/number */
  position: number;
  /** Comment/description of this measurement line */
  comment: string;
  /** Number of units */
  units: number;
  /** Length dimension */
  length: number;
  /** Width dimension */
  width: number;
  /** Height dimension */
  height: number;
  /** Computed partial result (units * length * width * height, or custom formula) */
  partial: number;
  /** IFC GlobalIds extracted from the comment (full 22-char base64 GUIDs) */
  ifcGuids: string[];
  /** IFC GlobalId prefixes (8-char truncated GUIDs from ECOB5D exporter) */
  ifcGuidPrefixes?: string[];
  /** Revit Element IDs extracted from the comment (numeric IDs preceding #prefix) */
  revitIds?: string[];
}

/** A concept (chapter, item, or basic unit) in the BC3 tree */
export interface BC3Concept {
  /** Concept code (unique identifier) */
  code: string;
  /** Unit of measurement (e.g., "m3", "ud", "ml", "kg") */
  unit: string;
  /** Short summary/description */
  summary: string;
  /** Unit price */
  price: number;
  /** Long text description (from ~T record) */
  description: string;
  /** Child concepts (from ~D decomposition) */
  children: BC3ConceptChild[];
  /** Measurement lines (from ~M record) */
  measurements: BC3MeasurementLine[];
  /** Concept type: root, chapter, item, or basic */
  type: "root" | "chapter" | "item" | "basic";
}

/** A child reference in a decomposition */
export interface BC3ConceptChild {
  /** Child concept code */
  code: string;
  /** Factor/quantity of this child in the parent */
  factor: number;
  /** Yield/performance factor */
  yield: number;
}

/** The parsed BC3 tree structure */
export interface BC3Tree {
  /** FIEBDC version string */
  version: string;
  /** Root concept (the project) */
  root: BC3Concept | null;
  /** Flat map of all concepts by code for quick lookup */
  concepts: Map<string, BC3Concept>;
  /** Total number of concepts */
  totalConcepts: number;
  /** Total number of measurement lines */
  totalMeasurements: number;
}

/** BC3 data ready for binding to IFC elements */
export interface BC3BindingData {
  measurementId: string;
  conceptCode: string;
  conceptSummary: string;
  unit: string;
  partial: number;
  comment: string;
}

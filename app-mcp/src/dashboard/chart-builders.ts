import type { BC3Tree, BC3Concept } from "../bc3/types";

export type ChartMode = "cost" | "units";

// Color palette for chapters
const CHAPTER_COLORS = [
  "#6528d7", "#4fc3f7", "#81c784", "#ffb74d", "#ef5350",
  "#ab47bc", "#26a69a", "#ff7043", "#5c6bc0", "#66bb6a",
  "#ffa726", "#ec407a", "#29b6f6", "#9ccc65", "#8d6e63",
];

function getChapterColor(index: number): string {
  return CHAPTER_COLORS[index % CHAPTER_COLORS.length];
}

// ---------------------------------------------------------------------------
// Iterative tree traversal helpers (no recursion → no stack overflow)
// ---------------------------------------------------------------------------

/** Collect all descendant concepts iteratively (BFS), skipping cycles. */
function collectDescendants(root: BC3Concept, tree: BC3Tree): BC3Concept[] {
  const result: BC3Concept[] = [];
  const visited = new Set<string>();
  const queue: BC3Concept[] = [root];
  while (queue.length > 0) {
    const concept = queue.shift()!;
    if (visited.has(concept.code)) continue;
    visited.add(concept.code);
    result.push(concept);
    for (const child of concept.children) {
      const c = tree.concepts.get(child.code);
      if (c && !visited.has(c.code)) queue.push(c);
    }
  }
  return result;
}

/** Get total cost of a concept (iterative). Leaf nodes: qty × price. */
function getConceptTotalCost(concept: BC3Concept, tree: BC3Tree): number {
  let total = 0;
  for (const c of collectDescendants(concept, tree)) {
    if (c.measurements.length > 0) {
      const qty = c.measurements.reduce((s, m) => s + m.partial, 0);
      total += qty * c.price;
    }
  }
  return total;
}

/** Get total quantity of measurements (iterative). */
function getConceptTotalUnits(concept: BC3Concept, tree: BC3Tree): number {
  let total = 0;
  for (const c of collectDescendants(concept, tree)) {
    total += c.measurements.reduce((s, m) => s + m.partial, 0);
  }
  return total;
}

/** Count measurement lines iteratively. */
function countMeasurements(concept: BC3Concept, tree: BC3Tree): { total: number; withGuids: number } {
  let total = 0;
  let withGuids = 0;
  for (const c of collectDescendants(concept, tree)) {
    total += c.measurements.length;
    withGuids += c.measurements.filter(m =>
      m.ifcGuids.length > 0 ||
      (m.ifcGuidPrefixes && m.ifcGuidPrefixes.length > 0) ||
      (m.revitIds && m.revitIds.length > 0)
    ).length;
  }
  return { total, withGuids };
}

/** Collect all ifcGuids from a concept (iterative) — full 22-char GUIDs */
export function collectConceptGuids(concept: BC3Concept, tree: BC3Tree): string[] {
  const guids: string[] = [];
  for (const c of collectDescendants(concept, tree)) {
    for (const m of c.measurements) guids.push(...m.ifcGuids);
  }
  return guids;
}

/** Collect all ifcGuidPrefixes from a concept (iterative) — 8-char truncated GUIDs */
export function collectConceptGuidPrefixes(concept: BC3Concept, tree: BC3Tree): string[] {
  const prefixes: string[] = [];
  for (const c of collectDescendants(concept, tree)) {
    for (const m of c.measurements) {
      if (m.ifcGuidPrefixes) prefixes.push(...m.ifcGuidPrefixes);
    }
  }
  return prefixes;
}

/** Collect all revitIds from a concept (iterative) — numeric Revit Element IDs */
export function collectConceptRevitIds(concept: BC3Concept, tree: BC3Tree): string[] {
  const ids: string[] = [];
  for (const c of collectDescendants(concept, tree)) {
    for (const m of c.measurements) {
      if (m.revitIds) ids.push(...m.revitIds);
    }
  }
  return ids;
}

// ---------------------------------------------------------------------------
// Chapter data & chart builders
// ---------------------------------------------------------------------------

export interface ChapterData {
  code: string;
  summary: string;
  cost: number;
  units: number;
  color: string;
  measurementCount: number;
  boundCount: number;
}

/** Get chapter-level data for charts */
export function getChapterData(tree: BC3Tree): ChapterData[] {
  if (!tree.root) return [];
  return tree.root.children.map((childRef, i) => {
    const chapter = tree.concepts.get(childRef.code);
    if (!chapter) return null;
    const cost = getConceptTotalCost(chapter, tree);
    const units = getConceptTotalUnits(chapter, tree);
    const { total, withGuids } = countMeasurements(chapter, tree);
    return {
      code: chapter.code,
      summary: chapter.summary,
      cost,
      units,
      color: getChapterColor(i),
      measurementCount: total,
      boundCount: withGuids,
    };
  }).filter(Boolean) as ChapterData[];
}

/** Detect if budget has meaningful costs */
export function hasCosts(tree: BC3Tree): boolean {
  const chapters = getChapterData(tree);
  return chapters.some(c => c.cost > 0);
}

/** Build horizontal bar chart data */
export function buildChapterBarsData(tree: BC3Tree, mode: ChartMode) {
  const chapters = getChapterData(tree);
  const useCost = mode === "cost";
  return {
    labels: chapters.map(c => `${c.code} ${c.summary}`.substring(0, 25)),
    codes: chapters.map(c => c.code),
    data: chapters.map(c => useCost ? c.cost : c.units),
    colors: chapters.map(c => c.color),
    suffix: useCost ? " €" : " ud",
  };
}

/** Build doughnut data */
export function buildDistributionData(tree: BC3Tree, mode: ChartMode) {
  const chapters = getChapterData(tree);
  const useCost = mode === "cost";
  const values = chapters.map(c => useCost ? c.cost : c.units);
  const total = values.reduce((s, v) => s + v, 0);
  return {
    labels: chapters.map(c => `${c.code} ${c.summary}`.substring(0, 20)),
    codes: chapters.map(c => c.code),
    data: values,
    colors: chapters.map(c => c.color),
    total,
    suffix: useCost ? " €" : " ud",
  };
}

/** Build stacked bar: bound vs unbound measurements per chapter */
export function buildCoverageData(tree: BC3Tree) {
  const chapters = getChapterData(tree);
  return {
    labels: chapters.map(c => c.code),
    codes: chapters.map(c => c.code),
    bound: chapters.map(c => c.boundCount),
    unbound: chapters.map(c => c.measurementCount - c.boundCount),
  };
}

/**
 * Build sub-chapter breakdown data.
 * For each top-level chapter, returns its direct sub-chapters with costs.
 */
export interface SubChapterData {
  parentCode: string;
  parentSummary: string;
  subChapters: Array<{
    code: string;
    summary: string;
    cost: number;
    color: string;
  }>;
}

export function buildSubChapterBreakdown(tree: BC3Tree): SubChapterData[] {
  if (!tree.root) return [];
  return tree.root.children.map((childRef, i) => {
    const chapter = tree.concepts.get(childRef.code);
    if (!chapter) return null;
    const subChapters = chapter.children.map((subRef, j) => {
      const sub = tree.concepts.get(subRef.code);
      if (!sub) return null;
      return {
        code: sub.code,
        summary: sub.summary,
        cost: getConceptTotalCost(sub, tree),
        color: getChapterColor(i * 4 + j),
      };
    }).filter(Boolean) as SubChapterData["subChapters"];
    return {
      parentCode: chapter.code,
      parentSummary: chapter.summary,
      subChapters,
    };
  }).filter(Boolean) as SubChapterData[];
}

/** Build budget summary for MCP tool */
export function buildBudgetSummary(tree: BC3Tree) {
  const chapters = getChapterData(tree);
  const total = chapters.reduce((s, c) => s + c.cost, 0);
  const totalMeasurements = chapters.reduce((s, c) => s + c.measurementCount, 0);
  const totalBound = chapters.reduce((s, c) => s + c.boundCount, 0);
  return {
    rootCode: tree.root?.code ?? "",
    totalConcepts: tree.totalConcepts,
    totalMeasurements,
    totalBound,
    total,
    coveragePercent: totalMeasurements > 0 ? Math.round((totalBound / totalMeasurements) * 100) : 0,
    chapters: chapters.map(c => ({
      code: c.code,
      summary: c.summary,
      cost: c.cost,
      units: c.units,
      percentage: total > 0 ? Math.round((c.cost / total) * 1000) / 10 : 0,
      measurementCount: c.measurementCount,
      boundCount: c.boundCount,
    })),
  };
}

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

/** Get total cost of a concept (recursive) */
function getConceptTotalCost(concept: BC3Concept, tree: BC3Tree): number {
  if (concept.measurements.length > 0) {
    const totalQty = concept.measurements.reduce((sum, m) => sum + m.partial, 0);
    return totalQty * concept.price;
  }
  let total = 0;
  for (const child of concept.children) {
    const childConcept = tree.concepts.get(child.code);
    if (childConcept) total += getConceptTotalCost(childConcept, tree);
  }
  return total;
}

/** Get total quantity of measurements (recursive) */
function getConceptTotalUnits(concept: BC3Concept, tree: BC3Tree): number {
  let total = concept.measurements.reduce((sum, m) => sum + m.partial, 0);
  for (const child of concept.children) {
    const childConcept = tree.concepts.get(child.code);
    if (childConcept) total += getConceptTotalUnits(childConcept, tree);
  }
  return total;
}

/** Count all measurement lines recursively */
function countMeasurements(concept: BC3Concept, tree: BC3Tree): { total: number; withGuids: number } {
  let total = concept.measurements.length;
  let withGuids = concept.measurements.filter(m => m.ifcGuids.length > 0).length;
  for (const child of concept.children) {
    const childConcept = tree.concepts.get(child.code);
    if (childConcept) {
      const sub = countMeasurements(childConcept, tree);
      total += sub.total;
      withGuids += sub.withGuids;
    }
  }
  return { total, withGuids };
}

/** Collect all ifcGuids from a concept (recursive) */
export function collectConceptGuids(concept: BC3Concept, tree: BC3Tree): string[] {
  const guids: string[] = [];
  for (const m of concept.measurements) guids.push(...m.ifcGuids);
  for (const child of concept.children) {
    const childConcept = tree.concepts.get(child.code);
    if (childConcept) guids.push(...collectConceptGuids(childConcept, tree));
  }
  return guids;
}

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

/** Build budget summary for MCP tool */
export function buildBudgetSummary(tree: BC3Tree) {
  const chapters = getChapterData(tree);
  const total = chapters.reduce((s, c) => s + c.cost, 0);
  const totalMeasurements = chapters.reduce((s, c) => s + c.measurementCount, 0);
  const totalBound = chapters.reduce((s, c) => s + c.boundCount, 0);
  return {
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

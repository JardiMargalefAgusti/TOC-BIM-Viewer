/**
 * Chart → BIM interaction: click on chart segment → highlight + isolate + focus.
 * Uses resolveAllStrategies for reliable GUID/prefix/revitId resolution.
 * Optimized for large BC3 trees: caps resolution at MAX_GUIDS to stay responsive.
 */
import * as OBC from "@thatopen/components";
import * as OBF from "@thatopen/components-front";
import type { BC3Tree } from "../bc3/types";
import { collectConceptGuids, collectConceptGuidPrefixes, collectConceptRevitIds } from "./chart-builders";
import { resolveAllStrategies } from "./guid-resolver";

/** Max GUIDs to resolve at once to prevent browser freezes on large chapters */
const MAX_GUIDS = 2000;

/**
 * When a chart segment is clicked, highlight + isolate + focus ALL corresponding IFC elements.
 */
export async function onChartSegmentClick(
  conceptCode: string,
  tree: BC3Tree,
  components: OBC.Components,
): Promise<void> {
  const concept = tree.concepts.get(conceptCode);
  if (!concept) return;

  // Collect and deduplicate all IFC IDs from this concept and its children
  let allGuids = [...new Set(collectConceptGuids(concept, tree))];
  let allPrefixes = [...new Set(collectConceptGuidPrefixes(concept, tree))];
  let allRevitIds = [...new Set(collectConceptRevitIds(concept, tree))];

  if (allGuids.length === 0 && allPrefixes.length === 0 && allRevitIds.length === 0) return;

  // Cap to prevent freezing on large chapters (61K+ GUIDs)
  let capped = false;
  if (allGuids.length > MAX_GUIDS) {
    console.log(`[Dashboard] Capping ${allGuids.length} GUIDs to ${MAX_GUIDS} for concept ${conceptCode}`);
    allGuids = allGuids.slice(0, MAX_GUIDS);
    capped = true;
  }
  if (allPrefixes.length > MAX_GUIDS) {
    allPrefixes = allPrefixes.slice(0, MAX_GUIDS);
    capped = true;
  }
  if (allRevitIds.length > MAX_GUIDS) {
    allRevitIds = allRevitIds.slice(0, MAX_GUIDS);
    capped = true;
  }

  // Resolve using cascading strategy: GUIDs → prefixes → Revit IDs
  const modelIdMap = await resolveAllStrategies(components, allGuids, allPrefixes, allRevitIds);

  const totalElements = Object.values(modelIdMap).reduce((sum, set) => sum + set.size, 0);
  if (totalElements === 0) {
    console.warn(`[Dashboard] No IFC elements found for concept ${conceptCode}`);
    return;
  }

  console.log(`[Dashboard] Highlighting ${totalElements} elements for concept ${conceptCode}${capped ? " (capped)" : ""}`);

  // Highlight + isolate in parallel
  const highlighter = components.get(OBF.Highlighter);
  const hider = components.get(OBC.Hider);
  await Promise.all([
    highlighter.highlightByID("select", modelIdMap as any),
    hider.isolate(modelIdMap as any),
  ]);

  // Focus camera on the isolated elements
  const worlds = components.get(OBC.Worlds);
  const world = worlds.list.values().next().value;
  if (world?.camera) {
    await (world.camera as any).fitToItems?.(modelIdMap);
  }
}

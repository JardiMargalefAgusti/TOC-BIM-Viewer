/**
 * Chart → BIM interaction: click on chart segment → highlight + isolate + focus.
 * Uses guid-resolver for unified GUID resolution (works with IFC + .frags).
 */
import * as OBC from "@thatopen/components";
import * as OBF from "@thatopen/components-front";
import type { BC3Tree } from "../bc3/types";
import { collectConceptGuids } from "./chart-builders";
import { resolveGuidsForAllModels } from "./guid-resolver";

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

  // Collect and deduplicate all IFC GUIDs from this concept and its children
  const allGuids = collectConceptGuids(concept, tree);
  const uniqueGuids = [...new Set(allGuids)];
  if (uniqueGuids.length === 0) return;

  // Resolve GUIDs to localIds across all loaded models
  const modelIdMap = await resolveGuidsForAllModels(components, uniqueGuids);

  const totalElements = Object.values(modelIdMap).reduce((sum, set) => sum + set.size, 0);
  if (totalElements === 0) {
    console.warn(`[Dashboard] No IFC elements found for concept ${conceptCode} (${uniqueGuids.length} GUIDs)`);
    return;
  }

  console.log(`[Dashboard] Highlighting ${totalElements} elements for concept ${conceptCode}`);

  // Highlight all elements
  const highlighter = components.get(OBF.Highlighter);
  await highlighter.highlightByID("select", modelIdMap);

  // Isolate: hide all, then show only selected (sequential to avoid race condition)
  const hider = components.get(OBC.Hider);
  await hider.set(false);
  await hider.set(true, modelIdMap);

  // Focus camera on the isolated elements
  const worlds = components.get(OBC.Worlds);
  const world = worlds.list.values().next().value;
  if (world?.camera instanceof OBC.SimpleCamera) {
    await world.camera.fitToItems(modelIdMap);
  }
}

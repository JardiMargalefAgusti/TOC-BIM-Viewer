/**
 * Unified GUID → localId resolution module.
 * Works with both IFC models (via getLocalIdsByGuids) and .frags models (via element scan).
 * Caches results per model for instant subsequent lookups.
 */
import * as OBC from "@thatopen/components";

// Cache: modelId → Map<guid, localId>
const guidCache = new Map<string, Map<string, number>>();

/**
 * Build a GUID→localId map for a model by scanning all elements.
 * Result is cached for the lifetime of the model.
 */
async function buildGuidMap(modelId: string, model: any): Promise<Map<string, number>> {
  if (guidCache.has(modelId)) return guidCache.get(modelId)!;

  console.log(`[GuidResolver] Building GUID map for model ${modelId}...`);
  const map = new Map<string, number>();

  try {
    // Collect all localIds from the model
    const allIds: number[] = [];
    const cats = model.getItemsOfCategories?.();
    if (cats) {
      for (const [, ids] of cats) {
        if (ids) {
          for (const id of ids) allIds.push(id);
        }
      }
    }

    if (allIds.length === 0) {
      guidCache.set(modelId, map);
      return map;
    }

    // Scan in batches to extract GlobalId attribute
    const batchSize = 500;
    for (let i = 0; i < allIds.length; i += batchSize) {
      const batch = allIds.slice(i, i + batchSize);
      try {
        const batchData = await model.getItemsData(batch, {
          attributesDefault: false,
          attributes: ["GlobalId"],
        });
        for (let j = 0; j < batchData.length; j++) {
          const data = batchData[j];
          if (!data) continue;
          const gid = data.GlobalId;
          if (gid) {
            const guidStr = typeof gid === "string" ? gid
              : gid?.value !== undefined ? String(gid.value)
              : null;
            if (guidStr) {
              map.set(guidStr, batch[j]);
            }
          }
        }
      } catch {
        // Batch failed, skip
      }
    }
  } catch (err) {
    console.warn(`[GuidResolver] Error building GUID map for ${modelId}:`, err);
  }

  console.log(`[GuidResolver] GUID map built: ${map.size} entries for model ${modelId}`);
  guidCache.set(modelId, map);
  return map;
}

/**
 * Resolve GUIDs to localIds for a single model.
 * Strategy 1: getLocalIdsByGuids (fast, IFC models)
 * Strategy 2: scan via getItemsData cache (fragments)
 */
export async function resolveGuids(
  modelId: string,
  model: any,
  guids: string[],
): Promise<number[]> {
  // Strategy 1: Direct API (IFC models)
  try {
    if (typeof model.getLocalIdsByGuids === "function") {
      const rawIds = await model.getLocalIdsByGuids(guids);
      if (rawIds) {
        const found = rawIds.filter((id: any) => id !== null && id !== undefined) as number[];
        if (found.length > 0) return found;
      }
    }
  } catch { /* not available or failed */ }

  // Strategy 2: Cached GUID map (fragments)
  const guidMap = await buildGuidMap(modelId, model);
  const guidSet = new Set(guids);
  const result: number[] = [];
  for (const [guid, localId] of guidMap) {
    if (guidSet.has(guid)) result.push(localId);
  }
  return result;
}

/**
 * Resolve GUIDs to localIds across ALL loaded models.
 * Returns a modelIdMap ready for highlighter/hider.
 */
export async function resolveGuidsForAllModels(
  components: OBC.Components,
  guids: string[],
): Promise<{ [modelId: string]: Set<number> }> {
  const fragments = components.get(OBC.FragmentsManager);
  const modelIdMap: { [modelId: string]: Set<number> } = {};

  for (const [modelId, model] of fragments.list) {
    try {
      const localIds = await resolveGuids(modelId, model, guids);
      if (localIds.length > 0) {
        modelIdMap[modelId] = new Set(localIds);
      }
    } catch {
      // Model may not have these GUIDs
    }
  }

  return modelIdMap;
}

/** Clear the GUID cache (call when models change) */
export function clearGuidCache(): void {
  guidCache.clear();
}

/**
 * Pre-load the GUID cache for a model in background.
 * Call this when a model is loaded so the cache is ready before user interaction.
 */
export async function preloadGuidCache(modelId: string, model: any): Promise<void> {
  clearGuidCache();
  await buildGuidMap(modelId, model);
}

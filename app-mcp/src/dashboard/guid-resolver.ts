/**
 * Unified GUID → localId resolution module.
 * Delegates to FragmentsManager.guidsToModelIdMap() for reliable resolution.
 *
 * Extended to support:
 * - Full 22-char IFC GlobalIds (exact match via guidsToModelIdMap)
 * - 8-char truncated GUID prefixes (prefix match against pre-built index)
 * - Revit Element IDs (Tag attribute match against pre-built index)
 *
 * Performance: prefix and Revit-ID indices are built once at model load and
 * reused for all subsequent resolution calls.
 */
import * as OBC from "@thatopen/components";

// ---------------------------------------------------------------------------
// Pre-built indices (populated once per model, reused on every click)
// ---------------------------------------------------------------------------

/** prefix8 → Set of full 22-char GUIDs across all models */
const prefixIndex = new Map<string, Set<string>>();
/** modelId → (revitIdTag → Set<localId>) */
const revitIdIndex = new Map<string, Map<string, Set<number>>>();
/** Track which models have been indexed */
const indexedModels = new Set<string>();

// ---------------------------------------------------------------------------
// Strategy 1: Full 22-char GUIDs
// ---------------------------------------------------------------------------

export async function resolveGuidsForAllModels(
  components: OBC.Components,
  guids: string[],
): Promise<{ [modelId: string]: Set<number> }> {
  const fragments = components.get(OBC.FragmentsManager);

  // Check if guidsToModelIdMap exists
  if (typeof (fragments as any).guidsToModelIdMap !== "function") {
    console.error("[GuidResolver] guidsToModelIdMap is NOT a function on FragmentsManager!");
    console.log("[GuidResolver] Available methods:", Object.getOwnPropertyNames(Object.getPrototypeOf(fragments)).filter(k => k !== "constructor").slice(0, 20));
    // Fallback: manual resolution via globalToLocalIDs
    return manualGuidResolve(fragments, guids);
  }

  try {
    const rawMap = await (fragments as any).guidsToModelIdMap(guids);
    const result: { [modelId: string]: Set<number> } = {};
    for (const [modelId, ids] of Object.entries(rawMap)) {
      const idSet = ids as Set<number>;
      if (idSet.size > 0) result[modelId] = idSet;
    }
    if (Object.keys(result).length === 0 && guids.length > 0) {
      console.warn(`[GuidResolver] guidsToModelIdMap returned 0 matches for ${guids.length} GUIDs. Sample:`, guids.slice(0, 3));
      // Try manual fallback
      return manualGuidResolve(fragments, guids);
    }
    return result;
  } catch (err) {
    console.warn("[GuidResolver] guidsToModelIdMap failed:", err);
    return manualGuidResolve(fragments, guids);
  }
}

/** Fallback: resolve GUIDs by iterating globalToLocalIDs maps directly */
function manualGuidResolve(
  fragments: OBC.FragmentsManager,
  guids: string[],
): { [modelId: string]: Set<number> } {
  const guidSet = new Set(guids);
  const result: { [modelId: string]: Set<number> } = {};
  let totalScanned = 0;

  // Try fragments.list (model objects)
  for (const [modelId, model] of fragments.list) {
    const guidMap = (model as any).globalToLocalIDs as Map<string, number> | undefined;
    if (!guidMap) continue;
    totalScanned += guidMap.size;
    const matching = new Set<number>();
    for (const [guid, localId] of guidMap) {
      if (guidSet.has(guid)) matching.add(localId);
    }
    if (matching.size > 0) result[modelId] = matching;
  }

  // Also try fragments.groups (may differ from list)
  if (Object.keys(result).length === 0) {
    for (const [groupId, group] of (fragments as any).groups ?? []) {
      const guidMap = (group as any).globalToLocalIDs as Map<string, number> | undefined;
      if (!guidMap) continue;
      totalScanned += guidMap.size;
      const matching = new Set<number>();
      for (const [guid, localId] of guidMap) {
        if (guidSet.has(guid)) matching.add(localId);
      }
      if (matching.size > 0) result[groupId] = matching;
    }
  }

  const total = Object.values(result).reduce((s, set) => s + set.size, 0);
  console.log(`[GuidResolver] Manual resolve: ${total} matches from ${totalScanned} total GUIDs across models`);
  return result;
}

// ---------------------------------------------------------------------------
// Strategy 2: 8-char GUID prefixes (uses pre-built index)
// ---------------------------------------------------------------------------

export async function resolveGuidPrefixesForAllModels(
  components: OBC.Components,
  prefixes: string[],
): Promise<{ [modelId: string]: Set<number> }> {
  if (prefixes.length === 0) return {};

  // Ensure index is built
  ensurePrefixIndex(components);

  const matchingGuids: string[] = [];
  for (const prefix of prefixes) {
    const fullGuids = prefixIndex.get(prefix);
    if (fullGuids) matchingGuids.push(...fullGuids);
  }

  if (matchingGuids.length === 0) {
    return {};
  }

  console.log(`[GuidResolver] Resolved ${matchingGuids.length} full GUID(s) from ${prefixes.length} prefix(es)`);
  return resolveGuidsForAllModels(components, matchingGuids);
}

/** Build prefix index for all models not yet indexed */
function ensurePrefixIndex(components: OBC.Components): void {
  const fragments = components.get(OBC.FragmentsManager);
  for (const [groupId, group] of (fragments as any).groups) {
    if (indexedModels.has(`prefix:${groupId}`)) continue;
    indexedModels.add(`prefix:${groupId}`);

    const guidMap = (group as any).globalToLocalIDs as Map<string, number> | undefined;
    if (!guidMap) continue;

    for (const fullGuid of guidMap.keys()) {
      const prefix8 = fullGuid.substring(0, 8);
      if (!prefixIndex.has(prefix8)) prefixIndex.set(prefix8, new Set());
      prefixIndex.get(prefix8)!.add(fullGuid);
    }
    console.log(`[GuidResolver] Prefix index built for "${groupId}" (${guidMap.size} GUIDs)`);
  }
}

// ---------------------------------------------------------------------------
// Strategy 3: Revit Element IDs via Tag attribute (uses pre-built index)
// ---------------------------------------------------------------------------

export async function resolveRevitIdsForAllModels(
  components: OBC.Components,
  revitIds: string[],
): Promise<{ [modelId: string]: Set<number> }> {
  if (revitIds.length === 0) return {};

  // Ensure index is built
  await ensureRevitIdIndex(components);

  const revitIdSet = new Set(revitIds);
  const result: { [modelId: string]: Set<number> } = {};

  for (const [modelId, tagMap] of revitIdIndex) {
    const matchingIds = new Set<number>();
    for (const rid of revitIdSet) {
      const localIds = tagMap.get(rid);
      if (localIds) {
        for (const lid of localIds) matchingIds.add(lid);
      }
    }
    if (matchingIds.size > 0) result[modelId] = matchingIds;
  }

  if (Object.keys(result).length > 0) {
    const total = Object.values(result).reduce((s, set) => s + set.size, 0);
    console.log(`[GuidResolver] Resolved ${total} element(s) from ${revitIds.length} Revit ID(s)`);
  }

  return result;
}

/** Build Revit ID (Tag) index for all models not yet indexed */
async function ensureRevitIdIndex(components: OBC.Components): Promise<void> {
  const fragments = components.get(OBC.FragmentsManager);

  for (const [groupId, group] of (fragments as any).groups) {
    if (indexedModels.has(`revit:${groupId}`)) continue;
    indexedModels.add(`revit:${groupId}`);

    try {
      const guidMap = (group as any).globalToLocalIDs as Map<string, number> | undefined;
      if (!guidMap || guidMap.size === 0) continue;

      const allLocalIds = [...guidMap.values()];
      const tagMap = new Map<string, Set<number>>();
      const CHUNK = 500;

      for (let i = 0; i < allLocalIds.length; i += CHUNK) {
        const chunk = allLocalIds.slice(i, i + CHUNK);
        try {
          const data = await (group as any).getItemsData(chunk, {
            attributesDefault: false,
            attributes: ["Tag"],
          });
          if (!data) continue;
          for (let j = 0; j < chunk.length; j++) {
            const tag = data[j]?.Tag?.value ?? data[j]?.Tag;
            if (tag) {
              const tagStr = String(tag);
              if (!tagMap.has(tagStr)) tagMap.set(tagStr, new Set());
              tagMap.get(tagStr)!.add(chunk[j]);
            }
          }
        } catch { /* skip chunk */ }
      }

      if (tagMap.size > 0) {
        revitIdIndex.set(groupId, tagMap);
        console.log(`[GuidResolver] Revit ID index built for "${groupId}" (${tagMap.size} unique tags)`);
      }
    } catch (err) {
      console.warn(`[GuidResolver] Error building Revit ID index for ${groupId}:`, err);
    }
  }
}

// ---------------------------------------------------------------------------
// Combined resolver
// ---------------------------------------------------------------------------

/**
 * Combined resolver: tries all applicable strategies in parallel,
 * merges results. Falls back to sequential if only one strategy applies.
 */
export async function resolveAllStrategies(
  components: OBC.Components,
  guids: string[],
  prefixes: string[],
  revitIds: string[],
): Promise<{ [modelId: string]: Set<number> }> {
  // Strategy 1: exact 22-char GUIDs (fastest — try first)
  if (guids.length > 0) {
    const result = await resolveGuidsForAllModels(components, guids);
    if (Object.keys(result).length > 0) return result;
  }

  // If Strategy 1 found nothing, run Strategy 2 and 3 in parallel
  const promises: Promise<{ [modelId: string]: Set<number> }>[] = [];
  if (prefixes.length > 0) promises.push(resolveGuidPrefixesForAllModels(components, prefixes));
  if (revitIds.length > 0) promises.push(resolveRevitIdsForAllModels(components, revitIds));

  if (promises.length === 0) return {};

  const results = await Promise.all(promises);

  // Merge all results
  const merged: { [modelId: string]: Set<number> } = {};
  for (const res of results) {
    for (const [modelId, ids] of Object.entries(res)) {
      if (!merged[modelId]) merged[modelId] = new Set();
      for (const id of ids) merged[modelId].add(id);
    }
  }
  return merged;
}

/** Clear all caches and indices (call when models change) */
export function clearGuidCache(): void {
  prefixIndex.clear();
  revitIdIndex.clear();
  indexedModels.clear();
}

/**
 * Pre-load indices for a model in background.
 * Builds the prefix index immediately (fast, synchronous map scan).
 * Revit ID index is built lazily on first use (requires async getItemsData).
 */
export async function preloadGuidCache(modelId: string, _model: any): Promise<void> {
  // Prefix index will be built on first resolution call
  // (ensurePrefixIndex checks which models need indexing)
  console.log(`[GuidResolver] Model "${modelId}" ready for GUID resolution`);
}

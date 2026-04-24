/**
 * Persistence of geo-reference configuration per project — localStorage only.
 *
 * (Adapted from Bc3-TOC-Builder which had a platform-storage cascade for sandbox iframes.
 * In standalone app-mcp we don't run inside a sandboxed iframe, so localStorage suffices.)
 */

import type { ModelGeoRef } from "./types";

const STORAGE_KEY_PREFIX = "app-mcp-cesium-georef-";

function lsKey(projectId: string | null | undefined): string {
  return STORAGE_KEY_PREFIX + (projectId ?? "default");
}

export interface StoredGeoRef {
  origin: {
    latitude: number;
    longitude: number;
    height: number;
  };
  heading: number;
  heightOffset: number;
  eastOffset: number;
  northOffset: number;
  savedAt: string;
  source: "manual" | "auto";
}

function toStoredGeoRef(georef: ModelGeoRef, source: "manual" | "auto"): StoredGeoRef {
  return {
    origin: {
      latitude: georef.origin.latitude,
      longitude: georef.origin.longitude,
      height: georef.origin.height,
    },
    heading: georef.heading,
    heightOffset: georef.heightOffset,
    eastOffset: georef.eastOffset,
    northOffset: georef.northOffset,
    savedAt: new Date().toISOString(),
    source,
  };
}

function migrate(parsed: Partial<StoredGeoRef> | null | undefined): StoredGeoRef | null {
  if (
    !parsed ||
    typeof parsed.origin?.latitude !== "number" ||
    typeof parsed.origin?.longitude !== "number"
  ) {
    return null;
  }
  return {
    origin: parsed.origin,
    heading: parsed.heading ?? 0,
    heightOffset: parsed.heightOffset ?? 0,
    eastOffset: parsed.eastOffset ?? 0,
    northOffset: parsed.northOffset ?? 0,
    savedAt: parsed.savedAt ?? new Date().toISOString(),
    source: parsed.source ?? "manual",
  };
}

/** Save the current georef to localStorage. */
export async function saveGeoRef(
  projectId: string | null | undefined,
  georef: ModelGeoRef,
  source: "manual" | "auto" = "manual",
): Promise<boolean> {
  const payload = toStoredGeoRef(georef, source);
  try {
    localStorage.setItem(lsKey(projectId), JSON.stringify(payload));
    console.log(`[GeoRefStorage] Saved to localStorage for "${projectId ?? "default"}"`);
    return true;
  } catch (err) {
    console.warn("[GeoRefStorage] localStorage save failed:", err);
    return false;
  }
}

/** Load a previously-saved georef from localStorage. */
export async function loadGeoRef(
  projectId: string | null | undefined,
): Promise<StoredGeoRef | null> {
  try {
    const raw = localStorage.getItem(lsKey(projectId));
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<StoredGeoRef>;
    const migrated = migrate(parsed);
    if (migrated) {
      console.log(`[GeoRefStorage] Loaded from localStorage for "${projectId ?? "default"}"`);
      return migrated;
    }
  } catch (err) {
    console.warn("[GeoRefStorage] localStorage load failed:", err);
  }
  return null;
}

/** Delete the stored georef from localStorage. */
export async function clearGeoRef(
  projectId: string | null | undefined,
): Promise<void> {
  try {
    localStorage.removeItem(lsKey(projectId));
  } catch { /* ignore */ }
  console.log(`[GeoRefStorage] Cleared for "${projectId ?? "default"}"`);
}

import * as OBC from "@thatopen/components";
import { ifcDMSToDecimal } from "../CesiumBridge/src/coordinate-utils";
import type { GeoLocation } from "../CesiumBridge/src/types";
import type { ModelGeoPlacement } from "./src/types";

/**
 * GeoLocator — Extracts and manages geographic locations for loaded BIM models.
 *
 * Reads IfcSite RefLatitude/RefLongitude from model properties when a model
 * is loaded, and allows manual override for models without coordinates.
 */
export class GeoLocator extends OBC.Component implements OBC.Disposable {
  static readonly uuid = "b5f8d2e3-4a9c-4b0d-a6d7-e8f9a0b1c2d3" as const;

  enabled = true;

  readonly onDisposed = new OBC.Event<undefined>();
  readonly onPlacementDetected = new OBC.Event<ModelGeoPlacement>();
  readonly onPlacementChanged = new OBC.Event<ModelGeoPlacement>();

  /** All known model placements. */
  private _placements = new Map<string, ModelGeoPlacement>();

  /** Default location when IFC has no coordinates (Barcelona). */
  private _defaultLocation: GeoLocation = {
    latitude: 41.3874,
    longitude: 2.1686,
    height: 0,
  };

  constructor(components: OBC.Components) {
    super(components);
    components.add(GeoLocator.uuid, this);
  }

  get placements(): ReadonlyMap<string, ModelGeoPlacement> {
    return this._placements;
  }

  set defaultLocation(loc: GeoLocation) {
    this._defaultLocation = loc;
  }

  /**
   * Wire into FragmentsManager to auto-detect geo-location on model load.
   */
  setupAutoDetect(): void {
    const fragments = this.components.get(OBC.FragmentsManager);
    fragments.list.onItemSet.add(async ({ value: model }) => {
      const modelId = model.modelId ?? "";
      if (!modelId) return;
      // Model properties may not be ready immediately when onItemSet fires.
      // Retry with increasing delays to catch the moment the IFC is parsed.
      await this._detectWithRetry(modelId, [0, 1000, 3000, 6000]);
    });
    console.log("[GeoLocator] Auto-detect wired to FragmentsManager");
  }

  /**
   * Get the effective location for a model.
   */
  getLocation(modelId: string): GeoLocation {
    const p = this._placements.get(modelId);
    if (p) return p.effectiveLocation;
    return this._defaultLocation;
  }

  /**
   * Manually set a location for a model (overrides IfcSite data).
   */
  setManualLocation(modelId: string, location: GeoLocation): void {
    let placement = this._placements.get(modelId);
    if (!placement) {
      placement = {
        modelId,
        ifcSiteLocation: null,
        manualLocation: location,
        effectiveLocation: location,
      };
    } else {
      placement.manualLocation = location;
      placement.effectiveLocation = location;
    }
    this._placements.set(modelId, placement);
    this.onPlacementChanged.trigger(placement);
  }

  /**
   * Retry detection with increasing delays.
   * The first attempt is immediate (delay=0). If it fails to find IfcSite
   * data (model not fully loaded yet), it retries after each delay.
   * Stops as soon as coordinates are found.
   */
  private async _detectWithRetry(modelId: string, delays: number[]): Promise<void> {
    for (const delay of delays) {
      if (delay > 0) {
        await new Promise(r => setTimeout(r, delay));
      }
      await this._detectFromModel(modelId);
      // Check if we got real coordinates (not just the default)
      const placement = this._placements.get(modelId);
      if (placement?.ifcSiteLocation) {
        console.log(`[GeoLocator] IfcSite found for "${modelId}" after ${delay}ms`);
        return; // Success — stop retrying
      }
    }
    console.log(`[GeoLocator] No IfcSite coordinates found for "${modelId}" after all retries`);
  }

  /**
   * Try to extract geo-location from an already-loaded model's IfcSite properties.
   *
   * Uses getItemsOfCategories() + getItemsData() — the correct FragmentsModel API.
   * The old `getAllPropertiesOfType()` does not exist on FragmentsModel ~3.3.0.
   */
  private async _detectFromModel(modelId: string): Promise<void> {
    try {
      const fragments = this.components.get(OBC.FragmentsManager);
      const model = fragments.list.get(modelId);
      if (!model) return;

      let ifcLocation: GeoLocation | null = null;

      try {
        // 1. Find all IfcSite elements by category name
        const categories = await model.getItemsOfCategories([/^IFCSITE$/i]);
        const siteIds = categories["IFCSITE"] || [];

        if (siteIds.length > 0) {
          // 2. Fetch attribute data for the IfcSite elements
          const siteDataArray = await model.getItemsData(siteIds, {
            attributesDefault: true,
          });

          for (const siteData of siteDataArray) {
            const refLat = (siteData as any).RefLatitude?.value;
            const refLon = (siteData as any).RefLongitude?.value;
            const refElev = (siteData as any).RefElevation?.value;

            if (refLat && refLon) {
              const lat = ifcDMSToDecimal(refLat);
              const lon = ifcDMSToDecimal(refLon);
              const height = typeof refElev === "number" ? refElev : 0;

              // Skip Revit's default location (Lincoln, Massachusetts) —
              // that means the user never set a real geo-location in Revit.
              // Revit default: ~42.36° N, -71.05° W (Boston area).
              const isRevitDefault =
                lat > 42.0 && lat < 42.6 &&
                lon > -71.2 && lon < -70.5;

              if ((lat !== 0 || lon !== 0) && !isRevitDefault) {
                ifcLocation = { latitude: lat, longitude: lon, height };
                console.log(`[GeoLocator] Detected IfcSite for "${modelId}": ${lat.toFixed(6)}, ${lon.toFixed(6)}, h=${height}`);
                break;
              } else if (isRevitDefault) {
                console.warn(`[GeoLocator] Model "${modelId}" has Revit's default location (Massachusetts) — ignoring. Set the project location in Revit before export.`);
              }
            }
          }
        }
      } catch (err) {
        console.warn(`[GeoLocator] Could not read IfcSite from "${modelId}":`, err);
      }

      const placement: ModelGeoPlacement = {
        modelId,
        ifcSiteLocation: ifcLocation,
        manualLocation: null,
        effectiveLocation: ifcLocation ?? this._defaultLocation,
      };

      this._placements.set(modelId, placement);
      this.onPlacementDetected.trigger(placement);
    } catch (err) {
      console.warn(`[GeoLocator] Detection failed for "${modelId}":`, err);
    }
  }

  dispose(): void {
    this._placements.clear();
    this.onPlacementDetected.reset();
    this.onPlacementChanged.reset();
    this.onDisposed.trigger(undefined);
    this.onDisposed.reset();
  }
}

export * from "./src";

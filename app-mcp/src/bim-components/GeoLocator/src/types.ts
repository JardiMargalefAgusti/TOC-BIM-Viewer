import type { GeoLocation } from "../../CesiumBridge/src/types";

/** Geo-placement of a model, combining auto-detected and manual overrides. */
export interface ModelGeoPlacement {
  /** Model identifier (matches FragmentsManager key). */
  modelId: string;
  /** Location extracted from IfcSite (may be null if IFC has no coordinates). */
  ifcSiteLocation: GeoLocation | null;
  /** User-overridden location (takes precedence over ifcSiteLocation). */
  manualLocation: GeoLocation | null;
  /** Effective location used for placement. */
  effectiveLocation: GeoLocation;
}

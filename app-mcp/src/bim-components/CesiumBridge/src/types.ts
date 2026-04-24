/** Geographic location for positioning a model on the globe. */
export interface GeoLocation {
  /** Latitude in degrees (WGS84). */
  latitude: number;
  /** Longitude in degrees (WGS84). */
  longitude: number;
  /** Height above ellipsoid in meters. */
  height: number;
  /** Heading in degrees (0 = North, 90 = East). */
  heading?: number;
  /** Pitch in degrees (0 = horizontal, -90 = straight down). */
  pitch?: number;
  /** Roll in degrees. */
  roll?: number;
}

/** Configuration for CesiumBridge.setup(). */
export interface CesiumBridgeConfig {
  /** Cesium Ion access token. Required for terrain and imagery. */
  cesiumToken: string;
  /** Default camera location when Cesium mode is activated. */
  defaultLocation?: GeoLocation;
  /** Enable Cesium World Terrain. Default: true. */
  terrainEnabled?: boolean;
  /** Base imagery provider. Default: "osm". */
  imageryProvider?: "bing" | "osm" | "arcgis";
}

/** Payload emitted when Cesium mode changes. */
export interface CesiumModeChangedPayload {
  active: boolean;
}

/** Payload emitted when the model geo-location is updated. */
export interface GeoLocationChangedPayload {
  location: GeoLocation;
}

/**
 * Source of a geo-reference — lets the UI show the user where the current
 * model origin came from (and how reliable it is).
 */
export type GeoRefSource =
  | "persisted"        // Loaded from project storage (user previously saved)
  | "ifc-mapconversion"// Read from IfcMapConversion (authoritative)
  | "ifc-site"         // Read from IfcSite.RefLatitude/RefLongitude (often unreliable)
  | "manual"           // User entered in the form
  | "default";         // Fallback (e.g. Barcelona)

/**
 * Complete geo-reference configuration for a BIM model.
 *
 * `origin`       = the user-entered base origin (pre-adjustments).
 * `heading`      = fine-tune rotation around the vertical axis (° CW from North).
 * `heightOffset` = manual vertical nudge in meters (added to snapped ground altitude).
 * `eastOffset`   = manual East nudge in meters (moves the origin east/west in ENU).
 * `northOffset`  = manual North nudge in meters (moves the origin north/south in ENU).
 * `source`       = which mechanism provided this configuration.
 */
export interface ModelGeoRef {
  origin: GeoLocation;
  heading: number;
  heightOffset: number;
  eastOffset: number;
  northOffset: number;
  source: GeoRefSource;
}

/** Payload emitted when the georef changes (any field). */
export interface GeoRefChangedPayload {
  georef: ModelGeoRef;
}

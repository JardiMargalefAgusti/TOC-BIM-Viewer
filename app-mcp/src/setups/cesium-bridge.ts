import * as OBC from "@thatopen/components";
import { CesiumBridge } from "../bim-components/CesiumBridge";
import { GeoLocator } from "../bim-components/GeoLocator";

/**
 * Setup for CesiumBridge and GeoLocator (standalone — no platform sandbox).
 *
 * - Instantiates both components (lightweight; Cesium loads only on activate)
 * - Calls bridge.setup(world, ...) so the bridge knows the world + Cesium token
 * - Wires GeoLocator auto-detect on model load (reads IfcSite RefLat/RefLng)
 * - Forwards IFC-detected coords to the bridge with source="ifc-site"
 * - Configures a fixed projectId for localStorage persistence
 * - Tries to restore a previously-saved georef on startup
 *
 * The Cesium UI panel (right-panel "Globo" tab) drives activation/deactivation
 * via bridge.showOnGlobe(), bridge.deactivate(), bridge.toggle(), etc.
 */
export const cesiumBridgeSetup = (
  components: OBC.Components,
  world: OBC.World,
): void => {
  try {
    const bridge = components.get(CesiumBridge);
    const geoLocator = components.get(GeoLocator);

    // Configure bridge with world + default APOGEA Cesium Ion token
    bridge.setup(world, { cesiumToken: CesiumBridge.DEFAULT_TOKEN });

    // Wire GeoLocator auto-detect on model load
    geoLocator.setupAutoDetect();

    // Forward IFC-detected coords to the bridge with correct source label.
    // Only auto-apply if no manual/persisted source is already in effect.
    geoLocator.onPlacementDetected.add(({ modelId, ifcSiteLocation }) => {
      if (ifcSiteLocation) {
        console.log(
          `[CesiumSetup] IfcSite for "${modelId}": ` +
          `${ifcSiteLocation.latitude.toFixed(6)}, ${ifcSiteLocation.longitude.toFixed(6)}, ` +
          `h=${ifcSiteLocation.height.toFixed(1)}`,
        );
        if (bridge.geoRefSource === "default") {
          bridge.setLocation(ifcSiteLocation, "ifc-site");
        }
      }
    });

    // Standalone (no platform): use a fixed projectId for localStorage
    bridge.setProjectId("app-mcp-default");
    bridge.restoreGeoRef().then((ok: boolean) => {
      if (ok) console.log("[CesiumSetup] Restored persisted georef on startup");
    }).catch(() => { /* ignore */ });

    console.log("[CesiumSetup] Ready (Cesium will load on first activate)");
  } catch (err) {
    console.error("[CesiumSetup] Failed:", err);
  }
};

import * as THREE from "three";
import { getCesium } from "./cesium-loader";
import type { GeoLocation } from "./types";

/**
 * Utilities for converting between WGS84 geographic coordinates
 * and the local Three.js coordinate system used by That Open Engine.
 *
 * The local frame is an ENU (East-North-Up) frame centered at the
 * model's geo-location, with axes remapped to Three.js convention:
 *   ENU East  → Three.js +X
 *   ENU Up    → Three.js +Y
 *   ENU North → Three.js -Z  (Three.js looks down -Z)
 */

/**
 * Build a 4x4 Three.js matrix that places a model at the given
 * geo-location, with optional heading/pitch/roll rotation.
 *
 * This matrix should be applied as the model's root transform
 * (model.object.matrix) so the fragments geometry ends up at
 * the correct Earth position in the local ENU frame.
 */
export function geoLocationToMatrix(
  location: GeoLocation,
  originLocation: GeoLocation,
): THREE.Matrix4 {
  const Cesium = getCesium();

  // Both origin and target in ECEF
  const originECEF = Cesium.Cartesian3.fromDegrees(
    originLocation.longitude,
    originLocation.latitude,
    originLocation.height,
  );
  const targetECEF = Cesium.Cartesian3.fromDegrees(
    location.longitude,
    location.latitude,
    location.height,
  );

  // ENU frame at origin
  const enuTransform = Cesium.Transforms.eastNorthUpToFixedFrame(originECEF);
  const enuInverse = Cesium.Matrix4.inverse(enuTransform, new Cesium.Matrix4());

  // Target position in local ENU
  const localECEF = Cesium.Matrix4.multiplyByPoint(
    enuInverse,
    targetECEF,
    new Cesium.Cartesian3(),
  );

  // Rotation from heading (only — pitch/roll unused on Three.js side)
  const heading = Cesium.Math.toRadians(location.heading ?? 0);

  // Build Three.js matrix: translate + rotate
  // Remap ENU → Three.js Y-up: (E, N, U) → (X, -Z, Y)
  const mat = new THREE.Matrix4();
  mat.makeTranslation(localECEF.x, localECEF.z, -localECEF.y);

  // Apply heading rotation around Y axis (up in Three.js)
  if (location.heading) {
    const rotY = new THREE.Matrix4().makeRotationY(-heading);
    mat.multiply(rotY);
  }

  return mat;
}

/**
 * Extract approximate geo-location from IFC site coordinates.
 * IFC stores lat/long as compound degree-minute-second integers.
 *
 * IfcSite.RefLatitude  = [degrees, minutes, seconds, millionths-of-second]
 * IfcSite.RefLongitude = [degrees, minutes, seconds, millionths-of-second]
 */
export function ifcDMSToDecimal(dms: number[]): number {
  if (!dms || dms.length < 3) return 0;
  const [deg, min, sec, micro] = dms;
  const sign = deg < 0 ? -1 : 1;
  return sign * (Math.abs(deg) + min / 60 + (sec + (micro ?? 0) / 1e6) / 3600);
}

/**
 * Convert decimal degrees to a human-readable DMS string.
 */
export function decimalToDMS(decimal: number, isLat: boolean): string {
  const abs = Math.abs(decimal);
  const deg = Math.floor(abs);
  const minFloat = (abs - deg) * 60;
  const min = Math.floor(minFloat);
  const sec = ((minFloat - min) * 60).toFixed(2);
  const dir = isLat ? (decimal >= 0 ? "N" : "S") : (decimal >= 0 ? "E" : "W");
  return `${deg}\u00b0${min}'${sec}"${dir}`;
}

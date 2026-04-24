import * as THREE from "three";
import { getCesium } from "./cesium-loader";

/**
 * Synchronizes a Three.js camera with a CesiumJS viewer each frame.
 *
 * Strategy: Cesium is the "source of truth" for camera position.
 * Each frame we read Cesium's camera state and apply it to the
 * Three.js camera so both canvases render from the same viewpoint.
 *
 * The Three.js scene uses a local coordinate system centered at
 * a reference point (the model's geo-location) to avoid floating-point
 * precision issues with large Earth-scale coordinates.
 *
 * IMPORTANT: OBC's camera-controls library (yomotsu/camera-controls)
 * updates the Three.js camera from its own internal state each frame
 * via `controls.update()`. If we set `camera.position` directly, it
 * gets overwritten. Instead we call `controls.setLookAt()` so the
 * controls' internal target/position stays in sync with what we want.
 */
export class CameraSync {
  /** Cesium cartesian3 of the local origin (model placement). */
  private _originCartesian: any = null;

  /** Inverse of the origin's ECEF transform — used to convert
   *  Cesium's camera position into the local Three.js frame. */
  private _originInverse: any = null;

  /**
   * Set the geographic origin around which the Three.js scene is centered.
   * Call this whenever the model's geo-location changes.
   */
  setOrigin(longitude: number, latitude: number, height: number): void {
    const Cesium = getCesium();
    this._originCartesian = Cesium.Cartesian3.fromDegrees(longitude, latitude, height);

    // Build a local ENU (East-North-Up) frame at the origin
    const enuTransform = Cesium.Transforms.eastNorthUpToFixedFrame(this._originCartesian);
    this._originInverse = Cesium.Matrix4.inverse(enuTransform, new Cesium.Matrix4());
  }

  /**
   * Copy Cesium's camera into the Three.js camera. Must be called once
   * per frame while Cesium sealed mode is active.
   *
   * @param cesiumViewer  The Cesium Viewer instance
   * @param threeCamera   The Three.js PerspectiveCamera to update
   * @param cameraControls  OBC's camera-controls instance (optional).
   *                        If provided, uses setLookAt() so the controls'
   *                        state stays consistent. Otherwise falls back to
   *                        setting camera.position/lookAt directly (will
   *                        be overwritten by the controls each frame).
   */
  sync(
    cesiumViewer: any,
    threeCamera: THREE.PerspectiveCamera,
    cameraControls?: any,
    modelCenter?: THREE.Vector3,
  ): void {
    if (!this._originInverse) return;

    const Cesium = getCesium();
    const cesiumCamera = cesiumViewer.camera;

    // ── 1. Camera position in ECEF → local ENU frame ──
    const posLocal = Cesium.Matrix4.multiplyByPoint(
      this._originInverse,
      cesiumCamera.positionWC,
      new Cesium.Cartesian3(),
    );

    // ── 2. Camera direction in ECEF → local ENU frame ──
    const dirLocal = Cesium.Matrix4.multiplyByPointAsVector(
      this._originInverse,
      cesiumCamera.directionWC,
      new Cesium.Cartesian3(),
    );

    // ── 3. Compute look-at target ──
    // PREFERRED: Intersect the camera ray with the ENU ground plane (z=0).
    // This gives the exact point the user is looking at on the ground, which
    // matches what Cesium shows at screen center. This keeps the model
    // visually anchored when the user orbits around that point.
    //
    // FALLBACK: If the camera is looking up (ray never hits ground),
    // use the old "position + direction * distance" heuristic.
    let tgtXenu: number;
    let tgtYenu: number;
    let tgtZenu: number;
    if (Math.abs(dirLocal.z) > 1e-6) {
      const t = -posLocal.z / dirLocal.z;
      if (t > 0) {
        tgtXenu = posLocal.x + t * dirLocal.x;
        tgtYenu = posLocal.y + t * dirLocal.y;
        tgtZenu = 0;
      } else {
        const d = Cesium.Cartesian3.magnitude(posLocal) || 100;
        tgtXenu = posLocal.x + dirLocal.x * d;
        tgtYenu = posLocal.y + dirLocal.y * d;
        tgtZenu = posLocal.z + dirLocal.z * d;
      }
    } else {
      const d = Cesium.Cartesian3.magnitude(posLocal) || 100;
      tgtXenu = posLocal.x + dirLocal.x * d;
      tgtYenu = posLocal.y + dirLocal.y * d;
      tgtZenu = posLocal.z + dirLocal.z * d;
    }

    // ── 4. Convert ENU (East-North-Up, Z-up) → Three.js (Y-up) ──
    //    ENU.x (East)  → Three.js.x
    //    ENU.y (North) → -Three.js.z  (Three.js's default "forward" is -z)
    //    ENU.z (Up)    → Three.js.y
    //
    // Add model center as offset so the ENU origin aligns with the model's
    // actual position in Three.js world space (not (0,0,0)). This is
    // critical when the BIM model is NOT at the Three.js world origin.
    const cx = modelCenter?.x ?? 0;
    const cy = modelCenter?.y ?? 0;
    const cz = modelCenter?.z ?? 0;

    const posX = posLocal.x + cx;
    const posY = posLocal.z + cy;
    const posZ = -posLocal.y + cz;

    const tgtX = tgtXenu + cx;
    const tgtY = tgtZenu + cy;
    const tgtZ = -tgtYenu + cz;

    // ── 5. Apply to camera controls if available (updates internal state) ──
    //      Otherwise set camera directly (may be overwritten by controls).
    if (cameraControls && typeof cameraControls.setLookAt === "function") {
      // `enableTransition = false` → instant update, no animation
      cameraControls.setLookAt(posX, posY, posZ, tgtX, tgtY, tgtZ, false);
    } else {
      threeCamera.position.set(posX, posY, posZ);
      threeCamera.up.set(0, 1, 0);
      threeCamera.lookAt(tgtX, tgtY, tgtZ);
    }

    // ── 6. Match projection (FOV, near/far) ──
    const frustum = cesiumCamera.frustum;
    if (frustum.fovy) {
      threeCamera.fov = Cesium.Math.toDegrees(frustum.fovy);
    }
    const aspect = cesiumViewer.canvas.width / cesiumViewer.canvas.height;
    if (aspect > 0) threeCamera.aspect = aspect;
    // Use generous near/far to keep the model visible from far away
    threeCamera.near = 0.5;
    threeCamera.far = 100000;
    threeCamera.updateProjectionMatrix();
  }
}

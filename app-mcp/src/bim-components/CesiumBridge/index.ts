import * as OBC from "@thatopen/components";
import * as THREE from "three";

import { ensureCesiumLoaded, getCesium } from "./src/cesium-loader";
import { CameraSync } from "./src/camera-sync";
import { CesiumLabels } from "./src/cesium-labels";
import { saveGeoRef, loadGeoRef, clearGeoRef } from "./src/georef-storage";
import type {
  CesiumBridgeConfig,
  GeoLocation,
  CesiumModeChangedPayload,
  GeoLocationChangedPayload,
  GeoRefChangedPayload,
  GeoRefSource,
  ModelGeoRef,
} from "./src/types";

/**
 * CesiumBridge — Integrates CesiumJS globe with That Open Engine's Three.js viewer.
 *
 * CesiumJS is loaded lazily from CDN when the user first activates the globe.
 * This avoids bundling Cesium (~12 MB) and ensures Web Workers load correctly.
 *
 * Architecture:
 * - Cesium canvas (z-index: 0) → globe, terrain, satellite imagery
 * - Three.js canvas (z-index: 1, transparent) → BIM model overlaid
 * - Cesium controls camera → synced to Three.js each frame
 * - Three.js OrbitControls disabled while Cesium is active
 * - ResizeObserver keeps both canvases in sync
 */
export class CesiumBridge extends OBC.Component
  implements OBC.Disposable {

  static readonly uuid = "a4e7c1d2-3f8b-4a9e-b5c6-d7e8f9a0b1c2" as const;

  enabled = true;

  /** Default Cesium Ion token (APOGEA account). */
  static readonly DEFAULT_TOKEN = "eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJqdGkiOiIwNmI4OWY0Mi0yYzMyLTQ5YjItOThkMy04OTNkMjRmZDg5NTMiLCJpZCI6NTcxNDMsImlhdCI6MTYyMjA1NTM3Nn0.OgBdNlu0-FqnWGWRhn49lSDWpwySFU8-95_4HPLGeQk";

  // ── Events ──
  readonly onDisposed = new OBC.Event<undefined>();
  readonly onModeChanged = new OBC.Event<CesiumModeChangedPayload>();
  readonly onLocationSet = new OBC.Event<GeoLocationChangedPayload>();
  readonly onCesiumReady = new OBC.Event<undefined>();

  // ── State ──
  private _cesiumViewer: any = null;
  private _cesiumContainer: HTMLDivElement | null = null;
  private _cameraSync = new CameraSync();
  private _isActive = false;
  private _config: CesiumBridgeConfig | null = null;
  private _location: GeoLocation | null = null;
  private _world: OBC.World | null = null;
  private _threeCanvas: HTMLCanvasElement | null = null;
  private _parentElement: HTMLElement | null = null;
  // Reserved for restoration when activate() captures these from the original world
  private _originalSceneBackground: THREE.Color | THREE.Texture | null = null;
  private _animationFrameId: number | null = null;
  private _resizeObserver: ResizeObserver | null = null;
  private _cesiumEventHandler: any = null;
  private _labels = new CesiumLabels();

  // Saved Three.js canvas styles for restoration
  private _savedCanvasStyles: Record<string, string> = {};

  // Saved OrbitControls state
  private _orbitControlsWereEnabled = true;

  /**
   * Navigation mode:
   * - "globe" (default): Cesium controls globe independently. Three.js model
   *   keeps its original camera view — model is always visible.
   * - "sealed": Cesium controls navigation. Three.js camera follows Cesium
   *   each frame via CameraSync (ENU frame, offset to model center). Model
   *   appears "glued" to the globe: orbiting rotates both together.
   */
  private _navMode: "globe" | "sealed" = "globe";

  /** World-space center of the BIM model in Three.js (used as ENU offset). */
  private _modelCenter = new THREE.Vector3();

  /**
   * Offset applied to the scene root to anchor the model at the ground origin.
   * Saved so we can reverse it on deactivate.
   */
  private _sceneAnchorOffset = new THREE.Vector3();
  private _sceneIsAnchored = false;

  /** Event fired when navigation mode changes. */
  readonly onNavModeChanged = new OBC.Event<{ mode: "globe" | "sealed" }>();

  /** Event fired when the model type is detected. */
  readonly onModelTypeDetected = new OBC.Event<{ type: "building" | "linear" }>();

  /** Event fired when the geo-reference configuration changes. */
  readonly onGeoRefChanged = new OBC.Event<GeoRefChangedPayload>();

  /** Detected model type ("building" or "linear" infrastructure). */
  private _modelType: "building" | "linear" = "building";

  /** Fine-tune rotation of the model around its vertical axis (degrees, CW from North). */
  private _heading: number = 0;

  /** User-entered base origin (before fine-tune offsets). Used for persistence. */
  private _userOrigin: GeoLocation | null = null;

  /** Last snapped ground altitude (meters). Used as base for heightOffset math. */
  private _snappedGroundHeight: number = 0;

  /** Read-only access to the last snapped ground altitude (for debugging/UI). */
  get snappedGroundHeight(): number { return this._snappedGroundHeight; }

  /** Fine-tune: vertical nudge in meters (added to snappedGroundHeight). */
  private _heightOffset: number = 0;

  /** Fine-tune: east nudge in meters (moves origin east in ENU frame). */
  private _eastOffset: number = 0;

  /** Fine-tune: north nudge in meters (moves origin north in ENU frame). */
  private _northOffset: number = 0;

  /** Source of the current geo-reference. */
  private _geoRefSource: GeoRefSource = "default";

  /** Saved camera-controls smoothing (restored when leaving sealed mode). */
  private _savedSmoothTime: number | null = null;
  private _savedDraggingSmoothTime: number | null = null;

  /** Project ID for persistence (set via setProjectId, optional). */
  private _projectId: string | null = null;

  /** Default location: Barcelona (APOGEA / HCP area). */
  private static readonly DEFAULT_LOCATION: GeoLocation = {
    latitude: 41.3874,
    longitude: 2.1686,
    height: 50,
    heading: 0,
    pitch: -45,
  };

  constructor(components: OBC.Components) {
    super(components);
    components.add(CesiumBridge.uuid, this);
  }

  // ── Public getters ──

  get isActive(): boolean {
    return this._isActive;
  }

  get cesiumViewer(): any {
    return this._cesiumViewer;
  }

  get navMode(): "globe" | "sealed" {
    return this._navMode;
  }

  get modelType(): "building" | "linear" {
    return this._modelType;
  }

  get heading(): number {
    return this._heading;
  }

  get heightOffset(): number { return this._heightOffset; }
  get eastOffset(): number { return this._eastOffset; }
  get northOffset(): number { return this._northOffset; }

  get geoRefSource(): GeoRefSource {
    return this._geoRefSource;
  }

  /** Full current geo-reference (user-entered base + all fine-tunes). */
  get geoRef(): ModelGeoRef {
    return {
      origin: this._userOrigin ?? this._location ?? CesiumBridge.DEFAULT_LOCATION,
      heading: this._heading,
      heightOffset: this._heightOffset,
      eastOffset: this._eastOffset,
      northOffset: this._northOffset,
      source: this._geoRefSource,
    };
  }

  get location(): GeoLocation | null {
    return this._location;
  }

  get world(): OBC.World | null {
    return this._world;
  }

  /**
   * Initialize CesiumBridge. Must be called before activate().
   * This is lightweight — Cesium is NOT loaded until activate().
   */
  setup(world: OBC.World, config: CesiumBridgeConfig): void {
    this._world = world;
    this._config = config;
    console.log("[CesiumBridge] Setup complete (Cesium will load on first activate)");
  }

  // ═══════════════════════════════════════════════════════════════════════════
  // ACTIVATE / DEACTIVATE
  // ═══════════════════════════════════════════════════════════════════════════

  async activate(): Promise<void> {
    if (this._isActive) return;
    if (!this._world || !this._config) {
      throw new Error("[CesiumBridge] Call setup() before activate()");
    }

    const renderer = this._world.renderer;
    if (!renderer) throw new Error("[CesiumBridge] World has no renderer");

    const threeCanvas = renderer.three.domElement;
    const parent = threeCanvas.parentElement;
    if (!parent) throw new Error("[CesiumBridge] Three.js canvas has no parent");

    // ── 0. Load CesiumJS from CDN (first call only, cached after) ──
    console.log("[CesiumBridge] Loading CesiumJS from CDN...");
    await ensureCesiumLoaded();
    const Cesium = getCesium();

    // Set Ion token
    Cesium.Ion.defaultAccessToken = this._config.cesiumToken;

    this._threeCanvas = threeCanvas;
    this._parentElement = parent;

    // ── 1. Save original state ──
    this._savedCanvasStyles = {
      position: threeCanvas.style.position,
      zIndex: threeCanvas.style.zIndex,
      mixBlendMode: threeCanvas.style.mixBlendMode,
      pointerEvents: threeCanvas.style.pointerEvents,
    };
    // Save Three.js scene background for restoration
    const scene3 = this._world!.scene?.three as THREE.Scene | undefined;
    if (scene3) {
      this._originalSceneBackground = scene3.background as any;
    }

    // ── 2. OrbitControls stay ENABLED for "sealed" mode ──
    // In sealed mode (default), we drive the Three.js camera via
    // cameraControls.setLookAt() each frame — this requires the controls
    // to be enabled so their update() reads our target. User input is gated
    // at the DOM level (pointer-events:none on Three.js canvas), not at the
    // controls level. setNavMode("globe") will disable them.

    // ── 3. Create Cesium container BEHIND Three.js canvas ──
    this._cesiumContainer = document.createElement("div");
    this._cesiumContainer.id = "cesium-container";
    this._cesiumContainer.style.cssText =
      "position:absolute;top:0;left:0;right:0;bottom:0;z-index:0;";

    if (getComputedStyle(parent).position === "static") {
      parent.style.position = "relative";
    }

    parent.insertBefore(this._cesiumContainer, threeCanvas);

    // ── 4. Overlay Three.js canvas on top of Cesium ──
    threeCanvas.style.position = "absolute";
    threeCanvas.style.zIndex = "1";
    // pointer-events:none → mouse events pass through to Cesium for globe navigation.
    // Switched to "orbit" mode when user wants to orbit the model (setNavMode).
    threeCanvas.style.pointerEvents = "none";

    // ── 4b. Enable true transparency on the Three.js canvas ──
    // The model renders opaque; only the background (no geometry) is transparent,
    // letting the Cesium globe show through. This is much better than
    // mix-blend-mode:screen which washes out the entire model.
    const threeRendererObj = renderer.three;
    const gl = threeRendererObj.getContext();
    const attrs = gl.getContextAttributes();

    if (attrs && attrs.alpha) {
      // Context already supports alpha — just clear with transparent black
      console.log("[CesiumBridge] WebGL context has alpha ✓ — using native transparency");
      threeRendererObj.setClearColor(0x000000, 0);
    } else {
      // Context doesn't have alpha — use mix-blend-mode:screen as fallback.
      // This makes dark areas transparent but washes out mid-tones.
      console.warn("[CesiumBridge] WebGL context has no alpha — falling back to mix-blend-mode:screen");
      threeCanvas.style.mixBlendMode = "screen";
    }

    // Remove scene background so it's either transparent (alpha) or black (screen blend)
    if (scene3) {
      scene3.background = null;
    }

    // ── 5. Create Cesium Viewer ──
    // baseLayer:false → we add imagery ourselves (avoids Worker-dependent default)
    this._cesiumViewer = new Cesium.Viewer(this._cesiumContainer, {
      animation: false,
      baseLayerPicker: false,
      fullscreenButton: false,
      vrButton: false,
      geocoder: false,
      homeButton: false,
      infoBox: false,
      sceneModePicker: false,
      selectionIndicator: false,
      timeline: false,
      navigationHelpButton: false,
      scene3DOnly: true,
      orderIndependentTranslucency: false,
      baseLayer: false,
      // Use flat ellipsoid terrain — no Workers needed for terrain decoding
      terrainProvider: new Cesium.EllipsoidTerrainProvider(),
    });

    // ── 5b. Make globe visible even if tiles fail ──
    // Bright blue base color — unmistakably visible even without imagery tiles
    this._cesiumViewer.scene.globe.baseColor =
      Cesium.Color.fromCssColorString("#4499cc");
    this._cesiumViewer.scene.globe.depthTestAgainstTerrain = false;
    this._cesiumViewer.scene.highDynamicRange = false;

    // Force an initial resize so the canvas matches the container
    this._cesiumViewer.resize();

    // ── 5c. Add imagery layers ──
    await this._addImagery(Cesium);

    // Disable Cesium's render loop — we drive it from our unified loop
    this._cesiumViewer.useDefaultRenderLoop = false;

    // ── 6. Set initial location ──
    // Use already-set location (from "Aplicar" or setLocation before activate),
    // then fall back to config default, then to Barcelona.
    const loc = this._location
      ?? this._config.defaultLocation
      ?? CesiumBridge.DEFAULT_LOCATION;
    this._setLocation(loc);
    this._flyToLocation(loc, 0);

    // ── 7. Setup Cesium click → Three.js pick forwarding ──
    this._setupCesiumClickForwarding();

    // ── 8. Setup resize observer ──
    this._setupResizeObserver();

    // ── 9. Attach label system ──
    this._labels.attach(this._cesiumViewer);

    // ── 10. Save initial Three.js camera state (so we can restore on mode change) ──
    this._saveThreeCameraState();

    // ── 10b. Compute the BIM model's world center (used as ENU offset in sealed mode) ──
    this._updateModelCenter();
    // ── 10c. Detect model type (building vs linear) ──
    this._refreshModelType();
    // ── 10d. Anchor the model to Three.js origin so it sits on the ground ──
    // This aligns the model's base with ENU (0,0,0), which Cesium places
    // at the geographic ground after snapToGround.
    this._anchorModelToOrigin();

    // ── 11. Start unified render loop ──
    // Default nav mode is "globe" — model always visible from its original view.
    // User can toggle to "sealed" for synchronized orbit.
    this._isActive = true;
    this._startRenderLoop();

    this.onModeChanged.trigger({ active: true });
    this.onCesiumReady.trigger(undefined);
    console.log("[CesiumBridge] Activated — globe is live");
  }

  deactivate(): void {
    if (!this._isActive) return;

    // Stop render loop
    if (this._animationFrameId !== null) {
      cancelAnimationFrame(this._animationFrameId);
      this._animationFrameId = null;
    }

    // Remove resize observer
    if (this._resizeObserver) {
      this._resizeObserver.disconnect();
      this._resizeObserver = null;
    }

    // Detach labels
    this._labels.detach();

    // Remove Cesium event handler
    if (this._cesiumEventHandler) {
      this._cesiumEventHandler.destroy();
      this._cesiumEventHandler = null;
    }

    // Destroy Cesium viewer
    if (this._cesiumViewer && !this._cesiumViewer.isDestroyed()) {
      this._cesiumViewer.destroy();
    }
    this._cesiumViewer = null;

    // Remove Cesium container from DOM
    if (this._cesiumContainer?.parentElement) {
      this._cesiumContainer.parentElement.removeChild(this._cesiumContainer);
    }
    this._cesiumContainer = null;

    // Restore Three.js canvas styles
    if (this._threeCanvas) {
      this._threeCanvas.style.position = this._savedCanvasStyles.position ?? "";
      this._threeCanvas.style.zIndex = this._savedCanvasStyles.zIndex ?? "";
      this._threeCanvas.style.mixBlendMode = this._savedCanvasStyles.mixBlendMode ?? "";
      this._threeCanvas.style.pointerEvents = this._savedCanvasStyles.pointerEvents ?? "";
    }

    // Disable adjust mode if it was active (cleanup listeners)
    if (this._adjustMode) {
      this.setAdjustMode(false);
    }

    // Un-anchor the model (restore its original world position)
    this._unanchorModel();

    // Restore Three.js scene background
    const scene3 = this._world?.scene?.three as THREE.Scene | undefined;
    if (scene3) {
      scene3.background = this._originalSceneBackground ?? null;
      this._originalSceneBackground = null;
    }

    // Restore Three.js renderer clear color (undo alpha transparency)
    if (this._world?.renderer?.three) {
      this._world.renderer.three.setClearColor(0x000000, 1);
    }

    // Re-enable Three.js OrbitControls
    this._enableOrbitControls();

    // Restore camera-controls smoothing (in case it was zeroed in sealed mode)
    const ctrlRestore: any = (this._world?.camera as any)?.controls;
    if (ctrlRestore) {
      if (this._savedSmoothTime !== null) ctrlRestore.smoothTime = this._savedSmoothTime;
      if (this._savedDraggingSmoothTime !== null) ctrlRestore.draggingSmoothTime = this._savedDraggingSmoothTime;
    }
    this._savedSmoothTime = null;
    this._savedDraggingSmoothTime = null;

    // Reset navigation mode to default ("sealed" so next activate starts with sync)
    this._navMode = "sealed";
    this._savedThreeCamera = null;

    this._isActive = false;
    this.onModeChanged.trigger({ active: false });
    console.log("[CesiumBridge] Deactivated");
  }

  async toggle(): Promise<void> {
    if (this._isActive) {
      this.deactivate();
    } else {
      await this.activate();
    }
  }

  // ═══════════════════════════════════════════════════════════════════════════
  // LOCATION MANAGEMENT
  // ═══════════════════════════════════════════════════════════════════════════

  /**
   * Set model origin and fly camera to location.
   */
  setLocation(location: GeoLocation, source: GeoRefSource = "manual"): void {
    this._setLocation(location);
    this._geoRefSource = source;
    // Record as user's base origin; reset fine-tunes (new origin = fresh start)
    this._userOrigin = { ...location };
    this._snappedGroundHeight = location.height;
    this._heightOffset = 0;
    this._eastOffset = 0;
    this._northOffset = 0;
    if (this._isActive && this._cesiumViewer) {
      this._flyToLocation(location, 2);
    }
    this.onLocationSet.trigger({ location });
    this.onGeoRefChanged.trigger({ georef: this.geoRef });
  }

  /**
   * Set the fine-tune heading rotation (degrees, clockwise from North).
   * Applies instantly: rotates the anchored model around its vertical axis.
   */
  setHeading(deg: number): void {
    this._heading = deg;
    if (this._sceneIsAnchored) {
      this._applySceneRotation();
    }
    this.onGeoRefChanged.trigger({ georef: this.geoRef });
  }

  /**
   * Set the fine-tune height offset in meters. Positive = raise model.
   * Moves the Three.js scene up/down WITHOUT changing _location.
   * The globe/camera stays fixed; only the model shifts relative to the terrain.
   */
  setHeightOffset(meters: number): void {
    this._heightOffset = meters;
    this._applyScenePosition();
    this.onGeoRefChanged.trigger({ georef: this.geoRef });
  }

  /**
   * Set the fine-tune East offset in meters. Positive = move model east.
   * Moves the Three.js scene in +X WITHOUT changing _location.
   */
  setEastOffset(meters: number): void {
    this._eastOffset = meters;
    this._applyScenePosition();
    this.onGeoRefChanged.trigger({ georef: this.geoRef });
  }

  /**
   * Set the fine-tune North offset in meters. Positive = move model north.
   * Moves the Three.js scene in -Z WITHOUT changing _location.
   */
  setNorthOffset(meters: number): void {
    this._northOffset = meters;
    this._applyScenePosition();
    this.onGeoRefChanged.trigger({ georef: this.geoRef });
  }

  /**
   * Recompute and apply scene.position from the base anchor offset + user
   * fine-tune offsets. Maps ENU (East, North, Up) meters to Three.js (X, -Z, Y).
   */
  private _applyScenePosition(): void {
    if (!this._sceneIsAnchored) return;
    const scene = this._world?.scene?.three;
    if (!scene) return;
    scene.position.set(
      this._sceneAnchorOffset.x + this._eastOffset,
      this._sceneAnchorOffset.y + this._heightOffset,
      this._sceneAnchorOffset.z - this._northOffset,
    );
    scene.updateMatrixWorld(true);
  }

  /** Reset all fine-tune offsets to zero and revert the model position. */
  resetFineTune(): void {
    this.setHeightOffset(0);
    this.setEastOffset(0);
    this.setNorthOffset(0);
    this.setHeading(0);
  }

  // ═══════════════════════════════════════════════════════════════════════════
  // MOUSE DRAG ADJUST MODE
  // ═══════════════════════════════════════════════════════════════════════════

  /** Whether drag-to-adjust mode is currently enabled. */
  private _adjustMode: boolean = false;
  private _adjustDragHandler: ((e: MouseEvent) => void) | null = null;
  private _adjustUpHandler: ((e: MouseEvent) => void) | null = null;
  private _adjustDownHandler: ((e: MouseEvent) => void) | null = null;
  private _adjustDragState: {
    active: boolean;
    startX: number;
    startY: number;
    startEast: number;
    startNorth: number;
    startHeight: number;
    shift: boolean;
  } | null = null;

  readonly onAdjustModeChanged = new OBC.Event<{ enabled: boolean }>();

  get adjustMode(): boolean { return this._adjustMode; }

  /**
   * Enable drag-to-adjust mode. In this mode:
   *   - Cesium camera navigation is disabled
   *   - Click & drag on the canvas → moves the model horizontally (East/North offsets)
   *   - Shift + drag → moves the model vertically (Height offset)
   *   - Release → adjustments committed, user can continue dragging
   *   - Toggle off to resume normal navigation
   */
  setAdjustMode(enabled: boolean): void {
    if (enabled === this._adjustMode) return;
    if (!this._isActive || !this._cesiumViewer) {
      console.warn("[CesiumBridge] setAdjustMode: globe not active");
      return;
    }
    this._adjustMode = enabled;

    const canvas: HTMLCanvasElement | undefined = this._cesiumViewer.canvas;
    if (enabled) {
      // Disable Cesium navigation so its handlers don't consume events
      this._cesiumViewer.scene.screenSpaceCameraController.enableInputs = false;
      if (canvas) canvas.style.cursor = "move";

      // Make the Three.js canvas receive events (it was pointer-events:none for Cesium nav).
      // During adjust mode, we want the Three.js canvas to catch pointer events so we can
      // listen on it directly (it's on top of Cesium canvas).
      if (this._threeCanvas) {
        this._threeCanvas.style.pointerEvents = "auto";
        this._threeCanvas.style.cursor = "move";
      }

      const isInsideCanvas = (e: MouseEvent): boolean => {
        const c = this._cesiumViewer?.canvas;
        if (!c) return true; // fallback: accept
        const r = c.getBoundingClientRect();
        return (
          e.clientX >= r.left && e.clientX <= r.right &&
          e.clientY >= r.top && e.clientY <= r.bottom
        );
      };

      this._adjustDownHandler = (e: MouseEvent) => {
        console.log(`[AdjustMode] mousedown received at (${e.clientX}, ${e.clientY}), button=${e.button}, target=${(e.target as any)?.tagName ?? "?"}, inside=${isInsideCanvas(e)}`);
        if (!isInsideCanvas(e)) return;
        if (e.button !== 0) return;
        this._onAdjustDown(e);
      };
      this._adjustDragHandler = (e: MouseEvent) => this._onAdjustMove(e);
      this._adjustUpHandler = (e: MouseEvent) => this._onAdjustUp(e);

      // Attach BOTH to window (with capture) AND to the 3 relevant canvases.
      // Whichever receives the event first wins; we guard against double-processing
      // via _adjustDragState.active flag.
      window.addEventListener("mousedown", this._adjustDownHandler, true);
      window.addEventListener("mousemove", this._adjustDragHandler, true);
      window.addEventListener("mouseup", this._adjustUpHandler, true);
      // Also attach directly on canvases as belt-and-suspenders
      if (this._threeCanvas) {
        this._threeCanvas.addEventListener("mousedown", this._adjustDownHandler as any);
        this._threeCanvas.addEventListener("mousemove", this._adjustDragHandler as any);
        this._threeCanvas.addEventListener("mouseup", this._adjustUpHandler as any);
      }
      if (canvas) {
        canvas.addEventListener("mousedown", this._adjustDownHandler as any);
        canvas.addEventListener("mousemove", this._adjustDragHandler as any);
        canvas.addEventListener("mouseup", this._adjustUpHandler as any);
      }
      console.log(`[CesiumBridge] Adjust mode ON — listeners attached. cesiumCanvas=${!!canvas}, threeCanvas=${!!this._threeCanvas}`);
    } else {
      this._cesiumViewer.scene.screenSpaceCameraController.enableInputs = true;
      if (canvas) canvas.style.cursor = "";
      // Restore Three.js canvas pointer-events to sealed-mode default
      if (this._threeCanvas) {
        this._threeCanvas.style.pointerEvents = "none";
        this._threeCanvas.style.cursor = "";
      }

      if (this._adjustDownHandler) {
        window.removeEventListener("mousedown", this._adjustDownHandler, true);
        this._threeCanvas?.removeEventListener("mousedown", this._adjustDownHandler as any);
        canvas?.removeEventListener("mousedown", this._adjustDownHandler as any);
      }
      if (this._adjustDragHandler) {
        window.removeEventListener("mousemove", this._adjustDragHandler, true);
        this._threeCanvas?.removeEventListener("mousemove", this._adjustDragHandler as any);
        canvas?.removeEventListener("mousemove", this._adjustDragHandler as any);
      }
      if (this._adjustUpHandler) {
        window.removeEventListener("mouseup", this._adjustUpHandler, true);
        this._threeCanvas?.removeEventListener("mouseup", this._adjustUpHandler as any);
        canvas?.removeEventListener("mouseup", this._adjustUpHandler as any);
      }
      this._adjustDownHandler = null;
      this._adjustDragHandler = null;
      this._adjustUpHandler = null;
      this._adjustDragState = null;
      console.log("[CesiumBridge] Adjust mode OFF");
    }
    this.onAdjustModeChanged.trigger({ enabled });
  }

  toggleAdjustMode(): void {
    this.setAdjustMode(!this._adjustMode);
  }

  private _onAdjustDown(e: MouseEvent): void {
    if (!this._adjustMode) return;
    // Prevent double-processing if handler is attached on multiple elements
    if (this._adjustDragState?.active) return;
    e.preventDefault();
    e.stopPropagation();
    this._adjustDragState = {
      active: true,
      startX: e.clientX,
      startY: e.clientY,
      startEast: this._eastOffset,
      startNorth: this._northOffset,
      startHeight: this._heightOffset,
      shift: e.shiftKey,
    };
    console.log(`[CesiumBridge] Adjust drag START at (${e.clientX}, ${e.clientY}), shift=${e.shiftKey}`);
  }

  private _onAdjustMove(e: MouseEvent): void {
    if (!this._adjustMode || !this._adjustDragState?.active) return;
    e.preventDefault();
    e.stopPropagation();
    const dx = e.clientX - this._adjustDragState.startX;
    const dy = e.clientY - this._adjustDragState.startY;

    // Compute meters-per-pixel based on camera altitude and FOV
    const metersPerPx = this._computeMetersPerPixel();
    if (metersPerPx === null) return;

    if (this._adjustDragState.shift) {
      // Shift+drag → vertical adjustment (height offset)
      // Dragging up (negative dy) raises the model
      const newHeight = this._adjustDragState.startHeight + (-dy) * metersPerPx;
      this.setHeightOffset(newHeight);
    } else {
      // Normal drag → horizontal (East/North)
      // dx right → move model east. dy down → move model south.
      const newEast = this._adjustDragState.startEast + dx * metersPerPx;
      const newNorth = this._adjustDragState.startNorth - dy * metersPerPx;
      this.setEastOffset(newEast);
      this.setNorthOffset(newNorth);
    }
  }

  private _onAdjustUp(_e: MouseEvent): void {
    if (this._adjustDragState?.active) {
      console.log(`[CesiumBridge] Adjust drag END — E=${this._eastOffset.toFixed(2)}m, N=${this._northOffset.toFixed(2)}m, H=${this._heightOffset.toFixed(2)}m`);
    }
    if (this._adjustDragState) {
      this._adjustDragState.active = false;
      this._adjustDragState = null;
    }
  }

  /**
   * Compute meters-per-pixel based on the camera's altitude above the ENU
   * origin and the vertical FOV. Used to translate mouse pixel deltas into
   * real-world meter offsets.
   */
  private _computeMetersPerPixel(): number | null {
    if (!this._cesiumViewer) return null;
    const Cesium = getCesium();
    const cam = this._cesiumViewer.camera;
    // Camera height above the _location's ENU origin
    const carto = Cesium.Cartographic.fromCartesian(cam.positionWC);
    const camAlt = carto.height;
    const groundAlt = this._location?.height ?? 0;
    const altAboveGround = Math.max(camAlt - groundAlt, 50); // at least 50m
    const fovy = cam.frustum.fovy ?? (60 * Math.PI) / 180;
    const canvasH = this._cesiumViewer.canvas.height;
    // Screen height in meters at the ground altitude
    const screenHeightMeters = 2 * Math.tan(fovy / 2) * altAboveGround;
    return screenHeightMeters / canvasH;
  }

  /** Set the full geo-reference in one call (origin + fine-tunes + source). */
  setGeoRef(georef: ModelGeoRef): void {
    // 1. Set base location (this resets offsets)
    this.setLocation(georef.origin, georef.source);
    // 2. Re-apply the saved fine-tunes on top of the base
    this._heading = georef.heading;
    if (this._sceneIsAnchored) {
      this._applySceneRotation();
    }
    this.setHeightOffset(georef.heightOffset);
    this.setEastOffset(georef.eastOffset);
    this.setNorthOffset(georef.northOffset);
    // Mark source (setLocation set it to "manual", override with the georef's source)
    this._geoRefSource = georef.source;
    this.onGeoRefChanged.trigger({ georef: this.geoRef });
  }

  /**
   * Associate the bridge with a project ID (used for localStorage persistence key).
   * Call this once after the project context is known.
   */
  setProjectId(projectId: string | null): void {
    this._projectId = projectId;
  }

  /** Persist the current geo-reference to localStorage. */
  async persistGeoRef(): Promise<boolean> {
    return saveGeoRef(this._projectId, this.geoRef, "manual");
  }

  /** Load the persisted geo-reference. Returns true if one was found and applied. */
  async restoreGeoRef(): Promise<boolean> {
    const stored = await loadGeoRef(this._projectId);
    if (!stored) return false;
    this.setGeoRef({
      origin: {
        latitude: stored.origin.latitude,
        longitude: stored.origin.longitude,
        height: stored.origin.height,
        heading: 0,
        pitch: -45,
      },
      heading: stored.heading,
      heightOffset: stored.heightOffset,
      eastOffset: stored.eastOffset,
      northOffset: stored.northOffset,
      source: "persisted",
    });
    return true;
  }

  /** Forget the persisted geo-reference (reset to IFC/default next time). */
  async clearPersistedGeoRef(): Promise<void> {
    await clearGeoRef(this._projectId);
  }

  /**
   * Get the current camera position as a GeoLocation (read from Cesium).
   */
  getCameraLocation(): GeoLocation | null {
    if (!this._cesiumViewer) return null;
    const Cesium = getCesium();
    const cam = this._cesiumViewer.camera;
    const carto = Cesium.Cartographic.fromCartesian(cam.positionWC);
    return {
      latitude: Cesium.Math.toDegrees(carto.latitude),
      longitude: Cesium.Math.toDegrees(carto.longitude),
      height: carto.height,
      heading: Cesium.Math.toDegrees(cam.heading),
      pitch: Cesium.Math.toDegrees(cam.pitch),
    };
  }

  /**
   * Fly camera to look at the BIM model from a comfortable distance.
   */
  flyToModel(): void {
    if (!this._location || !this._cesiumViewer) return;
    this._flyToLocation(this._location, 2);
  }

  // ═══════════════════════════════════════════════════════════════════════════
  // ONE-CLICK HIGH-LEVEL ACTIONS
  // ═══════════════════════════════════════════════════════════════════════════

  /**
   * "Mostrar en globo" — one-click action that sets up everything:
   *  1. Activates the globe if not already active
   *  2. Detects model type (building vs linear)
   *  3. Auto-snaps to ground elevation (async, best-effort)
   *  4. Picks the best default navigation mode for the model type
   *  5. Frames the model in the viewport
   *
   * If a location is passed, it takes precedence over the current _location
   * and any IFC-detected coordinates.
   */
  async showOnGlobe(location?: GeoLocation): Promise<void> {
    console.log(`[CesiumBridge] showOnGlobe called. param location=${location ? JSON.stringify(location) : "undefined"}, current _location=${this._location ? `(${this._location.latitude.toFixed(4)}, ${this._location.longitude.toFixed(4)})` : "null"}, source=${this._geoRefSource}`);
    // 1. Priority: explicit location > persisted > current _location (from IFC or default)
    if (location) {
      this._setLocation(location);
      this._geoRefSource = "manual";
      console.log(`[CesiumBridge] showOnGlobe: applied manual location (${location.latitude.toFixed(4)}, ${location.longitude.toFixed(4)})`);
    } else if (this._geoRefSource === "default" || this._geoRefSource === "ifc-site") {
      // Try to restore a persisted georef for this project (user may have saved it)
      try {
        if (await this.restoreGeoRef()) {
          console.log("[CesiumBridge] showOnGlobe: restored persisted georef for project");
        }
      } catch { /* ignore */ }
    }

    // 2. Ensure the globe is active
    if (!this._isActive) {
      await this.activate();
    }

    // 3. Refresh model type (may have changed since setup)
    this._refreshModelType();

    // 4. Snap to ground FIRST so the ENU origin is at the correct altitude.
    //    For linear models (pipelines, roads) we sample multiple points along
    //    the bbox and take the median — more representative than a single point.
    try {
      if (this._modelType === "linear") {
        await this.snapToGroundMultiPoint();
      } else {
        await this.snapToGround();
      }
    } catch (err) {
      console.warn("[CesiumBridge] showOnGlobe: snap failed (non-fatal):", err);
    }

    // 5. Default to SEALED mode (model + globe orbit together).
    //    Works for both buildings and linear infrastructure because the
    //    model is anchored to Three.js origin.
    if (this._navMode !== "sealed") {
      this.setNavMode("sealed");
    }

    // 6. Frame the model
    this.focusOnModel();

    console.log(`[CesiumBridge] showOnGlobe done — type=${this._modelType}, mode=${this._navMode}, source=${this._geoRefSource}`);
  }

  /**
   * "Centrar modelo" — always-works fallback to recover from a lost view.
   *
   * Uses a strategy that matches the current state:
   *  - Globe active:   flyTo the geographic position at a distance that fits
   *                    the BIM model bounding box. CameraSync (if sealed)
   *                    keeps Three.js aligned automatically.
   *  - Globe inactive: Three.js camera-controls.fitToBox on the model.
   */
  focusOnModel(): void {
    if (this._isActive && this._cesiumViewer && this._location) {
      // Globe active — move Cesium; CameraSync aligns Three.js if sealed
      this._flyToLocation(this._location, 1.2);
      return;
    }
    // Globe inactive — use Three.js controls to frame the model
    try {
      const controls: any = (this._world?.camera as any)?.controls;
      const box = this._getModelBox();
      if (!controls || !box) return;
      if (typeof controls.fitToBox === "function") {
        controls.fitToBox(box, true);
      } else {
        // Manual fallback
        const size = box.getSize(new THREE.Vector3());
        const center = box.getCenter(new THREE.Vector3());
        const maxDim = Math.max(size.x, size.y, size.z);
        const dist = maxDim * 1.5;
        const camera = this._world?.camera?.three as THREE.PerspectiveCamera | undefined;
        if (camera) {
          camera.position.set(center.x + dist, center.y + dist, center.z + dist);
          camera.lookAt(center);
        }
      }
    } catch (err) {
      console.warn("[CesiumBridge] focusOnModel failed:", err);
    }
  }

  /**
   * Multi-point ground snap for linear models.
   *
   * Samples terrain elevation at 5 points along the model's horizontal bbox
   * (center, NE/NW/SE/SW corners) and uses the MEDIAN elevation as the
   * reference ground level. More robust than single-point snapping for
   * pipelines/roads that cross varied terrain (hills, valleys).
   *
   * Only useful for linear models (bbox > 300m). For buildings, regular
   * snapToGround() is fine.
   */
  async snapToGroundMultiPoint(): Promise<number | null> {
    if (!this._cesiumViewer || !this._location) return null;
    try {
      const Cesium = getCesium();
      const scene = this._cesiumViewer.scene;

      // We need the original bounding box (before anchor). If anchored, the
      // visible box is centered at origin; we need the original dimensions,
      // which we stored as _sceneAnchorOffset (= negative of original center).
      let halfW = 500, halfD = 500; // defaults
      const box = this._getModelBox();
      if (box) {
        const size = box.getSize(new THREE.Vector3());
        halfW = size.x / 2;
        halfD = size.z / 2;
      }

      // Skip multi-point for small models — single point is enough
      if (halfW < 150 && halfD < 150) {
        return this.snapToGround();
      }

      // 5 sample points around the model center (ENU meters relative to origin)
      const samplesENU: Array<[number, number]> = [
        [0, 0],                  // center
        [halfW * 0.6, halfD * 0.6],  // NE
        [-halfW * 0.6, halfD * 0.6], // NW
        [halfW * 0.6, -halfD * 0.6], // SE
        [-halfW * 0.6, -halfD * 0.6], // SW
      ];

      const baseLat = this._location.latitude;
      const baseLng = this._location.longitude;
      const cosLat = Math.cos((baseLat * Math.PI) / 180);

      const cartos = samplesENU.map(([east, north]) =>
        Cesium.Cartographic.fromDegrees(
          baseLng + east / (111000 * cosLat),
          baseLat + north / 111000,
        ),
      );

      const results = await scene.sampleHeightMostDetailed(cartos);
      const heights = (results as any[])
        .map((r) => r?.height)
        .filter((h) => typeof h === "number" && isFinite(h));

      if (heights.length === 0) {
        console.warn("[CesiumBridge] multi-point snap: no samples returned, falling back to single-point");
        return this.snapToGround();
      }

      // Use median for robustness against outliers
      heights.sort((a, b) => a - b);
      const median = heights[Math.floor(heights.length / 2)];
      const min = heights[0];
      const max = heights[heights.length - 1];
      console.log(`[CesiumBridge] Multi-point snap: ${heights.length} samples, range=[${min.toFixed(1)}, ${max.toFixed(1)}]m, median=${median.toFixed(2)}m`);

      this._snappedGroundHeight = median;
      this._location.height = median;
      if ((window as any).Cesium) {
        try {
          this._cameraSync.setOrigin(this._location.longitude, this._location.latitude, this._location.height);
        } catch { /* ignore */ }
      }
      if (this._isActive && this._cesiumViewer) {
        this._flyToLocation(this._location, 2);
      }
      this.onLocationSet.trigger({ location: this._location });
      this.onGeoRefChanged.trigger({ georef: this.geoRef });
      return median;
    } catch (err) {
      console.warn("[CesiumBridge] snapToGroundMultiPoint failed:", err);
      return null;
    }
  }

  /**
   * Read the translation component of each loaded model's coordinationMatrix.
   *
   * When an IFC is authored in a projected CRS (e.g. ETRS89/UTM 30N = EPSG:25830)
   * and the geometry is stored directly in those UTM coordinates, Fragments
   * typically stores a "coordination matrix" whose translation represents the
   * world-space position of the IFC's (0, 0, 0). This is essentially the
   * UTM offset (E, N, H) of the project origin.
   *
   * Returns the translation of the first model that has a non-trivial matrix,
   * or null if none is available.
   */
  detectProjectedOriginFromIfc(): { x: number; y: number; z: number } | null {
    try {
      const fragments = this.components.get(OBC.FragmentsManager);
      for (const [modelId, model] of fragments.list) {
        // API differs across @thatopen/components versions:
        //   - 3.1.x: getCoordinationMatrix() method
        //   - 3.3.x: coordinationMatrix property
        let m: THREE.Matrix4 | undefined;
        const anyModel = model as any;
        if (typeof anyModel.getCoordinationMatrix === "function") {
          m = anyModel.getCoordinationMatrix();
        } else if (anyModel.coordinationMatrix) {
          m = anyModel.coordinationMatrix;
        }
        if (!m) continue;
        const pos = new THREE.Vector3();
        pos.setFromMatrixPosition(m);
        const magnitudeSq = pos.x * pos.x + pos.y * pos.y + pos.z * pos.z;
        if (magnitudeSq > 100) {
          console.log(
            `[CesiumBridge] Coordination matrix for "${modelId}": translation=(${pos.x.toFixed(2)}, ${pos.y.toFixed(2)}, ${pos.z.toFixed(2)})`,
          );
          return { x: pos.x, y: pos.y, z: pos.z };
        }
      }
      console.log("[CesiumBridge] No non-trivial coordinationMatrix found on any loaded model");
      return null;
    } catch (err) {
      console.warn("[CesiumBridge] detectProjectedOriginFromIfc failed:", err);
      return null;
    }
  }

  /**
   * "Snap to ground": query the Google 3D Tiles for the actual terrain
   * elevation at the model's effective geographic position (not the IfcSite
   * reference point — those can be kilometers apart for linear projects).
   *
   * The effective position = IfcSite lat/lng + model's offset in ENU meters,
   * converted to degrees. This ensures the altitude matches the terrain
   * right under the model, not somewhere else.
   *
   * Returns the new altitude in meters, or null on failure.
   */
  async snapToGround(): Promise<number | null> {
    if (!this._cesiumViewer || !this._location) return null;
    try {
      const Cesium = getCesium();
      const scene = this._cesiumViewer.scene;

      // Compute the model's actual geographic position (not the IfcSite).
      // Uses the un-anchored model center (stored in _sceneAnchorOffset when anchored).
      const { lat, lng } = this._computeModelGeoPosition();

      const cartographic = Cesium.Cartographic.fromDegrees(lng, lat);
      const results = await scene.sampleHeightMostDetailed([cartographic]);
      if (!results || results.length === 0) {
        console.warn("[CesiumBridge] sampleHeightMostDetailed returned nothing");
        return null;
      }
      const groundHeight = results[0].height;
      if (typeof groundHeight !== "number" || !isFinite(groundHeight)) {
        console.warn("[CesiumBridge] Ground height invalid:", groundHeight);
        return null;
      }
      console.log(`[CesiumBridge] Snapped to ground: ${groundHeight.toFixed(2)}m at model pos (${lat.toFixed(4)}, ${lng.toFixed(4)}) — IfcSite was (${this._location.latitude.toFixed(4)}, ${this._location.longitude.toFixed(4)})`);

      // Store snapped ground altitude. _location.height represents the
      // terrain elevation at the origin. Fine-tune heightOffset separately
      // shifts the scene in Three.js (see setHeightOffset).
      this._snappedGroundHeight = groundHeight;
      this._location.latitude = lat;
      this._location.longitude = lng;
      this._location.height = groundHeight;
      // Update camera sync + fly
      if ((window as any).Cesium) {
        try {
          this._cameraSync.setOrigin(this._location.longitude, this._location.latitude, this._location.height);
        } catch { /* ignore */ }
      }
      if (this._isActive && this._cesiumViewer) {
        this._flyToLocation(this._location, 2);
      }
      this.onLocationSet.trigger({ location: this._location });
      this.onGeoRefChanged.trigger({ georef: this.geoRef });
      return groundHeight;
    } catch (err) {
      console.warn("[CesiumBridge] snapToGround failed:", err);
      return null;
    }
  }

  /**
   * Compute the model's effective geographic position.
   *
   * After _anchorModelToOrigin(), the model is centered at Three.js (0, 0, 0)
   * which corresponds to the ENU origin = _location. So the model IS at
   * _location — no offset needed.
   *
   * If the model is NOT anchored (rare), we add the Three.js box center as
   * an ENU offset.
   */
  private _computeModelGeoPosition(): { lat: number; lng: number } {
    if (!this._location) return { lat: 0, lng: 0 };
    // If anchored: model is at Three.js origin = ENU origin = _location. No offset.
    if (this._sceneIsAnchored) {
      return { lat: this._location.latitude, lng: this._location.longitude };
    }
    // If not anchored: add the box center's ENU offset
    const box = this._getModelBox();
    if (!box) {
      return { lat: this._location.latitude, lng: this._location.longitude };
    }
    const c = box.getCenter(new THREE.Vector3());
    const eastM = c.x;
    const northM = -c.z;
    const latOffsetDeg = northM / 111000;
    const lngOffsetDeg =
      eastM / (111000 * Math.cos((this._location.latitude * Math.PI) / 180));
    return {
      lat: this._location.latitude + latOffsetDeg,
      lng: this._location.longitude + lngOffsetDeg,
    };
  }

  // ═══════════════════════════════════════════════════════════════════════════
  // NAVIGATION MODE
  // ═══════════════════════════════════════════════════════════════════════════

  /**
   * Switch navigation mode.
   *
   * - "globe": Cesium controls globe independently. Three.js model keeps
   *   its original camera — globe and model move independently.
   *
   * - "sealed": Cesium controls navigation, but the Three.js camera is
   *   synced to Cesium each frame (ENU frame at model origin). Orbiting
   *   rotates both globe and model together as a unified scene.
   *
   * Both modes use Cesium for input, so pointer-events stay on Cesium.
   * The difference is whether the Three.js camera follows Cesium or not.
   */
  setNavMode(mode: "globe" | "sealed"): void {
    if (!this._isActive) return;
    if (mode === this._navMode) return;

    this._navMode = mode;

    // Both modes: Cesium receives input (mouse/touch).
    if (this._threeCanvas) {
      this._threeCanvas.style.pointerEvents = "none";
    }
    if (this._cesiumViewer) {
      this._cesiumViewer.scene.screenSpaceCameraController.enableInputs = true;
    }

    if (mode === "sealed") {
      // IMPORTANT: Keep OBC camera-controls ENABLED in sealed mode so their
      // internal update() reads the target we set via setLookAt(). If disabled,
      // setLookAt has no effect. We gate user input via pointer-events:none,
      // not via controls.enabled.
      this._enableOrbitControls();

      // Disable smoothing/damping so CameraSync is applied INSTANTLY each frame.
      // Without this, the Three.js camera lags behind Cesium's, causing the
      // model to visually drift when orbiting.
      const controls: any = (this._world?.camera as any)?.controls;
      if (controls) {
        this._savedSmoothTime = controls.smoothTime;
        this._savedDraggingSmoothTime = controls.draggingSmoothTime;
        controls.smoothTime = 0;
        controls.draggingSmoothTime = 0;
      }

      // If model isn't anchored (rare), refresh its center so CameraSync
      // knows where to orbit around. If anchored, center stays at (0,0,0).
      if (!this._sceneIsAnchored) {
        this._updateModelCenter();
      }
      // Store Three.js camera state so we can restore it on "globe"
      this._saveThreeCameraState();
      console.log("[CesiumBridge] Nav mode: SEALED (model follows globe via CameraSync, smoothing disabled)");
    } else {
      // In globe mode, we disable controls so they don't move the camera —
      // the model should stay fixed at its original view.
      this._disableOrbitControls();
      this._restoreThreeCameraState();
      // Restore camera-controls smoothing to whatever the user had
      const controls: any = (this._world?.camera as any)?.controls;
      if (controls) {
        if (this._savedSmoothTime !== null) controls.smoothTime = this._savedSmoothTime;
        if (this._savedDraggingSmoothTime !== null) controls.draggingSmoothTime = this._savedDraggingSmoothTime;
      }
      console.log("[CesiumBridge] Nav mode: GLOBE (independent — model stays put)");
    }

    this.onNavModeChanged.trigger({ mode });
  }

  toggleNavMode(): void {
    this.setNavMode(this._navMode === "globe" ? "sealed" : "globe");
  }

  // ── Three.js camera state backup (for switching between modes) ──
  private _savedThreeCamera: {
    position: THREE.Vector3;
    up: THREE.Vector3;
    fov: number;
    near: number;
    far: number;
    quaternion: THREE.Quaternion;
  } | null = null;

  private _saveThreeCameraState(): void {
    const cam = this._world?.camera?.three as THREE.PerspectiveCamera | undefined;
    if (!cam) return;
    this._savedThreeCamera = {
      position: cam.position.clone(),
      up: cam.up.clone(),
      fov: cam.fov,
      near: cam.near,
      far: cam.far,
      quaternion: cam.quaternion.clone(),
    };
  }

  private _restoreThreeCameraState(): void {
    const cam = this._world?.camera?.three as THREE.PerspectiveCamera | undefined;
    if (!cam || !this._savedThreeCamera) return;
    cam.position.copy(this._savedThreeCamera.position);
    cam.up.copy(this._savedThreeCamera.up);
    cam.fov = this._savedThreeCamera.fov;
    cam.near = this._savedThreeCamera.near;
    cam.far = this._savedThreeCamera.far;
    cam.quaternion.copy(this._savedThreeCamera.quaternion);
    cam.updateProjectionMatrix();
  }

  /**
   * Get the globe surface position under a screen pixel.
   * Useful for placing models by clicking on the globe.
   */
  pickGlobePosition(screenX: number, screenY: number): GeoLocation | null {
    if (!this._cesiumViewer) return null;
    const Cesium = getCesium();
    const scene = this._cesiumViewer.scene;
    const cartesian = scene.pickPosition(
      new Cesium.Cartesian2(screenX, screenY),
    );
    if (!Cesium.defined(cartesian)) {
      // Fallback: pick on ellipsoid
      const ray = this._cesiumViewer.camera.getPickRay(
        new Cesium.Cartesian2(screenX, screenY),
      );
      if (!ray) return null;
      const ellipsoidPick = scene.globe.pick(ray, scene);
      if (!ellipsoidPick) return null;
      const carto = Cesium.Cartographic.fromCartesian(ellipsoidPick);
      return {
        latitude: Cesium.Math.toDegrees(carto.latitude),
        longitude: Cesium.Math.toDegrees(carto.longitude),
        height: carto.height,
      };
    }
    const carto = Cesium.Cartographic.fromCartesian(cartesian);
    return {
      latitude: Cesium.Math.toDegrees(carto.latitude),
      longitude: Cesium.Math.toDegrees(carto.longitude),
      height: carto.height,
    };
  }

  // ═══════════════════════════════════════════════════════════════════════════
  // LABELS (BC3 budget overlay on globe)
  // ═══════════════════════════════════════════════════════════════════════════

  /**
   * Show a project info label on the globe at the model's location.
   */
  showProjectLabel(projectName: string, totalBudget?: number): void {
    if (!this._location) return;
    this._labels.addProjectLabel(this._location, projectName, totalBudget);
  }

  /**
   * Show BC3 chapter breakdown labels around the model.
   */
  showChapterLabels(
    chapters: Array<{ code: string; name: string; total: number }>,
  ): void {
    if (!this._location) return;
    this._labels.addChapterLabels(this._location, chapters);
  }

  /**
   * Clear all labels from the globe.
   */
  clearLabels(): void {
    this._labels.clearAll();
  }

  /** Access the labels manager for advanced usage. */
  get labels(): CesiumLabels {
    return this._labels;
  }

  // ═══════════════════════════════════════════════════════════════════════════
  // MODEL TRANSFORM
  // ═══════════════════════════════════════════════════════════════════════════

  /**
   * Apply geographic transforms to all loaded fragment models so they
   * appear at the correct position relative to the globe origin.
   *
   * Call this after models load or when location changes.
   */
  applyModelTransforms(): void {
    if (!this._location) return;

    const fragments = this.components.get(OBC.FragmentsManager);

    for (const [_, model] of fragments.list) {
      const anyModel = model as any;
      const coordMatrix = typeof anyModel.getCoordinationMatrix === "function"
        ? anyModel.getCoordinationMatrix()
        : anyModel.coordinationMatrix;
      if (coordMatrix) {
        console.log(`[CesiumBridge] Model "${model.modelId}" has coordination matrix`);
      }
    }
  }

  // ═══════════════════════════════════════════════════════════════════════════
  // DISPOSE
  // ═══════════════════════════════════════════════════════════════════════════

  dispose(): void {
    this.deactivate();
    this.onModeChanged.reset();
    this.onLocationSet.reset();
    this.onCesiumReady.reset();
    this.onNavModeChanged.reset();
    this.onModelTypeDetected.reset();
    this.onGeoRefChanged.reset();
    this.onAdjustModeChanged.reset();
    this.onDisposed.trigger(undefined);
    this.onDisposed.reset();
  }

  // ═══════════════════════════════════════════════════════════════════════════
  // PRIVATE
  // ═══════════════════════════════════════════════════════════════════════════

  private _setLocation(location: GeoLocation): void {
    this._location = location;
    // Only update the camera sync origin if Cesium is already loaded.
    // If setLocation is called before activate() (e.g. user clicks "Aplicar"
    // before "Toggle Globe"), Cesium isn't available yet — the origin will
    // be set when activate() runs _setLocation(loc) internally.
    if ((window as any).Cesium) {
      try {
        this._cameraSync.setOrigin(location.longitude, location.latitude, location.height);
      } catch (err) {
        console.warn("[CesiumBridge] CameraSync setOrigin failed:", err);
      }
    }
  }

  /**
   * Fly Cesium camera to frame the target point using Heading/Pitch/Range.
   *
   * IMPORTANT: We use flyToBoundingSphere (not setView/flyTo with altitude)
   * because setView with a high destination + pitch=-45 places the camera
   * DIRECTLY above the point looking 45° forward — meaning the target is
   * BEHIND the camera's view, not centered. flyToBoundingSphere with
   * HeadingPitchRange correctly positions the camera at `range` from the
   * target, with the camera's forward direction pointing AT the target.
   */
  private _flyToLocation(loc: GeoLocation, duration: number): void {
    if (!this._cesiumViewer) return;
    const Cesium = getCesium();

    // Target = the geographic point at its ground altitude
    const target = Cesium.Cartesian3.fromDegrees(
      loc.longitude,
      loc.latitude,
      loc.height ?? 0,
    );

    // Range = camera-to-target distance, based on model size
    const range = this._computeModelViewDistance();
    const heading = Cesium.Math.toRadians(loc.heading ?? 0);
    const pitch = Cesium.Math.toRadians(loc.pitch ?? -45);

    const bs = new Cesium.BoundingSphere(target, Math.max(range * 0.5, 10));
    const offset = new Cesium.HeadingPitchRange(heading, pitch, range);

    if (duration === 0) {
      this._cesiumViewer.camera.viewBoundingSphere(bs, offset);
      // viewBoundingSphere locks the reference frame; unlock for free nav
      this._cesiumViewer.camera.lookAtTransform(Cesium.Matrix4.IDENTITY);
    } else {
      this._cesiumViewer.camera.flyToBoundingSphere(bs, {
        duration,
        offset,
        complete: () => {
          // Unlock the reference frame after fly completes
          this._cesiumViewer?.camera.lookAtTransform(Cesium.Matrix4.IDENTITY);
        },
      });
    }
  }

  /**
   * Compute a reasonable camera distance to show the BIM model at a useful scale.
   * Uses the scene's bounding box — a 10m house gets a ~50m view, a 200m
   * campus gets a ~400m view, etc. Falls back to 300m for unknown scenes.
   */
  private _computeModelViewDistance(): number {
    const box = this._getModelBox();
    if (!box) return 300;
    const size = box.getSize(new THREE.Vector3());
    const maxDim = Math.max(size.x, size.y, size.z);
    // Multiply by ~2 so the whole model fits nicely in the viewport
    const dist = Math.max(maxDim * 2, 80);
    // Clamp: min 80m (tiny models), max 5000m (huge sites)
    return Math.min(dist, 5000);
  }

  /**
   * Get the BIM model's bounding box in Three.js world coords.
   * Returns null if the scene is empty or the box is invalid.
   */
  private _getModelBox(): THREE.Box3 | null {
    try {
      const scene = this._world?.scene?.three;
      if (!scene) return null;
      const box = new THREE.Box3().setFromObject(scene);
      if (!isFinite(box.min.x) || !isFinite(box.max.x)) return null;
      if (box.min.x === box.max.x && box.min.y === box.max.y) return null;
      return box;
    } catch {
      return null;
    }
  }

  /**
   * Detect whether the loaded model is a "building" (compact, < 500m horizontal)
   * or "linear" infrastructure (pipeline, road, bridge — > 500m horizontal extent).
   *
   * The strategy differs per type:
   *  - building: default "sealed" mode, orbit around the building base
   *  - linear:   default "globe" mode (free Cesium nav), pivot = IfcSite point
   */
  private _detectModelType(): "building" | "linear" {
    const box = this._getModelBox();
    if (!box) return "building";
    const size = box.getSize(new THREE.Vector3());
    // Horizontal extent (X, Z in Three.js Y-up)
    const horizontalMax = Math.max(size.x, size.z);
    return horizontalMax > 500 ? "linear" : "building";
  }

  /**
   * Re-detect the model type and fire the event if it changed.
   * Call this on activate and whenever models are loaded/unloaded.
   */
  private _refreshModelType(): void {
    const type = this._detectModelType();
    if (type !== this._modelType) {
      this._modelType = type;
      this.onModelTypeDetected.trigger({ type });
      console.log(`[CesiumBridge] Model type: ${type.toUpperCase()}`);
    }
  }

  /**
   * Compute the BIM model's GROUND-LEVEL center in Three.js world coordinates.
   * Used as an offset in CameraSync so the sealed camera orbits around the
   * BASE of the model (matches the globe's ground level), not its middle.
   *
   * X, Z → center of the bounding box (horizontal center)
   * Y    → bottom of the bounding box (ground level of the model)
   */
  private _updateModelCenter(): void {
    const box = this._getModelBox();
    if (!box) {
      this._modelCenter.set(0, 0, 0);
      return;
    }
    const xzCenter = new THREE.Vector3();
    box.getCenter(xzCenter);
    // Align orbit target with model's ground (bottom of bounding box)
    this._modelCenter.set(xzCenter.x, box.min.y, xzCenter.z);
    console.log(`[CesiumBridge] Model ground-center: (${this._modelCenter.x.toFixed(1)}, ${this._modelCenter.y.toFixed(1)}, ${this._modelCenter.z.toFixed(1)}) — box height: ${(box.max.y - box.min.y).toFixed(1)}m`);
  }

  /**
   * Anchor the BIM model to the Three.js world origin so that:
   *  - Its bottom (box.min.y) aligns with Y=0 (ground level)
   *  - Its horizontal center (box.getCenter.xz) aligns with X=0, Z=0
   *
   * This makes the model "sit" on the ground because CameraSync places
   * Cesium's ENU origin at Three.js (0,0,0), and the ENU origin is at the
   * ground elevation (after snapToGround).
   *
   * The offset is saved so _unanchorModel() can reverse it on deactivate.
   */
  private _anchorModelToOrigin(): void {
    if (this._sceneIsAnchored) return; // Already anchored
    const box = this._getModelBox();
    const scene = this._world?.scene?.three;
    if (!box || !scene) return;

    // Reset rotation + position so the box computation is in the identity frame
    scene.rotation.set(0, 0, 0);
    scene.position.set(0, 0, 0);
    scene.updateMatrixWorld(true);

    // Re-read box after reset
    const boxFresh = new THREE.Box3().setFromObject(scene);
    const center = boxFresh.getCenter(new THREE.Vector3());

    // Anchor offset: (-horizontal center, -bottom, -horizontal center)
    // Applied to scene.position so model ends up at origin with bottom at y=0
    const offset = new THREE.Vector3(-center.x, -boxFresh.min.y, -center.z);
    this._sceneAnchorOffset.copy(offset);
    this._sceneIsAnchored = true;

    // Model is now at Three.js origin → camera sync target = (0, 0, 0)
    this._modelCenter.set(0, 0, 0);

    // Apply scene.position = anchor + fine-tune (may be 0 on first activation)
    this._applyScenePosition();
    // Apply current heading rotation (fine-tune)
    this._applySceneRotation();

    console.log(`[CesiumBridge] Model anchored (anchor offset: ${offset.x.toFixed(1)}, ${offset.y.toFixed(1)}, ${offset.z.toFixed(1)}; fine-tune: E=${this._eastOffset}, N=${this._northOffset}, H=${this._heightOffset}, rot=${this._heading}°)`);
  }

  /**
   * Apply the current heading as a Y-axis rotation on the scene.
   * Heading is clockwise from North. In Three.js (Y-up, right-handed) a
   * positive Y rotation is counter-clockwise when viewed from above, so
   * we negate the heading to get clockwise behaviour.
   */
  private _applySceneRotation(): void {
    const scene = this._world?.scene?.three;
    if (!scene) return;
    const rad = (this._heading * Math.PI) / 180;
    scene.rotation.set(0, -rad, 0);
    scene.updateMatrixWorld(true);
  }

  /** Restore the scene's original position AND rotation (reverses _anchorModelToOrigin). */
  private _unanchorModel(): void {
    if (!this._sceneIsAnchored) return;
    const scene = this._world?.scene?.three;
    if (!scene) return;
    scene.position.sub(this._sceneAnchorOffset);
    scene.rotation.set(0, 0, 0);
    scene.updateMatrixWorld(true);
    this._sceneAnchorOffset.set(0, 0, 0);
    this._sceneIsAnchored = false;
    // Re-compute the real model center after un-anchoring
    this._updateModelCenter();
    console.log("[CesiumBridge] Model un-anchored (restored original position & rotation)");
  }

  // ── Imagery layer setup ──

  /**
   * Add imagery and 3D tilesets to the Cesium viewer.
   *
   * Layers:
   * 1. NaturalEarthII — low-res fallback base (bundled with Cesium, no Workers)
   * 2. Google Photorealistic 3D Tiles — real-world buildings with orthofotos
   *    (Cesium Ion Asset ID 2275207). Includes both imagery AND 3D buildings,
   *    so no separate Bing Maps imagery layer is needed when this loads.
   * 3. Fallback: Cesium Ion Bing Maps (Asset ID 2) if Google tiles fail.
   */
  private async _addImagery(Cesium: any): Promise<void> {
    // ── Layer 0: NaturalEarthII (always works, no network needed) ──
    try {
      const naturalEarth = await Cesium.TileMapServiceImageryProvider.fromUrl(
        Cesium.buildModuleUrl("Assets/Textures/NaturalEarthII"),
      );
      this._cesiumViewer.imageryLayers.addImageryProvider(naturalEarth);
      console.log("[CesiumBridge] NaturalEarthII base imagery added ✓");
    } catch (err) {
      console.warn("[CesiumBridge] NaturalEarthII failed:", err);
    }

    // ── Google Photorealistic 3D Tiles (real buildings with orthofotos) ──
    // Asset ID 2275207 = Google's 3D tiles via Cesium Ion.
    // Provides photorealistic textured buildings worldwide — replaces both
    // Bing Maps imagery AND OSM Buildings with a single high-quality layer.
    let googleTilesLoaded = false;
    try {
      const googleTileset = await Cesium.Cesium3DTileset.fromIonAssetId(2275207);
      this._cesiumViewer.scene.primitives.add(googleTileset);
      googleTilesLoaded = true;
      console.log("[CesiumBridge] Google Photorealistic 3D Tiles added ✓");
    } catch (err) {
      console.warn("[CesiumBridge] Google Photorealistic 3D Tiles failed:", err);
    }

    // ── Fallback: Cesium Ion Bing Maps (only if Google tiles failed) ──
    if (!googleTilesLoaded) {
      try {
        const bingIon = await Cesium.IonImageryProvider.fromAssetId(2);
        this._cesiumViewer.imageryLayers.addImageryProvider(bingIon);
        console.log("[CesiumBridge] Fallback: Cesium Ion Bing Maps imagery added ✓");
      } catch (err) {
        console.warn("[CesiumBridge] Cesium Ion Bing Maps fallback failed:", err);
      }
    }
  }

  // ── OrbitControls management ──

  private _disableOrbitControls(): void {
    if (!this._world?.camera) return;
    const camera = this._world.camera as any;
    if (camera.controls) {
      this._orbitControlsWereEnabled = camera.controls.enabled;
      camera.controls.enabled = false;
      console.log("[CesiumBridge] Three.js OrbitControls disabled");
    }
  }

  private _enableOrbitControls(): void {
    if (!this._world?.camera) return;
    const camera = this._world.camera as any;
    if (camera.controls) {
      camera.controls.enabled = this._orbitControlsWereEnabled;
      console.log("[CesiumBridge] Three.js OrbitControls restored");
    }
  }

  // ── Click forwarding from Cesium → Three.js Highlighter ──

  private _setupCesiumClickForwarding(): void {
    if (!this._cesiumViewer) return;
    const Cesium = getCesium();

    this._cesiumEventHandler = new Cesium.ScreenSpaceEventHandler(
      this._cesiumViewer.scene.canvas,
    );

    // Forward left-click to Three.js highlighter via synthetic event
    this._cesiumEventHandler.setInputAction(
      (movement: any) => {
        if (!this._threeCanvas) return;
        const { position } = movement;
        if (!position) return;

        // Create a synthetic pointer event at the same screen position
        // so the Three.js raycaster can pick BIM elements
        const syntheticEvent = new PointerEvent("pointerup", {
          clientX: position.x + (this._threeCanvas.getBoundingClientRect().left ?? 0),
          clientY: position.y + (this._threeCanvas.getBoundingClientRect().top ?? 0),
          bubbles: true,
          cancelable: true,
        });

        // Temporarily enable pointer events on Three.js canvas
        this._threeCanvas.style.pointerEvents = "auto";
        this._threeCanvas.dispatchEvent(syntheticEvent);
        requestAnimationFrame(() => {
          if (this._threeCanvas && this._isActive) {
            this._threeCanvas.style.pointerEvents = "none";
          }
        });
      },
      Cesium.ScreenSpaceEventType.LEFT_CLICK,
    );
  }

  // ── Resize observer ──

  private _setupResizeObserver(): void {
    if (!this._parentElement) return;

    this._resizeObserver = new ResizeObserver(() => {
      if (!this._cesiumViewer || this._cesiumViewer.isDestroyed()) return;
      if (this._world?.renderer && this._parentElement) {
        const { width, height } = this._parentElement.getBoundingClientRect();
        this._world.renderer.three.setSize(width, height, false);
      }
    });

    this._resizeObserver.observe(this._parentElement);
  }

  // ── Unified render loop ──

  private _frameCount = 0;

  private _startRenderLoop(): void {
    this._frameCount = 0;

    const threeRenderer = this._world?.renderer?.three;
    const threeCamera = this._world?.camera?.three as THREE.PerspectiveCamera | undefined;
    const threeScene = this._world?.scene?.three;
    // OBC's camera-controls (yomotsu) — needed to properly move the camera
    // in sealed mode (setLookAt updates the controls' internal state).
    const cameraControls = (this._world?.camera as any)?.controls;

    const loop = () => {
      if (!this._isActive || !this._cesiumViewer || this._cesiumViewer.isDestroyed()) return;

      // 1. Render Cesium globe
      try {
        this._cesiumViewer.render();
      } catch (err) {
        // Cesium occasionally throws on tile load errors
      }

      // 2. In "sealed" mode, sync Three.js camera to Cesium's camera so the
      // model appears attached to the globe (orbit together as one scene).
      // In "globe" mode, Three.js camera stays put and the model is drawn
      // from its original viewpoint (independent navigation).
      if (this._navMode === "sealed" && threeCamera) {
        try {
          // Pass cameraControls so the sync uses setLookAt() — otherwise
          // OBC's controls would overwrite our camera position each frame.
          // Pass modelCenter so the camera orbits around the actual model
          // (not around Three.js world origin, which may be empty space).
          this._cameraSync.sync(
            this._cesiumViewer,
            threeCamera,
            cameraControls,
            this._modelCenter,
          );
        } catch (err) {
          // Sync errors shouldn't kill the loop
        }
      }

      // 3. Render Three.js (BIM model)
      if (threeRenderer && threeScene && threeCamera) {
        try {
          threeRenderer.render(threeScene, threeCamera);
        } catch (err) {
          // Three.js render errors
        }
      }

      this._frameCount++;
      if (this._frameCount === 1) {
        const cs = this._cesiumViewer?.canvas;
        console.log(`[CesiumBridge] First frame rendered. Cesium: ${cs?.width}x${cs?.height}, Three.js overlay active`);
      }

      this._animationFrameId = requestAnimationFrame(loop);
    };

    this._animationFrameId = requestAnimationFrame(loop);
  }
}

export * from "./src";

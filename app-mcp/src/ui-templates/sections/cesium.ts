/**
 * Cesium Globe panel — UI for activating, georeferencing, and fine-tuning
 * the BIM model on a 3D globe (Google Photorealistic 3D Tiles via Cesium).
 *
 * Adapted from Bc3-TOC-Builder/src/ui-components/cesium-panel/src/index.ts
 * Differences vs reference:
 *   - Lives in app-mcp/src/ui-templates/sections/ (single file)
 *   - Uses our BC3 source (../../bc3) instead of Bc3Manager component
 *   - Imports paths use "../../bim-components/CesiumBridge" etc.
 */
import * as BUI from "@thatopen/ui";
import * as OBC from "@thatopen/components";
import { CesiumBridge } from "../../bim-components/CesiumBridge";
import { GeoLocator } from "../../bim-components/GeoLocator";
import { decimalToDMS } from "../../bim-components/CesiumBridge/src/coordinate-utils";
import { utmToWgs84, wgs84ToUtm } from "../../bim-components/CesiumBridge/src/utm";
import { appIcons } from "../../globals";
import { getBC3Tree } from "./bc3";
import type { GeoRefSource } from "../../bim-components/CesiumBridge/src/types";

export interface CesiumPanelState {
  components: OBC.Components;
}

// ── Preset locations ──
const PRESETS: Record<string, { lat: number; lng: number; name: string }> = {
  barcelona: { lat: 41.3874, lng: 2.1686, name: "Barcelona" },
  madrid:    { lat: 40.4168, lng: -3.7038, name: "Madrid" },
  london:    { lat: 51.5074, lng: -0.1278, name: "London" },
  paris:     { lat: 48.8566, lng: 2.3522, name: "Paris" },
  newYork:   { lat: 40.7128, lng: -74.0060, name: "New York" },
  dubai:     { lat: 25.2048, lng: 55.2708, name: "Dubai" },
};

// Human-friendly source labels
const SOURCE_LABELS: Record<GeoRefSource, { label: string; color: string }> = {
  persisted:           { label: "Guardado en proyecto ✓", color: "#4caf50" },
  "ifc-mapconversion": { label: "IfcMapConversion (fiable)", color: "#4caf50" },
  "ifc-site":          { label: "IfcSite (posiblemente incorrecto)", color: "#ff9800" },
  manual:              { label: "Manual", color: "#64b5f6" },
  default:             { label: "Por defecto", color: "#888" },
};

let _coordsInterval: ReturnType<typeof setInterval> | null = null;
/**
 * Flag: once the user types in any origin input, we stop auto-overwriting it
 * from incoming events (GeoLocator detection, setLocation from snap, etc.).
 */
let _userEditedInputs = false;

export const cesiumPanelTemplate: BUI.StatefullComponent<CesiumPanelState> = (
  state,
) => {
  const { components } = state;

  // ── DOM access via live document query (robust against re-renders) ──
  const $input = (id: string): HTMLInputElement | null =>
    (document.getElementById(id) as HTMLInputElement) || null;
  const $el = (id: string): HTMLElement | null =>
    document.getElementById(id);

  // ── Label updaters ──
  const updateLocationLabel = () => {
    const locLabelEl = $el("cesium-loc-label");
    if (!locLabelEl) return;
    try {
      const loc = components.get(CesiumBridge).location;
      if (loc) {
        locLabelEl.textContent = `${loc.latitude.toFixed(5)}, ${loc.longitude.toFixed(5)} | ${loc.height.toFixed(0)}m`;
        locLabelEl.style.color = "#4caf50";
      } else {
        locLabelEl.textContent = "Sin ubicación";
        locLabelEl.style.color = "#888";
      }
    } catch { /* ignore */ }
  };

  const updateTypeLabel = (type?: "building" | "linear") => {
    const typeLabelEl = $el("cesium-type-label");
    if (!typeLabelEl) return;
    try {
      const t = type ?? components.get(CesiumBridge).modelType;
      typeLabelEl.textContent = t === "linear" ? "Infraestructura lineal" : "Edificio";
      typeLabelEl.style.color = "#64b5f6";
    } catch { /* ignore */ }
  };

  const updateSourceLabel = (source?: GeoRefSource) => {
    const sourceLabelEl = $el("cesium-source-label");
    if (!sourceLabelEl) return;
    try {
      const s = source ?? components.get(CesiumBridge).geoRefSource;
      const info = SOURCE_LABELS[s] ?? { label: s, color: "#888" };
      sourceLabelEl.textContent = info.label;
      sourceLabelEl.style.color = info.color;
    } catch { /* ignore */ }
  };

  const updateModeLabel = () => {
    const modeLabelEl = $el("cesium-mode-label");
    if (!modeLabelEl) return;
    try {
      const mode = components.get(CesiumBridge).navMode;
      modeLabelEl.textContent = mode === "sealed"
        ? "🔗 Sellado — modelo y globo juntos"
        : "🌐 Libre — navegación independiente";
      modeLabelEl.style.color = mode === "sealed" ? "#4caf50" : "#64b5f6";
    } catch { /* ignore */ }
  };

  const syncFormFromBridge = () => {
    try {
      const bridge = components.get(CesiumBridge);
      const loc = bridge.location;
      if (loc) {
        const latEl = $input("cesium-lat");
        const lngEl = $input("cesium-lng");
        const hEl = $input("cesium-height");
        if (latEl) latEl.value = loc.latitude.toFixed(6);
        if (lngEl) lngEl.value = loc.longitude.toFixed(6);
        if (hEl) hEl.value = loc.height.toFixed(1);
        const utm = wgs84ToUtm(loc.latitude, loc.longitude);
        const utmEastEl = $input("cesium-utm-e");
        const utmNorthEl = $input("cesium-utm-n");
        const utmZoneEl = $input("cesium-utm-zone");
        if (utmEastEl) utmEastEl.value = utm.easting.toFixed(1);
        if (utmNorthEl) utmNorthEl.value = utm.northing.toFixed(1);
        if (utmZoneEl) utmZoneEl.value = utm.zone.toString();
      }
      const hdgEl = $input("cesium-heading");
      if (hdgEl) hdgEl.value = bridge.heading.toFixed(1);
      const hOffEl = $input("cesium-height-offset");
      const eOffEl = $input("cesium-east-offset");
      const nOffEl = $input("cesium-north-offset");
      if (hOffEl) hOffEl.value = bridge.heightOffset.toFixed(2);
      if (eOffEl) eOffEl.value = bridge.eastOffset.toFixed(2);
      if (nOffEl) nOffEl.value = bridge.northOffset.toFixed(2);
    } catch { /* ignore */ }
  };

  const updateCoords = () => {
    const coordsEl = $el("cesium-coords");
    if (!coordsEl) return;
    try {
      const bridge = components.get(CesiumBridge);
      if (!bridge.isActive) return;
      const loc = bridge.getCameraLocation();
      if (loc) {
        coordsEl.textContent =
          `${decimalToDMS(loc.latitude, true)}  ${decimalToDMS(loc.longitude, false)}  H:${loc.height.toFixed(0)}m`;
      }
    } catch {
      coordsEl.textContent = "—";
    }
  };

  const parseLocaleNumber = (s: string | undefined | null): number => {
    if (!s) return NaN;
    const normalized = String(s).trim().replace(/\s+/g, "").replace(",", ".");
    return parseFloat(normalized);
  };

  const readWgs84 = () => {
    const latRaw = $input("cesium-lat")?.value;
    const lngRaw = $input("cesium-lng")?.value;
    const hRaw = $input("cesium-height")?.value;
    const lat = parseLocaleNumber(latRaw);
    const lng = parseLocaleNumber(lngRaw);
    const h = parseLocaleNumber(hRaw);
    if (isNaN(lat) || isNaN(lng)) return null;
    return { latitude: lat, longitude: lng, height: isNaN(h) ? 0 : h, heading: 0, pitch: -45 };
  };

  const onInputEdit = () => {
    if (!_userEditedInputs) {
      console.log("[CesiumPanel] User edited an input — sync from bridge disabled");
      _userEditedInputs = true;
    }
  };

  const initializePanel = () => {
    if (!_userEditedInputs) syncFormFromBridge();
    updateLocationLabel();
    updateTypeLabel();
    updateSourceLabel();
    updateModeLabel();
    try {
      const bridge = components.get(CesiumBridge);
      bridge.onNavModeChanged.add(() => updateModeLabel());
      bridge.onModelTypeDetected.add(({ type }) => updateTypeLabel(type));
      bridge.onLocationSet.add(() => {
        updateLocationLabel();
        if (!_userEditedInputs) syncFormFromBridge();
      });
      bridge.onGeoRefChanged.add(({ georef }) => {
        updateSourceLabel(georef.source);
        if (!_userEditedInputs) syncFormFromBridge();
      });
    } catch { /* ignore */ }
  };

  // ═══════════════════════════════════════════════════════════════════════════
  // PRIMARY ACTIONS
  // ═══════════════════════════════════════════════════════════════════════════

  const onShowOnGlobe = async ({ target }: { target: BUI.Button }) => {
    try {
      const bridge = components.get(CesiumBridge);
      const manualLoc = readWgs84();
      target.loading = true;
      await bridge.showOnGlobe(manualLoc ?? undefined);
      target.loading = false;
      const statusEl = $el("cesium-status");
      if (statusEl) { statusEl.textContent = "Globo activo"; statusEl.style.color = "#4caf50"; }
      updateLocationLabel();
      updateTypeLabel();
      updateModeLabel();
      updateSourceLabel();
      if (_coordsInterval) clearInterval(_coordsInterval);
      _coordsInterval = setInterval(updateCoords, 2000);
      updateCoords();
    } catch (err) {
      target.loading = false;
      console.error("[CesiumPanel] showOnGlobe failed:", err);
    }
  };

  const onHideGlobe = () => {
    try {
      const bridge = components.get(CesiumBridge);
      if (bridge.isActive) bridge.deactivate();
      const statusEl = $el("cesium-status");
      if (statusEl) { statusEl.textContent = "Globo inactivo"; statusEl.style.color = "#999"; }
      if (_coordsInterval) { clearInterval(_coordsInterval); _coordsInterval = null; }
      const coordsEl = $el("cesium-coords");
      if (coordsEl) coordsEl.textContent = "—";
    } catch (err) { console.error("[CesiumPanel]", err); }
  };

  const onFocusModel = () => {
    try { components.get(CesiumBridge).focusOnModel(); }
    catch (err) { console.error("[CesiumPanel] focusOnModel failed:", err); }
  };

  const onToggleMode = () => {
    try {
      const bridge = components.get(CesiumBridge);
      if (!bridge.isActive) { console.warn("[CesiumPanel] Activate the globe first"); return; }
      bridge.toggleNavMode();
      updateModeLabel();
    } catch (err) { console.error("[CesiumPanel]", err); }
  };

  // ═══════════════════════════════════════════════════════════════════════════
  // ADVANCED — geo-reference management
  // ═══════════════════════════════════════════════════════════════════════════

  const applyOriginAndShow = async (loc: { latitude: number; longitude: number; height: number; heading: number; pitch: number }) => {
    try {
      const bridge = components.get(CesiumBridge);
      if (bridge.isActive) {
        bridge.setLocation(loc, "manual");
        try {
          const newHeight = await bridge.snapToGround();
          if (newHeight !== null) {
            console.log(`[CesiumPanel] Re-snapped after apply: ${newHeight.toFixed(2)}m`);
          }
        } catch (err) {
          console.warn("[CesiumPanel] snapToGround after apply failed:", err);
        }
      } else {
        await bridge.showOnGlobe(loc);
        const statusEl = $el("cesium-status");
        if (statusEl) { statusEl.textContent = "Globo activo"; statusEl.style.color = "#4caf50"; }
        if (_coordsInterval) clearInterval(_coordsInterval);
        _coordsInterval = setInterval(updateCoords, 2000);
        updateCoords();
      }
      updateLocationLabel();
      updateSourceLabel();
      updateTypeLabel();
      updateModeLabel();
    } catch (err) { console.error("[CesiumPanel] applyOriginAndShow failed:", err); }
  };

  const onApplyWgs84 = async () => {
    const loc = readWgs84();
    if (!loc) {
      console.warn("[CesiumPanel] Invalid WGS84 coords — check format (use '.' as decimal separator)");
      const statusEl = $el("cesium-status");
      if (statusEl) {
        statusEl.textContent = "Lat/Lng inválidos";
        statusEl.style.color = "#ff5252";
      }
      return;
    }
    await applyOriginAndShow(loc);
  };

  const onApplyUtm = async () => {
    const eRaw = $input("cesium-utm-e")?.value;
    const nRaw = $input("cesium-utm-n")?.value;
    const zRaw = $input("cesium-utm-zone")?.value ?? "30";
    const e = parseLocaleNumber(eRaw);
    const n = parseLocaleNumber(nRaw);
    const z = parseInt(zRaw.replace(",", "."), 10);
    if (isNaN(e) || isNaN(n) || isNaN(z) || z < 1 || z > 60) {
      console.warn(`[CesiumPanel] Invalid UTM coords: E=${e}, N=${n}, Zone=${z}`);
      const statusEl = $el("cesium-status");
      if (statusEl) { statusEl.textContent = "UTM inválido"; statusEl.style.color = "#ff5252"; }
      return;
    }
    const hRaw = $input("cesium-height")?.value;
    const h = parseLocaleNumber(hRaw);
    const wgs = utmToWgs84(e, n, z, true);
    console.log(`[CesiumPanel] UTM (${e.toFixed(1)}, ${n.toFixed(1)}, zone ${z}) → WGS84 (${wgs.latitude.toFixed(6)}, ${wgs.longitude.toFixed(6)})`);
    const latEl = $input("cesium-lat");
    const lngEl = $input("cesium-lng");
    if (latEl) latEl.value = wgs.latitude.toFixed(6);
    if (lngEl) lngEl.value = wgs.longitude.toFixed(6);
    await applyOriginAndShow({
      latitude: wgs.latitude,
      longitude: wgs.longitude,
      height: isNaN(h) ? 0 : h,
      heading: 0,
      pitch: -45,
    });
  };

  const onApplyHeading = () => {
    const deg = parseLocaleNumber($input("cesium-heading")?.value);
    if (isNaN(deg)) return;
    try { components.get(CesiumBridge).setHeading(deg); }
    catch (err) { console.error("[CesiumPanel]", err); }
  };

  const onApplyHeightOffset = () => {
    const m = parseLocaleNumber($input("cesium-height-offset")?.value);
    if (isNaN(m)) return;
    try { components.get(CesiumBridge).setHeightOffset(m); }
    catch (err) { console.error("[CesiumPanel]", err); }
  };

  const onApplyEastOffset = () => {
    const m = parseLocaleNumber($input("cesium-east-offset")?.value);
    if (isNaN(m)) return;
    try { components.get(CesiumBridge).setEastOffset(m); }
    catch (err) { console.error("[CesiumPanel]", err); }
  };

  const onApplyNorthOffset = () => {
    const m = parseLocaleNumber($input("cesium-north-offset")?.value);
    if (isNaN(m)) return;
    try { components.get(CesiumBridge).setNorthOffset(m); }
    catch (err) { console.error("[CesiumPanel]", err); }
  };

  const nudgeOffset = (inputId: string, setter: (m: number) => void, delta: number) => {
    const el = $input(inputId);
    if (!el) return;
    const current = parseLocaleNumber(el.value) || 0;
    const next = current + delta;
    el.value = next.toFixed(2);
    setter(next);
  };

  const onNudgeHeight = (delta: number) => () => {
    const bridge = components.get(CesiumBridge);
    nudgeOffset("cesium-height-offset", (m) => bridge.setHeightOffset(m), delta);
  };
  const onNudgeEast = (delta: number) => () => {
    const bridge = components.get(CesiumBridge);
    nudgeOffset("cesium-east-offset", (m) => bridge.setEastOffset(m), delta);
  };
  const onNudgeNorth = (delta: number) => () => {
    const bridge = components.get(CesiumBridge);
    nudgeOffset("cesium-north-offset", (m) => bridge.setNorthOffset(m), delta);
  };

  const onReSnapGround = async ({ target }: { target: BUI.Button }) => {
    try {
      const bridge = components.get(CesiumBridge);
      if (!bridge.isActive) { console.warn("[CesiumPanel] Activate the globe first"); return; }
      target.loading = true;
      if (bridge.modelType === "linear") {
        await bridge.snapToGroundMultiPoint();
      } else {
        await bridge.snapToGround();
      }
      target.loading = false;
    } catch (err) {
      target.loading = false;
      console.error("[CesiumPanel] re-snap failed:", err);
    }
  };

  const onResetFineTune = () => {
    try {
      components.get(CesiumBridge).resetFineTune();
      for (const id of ["cesium-heading", "cesium-height-offset", "cesium-east-offset", "cesium-north-offset"]) {
        const el = $input(id);
        if (el) el.value = "0";
      }
    } catch (err) { console.error("[CesiumPanel]", err); }
  };

  const onToggleAdjustMode = ({ target }: { target: BUI.Button }) => {
    try {
      const bridge = components.get(CesiumBridge);
      bridge.toggleAdjustMode();
      const active = bridge.adjustMode;
      target.active = active;
      target.label = active ? "Modo ajuste: ON — arrastra para mover" : "Modo ajuste con ratón";
      const statusEl = $el("cesium-status");
      if (statusEl) {
        if (active) {
          statusEl.textContent = "Ajuste: arrastrar = E/N · Shift+arrastrar = altura";
          statusEl.style.color = "#ffb74d";
        } else {
          statusEl.textContent = bridge.isActive ? "Globo activo" : "Globo inactivo";
          statusEl.style.color = bridge.isActive ? "#4caf50" : "#999";
        }
      }
    } catch (err) { console.error("[CesiumPanel]", err); }
  };

  const onDetectFromIfc = () => {
    try {
      const bridge = components.get(CesiumBridge);
      const result = bridge.detectProjectedOriginFromIfc();
      if (!result) {
        console.warn("[CesiumPanel] No coordination matrix offset found.");
        const statusEl = $el("cesium-status");
        if (statusEl) { statusEl.textContent = "IFC sin matriz UTM"; statusEl.style.color = "#ff9800"; }
        return;
      }
      const easting = result.x;
      const northing = -result.z;
      const height = result.y;
      console.log(`[CesiumPanel] IFC coordination: UTM-like (${easting.toFixed(1)}, ${northing.toFixed(1)}, h=${height.toFixed(1)})`);

      const locNow = bridge.location;
      let matchesIfcSite = false;
      if (locNow) {
        const utmFromIfcSite = wgs84ToUtm(locNow.latitude, locNow.longitude);
        const distE = Math.abs(utmFromIfcSite.easting - easting);
        const distN = Math.abs(utmFromIfcSite.northing - northing);
        if (distE < 5000 && distN < 5000) matchesIfcSite = true;
      }

      const utmEastEl = $input("cesium-utm-e");
      const utmNorthEl = $input("cesium-utm-n");
      if (utmEastEl) utmEastEl.value = easting.toFixed(2);
      if (utmNorthEl) utmNorthEl.value = northing.toFixed(2);

      const statusEl = $el("cesium-status");
      if (matchesIfcSite) {
        if (statusEl) { statusEl.textContent = "⚠ UTM = IfcSite (posible error)"; statusEl.style.color = "#ff9800"; }
      } else if (statusEl) {
        statusEl.textContent = "UTM detectado — verifica zona";
        statusEl.style.color = "#4caf50";
      }
    } catch (err) { console.error("[CesiumPanel] detectFromIfc failed:", err); }
  };

  const onFromIfcSite = () => {
    try {
      const geoLocator = components.get(GeoLocator);
      for (const [, p] of geoLocator.placements) {
        if (p.ifcSiteLocation) {
          const loc = p.ifcSiteLocation;
          const latEl = $input("cesium-lat");
          const lngEl = $input("cesium-lng");
          const hEl = $input("cesium-height");
          if (latEl) latEl.value = loc.latitude.toFixed(6);
          if (lngEl) lngEl.value = loc.longitude.toFixed(6);
          if (hEl) hEl.value = loc.height.toFixed(1);
          components.get(CesiumBridge).setLocation(
            { ...loc, heading: 0, pitch: -45 }, "ifc-site",
          );
          updateLocationLabel();
          updateSourceLabel();
          return;
        }
      }
      console.warn("[CesiumPanel] No valid IfcSite found");
    } catch (err) { console.error("[CesiumPanel]", err); }
  };

  const onSaveGeoRef = async ({ target }: { target: BUI.Button }) => {
    try {
      const bridge = components.get(CesiumBridge);
      target.loading = true;
      const ok = await bridge.persistGeoRef();
      target.loading = false;
      if (ok) {
        target.label = "Guardado ✓";
        target.disabled = true;
        setTimeout(() => { target.label = "Guardar ubicación"; target.disabled = false; }, 2000);
        updateSourceLabel("persisted");
      } else {
        target.label = "Error al guardar";
        setTimeout(() => { target.label = "Guardar ubicación"; }, 3000);
      }
    } catch (err) {
      target.loading = false;
      console.error("[CesiumPanel]", err);
    }
  };

  const onClearGeoRef = async () => {
    try {
      await components.get(CesiumBridge).clearPersistedGeoRef();
      console.log("[CesiumPanel] Persisted georef cleared");
    } catch (err) { console.error("[CesiumPanel]", err); }
  };

  const onPreset = (key: string) => {
    const p = PRESETS[key];
    if (!p) return;
    const latEl = $input("cesium-lat");
    const lngEl = $input("cesium-lng");
    const hEl = $input("cesium-height");
    if (latEl) latEl.value = p.lat.toFixed(6);
    if (lngEl) lngEl.value = p.lng.toFixed(6);
    if (hEl) hEl.value = "0";
    onApplyWgs84();
  };

  // ═══════════════════════════════════════════════════════════════════════════
  // BC3 BUDGET OVERLAY
  // ═══════════════════════════════════════════════════════════════════════════

  const onShowBudget = () => {
    try {
      const bridge = components.get(CesiumBridge);
      if (!bridge.isActive) { console.warn("[CesiumPanel] Globe not active"); return; }
      const tree = getBC3Tree();
      if (!tree) { console.warn("[CesiumPanel] No BC3 loaded"); return; }
      const chapters: Array<{ code: string; name: string; total: number }> = [];
      let totalBudget = 0;
      // tree.root is a single root concept; iterate its children
      const root = tree.root;
      if (root && root.children) {
        for (const childRef of root.children) {
          const childConcept = tree.concepts.get(childRef.code);
          if (!childConcept) continue;
          const code = childConcept.code ?? "";
          const name = childConcept.summary ?? "";
          const total = childConcept.price ?? 0;
          if (code) { chapters.push({ code, name, total }); totalBudget += total; }
        }
      }
      bridge.clearLabels();
      bridge.showProjectLabel("BIM App", totalBudget);
      if (chapters.length > 0) bridge.showChapterLabels(chapters);
    } catch (err) { console.error("[CesiumPanel] Show budget failed:", err); }
  };

  const onClearLabels = () => {
    try { components.get(CesiumBridge).clearLabels(); } catch { /* */ }
  };

  // ── Styles ──
  const inputCSS = "background:#1a1a2e;border:1px solid #333;color:#fff;padding:4px 8px;border-radius:4px;font-size:12px;width:100%;box-sizing:border-box;";

  // ═══════════════════════════════════════════════════════════════════════════
  // TEMPLATE
  // ═══════════════════════════════════════════════════════════════════════════

  const tpl = BUI.html`
    <bim-panel label="Cesium Globe" icon=${appIcons.GLOBE}>

      <bim-panel-section label="Control" icon=${appIcons.GLOBE}>
        <div style="display:flex;gap:6px;flex-wrap:wrap;">
          <bim-button icon=${appIcons.GLOBE} label="Mostrar en globo"
            @click=${onShowOnGlobe}
            tooltip-text="Activa el globo, ajusta al suelo y encuadra el modelo"></bim-button>
          <bim-button icon="mdi:crosshairs-gps" label="Centrar modelo"
            @click=${onFocusModel}
            tooltip-text="Recupera la vista del modelo"></bim-button>
        </div>

        <div style="display:flex;flex-direction:column;gap:2px;margin-top:8px;font-size:11px;">
          <div><span style="color:#888;">Estado:</span> <span id="cesium-status" style="color:#999;">Globo inactivo</span></div>
          <div><span style="color:#888;">Origen:</span> <span id="cesium-loc-label" style="color:#888;">Sin ubicación</span></div>
          <div><span style="color:#888;">Fuente:</span> <span id="cesium-source-label" style="color:#888;">—</span></div>
          <div><span style="color:#888;">Tipo:</span> <span id="cesium-type-label" style="color:#888;">—</span></div>
        </div>

        <div style="margin-top:10px;">
          <bim-button icon="mdi:link-variant" label="Cambiar modo" @click=${onToggleMode}
            tooltip-text="Sellado: modelo y globo orbitan juntos"></bim-button>
          <div id="cesium-mode-label" style="color:#aaa;font-size:11px;margin-top:4px;">—</div>
        </div>

        <div style="margin-top:10px;">
          <bim-button icon="mdi:eye-off" label="Ocultar globo" @click=${onHideGlobe}></bim-button>
        </div>

        <div style="font-family:monospace;font-size:11px;color:#aaa;min-height:16px;margin-top:8px;" id="cesium-coords">—</div>
      </bim-panel-section>

      <bim-panel-section label="Origen del modelo (WGS84)" icon=${appIcons.LOCATION} collapsed>

        <p style="color:#888;font-size:11px;margin:0 0 8px 0;">
          Coordenadas en grados decimales. Úsalo si el IFC no está bien georeferenciado.
        </p>

        <div style="display:grid;grid-template-columns:65px 1fr;gap:4px 8px;align-items:center;">
          <label style="color:#aaa;font-size:12px;">Latitud</label>
          <input id="cesium-lat" type="text" inputmode="decimal" value="41.387400" style="${inputCSS}" @input=${onInputEdit} />
          <label style="color:#aaa;font-size:12px;">Longitud</label>
          <input id="cesium-lng" type="text" inputmode="decimal" value="2.168600" style="${inputCSS}" @input=${onInputEdit} />
          <label style="color:#aaa;font-size:12px;">Altura (m)</label>
          <input id="cesium-height" type="text" inputmode="decimal" value="0" style="${inputCSS}" @input=${onInputEdit} />
        </div>

        <div style="display:flex;gap:4px;margin-top:8px;flex-wrap:wrap;">
          <bim-button label="Aplicar WGS84" icon="mdi:check" @click=${onApplyWgs84}></bim-button>
          <bim-button label="Desde IFC" icon="mdi:file-find" @click=${onFromIfcSite}
            tooltip-text="Rellena con IfcSite.RefLatitude/Longitude (ojo: a veces son incorrectas)"></bim-button>
        </div>

        <p style="color:#888;font-size:11px;margin:12px 0 4px 0;">Ciudades de prueba:</p>
        <div style="display:flex;gap:4px;flex-wrap:wrap;">
          ${Object.entries(PRESETS).map(
            ([key, p]) => BUI.html`
              <bim-button label=${p.name} @click=${() => onPreset(key)}></bim-button>
            `,
          )}
        </div>
      </bim-panel-section>

      <bim-panel-section label="Origen UTM (ETRS89 / WGS84)" icon="mdi:compass-outline" collapsed>

        <p style="color:#888;font-size:11px;margin:0 0 8px 0;">
          Coordenadas UTM proyectadas (metros). Para España: zona 30 (oeste) o 31 (este).
        </p>

        <div style="display:grid;grid-template-columns:65px 1fr;gap:4px 8px;align-items:center;">
          <label style="color:#aaa;font-size:12px;">Easting</label>
          <input id="cesium-utm-e" type="text" inputmode="decimal" value="430000" style="${inputCSS}"
            placeholder="ej: 499346.8" @input=${onInputEdit} />
          <label style="color:#aaa;font-size:12px;">Northing</label>
          <input id="cesium-utm-n" type="text" inputmode="decimal" value="4582000" style="${inputCSS}"
            placeholder="ej: 4323325.0" @input=${onInputEdit} />
          <label style="color:#aaa;font-size:12px;">Zona</label>
          <input id="cesium-utm-zone" type="text" inputmode="numeric" value="30" style="${inputCSS}"
            placeholder="1-60 (ESP: 29, 30 ó 31)" @input=${onInputEdit} />
        </div>

        <div style="display:flex;gap:4px;margin-top:8px;flex-wrap:wrap;">
          <bim-button label="Aplicar UTM" icon="mdi:check" @click=${onApplyUtm}
            tooltip-text="Convierte UTM→WGS84 y aplica como origen del modelo"></bim-button>
          <bim-button label="Detectar desde IFC" icon="mdi:magnify" @click=${onDetectFromIfc}
            tooltip-text="Lee la matriz de coordinación de Fragments para extraer el origen UTM del IFC (si lo tiene)"></bim-button>
        </div>
      </bim-panel-section>

      <bim-panel-section label="Ajuste fino" icon="mdi:tune" collapsed>

        <p style="color:#888;font-size:11px;margin:0 0 8px 0;">
          Ajustes precisos para pegar el modelo al suelo y orientarlo correctamente.
        </p>

        <div style="display:grid;grid-template-columns:80px 1fr auto;gap:4px 6px;align-items:center;">
          <label style="color:#aaa;font-size:12px;">Rumbo (°)</label>
          <input id="cesium-heading" type="text" inputmode="decimal" value="0" style="${inputCSS}"
            @input=${onInputEdit} @change=${onApplyHeading} />
          <bim-button icon="mdi:check" @click=${onApplyHeading}
            tooltip-text="Aplicar rumbo"></bim-button>
        </div>

        <div style="display:grid;grid-template-columns:80px 1fr auto;gap:4px 6px;align-items:center;margin-top:6px;">
          <label style="color:#aaa;font-size:12px;">Altura ± (m)</label>
          <input id="cesium-height-offset" type="text" inputmode="decimal" value="0" style="${inputCSS}"
            @input=${onInputEdit} @change=${onApplyHeightOffset} />
          <bim-button icon="mdi:check" @click=${onApplyHeightOffset}
            tooltip-text="Aplicar offset de altura"></bim-button>
        </div>
        <div style="display:flex;gap:3px;margin-top:4px;margin-left:84px;">
          <bim-button label="-10" @click=${onNudgeHeight(-10)}></bim-button>
          <bim-button label="-1" @click=${onNudgeHeight(-1)}></bim-button>
          <bim-button label="+1" @click=${onNudgeHeight(1)}></bim-button>
          <bim-button label="+10" @click=${onNudgeHeight(10)}></bim-button>
        </div>

        <div style="display:grid;grid-template-columns:80px 1fr auto;gap:4px 6px;align-items:center;margin-top:10px;">
          <label style="color:#aaa;font-size:12px;">Este ± (m)</label>
          <input id="cesium-east-offset" type="text" inputmode="decimal" value="0" style="${inputCSS}"
            @input=${onInputEdit} @change=${onApplyEastOffset} />
          <bim-button icon="mdi:check" @click=${onApplyEastOffset}
            tooltip-text="Aplicar offset este"></bim-button>
        </div>
        <div style="display:flex;gap:3px;margin-top:4px;margin-left:84px;">
          <bim-button label="-10" @click=${onNudgeEast(-10)}></bim-button>
          <bim-button label="-1" @click=${onNudgeEast(-1)}></bim-button>
          <bim-button label="+1" @click=${onNudgeEast(1)}></bim-button>
          <bim-button label="+10" @click=${onNudgeEast(10)}></bim-button>
        </div>

        <div style="display:grid;grid-template-columns:80px 1fr auto;gap:4px 6px;align-items:center;margin-top:10px;">
          <label style="color:#aaa;font-size:12px;">Norte ± (m)</label>
          <input id="cesium-north-offset" type="text" inputmode="decimal" value="0" style="${inputCSS}"
            @input=${onInputEdit} @change=${onApplyNorthOffset} />
          <bim-button icon="mdi:check" @click=${onApplyNorthOffset}
            tooltip-text="Aplicar offset norte"></bim-button>
        </div>
        <div style="display:flex;gap:3px;margin-top:4px;margin-left:84px;">
          <bim-button label="-10" @click=${onNudgeNorth(-10)}></bim-button>
          <bim-button label="-1" @click=${onNudgeNorth(-1)}></bim-button>
          <bim-button label="+1" @click=${onNudgeNorth(1)}></bim-button>
          <bim-button label="+10" @click=${onNudgeNorth(10)}></bim-button>
        </div>

        <div style="margin-top:12px;">
          <bim-button label="Modo ajuste con ratón" icon="mdi:cursor-move" @click=${onToggleAdjustMode}
            tooltip-text="Activa arrastrar para mover el modelo. Shift+arrastrar para altura."></bim-button>
        </div>

        <div style="display:flex;gap:4px;margin-top:12px;flex-wrap:wrap;">
          <bim-button label="Re-ajustar al suelo" icon="mdi:terrain" @click=${onReSnapGround}
            tooltip-text="Re-consulta la elevación del terreno Google. Para modelos lineales usa muestreo multi-punto."></bim-button>
          <bim-button label="Reset ajuste" icon="mdi:restore" @click=${onResetFineTune}
            tooltip-text="Pone rumbo/altura/este/norte a 0"></bim-button>
        </div>
      </bim-panel-section>

      <bim-panel-section label="Guardar ubicación" icon="mdi:content-save-outline" collapsed>
        <p style="color:#888;font-size:11px;margin:0 0 8px 0;">
          Guarda la configuración de georeferenciación actual para este proyecto.
          Se aplicará automáticamente la próxima vez que abras la app.
        </p>
        <div style="display:flex;gap:4px;flex-wrap:wrap;">
          <bim-button label="Guardar ubicación" icon="mdi:content-save" @click=${onSaveGeoRef}
            tooltip-text="Persiste lat/lng/altura/rumbo en el navegador para este proyecto"></bim-button>
          <bim-button label="Olvidar" icon="mdi:delete-outline" @click=${onClearGeoRef}
            tooltip-text="Elimina la configuración guardada"></bim-button>
        </div>
      </bim-panel-section>

      <bim-panel-section label="Presupuesto en mapa" icon=${appIcons.BC3} collapsed>
        <div style="display:flex;gap:4px;flex-wrap:wrap;">
          <bim-button label="Mostrar presupuesto" icon=${appIcons.DASHBOARD} @click=${onShowBudget}></bim-button>
          <bim-button label="Limpiar" icon="mdi:eraser" @click=${onClearLabels}></bim-button>
        </div>
      </bim-panel-section>

    </bim-panel>
  `;

  // Initialize after the template renders into the live DOM
  requestAnimationFrame(() => {
    requestAnimationFrame(() => {
      initializePanel();
    });
  });

  return tpl;
};

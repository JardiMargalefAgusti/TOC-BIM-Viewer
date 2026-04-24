import { getCesium } from "./cesium-loader";
import type { GeoLocation } from "./types";

/**
 * Manages Cesium label entities for displaying BC3 budget info on the globe.
 *
 * Shows:
 * - Model name label at the geo-location
 * - Budget summary (total cost) as a billboard
 * - Chapter breakdown labels (optional)
 */
export class CesiumLabels {
  private _viewer: any = null;
  private _entities: any[] = [];

  attach(viewer: any): void {
    this._viewer = viewer;
  }

  detach(): void {
    this.clearAll();
    this._viewer = null;
  }

  /**
   * Add a project label at a geographic location.
   */
  addProjectLabel(
    location: GeoLocation,
    projectName: string,
    totalBudget?: number,
  ): void {
    if (!this._viewer) return;
    const Cesium = getCesium();

    const position = Cesium.Cartesian3.fromDegrees(
      location.longitude,
      location.latitude,
      (location.height ?? 0) + 80, // Float above the model
    );

    // Project name label
    const nameEntity = this._viewer.entities.add({
      position,
      label: {
        text: projectName,
        font: "bold 16px Arial",
        fillColor: Cesium.Color.WHITE,
        outlineColor: Cesium.Color.BLACK,
        outlineWidth: 2,
        style: Cesium.LabelStyle.FILL_AND_OUTLINE,
        verticalOrigin: Cesium.VerticalOrigin.BOTTOM,
        horizontalOrigin: Cesium.HorizontalOrigin.CENTER,
        pixelOffset: new Cesium.Cartesian2(0, -24),
        scaleByDistance: new Cesium.NearFarScalar(100, 1.0, 5000, 0.3),
        disableDepthTestDistance: Number.POSITIVE_INFINITY,
      },
    });
    this._entities.push(nameEntity);

    // Budget label (if available)
    if (totalBudget !== undefined && totalBudget > 0) {
      const budgetText = `${formatCurrency(totalBudget)}`;
      const budgetEntity = this._viewer.entities.add({
        position,
        label: {
          text: budgetText,
          font: "bold 14px Arial",
          fillColor: Cesium.Color.fromCssColorString("#4caf50"),
          outlineColor: Cesium.Color.BLACK,
          outlineWidth: 2,
          style: Cesium.LabelStyle.FILL_AND_OUTLINE,
          verticalOrigin: Cesium.VerticalOrigin.TOP,
          horizontalOrigin: Cesium.HorizontalOrigin.CENTER,
          pixelOffset: new Cesium.Cartesian2(0, 4),
          scaleByDistance: new Cesium.NearFarScalar(100, 1.0, 5000, 0.3),
          disableDepthTestDistance: Number.POSITIVE_INFINITY,
        },
      });
      this._entities.push(budgetEntity);
    }
  }

  /**
   * Add chapter breakdown labels around the model location.
   */
  addChapterLabels(
    location: GeoLocation,
    chapters: Array<{ code: string; name: string; total: number }>,
  ): void {
    if (!this._viewer || chapters.length === 0) return;
    const Cesium = getCesium();

    const baseHeight = (location.height ?? 0) + 60;
    const angleStep = (2 * Math.PI) / Math.min(chapters.length, 8);
    const radius = 0.0003; // ~30m offset in degrees

    for (let i = 0; i < Math.min(chapters.length, 8); i++) {
      const ch = chapters[i];
      const angle = angleStep * i - Math.PI / 2;
      const lng = location.longitude + radius * Math.cos(angle);
      const lat = location.latitude + radius * Math.sin(angle);

      const entity = this._viewer.entities.add({
        position: Cesium.Cartesian3.fromDegrees(lng, lat, baseHeight),
        label: {
          text: `${ch.code}: ${formatCurrency(ch.total)}`,
          font: "12px Arial",
          fillColor: Cesium.Color.fromCssColorString("#90caf9"),
          outlineColor: Cesium.Color.BLACK,
          outlineWidth: 1,
          style: Cesium.LabelStyle.FILL_AND_OUTLINE,
          verticalOrigin: Cesium.VerticalOrigin.CENTER,
          horizontalOrigin: Cesium.HorizontalOrigin.CENTER,
          scaleByDistance: new Cesium.NearFarScalar(50, 1.0, 3000, 0.0),
          disableDepthTestDistance: Number.POSITIVE_INFINITY,
        },
      });
      this._entities.push(entity);
    }
  }

  /**
   * Remove all label entities.
   */
  clearAll(): void {
    if (!this._viewer) return;
    for (const entity of this._entities) {
      try {
        this._viewer.entities.remove(entity);
      } catch {}
    }
    this._entities = [];
  }
}

function formatCurrency(value: number): string {
  if (value >= 1_000_000) {
    return `${(value / 1_000_000).toFixed(2)}M \u20ac`;
  }
  if (value >= 1_000) {
    return `${(value / 1_000).toFixed(1)}K \u20ac`;
  }
  return `${value.toFixed(2)} \u20ac`;
}

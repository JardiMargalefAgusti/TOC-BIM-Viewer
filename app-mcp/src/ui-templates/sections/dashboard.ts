import * as BUI from "@thatopen/ui";
import * as OBC from "@thatopen/components";
import { Chart, BarController, BarElement, CategoryScale, LinearScale, DoughnutController, ArcElement, Tooltip, Legend } from "chart.js";
import ChartDataLabels from "chartjs-plugin-datalabels";
import { getBC3Tree } from "./bc3";
import type { BC3Tree } from "../../bc3/types";
import {
  type ChartMode,
  hasCosts,
  buildChapterBarsData,
  buildDistributionData,
  buildCoverageData,
  buildSubChapterBreakdown,
} from "../../dashboard/chart-builders";
import { onChartSegmentClick } from "../../dashboard/chart-interaction";

// Register Chart.js components
Chart.register(
  BarController, BarElement, CategoryScale, LinearScale,
  DoughnutController, ArcElement,
  Tooltip, Legend, ChartDataLabels,
);

export interface DashboardPanelState {
  components: OBC.Components;
}

// Shared state
const _win = window as any;
if (!_win.__dashboardState) {
  _win.__dashboardState = {
    charts: new Map<string, Chart>(),
    container: null as HTMLElement | null,
    components: null as OBC.Components | null,
    mode: "cost" as ChartMode,
  };
}
const dashState = _win.__dashboardState;

function destroyAllCharts(): void {
  for (const [, chart] of dashState.charts) {
    chart.destroy();
  }
  dashState.charts.clear();
}

function createCanvas(container: HTMLElement, id: string, title: string, height = 220): HTMLCanvasElement {
  const wrapper = document.createElement("div");
  wrapper.style.cssText = `
    margin-bottom: 0.75rem; padding: 0.5rem;
    background: rgba(255,255,255,0.03); border-radius: 6px;
    border: 1px solid rgba(255,255,255,0.06);
    position: relative; height: ${height}px;
  `;

  const label = document.createElement("div");
  label.style.cssText = "font-size: 0.7rem; color: #888; margin-bottom: 0.35rem; font-weight: 600;";
  label.textContent = title;
  wrapper.appendChild(label);

  const canvas = document.createElement("canvas");
  canvas.id = id;
  wrapper.appendChild(canvas);

  container.appendChild(wrapper);
  return canvas;
}

function createModeSelector(container: HTMLElement, mode: ChartMode, hasCostData: boolean): void {
  const bar = document.createElement("div");
  bar.style.cssText = `
    display: flex; gap: 0; margin-bottom: 0.75rem; border-radius: 6px; overflow: hidden;
    border: 1px solid rgba(255,255,255,0.1);
  `;

  const btnStyle = (active: boolean) => `
    flex: 1; padding: 0.4rem 0.5rem; cursor: pointer; text-align: center;
    font-size: 0.7rem; font-weight: 600; transition: all 0.15s; user-select: none;
    background: ${active ? "rgba(101,40,215,0.25)" : "transparent"};
    color: ${active ? "#c9b0ff" : "#666"};
    border-bottom: 2px solid ${active ? "#6528d7" : "transparent"};
  `;

  const costBtn = document.createElement("div");
  costBtn.textContent = "💰 Importe";
  costBtn.style.cssText = btnStyle(mode === "cost");
  if (!hasCostData) {
    costBtn.style.opacity = "0.35";
    costBtn.style.cursor = "not-allowed";
  }

  const unitsBtn = document.createElement("div");
  unitsBtn.textContent = "📐 Unidades";
  unitsBtn.style.cssText = btnStyle(mode === "units");

  costBtn.addEventListener("click", () => {
    if (!hasCostData) return;
    dashState.mode = "cost";
    refreshDashboard();
  });
  unitsBtn.addEventListener("click", () => {
    dashState.mode = "units";
    refreshDashboard();
  });

  bar.appendChild(costBtn);
  bar.appendChild(unitsBtn);
  container.appendChild(bar);
}

/** Factory: creates onClick handler for chart segments → highlight+isolate+focus BIM */
function chartClickHandler(codes: string[], tree: BC3Tree, components: OBC.Components) {
  return (_event: any, elements: any[]) => {
    if (elements.length === 0) return;
    const code = codes[elements[0].index];
    if (code) onChartSegmentClick(code, tree, components);
  };
}

function renderCharts(container: HTMLElement, components: OBC.Components): void {
  destroyAllCharts();
  container.innerHTML = "";

  const tree = getBC3Tree();
  if (!tree || !tree.root) {
    container.innerHTML = `<p style="color: #666; padding: 1rem; text-align: center; font-size: 0.78rem;">Importa un archivo BC3 para ver el dashboard</p>`;
    return;
  }

  const hasCostData = hasCosts(tree);
  const mode: ChartMode = dashState.mode;

  // Auto-switch to units if no cost data
  if (!hasCostData && mode === "cost") {
    dashState.mode = "units";
  }
  const activeMode: ChartMode = dashState.mode;

  const defaultFontColor = "#aaa";
  const gridColor = "rgba(255,255,255,0.06)";

  // --- Mode selector ---
  createModeSelector(container, activeMode, hasCostData);

  const formatValue = (v: number) => {
    if (activeMode === "cost") {
      return v.toLocaleString("es-ES", { maximumFractionDigits: 0 }) + " €";
    }
    return v.toLocaleString("es-ES", { maximumFractionDigits: 2 }) + " ud";
  };

  // --- 1. Horizontal Bar: per chapter ---
  const barData = buildChapterBarsData(tree, activeMode);
  const barTitle = activeMode === "cost" ? "Coste por capítulo" : "Unidades por capítulo";
  const barHeight = Math.max(180, barData.labels.length * 28);
  const barCanvas = createCanvas(container, "chart-bars", barTitle, barHeight);
  const barChart = new Chart(barCanvas, {
    type: "bar",
    data: {
      labels: barData.labels,
      datasets: [{
        data: barData.data,
        backgroundColor: barData.colors.map(c => c + "cc"),
        borderColor: barData.colors,
        borderWidth: 1,
      }],
    },
    options: {
      indexAxis: "y",
      responsive: true,
      maintainAspectRatio: false,
      plugins: {
        legend: { display: false },
        datalabels: {
          color: "#fff",
          anchor: "end",
          align: "start",
          font: { size: 9 },
          formatter(value: number) {
            if (value === 0) return "";
            return formatValue(value);
          },
        },
        tooltip: {
          callbacks: {
            label(item: any) {
              return formatValue(item.raw);
            },
          },
        },
      },
      scales: {
        x: { ticks: { color: defaultFontColor, font: { size: 9 } }, grid: { color: gridColor } },
        y: { ticks: { color: defaultFontColor, font: { size: 9 } }, grid: { display: false } },
      },
      onClick: chartClickHandler(barData.codes, tree, components),
    },
  });
  dashState.charts.set("bars", barChart);

  // --- 2. Doughnut: Distribution ---
  const doughnutData = buildDistributionData(tree, activeMode);
  const doughnutTitle = activeMode === "cost" ? "Distribución del presupuesto" : "Distribución de unidades";
  const doughnutCanvas = createCanvas(container, "chart-doughnut", doughnutTitle, 260);
  const centerTextPlugin = {
    id: "centerText",
    afterDraw(chart: Chart) {
      const { ctx, chartArea } = chart;
      if (!chartArea) return;
      const cx = (chartArea.left + chartArea.right) / 2;
      const cy = (chartArea.top + chartArea.bottom) / 2;
      ctx.save();
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillStyle = "#aaa";
      ctx.font = "bold 11px monospace";
      ctx.fillText(formatValue(doughnutData.total), cx, cy);
      ctx.restore();
    },
  };
  const doughnutChart = new Chart(doughnutCanvas, {
    type: "doughnut",
    plugins: [centerTextPlugin as any],
    data: {
      labels: doughnutData.labels,
      datasets: [{
        data: doughnutData.data,
        backgroundColor: doughnutData.colors.map(c => c + "cc"),
        borderColor: doughnutData.colors,
        borderWidth: 1,
      }],
    },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      cutout: "55%",
      plugins: {
        legend: { display: false },
        datalabels: {
          color: "#fff",
          font: { size: 9, weight: "bold" },
          formatter(value: number, ctx: any) {
            const total = ctx.chart.data.datasets[0].data.reduce((a: number, b: number) => a + b, 0);
            const pct = total > 0 ? Math.round((value / total) * 100) : 0;
            return pct >= 5 ? `${pct}%` : "";
          },
        },
        tooltip: {
          callbacks: {
            label(item: any) {
              const total = doughnutData.total;
              const pct = total > 0 ? Math.round((item.raw / total) * 100) : 0;
              return `${formatValue(item.raw)} (${pct}%)`;
            },
          },
        },
      },
      onClick: chartClickHandler(doughnutData.codes, tree, components),
    },
  });
  dashState.charts.set("doughnut", doughnutChart);

  // --- 3. Stacked Bar: Binding coverage ---
  const coverageCanvas = createCanvas(container, "chart-coverage", "Cobertura de vinculación BC3 ↔ IFC");
  const coverageData = buildCoverageData(tree);
  const coverageChart = new Chart(coverageCanvas, {
    type: "bar",
    data: {
      labels: coverageData.labels,
      datasets: [
        {
          label: "Vinculadas",
          data: coverageData.bound,
          backgroundColor: "rgba(76,175,80,0.7)",
          borderColor: "#4caf50",
          borderWidth: 1,
        },
        {
          label: "Sin vincular",
          data: coverageData.unbound,
          backgroundColor: "rgba(255,255,255,0.1)",
          borderColor: "rgba(255,255,255,0.2)",
          borderWidth: 1,
        },
      ],
    },
    options: {
      responsive: true,
      maintainAspectRatio: false,
      scales: {
        x: { stacked: true, ticks: { color: defaultFontColor, font: { size: 9 } }, grid: { display: false } },
        y: { stacked: true, ticks: { color: defaultFontColor, font: { size: 9 } }, grid: { color: gridColor } },
      },
      plugins: {
        legend: {
          display: true,
          position: "bottom",
          labels: { color: defaultFontColor, font: { size: 9 }, boxWidth: 12 },
        },
        datalabels: { display: false },
      },
      onClick: chartClickHandler(coverageData.codes, tree, components),
    },
  });
  dashState.charts.set("coverage", coverageChart);

  // --- 4. Sub-chapter breakdown per main chapter ---
  const subChapterData = buildSubChapterBreakdown(tree);
  for (const chapter of subChapterData) {
    if (chapter.subChapters.length === 0) continue;
    const totalChapterCost = chapter.subChapters.reduce((s, sc) => s + sc.cost, 0);
    if (totalChapterCost === 0) continue;

    const subHeight = Math.max(160, chapter.subChapters.length * 26);
    const subCanvas = createCanvas(
      container,
      `chart-sub-${chapter.parentCode}`,
      `${chapter.parentCode} ${chapter.parentSummary}`,
      subHeight,
    );
    const subLabels = chapter.subChapters.map(sc => `${sc.code} ${sc.summary}`.substring(0, 30));
    const subValues = chapter.subChapters.map(sc => sc.cost);
    const subColors = chapter.subChapters.map(sc => sc.color);
    const subCodes = chapter.subChapters.map(sc => sc.code);

    const subChart = new Chart(subCanvas, {
      type: "bar",
      data: {
        labels: subLabels,
        datasets: [{
          data: subValues,
          backgroundColor: subColors.map(c => c + "cc"),
          borderColor: subColors,
          borderWidth: 1,
        }],
      },
      options: {
        indexAxis: "y",
        responsive: true,
        maintainAspectRatio: false,
        plugins: {
          legend: { display: false },
          datalabels: {
            color: "#fff",
            anchor: "end",
            align: "start",
            font: { size: 8 },
            formatter(value: number) {
              if (value === 0) return "";
              return value.toLocaleString("es-ES", { maximumFractionDigits: 0 }) + " €";
            },
          },
          tooltip: {
            callbacks: {
              label(item: any) {
                const pct = totalChapterCost > 0 ? Math.round((item.raw / totalChapterCost) * 100) : 0;
                return `${item.raw.toLocaleString("es-ES", { maximumFractionDigits: 0 })} € (${pct}%)`;
              },
            },
          },
        },
        scales: {
          x: { ticks: { color: defaultFontColor, font: { size: 8 } }, grid: { color: gridColor } },
          y: { ticks: { color: defaultFontColor, font: { size: 8 } }, grid: { display: false } },
        },
        onClick: chartClickHandler(subCodes, tree, components),
      },
    });
    dashState.charts.set(`sub-${chapter.parentCode}`, subChart);
  }
}

export function refreshDashboard(): void {
  if (dashState.container && dashState.components) {
    renderCharts(dashState.container, dashState.components);
  }
}

// Register event listener once globally
let _listenerRegistered = false;
function ensureEventListeners(): void {
  if (_listenerRegistered) return;
  _listenerRegistered = true;
  window.addEventListener("bc3-tree-changed", () => refreshDashboard());
}

export const dashboardPanelTemplate: BUI.StatefullComponent<DashboardPanelState> = (
  state,
) => {
  const { components } = state;
  dashState.components = components;
  ensureEventListeners();

  const onContainerCreated = (e?: Element) => {
    if (!e) return;
    dashState.container = e as HTMLElement;
    renderCharts(dashState.container, components);
  };

  setTimeout(() => {
    if (!dashState.container) {
      const el = document.getElementById("dashboard-charts-container");
      if (el) {
        dashState.container = el;
        renderCharts(el, components);
      }
    }
  }, 500);

  return BUI.html`
    <div style="display: flex; flex-direction: column; height: 100%; overflow: hidden;">
      <div id="dashboard-charts-container" ${BUI.ref(onContainerCreated)} style="overflow-y: auto; flex: 1; min-height: 0; padding: 0.5rem;"></div>
    </div>
  `;
};

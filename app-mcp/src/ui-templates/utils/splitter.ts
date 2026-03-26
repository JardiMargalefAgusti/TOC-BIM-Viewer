const STORAGE_KEY = "bim-panel-widths";
const MIN_WIDTH = 200;
const MAX_RATIO_SINGLE = 0.40; // max 40% of container when both panels visible
const MIN_VIEWER_WIDTH = 200;  // viewer must keep at least 200px

interface PanelWidths {
  left: number;
  right: number;
}

function loadWidths(): PanelWidths {
  try {
    const stored = localStorage.getItem(STORAGE_KEY);
    if (stored) {
      const parsed = JSON.parse(stored);
      return sanitizeWidths(parsed);
    }
  } catch { /* ignore */ }
  return { left: 352, right: 352 }; // ~22rem default
}

/** Ensure stored widths are valid for the current window size */
function sanitizeWidths(widths: PanelWidths): PanelWidths {
  const available = getAvailableWidth();
  let left = Math.max(MIN_WIDTH, Math.min(widths.left, available * MAX_RATIO_SINGLE));
  let right = Math.max(MIN_WIDTH, Math.min(widths.right, available * MAX_RATIO_SINGLE));

  // Ensure both panels + minimum viewer fit
  if (left + right + MIN_VIEWER_WIDTH > available) {
    const ratio = (available - MIN_VIEWER_WIDTH) / (left + right);
    left = Math.max(MIN_WIDTH, Math.floor(left * ratio));
    right = Math.max(MIN_WIDTH, Math.floor(right * ratio));
  }

  return { left, right };
}

function getAvailableWidth(): number {
  const grid = document.getElementById("app-content");
  if (grid) return grid.getBoundingClientRect().width - 32; // minus padding
  return window.innerWidth - 100; // fallback
}

function saveWidths(widths: PanelWidths): void {
  try {
    localStorage.setItem(STORAGE_KEY, JSON.stringify(widths));
  } catch { /* ignore */ }
}

let currentWidths = loadWidths();

export function getPanelWidths(): PanelWidths {
  // Re-sanitize every time in case window resized
  currentWidths = sanitizeWidths(currentWidths);
  return { ...currentWidths };
}

export function createSplitter(
  side: "left" | "right",
  onResize: (width: number) => void,
): HTMLElement {
  const splitter = document.createElement("div");
  splitter.className = "panel-splitter";
  splitter.dataset.side = side;

  let isDragging = false;
  let startX = 0;
  let startWidth = 0;

  const onMouseMove = (e: MouseEvent) => {
    if (!isDragging) return;
    e.preventDefault();

    const available = getAvailableWidth();
    const otherWidth = side === "left" ? currentWidths.right : currentWidths.left;
    const maxWidth = Math.min(
      available * MAX_RATIO_SINGLE,
      available - otherWidth - MIN_VIEWER_WIDTH,
    );

    const delta = side === "left" ? e.clientX - startX : startX - e.clientX;
    const newWidth = Math.min(maxWidth, Math.max(MIN_WIDTH, startWidth + delta));

    if (side === "left") {
      currentWidths.left = newWidth;
    } else {
      currentWidths.right = newWidth;
    }

    onResize(newWidth);
  };

  const onMouseUp = () => {
    if (!isDragging) return;
    isDragging = false;
    document.body.style.cursor = "";
    document.body.style.userSelect = "";
    splitter.classList.remove("active");
    saveWidths(currentWidths);
    // Trigger viewport resize
    requestAnimationFrame(() => {
      const viewport = document.querySelector("bim-viewport");
      if (viewport) viewport.dispatchEvent(new Event("resize"));
    });
  };

  splitter.addEventListener("mousedown", (e: MouseEvent) => {
    e.preventDefault();
    isDragging = true;
    startX = e.clientX;
    startWidth = side === "left" ? currentWidths.left : currentWidths.right;
    document.body.style.cursor = "col-resize";
    document.body.style.userSelect = "none";
    splitter.classList.add("active");
  });

  document.addEventListener("mousemove", onMouseMove);
  document.addEventListener("mouseup", onMouseUp);

  return splitter;
}

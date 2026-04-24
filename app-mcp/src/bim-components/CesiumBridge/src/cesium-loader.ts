/**
 * CesiumJS loader — loads from CDN with Worker proxy.
 *
 * Workers from CDN fail due to browser cross-origin redirect restrictions.
 * Solution: ES Proxy on window.Worker that wraps cross-origin URLs in
 * blob URLs using importScripts() (which CAN follow redirects).
 *
 * IMPORTANT: We use Cesium 1.108 (not 1.140+) because:
 * - Cesium 1.109+ switched to ES MODULE workers (new Worker(url, {type:"module"}))
 * - Module workers use import() which requires CORS and fails from sandboxed
 *   iframes (origin=null) like That Open Platform's sandbox
 * - Cesium 1.108 uses CLASSIC workers with importScripts() internally
 * - importScripts() uses "no-cors" mode, so it works from any origin,
 *   including null-origin sandboxed workers
 * - All Cesium APIs we use (Viewer, fromUrl, baseLayer, etc.) exist in 1.108
 *   (factory methods were introduced in 1.104)
 */

const CESIUM_VERSION = "1.108.0";

// jsdelivr serves exact versions WITHOUT HTTP redirects.
const CESIUM_CDN_BASE = `https://cdn.jsdelivr.net/npm/cesium@${CESIUM_VERSION}/Build/Cesium`;

let _loadPromise: Promise<void> | null = null;

// ─────────────────────────────────────────────────────────────────────────────
// Public API
// ─────────────────────────────────────────────────────────────────────────────

export async function ensureCesiumLoaded(): Promise<void> {
  if ((window as any).Cesium) return;
  if (_loadPromise) return _loadPromise;

  _loadPromise = _loadFromCDN();
  return _loadPromise;
}

export function getCesium(): any {
  const C = (window as any).Cesium;
  if (!C) throw new Error("[CesiumLoader] CesiumJS not loaded. Call ensureCesiumLoaded() first.");
  return C;
}

export { CESIUM_CDN_BASE };

// ─────────────────────────────────────────────────────────────────────────────
// Load from CDN with Worker proxy
// ─────────────────────────────────────────────────────────────────────────────

async function _loadFromCDN(): Promise<void> {
  // 1. Install Worker proxy FIRST (before Cesium script loads)
  _installWorkerProxy();

  // 2. Set base URL for Cesium assets
  (window as any).CESIUM_BASE_URL = CESIUM_CDN_BASE;

  // 3. Inject CSS
  _injectCss(`${CESIUM_CDN_BASE}/Widgets/widgets.css`);

  // 4. Load Cesium.js
  await new Promise<void>((resolve, reject) => {
    const script = document.createElement("script");
    script.id = "cesium-script";
    script.src = `${CESIUM_CDN_BASE}/Cesium.js`;
    script.onload = () => {
      if ((window as any).Cesium) {
        // 5. CRITICAL: Check if Cesium.js overwrote our Worker proxy
        _verifyProxyAfterLoad();
        console.log(`[CesiumLoader] CesiumJS ${CESIUM_VERSION} loaded from CDN`);
        resolve();
      } else {
        _loadPromise = null;
        reject(new Error("Script loaded but window.Cesium not found"));
      }
    };
    script.onerror = () => {
      _loadPromise = null;
      reject(new Error(`Failed to load CesiumJS from CDN`));
    };
    document.head.appendChild(script);
  });
}

// ─────────────────────────────────────────────────────────────────────────────
// Worker Proxy — ES Proxy approach (more reliable than function replacement)
// ─────────────────────────────────────────────────────────────────────────────

function _installWorkerProxy(): void {
  if ((window as any).__cesiumWorkerProxyInstalled) return;
  (window as any).__cesiumWorkerProxyInstalled = true;

  const OrigWorker = window.Worker;

  // Use ES Proxy for reliable interception of `new Worker()` calls
  const proxyHandler: ProxyHandler<typeof Worker> = {
    construct(target, args) {
      const [scriptUrl, options] = args as [string | URL, WorkerOptions?];
      const urlStr = typeof scriptUrl === "string" ? scriptUrl : scriptUrl.href;

      // Module workers can't use importScripts — pass through
      if (options?.type === "module") {
        console.log(`[WorkerProxy] Module worker (pass-through): ${urlStr.slice(0, 60)}`);
        return Reflect.construct(target, args);
      }

      // blob: and data: are already same-origin — pass through
      if (urlStr.startsWith("blob:") || urlStr.startsWith("data:")) {
        return Reflect.construct(target, args);
      }

      // Check if cross-origin
      try {
        const resolved = new URL(urlStr, window.location.href);
        if (resolved.origin !== window.location.origin) {
          // CROSS-ORIGIN: Wrap in blob with importScripts (follows redirects)
          const wrapper = `self.importScripts("${resolved.href}");`;
          const blob = new Blob([wrapper], { type: "application/javascript" });
          const blobUrl = URL.createObjectURL(blob);
          console.log(`[WorkerProxy] ✓ Wrapped cross-origin Worker → blob URL: ${resolved.href.slice(0, 80)}`);
          return Reflect.construct(target, [blobUrl]);
        }
      } catch {
        // Parse failed — wrap anyway to be safe
        const blob = new Blob([`self.importScripts("${urlStr}");`], { type: "application/javascript" });
        const blobUrl = URL.createObjectURL(blob);
        console.log(`[WorkerProxy] ✓ Wrapped unparseable URL → blob URL`);
        return Reflect.construct(target, [blobUrl]);
      }

      // Same-origin — pass through
      console.log(`[WorkerProxy] Same-origin (pass-through): ${urlStr.slice(0, 60)}`);
      return Reflect.construct(target, args);
    },

    // Forward all other operations to the original Worker
    get(target, prop, receiver) {
      return Reflect.get(target, prop, receiver);
    },
  };

  const WorkerProxy = new Proxy(OrigWorker, proxyHandler);

  // Tag the proxy so we can verify it later
  (WorkerProxy as any).__isCesiumProxy = true;

  // Replace globally
  (window as any).Worker = WorkerProxy;

  // Also replace on globalThis and self (belt and suspenders)
  if (typeof globalThis !== "undefined") (globalThis as any).Worker = WorkerProxy;
  if (typeof self !== "undefined") (self as any).Worker = WorkerProxy;

  console.log("[CesiumLoader] Worker proxy installed (ES Proxy)");
  console.log(`[CesiumLoader] Verification: window.Worker.__isCesiumProxy = ${(window.Worker as any).__isCesiumProxy}`);
}

/**
 * After Cesium.js loads, verify our proxy is still in place.
 * If Cesium overwrote it, re-install.
 */
function _verifyProxyAfterLoad(): void {
  const isProxy = (window.Worker as any).__isCesiumProxy === true;
  console.log(`[CesiumLoader] Post-load check: Worker proxy is ${isProxy ? "INTACT ✓" : "GONE ✗ — reinstalling!"}`);

  if (!isProxy) {
    // Cesium overwrote our proxy! Re-install it.
    console.warn("[CesiumLoader] Cesium.js replaced window.Worker — reinstalling proxy");
    (window as any).__cesiumWorkerProxyInstalled = false;
    _installWorkerProxy();
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// Helpers
// ─────────────────────────────────────────────────────────────────────────────

function _injectCss(href: string): void {
  if (document.getElementById("cesium-widgets-css")) return;
  const link = document.createElement("link");
  link.id = "cesium-widgets-css";
  link.rel = "stylesheet";
  link.href = href;
  document.head.appendChild(link);
}

/**
 * Browser-like globals for interaction tests (same stack as the admin app: jsdom + Testing Library).
 * Each test file runs in its own process, so these globals never leak into the server-side tests.
 */
import { after, afterEach, before } from "node:test";
import { JSDOM } from "jsdom";

export let dom: JSDOM;
export let testing: typeof import("@testing-library/react");

class InertIntersectionObserver {
  observe() {}
  unobserve() {}
  disconnect() {}
}

/** Installs a jsdom window at `url` before the file's tests and cleans the DOM after each test. */
export function setupDom(url = "http://localhost:3000/") {
  before(async () => {
    // UI tests deliberately opt into synthetic fixtures; normal development is live API mode.
    Reflect.set(process.env, "NODE_ENV", "development");
    process.env.AURAY_API_MODE = "mock";
    dom = new JSDOM("<!doctype html><html lang=\"en\"><body></body></html>", { url, pretendToBeVisual: true });
    const w = dom.window;
    Object.assign(globalThis, {
      window: w,
      self: w,
      document: w.document,
      localStorage: w.localStorage,
      HTMLElement: w.HTMLElement,
      HTMLInputElement: w.HTMLInputElement,
      Element: w.Element,
      Node: w.Node,
      Event: w.Event,
      MouseEvent: w.MouseEvent,
      KeyboardEvent: w.KeyboardEvent,
      StorageEvent: w.StorageEvent,
      IS_REACT_ACT_ENVIRONMENT: true,
      IntersectionObserver: InertIntersectionObserver,
      requestAnimationFrame: (cb: FrameRequestCallback) => setTimeout(() => cb(Date.now()), 0),
      cancelAnimationFrame: (id: number) => clearTimeout(id),
    });
    Object.assign(w, { IntersectionObserver: InertIntersectionObserver, scrollTo: () => {} });
    Object.defineProperty(globalThis, "navigator", { value: w.navigator, configurable: true });
    w.HTMLDialogElement.prototype.showModal = function showModal() {
      this.open = true;
    };
    w.HTMLDialogElement.prototype.close = function close() {
      this.open = false;
      this.dispatchEvent(new w.Event("close"));
    };
    testing = await import("@testing-library/react");
  });
  afterEach(() => {
    testing.cleanup();
    window.localStorage.clear();
  });
  after(() => dom.window.close());
}

/** Waits for pending React work and timers (server actions resolve on a later tick). */
export async function settle(ms = 20) {
  await testing.act(async () => {
    await new Promise((resolve) => setTimeout(resolve, ms));
  });
}

import { after, afterEach, before } from "node:test";
import { Fragment, type ReactNode } from "react";
import { JSDOM } from "jsdom";
import type { CatalogueAdapter } from "../../src/catalogue/adapter";
import { CategoryDialog } from "../../src/catalogue/categories-page";
import { ProductEditorPageView } from "../../src/catalogue/product-editor";
import { useCatalogueAdapter } from "../../src/catalogue/use-catalogue-adapter";
import type { Category, Product, ProductPage, Variant } from "../../src/catalogue/types";

export const dom = new JSDOM("<!doctype html><html><body></body></html>", { url: "http://localhost/" });
export let testing: typeof import("@testing-library/react");

class InertIntersectionObserver {
  observe() {}
  unobserve() {}
  disconnect() {}
}

before(async () => {
  Object.assign(globalThis, {
    window: dom.window,
    self: dom.window,
    document: dom.window.document,
    HTMLElement: dom.window.HTMLElement,
    Element: dom.window.Element,
    Event: dom.window.Event,
    MouseEvent: dom.window.MouseEvent,
    IS_REACT_ACT_ENVIRONMENT: true,
    requestAnimationFrame: (callback: FrameRequestCallback) => setTimeout(() => callback(Date.now()), 0),
    requestIdleCallback: (callback: IdleRequestCallback) => setTimeout(() => callback({ didTimeout: false, timeRemaining: () => 50 }), 0),
    cancelIdleCallback: (handle: number) => clearTimeout(handle),
    IntersectionObserver: InertIntersectionObserver,
  });
  Object.assign(dom.window, {
    requestAnimationFrame: (callback: FrameRequestCallback) => setTimeout(() => callback(Date.now()), 0),
    requestIdleCallback: (callback: IdleRequestCallback) => setTimeout(() => callback({ didTimeout: false, timeRemaining: () => 50 }), 0),
    cancelIdleCallback: (handle: number) => clearTimeout(handle),
    IntersectionObserver: InertIntersectionObserver,
  });
  Object.defineProperty(globalThis, "navigator", { value: dom.window.navigator, configurable: true });
  Object.defineProperty(dom.window.document, "documentMode", { value: 12, configurable: true });
  const inputPrototype = dom.window.HTMLInputElement.prototype as HTMLInputElement & { attachEvent?: () => void; detachEvent?: () => void };
  inputPrototype.attachEvent = () => undefined;
  inputPrototype.detachEvent = () => undefined;
  dom.window.HTMLDialogElement.prototype.showModal = function showModal() { this.open = true; };
  dom.window.HTMLDialogElement.prototype.close = function close() { this.open = false; };
  testing = await import("@testing-library/react");
});

afterEach(() => {
  testing.cleanup();
});

after(() => {
  testing.cleanup();
  dom.window.close();
});

export function renderDialog(adapter: CatalogueAdapter, onClose: () => void = () => undefined, onSaved: (category: Category) => void = () => undefined) {
  return testing.render(<CategoryDialog open category={null} categories={[]} adapter={adapter} onClose={onClose} onSaved={onSaved} />);
}

export function validCategory(overrides: Partial<Category> = {}): Category {
  return { id: "10000000-0000-4000-8000-000000000001", name: "Linen Set", slug: "linen-set", description: null, parentId: null, sortOrder: 0, isActive: true, ...overrides };
}

export function validSubcategory(overrides: Partial<Category> = {}): Category {
  return { id: "10000000-0000-4000-8000-000000000003", name: "Shirts", slug: "shirts", description: null, parentId: validCategory().id, sortOrder: 0, isActive: true, ...overrides };
}

export function fillRequiredFields() {
  testing.fireEvent.change(testing.screen.getByLabelText(/^Name/), { target: { value: "Linen Set" } });
  testing.fireEvent.change(testing.screen.getByLabelText(/^Slug/), { target: { value: "linen-set" } });
}

export function AdapterHarness({ loadAdapter }: { loadAdapter: () => ReturnType<typeof import("../../src/catalogue/adapter").getCatalogueAdapter> }) {
  const { adapter, error, isLoading, retry } = useCatalogueAdapter(loadAdapter);
  if (isLoading) return <p>Loading catalogue adapter</p>;
  if (error) return <div><p role="alert">Adapter failed</p><button type="button" onClick={retry}>Retry adapter</button></div>;
  return <p>{adapter ? "Catalogue adapter ready" : "No adapter"}</p>;
}

export const BareShell = ({ children }: { children: ReactNode }) => <Fragment>{children}</Fragment>;

export function validProduct(overrides: Partial<Product> = {}): Product {
  return { id: "20000000-0000-4000-8000-000000000001", categoryId: validSubcategory().id, slug: "linen-set", name: "Linen Set", description: null, status: "draft", publishedAt: null, archivedAt: null, ...overrides };
}

export function validVariant(overrides: Partial<Variant> = {}): Variant {
  return { id: "30000000-0000-4000-8000-000000000001", productId: "20000000-0000-4000-8000-000000000001", sku: "LINEN-M", size: "M", color: "Olive", colorCode: null, priceKobo: "1250000", isActive: true, onHand: 0, ...overrides };
}

export function validProductPage(rows: Product[], nextCursor: string | null = null): ProductPage {
  return { data: rows, meta: { nextCursor } };
}

export function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((resolvePromise, rejectPromise) => { resolve = resolvePromise; reject = rejectPromise; });
  return { promise, resolve, reject };
}

export function renderProductEditor(adapter: CatalogueAdapter) {
  return testing.render(<ProductEditorPageView router={{ push: () => undefined, replace: () => undefined }} catalogue={{ adapter, error: null, isLoading: false, retry: () => undefined }} Shell={BareShell} />);
}

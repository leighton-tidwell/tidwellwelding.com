import "@testing-library/jest-dom/vitest";
import { vi } from "vitest";

// jsdom does not implement matchMedia.
Object.defineProperty(window, "matchMedia", {
  writable: true,
  value: vi.fn().mockImplementation((query: string) => ({
    matches: false,
    media: query,
    onchange: null,
    addListener: vi.fn(), // deprecated API, kept for older consumers
    removeListener: vi.fn(), // deprecated API, kept for older consumers
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
    dispatchEvent: vi.fn(),
  })),
});

// jsdom does not open or close a <dialog>. As in a browser, the close event
// comes a moment after the closing, and opening focuses the first thing inside
// that can take it, a negative tabindex included.
HTMLDialogElement.prototype.showModal = function showModal() {
  this.open = true;
  this.querySelector<HTMLElement>("button, input, [tabindex]")?.focus();
};
HTMLDialogElement.prototype.close = function close(value = "") {
  this.open = false;
  this.returnValue = value;
  setTimeout(() => this.dispatchEvent(new Event("close")));
};

// jsdom has no layout, so nothing to scroll.
Element.prototype.scrollIntoView = () => {};

// jsdom does not implement IntersectionObserver.
class MockIntersectionObserver implements IntersectionObserver {
  readonly root: Element | Document | null = null;
  readonly rootMargin: string = "0px";
  readonly scrollMargin: string = "0px";
  readonly thresholds: ReadonlyArray<number> = [0];
  observe = vi.fn();
  unobserve = vi.fn();
  disconnect = vi.fn();
  takeRecords = vi.fn(() => [] as IntersectionObserverEntry[]);
}

Object.defineProperty(window, "IntersectionObserver", {
  writable: true,
  value: MockIntersectionObserver,
});

Object.defineProperty(globalThis, "IntersectionObserver", {
  writable: true,
  value: MockIntersectionObserver,
});

import "@testing-library/jest-dom/vitest";
import { afterEach, vi } from "vitest";
import { cleanup, configure } from "@testing-library/react";

configure({ asyncUtilTimeout: 5000 });

// jsdom has no showModal() and no close() on <dialog>. These do the part
// that a test can observe: the `open` attribute, the focus move to the first
// control, and the focus return to the opener. The inert page and the Tab
// trap are the work of the browser.
if (typeof HTMLDialogElement !== "undefined" && typeof HTMLDialogElement.prototype.showModal !== "function") {
  const openers = new WeakMap<HTMLDialogElement, Element | null>();
  HTMLDialogElement.prototype.showModal = function showModal(this: HTMLDialogElement) {
    openers.set(this, document.activeElement);
    // Native dialogs can receive focus without a tabindex.
    this.tabIndex = -1;
    this.setAttribute("open", "");
    this.querySelector<HTMLElement>("button, a[href], input, select, textarea")?.focus();
  };
  HTMLDialogElement.prototype.close = function close(this: HTMLDialogElement) {
    if (!this.hasAttribute("open")) return;
    this.removeAttribute("open");
    const opener = openers.get(this);
    if (this.isConnected && opener instanceof HTMLElement && opener.isConnected) opener.focus();
  };
}

// Each mocked success response of an operation of openapi/openapi.json must
// match its schema. tests/helpers/mock-contract.ts tells how, and
// tests/helpers/api-fixtures.ts builds complete bodies.
vi.mock("@/lib/api-client", async (importOriginal) => {
  const { checkedApiClient } = await import("@/tests/helpers/mock-contract");
  return checkedApiClient(await importOriginal<typeof import("@/lib/api-client")>());
});

afterEach(async () => {
  const { takeContractErrors } = await import("@/tests/helpers/mock-contract");
  const errors = takeContractErrors();
  if (errors.length === 0) return;
  // A throw here can stop the later hooks: unmount first, so that one
  // failure does not leave its page in the next test.
  cleanup();
  throw new Error(errors.join("\n"));
});

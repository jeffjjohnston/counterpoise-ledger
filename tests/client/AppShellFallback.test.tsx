import { describe, expect, it } from "vitest";
import { render, screen } from "@testing-library/react";
import { createMemoryRouter, RouterProvider, type RouteObject } from "react-router";
import { AppShellFallback, isBookPath } from "@/client/AppShellFallback";
import { routes as appRoutes } from "@/client/routes";

// The page that shows while the first route chunk loads, with a real memory
// router whose page chunk does not arrive.

/** A root route with the shell and a child at `path` that does not finish its load. */
function routesWithPendingPage(path: string): RouteObject[] {
  return [
    {
      Component: () => <div>root layout</div>,
      HydrateFallback: AppShellFallback,
      children: [{ path, lazy: () => new Promise<never>(() => {}) }],
    },
  ];
}

function renderAt(path: string, url: string) {
  const router = createMemoryRouter(routesWithPendingPage(path), { initialEntries: [url] });
  return render(<RouterProvider router={router} />);
}

describe("AppShellFallback", () => {
  it("shows the app name and a loading status while a book page loads", () => {
    renderAt("b/:bookId/transactions", "/b/2/transactions?accountId=5");
    expect(screen.getByRole("status")).toHaveTextContent("Loading");
    expect(screen.getByText("Counterpoise")).toBeInTheDocument();
    expect(screen.queryByText("root layout")).not.toBeInTheDocument();
  });

  it("shows nothing while a page outside a book loads", () => {
    const { container } = renderAt("login", "/login");
    expect(container).toBeEmptyDOMElement();
  });

  it("is the fallback of the root route of the app", () => {
    expect(appRoutes[0].HydrateFallback).toBe(AppShellFallback);
  });
});

describe("isBookPath", () => {
  it.each(["/b/2", "/b/2/transactions", "/b/17/reports/income-statement"])("is true for %s", (p) => {
    expect(isBookPath(p)).toBe(true);
  });
  it.each(["/", "/login", "/settings", "/b", "/b/", "/books/2"])("is false for %s", (p) => {
    expect(isBookPath(p)).toBe(false);
  });
});

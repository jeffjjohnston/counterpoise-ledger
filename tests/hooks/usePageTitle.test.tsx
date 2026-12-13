import { afterEach, describe, expect, it } from "vitest";
import { act, render } from "@testing-library/react";
import { usePageTitle } from "@/hooks/usePageTitle";
import { BASE_TITLE, pageTitle, setTitleBookName } from "@/lib/page-title";

function Page({ name }: { name: string | null | undefined }) {
  usePageTitle(name);
  return null;
}

describe("pageTitle", () => {
  it("puts the unique part first", () => {
    expect(pageTitle("Checking", "Household")).toBe("Checking | Household | Counterpoise");
    expect(pageTitle("Sign in")).toBe("Sign in | Counterpoise");
    expect(pageTitle(undefined, "Household")).toBe("Household | Counterpoise");
  });

  it("is the base title when there is no page name and no book name", () => {
    expect(pageTitle(null, null)).toBe(BASE_TITLE);
    expect(pageTitle("  ", "")).toBe(BASE_TITLE);
  });
});

describe("usePageTitle", () => {
  afterEach(() => {
    act(() => setTitleBookName(null));
    document.title = "";
  });

  it("sets the document title and follows a change of the name", () => {
    const { rerender } = render(<Page name={undefined} />);
    expect(document.title).toBe(BASE_TITLE);

    rerender(<Page name="Checking" />);
    expect(document.title).toBe("Checking | Counterpoise");
  });

  it("adds the book name when the book layout gives one, and follows a rename", () => {
    render(<Page name="Dashboard" />);
    act(() => setTitleBookName("Household"));
    expect(document.title).toBe("Dashboard | Household | Counterpoise");

    act(() => setTitleBookName("Home"));
    expect(document.title).toBe("Dashboard | Home | Counterpoise");
  });

  it("gives the title to the next page on a navigation", () => {
    const { rerender } = render(<Page key="a" name="Payees" />);
    rerender(<Page key="b" name="Securities" />);
    expect(document.title).toBe("Securities | Counterpoise");
  });
});

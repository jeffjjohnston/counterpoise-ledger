import { describe, expect, it } from "vitest";
import { fireEvent, render, screen } from "@testing-library/react";
import { ReportTable } from "@/components/reports/ReportTable";
import { formatCurrency } from "@/lib/wasm-client";

describe("ReportTable", () => {
  it("renders an empty state when there are no groups", () => {
    render(<ReportTable groups={[]} grandTotal={0} mixed={false} dimensions={["month"]} />);

    expect(
      screen.getByText(/No data found for the selected filters/i)
    ).toBeInTheDocument();
  });

  it("expands and collapses report groups", () => {
    render(
      <ReportTable
        groups={[
          {
            key: "2025-01",
            label: "January 2025",
            total: 12500,
            depth: 0,
            children: [],
            splits: [
              {
                splitId: 1,
                transactionId: 10,
                date: "2025-01-15",
                amount: 12500,
                accountId: 1,
                accountName: "Groceries",
                accountType: "expense",
                accountParentId: null,
                payeeId: 1,
                payeeName: "Market",
              },
            ],
          },
        ]}
        grandTotal={12500}
        mixed={false}
        dimensions={["month"]}
      />
    );

    fireEvent.click(screen.getByRole("button", { name: "Expand All" }));
    expect(screen.getByText("Market")).toBeInTheDocument();
    expect(screen.getByText("Groceries")).toBeInTheDocument();

    fireEvent.click(screen.getByRole("button", { name: "Collapse All" }));
    expect(screen.queryByText("Market")).not.toBeInTheDocument();
  });

  it("shows an expense split of a mixed report as a negative amount", () => {
    render(
      <ReportTable
        groups={[
          {
            key: "2025-01",
            label: "January 2025",
            total: -30000,
            depth: 0,
            children: [],
            splits: [
              {
                splitId: 1,
                transactionId: 10,
                date: "2025-01-15",
                amount: 30000,
                accountId: 1,
                accountName: "Rent",
                accountType: "expense",
                accountParentId: null,
                payeeId: 1,
                payeeName: "Landlord",
              },
            ],
          },
        ]}
        grandTotal={-30000}
        mixed
        dimensions={["month"]}
      />
    );

    fireEvent.click(screen.getByRole("button", { name: "Expand All" }));
    // The group row, the split row and the grand total.
    expect(screen.getAllByText(formatCurrency(-30000))).toHaveLength(3);
  });

  const split = (splitId: number, payeeName: string) => ({
    splitId,
    transactionId: splitId,
    date: "2025-01-15",
    amount: 100,
    accountId: 1,
    accountName: "Groceries",
    accountType: "expense",
    accountParentId: null,
    payeeId: splitId,
    payeeName,
  });

  const nested = [
    {
      key: "2025-01",
      label: "January 2025",
      total: 200,
      depth: 0,
      splits: [],
      children: [
        { key: "2025-01/a", label: "Food", total: 100, depth: 1, children: [], splits: [split(1, "Market")] },
        { key: "2025-01/b", label: "Fuel", total: 100, depth: 1, children: [], splits: [split(2, "Station")] },
      ],
    },
  ];

  it("gives each group a button that opens one group and tells its state", () => {
    render(<ReportTable groups={nested} grandTotal={200} mixed={false} dimensions={["month", "account"]} />);

    const month = screen.getByRole("button", { name: "January 2025" });
    expect(month).toHaveAttribute("aria-expanded", "false");
    expect(screen.queryByRole("button", { name: "Food" })).not.toBeInTheDocument();

    // One click on the button is one toggle: the row click must not undo it.
    fireEvent.click(month);
    expect(month).toHaveAttribute("aria-expanded", "true");

    fireEvent.click(screen.getByRole("button", { name: "Food" }));
    expect(screen.getByText("Market")).toBeInTheDocument();
    expect(screen.queryByText("Station")).not.toBeInTheDocument();

    fireEvent.click(month);
    expect(month).toHaveAttribute("aria-expanded", "false");
    expect(screen.queryByText("Market")).not.toBeInTheDocument();
  });

  it("keeps the row click as a pointer shortcut", () => {
    render(<ReportTable groups={nested} grandTotal={200} mixed={false} dimensions={["month", "account"]} />);

    fireEvent.click(screen.getByRole("rowheader", { name: "January 2025" }));
    expect(screen.getByRole("button", { name: "January 2025" })).toHaveAttribute("aria-expanded", "true");
  });

  it("puts all rows of nested groups in one table body", () => {
    const { container } = render(
      <ReportTable groups={nested} grandTotal={200} mixed={false} dimensions={["month", "account"]} />
    );

    fireEvent.click(screen.getByRole("button", { name: "Expand All" }));
    expect(container.querySelectorAll("tbody")).toHaveLength(1);
    expect(container.querySelector("tbody tbody")).toBeNull();
    expect(screen.getAllByRole("columnheader")).toHaveLength(3);
  });
});

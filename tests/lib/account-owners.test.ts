import { describe, expect, it } from "vitest";
import {
  OWNER_COLOR_COUNT,
  bookOwnerNames,
  ownerColorClass,
  resolveAccountOwner,
} from "@/lib/account-owners";

type Row = { id: number; parentId: number | null; owner?: string | null };
const byId = (rows: Row[]) => new Map(rows.map((row) => [row.id, row]));

describe("resolveAccountOwner", () => {
  it("gives the account's own owner, trimmed", () => {
    const rows = [{ id: 1, parentId: null, owner: " Michael " }];
    expect(resolveAccountOwner(rows[0], byId(rows))).toBe("Michael");
  });

  it("gives the nearest ancestor's owner when the account has none", () => {
    const rows: Row[] = [
      { id: 1, parentId: null, owner: "Joint" },
      { id: 2, parentId: 1, owner: "Sarah" },
      { id: 3, parentId: 2, owner: null },
      { id: 4, parentId: 1, owner: "  " },
    ];
    expect(resolveAccountOwner(rows[2], byId(rows))).toBe("Sarah");
    expect(resolveAccountOwner(rows[3], byId(rows))).toBe("Joint");
  });

  it("gives null when no account up the chain has one, and stops on a cycle", () => {
    const rows: Row[] = [
      { id: 1, parentId: 2 },
      { id: 2, parentId: 1, owner: null },
      { id: 3, parentId: 99, owner: null },
    ];
    expect(resolveAccountOwner(rows[0], byId(rows))).toBeNull();
    expect(resolveAccountOwner(rows[2], byId(rows))).toBeNull();
  });
});

describe("bookOwnerNames", () => {
  it("lists each owner once, first spelling kept, sorted without case", () => {
    expect(
      bookOwnerNames([
        { id: 1, parentId: null, owner: "Joint" },
        { id: 2, parentId: null, owner: "sarah" },
        { id: 3, parentId: null, owner: "Sarah" },
        { id: 4, parentId: null, owner: null },
        { id: 5, parentId: null, owner: " " },
        { id: 6, parentId: null, owner: "Michael" },
      ])
    ).toEqual(["Joint", "Michael", "sarah"]);
  });
});

describe("ownerColorClass", () => {
  it("colors an owner by its place in the sorted names, and wraps past the palette", () => {
    const names = ["A", "B", "C", "D", "E", "F", "G"];
    expect(names.map((name) => ownerColorClass(name, names))).toEqual([
      "text-owner-1",
      "text-owner-2",
      "text-owner-3",
      "text-owner-4",
      "text-owner-5",
      "text-owner-6",
      "text-owner-1",
    ]);
    expect(OWNER_COLOR_COUNT).toBe(6);
    expect(ownerColorClass("b", names)).toBe("text-owner-2");
  });
});

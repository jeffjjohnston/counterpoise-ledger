import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import document from "../../openapi/openapi.json";
import { generate, typeOf } from "../../scripts/openapi-types";

describe("types/openapi.ts", () => {
  it("is the output of the generator for the current openapi.json", () => {
    // A failure here means: run `npm run openapi:types` after `npm run openapi:generate`.
    const current = readFileSync(new URL("../../types/openapi.ts", import.meta.url), "utf8");
    expect(current).toBe(generate(document as Parameters<typeof generate>[0]));
  });
});

describe("typeOf", () => {
  it.each([
    ["a string", { type: "string" }, "string"],
    ["an integer", { type: "integer", minimum: 1 }, "number"],
    ["a nullable type list", { type: ["string", "null"] }, "string | null"],
    ["a reference", { $ref: "#/components/schemas/Cents" }, "Cents"],
    ["anyOf with null", { anyOf: [{ $ref: "#/components/schemas/Cents" }, { type: "null" }] }, "Cents | null"],
    ["oneOf", { oneOf: [{ $ref: "#/components/schemas/A" }, { $ref: "#/components/schemas/B" }] }, "A | B"],
    ["an enum", { type: "string", enum: ["buy", "sell"] }, "\"buy\" | \"sell\""],
    ["a const", { const: true }, "true"],
    ["an array of a union", { type: "array", items: { type: ["integer", "null"] } }, "(number | null)[]"],
    ["an object with no properties", { type: "object" }, "Record<string, unknown>"],
    ["no type", { description: "anything" }, "unknown"],
  ])("maps %s", (_name, schema, expected) => {
    expect(typeOf(schema, "test")).toBe(expected);
  });

  it("marks a property optional when it is not required, and keeps its description", () => {
    const schema = {
      type: "object",
      required: ["id"],
      properties: { id: { type: "integer" }, "two words": { type: "string", description: "A note." } },
    };
    expect(typeOf(schema, "test")).toBe('{\n  id: number;\n  /** A note. */\n  "two words"?: string;\n}');
  });

  it.each([
    ["an unknown keyword", { type: "object", additionalProperties: { type: "string" } }, /keyword "additionalProperties"/],
    ["an unknown type", { type: "file" }, /type "file"/],
    ["a reference outside the schemas", { $ref: "#/components/parameters/Id" }, /not to a component schema/],
    ["an array without items", { type: "array" }, /array without items/],
    ["a required name with no property", { type: "object", required: ["id"], properties: {} }, /required "id"/],
  ])("refuses %s", (_name, schema, message) => {
    expect(() => typeOf(schema, "test")).toThrow(message);
  });
});

describe("generate", () => {
  it("writes each schema and the response and body of each operation", () => {
    const text = generate({
      components: { schemas: { Item: { type: "object", required: ["id"], properties: { id: { type: "integer" } } } } },
      paths: {
        "/api/items": {
          post: {
            operationId: "createItem",
            summary: "Create an item.",
            requestBody: { content: { "application/json": { schema: { $ref: "#/components/schemas/Item" } } } },
            responses: {
              "201": { content: { "application/json": { schema: { $ref: "#/components/schemas/Item" } } } },
              default: { content: { "application/json": { schema: { type: "object" } } } },
            },
          },
        },
      },
    });
    expect(text).toContain("export type Item = {\n  id: number;\n};");
    expect(text).toContain(
      '  /** Create an item. */\n  createItem: {\n    method: "POST";\n    path: "/api/items";\n' +
        "    response: Item;\n    body: Item;\n  };",
    );
  });

  it("refuses an operation without an operationId", () => {
    expect(() => generate({ components: { schemas: {} }, paths: { "/x": { get: { responses: {} } } } }))
      .toThrow(/GET \/x has no operationId/);
  });
});

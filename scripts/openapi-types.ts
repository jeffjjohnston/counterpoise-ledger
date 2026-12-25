/**
 * Writes types/openapi.ts from openapi/openapi.json: one TypeScript type for
 * each component schema, and the response and request body of each
 * operation. With --check, it writes nothing and fails when the file is not
 * current.
 *
 *   npm run openapi:types          # write types/openapi.ts
 *   npm run openapi:types -- --check
 *
 * The document uses a small part of JSON Schema. This script supports that
 * part only, and fails on any other keyword that changes a type, so that a
 * new keyword cannot give a wrong type without a signal. A new keyword needs
 * a case here. guides/api-contract.md tells when to run it.
 */
import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

type Schema = Record<string, unknown>;
type Operation = {
  operationId?: string;
  summary?: string;
  requestBody?: { content?: Record<string, { schema?: Schema }> };
  responses?: Record<string, { content?: Record<string, { schema?: Schema }> }>;
};

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const SOURCE = `${ROOT}openapi/openapi.json`;
const TARGET = `${ROOT}types/openapi.ts`;
const METHODS = ["get", "post", "put", "patch", "delete"] as const;
const REF_PREFIX = "#/components/schemas/";

/** Keywords that only validate or describe a value. They do not change its TypeScript type. */
const NO_TYPE_EFFECT = new Set([
  "description", "title", "format", "default", "examples", "readOnly", "writeOnly", "deprecated",
  "minimum", "maximum", "exclusiveMinimum", "exclusiveMaximum", "minLength", "maxLength", "pattern",
  "minItems", "maxItems", "uniqueItems",
]);
/** Keywords that this script turns into a type. */
const TYPED = new Set(["type", "$ref", "anyOf", "oneOf", "enum", "const", "properties", "required", "items"]);

const IDENTIFIER = /^[A-Za-z_$][A-Za-z0-9_$]*$/;

function fail(message: string): never {
  throw new Error(`openapi-types: ${message}`);
}

function literal(value: unknown): string {
  return JSON.stringify(value);
}

function key(name: string): string {
  return IDENTIFIER.test(name) ? name : literal(name);
}

/** A JSDoc comment, or nothing when the text is empty. */
function doc(text: unknown, indent: string): string {
  if (typeof text !== "string" || text.trim() === "") return "";
  const lines = text.trim().replaceAll("*/", "*\\/").split("\n");
  if (lines.length === 1) return `${indent}/** ${lines[0]} */\n`;
  return `${indent}/**\n${lines.map((line) => `${indent} * ${line}`.trimEnd()).join("\n")}\n${indent} */\n`;
}

/** Puts parentheses around a union or a function type so that `[]` applies to all of it. */
function element(type: string): string {
  return /[|&]/.test(type) ? `(${type})[]` : `${type}[]`;
}

function union(types: string[]): string {
  return [...new Set(types)].join(" | ");
}

function scalar(type: string, schema: Schema, path: string, indent: string): string {
  switch (type) {
    case "string":
      return "string";
    case "integer":
    case "number":
      return "number";
    case "boolean":
      return "boolean";
    case "null":
      return "null";
    case "array":
      if (!schema.items) fail(`${path}: an array without items`);
      return element(typeOf(schema.items as Schema, `${path}.items`, indent));
    case "object":
      return objectType(schema, path, indent);
    default:
      return fail(`${path}: type ${literal(type)} is not supported`);
  }
}

function objectType(schema: Schema, path: string, indent: string): string {
  const properties = schema.properties as Record<string, Schema> | undefined;
  if (!properties) return "Record<string, unknown>";
  const required = new Set((schema.required as string[] | undefined) ?? []);
  const inner = `${indent}  `;
  const fields = Object.entries(properties).map(([name, property]) =>
    `${doc(property.description, inner)}${inner}${key(name)}${required.has(name) ? "" : "?"}: ` +
      `${typeOf(property, `${path}.${name}`, inner)};`
  );
  for (const name of required) {
    if (!(name in properties)) fail(`${path}: required ${literal(name)} has no property`);
  }
  return fields.length === 0 ? "Record<string, never>" : `{\n${fields.join("\n")}\n${indent}}`;
}

/** The TypeScript type of a schema. `path` names it in an error. */
export function typeOf(schema: Schema, path: string, indent = ""): string {
  for (const keyword of Object.keys(schema)) {
    if (!TYPED.has(keyword) && !NO_TYPE_EFFECT.has(keyword)) {
      fail(`${path}: keyword ${literal(keyword)} is not supported`);
    }
  }
  if (typeof schema.$ref === "string") {
    if (!schema.$ref.startsWith(REF_PREFIX)) fail(`${path}: reference ${schema.$ref} is not to a component schema`);
    return schema.$ref.slice(REF_PREFIX.length);
  }
  const choices = (schema.anyOf ?? schema.oneOf) as Schema[] | undefined;
  if (choices) return union(choices.map((choice, index) => typeOf(choice, `${path}[${index}]`, indent)));
  if ("const" in schema) return literal(schema.const);
  if (Array.isArray(schema.enum)) return union(schema.enum.map(literal));
  if (Array.isArray(schema.type)) {
    return union(schema.type.map((type: string) => scalar(type, schema, path, indent)));
  }
  if (typeof schema.type === "string") return scalar(schema.type, schema, path, indent);
  if (schema.properties) return objectType(schema, path, indent);
  return "unknown";
}

function jsonSchema(entry: { content?: Record<string, { schema?: Schema }> } | undefined): Schema | undefined {
  return entry?.content?.["application/json"]?.schema;
}

export function generate(document: {
  paths: Record<string, Record<string, Operation>>;
  components: { schemas: Record<string, Schema> };
}): string {
  const out: string[] = [
    "// Generated by scripts/openapi-types.ts from openapi/openapi.json. Do not edit.",
    "// Run `npm run openapi:types` after `npm run openapi:generate`.",
    "",
  ];
  const schemas = document.components.schemas;
  for (const [name, schema] of Object.entries(schemas)) {
    if (!IDENTIFIER.test(name)) fail(`schema name ${literal(name)} is not an identifier`);
    out.push(`${doc(schema.description, "")}export type ${name} = ${typeOf(schema, name)};`, "");
  }

  const operations: string[] = [];
  const seen = new Set<string>();
  for (const [path, item] of Object.entries(document.paths)) {
    for (const method of METHODS) {
      const operation = item[method];
      if (!operation) continue;
      const id = operation.operationId ?? fail(`${method.toUpperCase()} ${path} has no operationId`);
      if (seen.has(id)) fail(`operationId ${id} is used twice`);
      seen.add(id);
      const success = Object.entries(operation.responses ?? {}).filter(([status]) => /^2\d\d$/.test(status));
      const responses = success.map(([status, entry]) => {
        const schema = jsonSchema(entry);
        return schema ? typeOf(schema, `${id} ${status}`, "    ") : "never";
      });
      const body = jsonSchema(operation.requestBody);
      operations.push(
        `${doc(operation.summary, "  ")}  ${id}: {\n` +
          `    method: ${literal(method.toUpperCase())};\n` +
          `    path: ${literal(path)};\n` +
          `    response: ${responses.length ? union(responses) : "never"};\n` +
          `    body: ${body ? typeOf(body, `${id} body`, "    ") : "never"};\n` +
          "  };",
      );
    }
  }
  out.push(
    "/** Each operation of the document, by its operationId. */",
    "export interface Operations {",
    ...operations,
    "}",
    "",
    "export type OperationId = keyof Operations;",
    "/** The JSON body of a successful response of the operation. */",
    "export type ResponseOf<Id extends OperationId> = Operations[Id][\"response\"];",
    "/** The JSON request body of the operation. */",
    "export type BodyOf<Id extends OperationId> = Operations[Id][\"body\"];",
    "",
  );
  return out.join("\n");
}

function main(): void {
  const document = JSON.parse(readFileSync(SOURCE, "utf8"));
  const text = generate(document);
  if (process.argv.includes("--check")) {
    let current = "";
    try {
      current = readFileSync(TARGET, "utf8");
    } catch {
      // A missing file is not current.
    }
    if (current !== text) {
      console.error("types/openapi.ts is not current. Run `npm run openapi:types`.");
      process.exit(1);
    }
    return;
  }
  writeFileSync(TARGET, text);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) main();

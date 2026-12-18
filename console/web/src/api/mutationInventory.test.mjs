// @vitest-environment node
import { readFileSync, readdirSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import * as ts from "typescript";
import { expect, test } from "vitest";
import inventory from "./mutationInventory.json";

const sourceRoot = fileURLToPath(new URL("../", import.meta.url));
// The transport (client.ts) and the one helper that posts to POST /api/give (giveRoute.ts) are not writes of their own: the functions
// that call them are the writes the inventory lists.
const transportFiles = new Set([join(sourceRoot, "api", "client.ts"), join(sourceRoot, "api", "giveRoute.ts")]);
const writeMethods = new Set(["POST", "PUT", "PATCH", "DELETE"]);
const helperMethods = new Map([["post", "POST"], ["put", "PUT"], ["patch", "PATCH"], ["del", "DELETE"], ["apiUpload", "POST"]]);
const requestHelpers = new Set(["api", "apiDownload", "fetch"]);

// The verb of a POST /api/give call is the literal `mode` of its body. A body or a mode that is not a literal cannot be classified, and
// guessing "POST" would list a delete as a write that is not one, so it is an error here: write the body and the mode out.
function giveRouteMode(body, source) {
  if (!body || !ts.isObjectLiteralExpression(body)) throw new Error(`giveRoute(...) needs an object literal as its body, to classify the write: ${body?.getText(source)}`);
  for (const property of body.properties) {
    if (!ts.isPropertyAssignment(property) || property.name.getText(source) !== "mode") continue;
    if (!ts.isStringLiteral(property.initializer)) throw new Error(`giveRoute(...) needs a literal mode, to classify the write: ${property.initializer.getText(source)}`);
    return property.initializer.text;
  }
  throw new Error("giveRoute(...) has no mode in its body, to classify the write");
}

function requestMethod(call, source) {
  if (!ts.isIdentifier(call.expression)) return;
  const helper = call.expression.text;
  // POST /api/give carries the verb in its body: a call whose body literal says mode "delete" deletes (the inventory still shows it
  // as a DELETE), any other mode is a POST.
  if (helper === "giveRoute") return giveRouteMode(call.arguments[0], source) === "delete" ? "DELETE" : "POST";
  if (helperMethods.has(helper)) return helperMethods.get(helper);
  const options = call.arguments[1];
  if (!requestHelpers.has(helper) || !options || !ts.isObjectLiteralExpression(options)) return;
  for (const property of options.properties) {
    if (!ts.isPropertyAssignment(property)) continue;
    const key = ts.isStringLiteral(property.name) ? property.name.text : property.name.getText(source);
    if (key === "method" && ts.isStringLiteral(property.initializer)) return property.initializer.text;
  }
}

function functionPath(node, source) {
  const parts = [];
  for (let parent = node.parent; parent && !ts.isSourceFile(parent); parent = parent.parent) {
    if ((ts.isFunctionDeclaration(parent) || ts.isMethodDeclaration(parent)) && parent.name) {
      parts.unshift(parent.name.getText(source));
    } else if (ts.isPropertyAssignment(parent) && (ts.isArrowFunction(parent.initializer) || ts.isFunctionExpression(parent.initializer))) {
      parts.unshift(parent.name.getText(source));
    } else if (ts.isVariableDeclaration(parent) && parent.initializer) {
      const value = parent.initializer;
      if (ts.isObjectLiteralExpression(value) || ts.isArrowFunction(value) || ts.isFunctionExpression(value)) {
        parts.unshift(parent.name.getText(source));
      }
    }
  }
  return parts.join(".") || "(module)";
}

function collectActions(directory, actions) {
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) {
      collectActions(path, actions);
      continue;
    }
    if (transportFiles.has(path) || !/\.[cm]?tsx?$/.test(entry.name) || /\.(?:test|spec|d)\.[cm]?tsx?$/.test(entry.name)) continue;

    const source = ts.createSourceFile(path, readFileSync(path, "utf8"), ts.ScriptTarget.Latest, true);
    function visit(node) {
      if (ts.isCallExpression(node)) {
        const method = requestMethod(node, source);
        if (method && writeMethods.has(method)) {
          const file = relative(sourceRoot, path).replaceAll("\\", "/");
          actions.add(`${file}#${functionPath(node, source)} ${method}`);
        }
      }
      ts.forEachChild(node, visit);
    }
    visit(source);
  }
}

test("classifies every frontend action that sends a POST, PUT, PATCH, or DELETE", () => {
  const actual = new Set();
  collectActions(sourceRoot, actual);
  const declared = [...inventory.oneOff, ...inventory.settings, ...inventory.workflow, ...inventory.readOnly];
  const classified = new Set(declared);
  expect(declared.length, "An action must belong to exactly one category").toBe(classified.size);
  expect([...actual].filter((action) => !classified.has(action)).sort(), "Classify new actions in mutationInventory.json").toEqual([]);
  expect(declared.filter((action) => !actual.has(action)).sort(), "Remove retired actions from mutationInventory.json").toEqual([]);
});

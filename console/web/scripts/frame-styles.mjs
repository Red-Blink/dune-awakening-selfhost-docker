// The floating frame has its own stylesheets in src/skins/horizon. Each belongs to a stylesheet of the standard frame and
// is appended to it, so the order of all rules stays the same. Both sides are limited to their frame with :where(), which
// adds no weight to a selector. Rules for elements the floating frame does not know apply in both frames: known are all
// classes in its stylesheets and the ones in known-classes.json, which it uses without styles of their own.
import { readFileSync, readdirSync } from "node:fs";
import { dirname, join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";
import postcss from "postcss";

const source = join(dirname(fileURLToPath(import.meta.url)), "..", "src");
const folder = join(source, "skins", "horizon");
const FLOATING = '[data-shell-frame="floating"]';
const STANDARD = `:not(${FLOATING})`;
// Classes inside these only narrow a rule, so they say nothing about the element it is for.
const CHOICES = /:(is|where|not|has)\((?:[^()]|\([^()]*\))*\)/g;
const classesOf = (selector) => selector.match(/\.-?[_a-zA-Z][\w-]*/g) ?? [];

export function scopeSelector(selector, frame) {
  const root = selector.match(/^:root(?![\w-])/);
  return root ? `:root:where(${frame})${selector.slice(5)}` : `:where(:root${frame}) ${selector}`;
}

/** Limits every rule to one frame. keep(selector) leaves a selector alone. Keyframes of the floating side get their own names. */
export function scopeStyles(css, { frame, keep = () => false, rename = "" }) {
  const sheet = postcss.parse(css);
  const names = new Set();
  sheet.walkAtRules(/keyframes$/, (rule) => { names.add(rule.params); });
  sheet.walkRules((rule) => {
    if (rule.parent?.type === "atrule" && /keyframes$/.test(rule.parent.name)) return;
    rule.selectors = rule.selectors.map((selector) => keep(selector) ? selector : scopeSelector(selector, frame));
  });
  if (rename) {
    sheet.walkAtRules(/keyframes$/, (rule) => { rule.params = rename + rule.params; });
    sheet.walkDecls(/^animation(-name)?$/, (decl) => { decl.value = decl.value.replace(/[\w-]+/g, (word) => names.has(word) ? rename + word : word); });
  }
  return sheet.toString();
}

export function frameStyles() {
  const files = new Map(), known = new Set();
  const load = () => {
    files.clear(); known.clear();
    for (const name of JSON.parse(readFileSync(join(folder, "known-classes.json"), "utf8"))) known.add(`.${name}`);
    for (const name of readdirSync(folder).filter((file) => file.endsWith(".css"))) {
      const css = readFileSync(join(folder, name), "utf8");
      files.set(name, css);
      postcss.parse(css).walkRules((rule) => classesOf(rule.selector).forEach((item) => known.add(item)));
    }
  };
  return {
    name: "frame-styles",
    enforce: "pre",
    buildStart: load,
    transform(code, id) {
      const path = id.split("?")[0];
      if (!path.endsWith(".css") || id.includes("?raw") || !path.startsWith(source)) return null;
      const name = relative(source, path).split(sep).filter((part) => part !== "features").join("-");
      const standardOnly = name === "spatial-workspace.css";
      if (!files.has(name) && !standardOnly) return null;
      const standard = scopeStyles(code, { frame: STANDARD, keep: (selector) => classesOf(selector.replace(CHOICES, "")).some((item) => !known.has(item)) });
      if (standardOnly) return { code: standard, map: null };
      this.addWatchFile(join(folder, name));
      const own = readFileSync(join(folder, name), "utf8");
      return { code: `${standard}\n${scopeStyles(own, { frame: FLOATING, rename: "hz-" })}`, map: null };
    }
  };
}

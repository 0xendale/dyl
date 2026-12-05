// Enforces the architecture rule: the timeline package stays pure TypeScript.
// They must not import UI frameworks, browser APIs, databases or vendor SDKs.
// See docs/ARCHITECTURE.md ("Boundaries").
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";

const PURE_PACKAGES = ["packages/timeline"];
const FORBIDDEN_IMPORTS = [
  /^react(-dom)?(\/|$)/,
  /^next(\/|$)/,
  /^zustand(\/|$)/,
  /^drizzle-orm(\/|$)/,
  /^pg(\/|$)/,
  /^@aws-sdk\//,
  /^openai(\/|$)/,
  /^@anthropic-ai\//,
  /^@modelcontextprotocol\//,
  /^node:/,
];
const FORBIDDEN_GLOBALS = /\b(window|document|localStorage|sessionStorage|fetch)\s*[.(]/;
const IMPORT_RE = /(?:import|export)\s[^'"]*?from\s*['"]([^'"]+)['"]|import\(\s*['"]([^'"]+)['"]\s*\)/g;

function* walk(dir) {
  let entries;
  try {
    entries = readdirSync(dir);
  } catch {
    return;
  }
  for (const name of entries) {
    if (name === "node_modules" || name === "dist") continue;
    const path = join(dir, name);
    if (statSync(path).isDirectory()) yield* walk(path);
    else if (/\.(ts|tsx|mts|js|mjs)$/.test(name)) yield path;
  }
}

const problems = [];
for (const pkg of PURE_PACKAGES) {
  for (const file of walk(join(pkg, "src"))) {
    const text = readFileSync(file, "utf8");
    for (const match of text.matchAll(IMPORT_RE)) {
      const spec = match[1] ?? match[2];
      if (FORBIDDEN_IMPORTS.some((re) => re.test(spec))) {
        problems.push(`${file}: forbidden import "${spec}"`);
      }
    }
    text.split("\n").forEach((line, i) => {
      if (FORBIDDEN_GLOBALS.test(line) && !line.trim().startsWith("//")) {
        problems.push(`${file}:${i + 1}: browser/network global used in a pure package`);
      }
    });
  }
}

if (problems.length > 0) {
  console.error("Boundary check failed:\n" + problems.map((p) => "  " + p).join("\n"));
  process.exit(1);
}
console.log(`Boundary check passed (${PURE_PACKAGES.join(", ")}).`);

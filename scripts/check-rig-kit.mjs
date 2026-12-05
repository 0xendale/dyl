#!/usr/bin/env node
// Read-only check of one self-contained rig kit file (docs/RIG_KIT_AUTHORING.md) with exactly the checks the companion
// runs on a kit preview: kitProblems and canonical entry hashes (kitEntries), every scene's cast resolved by exact
// {key, sha256} among the kit's own entries, castProblems frame by frame, and motionDiagnostics. A cast reference that
// is not in the kit (for example a library resource) is reported as unresolved, never guessed. Reads one regular file;
// writes nothing, opens no network connection and calls no model.
//
//   node scripts/check-rig-kit.mjs <kit.json>
//   exit 0 valid · 1 refused (JSON on stdout says why) · 2 usage
import { closeSync, constants, fstatSync, openSync, readSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { kitEntries, ROLE_KIND } from "./lib/film-resources.mjs";
import { castProblems, composeDesign, LIMITS, motionDiagnostics } from "../apps/web/src/lib/rig-kit.mjs";

// The same byte limit the app applies to a picked kit file before parsing it.
function readKit(path) {
  let fd;
  try {
    fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | (constants.O_NONBLOCK ?? 0));
  } catch (e) {
    return { refused: "unreadable", problems: [e.code === "ELOOP" ? "the kit path is a symbolic link" : `cannot open the kit (${e.code ?? "error"})`] };
  }
  try {
    const st = fstatSync(fd);
    if (!st.isFile()) return { refused: "unreadable", problems: ["the kit is not a regular file"] };
    if (st.size > LIMITS.kitBytes) return { refused: "too-large", problems: [`the kit file is larger than ${LIMITS.kitBytes} bytes`] };
    const buf = Buffer.alloc(LIMITS.kitBytes + 1);
    let n = 0;
    for (let r; n < buf.length && (r = readSync(fd, buf, n, buf.length - n, null)) > 0; ) n += r;
    if (n > LIMITS.kitBytes) return { refused: "too-large", problems: [`the kit file is larger than ${LIMITS.kitBytes} bytes`] };
    let text;
    try {
      text = new TextDecoder("utf-8", { fatal: true }).decode(buf.subarray(0, n));
    } catch {
      return { refused: "invalid", problems: ["the kit is not UTF-8 text"] };
    }
    try {
      return { kit: JSON.parse(text) };
    } catch {
      return { refused: "invalid", problems: ["the kit is not JSON"] };
    }
  } finally {
    closeSync(fd);
  }
}

export function checkKitFile(path) {
  const read = readKit(path);
  if (read.refused) return { ok: false, ...read };
  let kitSha256, entries;
  try {
    ({ kitSha256, entries } = kitEntries(read.kit));
  } catch (e) {
    if (e.category !== "kit-invalid") throw e;
    return { ok: false, refused: "invalid", problems: e.problems };
  }
  const out = { ok: true, kitSha256, entries: entries.map((e) => ({ kind: e.kind, key: e.key, sha256: e.sha256, bytes: e.bytes.length })), scenes: [] };
  const problems = [], unresolved = [];
  for (const e of entries.filter((x) => x.kind === "scene")) {
    const cast = {};
    for (const [role, ref] of Object.entries(e.content.cast)) {
      const hit = entries.find((x) => x.kind === ROLE_KIND[role] && x.key === ref.key && x.sha256 === ref.sha256);
      if (hit) cast[role] = hit.content;
      else unresolved.push(`${e.key}: cast ${role} ${ref.key} ${ref.sha256} is not in this kit`);
    }
    if (Object.keys(cast).length !== Object.keys(e.content.cast).length) continue;
    const p = castProblems(e.content, cast);
    if (p.length) problems.push(...p.map((x) => `${e.key}: ${x}`));
    else out.scenes.push({ key: e.key, diagnostics: motionDiagnostics(composeDesign(cast), e.content) });
  }
  if (unresolved.length) return { ok: false, refused: "unresolved", problems: [...unresolved, ...problems].slice(0, 50) };
  if (problems.length) return { ok: false, refused: "invalid", problems: problems.slice(0, 50) };
  return out;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const args = process.argv.slice(2);
  if (args.length !== 1 || args[0].startsWith("-")) {
    process.stderr.write("usage: node scripts/check-rig-kit.mjs <kit.json>\n");
    process.exit(2);
  }
  const result = checkKitFile(args[0]);
  process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
  process.exit(result.ok ? 0 : 1);
}

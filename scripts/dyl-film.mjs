#!/usr/bin/env node
// dyl-film: the checks an agent (Claude Code, Codex, OpenCode or a person) runs on its own film work. It prints one
// JSON report and exits 0 when the work passes, 1 when it has problems, 2 on a usage error. Node built-ins only, plus
// the repo's own timeline code; `video` needs ffmpeg and ffprobe on PATH.
//
//   node scripts/dyl-film.mjs check <timeline.json | plan.md> [--fps 30] [--size 1080x1920]
//       The studio's own rules: schema, references to registered art, motion, measured quality (foot slide, contact,
//       cut jumps, jerk...) against METRIC_LIMITS, staging advice, and the repair request to act on.
//   node scripts/dyl-film.mjs video <film.mp4> [--sheet contact.jpg]
//       Decodes every frame, reads size, rate, length and loudness, finds long black stretches, and can write a 4x3
//       contact sheet to look at.
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, statSync } from "node:fs";
import { registerHooks } from "node:module";
import { fileURLToPath } from "node:url";

const MAX_INPUT = 2 * 1024 * 1024;
const usage = "usage: dyl-film check <timeline.json|plan.md> [--fps 30] [--size WxH] | dyl-film video <film.mp4> [--sheet out.jpg]";

// The timeline code is TypeScript with extensionless relative imports; Node strips the types, this adds the extension.
let hooked = false;
export function loadTs(rel) {
  if (!hooked) {
    registerHooks({
      resolve(spec, ctx, next) {
        try {
          return next(spec, ctx);
        } catch (error) {
          if (spec.startsWith(".") && !/\.\w+$/.test(spec)) return next(`${spec}.ts`, ctx);
          throw error;
        }
      },
    });
    hooked = true;
  }
  return import(new URL(rel, import.meta.url).href);
}

export async function checkTimeline(text, { fps = 30, size = { width: 1080, height: 1920 } } = {}) {
  const [{ readTimelineDocument }, { measureFilm, stagingWarnings, timelineRepairPrompt, METRIC_LIMITS, TIMELINE_FORMAT }] = await Promise.all([
    loadTs("../apps/web/src/lib/timeline-document.ts"),
    loadTs("../packages/timeline/src/index.ts"),
  ]);
  // a bare JSON file is read as the one timeline block of a plan
  const doc = readTimelineDocument(text.trimStart().startsWith("{") ? `\`\`\`${TIMELINE_FORMAT}\n${text}\n\`\`\`` : text);
  if (!doc) return { ok: false, issues: [{ path: "", code: "no-timeline", message: `No \`\`\`${TIMELINE_FORMAT} block and not a JSON timeline.` }], repair: "" };
  if (!doc.film || doc.issues.length) return { ok: false, issues: doc.issues, repair: timelineRepairPrompt(doc.issues) };
  const metrics = measureFilm(doc.film, fps, size);
  const staging = stagingWarnings(doc.film, size.width / size.height);
  const repair = timelineRepairPrompt([], metrics, staging);
  const over = overLimits(metrics, METRIC_LIMITS);
  return { ok: over.length === 0, issues: [], over, metrics, staging, repair };
}
function overLimits(m, L) {
  return [
    ["footSlide.maxPerPlant", m.footSlide.maxPerPlant, L.footSlide],
    ["adjustSlide.maxPerPlant", m.adjustSlide.maxPerPlant, L.adjustSlide],
    ["contactGap.max", m.contactGap.max, L.contactGap],
    ["contactGapPx.max", m.contactGapPx.max, L.contactGapPx],
    ["cutJump.max", m.cutJump.max, L.cutJump],
    ["jerk.max", m.jerk.max, L.jerk],
    ["footstepSync.maxOffset", m.footstepSync.maxOffset, L.footstepSync],
    ["cadence.spread", m.cadence.spread, L.cadenceSpread],
    ["screenOrderBreaks", m.screenOrderBreaks, L.screenOrderBreaks],
    ["facingFlipsAtCuts", m.facingFlipsAtCuts, L.facingFlipsAtCuts],
  ].filter(([, value, limit]) => value > limit).map(([metric, value, limit]) => ({ metric, value, limit }));
}

// ---- video ----------------------------------------------------------------------------------------------------------
const run = (bin, args) => spawnSync(bin, args, { encoding: "utf8", maxBuffer: 64 * 1024 * 1024 });
export const BLACK_LIMIT_S = 1.5;

// ffmpeg's stderr from one pass with blackdetect and ebur128: the black stretches and the integrated loudness
export function readFilterLog(text) {
  const black = [...text.matchAll(/black_start:([\d.]+) black_end:([\d.]+)/g)].map(([, a, b]) => [Number(a), Number(b)]);
  const cuts = [...text.matchAll(/lavfi\.scd\.time: ([\d.]+)/g)].map(([, t]) => Number(t));
  const summary = text.split("Summary:").at(-1) ?? "";
  const lufs = /I:\s+(-?[\d.]+|-inf) LUFS/.exec(summary)?.[1];
  const peak = /True peak:\s+Peak:\s+(-?[\d.]+|-inf) dBFS/.exec(summary)?.[1];
  return { black, cuts, loudness: lufs === undefined ? null : lufs === "-inf" ? -Infinity : Number(lufs), ...(peak === undefined ? {} : { peak: peak === "-inf" ? -Infinity : Number(peak) }) };
}

export function checkVideo(path, { sheet } = {}) {
  if (!existsSync(path) || !statSync(path).isFile()) return { ok: false, problems: ["no such file"] };
  const probe = run("ffprobe", ["-v", "error", "-count_frames", "-show_entries", "stream=codec_type,codec_name,width,height,r_frame_rate,nb_read_frames:format=duration", "-of", "json", path]);
  if (probe.error) return { ok: false, problems: ["ffprobe is not installed"] };
  const problems = [], warnings = [];
  let info = {};
  try {
    info = JSON.parse(probe.stdout);
  } catch {
    return { ok: false, problems: ["ffprobe could not read the file"] };
  }
  if (probe.status !== 0 || probe.stderr.trim()) problems.push(`decode errors: ${probe.stderr.trim().split("\n").slice(0, 3).join(" | ") || `ffprobe exit ${probe.status}`}`);
  const v = info.streams?.find((s) => s.codec_type === "video"), a = info.streams?.find((s) => s.codec_type === "audio");
  const duration = Number(info.format?.duration);
  if (!v) problems.push("no video stream");
  if (!(duration > 0)) problems.push("no duration");
  const [num, den] = String(v?.r_frame_rate ?? "0/1").split("/").map(Number);
  const out = { duration, width: v?.width ?? null, height: v?.height ?? null, fps: den ? Math.round((num / den) * 1000) / 1000 : null, frames: Number(v?.nb_read_frames) || 0, video: v?.codec_name ?? null, audio: a?.codec_name ?? null };
  if (v && out.frames === 0) problems.push("no frame decodes");
  if (!a) warnings.push("no audio stream");
  if (v) {
    const pass = run("ffmpeg", ["-nostats", "-hide_banner", "-i", path, "-vf", "blackdetect=d=0.5:pix_th=0.08,scdet=t=10", ...(a ? ["-af", "ebur128=peak=true"] : ["-an"]), "-f", "null", "-"]);
    const { black, cuts, loudness, peak } = readFilterLog(pass.stderr ?? "");
    out.black = black;
    // the cut rhythm, for comparing a film with reference shorts (hard cuts only; dissolves may not register)
    if (duration > 0) {
      const lengths = [0, ...cuts, duration].flatMap((t, i, a) => (i ? [Math.round((t - a[i - 1]) * 100) / 100] : [])).filter((l) => l > 0);
      const sorted = [...lengths].sort((x, y) => x - y);
      out.shots = { count: lengths.length, median: sorted[Math.floor((sorted.length - 1) / 2)] ?? null, longest: sorted.at(-1) ?? null, cuts };
    }
    out.loudness = loudness;
    if (peak !== undefined) out.peak = peak;
    // platforms re-encode: a true peak above -1 dBTP clips after their encoder
    if (a && peak > -1) warnings.push(`true peak ${peak} dBTP is above -1 dBTP`);
    for (const [s, e] of black) if (e - s > BLACK_LIMIT_S) warnings.push(`black from ${s}s to ${e}s`);
    if (a && loudness !== null && (loudness < -30 || loudness > -9)) warnings.push(`loudness ${loudness} LUFS is far from -14 LUFS`);
  }
  if (sheet && v && duration > 0) {
    const made = run("ffmpeg", ["-v", "error", "-y", "-i", path, "-vf", `fps=12/${duration},scale=480:-2,tile=4x3`, "-frames:v", "1", sheet]);
    if (made.status === 0) out.sheet = sheet;
    else warnings.push("could not write the contact sheet");
  }
  return { ok: problems.length === 0, problems, warnings, ...out };
}

async function main(argv) {
  const [cmd, file, ...rest] = argv;
  const opt = (name) => {
    const i = rest.indexOf(name);
    return i >= 0 ? rest[i + 1] : undefined;
  };
  if (cmd === "check" && file) {
    if (!existsSync(file) || statSync(file).size > MAX_INPUT) return [2, { ok: false, problems: [`not a readable file under ${MAX_INPUT} bytes: ${file}`] }];
    const fps = opt("--fps") === undefined ? 30 : Number(opt("--fps"));
    const [width, height] = (opt("--size") ?? "1080x1920").split("x").map(Number);
    if (!(fps > 0 && fps <= 120 && width > 0 && height > 0)) return [2, { ok: false, problems: [usage] }];
    const report = await checkTimeline(readFileSync(file, "utf8"), { fps, size: { width, height } });
    return [report.ok ? 0 : 1, report];
  }
  if (cmd === "video" && file) {
    const report = checkVideo(file, { sheet: opt("--sheet") });
    return [report.ok ? 0 : 1, report];
  }
  return [2, { ok: false, problems: [usage] }];
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const [code, report] = await main(process.argv.slice(2));
  console.log(JSON.stringify(report, (_, v) => (v === -Infinity ? "-inf" : v), 1));
  process.exitCode = code;
}

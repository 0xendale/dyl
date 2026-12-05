import { createHash } from "node:crypto";
import { accessSync, constants, lstatSync, mkdirSync, readFileSync, readdirSync, realpathSync, unlinkSync, writeFileSync } from "node:fs";
import { delimiter, isAbsolute, join, resolve } from "node:path";
import { spawn as nodeSpawn, spawnSync } from "node:child_process";
import { JobError, JOB_LIMITS } from "./film-jobs.mjs";

export const B1_REVISION = "c39778a8cb77a30fe83b57db23711d1ba4850ab8";
export const B1_ID = "kaomei-b1";
const lock = JSON.parse(readFileSync(new URL("./kaomei-b1-lock.json", import.meta.url), "utf8"));
const style = { id: "b1", name: "Minimal Line Art", group: "Kaomei B1", line: "Native portrait line art from your local artwork, narration and timed captions." };
const hash = (data) => createHash("sha256").update(data).digest("hex");
const text = (x, max) => typeof x === "string" && x.isWellFormed() && x.trim() !== "" && x.length <= max;
const num = (x, min, max) => Number.isFinite(x) && x >= min && x <= max;
const keys = (o, valid) => o && typeof o === "object" && !Array.isArray(o) && Object.keys(o).every((k) => valid.includes(k));
const array = (a, max) => Array.isArray(a) && a.length > 0 && a.length <= max;
const fileName = /^[a-z0-9][a-z0-9_-]{0,63}\.(?:png|jpg|jpeg|wav)$/;
const mediaLimit = 16 * 1024 * 1024;
const previewLimit = 20;
const err = (category) => new JobError(category, 409);

function regular(dir, name, limit, category) {
  const path = join(dir, name);
  try {
    const stat = lstatSync(path);
    if (!stat.isFile() || stat.size <= 0 || stat.size > limit || realpathSync(path) !== path) throw Error();
    return readFileSync(path);
  } catch {
    throw err(category);
  }
}
function directory(path, category) {
  try {
    if (!lstatSync(path).isDirectory() || realpathSync(path) !== path) throw Error();
    return path;
  } catch {
    throw err(category);
  }
}
function executable(name) {
  for (const dir of (process.env.PATH ?? "").split(delimiter).filter(isAbsolute)) {
    try {
      const file = realpathSync(join(dir, name));
      accessSync(file, constants.X_OK);
      if (lstatSync(file).isFile()) return file;
    } catch {}
  }
  throw err("b1-runtime-unavailable");
}
function isPcmWave(bytes) {
  if (bytes.length < 44 || bytes.toString("ascii", 0, 4) !== "RIFF"
    || bytes.readUInt32LE(4) + 8 !== bytes.length || bytes.toString("ascii", 8, 12) !== "WAVE") return false;
  let format, data;
  for (let at = 12; at + 8 <= bytes.length;) {
    const id = bytes.toString("ascii", at, at + 4), n = bytes.readUInt32LE(at + 4);
    const body = at + 8;
    if (body + n > bytes.length) return false;
    if (id === "fmt ") {
      if (format || n !== 16 || bytes.readUInt16LE(body) !== 1) return false;
      const channels = bytes.readUInt16LE(body + 2), rate = bytes.readUInt32LE(body + 4);
      if (![1, 2].includes(channels) || !num(rate, 16000, 48000) || bytes.readUInt16LE(body + 14) !== 16) return false;
      format = channels * 2;
      if (bytes.readUInt16LE(body + 12) !== format || bytes.readUInt32LE(body + 8) !== rate * format) return false;
    }
    if (id === "data") {
      if (data || !format || !n || n % format) return false;
      data = n;
    }
    at = body + n + (n % 2);
  }
  return Boolean(format && data);
}

function isJpeg(bytes) {
  if (bytes.length < 12 || bytes.readUInt16BE() !== 0xffd8 || bytes.readUInt16BE(bytes.length - 2) !== 0xffd9) return false;
  for (let at = 2; at + 5 < bytes.length;) {
    if (bytes[at] !== 0xff) return false;
    const marker = bytes[at + 1], length = bytes.readUInt16BE(at + 2);
    if (length < 2 || at + length + 2 > bytes.length) return false;
    if ([0xc0, 0xc1, 0xc2].includes(marker)) return length >= 8 && num(bytes.readUInt16BE(at + 5), 1, 4096)
      && num(bytes.readUInt16BE(at + 7), 1, 4096);
    at += length + 2;
  }
  return false;
}

function media(dir, name, audio) {
  if (typeof name !== "string" || !fileName.test(name) || audio !== name.endsWith(".wav")) throw err("b1-plan-invalid");
  const kind = audio ? "b1-audio-unavailable" : "b1-assets-unavailable";
  const b = regular(dir, name, mediaLimit, kind);
  if (audio) {
    if (!isPcmWave(b)) throw err(kind);
  } else if (name.endsWith(".png")) {
    if (b.length < 33 || b.subarray(0, 8).toString("hex") !== "89504e470d0a1a0a" || b.toString("ascii", 12, 16) !== "IHDR"
      || !num(b.readUInt32BE(16), 1, 4096) || !num(b.readUInt32BE(20), 1, 4096)) throw err(kind);
  } else if (!isJpeg(b)) throw err(kind);
  return b;
}

export function prepareB1(planText, { seconds, aspect, language }, inputDir) {
  if (aspect !== "9:16" || language !== "en" || seconds > 60) throw err("b1-format-unsupported");
  let plan;
  try { plan = JSON.parse(planText); } catch { throw err("b1-plan-invalid"); }
  const bad = () => { throw err("b1-plan-invalid"); };
  if (!keys(plan, ["version", "narration", "ambience", "shots", "captions"]) || plan.version !== 1 || !array(plan.shots, 20) || !array(plan.captions, 100)) bad();
  const dir = directory(inputDir, "b1-assets-unavailable");
  const files = new Map();
  const add = (name, audio = false) => {
    if (typeof name !== "string" || !fileName.test(name) || audio !== name.endsWith(".wav")) bad();
    if (!files.has(name)) files.set(name, media(dir, name, audio));
    if (files.size > 20 || [...files.values()].reduce((n, b) => n + b.length, 0) > 64 * 1024 * 1024) bad();
    return `media/${name}`;
  };
  const voice = { path: add(plan.narration, true), lead: 0, tail: 0 };
  const ambience = [{ path: add(plan.ambience, true), start: 0, end: seconds, gain: 0.045 }];
  let end = 0;
  const shots = plan.shots.map((s, i) => {
    if (!keys(s, ["start", "end", "intent", "layers"]) || s.start !== end || !num(s.end, s.start + 0.2, seconds) || !text(s.intent, 250) || !array(s.layers, 12)) bad();
    end = s.end;
    const id = `shot-${i + 1}`;
    const layers = s.layers.map((l, j) => {
      if (!keys(l, ["asset", "x", "y", "w", "h", "keys", "action"]) || !num(l.x, 100, 1050) || !num(l.y, 200, 1500)
        || !num(l.w, 10, 970) || !num(l.h, 10, 1300) || l.x + l.w > 1100 || l.y + l.h > 1560) bad();
      let previous = -1;
      const motion = l.keys !== undefined;
      if (motion && (!array(l.keys, 24) || !text(l.action, 180))) bad();
      for (const k of l.keys ?? []) {
        if (!keys(k, ["t", "x", "y", "alpha"]) || !num(k.t, 0, s.end - s.start) || k.t <= previous
          || (k.x !== undefined && !num(k.x, 100, 1100 - l.w)) || (k.y !== undefined && !num(k.y, 200, 1560 - l.h))
          || (k.alpha !== undefined && !num(k.alpha, 0, 1))) bad();
        previous = k.t;
      }
      return { type: "image", id: `${id}-layer-${j + 1}`, path: add(l.asset), x: l.x, y: l.y, w: l.w, h: l.h,
        ...(motion && { keys: l.keys, motion: { role: "prop", reason: l.action } }) };
    });
    return { id, start: s.start, end: s.end, layers, portrait: { intent: s.intent, regions: [{
      id: "main-action", role: "information", intent: s.intent, layer_ids: layers.map((l) => l.id), region: { x: 90, y: 195, w: 1015, h: 1370 },
    }] } };
  });
  if (Math.abs(end - seconds) > 0.05) bad();
  let last = 0;
  for (const c of plan.captions) {
    if (!keys(c, ["start", "end", "text"]) || !num(c.start, last, end) || !num(c.end, c.start + 0.05, end)
      || !text(c.text, 56) || /[\r\n]/u.test(c.text)) bad();
    last = c.end;
  }
  const manifest = { version: 1, style: "B1", width: 720, height: 1280, fps: 24, voice, ambience, captions: plan.captions, shots,
    reference_review: { author_id: "dyl-local-author" } };
  const project = JSON.stringify(manifest);
  const inputHash = hash(JSON.stringify([B1_REVISION, planText, project, [...files].map(([name, bytes]) => [name, hash(bytes)])]));
  return { files, project, inputHash };
}

const projectDir = (dir) => join(dir, "b1-project");
const outputDir = (dir) => join(projectDir(dir), "output");
const readOutput = (dir, name, limit = JOB_LIMITS.maxVideoBytes) => regular(outputDir(dir), name, limit, "b1-preview-changed");
const outputHash = (dir) => hash(readOutput(dir, "preview.mp4"));
function evidenceHash(dir) {
  const evidence = directory(join(outputDir(dir), "preview-reference"), "b1-preview-changed");
  const entries = [];
  let bytesRead = 0;
  const walk = (base, prefix = "") => {
    for (const entry of readdirSync(base, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name))) {
      const name = prefix + entry.name;
      if (entries.length >= 256) throw err("b1-preview-changed");
      if (entry.isDirectory()) walk(directory(join(evidence, name), "b1-preview-changed"), name + "/");
      else {
        const data = regular(evidence, name, JOB_LIMITS.maxVideoBytes, "b1-preview-changed");
        bytesRead += data.length;
        if (bytesRead > JOB_LIMITS.maxVideoBytes) throw err("b1-preview-changed");
        entries.push([name, hash(data)]);
      }
    }
  };
  walk(evidence);
  return hash(JSON.stringify([hash(readOutput(dir, "preview-report.json", 2 ** 20)), entries]));
}

export function readB1PreviewBinding(dir, prepared, upstreamFingerprint, previewSha256 = outputHash(dir)) {
  return { inputHash: prepared.inputHash, runtimeHash: prepared.runtimeHash,
    previewSha256, upstreamFingerprint, evidenceHash: evidenceHash(dir) };
}

export function checkB1Snapshot(dir, binding, prepared) {
  if (!binding || prepared.inputHash !== binding.inputHash || prepared.runtimeHash !== binding.runtimeHash
    || outputHash(dir) !== binding.previewSha256 || evidenceHash(dir) !== binding.evidenceHash
    || regular(projectDir(dir), "project.json", 2 ** 20, "b1-preview-changed").toString() !== prepared.project
    || [...prepared.files].some(([name, b]) => !regular(join(projectDir(dir), "media"), name, mediaLimit, "b1-preview-changed").equals(b))) {
    throw err("b1-preview-changed");
  }
}

export function kaomeiB1Engine({ root, spawn = nodeSpawn }) {
  const configured = resolve(root);
  let verified;
  function runtime() {
    try {
      directory(configured, "b1-runtime-unavailable");
      if (lock.revision !== B1_REVISION || process.platform !== "darwin" || process.arch !== "arm64") throw Error();
      for (const [name, expected] of Object.entries(lock.files)) {
        if (hash(regular(configured, name, 64 * 1024 * 1024, "b1-runtime-unavailable")) !== expected) throw Error();
      }
      // The local install receipt fingerprints every active dependency file installed from the audited lock.
      const receipt = regular(configured, "dyl-runtime-receipt.json", 2 ** 20, "b1-runtime-unavailable");
      const { packages, platform, arch, revision } = JSON.parse(receipt);
      if (platform !== process.platform || arch !== process.arch || revision !== B1_REVISION || !packages || typeof packages !== "object" || Array.isArray(packages)) throw Error();
      // Reject additional resolution candidates and symlinks in the verified dependency tree.
      const deps = join(configured, "node_modules");
      const walk = (dir) => {
        for (const entry of readdirSync(dir, { withFileTypes: true })) {
          if (dir === deps && [".bin", ".package-lock.json"].includes(entry.name)) continue;
          const path = join(dir, entry.name);
          if (entry.isDirectory()) walk(path);
          else if (!entry.isFile() || !Object.hasOwn(packages, path.slice(configured.length + 1))) throw Error();
        }
      };
      walk(directory(deps, "b1-runtime-unavailable"));
      for (const [name, expected] of Object.entries(packages)) {
        if (!/^node_modules\/(?:@[a-z0-9_-]+\/)?[a-z0-9_.-]+\/[a-zA-Z0-9_./-]+$/.test(name) || name.split("/").includes("..")) throw Error();
        if (hash(regular(configured, name, 64 * 1024 * 1024, "b1-runtime-unavailable")) !== expected) throw Error();
      }
      if (!Object.keys(packages).some((name) => name.startsWith("node_modules/@napi-rs/canvas-") && name.endsWith(".node"))
        || !packages["node_modules/@napi-rs/canvas/package.json"] || !packages["node_modules/sharp/package.json"]) throw Error();
      const ffmpeg = executable("ffmpeg"), ffprobe = executable("ffprobe"), node = realpathSync(process.execPath);
      const identity = hash(JSON.stringify([B1_REVISION, hash(receipt), ffmpeg, ffprobe, node]));
      return { identity, ffmpeg, ffprobe, node };
    } catch {
      throw err("b1-runtime-unavailable");
    }
  }
  try { verified = runtime(); } catch {}
  const prep = (request, filmPath) => {
    const r = runtime();
    directory(filmPath, "b1-assets-unavailable");
    const result = prepareB1(request.inputs?.plan, request, join(filmPath, "b1-input"));
    return { ...result, runtimeHash: r.identity };
  };
  function commands(dir, steps, log, done) {
    let current, stopped = false;
    const fail = (what) => { if (!stopped) done(false, what); };
    queueMicrotask(async () => {
      try {
        const r = runtime(), cwd = projectDir(dir);
        const env = { PATH: "/usr/bin:/bin", HOME: cwd, TMPDIR: cwd, FFMPEG: r.ffmpeg, FFPROBE: r.ffprobe, LC_ALL: "C" };
        for (const args of steps) {
          if (stopped) return;
          const rc = await new Promise((resolveExit) => {
            current = spawn(r.node, [join(configured, "scripts", "autopilot.mjs"), ...args], {
              cwd, env, shell: false, detached: true, stdio: ["ignore", "ignore", "pipe"],
            });
            let errors = "";
            current.stderr?.on("data", (chunk) => { errors = (errors + chunk).slice(-1600); });
            current.once("error", () => resolveExit(false));
            current.once("close", (code) => {
              if (code && errors.trim()) log(errors.trim().replaceAll(cwd, "."));
              resolveExit(code === 0);
            });
          });
          if (!rc) return fail(args[0] === "approve" ? "b1-review-rejected" : "b1-render-failed");
        }
        if (!stopped) done(true);
      } catch {
        fail("b1-runtime-unavailable");
      }
    });
    return { stop() {
      stopped = true;
      if (!current?.pid || current.exitCode !== null) return;
      const child = current, pid = child.pid;
      try { process.kill(-pid, "SIGTERM"); } catch {}
      setTimeout(() => {
        if (child.exitCode === null && child.signalCode === null) {
          try { process.kill(-pid, "SIGKILL"); } catch {}
        }
      }, JOB_LIMITS.killMs).unref();
    } };
  }
  return {
    id: B1_ID, label: "Kaomei B1", runsOn: "Local Kaomei B1 CLI", capabilities: { inputs: ["plan"], approval: true },
    styles: () => [{ ...style, ...(verified ? {} : { unavailable: "b1-runtime-unavailable" }) }],
    prepare: prep,
    start({ dir, request, prepared, log, done }) {
      const project = projectDir(dir);
      try {
        mkdirSync(project, { mode: 0o700 });
        mkdirSync(join(project, "media"), { mode: 0o700 });
        writeFileSync(join(project, "project.json"), prepared.project, { flag: "wx", mode: 0o600 });
        for (const [name, bytes] of prepared.files) writeFileSync(join(project, "media", name), bytes, { flag: "wx", mode: 0o600 });
        // Check declared duration against actual narration before producing any frames.
        const r = runtime();
        const duration = spawnSync(r.ffprobe, ["-v", "error", "-f", "wav", "-show_entries", "format=duration", "-of", "csv=p=0", join(project, "media", JSON.parse(prepared.project).voice.path.split("/")[1])], {
          env: { PATH: "/usr/bin:/bin" }, encoding: "utf8", timeout: 5000, maxBuffer: 4096,
        });
        if (duration.status !== 0 || !num(Number(duration.stdout), request.seconds - 0.04, request.seconds + 0.04)) throw err("b1-audio-duration");
      } catch (error) {
        queueMicrotask(() => done(false, error.category ?? "b1-assets-unavailable"));
        return;
      }
      const seconds = Math.min(previewLimit, request.seconds);
      log(`Kaomei B1 ${B1_REVISION}: preparing and encoding ${seconds}s of actual preview.`);
      return commands(dir, [["validate", "project.json"], ["preview", "project.json", "--seconds", String(seconds)]], log, (ok, outcome) => {
        if (!ok) return done(false, outcome);
        try {
          const previewSha256 = outputHash(dir);
          const report = JSON.parse(readOutput(dir, "preview-report.json", 2 ** 20));
          if (report.output_sha256 !== previewSha256 || report.full_decode !== "pass" || !/^[a-f0-9]{64}$/.test(report.fingerprint)
            || report.visual_acceptance !== "pending_independent_review") throw Error();
          done(true, null, readB1PreviewBinding(dir, prepared, report.fingerprint, previewSha256));
        } catch {
          done(false, "b1-preview-changed");
        }
      });
    },
    checkApproval({ dir, rec, request, filmPath, review, note }) {
      checkB1Snapshot(dir, rec.approval, prep(request, filmPath));
      if (!review || typeof review !== "object" || Array.isArray(review) || !text(note, 500)) throw err("b1-review-rejected");
      const serialized = JSON.stringify(review);
      if (serialized.length > 48000) throw err("b1-review-rejected");
      return { serialized, reviewSha256: hash(serialized) };
    },
    render({ dir, review, note, log, done }) {
      try {
        writeFileSync(join(projectDir(dir), "owner-review.json"), review, { flag: "wx", mode: 0o600 });
      } catch {
        queueMicrotask(() => done(false, "b1-review-rejected"));
        return;
      }
      return commands(dir, [["approve", "project.json", "--note", `DYL owner: ${note}`, "--visual-review", "owner-review.json"], ["render", "project.json"]], log, (ok, outcome) => {
        if (!ok) {
          if (outcome === "b1-review-rejected") {
            try { unlinkSync(join(projectDir(dir), "owner-review.json")); } catch {}
          }
          return done(false, outcome);
        }
        try {
          const bytes = readOutput(dir, "film.mp4");
          const report = JSON.parse(readOutput(dir, "film-report.json", 2 ** 20));
          if (report.full_decode !== "pass" || report.output_sha256 !== hash(bytes)) throw Error();
          writeFileSync(join(dir, "final.mp4"), bytes, { flag: "wx", mode: 0o600 });
        } catch {
          return done(false, "b1-render-failed");
        }
        done(true);
      });
    },
    previewBytes(dir) { return readOutput(dir, "preview.mp4"); },
    reviewTemplate(dir) {
      return JSON.parse(readOutput(dir, "preview-reference/review-template.json", 2 ** 20));
    },
  };
}

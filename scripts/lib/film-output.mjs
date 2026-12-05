// Rendered film videos (MP4 + provenance manifest) kept in <workspace>/films/<id>/output/. Node built-ins only.
//
// Each output is video-r<n>.mp4 beside video-r<n>.json; index.json lists every manifest. Files are written to a
// staging name, fsynced and published by rename, the MP4 and manifest before the index, so a crash leaves at most an
// unlisted file, never an index entry without its video. Writes are synchronous, so one process never interleaves two.
import { createHash, randomBytes } from "node:crypto";
import { closeSync, existsSync, fsyncSync, lstatSync, mkdirSync, openSync, readFileSync, renameSync, rmSync, writeSync } from "node:fs";
import { join } from "node:path";

export const OUTPUT_DIR = "output";
export const INDEX_FILE = "index.json";
export const INDEX_FORMAT = "dyl-film-outputs";
export const MAX_VIDEO_BYTES = 80 * 1024 * 1024;
// base64 is 4/3 of the bytes, plus the small JSON around it
export const MAX_OUTPUT_BODY_BYTES = Math.ceil(MAX_VIDEO_BYTES / 3) * 4 + 64 * 1024;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const KEYS = ["mp4Base64", "sha256", "shotPlanId", "shotPlanRevision", "scriptRevision", "aspectRatio", "durationSeconds", "shotCount", "audio", "captionsBurnedIn"];
const REQUIRED = ["mp4Base64", "shotPlanId", "shotPlanRevision", "aspectRatio", "durationSeconds", "shotCount", "audio", "captionsBurnedIn"];

export class OutputError extends Error {
  constructor(category, status) {
    super(category);
    this.category = category;
    this.status = status;
  }
}

const isObject = (v) => typeof v === "object" && v !== null && !Array.isArray(v);
const posInt = (v) => Number.isInteger(v) && v > 0;

// The request body checked field by field; returns { bytes, fields } or throws OutputError("bad-request").
export function validateOutputRequest(body) {
  const bad = () => new OutputError("bad-request", 400);
  if (!isObject(body) || Object.keys(body).some((k) => !KEYS.includes(k)) || REQUIRED.some((k) => !(k in body))) throw bad();
  const { mp4Base64, sha256, shotPlanId, shotPlanRevision, scriptRevision = null, aspectRatio, durationSeconds, shotCount, audio, captionsBurnedIn } = body;
  if (typeof mp4Base64 !== "string" || !mp4Base64 || !/^[A-Za-z0-9+/]+={0,2}$/.test(mp4Base64) || mp4Base64.length % 4 !== 0) throw bad();
  if (sha256 !== undefined && (typeof sha256 !== "string" || !/^[0-9a-f]{64}$/.test(sha256))) throw bad();
  if (typeof shotPlanId !== "string" || !UUID.test(shotPlanId) || !posInt(shotPlanRevision)) throw bad();
  if (scriptRevision !== null && !posInt(scriptRevision)) throw bad();
  if (aspectRatio !== "16:9" && aspectRatio !== "9:16") throw bad();
  if (typeof durationSeconds !== "number" || !Number.isFinite(durationSeconds) || durationSeconds <= 0 || durationSeconds > 3600) throw bad();
  if (!posInt(shotCount) || shotCount > 1000 || typeof captionsBurnedIn !== "boolean") throw bad();
  if (!isObject(audio) || Object.keys(audio).sort().join(",") !== "channels,hasMusicTrack,hasNarration,hasProceduralSound,sampleRate") throw bad();
  if (typeof audio.hasNarration !== "boolean" || typeof audio.hasMusicTrack !== "boolean" || typeof audio.hasProceduralSound !== "boolean" || audio.sampleRate !== 48000 || audio.channels !== 2) throw bad();
  const bytes = Buffer.from(mp4Base64, "base64");
  if (bytes.length < 12 || bytes.length > MAX_VIDEO_BYTES) throw new OutputError(bytes.length > MAX_VIDEO_BYTES ? "too-large" : "video-invalid", bytes.length > MAX_VIDEO_BYTES ? 413 : 400);
  // an ISO-BMFF file starts with a box whose type is ftyp
  if (bytes.toString("latin1", 4, 8) !== "ftyp") throw new OutputError("video-invalid", 400);
  const digest = createHash("sha256").update(bytes).digest("hex");
  if (sha256 !== undefined && sha256 !== digest) throw new OutputError("checksum-mismatch", 400);
  return { bytes, sha256: digest, fields: { shotPlanId, shotPlanRevision, scriptRevision, aspectRatio, durationSeconds, shotCount, audio: { ...audio }, captionsBurnedIn } };
}

function writeAtomic(path, data) {
  const staging = `${path}.staging-${randomBytes(6).toString("hex")}`;
  try {
    const fd = openSync(staging, "wx", 0o600);
    try {
      writeSync(fd, data);
      fsyncSync(fd);
    } finally {
      closeSync(fd);
    }
    renameSync(staging, path);
  } catch (e) {
    rmSync(staging, { force: true });
    throw e;
  }
}

// `plans` is the shot-plans store (createMaterialsStore) or null; it proves the plan revision a video came from.
export function createOutputStore({ workspace, plans = null, now = () => new Date() }) {
  const dirOf = (filmId) => {
    if (!UUID.test(filmId)) throw new OutputError("film-not-found", 404);
    const film = join(workspace, "films", filmId);
    // a real folder only, as film-project.mjs requires; a symlinked film or output folder is refused
    if (!existsSync(film) || !lstatSync(film).isDirectory()) throw new OutputError("film-not-found", 404);
    const dir = join(film, OUTPUT_DIR);
    if (existsSync(dir) && !lstatSync(dir).isDirectory()) throw new OutputError("outputs-corrupt", 409);
    return dir;
  };
  const readIndex = (dir) => {
    const path = join(dir, INDEX_FILE);
    if (!existsSync(path)) return [];
    try {
      const v = JSON.parse(readFileSync(path, "utf8"));
      if (!isObject(v) || v.format !== INDEX_FORMAT || v.version !== 1 || !Array.isArray(v.outputs)) throw new Error("format");
      return v.outputs;
    } catch {
      throw new OutputError("outputs-corrupt", 409);
    }
  };
  return {
    list(filmId) {
      return [...readIndex(dirOf(filmId))].sort((a, b) => b.outputNumber - a.outputNumber);
    },
    save(filmId, body) {
      const dir = dirOf(filmId);
      const { bytes, sha256, fields } = validateOutputRequest(body);
      if (!plans) throw new OutputError("store-unavailable", 409);
      const summary = plans.summary();
      const plan = summary.state === "ok" ? summary.materials.find((m) => m.id === fields.shotPlanId) : undefined;
      const rev = plan?.revisions.find((r) => r.n === fields.shotPlanRevision && r.available);
      if (!rev) throw new OutputError("plan-unknown", 409);
      // the script is the one the plan was made from, as the plan recorded it; a client may only confirm it
      const script = rev.source.script ?? null;
      if (fields.scriptRevision !== null && fields.scriptRevision !== script?.revision) throw new OutputError("script-mismatch", 409);
      const outputs = readIndex(dir);
      const outputNumber = outputs.reduce((n, o) => Math.max(n, o.outputNumber), 0) + 1;
      const fileName = `video-r${outputNumber}.mp4`;
      const manifest = {
        outputNumber,
        fileName,
        byteLength: bytes.length,
        sha256,
        createdAt: now().toISOString(),
        shotPlan: { materialId: fields.shotPlanId, revision: fields.shotPlanRevision, sha256: rev.sha256 },
        shotPlanRevision: fields.shotPlanRevision,
        script: script ? { materialId: script.materialId, revision: script.revision, sha256: script.sha256 } : null,
        scriptRevision: script?.revision ?? null,
        aspectRatio: fields.aspectRatio,
        durationSeconds: fields.durationSeconds,
        shotCount: fields.shotCount,
        audio: fields.audio,
        captionsBurnedIn: fields.captionsBurnedIn,
      };
      mkdirSync(dir, { recursive: true });
      writeAtomic(join(dir, fileName), bytes);
      writeAtomic(join(dir, `video-r${outputNumber}.json`), `${JSON.stringify(manifest, null, 2)}\n`);
      writeAtomic(join(dir, INDEX_FILE), `${JSON.stringify({ format: INDEX_FORMAT, version: 1, outputs: [...outputs, manifest] }, null, 2)}\n`);
      return manifest;
    },
    // the listed file, checked against its manifest before it is served
    file(filmId, outputNumber) {
      const dir = dirOf(filmId);
      const entry = readIndex(dir).find((o) => o.outputNumber === outputNumber);
      if (!entry) throw new OutputError("output-not-found", 404);
      let bytes;
      try {
        bytes = readFileSync(join(dir, `video-r${outputNumber}.mp4`));
      } catch {
        throw new OutputError("output-unavailable", 409);
      }
      if (bytes.length !== entry.byteLength || createHash("sha256").update(bytes).digest("hex") !== entry.sha256) throw new OutputError("output-unavailable", 409);
      return { bytes, fileName: entry.fileName };
    },
  };
}

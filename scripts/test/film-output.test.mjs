// Tests for scripts/lib/film-output.mjs and its routes in scripts/lib/film-companion.mjs.
import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer, request } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createCompanion } from "../lib/film-companion.mjs";
import { createFilm, initWorkspace } from "../lib/film-project.mjs";
import { createOutputStore, validateOutputRequest } from "../lib/film-output.mjs";

const uuid = (d) => `${d.repeat(8)}-${d.repeat(4)}-4${d.repeat(3)}-8${d.repeat(3)}-${d.repeat(12)}`;
const ORIGIN = "http://127.0.0.1:3293";
const PLAN = uuid("1");
const SCRIPT = uuid("2");
// a fake shot-plans store: PLAN r1 made from SCRIPT r3, r2 unavailable on disk
const plans = {
  summary: () => ({
    state: "ok",
    materials: [{ id: PLAN, revisions: [
      { n: 1, sha256: "c".repeat(64), available: true, source: { script: { materialId: SCRIPT, revision: 3, sha256: "d".repeat(64), operationId: "x" } } },
      { n: 2, sha256: "e".repeat(64), available: false, source: {} },
    ] }],
  }),
};
// synthetic bytes shaped like an MP4: a 'ftyp' box, then filler
const mp4 = (size = 64) => {
  const b = Buffer.alloc(size, 7);
  b.writeUInt32BE(24, 0);
  b.write("ftypisom", 4, "latin1");
  return b;
};
const body = (over = {}) => ({
  mp4Base64: mp4().toString("base64"),
  shotPlanId: PLAN,
  shotPlanRevision: 1,
  scriptRevision: 3,
  aspectRatio: "16:9",
  durationSeconds: 12.5,
  shotCount: 3,
  audio: { hasNarration: true, hasMusicTrack: false, hasProceduralSound: true, sampleRate: 48000, channels: 2 },
  captionsBurnedIn: true,
  ...over,
});

function setup() {
  const dir = mkdtempSync(join(tmpdir(), "film-output-"));
  const ws = join(dir, "ws");
  initWorkspace(ws);
  const film = createFilm(ws, { title: "Synthetic film", brief: Buffer.from("A synthetic brief.") }).id;
  return { dir, ws, film, done: () => rmSync(dir, { recursive: true, force: true }) };
}

test("validateOutputRequest checks the MP4 header, checksum and every field", () => {
  const ok = validateOutputRequest(body());
  assert.equal(ok.sha256, createHash("sha256").update(mp4()).digest("hex"));
  assert.equal(validateOutputRequest(body({ sha256: ok.sha256 })).sha256, ok.sha256);
  const category = (b) => {
    try {
      validateOutputRequest(b);
      return "ok";
    } catch (e) {
      return e.category;
    }
  };
  assert.equal(category(body({ sha256: "0".repeat(64) })), "checksum-mismatch");
  const notMp4 = Buffer.alloc(64, 1);
  assert.equal(category(body({ mp4Base64: notMp4.toString("base64") })), "video-invalid");
  assert.equal(category(body({ mp4Base64: "" })), "bad-request");
  assert.equal(category(body({ mp4Base64: "not base64!" })), "bad-request");
  assert.equal(category(body({ aspectRatio: "1:1" })), "bad-request");
  assert.equal(category(body({ durationSeconds: 0 })), "bad-request");
  assert.equal(category(body({ shotCount: 1.5 })), "bad-request");
  assert.equal(category(body({ audio: { ...body().audio, sampleRate: 44100 } })), "bad-request");
  assert.equal(category(body({ extra: 1 })), "bad-request");
  assert.equal(category(body({ shotPlanRevision: undefined })), "bad-request");
  const { scriptRevision: _s, ...noScript } = body();
  assert.equal(category(noScript), "ok");
});

test("the store saves the MP4 and its manifest, lists newest first and serves a checked file", () => {
  const t = setup();
  try {
    const store = createOutputStore({ workspace: t.ws, plans, now: () => new Date("2026-11-07T10:00:00Z") });
    assert.deepEqual(store.list(t.film), []);
    const first = store.save(t.film, body());
    const second = store.save(t.film, body({ aspectRatio: "9:16", scriptRevision: null }));
    assert.equal(first.outputNumber, 1);
    assert.equal(second.outputNumber, 2);
    assert.deepEqual(first.script, { materialId: SCRIPT, revision: 3, sha256: "d".repeat(64) });
    assert.equal(second.scriptRevision, 3); // recorded from the plan, not the client
    const out = join(t.ws, "films", t.film, "output");
    assert.deepEqual(readdirSync(out).sort(), ["index.json", "video-r1.json", "video-r1.mp4", "video-r2.json", "video-r2.mp4"]);
    assert.deepEqual(JSON.parse(readFileSync(join(out, "video-r1.json"), "utf8")), first);
    assert.deepEqual(readFileSync(join(out, "video-r1.mp4")), mp4());
    assert.deepEqual(store.list(t.film).map((o) => o.outputNumber), [2, 1]);
    assert.deepEqual(store.file(t.film, 1).bytes, mp4());
    // provenance is required
    assert.throws(() => store.save(t.film, body({ shotPlanRevision: 2 })), (e) => e.category === "plan-unknown");
    assert.throws(() => store.save(t.film, body({ shotPlanId: SCRIPT })), (e) => e.category === "plan-unknown");
    assert.throws(() => store.save(t.film, body({ scriptRevision: 4 })), (e) => e.category === "script-mismatch");
    assert.throws(() => store.save(uuid("3"), body()), (e) => e.category === "film-not-found");
    assert.throws(() => createOutputStore({ workspace: t.ws }).save(t.film, body()), (e) => e.category === "store-unavailable");
    // a changed file is not served
    writeFileSync(join(out, "video-r1.mp4"), mp4(65));
    assert.throws(() => store.file(t.film, 1), (e) => e.category === "output-unavailable");
    assert.throws(() => store.file(t.film, 9), (e) => e.category === "output-not-found");
    // a damaged index is refused and nothing is written over it
    writeFileSync(join(out, "index.json"), "{");
    assert.throws(() => store.save(t.film, body()), (e) => e.category === "outputs-corrupt");
    assert.equal(readFileSync(join(out, "index.json"), "utf8"), "{");
    assert.ok(!existsSync(join(out, "video-r3.mp4")));
    assert.ok(!readdirSync(out).some((f) => f.includes("staging")));
  } finally {
    t.done();
  }
});

function freePort() {
  return new Promise((resolve) => {
    const s = createServer().listen(0, "127.0.0.1", () => {
      const { port } = s.address();
      s.close(() => resolve(port));
    });
  });
}
function call(port, { method = "GET", path, code, body: b, type = "application/json" }) {
  return new Promise((resolve, reject) => {
    const headers = { host: `127.0.0.1:${port}`, origin: ORIGIN, ...(code ? { authorization: `Bearer ${code}` } : {}), ...(b !== undefined ? { "content-type": type } : {}) };
    const req = request({ host: "127.0.0.1", port, method, path, headers }, (res) => {
      const chunks = [];
      res.on("data", (c) => chunks.push(c));
      res.on("end", () => {
        const raw = Buffer.concat(chunks);
        resolve({ status: res.statusCode, headers: res.headers, raw, json: res.headers["content-type"] === "application/json" ? JSON.parse(raw.toString("utf8")) : undefined });
      });
    });
    req.on("error", reject);
    req.end(b);
  });
}

test("output routes: auth, list, save over the normal body limit, and the file", async () => {
  const t = setup();
  const port = await freePort();
  const { server, code } = createCompanion({ workspace: t.ws, port, origins: [ORIGIN], plans });
  await new Promise((r) => server.listen(port, "127.0.0.1", r));
  try {
    const base = `/v1/films/${t.film}/outputs`;
    assert.equal((await call(port, { path: base })).status, 401);
    assert.deepEqual((await call(port, { path: base, code })).json.outputs, []);
    // larger than the 256 KiB JSON limit of the other routes
    const big = mp4(400 * 1024);
    const saved = await call(port, { method: "POST", path: base, code, body: JSON.stringify(body({ mp4Base64: big.toString("base64") })) });
    assert.equal(saved.status, 201, saved.raw.toString());
    assert.equal(saved.json.output.byteLength, big.length);
    assert.equal(saved.json.output.sha256, createHash("sha256").update(big).digest("hex"));
    const listed = await call(port, { path: base, code });
    assert.deepEqual(listed.json.outputs.map((o) => o.fileName), ["video-r1.mp4"]);
    const file = await call(port, { path: `${base}/1/file`, code });
    assert.equal(file.status, 200);
    assert.equal(file.headers["content-type"], "video/mp4");
    assert.equal(file.headers["content-disposition"], 'attachment; filename="video-r1.mp4"');
    assert.equal(file.headers["access-control-allow-origin"], ORIGIN);
    assert.deepEqual(file.raw, big);
    // refusals
    assert.equal((await call(port, { method: "POST", path: base, code, body: JSON.stringify(body({ mp4Base64: Buffer.alloc(32).toString("base64") })) })).json.error, "video-invalid");
    assert.equal((await call(port, { method: "POST", path: base, code, body: JSON.stringify(body({ shotPlanRevision: 7 })) })).json.error, "plan-unknown");
    assert.equal((await call(port, { method: "POST", path: base, code, body: "[]" })).status, 400);
    assert.equal((await call(port, { method: "POST", path: base, code, body: "x", type: "text/plain" })).status, 415);
    assert.equal((await call(port, { method: "POST", path: `${base}/1/file`, code, body: "{}" })).status, 405);
    assert.equal((await call(port, { path: `${base}/2/file`, code })).json.error, "output-not-found");
    assert.equal((await call(port, { path: `/v1/films/${uuid("3")}/outputs`, code })).json.error, "film-not-found");
  } finally {
    await new Promise((r) => server.close(r));
    t.done();
  }
});

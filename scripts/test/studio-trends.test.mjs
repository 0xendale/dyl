import { test } from "node:test";
import assert from "node:assert/strict";
import { createTrends } from "../lib/studio-trends.mjs";

const wiki = (articles) => Response.json({ items: [{ articles: articles.map((article) => ({ article })) }] });
const iso = Date.parse("2026-12-04T02:00:00Z");

test("Wikipedia falls back one UTC day, cleans titles, flags sensitive terms and shares a three-hour cache", async () => {
  const calls = [];
  let time = iso;
  const load = createTrends({ now: () => time, fetch: async (url, init) => {
    calls.push(url);
    assert.equal(init.headers["user-agent"], "DrawYourLifeStudio/1.0");
    assert.equal(init.credentials, "omit");
    assert.equal(init.redirect, "error");
    assert.ok(init.signal instanceof AbortSignal);
    return calls.length === 1 ? new Response(null, { status: 404 })
      : wiki(["Main_Page", "Special:Search", "-", "Paper_kites", "2026_election", "A_\u202e<_tag>", "x".repeat(250)]);
  } });
  assert.deepEqual(calls, []);
  const [a, b] = await Promise.all([load("wikipedia", "en"), load("wikipedia", "en")]);
  assert.deepEqual(a, b);
  assert.deepEqual(a, { source: "wikipedia", scope: "en", day: "2026-12-02", items: [
    { title: "Paper kites", id: "Paper_kites", sensitive: false },
    { title: "2026 election", id: "2026_election", sensitive: true },
    { title: "A  < tag>", id: "A_\u202e<_tag>", sensitive: false },
  ] });
  assert.deepEqual(calls, ["03", "02"].map((day) => `https://wikimedia.org/api/rest_v1/metrics/pageviews/top/en.wikipedia/all-access/2026/12/${day}`));
  time += 3 * 60 * 60 * 1000;
  assert.equal((await load("wikipedia", "en")).day, "2026-12-03");
  assert.equal(calls.length, 3);
  await assert.rejects(load("wikipedia", "en.example.com"), { category: "bad-request" });
  await assert.rejects(load("constructor", "en"), { category: "bad-request" });
  assert.equal(calls.length, 3);
});

test("YouTube is opt-in and sends the key to its API header only", async () => {
  let called = 0;
  const fetch = async (url, init) => {
    called++;
    const parsed = new URL(url);
    assert.equal(parsed.origin + parsed.pathname, "https://www.googleapis.com/youtube/v3/videos");
    assert.equal(parsed.searchParams.get("regionCode"), "VN");
    assert.equal(parsed.searchParams.get("chart"), "mostPopular");
    assert.equal(parsed.searchParams.has("key"), false);
    assert.equal(init.headers["x-goog-api-key"], "fake-test-key");
    return Response.json({ items: [
      { id: "abc123def45", snippet: { title: "A current story", categoryId: "25" } },
      { id: "bad id", snippet: { title: "Skip" } },
      { id: "abc123def44", snippet: {} },
    ] });
  };
  await assert.rejects(createTrends({ fetch })("youtube", "VN"), { category: "trends-key-required" });
  assert.equal(called, 0);
  assert.deepEqual(await createTrends({ fetch, youtubeKey: "fake-test-key" })("youtube", "VN"), {
    source: "youtube", scope: "VN", day: null, items: [{ id: "abc123def45", title: "A current story", sensitive: true }],
  });
  assert.equal(called, 1);
});

test("invalid source responses become a bounded, generic error", async () => {
  const huge = createTrends({ fetch: async () => new Response("a".repeat(512 * 1024 + 1)) });
  const rejected = createTrends({ fetch: async () => { throw new Error("upstream details"); } });
  await assert.rejects(huge("wikipedia", "vi"), { message: "trends-unavailable", status: 502 });
  await assert.rejects(rejected("wikipedia", "vi"), { message: "trends-unavailable", status: 502 });
});

test("rate-limited source respects Retry-After on repeated clicks", async () => {
  let time = iso, calls = 0;
  const load = createTrends({ now: () => time, fetch: async () => ++calls === 1
    ? new Response(null, { status: 429, headers: { "retry-after": "60" } })
    : wiki(["Paper_kites"]) });
  await assert.rejects(load("wikipedia", "en"), { category: "trends-unavailable" });
  time += 59_000;
  await assert.rejects(load("wikipedia", "en"), { category: "trends-unavailable" });
  assert.equal(calls, 1);
  time += 1000;
  assert.equal((await load("wikipedia", "en")).items[0].title, "Paper kites");
  assert.equal(calls, 2);
});

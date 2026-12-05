// On-demand public data only. These routes have no access to the workspace or to job runners.
const TTL_MS = 3 * 60 * 60 * 1000;
const TIMEOUT_MS = 5000;
const MAX_BYTES = 512 * 1024;
const MAX_ITEMS = 8;
const USER_AGENT = "DrawYourLifeStudio/1.0";
const OPTIONS = { wikipedia: ["en", "vi"], youtube: ["US", "VN"] };
const SENSITIVE = /\b(elections?|presidents?|parliament|protests?|wars?|deaths?|died|shootings?|attacks?|earthquakes?|disasters?|obituary)\b|bầu cử|tổng thống|quốc hội|chiến tranh|qua đời|động đất|thiên tai/iu;

export class TrendsError extends Error {
  constructor(category, status, retryAt = null) {
    super(category);
    this.category = category;
    this.status = status;
    this.retryAt = retryAt;
  }
}

function usableTitle(value) {
  if (typeof value !== "string" || !value.isWellFormed()) return "";
  const clean = value.replace(/[\p{Cc}\p{Bidi_Control}]/gu, " ").trim();
  return clean.length <= 200 ? clean : "";
}

async function fetchJson(fetch, url, signal, now, extraHeaders = {}) {
  const res = await fetch(url, {
    headers: { "user-agent": USER_AGENT, accept: "application/json", ...extraHeaders },
    redirect: "error", credentials: "omit", signal,
  });
  if (!res.ok) {
    await res.body?.cancel();
    if (res.status === 429 || res.status === 503) {
      const retry = res.headers.get("retry-after") ?? "";
      const time = now();
      const retryAt = /^\d{1,9}$/.test(retry) ? time + Number(retry) * 1000 : Date.parse(retry);
      throw new TrendsError("trends-unavailable", 502, Math.max(time + 5000, retryAt || 0));
    }
    return { status: res.status, json: null };
  }
  const chunks = [];
  let size = 0;
  for await (const chunk of res.body) {
    size += chunk.length;
    if (size > MAX_BYTES) throw new Error("Source response too large");
    chunks.push(chunk);
  }
  return { status: res.status, json: JSON.parse(Buffer.concat(chunks, size).toString("utf8")) };
}

export function createTrends({ fetch = globalThis.fetch, now = Date.now, youtubeKey } = {}) {
  const cache = new Map();
  async function load(source, scope, timestamp) {
    const signal = AbortSignal.timeout(TIMEOUT_MS);
    if (source === "wikipedia") {
      // Yesterday's UTC totals can still be processing. Try the previous day only on a missing snapshot.
      for (const offset of [1, 2]) {
        const date = new Date(timestamp);
        date.setUTCDate(date.getUTCDate() - offset);
        const day = date.toISOString().slice(0, 10);
        const { status, json } = await fetchJson(fetch, `https://wikimedia.org/api/rest_v1/metrics/pageviews/top/${scope}.wikipedia/all-access/${day.replaceAll("-", "/")}`, signal, now);
        if (status === 404) continue;
        const articles = json?.items?.[0]?.articles;
        if (!Array.isArray(articles)) break;
        const items = [];
        for (const article of articles) {
          const name = article?.article;
          if (typeof name !== "string" || name === "-" || name === "Main_Page" || name === "Trang_Chính" || name.includes(":")) continue;
          const title = usableTitle(name.replaceAll("_", " "));
          if (!title) continue;
          items.push({ title, id: name, sensitive: SENSITIVE.test(title) });
          if (items.length === MAX_ITEMS) break;
        }
        return { source, scope, day, items };
      }
    } else {
      const query = new URLSearchParams({ chart: "mostPopular", part: "snippet", regionCode: scope, maxResults: "8", fields: "items(id,snippet(title,categoryId))" });
      const { json } = await fetchJson(fetch, `https://www.googleapis.com/youtube/v3/videos?${query}`, signal, now, { "x-goog-api-key": youtubeKey });
      if (Array.isArray(json?.items)) {
        const items = json.items.slice(0, MAX_ITEMS).flatMap((item) => {
          const title = usableTitle(item?.snippet?.title);
          if (!title || typeof item?.id !== "string" || !/^[\w-]{11}$/.test(item.id)) return [];
          return [{ title, id: item.id, sensitive: item.snippet.categoryId === "25" || SENSITIVE.test(title) }];
        });
        return { source, scope, day: null, items };
      }
    }
    throw new TrendsError("trends-unavailable", 502);
  }

  return async (source, scope) => {
    if (!Object.hasOwn(OPTIONS, source) || !OPTIONS[source].includes(scope)) throw new TrendsError("bad-request", 400);
    if (source === "youtube" && !youtubeKey) throw new TrendsError("trends-key-required", 503);
    const key = `${source}:${scope}`, timestamp = now();
    const cached = cache.get(key);
    if (cached && timestamp < cached.expires) return cached.result;
    const result = load(source, scope, timestamp).catch((error) => {
      if (cache.get(key)?.result === result) {
        if (error instanceof TrendsError && error.retryAt) cache.set(key, { expires: error.retryAt, result });
        else cache.delete(key);
      }
      throw new TrendsError("trends-unavailable", 502);
    });
    cache.set(key, { expires: timestamp + TTL_MS, result });
    return result;
  };
}

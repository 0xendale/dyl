// Exercise the offline quickstart through the launcher and the first page request.
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";

async function firstResponse(url, headers) {
  const signal = AbortSignal.timeout(25_000);
  for (;;) {
    try {
      return await fetch(url, { headers, signal });
    } catch (error) {
      if (error.cause?.code !== "ECONNREFUSED") throw error;
      await delay(100, undefined, { signal });
    }
  }
}

test("offline Studio serves the film workspace from a fresh start", { timeout: 60_000 }, async () => {
  const reservations = [createServer(), createServer()];
  await Promise.all(reservations.map((server) => once(server.listen(0, "127.0.0.1"), "listening")));
  const [webPort, companionPort] = reservations.map((server) => server.address().port);
  await Promise.all(reservations.map((server) => new Promise((resolve) => server.close(resolve))));

  const directory = mkdtempSync(join(tmpdir(), "dyl-studio-smoke-"));
  const child = spawn("pnpm", ["studio", "--offline", join(directory, "films")], {
    env: {
      ...process.env,
      DYL_STUDIO_WEB_PORT: String(webPort),
      DYL_STUDIO_COMPANION_PORT: String(companionPort),
      DYL_YOUTUBE_API_KEY: "",
      NEXT_TELEMETRY_DISABLED: "1",
    },
    stdio: "ignore", // The companion prints a temporary connection code.
  });
  const exited = once(child, "exit");
  try {
    const origin = `http://127.0.0.1:${webPort}`;
    const identity = await firstResponse(`http://127.0.0.1:${companionPort}/v1/film-companion`, { Origin: origin });
    assert.equal(identity.status, 200, "offline companion identity should respond");
    const companion = await identity.json();
    assert.equal(companion.chat, false);
    assert.equal(companion.execution, false);
    assert.deepEqual(companion.jobs, []);

    const page = await firstResponse(`${origin}/?companionPort=${companionPort}`);
    assert.equal(page.status, 200, "the first Studio page should render");
    const title = /<title>([^<]*)<\/title>/.exec(await page.text())?.[1];
    assert.equal(title, "Draw Your Life — Film studio");
  } finally {
    child.kill("SIGTERM");
    await exited;
    rmSync(directory, { recursive: true, force: true });
  }
});

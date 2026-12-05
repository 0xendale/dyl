import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { serveVoice, speaker, VOICE_QUEUE } from "../dyl-voice.mjs";

test("the voice queue: say speaks only into existing folders inside the job, the text never as an option", async () => {
  const root = mkdtempSync(join(tmpdir(), "dyl-voice-"));
  try {
    const q = join(root, VOICE_QUEUE), calls = [];
    mkdirSync(q);
    mkdirSync(join(root, "voice"));
    // a fake say: writes a file where -o points and remembers its arguments and stdin
    const spawn = (cmd, args) => {
      const child = { stdin: { end: (text) => calls.push({ cmd, args, text }) }, on(event, f) { if (event === "close") setImmediate(() => { writeFileSync(args[args.indexOf("-o") + 1], "RIFF"); f(0); }); } };
      return child;
    };
    const say = speaker(root, spawn);
    assert.deepEqual(await say(["Samantha", "voice/s01.wav", "-v Evil hello"]), { code: 0, output: "wrote voice/s01.wav" });
    assert.equal(readFileSync(join(root, "voice", "s01.wav"), "utf8"), "RIFF");
    assert.equal(calls[0].cmd, "/usr/bin/say");
    assert.equal(calls[0].text, "-v Evil hello");
    assert.ok(!calls[0].args.includes("-v Evil hello"));
    for (const bad of [["-x", "voice/a.wav", "hi"], ["Samantha", "../a.wav", "hi"], ["Samantha", "/tmp/a.wav", "hi"], ["Samantha", "voice/A.wav", "hi"], ["Samantha", "voice/a.wav", ""], ["Samantha", "voice/a.wav", "x".repeat(1001)], ["Samantha", "nofolder/a.wav", "hi"]]) {
      assert.equal((await say(bad)).code, 2, bad.join(" "));
    }
    // a folder that links outside the job is refused
    symlinkSync(tmpdir(), join(root, "out"));
    assert.equal((await say(["Samantha", "out/a.wav", "hi"])).code, 2);
    assert.equal(calls.length, 1);
    // through the queue, under its own label
    const logs = [], live = serveVoice({ dir: root, log: (l) => logs.push(l), run: say });
    writeFileSync(join(q, "aaaaaaaa.request.json"), JSON.stringify({ args: ["Samantha", "voice/s02.wav", "hello"] }));
    await live.tick();
    assert.equal(JSON.parse(readFileSync(join(q, "aaaaaaaa.result.json"), "utf8")).code, 0);
    assert.match(logs[0], /^Voice: /);
    live.stop();
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

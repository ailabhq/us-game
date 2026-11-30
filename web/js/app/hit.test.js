import { test } from "node:test";
import assert from "node:assert/strict";
import { createCameraEvents } from "./hit.js";

// A camera, its "camera" events with the mocked time each was sent at, and `advance(ms)` to run the timers a ms at a time.
function setup(t) {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  let at = 0;
  const cam = { x: 0, y: 0, scale: 1, moving: true };
  const sent = [];
  const events = { emit: (name, e) => sent.push({ name, at, ...e }) };
  const emitCamera = createCameraEvents({ cam, w: { grid: { R: 10 } }, events });
  const advance = (ms) => {
    for (let i = 0; i < ms; i++) {
      at += 1;
      t.mock.timers.tick(1);
    }
  };
  return { cam, sent, emitCamera, advance };
}

test("while the camera moves, at most one camera event goes out per 100 ms, and the last one has the settled view", (t) => {
  const { cam, sent, emitCamera, advance } = setup(t);
  for (let i = 0; i < 30; i++) {
    cam.x = i;
    emitCamera();
    advance(16);
  }
  cam.x = 30;
  cam.moving = false;
  emitCamera();
  advance(1000);
  assert.ok(sent.length >= 5, `a moving camera keeps reporting (${sent.length} events)`);
  for (let i = 1; i < sent.length; i++) assert.ok(sent[i].at - sent[i - 1].at >= 100, `events ${i - 1} and ${i} are ${sent[i].at - sent[i - 1].at} ms apart`);
  assert.deepEqual(sent.at(-1), { name: "camera", at: 480 + 120, x: 30, y: 0, scale: 1, Rpx: 10, moving: false });
});

test("a move after a quiet 100 ms is sent at once", (t) => {
  const { cam, sent, emitCamera, advance } = setup(t);
  emitCamera();
  assert.equal(sent.length, 1, "the first move is sent at once");
  advance(150);
  cam.x = 5;
  emitCamera();
  assert.equal(sent.length, 2, "the camera was quiet for 150 ms, so this move is not held back");
  assert.equal(sent[1].x, 5);
});

test("a move inside the 100 ms is held back and sent when the 100 ms end", (t) => {
  const { cam, sent, emitCamera, advance } = setup(t);
  emitCamera();
  advance(40);
  cam.x = 7;
  emitCamera();
  advance(59);
  assert.equal(sent.length, 1);
  advance(1);
  assert.equal(sent.length, 2);
  assert.deepEqual([sent[1].at, sent[1].x], [100, 7]);
});

test("a move after the camera settled replaces the settled event", (t) => {
  const { cam, sent, emitCamera, advance } = setup(t);
  cam.moving = false;
  emitCamera();
  advance(110);
  cam.moving = true;
  cam.x = 3;
  emitCamera();
  advance(500);
  assert.deepEqual(sent.map((e) => [e.at, e.moving]), [[0, false], [110, true]], "no settled event while the camera moves again");
});

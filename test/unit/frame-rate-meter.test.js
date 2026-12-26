const { describe, beforeEach, it } = require("node:test");
const assert = require("node:assert/strict");
const { FrameRateMeter } = require("../../lib/frame-rate-meter");

describe("Graviss frame-rate meter", () => {
  let timers;
  let nextTimerId;

  beforeEach(() => {
    timers = new Map();
    nextTimerId = 1;
  });

  it("reports smoothed active FPS and returns to idle without a render loop", () => {
    const updates = [];
    const meter = new FrameRateMeter((fps) => updates.push(fps), {
      idleMs: 500,
      reportIntervalMs: 250,
      setTimer: (callback) => {
        const id = nextTimerId++;
        timers.set(id, callback);
        return id;
      },
      clearTimer: (id) => timers.delete(id),
    });

    meter.record(1000);
    assert.deepEqual(updates, []);
    meter.record(1016);
    assert.deepEqual(updates, [63]);
    meter.record(1032);
    assert.deepEqual(updates, [63]);
    meter.record(1288);
    assert.equal(updates.length, 2);
    assert.ok(updates[1] > 1);
    assert.ok(updates[1] < 63);

    [...timers.values()].at(-1)();
    assert.equal(updates.at(-1), null);
    meter.dispose();
  });

  it("cancels its pending idle timer when disposed", () => {
    const meter = new FrameRateMeter(() => {}, {
      setTimer: (callback) => {
        const id = nextTimerId++;
        timers.set(id, callback);
        return id;
      },
      clearTimer: (id) => timers.delete(id),
    });

    meter.record(1000);
    assert.equal(timers.size, 1);
    meter.dispose();
    assert.equal(timers.size, 0);
  });

  it("invokes browser timers without changing their receiver", () => {
    const meter = new FrameRateMeter(() => {});
    assert.doesNotThrow(() => meter.record(1000));
    meter.dispose();
  });

  it("starts a fresh measurement after a viewport was hidden", () => {
    const changes = [];
    const meter = new FrameRateMeter((fps) => changes.push(fps));
    meter.record(0);
    meter.record(16);
    assert.deepEqual(changes, [63]);
    meter.reset();
    assert.deepEqual(changes, [63, null]);
    assert.equal(meter.idleTimer, null);
    meter.record(10000);
    meter.record(10016);
    assert.deepEqual(changes, [63, null, 63]);
    meter.dispose();
  });
});

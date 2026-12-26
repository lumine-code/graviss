const { describe, afterEach, it } = require("node:test");
const assert = require("node:assert/strict");
const { isDeepStrictEqual } = require("node:util");
const { ViewportVisibility } = require("../../lib/viewport-visibility");

function createFixture(t, { connected = true, width = 800, height = 500, hidden = false } = {}) {
  const listeners = new Map();
  let documentHidden = hidden;
  const ownerDocument = {
    get hidden() {
      return documentHidden;
    },
    addEventListener: t.mock.fn((name, callback) => {
      listeners.set(name, callback);
    }),
    removeEventListener: t.mock.fn((name, callback) => {
      if (listeners.get(name) === callback) listeners.delete(name);
    }),
  };
  const host = { isConnected: connected, clientWidth: width, clientHeight: height, ownerDocument };
  let intersectionCallback;
  let resizeCallback;
  const intersectionObserver = { observe: t.mock.fn(), disconnect: t.mock.fn() };
  const resizeObserver = { observe: t.mock.fn(), disconnect: t.mock.fn() };
  const onDidChange = t.mock.fn();
  const onResize = t.mock.fn();
  const monitor = new ViewportVisibility(host, {
    onDidChange,
    onResize,
    document: ownerDocument,
    observerFactories: {
      intersection: (callback) => {
        intersectionCallback = callback;
        return intersectionObserver;
      },
      resize: (callback) => {
        resizeCallback = callback;
        return resizeObserver;
      },
    },
  });
  return {
    host,
    ownerDocument,
    monitor,
    intersectionObserver,
    resizeObserver,
    onDidChange,
    onResize,
    intersect: (isIntersecting, target = host) =>
      intersectionCallback([{ target, isIntersecting }]),
    resize: () => resizeCallback([]),
    setDocumentHidden(value) {
      documentHidden = value;
      listeners.get("visibilitychange")?.();
    },
    listeners,
  };
}

describe("Graviss viewport visibility", () => {
  let fixture;

  afterEach(() => fixture?.monitor.dispose());

  it("starts from connection, positive dimensions and document visibility", (t) => {
    for (const [options, expected] of [
      [{}, true],
      [{ connected: false }, false],
      [{ width: 0 }, false],
      [{ height: 0 }, false],
      [{ hidden: true }, false],
    ]) {
      const current = createFixture(t, options);
      assert.equal(current.monitor.visible, expected);
      assert.equal(current.onDidChange.mock.callCount(), 0);
      assert.equal(current.onResize.mock.callCount(), 0);
      assert.ok(
        current.intersectionObserver.observe.mock.calls.some((call) =>
          isDeepStrictEqual(call.arguments, [current.host]),
        ),
      );
      assert.ok(
        current.resizeObserver.observe.mock.calls.some((call) =>
          isDeepStrictEqual(call.arguments, [current.host]),
        ),
      );
      current.monitor.dispose();
    }
  });

  it("reports intersection transitions once and ignores another target", (t) => {
    fixture = createFixture(t);
    fixture.intersect(false, {});
    assert.equal(fixture.monitor.visible, true);
    fixture.intersect(false);
    fixture.intersect(false);
    assert.equal(fixture.monitor.visible, false);
    fixture.intersect(true);
    fixture.intersect(true);
    assert.equal(fixture.monitor.visible, true);
    assert.deepEqual(
      fixture.onDidChange.mock.calls.map((call) => call.arguments),
      [[false], [true]],
    );
  });

  it("gates intersections on document visibility and resumes when the document returns", (t) => {
    fixture = createFixture(t);
    fixture.setDocumentHidden(true);
    fixture.intersect(true);
    assert.equal(fixture.monitor.visible, false);
    fixture.setDocumentHidden(false);
    assert.equal(fixture.monitor.visible, true);
    fixture.intersect(false);
    fixture.setDocumentHidden(true);
    fixture.setDocumentHidden(false);
    assert.equal(fixture.monitor.visible, false);
    assert.deepEqual(
      fixture.onDidChange.mock.calls.map((call) => call.arguments),
      [[false], [true], [false]],
    );
  });

  it("suspends a zero-sized viewport and resumes after a resize recovery", (t) => {
    fixture = createFixture(t);
    fixture.host.clientWidth = 0;
    fixture.resize();
    assert.equal(fixture.monitor.visible, false);
    fixture.host.clientWidth = 640;
    fixture.host.clientHeight = 480;
    fixture.resize();
    fixture.resize();
    assert.equal(fixture.monitor.visible, true);
    assert.deepEqual(
      fixture.onDidChange.mock.calls.map((call) => call.arguments),
      [[false], [true]],
    );
    assert.deepEqual(
      fixture.onResize.mock.calls.map((call) => call.arguments),
      [
        [0, 500],
        [640, 480],
      ],
    );
  });

  it("does not mistake an off-screen resize for an intersection recovery", (t) => {
    fixture = createFixture(t);
    fixture.intersect(false);
    fixture.host.clientWidth = 900;
    fixture.resize();
    assert.equal(fixture.monitor.visible, false);
    assert.ok(
      fixture.onResize.mock.calls.some((call) => isDeepStrictEqual(call.arguments, [900, 500])),
    );
    fixture.intersect(true);
    assert.equal(fixture.monitor.visible, true);
  });

  it("refreshes removed and reattached hosts synchronously without an observer notification", (t) => {
    fixture = createFixture(t);
    fixture.host.isConnected = false;
    assert.equal(fixture.monitor.refresh(), false);
    fixture.host.isConnected = true;
    assert.equal(fixture.monitor.refresh(), true);
    fixture.host.clientHeight = 0;
    assert.equal(fixture.monitor.refresh(), false);
    fixture.host.clientHeight = 300;
    assert.equal(fixture.monitor.refresh(), true);
    assert.deepEqual(
      fixture.onDidChange.mock.calls.map((call) => call.arguments),
      [[false], [true], [false], [true]],
    );
    assert.equal(fixture.onResize.mock.callCount(), 0);
  });

  it("keeps a disconnected host hidden despite intersection and resize notifications", (t) => {
    fixture = createFixture(t, { connected: false });
    fixture.intersect(true);
    fixture.resize();
    assert.equal(fixture.monitor.visible, false);
    assert.equal(fixture.onDidChange.mock.callCount(), 0);
  });

  it("still reports a resize after refresh already measured the new dimensions", (t) => {
    fixture = createFixture(t);
    fixture.host.clientWidth = 640;
    fixture.host.clientHeight = 480;
    assert.equal(fixture.monitor.refresh(), true);
    assert.equal(fixture.onResize.mock.callCount(), 0);
    fixture.resize();
    fixture.resize();
    assert.deepEqual(
      fixture.onResize.mock.calls.map((call) => call.arguments),
      [[640, 480]],
    );
  });

  it("works without observers and uses the host's owner document by default", (t) => {
    const ownerDocument = {
      hidden: false,
      addEventListener: t.mock.fn(),
      removeEventListener: t.mock.fn(),
    };
    const host = { isConnected: true, clientWidth: 10, clientHeight: 20, ownerDocument };
    const monitor = new ViewportVisibility(host, {
      observerFactories: { intersection: () => null, resize: () => null },
    });
    assert.equal(monitor.visible, true);
    const listener = ownerDocument.addEventListener.mock.calls.at(-1).arguments;
    assert.equal(listener[0], "visibilitychange");
    assert.equal(typeof listener[1], "function");
    host.clientWidth = 0;
    assert.equal(monitor.refresh(), false);
    assert.doesNotThrow(() => monitor.dispose());
  });

  it("disconnects once and ignores late observer or document callbacks after disposal", (t) => {
    fixture = createFixture(t);
    const visibilityChange = fixture.listeners.get("visibilitychange");
    fixture.monitor.dispose();
    fixture.monitor.dispose();
    fixture.intersect(false);
    fixture.host.clientWidth = 200;
    fixture.resize();
    visibilityChange();
    assert.equal(fixture.monitor.refresh(), false);
    assert.equal(fixture.monitor.visible, false);
    assert.equal(fixture.onDidChange.mock.callCount(), 0);
    assert.equal(fixture.onResize.mock.callCount(), 0);
    assert.equal(fixture.intersectionObserver.disconnect.mock.callCount(), 1);
    assert.equal(fixture.resizeObserver.disconnect.mock.callCount(), 1);
    assert.ok(
      fixture.ownerDocument.removeEventListener.mock.calls.some((call) =>
        isDeepStrictEqual(call.arguments, ["visibilitychange", visibilityChange]),
      ),
    );
  });

  it("does not issue a resize after a visibility callback disposes the monitor", (t) => {
    fixture = createFixture(t);
    fixture.onDidChange.mock.mockImplementation(() => fixture.monitor.dispose());
    fixture.host.clientWidth = 0;
    fixture.resize();
    assert.deepEqual(
      fixture.onDidChange.mock.calls.map((call) => call.arguments),
      [[false]],
    );
    assert.equal(fixture.onResize.mock.callCount(), 0);
  });
});

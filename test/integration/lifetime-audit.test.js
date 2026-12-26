const { describe, beforeEach, afterEach, it } = require("node:test");
const assert = require("node:assert/strict");
const { isDeepStrictEqual } = require("node:util");
describe("Graviss concrete source lifetimes", () => {
  let main, viewers, model, TestSession, pointerListeners;
  beforeEach(async (t) => {
    for (const method of ["openPath", "openExternal", "openApplication", "showItemInFolder"])
      t.mock.method(lumine.shell, method, async () => {});
    t.mock.method(lumine.application, "openWindow", async () => {});
    globalThis.attachToDOM(lumine.workspace.getElement());
    const pack = await lumine.packages.activatePackage("graviss");
    main = pack.mainModule;
    const support = require("../support/test-model");
    TestSession = support.TestSession;
    model = {
      id: "owned-lifetime",
      title: "Owned lifetime model",
      format: "Owned audit",
      createGeometry: support.createFrameGeometry,
    };
    viewers = [];
    pointerListeners = [];
  });
  afterEach(async () => {
    for (const viewer of viewers) viewer.destroy();
    for (const [name, callback, capture] of pointerListeners)
      window.removeEventListener(name, callback, capture);
    await lumine.packages.deactivatePackage("graviss");
  });
  async function open(session = new TestSession(model)) {
    const viewer = main.createViewer(session, { shellDeformationBackend: "cpu" });
    viewers.push(viewer);
    await lumine.workspace.open(viewer);
    await conditionPromise(
      () => !viewer.loading && viewer.renderer,
      "the real owned model/renderer",
    );
    const viewport = viewer.element.querySelector(".graviss-viewport");
    viewport.style.width = "800px";
    viewport.style.height = "400px";
    viewer.renderer.viewportVisibility.refresh();
    viewer.renderer.resize();
    return viewer;
  }

  it("removes the actual global pointer listeners when destroyed during a print-region drag", async (t) => {
    const viewer = await open();
    const viewport = viewer.element.querySelector(".graviss-viewport");
    viewport.style.width = "800px";
    viewport.style.height = "400px";
    viewer.renderer.resize();
    const bounds = viewport.getBoundingClientRect();
    assert.ok(bounds.width > 0);
    t.mock.method(window, "addEventListener");
    t.mock.method(window, "removeEventListener");
    viewport.dispatchEvent(
      new PointerEvent("pointerdown", {
        button: 0,
        ctrlKey: process.platform !== "darwin",
        metaKey: process.platform === "darwin",
        bubbles: true,
        cancelable: true,
        clientX: bounds.left + 20,
        clientY: bounds.top + 20,
      }),
    );
    pointerListeners = window.addEventListener.mock.calls
      .map((call) => call.arguments)
      .filter(([name]) => ["pointermove", "pointerup", "pointercancel"].includes(name));
    assert.deepEqual(
      pointerListeners.map(([name]) => name),
      ["pointermove", "pointerup", "pointercancel"],
    );
    viewer.destroy();
    for (const [name, callback, capture] of pointerListeners) {
      assert.ok(
        window.removeEventListener.mock.calls.some((call) =>
          isDeepStrictEqual(call.arguments, [name, callback, capture]),
        ),
      );
    }
    assert.equal(viewer.element.isConnected, false);
  });

  it("does not combine an obsolete description with a newly adopted source's geometry", async (t) => {
    let complete;
    const first = new TestSession({ ...model, id: "source-a", title: "Source A" });
    const description = await first.describe();
    first.describe = () =>
      new Promise((resolve) => {
        complete = resolve;
      });
    const second = new TestSession({ ...model, id: "source-b", title: "Source B" });
    const geometry = await second.getGeometry();
    let completeGeometry;
    t.mock.method(second, "describe");
    t.mock.method(
      second,
      "getGeometry",
      () =>
        new Promise((resolve) => {
          completeGeometry = resolve;
        }),
    );
    const viewer = main.createViewer(first, { shellDeformationBackend: "cpu" });
    viewers.push(viewer);
    await lumine.workspace.open(viewer);
    const publications = [];
    const subscription = viewer.onDidLoadModel(({ description }) =>
      publications.push(description.model.id),
    );
    try {
      viewer.adoptSession(second);
      complete(description);
      await conditionPromise(
        () => second.getGeometry.mock.callCount() > 0,
        "the adopted source geometry read",
      );
      assert.equal(second.describe.mock.callCount(), 1);
      assert.equal(second.getGeometry.mock.callCount(), 1);
      assert.equal(viewer.description.model.id, "source-b");
      viewer.destroy();
      completeGeometry(geometry);
      await conditionPromise(() => !viewer.loading, "the retired old load to settle");
      assert.deepEqual(publications, []);
    } finally {
      completeGeometry?.(geometry);
      subscription.dispose();
    }
  });

  it("does not render a frame after an actual animation observer destroys its viewer", async (t) => {
    const viewer = await open();
    const renderer = viewer.renderer;
    // The native observer can still report the earlier zero-sized test pane.
    // Isolate frame dispatch after checking real positive canvas dimensions.
    assert.ok(renderer.host.clientWidth > 0);
    assert.ok(renderer.host.clientHeight > 0);
    t.mock.method(renderer, "isViewportDrawable", () => true);
    const render = t.mock.method(renderer.canvasRenderer, "render");
    const subscription = viewer.onDidChangeAnimationPosition(() => viewer.destroy());
    try {
      renderer.getAnimation().start();
      assert.doesNotThrow(() => renderer.paintFrame(performance.now()));
      assert.equal(renderer.destroyed, true);
      assert.equal(render.mock.callCount(), 0);
    } finally {
      subscription.dispose();
    }
  });

  it("cancels the owned print rectangle on pointer cancellation, capture loss or window blur", async (t) => {
    const viewer = await open();
    const renderer = viewer.renderer;
    const canvas = renderer.canvasRenderer.domElement;
    const marquee = viewer.element.querySelector(".graviss-region-marquee");
    // Synthetic pointer events do not populate Chromium's active pointer table.
    t.mock.method(canvas, "setPointerCapture", () => {});
    t.mock.method(canvas, "releasePointerCapture", () => {});
    const send = (type, pointerId, x) =>
      canvas.dispatchEvent(
        new PointerEvent(type, {
          pointerId,
          bubbles: true,
          cancelable: true,
          clientX: x,
          clientY: x,
        }),
      );
    for (const reason of ["pointercancel", "lostpointercapture", "blur"]) {
      const complete = t.mock.fn();
      assert.equal(renderer.beginRegionSelection(complete), true);
      send("pointerdown", 7, 10);
      send("pointermove", 7, 70);
      assert.equal(marquee.hidden, false);
      assert.equal(marquee.style.width, "60px");
      send("pointercancel", 8, 80);
      send("pointerup", 8, 90);
      assert.equal(complete.mock.callCount(), 0);
      if (reason === "blur") window.dispatchEvent(new FocusEvent("blur"));
      else send(reason, 7, 100);
      send("pointermove", 7, 120);
      send("pointerup", 7, 140);
      assert.deepEqual(
        complete.mock.calls.map((call) => call.arguments),
        [[null]],
      );
      assert.equal(marquee.hidden, true);
      assert.equal(canvas.classList.contains("is-selecting-region"), false);
      assert.equal(renderer.controls.enabled, true);
      assert.equal(renderer.regionSelection, null);
    }
  });

  it("retires the renderer before a region completion callback reenters destroy", async (t) => {
    const viewer = await open();
    const renderer = viewer.renderer;
    const dispose = t.mock.method(renderer.canvasRenderer, "dispose");
    const complete = t.mock.fn(() => renderer.destroy());
    assert.equal(renderer.beginRegionSelection(complete), true);
    assert.doesNotThrow(() => renderer.destroy());
    assert.deepEqual(
      complete.mock.calls.map((call) => call.arguments),
      [[null]],
    );
    assert.equal(dispose.mock.callCount(), 1);
  });

  it("loads a live adopted source and keeps its normal animation event usable", async (t) => {
    const viewer = await open();
    t.mock.method(viewer, "showError");
    const oldCube = viewer.renderer.viewCube.canvas;
    const label = oldCube.getAttribute("aria-label");
    const second = new TestSession({ ...model, id: "live-b", title: "Live B" });
    const loaded = t.mock.fn();
    const subscription = viewer.onDidLoadModel(loaded);
    try {
      viewer.adoptSession(second);
      await conditionPromise(
        () => !viewer.loading && viewer.description?.model.id === "live-b",
        "the current source to finish",
      );
      assert.equal(
        viewer.showError.mock.callCount(),
        0,
        viewer.showError.mock.calls.at(-1)?.arguments[0]?.stack ?? "no source error",
      );
      assert.equal(loaded.mock.callCount(), 1);
      assert.notEqual(viewer.renderer.viewCube.canvas, oldCube);
      assert.equal(viewer.renderer.viewCube.canvas.getAttribute("aria-label"), label);
      assert.equal(viewer.renderer.viewCube.renderer.getContext().isContextLost(), false);
      assert.equal(lumine.tooltips.findTooltips(viewer.renderer.viewCube.canvas).length, 1);
      const position = t.mock.fn();
      const animationSubscription = viewer.onDidChangeAnimationPosition(position);
      try {
        viewer.renderer.getAnimation().seek(0.5);
        assert.ok(position.mock.calls.some((call) => isDeepStrictEqual(call.arguments, [0.5])));
      } finally {
        animationSubscription.dispose();
      }
    } finally {
      subscription.dispose();
    }
  });

  it("ignores an obsolete description rejection and preserves the adopted live source", async (t) => {
    let reject;
    const first = new TestSession(model);
    first.describe = () =>
      new Promise((_resolve, fail) => {
        reject = fail;
      });
    const viewer = main.createViewer(first, { shellDeformationBackend: "cpu" });
    viewers.push(viewer);
    await lumine.workspace.open(viewer);
    t.mock.method(viewer, "showError");
    const second = new TestSession({ ...model, id: "after-error", title: "After error" });
    viewer.adoptSession(second);
    reject(new Error("Owned obsolete source error"));
    await conditionPromise(
      () => !viewer.loading && viewer.renderer,
      "the current source after an obsolete error",
    );
    assert.equal(viewer.showError.mock.callCount(), 0);
    assert.equal(viewer.description.model.id, "after-error");
  });
});

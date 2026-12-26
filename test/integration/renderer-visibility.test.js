const { describe, beforeEach, afterEach, it } = require("node:test");
const assert = require("node:assert/strict");

const isCloseTo = require("../support/is-close-to");
const { phaseOf } = require("../../lib/animation");

const MODEL = {
  nodes: [
    { id: 1, x: 0, y: 0, z: 0 },
    { id: 2, x: 2, y: 0, z: 0 },
    { id: 3, x: 2, y: 1, z: 0 },
  ],
  elements: [{ id: "beam", kind: "beam", nodeIds: [1, 2] }],
  supports: [],
};

function wait(milliseconds) {
  return new Promise((resolve) => setTimeout(resolve, milliseconds));
}

describe("Graviss renderer viewport lifecycle", () => {
  let fixtures;

  beforeEach(() => {
    fixtures = [];
  });

  afterEach(() => {
    for (const { renderer, element } of fixtures) {
      renderer?.destroy();
      element.remove();
    }
  });

  async function createFixture(t, left = 0) {
    const element = document.createElement("div");
    element.className = "graviss";
    Object.assign(element.style, {
      position: "fixed",
      left: `${left}px`,
      top: "0",
      width: "640px",
      height: "480px",
    });
    element.innerHTML = `
      <div class="graviss-canvas-host" style="width:640px;height:480px"></div>
      <div class="graviss-orbit-pivot" hidden></div>
      <div class="graviss-print-region" hidden></div>
      <canvas class="graviss-view-cube" style="position:absolute;right:0;top:0;width:64px;height:64px"></canvas>
      <div class="graviss-axis-gizmo" hidden>
        <svg viewBox="0 0 84 84">
          <g data-gizmo-axis="x"><line/><circle/><text>X</text></g>
          <g data-gizmo-axis="y"><line/><circle/><text>Y</text></g>
          <g data-gizmo-axis="z"><line/><circle/><text>Z</text></g>
        </svg>
      </div>
    `;
    globalThis.attachToDOM(element);
    const fixture = { element, host: element.querySelector(".graviss-canvas-host") };
    fixtures.push(fixture);
    const { GravissRenderer } = require("../../lib/renderer");
    fixture.renderer = await GravissRenderer.create(fixture.host, MODEL);
    const renderer = fixture.renderer;
    await conditionPromise(
      () => renderer.isViewportDrawable(),
      "the attached viewport to be visible",
      2000,
    );
    assert.equal(fixture.host.clientWidth, 640);
    assert.equal(fixture.host.clientHeight, 480);
    renderer.setResult({
      kind: "displacement",
      loadCaseId: 1,
      components: 3,
      nodes: { ids: [2], values: [0, 0, 0.1] },
      extent: 0.1,
    });
    renderer.setDeformationScale(1);
    fixture.paints = t.mock.method(renderer.canvasRenderer, "render");
    fixture.animation = renderer.getAnimation();
    fixture.animation.setCycle("pingPong");
    fixture.animation.setPeriod(2000);
    fixture.advances = t.mock.method(fixture.animation, "advance");
    fixture.animation.start();
    await conditionPromise(
      () => fixture.advances.mock.callCount() >= 2,
      "the visible viewport to paint timed animation frames",
      2000,
    );
    return fixture;
  }

  function expectCurrentClock(fixture, startedAt) {
    assert.equal(fixture.animation.running, true);
    assert.equal(fixture.animation.startedAt, startedAt);
    const timestamp = fixture.advances.mock.calls.at(-1).arguments[0];
    const phase = phaseOf(
      fixture.animation.cycle,
      (timestamp - startedAt) / fixture.animation.period,
    );
    assert.ok(isCloseTo(fixture.renderer.getDeformation().phase, phase, 9));
  }

  it("retains the WebGL renderer and animation while rebinding a native presentation", async (t) => {
    globalThis.attachToDOM(lumine.workspace.getElement());
    const fixture = await createFixture(t);
    const renderer = fixture.renderer;
    const canvasRenderer = renderer.canvasRenderer;
    const camera = renderer.camera;
    const item = {
      canCopy: () => false,
      getTitle: () => "Graviss native renderer",
      element: fixture.element,
      didAttachToWindow: ({ document }) => renderer.bindDocument(document),
    };
    await lumine.workspace.open(item);
    const extra = await lumine.workspace.detachItem(item);
    try {
      assert.equal(renderer.canvasRenderer, canvasRenderer);
      assert.equal(renderer.camera, camera);
      assert.equal(renderer.domWindow, extra.getDocument().defaultView);
      const clock = t.mock.method(extra.getDOMWindow().performance, "now", () => 151515);
      assert.equal(fixture.animation.now(), 151515);
      clock.mock.restore();
      assert.equal(renderer.viewportVisibility.document, extra.getDocument());
      t.mock.getter(extra.getDOMWindow(), "devicePixelRatio", () => 3);
      renderer.viewCube.resize();
      assert.equal(renderer.viewCube.renderer.getPixelRatio(), 3);
      assert.equal(
        renderer.viewCube.resizeObserver instanceof extra.getDOMWindow().ResizeObserver,
        true,
      );
      const before = fixture.advances.mock.callCount();
      await conditionPromise(
        () => fixture.advances.mock.callCount() > before,
        "the auxiliary viewport to paint animation frames",
        5000,
      );
      await lumine.workspace.attachWindow(extra);
      assert.equal(renderer.domWindow, window);
      assert.equal(renderer.canvasRenderer, canvasRenderer);
      assert.equal(renderer.camera, camera);
    } finally {
      await lumine.workspace.discardEditorWindows();
    }
  });

  it(
    "suspends hidden paints and resumes the running animation on its existing clock",
    { timeout: 10000 },
    async (t) => {
      const fixture = await createFixture(t);
      const { renderer, host, paints, advances, animation } = fixture;
      const startedAt = animation.startedAt;
      host.style.display = "none";
      await waitForFrames(() => !renderer.viewportVisible, {
        frames: 120,
        description: "the display-none viewport to suspend",
      });
      const paintCount = paints.mock.callCount();
      const advanceCount = advances.mock.callCount();
      const hiddenPhase = renderer.getDeformation().phase;
      renderer.requestRender();
      renderer.flushRender();
      renderer.paintFrame(performance.now());
      await wait(150);
      assert.equal(paints.mock.callCount(), paintCount);
      assert.equal(advances.mock.callCount(), advanceCount);
      assert.equal(renderer.renderFrame, null);
      assert.equal(animation.running, true);
      assert.equal(animation.startedAt, startedAt);
      assert.equal(renderer.getDeformation().phase, hiddenPhase);

      host.style.display = "";
      await waitForFrames(
        () => renderer.isViewportDrawable() && advances.mock.callCount() > advanceCount,
        { frames: 120, description: "the shown viewport to resume timed frames" },
      );
      assert.ok(paints.mock.callCount() > paintCount);
      expectCurrentClock(fixture, startedAt);
    },
  );

  it(
    "rejects paints immediately after detachment and resumes after reconnection",
    { timeout: 10000 },
    async (t) => {
      const fixture = await createFixture(t);
      const { renderer, element, paints, advances, animation } = fixture;
      const startedAt = animation.startedAt;
      const paintCount = paints.mock.callCount();
      const advanceCount = advances.mock.callCount();
      element.remove();
      assert.equal(renderer.isViewportDrawable(), false);
      renderer.requestRender();
      renderer.flushRender();
      renderer.paintFrame(performance.now());
      await conditionPromise(
        () => !renderer.viewportVisible,
        "the detached viewport to suspend",
        2000,
      );
      await wait(120);
      assert.equal(paints.mock.callCount(), paintCount);
      assert.equal(advances.mock.callCount(), advanceCount);
      assert.equal(animation.running, true);
      assert.equal(animation.startedAt, startedAt);

      globalThis.attachToDOM(element);
      await conditionPromise(
        () => renderer.isViewportDrawable() && advances.mock.callCount() > advanceCount,
        "the reconnected viewport to resume timed frames",
        2000,
      );
      assert.ok(paints.mock.callCount() > paintCount);
      expectCurrentClock(fixture, startedAt);
    },
  );

  it(
    "keeps both visible viewports animating when only one canvas has focus",
    { timeout: 10000 },
    async (t) => {
      const first = await createFixture(t);
      const second = await createFixture(t, Math.min(320, Math.max(0, window.innerWidth - 640)));
      const firstCount = first.advances.mock.callCount();
      const secondCount = second.advances.mock.callCount();
      first.renderer.canvasRenderer.domElement.focus();
      assert.equal(document.activeElement, first.renderer.canvasRenderer.domElement);
      assert.notEqual(document.activeElement, second.renderer.canvasRenderer.domElement);
      await conditionPromise(
        () =>
          first.advances.mock.callCount() >= firstCount + 2 &&
          second.advances.mock.callCount() >= secondCount + 2,
        "both visible renderers to keep advancing regardless of canvas focus",
        2000,
      );
      assert.equal(first.renderer.isViewportDrawable(), true);
      assert.equal(second.renderer.isViewportDrawable(), true);
      assert.equal(first.animation.running, true);
      assert.equal(second.animation.running, true);
    },
  );
});

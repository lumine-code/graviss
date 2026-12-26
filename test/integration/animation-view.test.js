const { describe, beforeEach, afterEach, it } = require("node:test");
const assert = require("node:assert/strict");
const { isDeepStrictEqual } = require("node:util");

const isCloseTo = require("../support/is-close-to");
const { CompositeDisposable, Emitter } = require("lumine");

function resultFor(loadCaseId) {
  return {
    kind: "displacement",
    loadCaseId,
    components: 3,
    nodes: { ids: [1], values: [0, 0, 0.01] },
    extent: 0.01,
  };
}

// Exercise the view's real document and results-state methods without a WebGL
// context. The renderer's actual clock method forwards position callbacks in
// exactly the same way that a viewport does; only drawing buffers are replaced.
function createViewer(
  t,
  graphics = [{ results: { loadCaseId: 1 } }, { results: { loadCaseId: 3 } }],
  { loaded = true } = {},
) {
  const GravissView = require("../../lib/graviss-view");
  const { GravissRenderer } = require("../../lib/renderer");
  const { GravissViewDocument } = require("../../lib/view-document");
  const viewer = Object.create(GravissView.prototype);
  const viewDocument = new GravissViewDocument({ data: { graphics } });
  const frames = [];
  let time = 0;
  let deformation = null;
  const renderer = {
    callbacks: {
      onAnimationPositionChange: (position) =>
        viewer.emitter.emit("did-change-animation-position", position),
    },
    getAnimation: GravissRenderer.prototype.getAnimation,
    getDeformation: () => deformation,
    setResult: t.mock.fn((result) => {
      if (!result && !deformation) return null;
      deformation ||= {
        phase: 1,
        scale: 1,
        automatic: true,
        get factor() {
          return this.phase * this.scale;
        },
      };
      deformation.result = result;
      return deformation;
    }),
    setDeformationPhase: t.mock.fn((phase) => {
      if (deformation) deformation.phase = phase;
      frames.push(phase);
    }),
    setDeformationScale: t.mock.fn((scale) => {
      if (deformation) {
        deformation.scale = scale;
        deformation.automatic = false;
      }
    }),
    setAutomaticScale: t.mock.fn(),
    setColorByDisplacement: t.mock.fn(),
    requestRender: t.mock.fn(),
    destroy: t.mock.fn(),
  };
  Object.assign(viewer, {
    destroyed: false,
    renderer,
    viewDocument,
    graphics: viewDocument.getData().graphics,
    activeGraphicIndex: 0,
    geometry: { nodes: [{ id: 1, x: 0, y: 0, z: 0 }], elements: [] },
    loadCases: [
      { id: 1, title: "Positive", kind: "linear" },
      { id: 3, title: "Swing", kind: "eigenmode" },
    ],
    resultsState: {
      loadCaseId: 1,
      scale: "auto",
      cycle: null,
      period: null,
      cyclePosition: null,
      playing: false,
      colorByDisplacement: false,
    },
    result: loaded ? resultFor(1) : null,
    resultsError: null,
    failedLoadCaseId: null,
    resultRequest: 0,
    resultRead: null,
    resultSelection: null,
    emitter: new Emitter(),
    subscriptions: new CompositeDisposable(),
    element: document.createElement("div"),
    session: {
      getResult: t.mock.fn(async ({ loadCaseId }) => resultFor(loadCaseId)),
      dispose: t.mock.fn(),
    },
  });
  viewer.sessionOwnership = require("../../lib/session-ownership").retainSession(viewer.session);
  viewer.cameraStates = new Map();
  viewDocument.retain();
  viewer.subscriptions.add(
    viewDocument.onDidChange(({ data }) => {
      viewer.graphics = data.graphics;
    }),
  );
  renderer.setResult(viewer.result);
  const animation = renderer.getAnimation();
  animation.now = () => time;
  for (const method of ["seek", "start", "stop", "setPeriod", "setCycle"])
    t.mock.method(animation, method);
  t.mock.method(viewer, "recordResultsState");
  viewer.applyResultsState(viewer.resultsState, { record: false });
  return {
    viewer,
    renderer,
    animation,
    viewDocument,
    frames,
    at: (next) => {
      time = next;
      return next;
    },
  };
}

describe("Graviss animation view state", () => {
  let fixture;

  beforeEach((t) => {
    fixture = createViewer(t);
  });

  afterEach(() => {
    fixture.viewer.destroy();
  });

  it("seeks, pauses and saves the requested cycle position including its endpoints", () => {
    const { viewer, renderer, animation, viewDocument } = fixture;
    viewer.toggleAnimation();
    viewer.setAnimationPosition(0.75);
    assert.equal(animation.running, false);
    assert.equal(viewer.getAnimationPosition(), 0.75);
    assert.ok(isCloseTo(renderer.getDeformation().phase, 0.5, 9));
    assert.equal(viewDocument.getStoredData().graphics[0].results.cyclePosition, 0.75);
    viewer.setAnimationPosition(4);
    assert.equal(viewer.getAnimationPosition(), 1);
    assert.ok(renderer.getDeformation().phase === 0);
    assert.equal(viewDocument.getStoredData().graphics[0].results.cyclePosition, 1);
    viewer.setAnimationPosition(-1);
    assert.ok(viewer.getAnimationPosition() === 0);
    const saved = viewDocument.serialize().data;
    viewer.setAnimationPosition(Number.NaN);
    assert.deepEqual(viewDocument.serialize().data, saved);
  });

  it("freezes the presented frame and resumes it without an immediate jump", () => {
    const { viewer, renderer, animation, viewDocument, frames, at } = fixture;
    viewer.setAnimationPeriod(1000);
    viewer.setAnimationPosition(0.25);
    viewer.toggleAnimation();
    animation.advance(at(250));
    assert.ok(isCloseTo(viewer.getAnimationPosition(), 0.5, 9));
    assert.equal(renderer.getDeformation().phase, 1);
    at(400);
    viewer.toggleAnimation();
    assert.ok(isCloseTo(viewer.getAnimationPosition(), 0.5, 9));
    assert.ok(isCloseTo(viewDocument.getStoredData().graphics[0].results.cyclePosition, 0.5, 9));
    assert.equal(viewer.resultsState.playing, false);
    at(1000);
    const frameCount = frames.length;
    viewer.toggleAnimation();
    assert.equal(frames.length, frameCount);
    assert.equal(renderer.getDeformation().phase, 1);
    animation.advance(at(1250));
    assert.ok(isCloseTo(viewer.getAnimationPosition(), 0.75, 9));
    assert.ok(isCloseTo(renderer.getDeformation().phase, 0.5, 9));
  });

  it("changes running amplification, period and colours without seeking the clock", () => {
    const { viewer, renderer, animation, frames, at } = fixture;
    viewer.setAnimationPeriod(1000);
    viewer.setAnimationPosition(0.25);
    viewer.toggleAnimation();
    animation.advance(at(100));
    const phase = renderer.getDeformation().phase;
    const frameCount = frames.length;
    animation.seek.mock.resetCalls();
    at(150);
    viewer.setDeformationScale(10);
    viewer.setAnimationPeriod(2000);
    viewer.toggleColorByDisplacement();
    assert.equal(animation.seek.mock.callCount(), 0);
    assert.equal(frames.length, frameCount);
    assert.equal(renderer.getDeformation().phase, phase);
    assert.ok(isCloseTo(renderer.getDeformation().factor, phase * 10, 9));
    assert.ok(isCloseTo(viewer.getAnimationPosition(), 0.35, 9));
    assert.ok(isCloseTo(animation.fractionAt(150), 0.4, 9));
    assert.ok(
      renderer.setColorByDisplacement.mock.calls.some((call) =>
        isDeepStrictEqual(call.arguments, [true]),
      ),
    );
    animation.advance(at(350));
    assert.ok(isCloseTo(viewer.getAnimationPosition(), 0.5, 9));
    assert.equal(renderer.getDeformation().phase, 1);
  });

  it("keeps a paused position through controls and interprets it under the selected cycle", () => {
    const { viewer, renderer, animation } = fixture;
    viewer.setAnimationPosition(0.75);
    viewer.setDeformationScale(2);
    viewer.setAnimationPeriod(750);
    viewer.toggleColorByDisplacement();
    assert.equal(viewer.getAnimationPosition(), 0.75);
    assert.ok(isCloseTo(renderer.getDeformation().phase, 0.5, 9));
    viewer.setAnimationCycle("pingPong");
    assert.equal(animation.cycle, "pingPong");
    assert.equal(viewer.getAnimationPosition(), 0.75);
    assert.equal(renderer.getDeformation().factor, -2);
    viewer.setAnimationCycle("default");
    assert.equal(animation.cycle, "thereAndBack");
    assert.equal(viewer.resultsState.cycle, null);
    assert.equal(viewer.getAnimationPosition(), 0.75);
  });

  it("restores old paused graphics at the full positive shape without writing a default position", async () => {
    const { viewer, renderer, viewDocument } = fixture;
    const original = viewDocument.serialize().data;
    const fileState = viewDocument.getFileState();
    await viewer.applyGraphicResults(viewer.activeGraphic.results);
    assert.equal(viewer.getAnimationPosition(), 0.5);
    assert.equal(renderer.getDeformation().phase, 1);
    viewer.activeGraphicIndex = 1;
    await viewer.applyGraphicResults(viewer.activeGraphic.results);
    assert.equal(viewer.getAnimationPosition(), 0.25);
    assert.equal(renderer.getDeformation().phase, 1);
    assert.deepEqual(viewDocument.serialize().data, original);
    assert.equal(viewDocument.getFileState(), fileState);
    assert.equal(viewer.recordResultsState.mock.callCount(), 0);
  });

  it("restores each graphic's saved position and playback without mutating either graphic", async (t) => {
    fixture.viewer.destroy();
    fixture = createViewer(t, [
      { results: { loadCaseId: 1, cyclePosition: 0.5, playing: false } },
      {
        results: {
          loadCaseId: 3,
          cyclePosition: 0.75,
          playing: true,
          period: 1000,
        },
      },
    ]);
    const { viewer, renderer, animation, viewDocument, at } = fixture;
    const original = viewDocument.serialize().data;
    await viewer.applyGraphicResults(viewer.activeGraphic.results);
    assert.equal(viewer.getAnimationPosition(), 0.5);
    assert.equal(animation.running, false);
    viewer.activeGraphicIndex = 1;
    at(1000);
    await viewer.applyGraphicResults(viewer.activeGraphic.results);
    assert.equal(animation.running, true);
    assert.equal(viewer.getAnimationPosition(), 0.75);
    assert.equal(renderer.getDeformation().phase, -1);
    animation.advance(at(1125));
    assert.ok(isCloseTo(viewer.getAnimationPosition(), 0.875, 9));
    viewer.activeGraphicIndex = 0;
    await viewer.applyGraphicResults(viewer.activeGraphic.results);
    assert.equal(viewer.getAnimationPosition(), 0.5);
    assert.equal(animation.running, false);
    assert.equal(renderer.getDeformation().phase, 1);
    assert.equal(animation.period, 2000);
    assert.deepEqual(viewDocument.serialize().data, original);
  });

  it("restores saved playback before the first result's initial frame", async (t) => {
    fixture.viewer.destroy();
    fixture = createViewer(
      t,
      [{ results: { loadCaseId: 3, cyclePosition: 0.75, playing: true, period: 1000 } }],
      { loaded: false },
    );
    const { viewer, renderer, animation, viewDocument, frames, at } = fixture;
    const original = viewDocument.serialize().data;
    await viewer.applyGraphicResults(viewer.activeGraphic.results);
    assert.equal(viewer.getAnimationPosition(), 0.75);
    assert.equal(renderer.getDeformation().phase, -1);
    assert.equal(animation.running, true);
    assert.deepEqual(frames, [-1]);
    assert.deepEqual(viewDocument.serialize().data, original);
    animation.advance(at(250));
    assert.ok(viewer.getAnimationPosition() === 0);
    assert.ok(renderer.getDeformation().phase === 0);
  });

  it("restores saved playback after System cleared an existing deformation engine", async (t) => {
    fixture.viewer.destroy();
    fixture = createViewer(t, [
      { results: { loadCaseId: 1 } },
      { results: { loadCaseId: 3, cyclePosition: 0.75, playing: true } },
    ]);
    const { viewer, renderer, animation, viewDocument } = fixture;
    await viewer.selectLoadCase(null);
    assert.equal(renderer.getDeformation().result, null);
    const original = viewDocument.serialize().data;
    viewer.activeGraphicIndex = 1;
    await viewer.applyGraphicResults(viewer.activeGraphic.results);
    assert.equal(viewer.getAnimationPosition(), 0.75);
    assert.equal(renderer.getDeformation().phase, -1);
    assert.equal(animation.running, true);
    assert.deepEqual(viewDocument.serialize().data, original);
  });

  it("restores a first saved result after its failed read is retried", async (t) => {
    fixture.viewer.destroy();
    fixture = createViewer(
      t,
      [{ results: { loadCaseId: 3, cyclePosition: 0.75, playing: true, period: 1000 } }],
      { loaded: false },
    );
    const { viewer, renderer, animation } = fixture;
    let attempts = 0;
    viewer.session.getResult.mock.mockImplementation(async ({ loadCaseId }) => {
      if (++attempts === 1) throw new Error("temporary read failure");
      return resultFor(loadCaseId);
    });
    await viewer.applyGraphicResults(viewer.activeGraphic.results);
    assert.equal(viewer.getResultLoadState().failedLoadCaseId, 3);
    assert.equal(viewer.getAnimationPosition(), null);
    await viewer.retryLoadCase();
    assert.equal(viewer.resultsError, null);
    assert.equal(viewer.getAnimationPosition(), 0.75);
    assert.equal(renderer.getDeformation().phase, -1);
    assert.equal(animation.running, true);
    assert.equal(viewer.session.getResult.mock.callCount(), 2);
  });

  it("upgrades a shared pending read to the latest graphic's saved playback position", async (t) => {
    fixture.viewer.destroy();
    fixture = createViewer(
      t,
      [
        { results: { loadCaseId: 3, cyclePosition: 0.25, playing: true } },
        { results: { loadCaseId: 3, cyclePosition: 0.75, playing: true } },
      ],
      { loaded: false },
    );
    const { viewer, renderer, animation, viewDocument } = fixture;
    const original = viewDocument.serialize().data;
    const first = viewer.selectLoadCase(3, { record: false });
    assert.equal(viewer.resultSelection.restorePosition, false);
    viewer.activeGraphicIndex = 1;
    const latest = viewer.applyGraphicResults(viewer.activeGraphic.results);
    assert.equal(viewer.resultSelection.restorePosition, true);
    const [firstResult, latestResult] = await Promise.all([first, latest]);
    assert.equal(firstResult, latestResult);
    assert.equal(viewer.session.getResult.mock.callCount(), 1);
    assert.equal(viewer.getAnimationPosition(), 0.75);
    assert.equal(renderer.getDeformation().phase, -1);
    assert.equal(animation.running, true);
    assert.deepEqual(viewDocument.serialize().data, original);
  });

  it("starts old playing graphics with no saved position at zero without writing one", async (t) => {
    fixture.viewer.destroy();
    fixture = createViewer(
      t,
      [
        { results: { loadCaseId: 1, playing: true } },
        { results: { loadCaseId: 3, playing: true } },
      ],
      { loaded: false },
    );
    const { viewer, renderer, animation, viewDocument } = fixture;
    const original = viewDocument.serialize().data;
    for (const index of [0, 1]) {
      viewer.activeGraphicIndex = index;
      await viewer.applyGraphicResults(viewer.activeGraphic.results);
      assert.ok(viewer.getAnimationPosition() === 0);
      assert.ok(renderer.getDeformation().phase === 0);
      assert.equal(animation.running, true);
    }
    assert.deepEqual(viewDocument.serialize().data, original);
    assert.equal(viewer.recordResultsState.mock.callCount(), 0);
  });

  it("forwards frame position callbacks without recording document changes", (t) => {
    const { viewer, animation, viewDocument, at } = fixture;
    viewer.setAnimationPeriod(1000);
    viewer.setAnimationPosition(0.25);
    viewer.toggleAnimation();
    const changed = t.mock.fn();
    viewer.onDidChangeAnimationPosition(changed);
    viewer.recordResultsState.mock.resetCalls();
    const update = t.mock.method(viewDocument, "update");
    const text = viewDocument.getSourceBuffer().getText();
    const saved = viewDocument.serialize().data;
    animation.advance(at(250));
    animation.advance(at(500));
    assert.deepEqual(
      changed.mock.calls.map((call) => call.arguments),
      [[0.5], [0.75]],
    );
    assert.equal(viewer.recordResultsState.mock.callCount(), 0);
    assert.equal(update.mock.callCount(), 0);
    assert.equal(viewDocument.getSourceBuffer().getText(), text);
    assert.deepEqual(viewDocument.serialize().data, saved);
    assert.equal(viewer.resultsState.cyclePosition, 0.25);
  });

  it("clears a saved position and playback when System replaces the displayed result", async () => {
    const { viewer, renderer, animation, viewDocument } = fixture;
    viewer.setAnimationPosition(0.75);
    viewer.toggleAnimation();
    await viewer.selectLoadCase(null);
    assert.equal(viewer.getAnimationPosition(), null);
    assert.equal(viewer.result, null);
    assert.equal(viewer.resultsState.cyclePosition, null);
    assert.equal(viewer.resultsState.playing, false);
    assert.equal(animation.running, false);
    assert.ok(renderer.getDeformation().phase === 0);
    assert.equal(viewDocument.getStoredData().graphics[0].results, undefined);
    const saved = viewDocument.serialize().data;
    viewer.setAnimationPosition(0.5);
    assert.deepEqual(viewDocument.serialize().data, saved);
  });
});

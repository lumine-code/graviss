const { describe, beforeEach, afterEach, it } = require("node:test");
const assert = require("node:assert/strict");
const { isDeepStrictEqual } = require("node:util");
const { memberComponents } = require("../support/member-components");
const { CompositeDisposable, Emitter } = require("lumine");
const { Animation } = require("../../lib/animation");

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
}

function resultFor(loadCaseId) {
  return {
    kind: "displacement",
    loadCaseId,
    components: 3,
    nodes: { ids: [1], values: [0, 0, loadCaseId / 1000] },
    extent: loadCaseId / 1000,
  };
}

// The queue does not need WebGL. Use the real view methods, results-state
// handling and events, with a deferred source and the renderer's narrow API.
function createViewer(t) {
  const GravissView = require("../../lib/graviss-view");
  const viewer = Object.create(GravissView.prototype);
  const reads = new Map();
  const metrics = { active: 0, maximum: 0 };
  const animation = new Animation({
    onFrame: (phase) => renderer.setDeformationPhase(phase),
    requestFrame: () => {},
    now: () => 0,
  });
  for (const method of ["setCycle", "setPeriod", "start", "stop", "seek"])
    t.mock.method(animation, method);
  let displayed = null;
  const renderer = {
    setResult: t.mock.fn((result) => {
      displayed = result;
    }),
    setAutomaticScale: t.mock.fn(),
    setDeformationScale: t.mock.fn(),
    setColorByDisplacement: t.mock.fn(),
    setDeformationPhase: t.mock.fn(),
    getDeformation: () => (displayed ? { result: displayed } : null),
    getAnimation: () => animation,
    destroy: t.mock.fn(),
  };
  Object.assign(viewer, {
    destroyed: false,
    renderer,
    geometry: { nodes: [{ id: 1, x: 0, y: 0, z: 0 }], elements: [] },
    loadCases: [
      { id: 1, title: "A", kind: "linear" },
      { id: 2, title: "B", kind: "linear" },
      { id: 3, title: "C", kind: "eigenmode" },
    ],
    resultsState: {
      loadCaseId: null,
      scale: "auto",
      cycle: null,
      period: null,
      cyclePosition: null,
      playing: false,
      colorByDisplacement: false,
    },
    result: null,
    resultsError: null,
    failedLoadCaseId: null,
    resultRequest: 0,
    resultRead: null,
    resultSelection: null,
    emitter: new Emitter(),
    subscriptions: new CompositeDisposable(),
    element: document.createElement("div"),
    recordResultsState: t.mock.fn(),
    session: {
      getResult: t.mock.fn(({ loadCaseId }) => {
        const read = deferred();
        reads.set(loadCaseId, read);
        metrics.active += 1;
        metrics.maximum = Math.max(metrics.maximum, metrics.active);
        return read.promise.finally(() => {
          metrics.active -= 1;
        });
      }),
      dispose: t.mock.fn(),
    },
  });
  viewer.sessionOwnership = require("../../lib/session-ownership").retainSession(viewer.session);
  viewer.cameraStates = new Map();
  return { viewer, renderer, animation, reads, metrics };
}

async function flushReads() {
  await new Promise((resolve) => setTimeout(resolve, 0));
}

describe("Graviss result loading", () => {
  let fixture;

  beforeEach((t) => {
    fixture = createViewer(t);
  });

  afterEach(() => {
    fixture.viewer.destroy();
  });

  it("reads only the latest pending case and discards old fields before validation", async (t) => {
    const { viewer, renderer, reads, metrics } = fixture;
    const changed = t.mock.fn();
    viewer.onDidChangeResults(changed);
    const first = viewer.selectLoadCase(1);
    const skipped = viewer.selectLoadCase(2);
    const latest = viewer.selectLoadCase(3);
    assert.deepEqual(await first, null);
    assert.deepEqual(await skipped, null);
    assert.deepEqual(
      viewer.session.getResult.mock.calls.map((call) => call.arguments),
      [[{ loadCaseId: 1, kind: "displacement" }]],
    );
    const validateOld = t.mock.fn(() => {
      throw new Error("obsolete field");
    });
    reads.get(1).resolve(Object.defineProperty({}, "kind", { get: validateOld }));
    await flushReads();
    assert.equal(validateOld.mock.callCount(), 0);
    assert.equal(renderer.setResult.mock.callCount(), 0);
    assert.equal(changed.mock.callCount(), 3);
    assert.deepEqual(viewer.getResultLoadState(), {
      pendingLoadCaseId: 3,
      displayedLoadCaseId: null,
      failedLoadCaseId: null,
      pendingKind: "displacement",
      displayedKind: null,
      failedKind: null,
      error: null,
    });
    assert.equal(reads.has(2), false);
    const result = resultFor(3);
    reads.get(3).resolve(result);
    assert.deepEqual(await latest, result);
    assert.equal(metrics.maximum, 1);
    assert.equal(viewer.result, result);
    assert.equal(viewer.resultsState.loadCaseId, 3);
    assert.deepEqual(
      renderer.setResult.mock.calls.map((call) => call.arguments),
      [[result]],
    );
    assert.equal(viewer.recordResultsState.mock.callCount(), 1);
    assert.equal(changed.mock.callCount(), 4);
    assert.deepEqual(viewer.getResultLoadState(), {
      pendingLoadCaseId: null,
      displayedLoadCaseId: 3,
      failedLoadCaseId: null,
      pendingKind: null,
      displayedKind: "displacement",
      failedKind: null,
      error: null,
    });
  });

  it("queues quantity changes independently of the same case and preserves the latest kind", async () => {
    const { viewer, reads, renderer } = fixture;
    const obsolete = viewer.selectLoadCase(1);
    const forces = viewer.setResultKind("memberDiagram");
    assert.equal(viewer.getResultLoadState().pendingKind, "memberDiagram");
    reads.get(1).resolve(resultFor(1));
    await flushReads();
    assert.deepEqual(viewer.session.getResult.mock.calls.at(-1).arguments[0], {
      loadCaseId: 1,
      kind: "memberDiagram",
    });
    const field = {
      kind: "memberDiagram",
      loadCaseId: 1,
      components: memberComponents(["My"]),
      elements: [],
    };
    reads.get(1).resolve(field);
    assert.deepEqual(await forces, field);
    assert.deepEqual(await obsolete, null);
    assert.equal(viewer.resultsState.kind, "memberDiagram");
    assert.equal(viewer.resultsState.component, "My");
    assert.equal(viewer.resultsState.playing, false);
    assert.deepEqual(
      renderer.setResult.mock.calls.map((call) => call.arguments),
      [[field, viewer.memberDiagramOptions()]],
    );
  });

  it("keeps the prior field on force failure and retries the failed quantity", async () => {
    const { viewer, reads } = fixture;
    const initial = viewer.selectLoadCase(1);
    const displacement = resultFor(1);
    reads.get(1).resolve(displacement);
    await initial;
    const failed = viewer.setResultKind("memberDiagram");
    reads.get(1).reject(new Error("force read failed"));
    await failed;
    assert.equal(viewer.result, displacement);
    assert.equal(viewer.getResultLoadState().failedKind, "memberDiagram");
    const retry = viewer.retryLoadCase();
    assert.equal(viewer.session.getResult.mock.calls.at(-1).arguments[0].kind, "memberDiagram");
    reads.get(1).resolve({
      kind: "memberDiagram",
      loadCaseId: 1,
      components: memberComponents(["N"]),
      elements: [],
    });
    await retry;
    assert.equal(viewer.result.kind, "memberDiagram");
    assert.equal(viewer.resultsError, null);
  });

  it("rejects an otherwise valid field for a different case or quantity", async () => {
    const { viewer, reads } = fixture;
    const wrongCase = viewer.selectLoadCase(1);
    reads.get(1).resolve(resultFor(2));
    await wrongCase;
    assert.ok(viewer.resultsError.message.includes("different quantity or load case"));
    assert.equal(viewer.result, null);
    const wrongKind = viewer.setResultKind("memberDiagram");
    reads.get(1).resolve(resultFor(1));
    await wrongKind;
    assert.ok(viewer.resultsError.message.includes("different quantity or load case"));
    assert.equal(viewer.result, null);
  });

  it("keeps a pending quantity when stepping to another case", async () => {
    const { viewer, reads } = fixture;
    viewer.resultsState.loadCaseId = 1;
    const first = viewer.setResultKind("memberDiagram");
    const latest = viewer.selectLoadCase(2);
    reads.get(1).resolve({
      kind: "memberDiagram",
      loadCaseId: 1,
      components: memberComponents(["N"]),
      elements: [],
    });
    await flushReads();
    assert.deepEqual(viewer.session.getResult.mock.calls.at(-1).arguments[0], {
      loadCaseId: 2,
      kind: "memberDiagram",
    });
    reads.get(2).resolve({
      kind: "memberDiagram",
      loadCaseId: 2,
      components: memberComponents(["N"]),
      elements: [],
    });
    await latest;
    await first;
    assert.equal(viewer.resultsState.kind, "memberDiagram");
    assert.equal(viewer.resultsState.loadCaseId, 2);
  });

  it("keeps saved settings and the previous field when the renderer rejects new data", async (t) => {
    const { viewer, reads, renderer } = fixture;
    const initial = viewer.selectLoadCase(1);
    const displayed = resultFor(1);
    reads.get(1).resolve(displayed);
    await initial;
    const previous = viewer.getResultsState();
    renderer.setMemberDiagramOptions = t.mock.fn(() => {
      throw new Error("ordinate overflow");
    });
    assert.throws(
      () => viewer.setMemberDiagramOptions({ diagramScale: 1e300 }),
      (error) => error instanceof Error && error.message === "ordinate overflow",
    );
    assert.deepEqual(viewer.getResultsState(), previous);
    renderer.setResult.mock.mockImplementation(() => {
      throw new Error("cannot render field");
    });
    const failed = viewer.setResultKind("memberDiagram");
    reads.get(1).resolve({
      kind: "memberDiagram",
      loadCaseId: 1,
      components: memberComponents(["N"]),
      elements: [],
    });
    await failed;
    assert.equal(viewer.result, displayed);
    assert.deepEqual(viewer.resultsState, previous);
    assert.equal(viewer.resultsError.message, "cannot render field");
  });

  it("restores the force kind and options of a saved graphic and resets a later system graphic", async (t) => {
    const { viewer, reads, renderer } = fixture;
    renderer.setMemberDiagramOptions = t.mock.fn();
    const pending = viewer.applyGraphicResults({
      loadCaseId: 2,
      kind: "memberDiagram",
      component: "Mz",
      diagramScale: 0.002,
      diagramPlane: "z",
      diagramFlip: true,
      diagramLabels: false,
    });
    assert.equal(viewer.session.getResult.mock.calls.at(-1).arguments[0].kind, "memberDiagram");
    reads.get(2).resolve({
      kind: "memberDiagram",
      loadCaseId: 2,
      components: memberComponents(["N", "Mz"]),
      elements: [],
    });
    await pending;
    assert.deepEqual(renderer.setMemberDiagramOptions.mock.calls.at(-1).arguments[0], {
      component: "Mz",
      scale: 0.002,
      plane: "z",
      flip: true,
      filled: true,
      labels: false,
    });
    viewer.applyGraphicResults({});
    assert.equal(viewer.result, null);
    assert.equal(viewer.resultsState.kind, "displacement");
    assert.equal(viewer.resultsState.diagramScale, "auto");
  });

  it("keeps typed case identities distinct and rejects unavailable components", async () => {
    const { viewer, reads } = fixture;
    viewer.loadCases = [
      { id: 1, title: "Numeric" },
      { id: "1", title: "Named" },
    ];
    const selected = viewer.selectLoadCase("1", { kind: "memberDiagram" });
    assert.equal(viewer.session.getResult.mock.calls.at(-1).arguments[0].loadCaseId, "1");
    reads.get("1").resolve({
      kind: "memberDiagram",
      loadCaseId: "1",
      components: memberComponents(["N"]),
      elements: [],
    });
    await selected;
    assert.equal(viewer.result.loadCaseId, "1");
    assert.throws(
      () => viewer.setMemberDiagramOptions({ component: "Mz" }),
      (error) => error instanceof Error && /does not contain Mz/.test(error.message),
    );
    assert.equal(viewer.resultsState.component, "N");
  });

  it("shares an in-flight case and records only the latest caller's choice", async () => {
    const { viewer, reads } = fixture;
    const first = viewer.selectLoadCase(1);
    const same = viewer.selectLoadCase(1, { record: false });
    assert.equal(viewer.session.getResult.mock.callCount(), 1);
    const result = resultFor(1);
    reads.get(1).resolve(result);
    assert.deepEqual(await first, result);
    assert.deepEqual(await same, result);
    assert.equal(viewer.recordResultsState.mock.callCount(), 0);
  });

  it("reuses the running case when the latest choice returns to it", async () => {
    const { viewer, reads } = fixture;
    const first = viewer.selectLoadCase(1);
    const skipped = viewer.selectLoadCase(2);
    const latest = viewer.selectLoadCase(1);
    const result = resultFor(1);
    reads.get(1).resolve(result);
    assert.deepEqual(await first, null);
    assert.deepEqual(await skipped, null);
    assert.deepEqual(await latest, result);
    assert.equal(viewer.session.getResult.mock.callCount(), 1);
  });

  it("shares repeated choices of the pending case without starting another read", async () => {
    const { viewer, reads, metrics } = fixture;
    const first = viewer.selectLoadCase(1);
    const pending = viewer.selectLoadCase(2);
    const same = viewer.selectLoadCase(2);
    reads.get(1).resolve(resultFor(1));
    await flushReads();
    const result = resultFor(2);
    reads.get(2).resolve(result);
    assert.deepEqual(await first, null);
    assert.deepEqual(await pending, result);
    assert.deepEqual(await same, result);
    assert.equal(viewer.session.getResult.mock.callCount(), 2);
    assert.equal(metrics.maximum, 1);
  });

  it("ignores a superseded rejection and continues with the final case", async () => {
    const { viewer, reads, renderer } = fixture;
    const first = viewer.selectLoadCase(1);
    const latest = viewer.selectLoadCase(3);
    reads.get(1).reject(new Error("old case failed"));
    await flushReads();
    assert.equal(viewer.resultsError, null);
    assert.equal(renderer.setResult.mock.callCount(), 0);
    const result = resultFor(3);
    reads.get(3).resolve(result);
    assert.deepEqual(await first, null);
    assert.deepEqual(await latest, result);
  });

  it("reports a current failure and permits a subsequent retry", async (t) => {
    const { viewer, reads } = fixture;
    const previous = viewer.selectLoadCase(2);
    const displayed = resultFor(2);
    reads.get(2).resolve(displayed);
    await previous;
    const changed = t.mock.fn();
    viewer.onDidChangeResults(changed);
    const failed = viewer.selectLoadCase(1);
    assert.deepEqual(viewer.getResultLoadState(), {
      pendingLoadCaseId: 1,
      displayedLoadCaseId: 2,
      failedLoadCaseId: null,
      pendingKind: "displacement",
      displayedKind: "displacement",
      failedKind: null,
      error: null,
    });
    const error = new Error("case failed");
    reads.get(1).reject(error);
    assert.deepEqual(await failed, null);
    assert.equal(viewer.resultsError, error);
    assert.equal(changed.mock.callCount(), 2);
    assert.equal(viewer.result, displayed);
    assert.deepEqual(viewer.getResultLoadState(), {
      pendingLoadCaseId: null,
      displayedLoadCaseId: 2,
      failedLoadCaseId: 1,
      pendingKind: null,
      displayedKind: "displacement",
      failedKind: "displacement",
      error,
    });
    const retry = viewer.retryLoadCase();
    assert.deepEqual(viewer.getResultLoadState(), {
      pendingLoadCaseId: 1,
      displayedLoadCaseId: 2,
      failedLoadCaseId: null,
      pendingKind: "displacement",
      displayedKind: "displacement",
      failedKind: null,
      error: null,
    });
    const result = resultFor(1);
    reads.get(1).resolve(result);
    assert.deepEqual(await retry, result);
    assert.equal(viewer.resultsError, null);
    assert.equal(viewer.session.getResult.mock.callCount(), 3);
    assert.equal(changed.mock.callCount(), 4);
    assert.deepEqual(viewer.getResultLoadState(), {
      pendingLoadCaseId: null,
      displayedLoadCaseId: 1,
      failedLoadCaseId: null,
      pendingKind: null,
      displayedKind: "displacement",
      failedKind: null,
      error: null,
    });
  });

  it("reports validation errors only for the currently selected field", async () => {
    const { viewer, reads } = fixture;
    const latest = viewer.selectLoadCase(1);
    reads.get(1).resolve({ kind: "invalid" });
    assert.deepEqual(await latest, null);
    assert.ok(viewer.resultsError.message.includes('result.kind must be "displacement"'));
    assert.equal(viewer.result, null);
  });

  it("preserves controls changed while a field is pending and emits their settled state", async (t) => {
    const { viewer, reads, animation, renderer } = fixture;
    const latest = viewer.selectLoadCase(3);
    viewer.setDeformationScale(10);
    viewer.setAnimationPeriod(750);
    viewer.toggleAnimation();
    const changed = t.mock.fn(() => {
      assert.equal(viewer.resultsState.loadCaseId, 3);
      assert.equal(viewer.resultsState.playing, true);
      assert.equal(viewer.result.loadCaseId, 3);
      assert.equal(viewer.getResultLoadState().pendingLoadCaseId, null);
      assert.equal(viewer.getResultLoadState().displayedLoadCaseId, 3);
    });
    viewer.onDidChangeResults(changed);
    reads.get(3).resolve(resultFor(3));
    await latest;
    assert.ok(
      renderer.setDeformationScale.mock.calls.some((call) =>
        isDeepStrictEqual(call.arguments, [10]),
      ),
    );
    assert.ok(
      animation.setPeriod.mock.calls.some((call) => isDeepStrictEqual(call.arguments, [750])),
    );
    assert.equal(animation.start.mock.callCount(), 1);
    assert.equal(changed.mock.callCount(), 1);
  });

  it("clears the case immediately and never starts the obsolete pending read", async () => {
    const { viewer, reads, renderer } = fixture;
    const first = viewer.selectLoadCase(1);
    const pending = viewer.selectLoadCase(2);
    viewer.resultsError = new Error("previous error");
    viewer.toggleAnimation();
    assert.deepEqual(await viewer.selectLoadCase(null), null);
    assert.equal(viewer.resultsState.loadCaseId, null);
    assert.equal(viewer.resultsState.playing, false);
    assert.equal(viewer.resultsState.cyclePosition, null);
    assert.equal(viewer.resultsError, null);
    assert.deepEqual(
      renderer.setResult.mock.calls.map((call) => call.arguments),
      [[null]],
    );
    assert.deepEqual(viewer.getResultLoadState(), {
      pendingLoadCaseId: null,
      displayedLoadCaseId: null,
      failedLoadCaseId: null,
      pendingKind: null,
      displayedKind: null,
      failedKind: null,
      error: null,
    });
    reads.get(1).resolve(resultFor(1));
    await flushReads();
    assert.deepEqual(await first, null);
    assert.deepEqual(await pending, null);
    assert.equal(viewer.session.getResult.mock.callCount(), 1);
    assert.equal(viewer.result, null);
  });

  it("cancels queued results when a graphic has no load case", async () => {
    const { viewer, reads, renderer } = fixture;
    const first = viewer.selectLoadCase(1);
    const pending = viewer.selectLoadCase(2);
    assert.equal(viewer.applyGraphicResults({ scale: 100, playing: true }), null);
    reads.get(1).resolve(resultFor(1));
    await flushReads();
    assert.deepEqual(await first, null);
    assert.deepEqual(await pending, null);
    assert.equal(viewer.session.getResult.mock.callCount(), 1);
    assert.equal(viewer.resultsState.scale, 100);
    assert.equal(viewer.resultsState.playing, false);
    assert.deepEqual(
      renderer.setResult.mock.calls.map((call) => call.arguments),
      [[null]],
    );
  });

  it("settles pending callers on destruction and ignores the late completion", async (t) => {
    const { viewer, reads, renderer } = fixture;
    const first = viewer.selectLoadCase(1);
    const pending = viewer.selectLoadCase(2);
    viewer.destroy();
    assert.deepEqual(await first, null);
    assert.deepEqual(await pending, null);
    const validateLate = t.mock.fn(() => {
      throw new Error("closed");
    });
    reads.get(1).resolve(Object.defineProperty({}, "kind", { get: validateLate }));
    await flushReads();
    assert.equal(validateLate.mock.callCount(), 0);
    assert.equal(renderer.setResult.mock.callCount(), 0);
    assert.equal(viewer.session.getResult.mock.callCount(), 1);
    assert.equal(viewer.session.dispose.mock.callCount(), 1);
    assert.deepEqual(await viewer.selectLoadCase(3), null);
  });

  it("discards the old session's completion before reading the adopted session", async (t) => {
    const { viewer, reads, renderer } = fixture;
    const oldSession = viewer.session;
    const first = viewer.selectLoadCase(1);
    const queued = viewer.selectLoadCase(2);
    const nextRead = deferred();
    const session = {
      describe: async () => ({}),
      getGeometry: async () => viewer.geometry,
      getResult: t.mock.fn(() => nextRead.promise),
      dispose: t.mock.fn(),
    };
    // Scene loading is separate from the result queue. Adoption still uses its
    // real lifecycle method and must cancel every old selection immediately.
    t.mock.method(viewer, "load", () => {});
    assert.equal(viewer.adoptSession(session), true);
    assert.deepEqual(await first, null);
    assert.deepEqual(await queued, null);
    assert.equal(oldSession.dispose.mock.callCount(), 1);
    const latest = viewer.selectLoadCase(3);
    assert.equal(session.getResult.mock.callCount(), 0);
    const validateOld = t.mock.fn(() => {
      throw new Error("obsolete");
    });
    reads.get(1).resolve(Object.defineProperty({}, "kind", { get: validateOld }));
    await flushReads();
    assert.equal(validateOld.mock.callCount(), 0);
    assert.equal(renderer.setResult.mock.callCount(), 0);
    assert.equal(session.getResult.mock.callCount(), 1);
    const result = resultFor(3);
    nextRead.resolve(result);
    assert.deepEqual(await latest, result);
    assert.equal(viewer.result, result);
  });

  it("does not apply an old field to a replacement scene", async (t) => {
    const { viewer, reads, renderer } = fixture;
    const first = viewer.selectLoadCase(1);
    const replacement = { ...renderer, setResult: t.mock.fn() };
    viewer.renderer = replacement;
    const latest = viewer.selectLoadCase(3);
    const validateOld = t.mock.fn(() => {
      throw new Error("obsolete");
    });
    reads.get(1).resolve(Object.defineProperty({}, "kind", { get: validateOld }));
    await flushReads();
    assert.equal(validateOld.mock.callCount(), 0);
    assert.equal(renderer.setResult.mock.callCount(), 0);
    const result = resultFor(3);
    reads.get(3).resolve(result);
    assert.deepEqual(await first, null);
    assert.deepEqual(await latest, result);
    assert.deepEqual(
      replacement.setResult.mock.calls.map((call) => call.arguments),
      [[result]],
    );
  });

  it("discards a retried index from an adopted session before validation or restoring graphics", async (t) => {
    const { viewer, renderer } = fixture;
    const indexRead = deferred();
    viewer.description = { capabilities: { results: { loadCases: true, displacement: true } } };
    viewer.session.getLoadCases = t.mock.fn(() => indexRead.promise);
    viewer.graphics = [{ results: { loadCaseId: 3 } }];
    viewer.activeGraphicIndex = 0;
    const retried = viewer.retryLoadCase();
    const session = {
      describe: async () => ({}),
      getGeometry: async () => viewer.geometry,
      getResult: t.mock.fn(),
      dispose: t.mock.fn(),
    };
    t.mock.method(viewer, "load", () => {});
    viewer.adoptSession(session);
    const replacement = { ...renderer, setResult: t.mock.fn() };
    viewer.renderer = replacement;
    const loadCases = [{ id: 3, title: "New model", kind: "eigenmode" }];
    const result = resultFor(3);
    viewer.loadCases = loadCases;
    viewer.result = result;
    const changed = t.mock.fn();
    viewer.onDidChangeResults(changed);
    const validateOld = t.mock.fn(() => {
      throw new Error("obsolete index");
    });
    indexRead.resolve([Object.defineProperty({ title: "Old model" }, "id", { get: validateOld })]);
    assert.deepEqual(await retried, null);
    assert.equal(validateOld.mock.callCount(), 0);
    assert.equal(viewer.loadCases, loadCases);
    assert.equal(viewer.result, result);
    assert.equal(viewer.resultsError, null);
    assert.equal(replacement.setResult.mock.callCount(), 0);
    assert.equal(session.getResult.mock.callCount(), 0);
    assert.equal(changed.mock.callCount(), 0);
  });

  it("discards an index completed after destruction without validating or notifying", async (t) => {
    const { viewer } = fixture;
    const indexRead = deferred();
    viewer.description = { capabilities: { results: { loadCases: true, displacement: true } } };
    viewer.session.getLoadCases = t.mock.fn(() => indexRead.promise);
    const index = viewer.readLoadCases();
    const changed = t.mock.fn();
    viewer.onDidChangeResults(changed);
    viewer.destroy();
    const validateLate = t.mock.fn(() => {
      throw new Error("closed");
    });
    indexRead.resolve([
      Object.defineProperty({ title: "Late model" }, "id", { get: validateLate }),
    ]);
    assert.deepEqual(await index, null);
    assert.equal(validateLate.mock.callCount(), 0);
    assert.equal(changed.mock.callCount(), 0);
    assert.deepEqual(viewer.loadCases, []);
  });

  it("keeps the latest index retry when an earlier retry fails after it succeeded", async (t) => {
    const { viewer, reads } = fixture;
    const firstRead = deferred();
    const latestRead = deferred();
    viewer.description = { capabilities: { results: { loadCases: true, displacement: true } } };
    const requests = [firstRead.promise, latestRead.promise];
    viewer.session.getLoadCases = t.mock.fn(() => requests.shift());
    viewer.graphics = [{ results: { loadCaseId: 3 } }];
    viewer.activeGraphicIndex = 0;
    const first = viewer.retryLoadCase();
    const latest = viewer.retryLoadCase();
    latestRead.resolve([{ id: 3, title: "Latest index", kind: "eigenmode" }]);
    await flushReads();
    const result = resultFor(3);
    reads.get(3).resolve(result);
    assert.deepEqual(await latest, result);
    const changed = t.mock.fn();
    viewer.onDidChangeResults(changed);
    firstRead.reject(new Error("obsolete index failure"));
    assert.deepEqual(await first, null);
    assert.deepEqual(
      viewer.loadCases.map(({ id }) => id),
      [3],
    );
    assert.equal(viewer.result, result);
    assert.equal(viewer.resultsError, null);
    assert.equal(viewer.session.getResult.mock.callCount(), 1);
    assert.equal(changed.mock.callCount(), 0);
  });
});

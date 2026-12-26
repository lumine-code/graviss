const { describe, it } = require("node:test");
const { TestSession } = require("../support/test-model");
const { useViewer, waitForScene } = require("../support/viewer-fixture");
const assert = require("node:assert/strict");
const isCloseTo = require("../support/is-close-to");

describe("Graviss analysis and load cases", () => {
  const fixture = useViewer();

  // A little bridge with three cases, one of which is a mode shape. Node 3
  // moves in every case, so a scale and a colour both have something to say.
  function analysedModel() {
    return {
      id: "analysed",
      title: "Analysed",
      format: "Spec fixture",
      loadCases: [
        { id: 101, title: "self-weight", kind: "linear", hasResults: true },
        { id: 192, title: "dead-load", kind: "linear", hasResults: true },
        { id: 901, title: "1st mode", kind: "eigenmode", hasResults: true },
      ],
      createResult: (loadCaseId) => ({
        kind: "displacement",
        loadCaseId,
        components: 3,
        nodes: { ids: [3], values: [0, 0, loadCaseId === 901 ? -0.05 : -0.01] },
        extent: loadCaseId === 901 ? 0.05 : 0.01,
      }),
      createGeometry: () => ({
        nodes: [
          { id: 1, x: 0, y: 0, z: 0 },
          { id: 2, x: 6, y: 0, z: 0 },
          { id: 3, x: 12, y: 0, z: 0 },
        ],
        filterTypes: [{ id: "group", title: "Group", numeric: true }],
        elements: [
          {
            id: "B1",
            kind: "beam",
            number: 1,
            nodeIds: [1, 2],
            sectionId: "R",
            filterValues: { group: 1 },
          },
          {
            id: "B2",
            kind: "beam",
            number: 2,
            nodeIds: [2, 3],
            sectionId: "R",
            filterValues: { group: 2 },
          },
        ],
        sections: [{ id: "R", shape: { kind: "rectangle", width: 0.2, height: 0.4 } }],
        supports: [],
      }),
    };
  }

  async function analysedViewer() {
    const model = analysedModel();
    // With a document, because what is being shown of an analysis is something
    // a graphic holds rather than something a viewer merely remembers.
    const viewDocument = fixture.mainModule.createViewDocument({
      fallbackData: { graphics: [{}] },
    });
    const viewer = fixture.mainModule.createViewer(new TestSession(model), {
      title: model.title,
      viewDocument,
    });
    globalThis.attachToDOM(viewer.element);
    await waitForScene(viewer);
    return viewer;
  }

  it("reveals a saved result only after its complete first frame is ready", async (testContext) => {
    const model = analysedModel();
    const session = new TestSession(model);
    let releaseLoadCases;
    let releaseResult;
    session.getLoadCases = testContext.mock.fn(
      () =>
        new Promise((resolve) => {
          releaseLoadCases = resolve;
        }),
    );
    session.getResult = testContext.mock.fn(
      ({ loadCaseId }) =>
        new Promise((resolve) => {
          releaseResult = () => resolve(model.createResult(loadCaseId));
        }),
    );
    const viewDocument = fixture.mainModule.createViewDocument({
      fallbackData: { graphics: [{ results: { loadCaseId: 101 } }] },
    });
    const viewer = fixture.mainModule.createViewer(session, {
      title: model.title,
      viewDocument,
    });
    viewer.element.style.position = "absolute";
    viewer.element.style.inset = "0";
    globalThis.attachToDOM(viewer.element);
    try {
      await conditionPromise(
        () => viewer.renderer != null && typeof releaseLoadCases === "function",
        "the paused renderer to initialize",
      );
      const renderer = viewer.renderer;
      await conditionPromise(
        () => renderer.isViewportDrawable(),
        "the saved-result viewport to be visibly drawable",
      );
      const rendered = testContext.mock.method(renderer.canvasRenderer, "render");
      assert.equal(viewer.element.classList.contains("is-loading"), true);
      assert.equal(renderer.renderSuspended, true);
      assert.equal(rendered.mock.callCount(), 0);

      releaseLoadCases(model.loadCases);
      await conditionPromise(
        () => typeof releaseResult === "function",
        "the saved result read to begin",
      );
      // Geometry and camera are ready here, but showing them would be the
      // undeformed intermediate step that made opening a .grv file flicker.
      assert.equal(viewer.element.classList.contains("is-loading"), true);
      assert.equal(renderer.renderSuspended, true);
      assert.equal(rendered.mock.callCount(), 0);

      releaseResult();
      await conditionPromise(
        () => !viewer.element.classList.contains("is-loading"),
        "the complete saved graphic to be revealed",
      );
      assert.equal(renderer.renderSuspended, false);
      assert.equal(renderer.getDeformation().result.loadCaseId, 101);
      assert.ok(rendered.mock.callCount() > 0);
    } finally {
      viewer.destroy();
    }
  });

  it("lists what the analysis holds, and shows one case of it", async () => {
    const viewer = await analysedViewer();
    try {
      assert.equal(viewer.hasResults(), true);
      assert.deepEqual(
        viewer.getLoadCases().map(({ title }) => title),
        ["self-weight", "dead-load", "1st mode"],
      );
      // Nothing is being shown until something is asked for: opening a model
      // with results is not the same as reading six thousand records.
      assert.equal(viewer.result, null);
      assert.equal(viewer.renderer.getDeformation(), null);

      await viewer.selectLoadCase(101);
      assert.equal(viewer.result.loadCaseId, 101);
      assert.ok(isCloseTo(viewer.renderer.getDeformation().extent, 0.01, 9));
      // A load case is a real state of the structure, so it runs up from zero;
      // a mode shape has no sign, so it swings about it.
      assert.equal(viewer.getResultsState().cycle, null);
      assert.equal(viewer.renderer.getAnimation().cycle, "thereAndBack");

      await viewer.selectLoadCase(901);
      assert.ok(isCloseTo(viewer.renderer.getDeformation().extent, 0.05, 9));
      // No explicit choice was made, so changing from statics to a mode also
      // changes the inferred cycle.
      assert.equal(viewer.getResultsState().cycle, null);
      assert.equal(viewer.renderer.getAnimation().cycle, "pingPong");

      // A cycle the user actually chose is theirs to keep across cases.
      viewer.setAnimationCycle("thereAndBack");
      await viewer.selectLoadCase(901);
      assert.equal(viewer.getResultsState().cycle, "thereAndBack");
      viewer.setAnimationCycle("default");
      await viewer.selectLoadCase(901);
      assert.equal(viewer.getResultsState().cycle, null);
      assert.equal(viewer.renderer.getAnimation().cycle, "pingPong");

      // And a case nobody has is no case at all rather than an error.
      await viewer.selectLoadCase(404);
      assert.equal(viewer.getResultsState().loadCaseId, null);
    } finally {
      viewer.destroy();
    }
  });

  it("holds an amplification and an animation the graphic remembers", async () => {
    const viewer = await analysedViewer();
    try {
      await viewer.selectLoadCase(101);
      // Automatic until a user chooses one, and kept after.
      assert.equal(viewer.getResultsState().scale, "auto");
      assert.equal(viewer.renderer.getDeformation().automatic, true);
      viewer.setDeformationScale(100);
      assert.equal(viewer.renderer.getDeformation().automatic, false);
      assert.equal(viewer.renderer.getDeformation().scale, 100);

      viewer.toggleAnimation();
      assert.equal(viewer.getResultsState().playing, true);
      assert.equal(viewer.renderer.getAnimation().running, true);
      viewer.toggleAnimation();
      assert.equal(viewer.renderer.getAnimation().running, false);
      // No frame advanced between these clicks, so Pause keeps the full shape
      // which was displayed when Play began.
      assert.equal(viewer.renderer.getDeformation().phase, 1);

      viewer.toggleColorByDisplacement();
      assert.equal(viewer.renderer.colorByDisplacement, true);

      // Only what differs from the default is written down.
      assert.deepEqual(viewer.activeGraphic.results, {
        loadCaseId: 101,
        scale: 100,
        cyclePosition: 0.5,
        colorByDisplacement: true,
      });
    } finally {
      viewer.destroy();
    }
  });

  it("narrows the model and says so in the graphic", async () => {
    const viewer = await analysedViewer();
    try {
      const fill = viewer.renderer.pickables.find(
        (mesh) => mesh.userData.gravissColorKey === "element",
      );
      const id = viewer.addRule({ sign: "+", type: "@number", text: "1" });
      assert.equal(fill.count, 1);
      assert.deepEqual(viewer.activeGraphic.filter, {
        rules: [{ sign: "+", type: "@number", text: "1" }],
      });

      // Half an expression is not an expression yet, so the model stays where
      // it was rather than emptying while a user is still typing.
      viewer.updateRule(id, { text: "1-" });
      assert.equal(fill.count, 1);
      assert.equal(viewer.getFilterState().rules[0].text, "1");

      viewer.updateRule(id, { type: "group", text: "2" });
      assert.equal(fill.count, 1);
      assert.deepEqual(viewer.activeGraphic.filter, {
        rules: [{ sign: "+", type: "group", text: "2" }],
      });
      assert.deepEqual(viewer.elementCounts().get("beam"), { total: 2, shown: 1 });

      viewer.clearFilter();
      assert.equal(fill.count, 2);
      assert.equal("filter" in viewer.activeGraphic, false);
    } finally {
      viewer.destroy();
    }
  });

  it("gives each graphic its own case, its own scale and its own filter", async () => {
    const viewer = await analysedViewer();
    try {
      await viewer.selectLoadCase(101);
      viewer.setDeformationScale(50);
      viewer.addRule({ sign: "+", type: "@number", text: "1" });

      viewer.addGraphic();
      assert.equal(viewer.getResultsState().loadCaseId, null);
      assert.deepEqual(viewer.getFilterState().rules, []);
      assert.equal(viewer.renderer.getDeformation().result, null);
      await viewer.selectLoadCase(192);
      viewer.addRule({ sign: "+", type: "@number", text: "2" });

      viewer.activateGraphic(0);
      await conditionPromise(
        () => viewer.result?.loadCaseId === 101,
        "the first graphic's own case to come back",
      );
      assert.equal(viewer.getResultsState().scale, 50);
      assert.deepEqual(
        viewer.getFilterState().rules.map(({ text }) => text),
        ["1"],
      );
      // Coming back to a graphic is looking at it, not changing it.
      assert.equal(viewer.activeGraphic.results.loadCaseId, 101);
    } finally {
      viewer.destroy();
    }
  });
});

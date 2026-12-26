const { describe, beforeEach, afterEach, it } = require("node:test");
const assert = require("node:assert/strict");
const { FRAME_MODEL, TestSession } = require("../support/test-model");

describe("Graviss pane-item metadata", () => {
  let main, views;

  beforeEach(async () => {
    globalThis.attachToDOM(lumine.workspace.getElement());
    main = (await lumine.packages.activatePackage("graviss")).mainModule;
    views = [];
  });

  afterEach(async () => {
    for (const view of views) view.destroy();
    await lumine.packages.deactivatePackage("graviss");
  });

  const values = (sections, id) =>
    Object.fromEntries(
      (sections.find((section) => section.id === id)?.rows || []).map(({ id, value }) => [
        id,
        value,
      ]),
    );

  async function loadedView(t) {
    const model = {
      ...FRAME_MODEL,
      loadCases: [
        { id: 1, title: "Dead load", kind: "linear" },
        { id: 2, title: "First mode", kind: "eigenmode" },
      ],
    };
    const session = new TestSession(model);
    t.mock.method(session, "describe");
    t.mock.method(session, "getGeometry");
    t.mock.method(session, "getLoadCases");
    const viewDocument = main.createViewDocument({ fallbackData: model.viewDocument });
    const view = main.createViewer(session, { viewDocument });
    views.push(view);
    view.element.style.position = "absolute";
    view.element.style.inset = "0";
    globalThis.attachToDOM(view.element);
    await conditionPromise(() => !view.loading, "the model to finish loading");
    assert.notEqual(view.renderer, null);
    return { view, session, model };
  }

  it("inspects a new view without starting a model read or creating a renderer", async (t) => {
    const view = main.provideLauncher().create();
    views.push(view);
    await conditionPromise(() => !view.loading);
    t.mock.method(view, "load");
    t.mock.method(view.session, "describe");
    t.mock.method(view.session, "getGeometry");

    const metadata = view.getMetadata();
    assert.deepEqual(values(metadata, "graviss-view"), {
      title: "Untitled",
      state: "unmodified",
      graphics: 1,
      "active-graphic": "Graphic 1",
    });
    assert.deepEqual(
      metadata.map(({ id }) => id),
      ["graviss-view"],
    );
    assert.equal(view.renderer, null);
    assert.equal(view.load.mock.callCount(), 0);
    assert.equal(view.session.describe.mock.callCount(), 0);
    assert.equal(view.session.getGeometry.mock.callCount(), 0);
  });

  it("reports real loaded geometry and source details without another source request", async (t) => {
    const { view, session } = await loadedView(t);
    const before = [
      session.describe.mock.callCount(),
      session.getGeometry.mock.callCount(),
      session.getLoadCases.mock.callCount(),
    ];
    const metadata = view.getMetadata();
    assert.equal(values(metadata, "graviss-view").graphics, 3);
    assert.deepEqual(values(metadata, "graviss-model"), {
      title: FRAME_MODEL.title,
      id: "frame",
      source: "Spec fixture",
      "up-axis": "Z",
      handedness: "right",
      "load-cases": 2,
    });
    assert.deepEqual(values(metadata, "graviss-geometry"), {
      nodes: 15,
      elements: 18,
      members: 18,
      shells: 0,
      supports: 6,
      sections: 0,
    });
    assert.deepEqual(
      [
        session.describe.mock.callCount(),
        session.getGeometry.mock.callCount(),
        session.getLoadCases.mock.callCount(),
      ],
      before,
    );
  });

  it("invalidates changed graphics and result indexes while ignoring camera and result presentation", async (t) => {
    const { view, model } = await loadedView(t);
    const changed = t.mock.fn();
    const subscription = view.onDidChangeMetadata(changed);
    view.addGraphic();
    assert.ok(changed.mock.callCount() > 0);
    assert.equal(values(view.getMetadata(), "graviss-view").graphics, 4);
    changed.mock.resetCalls();
    view.updateCamera(view.renderer.captureCameraState());
    view.setDeformationScale(3);
    assert.equal(changed.mock.callCount(), 0);

    model.loadCases = [...model.loadCases, { id: 3, title: "Wind", kind: "linear" }];
    await view.readLoadCases();
    assert.ok(changed.mock.callCount() > 0);
    assert.equal(values(view.getMetadata(), "graviss-model")["load-cases"], 3);
    subscription.dispose();
    changed.mock.resetCalls();
    view.addGraphic();
    assert.equal(changed.mock.callCount(), 0);
  });

  it("honors cancellation and releases metadata observers when the view is destroyed", async (t) => {
    const view = main.provideLauncher().create();
    views.push(view);
    await conditionPromise(() => !view.loading);
    const controller = new AbortController();
    controller.abort();
    assert.throws(() => view.getMetadata({ signal: controller.signal }));
    const observer = view.onDidChangeMetadata(() => {});
    t.mock.method(observer, "dispose");
    view.destroy();
    assert.ok(observer.dispose.mock.callCount() > 0);
    assert.deepEqual(view.getMetadata(), []);
    assert.doesNotThrow(() => view.onDidChangeMetadata(() => {}).dispose());
  });
});

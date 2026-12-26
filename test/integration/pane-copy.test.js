const { describe, beforeEach, afterEach, it } = require("node:test");
const assert = require("node:assert/strict");
describe("Graviss pane copies", () => {
  let main, items, model, TestSession;

  beforeEach(async () => {
    globalThis.attachToDOM(lumine.workspace.getElement());
    main = (await lumine.packages.activatePackage("graviss")).mainModule;
    const support = require("../support/test-model");
    TestSession = support.TestSession;
    model = support.FRAME_MODEL;
    items = [];
  });

  afterEach(async () => {
    for (const item of items) item.destroy();
    await lumine.packages.deactivatePackage("graviss");
  });

  it("retains one document and session while independently rendering and closing each view", async (t) => {
    const session = new TestSession(model);
    t.mock.method(session, "dispose");
    const viewDocument = main.createViewDocument({ filePath: model.viewDocumentPath });
    const original = main.createViewer(session, {
      viewDocument,
      uri: model.viewDocumentPath,
      shellDeformationBackend: "cpu",
    });
    items.push(original);
    await lumine.workspace.open(original);
    await conditionPromise(() => original.renderer && !original.loading);
    const camera = original.renderer.captureCameraState();
    original.updateCamera(camera);
    const copy = original.copy();
    items.push(copy);
    assert.equal(copy.viewDocument, viewDocument);
    assert.equal(copy.session, session);
    assert.notEqual(copy.element, original.element);
    assert.equal(main.viewers.has(copy), true);
    await lumine.workspace.open(copy);
    await conditionPromise(() => copy.renderer && !copy.loading);
    assert.notEqual(copy.renderer, original.renderer);
    assert.deepEqual(copy.renderer.captureCameraState(), camera);
    const copiedCamera = copy.renderer.captureCameraState();
    original.renderer.camera.position.x += 10;
    original.renderer.notifyCameraChange();
    assert.deepEqual(copy.renderer.captureCameraState(), copiedCamera);
    original.destroy();
    assert.equal(session.dispose.mock.callCount(), 0);
    assert.equal(viewDocument.destroyed, false);
    assert.notEqual(copy.renderer.destroyed, true);
    copy.destroy();
    assert.equal(session.dispose.mock.callCount(), 1);
    assert.equal(viewDocument.destroyed, true);
  });

  it("rejects an aborted copy without retaining its shared source", () => {
    const session = new TestSession(model);
    const original = main.createViewer(session, { shellDeformationBackend: "cpu" });
    items.push(original);
    const controller = new AbortController();
    controller.abort();
    assert.throws(() => original.copy({ signal: controller.signal }));
    assert.equal(main.viewers.size, 1);
  });
});

const { beforeEach, afterEach } = require("node:test");
const { createRequire } = require("node:module");
const path = require("node:path");
const { FRAME_MODEL, TEST_MODELS, TestSession } = require("./test-model");

function registerModels(mainModule) {
  return mainModule.consumeGravissSource({
    id: "spec-models",
    createSession({ filePath }) {
      const model = TEST_MODELS.find(({ viewDocumentPath }) => viewDocumentPath === filePath);
      return model ? new TestSession(model) : null;
    },
  });
}

// Reacquire the package generation after each reset. Only tests that open
// fixture documents through the workspace need the source provider.
function useViewer({ models = false } = {}) {
  const fixture = {};
  beforeEach(async (t) => {
    globalThis.attachToDOM(lumine.workspace.getElement());
    const pack = await lumine.packages.activatePackage("graviss");
    fixture.mainModule = pack.mainModule;
    const currentRequire = createRequire(path.join(pack.path, "package.json"));
    fixture.GravissView = currentRequire("./lib/graviss-view");
    // GPU deformation and readback parity have a separate integration suite.
    const { GravissRenderer } = currentRequire("./lib/renderer");
    const create = GravissRenderer.create;
    t.mock.method(GravissRenderer, "create", (host, geometry, callbacks, options) =>
      create.call(GravissRenderer, host, geometry, callbacks, {
        ...options,
        shellDeformationBackend: "cpu",
      }),
    );
    if (models) fixture.provider = registerModels(fixture.mainModule);
  });

  afterEach(async () => {
    fixture.provider?.dispose();
    await lumine.packages.deactivatePackage("graviss");
  });

  return fixture;
}

async function waitForScene(viewer) {
  const failure = viewer.element.querySelector(".graviss-error");
  await conditionPromise(
    () => viewer.renderer != null || !failure.hidden,
    "the Three.js scene to initialize",
  );
  if (!viewer.renderer)
    throw new Error(viewer.element.querySelector(".graviss-error-message").textContent);
  return viewer.renderer;
}

async function openFrame() {
  const viewer = await lumine.workspace.open(FRAME_MODEL.viewDocumentPath, {
    searchAllPanes: true,
  });
  await waitForScene(viewer);
  return viewer;
}

function mountModel(mainModule, model) {
  const viewer = mainModule.createViewer(new TestSession(model), { title: model.title });
  globalThis.attachToDOM(viewer.element);
  return viewer;
}

function createFixtureViewer(mainModule, model, options = {}) {
  const viewDocument = mainModule.createViewDocument({
    filePath: model.viewDocumentPath,
    state: options.viewDocumentState,
    fallbackData: model.viewDocument,
  });
  const viewer = mainModule.createViewer(new TestSession(model), {
    uri: model.viewDocumentPath,
    title: model.title,
    restorable: true,
    viewDocument,
    activeGraphic: options.activeGraphic ?? viewDocument.getData().activeGraphic,
  });
  // A standalone fixture shares the test document with the workspace. Keep
  // it inside the viewport instead of appending it below the workspace.
  viewer.element.style.position = "absolute";
  viewer.element.style.inset = "0";
  return viewer;
}
module.exports = {
  useViewer,
  registerModels,
  waitForScene,
  openFrame,
  mountModel,
  createFixtureViewer,
};

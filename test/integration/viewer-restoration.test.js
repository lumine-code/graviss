const { describe, it } = require("node:test");
const { FRAME_MODEL, TestSession } = require("../support/test-model");
const { useViewer, registerModels } = require("../support/viewer-fixture");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

describe("Graviss restored documents and late sources", () => {
  const fixture = useViewer({ models: true });

  it("opens a hand-written document that repeats a graphic name", async () => {
    // The reported failure: a file written by hand names two graphics the same
    // and the whole document was refused, with the error thrown out of the
    // opener where nothing caught it, so clicking the file did nothing at all.
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), "graviss-by-hand-"));
    const viewPath = path.join(directory, "model.grv");
    fs.writeFileSync(
      viewPath,
      JSON.stringify({
        graphics: [
          { id: "overview", title: "First" },
          { id: "overview", title: "Second" },
        ],
        activeGraphic: "overview",
      }),
    );
    const providerDisposable = fixture.mainModule.consumeGravissSource({
      id: "by-hand",
      createSession: ({ filePath }) =>
        filePath === viewPath ? new TestSession(FRAME_MODEL) : null,
    });
    let item;
    try {
      item = await lumine.workspace.open(viewPath, { searchAllPanes: true });
      assert.equal(item instanceof fixture.GravissView, true);
      await conditionPromise(() => item.renderer != null, "the hand-written view to load");
      // A graphic is where it is, so both survive; the repeated alias picks the
      // first one wearing it, which is an answer rather than a refusal.
      assert.deepEqual(
        item.graphics.map(({ title }) => title),
        ["First", "Second"],
      );
      assert.equal(item.activeGraphicIndex, 0);
      // Nothing was posed, so the model is framed rather than restored, and the
      // file is left exactly as it was written.
      assert.equal(item.usesFittedCamera(), true);
      assert.equal(item.getFileState(), "unmodified");
    } finally {
      if (item) {
        const pane = lumine.workspace.paneForItem(item);
        if (pane) await pane.destroyItem(item, true);
        else item.destroy();
      }
      providerDisposable.dispose();
      await lumine.fileWatchClient.settlePendingTeardown();
      await fs.promises.rm(directory, {
        recursive: true,
        force: true,
        maxRetries: 20,
        retryDelay: 50,
      });
    }
  });

  it("loads a pane restored before its source package registered", async () => {
    // What restoring a window does: the panes are rebuilt first and the
    // packages' services are wired afterwards, so the viewer is built while
    // nothing can source it.
    fixture.provider.dispose();
    const restored = fixture.mainModule.deserialize({ uri: FRAME_MODEL.viewDocumentPath });
    assert.notEqual(restored, null);
    const error = restored.element.querySelector(".graviss-error");
    await conditionPromise(() => !error.hidden, "the missing source to be reported");
    assert.match(error.querySelector(".graviss-error-message").textContent, /No source provider/);
    assert.equal(restored.renderer, null);

    // The provider arrives moments later, and the pane that was waiting on it
    // loads without being closed and opened again.
    const unresolved = restored.session;
    fixture.provider = registerModels(fixture.mainModule);
    await conditionPromise(() => restored.renderer != null, "the restored pane to load");
    assert.equal(error.hidden, true);
    assert.notEqual(restored.session, unresolved);
    // The placeholder is closed behind it rather than left holding on.
    assert.equal(unresolved.disposed, true);

    // The camera the document held is what it comes back at, which is the
    // reason for reloading the pane rather than replacing it.
    assert.equal(restored.renderer.captureCameraState().projection, "perspective");
    restored.destroy();
  });

  it("opens a model source with a different basename from the error pane", async (testContext) => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), "graviss-open-source-"));
    const viewPath = path.join(directory, "[v] model.grv");
    const sourcePath = path.join(directory, "[c] main.cdb");
    fs.writeFileSync(viewPath, "{}\n");
    fs.writeFileSync(sourcePath, "");
    let createdSession = null;
    const createSession = testContext.mock.fn(({ viewDocument, filePath }) => {
      const source = viewDocument.getData().source;
      if (
        filePath !== viewPath ||
        typeof source !== "string" ||
        path.resolve(path.dirname(filePath), source) !== sourcePath
      ) {
        return null;
      }
      createdSession = new TestSession(FRAME_MODEL);
      return createdSession;
    });
    const registration = fixture.mainModule.consumeGravissSource({
      id: "spec-manual-source",
      createSession,
    });
    let viewer = null;

    try {
      viewer = await lumine.workspace.open(viewPath, { searchAllPanes: true });
      await viewer.viewDocument.whenWatcherReady();
      const error = viewer.element.querySelector(".graviss-error");
      await conditionPromise(() => !error.hidden, "the missing source to be reported");
      const unresolved = viewer.session;
      const open = error.querySelector('[data-action="open-model-source"]');
      const dialogResult = {
        canceled: false,
        filePaths: [sourcePath],
      };
      const showOpenDialog = testContext.mock.method(
        lumine.window,
        "showOpenDialog",
        async () => dialogResult,
      );

      assert.equal(open.textContent, "Open");
      assert.equal(open.dataset.command, "graviss:open-model-source");
      assert.deepEqual(await viewer.dispatchCommand(open.dataset.command), [true]);
      await conditionPromise(() => viewer.renderer != null, "the manually chosen source to load");

      globalThis.assertCalledWith(showOpenDialog, {
        title: "Open FEM Model Source",
        defaultPath: directory,
        properties: ["openFile"],
      });
      assert.equal(createSession.mock.callCount(), 2);
      assert.equal(viewer.session, createdSession);
      assert.notEqual(viewer.session, unresolved);
      assert.equal(unresolved.disposed, true);
      assert.equal(error.hidden, true);
      assert.deepEqual(viewer.viewDocument.getStoredData(), { source: "[c] main.cdb" });
      assert.deepEqual(JSON.parse(viewer.viewDocument.getSourceBuffer().getText()), {
        source: "[c] main.cdb",
      });
      assert.equal(viewer.getFileState(), "modified");

      const selectedSession = viewer.session;
      assert.equal(viewer.undo(), true);
      const undoneSession = viewer.session;
      assert.notEqual(undoneSession, selectedSession);
      assert.equal(selectedSession.disposed, true);
      assert.equal(viewer.renderer, null);
      assert.deepEqual(viewer.viewDocument.getStoredData(), {});
      assert.equal(viewer.getFileState(), "unmodified");

      assert.equal(viewer.redo(), true);
      assert.notEqual(viewer.session, undoneSession);
      assert.equal(undoneSession.disposed, true);
      assert.deepEqual(viewer.viewDocument.getStoredData(), { source: "[c] main.cdb" });
      assert.equal(viewer.getFileState(), "modified");
    } finally {
      registration.dispose();
      if (viewer) {
        const pane = lumine.workspace.paneForItem(viewer);
        if (pane) await pane.destroyItem(viewer, true);
        else if (!viewer.destroyed) viewer.destroy();
      }
      await lumine.fileWatchClient.settlePendingTeardown();
      await fs.promises.rm(directory, {
        recursive: true,
        force: true,
        maxRetries: 20,
        retryDelay: 50,
      });
    }
  });

  it("leaves an unresolved model alone when opening a source is cancelled", async (testContext) => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), "graviss-cancel-source-"));
    const viewPath = path.join(directory, "[v] model.grv");
    fs.writeFileSync(viewPath, "{}\n");
    let viewer = null;

    try {
      viewer = await lumine.workspace.open(viewPath, { searchAllPanes: true });
      await viewer.viewDocument.whenWatcherReady();
      const error = viewer.element.querySelector(".graviss-error");
      await conditionPromise(() => !error.hidden, "the missing source to be reported");
      const unresolved = viewer.session;
      const sourceText = viewer.viewDocument.getSourceBuffer().getText();
      const open = error.querySelector('[data-action="open-model-source"]');
      const dialogResult = {
        canceled: true,
        filePaths: [],
      };
      testContext.mock.method(lumine.window, "showOpenDialog", async () => dialogResult);

      assert.deepEqual(await viewer.dispatchCommand(open.dataset.command), [false]);
      assert.equal(viewer.session, unresolved);
      assert.equal(unresolved.disposed, false);
      assert.equal(viewer.renderer, null);
      assert.equal(error.hidden, false);
      assert.deepEqual(viewer.viewDocument.getStoredData(), {});
      assert.equal(viewer.viewDocument.getSourceBuffer().getText(), sourceText);
      assert.equal(viewer.getFileState(), "unmodified");
    } finally {
      if (viewer) {
        const pane = lumine.workspace.paneForItem(viewer);
        if (pane) await pane.destroyItem(viewer, true);
        else if (!viewer.destroyed) viewer.destroy();
      }
      await lumine.fileWatchClient.settlePendingTeardown();
      await fs.promises.rm(directory, {
        recursive: true,
        force: true,
        maxRetries: 20,
        retryDelay: 50,
      });
    }
  });

  it("leaves a viewer alone when a late provider cannot source it", async () => {
    fixture.provider.dispose();
    const restored = fixture.mainModule.deserialize({ uri: FRAME_MODEL.viewDocumentPath });
    const error = restored.element.querySelector(".graviss-error");
    await conditionPromise(() => !error.hidden, "the missing source to be reported");
    const unresolved = restored.session;

    // A provider that handles nothing here leaves the pane as it was.
    const idle = fixture.mainModule.consumeGravissSource({
      id: "spec-handles-nothing",
      createSession: () => null,
    });
    assert.equal(restored.session, unresolved);
    assert.equal(error.hidden, false);
    idle.dispose();

    // One that throws is reported on the pane it was asked about, and not out
    // of the registration that would carry it into another package's activate.
    const angry = fixture.mainModule.consumeGravissSource({
      id: "spec-throws",
      createSession() {
        throw new Error("The engineering database is unavailable.");
      },
    });
    assert.match(
      error.querySelector(".graviss-error-message").textContent,
      /database is unavailable/,
    );
    assert.equal(restored.session, unresolved);
    angry.dispose();
    restored.destroy();
  });
});

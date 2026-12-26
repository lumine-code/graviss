const { describe, it } = require("node:test");
const { FRAME_MODEL, TestSession, createFrameGeometry } = require("../support/test-model");
const {
  useViewer,
  waitForScene,
  openFrame,
  createFixtureViewer,
} = require("../support/viewer-fixture");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const isCloseTo = require("../support/is-close-to");

describe("Graviss document editing and persistence", () => {
  const fixture = useViewer({ models: true });

  it("returns to a graphic with the camera it holds now, not the one it opened with", async () => {
    const item = await openFrame();

    const original = item.renderer.captureCameraState();
    item.renderer.moveCamera("left");
    item.renderer.moveCamera("up");
    const moved = item.renderer.captureCameraState();
    assert.notDeepEqual(moved.position, original.position);

    item.switchGraphic(1);
    item.switchGraphic(-1);

    assert.equal(item.activeGraphic.title, "3D overview");
    assert.deepEqual(item.renderer.captureCameraState().position, moved.position);
    assert.deepEqual(item.renderer.captureCameraState().target, moved.target);
  });

  it("keeps every view setting per graphic across switches", async () => {
    const item = await openFrame();
    assert.equal(item.activeGraphic.title, "3D overview");

    // Give the first graphic a distinct state of every kind.
    item.toggleSectionRendering();
    item.setVisibility("nodes", false);
    item.setAppearance("midnight");
    assert.equal(item.isSectionRenderingEnabled(), false);

    // The second graphic keeps its own document state, untouched by the first.
    item.switchGraphic(1);
    assert.notEqual(item.activeGraphic.title, "3D overview");
    assert.equal(item.isSectionRenderingEnabled(), true);
    assert.equal(item.renderer.isSectionRendering(), true);
    assert.equal(
      item.element.querySelector('[data-action="toggle-sections"]').getAttribute("aria-pressed"),
      "true",
    );

    // Returning restores the first graphic's complete state.
    item.switchGraphic(-1);
    assert.equal(item.activeGraphic.title, "3D overview");
    assert.equal(item.isSectionRenderingEnabled(), false);
    assert.equal(item.renderer.isSectionRendering(), false);
    assert.equal(item.isVisible("nodes"), false);
    assert.equal(item.renderer.activeAppearance, "midnight");

    // The state lives in the document, so it survives serialization too.
    const graphic = item.viewDocument.getData().graphics.find(({ id }) => id === "overview");
    assert.equal(graphic.sectionRendering, false);
    assert.equal(graphic.visibility.nodes, false);
    assert.equal(graphic.appearance, "midnight");
  });

  async function openEditableModel(t, data) {
    const directory = fs.mkdtempSync(path.join(lumine.getConfigDirPath(), "graviss-model-"));
    const viewPath = path.join(directory, "model.grv");
    fs.writeFileSync(viewPath, JSON.stringify(data, null, 2) + "\n");
    const provider = fixture.mainModule.consumeGravissSource({
      id: "editable-frame",
      createSession: ({ filePath }) =>
        filePath === viewPath ? new TestSession(FRAME_MODEL) : null,
    });
    t.after(() => provider.dispose());
    const item = await lumine.workspace.open(viewPath, { searchAllPanes: true });
    await waitForScene(item);
    return { item, viewPath };
  }

  it("adds and deletes graphics from the toolbar, one document edit each", async (testContext) => {
    const { item } = await openEditableModel(testContext, {});
    const toolbar = item.element.querySelector(".graviss-toolbar");
    const counter = toolbar.querySelector(".graviss-graphic-counter");
    const previous = toolbar.querySelector('[data-action="previous-graphic"]');
    const next = toolbar.querySelector('[data-action="next-graphic"]');
    const add = toolbar.querySelector('[data-action="add-graphic"]');
    const remove = toolbar.querySelector('[data-action="delete-graphic"]');

    // A single-graphic document keeps every graphic control on screen; what
    // cannot be done yet is disabled rather than gone.
    assert.equal(item.element.querySelector(".graviss-graphic-actions").hidden, false);
    assert.equal(counter.textContent, "1/1");
    assert.equal(previous.disabled, true);
    assert.equal(next.disabled, true);
    assert.equal(add.disabled, false);
    assert.equal(remove.disabled, true);

    // Deleting the only graphic is refused with a reason, not performed.
    const warned = testContext.mock.method(lumine.notifications, "addWarning");
    assert.equal(item.deleteGraphic(), false);
    globalThis.assertCalledWith(warned, "Graviss cannot delete the only graphic", {
      detail: "A view keeps at least one graphic. Add another before deleting this one.",
    });

    // Adding writes one blank graphic after the active one and shows it. The
    // new graphic states nothing, so the file gains exactly two empty objects
    // and a position — everything else stays worked out.
    add.click();
    assert.equal(counter.textContent, "2/2");
    assert.equal(item.activeGraphic.title, "Graphic 2");
    assert.equal(item.getFileState(), "modified");
    assert.equal(previous.disabled, false);
    assert.equal(next.disabled, false);
    assert.equal(remove.disabled, false);
    assert.deepEqual(item.viewDocument.getStoredData(), { graphics: [{}, {}], activeGraphic: 1 });

    // Deleting takes the active graphic out; its neighbour takes its place.
    remove.click();
    assert.equal(counter.textContent, "1/1");
    assert.deepEqual(item.viewDocument.getStoredData().graphics, [{}]);
    assert.equal(item.viewDocument.getStoredData().activeGraphic, 0);
    assert.equal(remove.disabled, true);

    // Each edit is one undo step of the document.
    item.undo();
    assert.equal(counter.textContent, "2/2");
    assert.equal(item.activeGraphic.title, "Graphic 2");
    item.undo();
    assert.equal(counter.textContent, "1/1");
    assert.deepEqual(item.viewDocument.getStoredData(), {});
  });

  it("marks the canvas conflicted when the source is saved under pending edits", async (testContext) => {
    const { item, viewPath } = await openEditableModel(testContext, FRAME_MODEL.viewDocument);
    await item.viewDocument.whenWatcherReady();
    const editor = await lumine.workspace.open(viewPath, { opener: "text-editor" });
    assert.equal(item.getFileState(), "unmodified");

    // Camera moves make the canvas modified, exactly like typing in an editor.
    item.renderer.moveCamera("left");
    item.flushPendingCameraHistory();
    assert.equal(item.getFileState(), "modified");

    // Saving the source editor changes the file under those pending edits.
    const edited = JSON.parse(editor.getText());
    edited.title = "Edited on disk";
    editor.setText(`${JSON.stringify(edited, null, 2)}\n`);
    await editor.save();
    await conditionPromise(
      () => item.getFileState() === "conflicted",
      "the canvas to report the conflict",
    );

    assert.equal(item.getFileState(), "conflicted");
    assert.equal(item.serialize().viewDocument.fileState, "conflicted");

    // The pane save flow resolves the conflict the way it does for an editor:
    // it asks, cancel aborts the save, and overwrite commits the canvas state.
    lumine.config.set("core.promptOnSaveConflictedFile", true);
    const pane = lumine.workspace.paneForItem(item);
    const confirm = testContext.mock.method(pane.applicationDelegate, "confirm", async () => 1);
    let cancelled = null;
    await pane.saveItem(item).catch((error) => (cancelled = error));
    assert.ok(confirm.mock.callCount() > 0);
    assert.equal(cancelled?.constructor?.name, "SaveConflictedError");
    assert.equal(JSON.parse(fs.readFileSync(viewPath, "utf8")).title, "Edited on disk");
    assert.equal(item.getFileState(), "conflicted");

    confirm.mock.mockImplementation(async () => 0);
    await pane.saveItem(item);
    assert.equal(item.getFileState(), "unmodified");
    assert.equal(JSON.parse(fs.readFileSync(viewPath, "utf8")).title, FRAME_MODEL.title);

    // Deleting the file keeps the canvas open, like an editor tab, and one
    // plain save writes the document back to its previous path. The settled
    // state arrives with the file-state event, not with the raw filesystem check.
    const deleted = new Promise((resolve) => {
      const subscription = item.onDidChangeFileState((fileState) => {
        if (fileState !== "removed") return;
        subscription.dispose();
        resolve();
      });
    });
    fs.rmSync(viewPath);
    await deleted;
    assert.equal(item.getFileState(), "removed");
    assert.equal(lumine.workspace.paneForItem(item), pane);
    assert.equal(item.shouldPromptToSave(), true);

    await item.save();
    assert.equal(fs.existsSync(viewPath), true);
    assert.equal(item.getFileState(), "unmodified");
    assert.equal(JSON.parse(fs.readFileSync(viewPath, "utf8")).title, FRAME_MODEL.title);
  });

  it("serializes modified canvas state without prompting during window shutdown", async (testContext) => {
    const item = await openFrame();

    item.setAppearance("midnight");
    const stateStoreConnected = testContext.mock.method(
      lumine.stateStore,
      "isConnected",
      () => true,
    );

    assert.equal(item.shouldPromptToSave(), true);
    assert.equal(
      item.shouldPromptToSave({ windowCloseRequested: true, projectHasPaths: true }),
      false,
    );
    assert.equal(
      item.shouldPromptToSave({ windowCloseRequested: true, projectHasPaths: false }),
      true,
    );
    stateStoreConnected.mock.mockImplementation(() => false);
    assert.equal(
      item.shouldPromptToSave({ windowCloseRequested: true, projectHasPaths: true }),
      true,
    );

    stateStoreConnected.mock.mockImplementation(() => true);
    const serialized = item.serialize();
    assert.equal(serialized.viewDocument.fileState, "modified");
    assert.equal(serialized.viewDocument.data.graphics[0].appearance, "midnight");
    const restored = fixture.mainModule.deserialize(serialized);
    assert.equal(restored.getFileState(), "modified");
    assert.equal(restored.appearance, "midnight");
    restored.destroy();

    const fileState = testContext.mock.method(item, "getFileState", () => "conflicted");
    assert.equal(
      item.shouldPromptToSave({ windowCloseRequested: true, projectHasPaths: true }),
      true,
    );
    fileState.mock.mockImplementation(() => "removed");
    assert.equal(
      item.shouldPromptToSave({ windowCloseRequested: true, projectHasPaths: true }),
      true,
    );
    lumine.config.set("core.promptOnCloseDirtyBuffer", false);
    assert.equal(item.shouldPromptToSave(), false);
  });

  it("opens .grv file paths as deduplicated canvas items and restores them", async () => {
    const item = await lumine.workspace.open(FRAME_MODEL.viewDocumentPath, {
      searchAllPanes: true,
    });

    assert.equal(item instanceof fixture.GravissView, true);
    assert.equal(item.getURI(), FRAME_MODEL.viewDocumentPath);
    assert.equal(item.getPath(), FRAME_MODEL.viewDocumentPath);
    assert.equal(item.getTitle(), FRAME_MODEL.title);
    assert.equal(
      await lumine.workspace.open(FRAME_MODEL.viewDocumentPath, { searchAllPanes: true }),
      item,
    );

    const state = item.serialize();
    assert.equal(state.uri, FRAME_MODEL.viewDocumentPath);
    const restored = fixture.mainModule.deserialize(state);
    assert.equal(restored instanceof fixture.GravissView, true);
    assert.equal(restored.getURI(), FRAME_MODEL.viewDocumentPath);
    restored.destroy();
  });

  it("opens an empty .grv file as a fitted provider-backed canvas", async () => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), "graviss-empty-view-"));
    const viewPath = path.join(directory, "empty-model.grv");
    fs.writeFileSync(viewPath, "");
    const model = {
      id: "empty-model",
      title: "Provider model",
      format: "Spec fixture",
      createGeometry: createFrameGeometry,
    };
    const registration = fixture.mainModule.consumeGravissSource({
      id: "spec-empty-model",
      createSession: ({ filePath }) => (filePath === viewPath ? new TestSession(model) : null),
    });
    let item;

    try {
      item = await lumine.workspace.open(viewPath, { searchAllPanes: true });
      await conditionPromise(
        () => item.renderer != null || !item.element.querySelector(".graviss-error").hidden,
        "the empty Graviss view to initialize",
      );

      assert.equal(item instanceof fixture.GravissView, true);
      assert.notEqual(item.renderer, null);
      // A blank document names nothing, so the pane is named after its file
      // the way every other editor names one.
      assert.equal(item.getTitle(), "empty-model.grv");
      assert.equal(item.viewDocument.getData().title, undefined);
      assert.equal(item.viewDocument.isImplicit(), true);
      assert.equal(item.getFileState(), "unmodified");
      const fitted = item.renderer.modelScreenRect();
      assert.ok(isCloseTo(fitted.x + fitted.width / 2, 0.5, 1));
      assert.ok(isCloseTo(fitted.y + fitted.height / 2, 0.5, 1));
      assert.ok(Math.max(fitted.width, fitted.height) > 0.75);

      item.toggleVisibility("grid");
      assert.equal(item.viewDocument.isImplicit(), false);
      assert.equal(item.getFileState(), "modified");
      // Only what was touched reaches the file: no format, no version, no ids,
      // titles or camera Graviss worked out for itself.
      assert.deepEqual(JSON.parse(item.viewDocument.getSourceBuffer().getText()), {
        graphics: [{ visibility: { grid: true } }],
      });
    } finally {
      registration.dispose();
      if (item) await lumine.workspace.paneForItem(item)?.destroyItem(item, true);
      await lumine.fileWatchClient.settlePendingTeardown();
      await fs.promises.rm(directory, {
        recursive: true,
        force: true,
        maxRetries: 20,
        retryDelay: 50,
      });
    }
  });

  it("puts back every switch the graphic before it moved, not only the ones it names", async () => {
    const viewer = createFixtureViewer(fixture.mainModule, FRAME_MODEL);
    try {
      await waitForScene(viewer);
      // A graphic restores every switch the one before it moved, not only the
      // ones it names - one nobody restores is one left where the last graphic
      // had it.
      viewer.toggleVisibility("springs");
      viewer.toggleVisibility("localAxes");
      assert.equal(viewer.renderer.visibility.springs, false);
      assert.equal(viewer.renderer.visibility.localAxes, true);

      viewer.activateGraphic(1);
      assert.equal(viewer.renderer.visibility.springs, true);
      assert.equal(viewer.renderer.visibility.localAxes, false);

      viewer.activateGraphic(0);
      assert.equal(viewer.renderer.visibility.springs, false);
      assert.equal(viewer.renderer.visibility.localAxes, true);
    } finally {
      viewer.destroy();
    }
  });

  it("uses the last active graphic stored by the view document when reopening", () => {
    const first = createFixtureViewer(fixture.mainModule, FRAME_MODEL);
    first.activateGraphic(1);
    const viewDocumentState = first.serialize().viewDocument;
    first.destroy();

    const reopened = createFixtureViewer(fixture.mainModule, FRAME_MODEL, { viewDocumentState });
    assert.equal(reopened.activeGraphic.title, "Roof plan");
    assert.equal(reopened.serialize().viewDocument.data.activeGraphic, 1);
    reopened.destroy();
  });

  it("terminates pending state when a view becomes modified", async (testContext) => {
    const item = await lumine.workspace.open(FRAME_MODEL.viewDocumentPath, {
      pending: true,
      searchAllPanes: true,
    });
    const pane = lumine.workspace.paneForItem(item);
    const didTerminate = testContext.mock.fn();
    item.onDidTerminatePendingState(didTerminate);

    assert.equal(pane.getPendingItem(), item);
    assert.equal(item.getFileState(), "unmodified");

    item.activateGraphic(1);

    assert.equal(item.getFileState(), "modified");
    assert.equal(pane.getPendingItem(), null);
    assert.equal(didTerminate.mock.callCount(), 1);

    item.activateGraphic(2);
    assert.equal(didTerminate.mock.callCount(), 1);
  });

  it("routes Lumine undo and redo commands to the active view document", async () => {
    const item = await lumine.workspace.open(FRAME_MODEL.viewDocumentPath, {
      searchAllPanes: true,
    });

    assert.equal(item.activeGraphic.title, "3D overview");
    item.activateGraphic(1);
    assert.equal(item.activeGraphic.title, "Roof plan");
    assert.equal(item.canUndo(), true);

    lumine.commands.dispatch(item.element, "core:undo");
    assert.equal(item.activeGraphic.title, "3D overview");
    assert.equal(item.getFileState(), "unmodified");
    assert.equal(item.canRedo(), true);

    lumine.commands.dispatch(item.element, "core:redo");
    assert.equal(item.activeGraphic.title, "Roof plan");
    assert.equal(item.getFileState(), "modified");
  });

  it("keeps the canvas and Text Editor separate when opening the same view document", async () => {
    await lumine.packages.activatePackage("language-json");
    const filePath = FRAME_MODEL.viewDocumentPath;
    const canvas = await lumine.workspace.open(filePath, { searchAllPanes: true });
    const editor = await lumine.workspace.open(filePath, {
      opener: "text-editor",
      searchAllPanes: true,
    });
    assert.ok(canvas instanceof fixture.GravissView);
    assert.equal(lumine.workspace.isTextEditor(editor), true);
    assert.equal(editor.getGrammar().scopeName, "source.json");
    assert.equal(
      await lumine.workspace.open(filePath, { opener: "graviss", searchAllPanes: true }),
      canvas,
    );
    assert.equal(
      await lumine.workspace.open(filePath, { opener: "text-editor", searchAllPanes: true }),
      editor,
    );
  });
});

const { describe, beforeEach, afterEach, it } = require("node:test");
const assert = require("node:assert/strict");
const { isDeepStrictEqual } = require("node:util");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

describe("Graviss launcher provider", () => {
  let main, items, directory;

  beforeEach(async () => {
    globalThis.attachToDOM(lumine.workspace.getElement());
    main = (await lumine.packages.activatePackage("graviss")).mainModule;
    items = [];
    directory = fs.mkdtempSync(path.join(os.tmpdir(), "graviss-launcher-"));
  });

  afterEach(async () => {
    for (const item of items) item.destroy();
    await lumine.packages.deactivatePackage("graviss");
    await lumine.fileWatchClient.settlePendingTeardown();
    // Let pending I/O and IPC teardown progress between Windows retry attempts.
    await fs.promises.rm(directory, {
      recursive: true,
      force: true,
      maxRetries: 10,
      retryDelay: 50,
    });
  });

  function create() {
    const item = main.provideLauncher().create();
    items.push(item);
    return item;
  }

  it("creates an unopened center document without inventing a model", async (t) => {
    const pane = lumine.workspace.getActivePane();
    const activeItem = lumine.workspace.getActivePaneItem();
    const before = lumine.workspace.getPaneItems();
    const provider = main.provideLauncher();
    assert.equal(provider.id, "graviss");
    assert.equal(provider.label, "Graviss");
    const source = t.mock.fn();
    const registration = main.consumeGravissSource({ id: "spec-source", createSession: source });
    try {
      const item = create();
      await conditionPromise(() => !item.loading);
      assert.equal(item.getPath(), null);
      assert.equal(item.getTitle(), "Untitled");
      assert.equal(item.getFileState(), "unmodified");
      assert.equal(item.shouldPromptToSave(), false);
      assert.match(item.getSaveDialogOptions().defaultPath, /Untitled\.grv$/);
      assert.deepEqual(item.getAllowedLocations(), ["center"]);
      assert.equal(item.getDefaultLocation(), "center");
      assert.deepEqual(item.viewDocument.getStoredData(), {});
      assert.deepEqual(
        item.graphics.map(({ title }) => title),
        ["Graphic 1"],
      );
      assert.equal(item.renderer, null);
      assert.equal(item.description, null);
      assert.equal(item.geometry, null);
      assert.equal(
        item.element.querySelector(".graviss-error strong").textContent,
        "New Graviss View",
      );
      assert.equal(
        item.element.querySelector('[data-action="open-model-source"]').textContent,
        "Open Model Source…",
      );
      assert.equal(source.mock.callCount(), 0);
      assert.equal(lumine.workspace.paneForItem(item), undefined);
      assert.deepEqual(lumine.workspace.getPaneItems(), before);
      assert.equal(lumine.workspace.getActivePane(), pane);
      assert.equal(lumine.workspace.getActivePaneItem(), activeItem);
    } finally {
      registration.dispose();
    }
  });

  it("rejects cancellation before retaining a document or source session", () => {
    const controller = new AbortController();
    controller.abort();
    const before = main.viewers.size;
    assert.throws(() => main.provideLauncher().create({ signal: controller.signal }));
    assert.equal(main.viewers.size, before);
  });

  it("saves a new document through Save As and restores the saved path", async (t) => {
    const item = create();
    const filePath = path.join(directory, "analysis.grv");
    await lumine.workspace.open(item, { location: "center" });
    const pane = lumine.workspace.paneForItem(item);
    const saveAs = t.mock.method(pane, "saveItemAs", (current) => current.saveAs(filePath));

    await item.save();
    assert.ok(saveAs.mock.calls.some((call) => isDeepStrictEqual(call.arguments, [item])));
    assert.equal(item.getPath(), filePath);
    assert.equal(item.getURI(), filePath);
    assert.equal(item.getTitle(), "analysis.grv");
    assert.equal(item.getFileState(), "unmodified");
    assert.equal(fs.readFileSync(filePath, "utf8"), "");
    const restored = main.deserialize(item.serialize());
    items.push(restored);
    assert.equal(restored.getPath(), filePath);
    assert.equal(restored.getTitle(), "analysis.grv");
    assert.deepEqual(restored.viewDocument.getStoredData(), {});
    assert.equal(restored.viewDocument.isImplicit(), true);

    restored.viewDocument.update((data) => {
      data.title = "Saved view";
    });
    await restored.save();
    assert.deepEqual(JSON.parse(fs.readFileSync(filePath, "utf8")), { title: "Saved view" });
    const secondPath = path.join(directory, "copy.grv");
    await restored.saveAs(secondPath);
    assert.equal(restored.getPath(), secondPath);
    assert.deepEqual(JSON.parse(fs.readFileSync(secondPath, "utf8")), { title: "Saved view" });
  });

  it("restores an untouched new document without making it modified", () => {
    const item = create();
    const restored = main.deserialize(JSON.parse(JSON.stringify(item.serialize())));
    items.push(restored);

    assert.equal(restored.getPath(), null);
    assert.equal(restored.getFileState(), "unmodified");
    assert.equal(restored.shouldPromptToSave(), false);
    assert.equal(restored.viewDocument.isImplicit(), true);
    assert.deepEqual(restored.viewDocument.getStoredData(), {});
    assert.equal(restored.canUndo(), false);
  });

  it("marks user changes modified and returns to clean when they are undone", () => {
    const item = create();
    item.viewDocument.update((data) => {
      data.title = "Working view";
    });
    assert.equal(item.getFileState(), "modified");
    assert.equal(item.shouldPromptToSave(), true);
    assert.equal(item.undo(), true);
    assert.equal(item.getFileState(), "unmodified");
    assert.equal(item.shouldPromptToSave(), false);
    assert.equal(item.viewDocument.isImplicit(), true);
    assert.equal(item.redo(), true);
    assert.equal(item.getFileState(), "modified");
  });

  it("restores an unsaved document with its edits and undo history", () => {
    const item = create();
    item.viewDocument.update((data) => {
      data.title = "Working view";
    });
    const state = JSON.parse(JSON.stringify(item.serialize()));
    assert.equal(state.viewDocument.filePath, null);
    const restored = main.deserialize(state);
    items.push(restored);
    assert.equal(restored.getPath(), null);
    assert.equal(restored.getURI(), item.getURI());
    assert.equal(restored.getTitle(), "Working view");
    assert.deepEqual(restored.viewDocument.getStoredData(), { title: "Working view" });
    assert.equal(restored.getFileState(), "modified");
    assert.equal(restored.undo(), true);
    assert.deepEqual(restored.viewDocument.getStoredData(), {});
    assert.equal(restored.getFileState(), "unmodified");
    assert.equal(restored.shouldPromptToSave(), false);
    const undone = main.deserialize(JSON.parse(JSON.stringify(restored.serialize())));
    items.push(undone);
    assert.equal(undone.getFileState(), "unmodified");
    assert.equal(undone.redo(), true);
    assert.deepEqual(undone.viewDocument.getStoredData(), { title: "Working view" });
    assert.equal(undone.getFileState(), "modified");
    assert.equal(restored.redo(), true);
    assert.deepEqual(restored.viewDocument.getStoredData(), { title: "Working view" });
    assert.equal(restored.getFileState(), "modified");
  });

  it("shares a new document between pane copies and releases it after the final copy", async () => {
    const item = create();
    const viewDocument = item.viewDocument;
    const session = item.session;
    const copy = item.copy();
    items.push(copy);
    assert.equal(copy.viewDocument, viewDocument);
    assert.equal(copy.session, session);
    const filePath = path.join(directory, "shared.grv");
    await copy.saveAs(filePath);
    assert.equal(item.getPath(), filePath);
    assert.equal(item.getTitle(), "shared.grv");
    assert.equal(copy.getTitle(), "shared.grv");
    const copySession = copy.session;
    assert.equal(session.disposed, true);
    item.destroy();
    assert.equal(viewDocument.destroyed, false);
    assert.equal(copySession.disposed, false);
    copy.destroy();
    assert.equal(viewDocument.destroyed, true);
    assert.equal(copySession.disposed, true);
  });

  it("can choose a source before saving and persists its absolute reference", async (t) => {
    const item = create();
    await conditionPromise(() => !item.loading);
    const sourcePath = path.join(directory, "model.cdb");
    const session = {
      describe: () => new Promise(() => {}),
      getGeometry: t.mock.fn(),
      dispose: t.mock.fn(),
    };
    const createSession = t.mock.fn(() => session);
    const registration = main.consumeGravissSource({ id: "spec-model", createSession });
    const dialogResult = {
      canceled: false,
      filePaths: [sourcePath],
    };
    t.mock.method(lumine.window, "showOpenDialog", async () => dialogResult);
    try {
      const emptySession = item.session;
      assert.equal(await main.openModelSource(item), true);
      assert.ok(
        createSession.mock.calls.some((call) =>
          isDeepStrictEqual(call.arguments, [
            {
              viewDocument: item.viewDocument,
              filePath: null,
            },
          ]),
        ),
      );
      assert.deepEqual(item.viewDocument.getStoredData(), { source: sourcePath });
      assert.equal(item.session, session);
      assert.equal(emptySession.disposed, true);
      assert.equal(item.getPath(), null);
      const filePath = path.join(directory, "saved.grv");
      await item.saveAs(filePath);
      assert.deepEqual(JSON.parse(fs.readFileSync(filePath, "utf8")), { source: sourcePath });
      assert.equal(createSession.mock.calls.at(-1).arguments[0].filePath, filePath);
    } finally {
      registration.dispose();
    }
  });

  it("invalidates the previous service generation and closes its unopened items", async () => {
    const previous = main.provideLauncher();
    const item = create();
    const document = item.viewDocument;
    await lumine.packages.unloadPackage("graviss");
    assert.equal(item.destroyed, true);
    assert.equal(document.destroyed, true);
    assert.throws(
      () => previous.create(),
      (error) => error instanceof Error && /no longer active/.test(error.message),
    );
    main = (await lumine.packages.activatePackage("graviss")).mainModule;
    assert.throws(
      () => previous.create(),
      (error) => error instanceof Error && /no longer active/.test(error.message),
    );
    const replacement = create();
    assert.equal(main.viewers.has(replacement), true);
  });

  it("attaches the model-source chooser to a new view's auxiliary presentation", async (t) => {
    const item = create();
    const workspace = lumine.workspace;
    const extra = await workspace.openEditorWindow({ show: false });
    const mainDialog = t.mock.method(workspace.getMainWindow(), "showOpenDialog", () => {});
    const dialogResult = {
      canceled: true,
      filePaths: [],
    };
    const extraDialog = t.mock.method(extra, "showOpenDialog", async () => dialogResult);
    try {
      await workspace.open(item, {
        pane: extra.getEditorContainer().getActivePane(),
        activatePane: false,
        activateItem: false,
      });
      assert.equal(workspace.getWindowForElement(item.element), extra);
      assert.equal(await main.openModelSource(item), false);
      assert.deepEqual(
        extraDialog.mock.calls.map((call) => call.arguments),
        [
          [
            {
              title: "Open FEM Model Source",
              properties: ["openFile"],
            },
          ],
        ],
      );
      assert.equal(mainDialog.mock.callCount(), 0);
      assert.deepEqual(item.viewDocument.getStoredData(), {});
    } finally {
      await workspace.discardEditorWindows();
    }
  });
});

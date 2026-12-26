const { describe, beforeEach, afterEach, it } = require("node:test");
const assert = require("node:assert/strict");
const { isDeepStrictEqual } = require("node:util");
const path = require("node:path");

describe("Graviss pane identity", () => {
  let main, pane, view;

  beforeEach(async () => {
    globalThis.attachToDOM(lumine.workspace.getElement());
    main = (await lumine.packages.activatePackage("graviss")).mainModule;
    pane = lumine.workspace.getCenter().getActivePane();
    view = main.provideLauncher().create();
    pane.addItem(view);
    await conditionPromise(() => !view.loading);
  });

  afterEach(async () => {
    await lumine.packages.deactivatePackage("graviss");
    await lumine.fileWatchClient.settlePendingTeardown();
  });

  it("publishes the shared URI before the first title observer and uses it for later copies", (t) => {
    const workspace = lumine.workspace;
    const split = view.copy();
    pane.splitRight({ items: [split] });
    const oldURI = view.getURI();
    const oldSplitURI = split.getURI();
    const revision = split.getPaneItemRevision();
    const newURI = path.join(lumine.getConfigDirPath(), "renamed.grv");
    const changed = t.mock.fn();
    view.onDidChangeURI(changed);
    const snapshots = [];
    view.onDidChangeTitle(() => {
      snapshots.push(workspace.getPaneItemsForURI(newURI));
    });

    view.viewDocument.setPath(newURI);
    assert.deepEqual(
      changed.mock.calls.map((call) => call.arguments),
      [[{ oldURI, newURI }]],
    );
    assert.deepEqual(snapshots[0], [view, split]);
    assert.equal(workspace.getPaneItemForURI(oldURI), undefined);
    assert.equal(workspace.getPaneItemForURI(oldSplitURI), undefined);
    assert.equal(split.getURI(), newURI);
    assert.ok(split.getPaneItemRevision() > revision);
    const copy = split.copy();
    assert.equal(copy.getURI(), newURI);
    assert.equal(copy.serialize().uri, newURI);
    copy.destroy();
  });

  it("keeps a shared edit made while a single close decision is pending", async (t) => {
    lumine.config.set("core.promptOnCloseDirtyBuffer", true);
    const split = view.copy();
    pane.splitRight({ items: [split] });
    const document = view.getPaneItemDocument();
    assert.equal(split.getPaneItemDocument(), document);
    const updateTitle = (title) =>
      document.update((data) => {
        data.title = title;
      });
    const flush = t.mock.method(split, "flushPendingCameraHistory", () => {
      flush.mock.restore();
      updateTitle("Pending view edit");
    });
    assert.equal(view.shouldPromptToSave({ lastView: true }), true);
    assert.ok(flush.mock.callCount() > 0);
    const response = Promise.withResolvers();
    const confirm = t.mock.method(
      lumine.workspace.getMainWindow(),
      "confirm",
      () => response.promise,
    );
    const closing = lumine.workspace.getCenter().confirmClose();
    await conditionPromise(() => confirm.mock.callCount() > 0);
    updateTitle("Later edit");
    response.resolve(2);
    assert.equal(await closing, false);
    assert.equal(confirm.mock.callCount(), 1);
    assert.equal(view.shouldPromptToSave({ lastView: false }), false);
    assert.equal(split.shouldPromptToSave({ lastView: true }), true);
    await pane.destroyItem(view, true);
    assert.equal(split.getPaneItemDocument().getStoredData().title, "Later edit");
    assert.equal(split.getFileState(), "modified");
  });

  it("finds dock panels and refreshes the toolbar without enumerating unrelated tabs", (t) => {
    const filter = main.getFilterPanel();
    filter.show();
    const scan = t.mock.method(lumine.workspace, "getPaneItems");
    const lookup = t.mock.method(lumine.workspace, "getPaneItemForURI");
    view.updatePanelControls();
    assert.equal(filter.isShowing(), true);
    assert.ok(
      lookup.mock.calls.some((call) => isDeepStrictEqual(call.arguments, [filter.getURI()])),
    );
    assert.equal(scan.mock.callCount(), 0);
  });
});

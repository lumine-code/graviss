const path = require("node:path");

describe("Graviss pane identity", () => {
  let main, pane, view;

  beforeEach(async () => {
    jasmine.useRealClock();
    jasmine.attachToDOM(lumine.workspace.getElement());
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

  it("publishes the shared URI before the first title observer and uses it for later copies", () => {
    const workspace = lumine.workspace;
    const split = view.copy();
    pane.splitRight({ items: [split] });
    const oldURI = view.getURI();
    const oldSplitURI = split.getURI();
    const revision = split.getPaneItemRevision();
    const newURI = path.join(lumine.getConfigDirPath(), "renamed.grv");
    const changed = jasmine.createSpy("URI changed");
    view.onDidChangeURI(changed);
    const snapshots = [];
    view.onDidChangeTitle(() => {
      snapshots.push(workspace.getPaneItemsForURI(newURI));
    });

    view.viewDocument.setPath(newURI);
    expect(changed).toHaveBeenCalledOnceWith({ oldURI, newURI });
    expect(snapshots[0]).toEqual([view, split]);
    expect(workspace.getPaneItemForURI(oldURI)).toBeUndefined();
    expect(workspace.getPaneItemForURI(oldSplitURI)).toBeUndefined();
    expect(split.getURI()).toBe(newURI);
    expect(split.getPaneItemRevision()).toBeGreaterThan(revision);
    const copy = split.copy();
    expect(copy.getURI()).toBe(newURI);
    expect(copy.serialize().uri).toBe(newURI);
    copy.destroy();
  });

  it("keeps a shared edit made while a single close decision is pending", async () => {
    lumine.config.set("core.promptOnCloseDirtyBuffer", true);
    const split = view.copy();
    pane.splitRight({ items: [split] });
    const document = view.getPaneItemDocument();
    expect(split.getPaneItemDocument()).toBe(document);
    const updateTitle = (title) =>
      document.update((data) => {
        data.title = title;
      });
    const flush = spyOn(split, "flushPendingCameraHistory").and.callFake(() => {
      flush.and.callThrough();
      updateTitle("Pending view edit");
    });
    expect(view.shouldPromptToSave({ lastView: true })).toBeTrue();
    expect(flush).toHaveBeenCalled();
    const response = Promise.withResolvers();
    const confirm = spyOn(lumine.workspace.getMainWindow(), "confirm").and.returnValue(
      response.promise,
    );
    const closing = lumine.workspace.getCenter().confirmClose();
    await conditionPromise(() => confirm.calls.count() > 0);
    updateTitle("Later edit");
    response.resolve(2);
    expect(await closing).toBeFalse();
    expect(confirm).toHaveBeenCalledTimes(1);
    expect(view.shouldPromptToSave({ lastView: false })).toBeFalse();
    expect(split.shouldPromptToSave({ lastView: true })).toBeTrue();
    await pane.destroyItem(view, true);
    expect(split.getPaneItemDocument().getStoredData().title).toBe("Later edit");
    expect(split.getFileState()).toBe("modified");
  });

  it("finds dock panels and refreshes the toolbar without enumerating unrelated tabs", () => {
    const filter = main.getFilterPanel();
    filter.show();
    const scan = spyOn(lumine.workspace, "getPaneItems").and.callThrough();
    const lookup = spyOn(lumine.workspace, "getPaneItemForURI").and.callThrough();
    view.updatePanelControls();
    expect(filter.isShowing()).toBeTrue();
    expect(lookup).toHaveBeenCalledWith(filter.getURI());
    expect(scan).not.toHaveBeenCalled();
  });
});

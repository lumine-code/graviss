const { describe, it } = require("node:test");
const { FRAME_MODEL, TestSession, createFrameGeometry } = require("../support/test-model");
const { useViewer, waitForScene, createFixtureViewer } = require("../support/viewer-fixture");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

describe("Graviss source and navigation services", () => {
  const fixture = useViewer();

  it("consumes source providers and owns viewer creation itself", () => {
    const calls = [];
    const session = {
      async describe() {
        calls.push("describe");
        return {
          model: {
            id: "service-model",
            title: "Service Model",
            source: "Spec provider",
            coordinateSystem: { upAxis: "z" },
          },
          capabilities: { geometry: true },
        };
      },
      async getGeometry() {
        calls.push("getGeometry");
        return createFrameGeometry();
      },
      dispose() {
        calls.push("dispose");
      },
    };
    assert.equal(fixture.mainModule.provideGraviss, undefined);
    assert.equal(fixture.mainModule.registerSourceProvider, undefined);

    const viewer = fixture.mainModule.createViewer(session, { title: "Service Test" });
    assert.equal(viewer instanceof fixture.GravissView, true);
    assert.equal(viewer.getTitle(), "Service Test");
    assert.equal(viewer.serialize(), null);
    // The graphic controls stay on screen even here, where there is no
    // document to page through or edit; they are disabled instead of gone.
    assert.equal(viewer.element.querySelector(".graviss-graphic-actions").hidden, false);
    for (const action of ["previous-graphic", "next-graphic", "add-graphic", "delete-graphic"]) {
      assert.equal(viewer.element.querySelector(`[data-action="${action}"]`).disabled, true);
    }
    viewer.destroy();
    assert.equal(calls[0], "describe");
    assert.ok(calls.includes("dispose"));
  });

  it("rejects a malformed graviss.source provider", () => {
    assert.throws(
      () => fixture.mainModule.consumeGravissSource({ createSession() {} }),
      (error) => error instanceof Error && /provider\.id/.test(error.message),
    );
    assert.throws(
      () => fixture.mainModule.consumeGravissSource({ id: "broken" }),
      (error) => error instanceof Error && /createSession/.test(error.message),
    );
  });

  it("reloads the model when a source reports that it changed", async (testContext) => {
    let notify = null;
    const model = {
      id: "changing-model",
      title: "Changing model",
      format: "Spec fixture",
      createGeometry: createFrameGeometry,
    };
    const session = new TestSession(model);
    session.onDidChange = (callback) => {
      notify = callback;
      return { dispose: () => (notify = null) };
    };
    testContext.mock.method(session, "getGeometry");
    const viewer = fixture.mainModule.createViewer(session, { title: "Changing" });
    try {
      await conditionPromise(() => viewer.renderer, "the model to load");
      assert.equal(typeof notify, "function");
      const geometryReads = session.getGeometry.mock.callCount();

      // Every scope Graviss understands rebuilds the scene, and the camera the
      // view document holds survives the rebuild.
      notify({ scope: "geometry" });
      await conditionPromise(
        () => session.getGeometry.mock.callCount() > geometryReads,
        "the model to reload after a geometry change",
      );

      const geometryReloads = session.getGeometry.mock.callCount();
      notify({ scope: "all" });
      await conditionPromise(
        () => session.getGeometry.mock.callCount() > geometryReloads,
        "the model to reload after a whole-source change",
      );

      assert.throws(
        () => notify({ scope: "loadCases" }),
        (error) => error instanceof Error && /scope/.test(error.message),
      );
      assert.throws(
        () => notify({ scope: "everything" }),
        (error) => error instanceof Error && /scope/.test(error.message),
      );
    } finally {
      viewer.destroy();
    }
    assert.equal(notify, null);
  });

  it("provides named graphics to navigation-panel and activates selections", (testContext) => {
    const adapter = fixture.mainModule.provideNavigationAdapter();
    const viewer = createFixtureViewer(fixture.mainModule, FRAME_MODEL);
    const updates = [];

    assert.equal(adapter.handlesItem(viewer), true);
    assert.equal(adapter.handlesItem({}), false);
    const disposable = adapter.observeHeaders(viewer, (headers, options) => {
      updates.push({ headers, options });
    });

    assert.deepEqual(updates[0].options, { instant: true });
    assert.deepEqual(
      updates[0].headers.map(({ text }) => text),
      ["3D overview", "Roof plan", "Frame elevation"],
    );
    assert.equal(updates[0].headers.find(({ currentCount }) => currentCount === 1).graphicIndex, 0);

    testContext.mock.method(viewer, "focus", () => {});
    const dispatchCommand = testContext.mock.method(viewer, "dispatchCommand");
    assert.equal(adapter.navigateTo(viewer, updates[0].headers[1], { focus: false }), true);
    assert.ok(dispatchCommand.mock.callCount() > 0);
    const [commandName, detail] = dispatchCommand.mock.calls.at(-1).arguments;
    assert.equal(commandName, "graviss:activate-graphic");
    assert.equal(detail.graphicIndex, 1);
    assert.equal(detail.activated, true);
    assert.equal(viewer.activeGraphic.title, "Roof plan");
    assert.equal(viewer.focus.mock.callCount(), 0);
    assert.equal(
      updates.at(-1).headers.find(({ currentCount }) => currentCount === 1).graphicIndex,
      1,
    );

    assert.equal(adapter.navigateTo(viewer, updates[0].headers[2]), true);
    assert.equal(viewer.activeGraphic.title, "Frame elevation");
    assert.ok(viewer.focus.mock.callCount() > 0);
    assert.equal(adapter.navigateTo(viewer, { graphicIndex: 99 }), false);

    const updateCount = updates.length;
    disposable.dispose();
    viewer.activateGraphic(0);
    assert.equal(updates.length, updateCount);
    viewer.destroy();
  });

  it("shows source errors inside the pane", async (testContext) => {
    const session = {
      async describe() {
        throw new Error("The engineering database is unavailable.");
      },
      async getGeometry() {
        return createFrameGeometry();
      },
      dispose: testContext.mock.fn(),
    };
    const viewer = fixture.mainModule.createViewer(session);
    await conditionPromise(
      () => !viewer.element.querySelector(".graviss-error").hidden,
      "the model error to appear",
    );
    assert.ok(
      viewer.element
        .querySelector(".graviss-error-message")
        .textContent.includes("database is unavailable"),
    );
    viewer.destroy();
    assert.ok(session.dispose.mock.callCount() > 0);
  });

  it("can dispose before a source finishes loading", async (testContext) => {
    let releaseDescribe;
    const session = {
      describe: () => new Promise((resolve) => (releaseDescribe = resolve)),
      getGeometry: testContext.mock.fn(),
      dispose: testContext.mock.fn(),
    };
    const viewer = fixture.mainModule.createViewer(session);
    viewer.destroy();
    releaseDescribe({});
    await Promise.resolve();
    assert.equal(session.getGeometry.mock.callCount(), 0);
    assert.ok(session.dispose.mock.callCount() > 0);
  });

  it("names a tab after the file when the document names nothing", async () => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), "graviss-tab-title-"));
    const untitled = { ...FRAME_MODEL.viewDocument };
    delete untitled.title;
    const mainPath = path.join(directory, "main.grv");
    fs.writeFileSync(mainPath, `${JSON.stringify(untitled, null, 2)}\n`);
    const providerDisposable = fixture.mainModule.consumeGravissSource({
      id: "titled-models",
      createSession: ({ filePath }) =>
        path.extname(filePath) === ".grv" ? new TestSession(FRAME_MODEL) : null,
    });

    const viewers = [];
    let other;
    try {
      // Extension included, exactly as the editor writes it for the source of
      // the same file, so the icon is what tells the two tabs apart.
      const viewer = fixture.mainModule.createFileViewer(mainPath);
      viewers.push(viewer);
      assert.equal(viewer.getTitle(), "main.grv");
      assert.equal(viewer.getIconName(), "graph");
      await waitForScene(viewer);
      // Loading resolves the title again and must not talk itself into the
      // model's own name.
      assert.equal(viewer.getTitle(), "main.grv");

      // Nothing to be told apart from, so the tab stays as it is even when the
      // bar asks — which it does whenever the source of this very file is open.
      assert.equal(viewer.getLongTitle(), "main.grv");

      // A second render of a same-named file in another folder is the case that
      // does need it.
      other = fs.mkdtempSync(path.join(os.tmpdir(), "graviss-tab-title-"));
      const otherPath = path.join(other, "main.grv");
      fs.writeFileSync(otherPath, `${JSON.stringify(untitled, null, 2)}\n`);
      const opened = await lumine.workspace.open(mainPath, { searchAllPanes: true });
      viewers.push(opened);
      const sibling = await lumine.workspace.open(otherPath, { searchAllPanes: true });
      viewers.push(sibling);
      assert.equal(opened.getLongTitle(), `main.grv — ${path.basename(directory)}`);
      assert.equal(sibling.getLongTitle(), `main.grv — ${path.basename(other)}`);

      // A document that names itself keeps its name.
      const named = path.join(directory, "named.grv");
      fs.writeFileSync(named, `${JSON.stringify(FRAME_MODEL.viewDocument, null, 2)}\n`);
      const titled = fixture.mainModule.createFileViewer(named);
      viewers.push(titled);
      assert.equal(titled.getTitle(), FRAME_MODEL.viewDocument.title);
    } finally {
      for (const item of new Set(viewers)) {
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
      if (other)
        await fs.promises.rm(other, {
          recursive: true,
          force: true,
          maxRetries: 20,
          retryDelay: 50,
        });
    }
  });
});

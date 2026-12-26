const { describe, beforeEach, afterEach, it } = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { TextBuffer } = require("lumine");
const { TEST_MODELS: EXAMPLES } = require("../support/test-model");
const {
  GravissViewDocument,
  graphicAt,
  normalizeViewDocument,
  validateViewDocument,
} = require("../../lib/view-document");

describe("GravissViewDocument", () => {
  let document;
  let directory;
  let filePath;

  beforeEach(() => {
    directory = fs.mkdtempSync(path.join(os.tmpdir(), "graviss-view-document-"));
    filePath = path.join(directory, "model.grv");
    fs.writeFileSync(filePath, `${JSON.stringify(EXAMPLES[0].viewDocument, null, 2)}\n`);
  });

  afterEach(async () => {
    document?.destroy();
    await lumine.fileWatchClient.disposeAll();
    await fs.promises.rm(directory, {
      recursive: true,
      force: true,
      maxRetries: 20,
      retryDelay: 50,
    });
  });

  it("tracks edits, saves them, and emits Lumine file-item events", async () => {
    document = GravissViewDocument.load(filePath);
    const fileStates = [];
    const savedEvents = [];
    document.onDidChangeFileState((fileState) => fileStates.push(fileState));
    document.onDidSave((event) => savedEvents.push(event));

    document.update((data) => {
      data.activeGraphic = 1;
    });

    assert.equal(document.getFileState(), "modified");
    assert.equal(document.serialize().data.activeGraphic, 1);
    await document.save();

    assert.equal(document.getFileState(), "unmodified");
    assert.deepEqual(fileStates, ["modified", "unmodified"]);
    assert.deepEqual(savedEvents, [{ path: filePath }]);

    // Reordering two filter rules is a REAL change - the rules are applied in
    // order and the last one that names an element decides it - so swapping
    // them must stamp the document modified, not read as the same content.
    document.update((data) => {
      data.graphics[0].filter = {
        rules: [
          { sign: "+", type: "group", text: "11" },
          { sign: "-", type: "@kind", text: "truss" },
        ],
      };
    });
    await document.save();
    document.update((data) => {
      data.graphics[0].filter.rules.reverse();
    });
    assert.equal(document.getFileState(), "modified");
    assert.equal(JSON.parse(fs.readFileSync(filePath, "utf8")).activeGraphic, 1);
  });

  it("keeps populated new documents and explicitly restored file states dirty", () => {
    document = GravissViewDocument.restore({ data: { title: "Prepared view" } });
    assert.equal(document.getFileState(), "modified");
    assert.equal(document.isImplicit(), false);
    document.destroy();

    for (const fileState of ["modified", "conflicted", "removed"]) {
      document = GravissViewDocument.restore({ data: {}, fileState });
      assert.equal(document.getFileState(), fileState);
      document.destroy();
    }

    document = GravissViewDocument.restore({
      data: {},
      fileState: "modified",
      sourceHistory: { text: "{}\n" },
    });
    assert.equal(document.getSourceBuffer().getText(), "{}\n");
    assert.equal(document.getFileState(), "modified");
  });

  it("keeps its history buffer private and out of every editor registry", (testContext) => {
    const buildEditor = testContext.mock.method(lumine.workspace, "buildTextEditor");
    const registerEditor = testContext.mock.method(lumine.textEditors, "add");
    const paneItemsBefore = lumine.workspace.getPaneItems();
    const registeredEditorsBefore = lumine.textEditors.getEditors();

    document = GravissViewDocument.load(filePath);
    const sourceBuffer = document.getSourceBuffer();

    assert.equal(sourceBuffer instanceof TextBuffer, true);
    assert.equal(sourceBuffer.getPath(), filePath);
    assert.equal(document.getPath(), sourceBuffer.getPath());
    assert.equal(document.getFileState(), sourceBuffer.getFileState());
    assert.equal(buildEditor.mock.callCount(), 0);
    assert.equal(registerEditor.mock.callCount(), 0);
    assert.deepEqual(lumine.workspace.getPaneItems(), paneItemsBefore);
    assert.deepEqual(lumine.textEditors.getEditors(), registeredEditorsBefore);
    assert.equal(lumine.textEditors.roleFor(sourceBuffer), null);
  });

  it("opens blank files as clean implicit views and materializes JSON on the first change", async () => {
    fs.writeFileSync(filePath, " \r\n\t");
    document = GravissViewDocument.load(filePath);

    assert.equal(document.isImplicit(), true);
    assert.equal(document.getFileState(), "unmodified");
    assert.equal(document.getSourceBuffer().getText(), " \r\n\t");
    // What is read is whole: everything the file did not say, worked out.
    assert.partialDeepStrictEqual(document.getData(), { format: "graviss-view", version: 1 });
    assert.equal(document.getData().graphics.length, 1);
    assert.equal(document.getData().activeGraphic, 0);
    // A title is a name someone chose. A document made up for a blank file has
    // nobody to have chosen one, and the file's own name is not data.
    assert.equal("title" in document.getData(), false);
    // What is stored is only what was said, which for a blank file is nothing.
    assert.deepEqual(document.getStoredData(), {});

    document.update((data) => {
      const graphic = graphicAt(data, 0);
      graphic.visibility ||= {};
      graphic.visibility.grid = false;
    });

    assert.equal(document.isImplicit(), false);
    assert.equal(document.getFileState(), "modified");
    // The whole of what reaches the file is the one thing that was changed.
    // Everything else stays Graviss's to work out, so nothing else is written
    // down and nothing else can go stale against it.
    assert.deepEqual(JSON.parse(document.getSourceBuffer().getText()), {
      graphics: [{ visibility: { grid: false } }],
    });
    await document.save();
    assert.deepEqual(JSON.parse(fs.readFileSync(filePath, "utf8")), {
      graphics: [{ visibility: { grid: false } }],
    });
  });

  it("reads a document that says nothing and refuses one that says something wrong", () => {
    // Nothing has to be stated. The extension is what makes the file a view.
    fs.writeFileSync(filePath, "{}");
    document = GravissViewDocument.load(filePath);
    assert.equal(document.getData().graphics.length, 1);
    assert.deepEqual(document.getStoredData(), {});
    document.destroy();

    fs.writeFileSync(filePath, `{"format":"something-else"}`);
    assert.throws(
      () => GravissViewDocument.load(filePath),
      (error) => error instanceof Error && /format/.test(error.message),
    );

    fs.writeFileSync(filePath, `{"version":2}`);
    assert.throws(
      () => GravissViewDocument.load(filePath),
      (error) => error instanceof Error && /version/.test(error.message),
    );

    fs.writeFileSync(filePath, "not json");
    assert.throws(() => GravissViewDocument.load(filePath));
    document = null;
  });

  it("undoes, redoes, and branches normalized view-document changes", () => {
    document = GravissViewDocument.load(filePath);
    const restoredReasons = [];
    document.onDidRestoreHistory(({ reason }) => restoredReasons.push(reason));

    const sourceBuffer = document.getSourceBuffer();
    assert.equal(sourceBuffer instanceof TextBuffer, true);

    document.update((data) => {
      data.activeGraphic = 1;
    }, "active-graphic");
    assert.equal(JSON.parse(sourceBuffer.getText()).activeGraphic, 1);
    document.update((data) => {
      data.graphics[0].appearance = "midnight";
    }, "appearance");

    assert.equal(document.canUndo(), true);
    assert.equal(document.canRedo(), false);
    assert.equal(document.undo(), true);
    assert.equal(document.getData().activeGraphic, 1);
    assert.equal(document.getData().graphics[0].appearance, "cloud");
    assert.equal(document.undo(), true);
    assert.equal(document.getData().activeGraphic, 0);
    assert.equal(document.getFileState(), "unmodified");
    assert.equal(document.undo(), false);

    assert.equal(document.redo(), true);
    assert.equal(document.getData().activeGraphic, 1);
    document.update((data) => {
      data.graphics[1].visibility.grid = false;
    }, "visibility");

    assert.equal(document.canRedo(), false);
    assert.equal(document.redo(), false);
    assert.deepEqual(restoredReasons, ["undo", "undo", "redo"]);
  });

  it("tracks the saved revision through undo and redo and restores serialized history", async () => {
    document = GravissViewDocument.load(filePath);
    document.update((data) => {
      data.activeGraphic = 1;
    });
    await document.save();

    assert.equal(document.getFileState(), "unmodified");
    assert.equal(document.undo(), true);
    assert.equal(document.getFileState(), "modified");
    assert.equal(document.redo(), true);
    assert.equal(document.getFileState(), "unmodified");

    document.undo();
    const state = JSON.parse(JSON.stringify(document.serialize()));
    document.destroy();
    document = GravissViewDocument.restore(state);

    assert.equal(document.canUndo(), false);
    assert.equal(document.canRedo(), true);
    assert.equal(document.redo(), true);
    assert.equal(document.getData().activeGraphic, 1);
    assert.equal(document.getFileState(), "unmodified");
  });

  it("reloads external changes while the document is clean", async (testContext) => {
    document = GravissViewDocument.load(filePath);
    await waitForWatcher(document);
    const reloaded = testContext.mock.fn();
    document.onDidReload(reloaded);
    const diskData = clone(EXAMPLES[0].viewDocument);
    diskData.title = "Externally renamed view";
    fs.writeFileSync(filePath, JSON.stringify(diskData));

    await conditionPromise(
      () => document.getData().title === "Externally renamed view",
      "the native TextBuffer to reload the Graviss view",
    );

    assert.equal(document.getData().title, "Externally renamed view");
    assert.equal(document.getFileState(), "unmodified");
    assert.ok(reloaded.mock.callCount() > 0);
  });

  it("watches its backing file for external changes", async () => {
    document = GravissViewDocument.load(filePath);
    await waitForWatcher(document);
    const diskData = clone(EXAMPLES[0].viewDocument);
    diskData.title = "Updated through the file watcher";

    fs.writeFileSync(filePath, JSON.stringify(diskData));
    await conditionPromise(
      () => document.getData().title === "Updated through the file watcher",
      "the external Graviss view change to reload",
    );

    assert.equal(document.getFileState(), "unmodified");
  });

  it("keeps local edits and marks a conflict when disk changes overlap them", async (testContext) => {
    document = GravissViewDocument.load(filePath);
    await waitForWatcher(document);
    const conflicts = testContext.mock.fn();
    const warning = testContext.mock.method(lumine.notifications, "addWarning", () => {});
    const conflictDetected = new Promise((resolve) => {
      const subscription = document.onDidChangeFileState((fileState) => {
        if (fileState !== "conflicted") return;
        conflicts();
        subscription.dispose();
        resolve();
      });
    });
    document.update((data) => {
      data.graphics[0].appearance = "midnight";
    });
    const diskData = clone(EXAMPLES[0].viewDocument);
    diskData.title = "Changed by another program";
    fs.writeFileSync(filePath, JSON.stringify(diskData));

    await conflictDetected;

    assert.equal(document.getData().title, EXAMPLES[0].title);
    assert.equal(document.getData().graphics[0].appearance, "midnight");
    assert.equal(document.getFileState(), "conflicted");
    assert.ok(conflicts.mock.callCount() > 0);
    assert.equal(warning.mock.callCount(), 0);

    await document.save();
    assert.equal(document.getFileState(), "unmodified");
    assert.equal(JSON.parse(fs.readFileSync(filePath, "utf8")).graphics[0].appearance, "midnight");
  });

  it("does not report a conflict for a watcher event without a content change", async () => {
    document = GravissViewDocument.load(filePath);
    await waitForWatcher(document);
    document.update((data) => {
      data.graphics[0].visibility.nodes = false;
    });

    fs.writeFileSync(filePath, `${JSON.stringify(EXAMPLES[0].viewDocument, null, 2)}\n`);
    await new Promise((resolve) =>
      setTimeout(resolve, document.getSourceBuffer().fileChangeDelay + 250),
    );

    assert.equal(document.getFileState(), "modified");
  });

  it("forwards native path, deletion, and save state", async () => {
    document = GravissViewDocument.load(filePath);
    await waitForWatcher(document);
    const renamedPath = path.join(directory, "renamed.grv");
    const pathChanges = [];
    document.onDidChangePath((changedPath) => pathChanges.push(changedPath));

    await document.saveAs(renamedPath);
    assert.equal(document.getPath(), renamedPath);
    assert.deepEqual(pathChanges, [renamedPath]);
    await waitForWatcher(document);

    const deleted = new Promise((resolve) => {
      const subscription = document.onDidChangeFileState((fileState) => {
        if (fileState !== "removed") return;
        subscription.dispose();
        resolve();
      });
    });
    fs.rmSync(renamedPath);
    await deleted;
    assert.equal(document.getFileState(), "removed");

    document.update((data) => {
      data.title = "Recreated view";
    });
    assert.equal(document.getFileState(), "removed");

    await document.save();
    assert.equal(document.getPath(), renamedPath);
    assert.equal(document.getFileState(), "unmodified");
    assert.equal(fs.existsSync(renamedPath), true);
  });

  it("takes what a hand-written document can be read to mean", () => {
    // Position is the identity, so a repeated name is not a conflict — an `id`
    // is an alias, and the first graphic wearing it wins. This used to refuse
    // the whole document, which is how a file written by hand failed to open.
    const duplicate = clone(EXAMPLES[0].viewDocument);
    duplicate.graphics[1].id = duplicate.graphics[0].id;
    duplicate.activeGraphic = duplicate.graphics[0].id;
    assert.equal(normalizeViewDocument(duplicate).activeGraphic, 0);

    // An alias names a graphic without counting; a position names it without
    // naming it. Neither can be out of range once read.
    assert.equal(
      normalizeViewDocument({ ...clone(EXAMPLES[0].viewDocument), activeGraphic: "plan" })
        .activeGraphic,
      1,
    );
    const positions = { graphics: [{}, {}, {}] };
    assert.equal(normalizeViewDocument({ ...positions, activeGraphic: 2 }).activeGraphic, 2);
    assert.equal(normalizeViewDocument({ ...positions, activeGraphic: 9 }).activeGraphic, 2);
    assert.equal(normalizeViewDocument({ ...positions, activeGraphic: -3 }).activeGraphic, 0);
    assert.equal(normalizeViewDocument({ ...positions, activeGraphic: "nobody" }).activeGraphic, 0);
    assert.equal(normalizeViewDocument({ ...positions, activeGraphic: 1.5 }).activeGraphic, 0);

    // A value that cannot be read is replaced by what leaving it out would have
    // meant, rather than refusing to draw the model over it.
    const bad = normalizeViewDocument({
      graphics: [
        {
          title: "  ",
          id: 7,
          camera: { projection: "perspective", position: "over there" },
          appearance: "chartreuse",
          sectionRendering: "yes",
          scaleSpringsByStiffness: "yes",
          visibility: { grid: "off", axes: true },
          printRegion: { x: -1, y: 0, width: 4, height: 4 },
          filter: { rules: [{ sign: "x", type: "group", text: "11" }] },
          results: { loadCaseId: 101, scale: -3 },
        },
      ],
    });
    assert.equal(bad.graphics[0].title, "Graphic 1");
    assert.equal("id" in bad.graphics[0], false);
    assert.equal("camera" in bad.graphics[0], false);
    assert.equal("appearance" in bad.graphics[0], false);
    assert.equal("sectionRendering" in bad.graphics[0], false);
    assert.equal("scaleSpringsByStiffness" in bad.graphics[0], false);
    assert.equal("visibility" in bad.graphics[0], false);
    assert.equal("printRegion" in bad.graphics[0], false);
    // A whole block goes rather than the one field that could not be read: a
    // filter half applied is a model showing something nobody asked for.
    assert.equal("filter" in bad.graphics[0], false);
    assert.equal("results" in bad.graphics[0], false);

    // The two blocks a panel writes, kept as they were stated - IN ORDER,
    // because the rules are applied in turn and the last one that names an
    // element decides it. The expression is held verbatim rather than as
    // whatever it parsed to, because it is what the row has to show the user
    // again. `material` keeps a string expression alive so the named-value
    // grammar always has a case.
    const narrowed = normalizeViewDocument({
      graphics: [
        {
          scaleSpringsByStiffness: true,
          filter: {
            rules: [
              { sign: "+", type: "group", text: "11,12,21-29" },
              { sign: "-", type: "@number", kinds: ["shell"], text: "110001" },
              { sign: "+", type: "material", text: "C30" },
            ],
          },
          results: {
            loadCaseId: 101,
            scale: "auto",
            cycle: "pingPong",
            period: 1500,
            playing: true,
            colorByDisplacement: true,
          },
        },
      ],
    });
    assert.deepEqual(
      narrowed.graphics[0].filter.rules.map(({ type }) => type),
      ["group", "@number", "material"],
    );
    assert.deepEqual(narrowed.graphics[0].filter.rules[1], {
      sign: "-",
      type: "@number",
      kinds: ["shell"],
      text: "110001",
    });
    assert.equal(narrowed.graphics[0].results.scale, "auto");
    assert.equal(narrowed.graphics[0].results.playing, true);
    assert.equal(narrowed.graphics[0].scaleSpringsByStiffness, true);
    // An empty block is a block, and says nothing rather than being refused.
    assert.deepEqual(normalizeViewDocument({ graphics: [{ filter: {} }] }).graphics[0].filter, {});
    // The shape this replaced is refused whole rather than kept and misread:
    // the old block was a conjunction, and no list of ordered signed rules
    // means the same thing. Loud erasure beats a plausible wrong model.
    assert.equal(
      "filter" in
        normalizeViewDocument({
          graphics: [{ filter: { numbers: "1-10", facets: { group: [11] } } }],
        }).graphics[0],
      false,
    );
    // A rule over a kind the contract does not know is a rule nobody wrote.
    assert.equal(
      "filter" in
        normalizeViewDocument({
          graphics: [{ filter: { rules: [{ sign: "+", type: "g", kinds: ["girder"] }] } }],
        }).graphics[0],
      false,
    );
    // A cycle nobody implements is not a cycle. This includes the two removed
    // modes, so an older document falls back to the current automatic choice.
    for (const cycle of ["spin", "ramp", "sweep"]) {
      assert.equal(
        "results" in normalizeViewDocument({ graphics: [{ results: { cycle } }] }).graphics[0],
        false,
      );
    }

    // What it can be read to mean, it keeps.
    const good = normalizeViewDocument({
      graphics: [{ id: "plan", title: "Roof plan", appearance: "paper", sectionRendering: false }],
    });
    assert.partialDeepStrictEqual(good.graphics[0], {
      id: "plan",
      title: "Roof plan",
      appearance: "paper",
      sectionRendering: false,
    });

    // Graphics that are not graphics are not graphics, and a document with none
    // left still has the one that saying nothing means.
    assert.equal(normalizeViewDocument({ graphics: [null, 7, "x"] }).graphics.length, 1);
    assert.equal(normalizeViewDocument({ graphics: "no" }).graphics.length, 1);

    // The two things that still make a document unreadable rather than merely
    // incomplete, because reading them hopefully would be guessing.
    assert.throws(
      () => validateViewDocument({ format: "something-else" }),
      (error) => error instanceof Error && /format/.test(error.message),
    );
    assert.throws(
      () => validateViewDocument({ version: 2 }),
      (error) => error instanceof Error && /version/.test(error.message),
    );
    assert.throws(
      () => validateViewDocument([]),
      (error) => error instanceof Error && /must be an object/.test(error.message),
    );
    assert.deepEqual(validateViewDocument({}), {});
  });

  it("accepts cycle positions including both endpoints without inventing one for older views", () => {
    for (const cyclePosition of [0, 0.25, 0.5, 0.75, 1]) {
      const results = { loadCaseId: 101, cycle: "pingPong", cyclePosition, playing: false };
      assert.deepEqual(
        normalizeViewDocument({ graphics: [{ results }] }).graphics[0].results,
        results,
      );
    }
    const previous = { loadCaseId: 101, cycle: "thereAndBack", playing: false };
    assert.deepEqual(
      normalizeViewDocument({ graphics: [{ results: previous }] }).graphics[0].results,
      previous,
    );
    assert.equal("results" in normalizeViewDocument({}).graphics[0], false);
  });

  it("drops a results block with an invalid cycle position", () => {
    for (const cyclePosition of [-0.001, 1.001, "0.5", Number.NaN, Infinity]) {
      const normalized = normalizeViewDocument({
        graphics: [{ results: { loadCaseId: 101, cyclePosition } }],
      });
      assert.equal("results" in normalized.graphics[0], false);
    }
  });

  it("saves and restores the paused endpoint through document history", async () => {
    document = GravissViewDocument.load(filePath);
    const original = document.serialize().data;
    document.update((data) => {
      graphicAt(data, 0).results = {
        loadCaseId: 101,
        cycle: "pingPong",
        cyclePosition: 1,
        playing: false,
      };
    });
    assert.equal(document.getData().graphics[0].results.cyclePosition, 1);
    document.undo();
    assert.deepEqual(document.serialize().data, original);
    document.redo();
    await document.save();
    assert.equal(
      JSON.parse(fs.readFileSync(filePath, "utf8")).graphics[0].results.cyclePosition,
      1,
    );
    const saved = document.serialize().data;
    document.destroy();
    document = GravissViewDocument.load(filePath);
    assert.deepEqual(document.getData().graphics[0].results, saved.graphics[0].results);
    assert.equal(document.getFileState(), "unmodified");
  });

  it("keeps optional quick filters as strings without requiring provider metadata", () => {
    for (const quickFilter of ["", "G12-15;-Q1??1*", "GB12;ZZ9", " G12 - 15 ; - Q1??1* "]) {
      const normalized = normalizeViewDocument({ graphics: [{ quickFilter }] });
      assert.equal(normalized.graphics[0].quickFilter, quickFilter);
    }
    assert.equal("quickFilter" in normalizeViewDocument({ graphics: [{}] }).graphics[0], false);
  });

  it("drops a quick filter of the wrong type while retaining the graphic's other settings", () => {
    const filter = { rules: [{ sign: "+", type: "group", text: "12" }] };
    const results = { loadCaseId: 101, scale: 10 };
    for (const quickFilter of [12, true, [], {}, { text: "G12" }]) {
      const normalized = normalizeViewDocument({ graphics: [{ quickFilter, filter, results }] });
      assert.equal("quickFilter" in normalized.graphics[0], false);
      assert.deepEqual(normalized.graphics[0].filter, filter);
      assert.deepEqual(normalized.graphics[0].results, results);
    }
  });

  it("saves independent quick filters alongside panel rules and restores them through history", async () => {
    document = GravissViewDocument.load(filePath);
    const original = document.serialize().data;
    const filter = { rules: [{ sign: "+", type: "@number", text: "12-15" }] };
    document.update((data) => {
      graphicAt(data, 0).quickFilter = "G12-15;-Q1??1*";
      graphicAt(data, 0).filter = filter;
      graphicAt(data, 1).quickFilter = "GB12";
    });
    assert.equal(document.getData().graphics[0].quickFilter, "G12-15;-Q1??1*");
    assert.equal(document.getData().graphics[1].quickFilter, "GB12");
    document.undo();
    assert.deepEqual(document.serialize().data, original);
    document.redo();
    await document.save();
    const saved = JSON.parse(fs.readFileSync(filePath, "utf8"));
    assert.equal(saved.graphics[0].quickFilter, "G12-15;-Q1??1*");
    assert.deepEqual(saved.graphics[0].filter, filter);
    assert.equal(saved.graphics[1].quickFilter, "GB12");
    document.destroy();
    document = GravissViewDocument.load(filePath);
    assert.equal(document.getData().graphics[0].quickFilter, "G12-15;-Q1??1*");
    assert.deepEqual(document.getData().graphics[0].filter, filter);
    assert.equal(document.getData().graphics[1].quickFilter, "GB12");
    assert.equal(document.getFileState(), "unmodified");
  });
});

function clone(value) {
  return JSON.parse(JSON.stringify(value));
}

async function waitForWatcher(document) {
  await document.whenWatcherReady();
  await new Promise((resolve) => setTimeout(resolve, 150));
}

const { describe, beforeEach, afterEach, it } = require("node:test");
const assert = require("node:assert/strict");

const isCloseTo = require("../support/is-close-to");
const { FILTER_PANEL_URI } = require("../../lib/filter-panel");
const {
  CYCLE_LABELS,
  RESULTS_PANEL_URI,
  formatDisplacement,
  scaleForSlider,
  sliderForScale,
} = require("../../lib/results-panel");
const { TestSession } = require("../support/test-model");

// A little bridge with three cases and two groups, which is the least a panel
// needs to have something to say about every control it carries.
const ANALYSED_MODEL = {
  id: "analysed",
  title: "Analysed",
  format: "Spec fixture",
  loadCases: [
    { id: 101, title: "self-weight", kind: "linear", hasResults: true },
    { id: 192, title: "dead-load", kind: "linear", hasResults: true },
    { id: 901, title: "1st mode", kind: "eigenmode", hasResults: true },
  ],
  createResult: (loadCaseId) => ({
    kind: "displacement",
    loadCaseId,
    components: 3,
    nodes: { ids: [3], values: [0, 0, -0.01] },
    extent: 0.01,
  }),
  createGeometry: () => ({
    nodes: [
      { id: 1, x: 0, y: 0, z: 0 },
      { id: 2, x: 6, y: 0, z: 0 },
      { id: 3, x: 12, y: 0, z: 0 },
    ],
    filterTypes: [
      {
        id: "group",
        title: "Group",
        numeric: true,
        values: [
          { id: 1, title: "Deck" },
          { id: 2, title: "Piers" },
        ],
      },
    ],
    elements: [
      {
        id: "B1",
        kind: "beam",
        number: 1,
        nodeIds: [1, 2],
        sectionId: "R",
        filterValues: { group: 1 },
      },
      {
        id: "T1",
        kind: "truss",
        number: 2,
        nodeIds: [2, 3],
        sectionId: "R",
        filterValues: { group: 2 },
      },
    ],
    sections: [{ id: "R", shape: { kind: "rectangle", width: 0.2, height: 0.4 } }],
    supports: [],
  }),
};

const PLAIN_MODEL = {
  id: "plain",
  title: "Plain",
  format: "Spec fixture",
  createGeometry: () => ({
    nodes: [
      { id: 1, x: 0, y: 0, z: 0 },
      { id: 2, x: 6, y: 0, z: 0 },
    ],
    elements: [{ id: "B1", kind: "beam", number: 1, nodeIds: [1, 2], sectionId: "R" }],
    sections: [{ id: "R", shape: { kind: "rectangle", width: 0.2, height: 0.4 } }],
    supports: [],
  }),
};

const OTHER_ANALYSED_MODEL = {
  ...ANALYSED_MODEL,
  id: "other-analysed",
  title: "Other analysed",
  loadCases: [
    { id: 301, title: "wind", kind: "linear", hasResults: true },
    { id: 302, title: "temperature", kind: "linear", hasResults: true },
    { id: 903, title: "2nd mode", kind: "eigenmode", hasResults: true },
  ],
  createGeometry: () => {
    const geometry = ANALYSED_MODEL.createGeometry();
    geometry.filterTypes = [
      {
        id: "group",
        title: "Storey",
        numeric: true,
        values: [
          { id: 1, title: "Lower" },
          { id: 2, title: "Upper" },
        ],
      },
    ];
    return geometry;
  },
};

describe("the Graviss dock panels", () => {
  let mainModule;
  let viewer;

  beforeEach(async () => {
    globalThis.attachToDOM(lumine.workspace.getElement());
    const pack = await lumine.packages.activatePackage("graviss");
    mainModule = pack.mainModule;
  });

  afterEach(async () => {
    viewer = null;
    await lumine.packages.deactivatePackage("graviss");
  });

  async function openViewer(model) {
    const viewDocument = mainModule.createViewDocument({ fallbackData: { graphics: [{}] } });
    // The centre's pane, explicitly: opening a panel first leaves the dock's
    // pane active, and a viewer added there is a viewer the centre never sees.
    const pane = lumine.workspace.getCenter().getActivePane();
    viewer = mainModule.createViewer(new TestSession(model), {
      title: model.title,
      viewDocument,
    });
    pane.addItem(viewer);
    pane.activateItem(viewer);
    await conditionPromise(() => viewer.renderer != null, "the Three.js scene to initialize");
    return viewer;
  }

  it("opens each panel by URI and gives it a place in the dock", async () => {
    const filter = await lumine.workspace.open(FILTER_PANEL_URI);
    const results = await lumine.workspace.open(RESULTS_PANEL_URI);
    assert.equal(filter.getTitle(), "Filter");
    assert.equal(results.getTitle(), "Results");
    assert.equal(filter.getDefaultLocation(), "right");
    assert.deepEqual(filter.getAllowedLocations(), ["right", "left"]);
    assert.equal(results.getDefaultLocation(), "right");
    assert.deepEqual(results.getAllowedLocations(), ["right", "left"]);
    // One of each for the whole window: both follow whichever model is active,
    // so a second copy would be a second view of the same thing.
    assert.equal(await lumine.workspace.open(FILTER_PANEL_URI), filter);
    const filterState = { deserializer: "GravissFilterPanel" };
    const resultsState = { deserializer: "GravissResultsPanel" };
    assert.deepEqual(filter.serialize(), filterState);
    assert.deepEqual(results.serialize(), resultsState);
    assert.equal(lumine.deserializers.deserialize(filter.serialize()), filter);
    assert.equal(lumine.deserializers.deserialize(results.serialize()), results);

    await lumine.workspace.paneForItem(filter).destroyItem(filter);
    assert.equal(mainModule.filterPanel, null);
    const replacement = lumine.deserializers.deserialize(filterState);
    assert.notEqual(replacement, filter);
    assert.equal(mainModule.getFilterPanel(), replacement);
  });

  it("keeps panels deserialized before activation as the window singletons", async (t) => {
    await lumine.packages.deactivatePackage("graviss");
    const pack = lumine.packages.getLoadedPackage("graviss");
    mainModule = pack.mainModule;
    const activate = t.mock.method(mainModule, "activate");

    const filter = lumine.deserializers.deserialize({ deserializer: "GravissFilterPanel" });
    const results = lumine.deserializers.deserialize({ deserializer: "GravissResultsPanel" });
    // Workspace deserialization happens before the initial package batch. The
    // deserializer may construct its singleton panels, but the package's live
    // activate hook must wait for the normal bootstrap to finish.
    assert.equal(activate.mock.callCount(), 0);
    assert.equal(lumine.deserializers.deserialize(filter.serialize()), filter);
    assert.equal(lumine.deserializers.deserialize(results.serialize()), results);

    await lumine.packages.activatePackage("graviss");
    assert.equal(activate.mock.callCount(), 1);
    assert.equal(mainModule.getFilterPanel(), filter);
    assert.equal(mainModule.getResultsPanel(), results);
  });

  it("removes panels on deactivation and replaces an orphan left by an older generation", async () => {
    await lumine.workspace.open(FILTER_PANEL_URI);
    await lumine.workspace.open(RESULTS_PANEL_URI);
    await lumine.packages.deactivatePackage("graviss");
    assert.deepEqual(
      lumine.workspace
        .getPaneItems()
        .filter((item) => [FILTER_PANEL_URI, RESULTS_PANEL_URI].includes(item?.getURI?.())),
      [],
    );

    // This is the exact broken state produced by the old lifecycle: the pane
    // still owns a Results item whose view has already been destroyed, so it
    // can display stale DOM but has no live centre observer.
    const staleElement = document.createElement("div");
    staleElement.textContent = "stale model results";
    const stale = {
      element: staleElement,
      destroyed: false,
      getTitle: () => "Results",
      getURI: () => RESULTS_PANEL_URI,
      getAllowedLocations: () => ["right"],
      destroy() {
        this.destroyed = true;
        this.element.remove();
      },
    };
    const pane = lumine.workspace.getRightDock().getActivePane();
    pane.addItem(stale);
    pane.activateItem(stale);

    const pack = await lumine.packages.activatePackage("graviss");
    mainModule = pack.mainModule;
    const replacement = mainModule.getResultsPanel();
    assert.equal(stale.destroyed, true);
    assert.ok(!pane.getItems().includes(stale));
    assert.ok(pane.getItems().includes(replacement));
    assert.equal(pane.getActiveItem(), replacement);
    assert.equal(replacement.empty.textContent, "The active item is not supported.");
  });

  it("says why it is empty rather than merely going blank", async () => {
    const results = await lumine.workspace.open(RESULTS_PANEL_URI);
    // Nothing open at all.
    assert.equal(results.empty.hidden, false);
    assert.equal(results.empty.textContent, "The active item is not supported.");
    assert.equal(results.empty.matches("div.graviss-panel-empty.panel-empty-state"), true);
    assert.notEqual(
      results.empty.querySelector("background-tips > ul.centered.background-message"),
      null,
    );
    assert.equal(getComputedStyle(results.body).display, "none");

    // A model, but one that carries no analysis - which is the ordinary case,
    // and not an error to report.
    await openViewer(PLAIN_MODEL);
    assert.equal(results.viewer, viewer);
    assert.match(results.empty.textContent, /no analysis results/);
    assert.equal(results.body.hidden, true);
    assert.equal(getComputedStyle(results.body).display, "none");
    await results.show();
    results.element.style.height = "240px";
    results.element.style.width = "320px";
    const header = results.context.getBoundingClientRect();
    const empty = results.empty.getBoundingClientRect();
    const tips = results.empty.querySelector("background-tips").getBoundingClientRect();
    assert.equal(results.context.hidden, false);
    assert.ok(empty.height > 0);
    assert.ok(empty.top >= header.bottom);
    assert.ok(tips.top >= header.bottom);
    assert.ok(empty.bottom <= results.element.getBoundingClientRect().bottom);
  });

  it("keeps both panels loading until the model's list of load cases settles", async (t) => {
    const filter = mainModule.getFilterPanel();
    const results = mainModule.getResultsPanel();
    const loadCases = Promise.withResolvers();
    const session = new TestSession(ANALYSED_MODEL);
    const readCases = t.mock.method(session, "getLoadCases", () => loadCases.promise);
    const viewDocument = mainModule.createViewDocument({ fallbackData: { graphics: [{}] } });
    viewer = mainModule.createViewer(session, { viewDocument });
    const pane = lumine.workspace.getCenter().getActivePane();
    pane.addItem(viewer);
    pane.activateItem(viewer);
    filter.show();
    results.show();
    await conditionPromise(() => readCases.mock.callCount() > 0);

    for (const panel of [filter, results]) {
      assert.equal(panel.loader.hidden, false);
      assert.equal(panel.empty.hidden, true);
      assert.equal(panel.body.hidden, true);
    }
    const renderFilter = t.mock.method(filter, "render");
    const renderResults = t.mock.method(results, "render");
    loadCases.resolve(ANALYSED_MODEL.loadCases);
    await conditionPromise(() => viewer.modelPresentation.state === "ready");
    assert.equal(filter.loader.hidden, true);
    assert.equal(results.loader.hidden, true);
    assert.equal(renderFilter.mock.callCount(), 1);
    assert.equal(renderResults.mock.callCount(), 1);
    assert.equal(results.caseList.children.length, ANALYSED_MODEL.loadCases.length);
  });

  it("replaces loading with the model's failure in both panels", async (t) => {
    const session = new TestSession(ANALYSED_MODEL);
    t.mock.method(session, "getGeometry", async () => {
      throw new Error("Cannot read the model");
    });
    const viewDocument = mainModule.createViewDocument({ fallbackData: { graphics: [{}] } });
    viewer = mainModule.createViewer(session, { viewDocument });
    const pane = lumine.workspace.getCenter().getActivePane();
    pane.addItem(viewer);
    pane.activateItem(viewer);
    const filter = mainModule.getFilterPanel();
    const results = mainModule.getResultsPanel();
    await conditionPromise(() => viewer.modelPresentation.state === "error");

    for (const panel of [filter, results]) {
      assert.equal(panel.loader.hidden, true);
      assert.equal(panel.empty.hidden, false);
      assert.equal(panel.emptyMessage.textContent, "Cannot read the model");
    }
  });

  it("follows the model in the centre, and does not let go of it when clicked", async () => {
    const filter = await lumine.workspace.open(FILTER_PANEL_URI);
    await openViewer(ANALYSED_MODEL);
    assert.equal(filter.viewer, viewer);

    // Activating the panel changes the active pane item - it is one - so a
    // panel that followed the workspace rather than the centre would let go of
    // the model the moment it was clicked on.
    lumine.workspace.paneForItem(filter).activateItem(filter);
    assert.equal(filter.viewer, viewer);
  });

  it("names the model and graphic in both panels and returns focus from the context header", async () => {
    const filter = await lumine.workspace.open(FILTER_PANEL_URI);
    const results = await lumine.workspace.open(RESULTS_PANEL_URI);
    await openViewer(ANALYSED_MODEL);
    for (const panel of [filter, results]) {
      assert.equal(panel.contextModel.textContent, "Analysed");
      assert.equal(panel.contextGraphic.textContent, viewer.activeGraphic.title);
    }
    viewer.viewDocument.update((data) => {
      data.graphics[0].title = "Deck deformation";
    }, "rename-graphic");
    for (const panel of [filter, results])
      assert.equal(panel.contextGraphic.textContent, "Deck deformation");
    results.focus();
    results.context.querySelector("button").click();
    await conditionPromise(() => !results.isFocused(), "the context button to focus the model");
    assert.equal(lumine.workspace.getCenter().getActivePaneItem(), viewer);
  });

  it("follows the active item across tabs in the workspace centre", async () => {
    const filter = await lumine.workspace.open(FILTER_PANEL_URI);
    const results = await lumine.workspace.open(RESULTS_PANEL_URI);
    const analysed = await openViewer(ANALYSED_MODEL);
    const pane = lumine.workspace.paneForItem(analysed);
    analysed.applyFilterState({
      rules: [{ id: "shared", sign: "+", type: "group", text: "1" }],
    });
    analysed.setAnimationPeriod(1000);

    const otherDocument = mainModule.createViewDocument({ fallbackData: { graphics: [{}] } });
    const other = mainModule.createViewer(new TestSession(OTHER_ANALYSED_MODEL), {
      title: OTHER_ANALYSED_MODEL.title,
      viewDocument: otherDocument,
    });
    pane.addItem(other);
    await conditionPromise(() => other.renderer != null, "the second Three.js scene to initialize");
    other.applyFilterState(
      { rules: [{ id: "shared", sign: "+", type: "group", text: "2" }] },
      { record: false },
    );
    other.setAnimationPeriod(3000);

    // Keep the dock active while the centre changes underneath it. This is the
    // distinction that a global workspace observer misses, and a focused field
    // must not keep A's value or cached options once B becomes current.
    lumine.workspace.paneForItem(filter).activateItem(filter);
    filter.rows.get("shared").field.focus();
    results.previewTo(1);
    pane.activateItem(other);

    assert.equal(lumine.workspace.getActivePaneItem(), filter);
    assert.equal(lumine.workspace.getCenter().getActivePaneItem(), other);
    assert.equal(filter.viewer, other);
    assert.equal(results.viewer, other);
    assert.equal(results.previewIndex, null);
    assert.equal(results.previewTimer, null);
    assert.equal(results.caseList.children.length, OTHER_ANALYSED_MODEL.loadCases.length);
    assert.ok(results.caseList.children[0].textContent.includes("wind"));
    const otherRow = filter.rows.get("shared");
    assert.equal(otherRow.field.value, "2");
    assert.equal(otherRow.select.element.querySelector(".select-box-label").textContent, "Storey");

    pane.activateItem(analysed);
    assert.equal(lumine.workspace.getCenter().getActivePaneItem(), analysed);
    assert.equal(filter.viewer, analysed);
    assert.equal(results.viewer, analysed);
    assert.equal(results.caseList.children.length, ANALYSED_MODEL.loadCases.length);
    assert.equal(filter.rows.get("shared").field.value, "1");
    assert.equal(
      filter.rows.get("shared").select.element.querySelector(".select-box-label").textContent,
      "Group",
    );

    // Focused controls are normally protected from incidental rerenders. A
    // viewer switch is not incidental: the new model's value must win.
    lumine.workspace.paneForItem(results).activateItem(results);
    results.periodInput.focus();
    assert.equal(results.periodInput.value, "1");
    pane.activateItem(other);
    assert.equal(lumine.workspace.getActivePaneItem(), results);
    assert.equal(results.periodInput.value, "3");
    pane.activateItem(analysed);

    // Activating either dock tab changes the workspace's global active item,
    // but never which item is current in the centre.
    lumine.workspace.paneForItem(filter).activateItem(filter);
    assert.equal(filter.viewer, analysed);
    lumine.workspace.paneForItem(results).activateItem(results);
    assert.equal(results.viewer, analysed);
  });

  it("clears both panels as soon as a text editor becomes the active centre item", async () => {
    const filter = await lumine.workspace.open(FILTER_PANEL_URI);
    const results = await lumine.workspace.open(RESULTS_PANEL_URI);
    const analysed = await openViewer(ANALYSED_MODEL);
    const pane = lumine.workspace.paneForItem(analysed);
    assert.equal(filter.viewer, analysed);
    assert.equal(results.viewer, analysed);
    assert.equal(results.body.hidden, false);

    const editor = lumine.workspace.buildTextEditor();
    pane.addItem(editor);
    pane.activateItem(editor);
    pane.activate();

    assert.equal(lumine.workspace.getCenter().getActivePaneItem(), editor);
    assert.equal(lumine.workspace.getActivePaneItem(), editor);
    for (const panel of [filter, results]) {
      assert.equal(panel.viewer, null);
      assert.equal(panel.body.hidden, true);
      assert.equal(panel.empty.hidden, false);
      assert.equal(panel.empty.textContent, "The active item is not supported.");
    }
    assert.equal(results.caseList.children.length, 0);
    assert.equal(filter.rows.size, 0);

    // Returning to the model repopulates the same panel instances rather than
    // leaving them detached after the unsupported item.
    pane.activateItem(analysed);
    assert.equal(filter.viewer, analysed);
    assert.equal(results.viewer, analysed);
    assert.equal(results.body.hidden, false);
    await pane.destroyItem(editor, true);
  });

  it("follows the next centre item when the active viewer is destroyed", async () => {
    const filter = await lumine.workspace.open(FILTER_PANEL_URI);
    const results = await lumine.workspace.open(RESULTS_PANEL_URI);
    const first = await openViewer(ANALYSED_MODEL);
    const pane = lumine.workspace.paneForItem(first);
    const secondDocument = mainModule.createViewDocument({ fallbackData: { graphics: [{}] } });
    const second = mainModule.createViewer(new TestSession(OTHER_ANALYSED_MODEL), {
      title: OTHER_ANALYSED_MODEL.title,
      viewDocument: secondDocument,
    });
    pane.addItem(second);
    await conditionPromise(
      () => second.renderer != null,
      "the second Three.js scene to initialize",
    );
    pane.activateItem(first);

    first.destroy();

    assert.equal(lumine.workspace.getCenter().getActivePaneItem(), second);
    assert.equal(filter.viewer, second);
    assert.equal(results.viewer, second);
    assert.ok(results.caseList.children[0].textContent.includes("wind"));
  });

  it("clears both panels when the last centre viewer closes", async () => {
    const filter = await lumine.workspace.open(FILTER_PANEL_URI);
    const results = await lumine.workspace.open(RESULTS_PANEL_URI);
    const only = await openViewer(ANALYSED_MODEL);
    const pane = lumine.workspace.paneForItem(only);

    await pane.destroyItem(only, true);

    assert.equal(lumine.workspace.getCenter().getActivePaneItem(), undefined);
    for (const panel of [filter, results]) {
      assert.equal(panel.viewer, null);
      assert.equal(panel.body.hidden, true);
      assert.equal(panel.empty.hidden, false);
      assert.equal(panel.empty.textContent, "The active item is not supported.");
    }
  });

  // A row's controls, found by what they are rather than by position.
  function ruleRow(filter, index) {
    const row = filter.list.querySelectorAll(".graviss-rule-row")[index];
    const rowView = filter.rows.get(row.dataset.ruleId);
    return {
      row,
      sign: row.querySelector(".graviss-rule-sign"),
      swatch: row.querySelector(".graviss-rule-swatch"),
      select: rowView.select,
      field: row.querySelector(".graviss-rule-text"),
      count: row.querySelector(".graviss-rule-count"),
      remove: row.querySelector(".graviss-rule-remove"),
    };
  }

  function chooseSubject(filter, controls, title) {
    const subjects = filter.viewer.getFilterSubjects();
    const index = subjects.findIndex((subject) => subject.title === title);
    assert.ok(index >= 0);
    controls.select.setValue(String(index), { emit: true });
  }

  function typeExpression(controls, text) {
    controls.field.value = text;
    controls.field.dispatchEvent(new Event("input"));
  }

  it("narrows the model with a list of signed rules, and says what each one names", async () => {
    const filter = await lumine.workspace.open(FILTER_PANEL_URI);
    await openViewer(ANALYSED_MODEL);

    // Nothing narrowed is the whole model, and the seed row says so.
    assert.equal(filter.seed.textContent, "Showing the whole model.");
    assert.equal(filter.total.textContent, "2 of 2 elements");

    // A fresh row names no dimension, so adding it moves nothing.
    filter.body.querySelector(".graviss-add-rule").click();
    assert.equal(filter.list.querySelectorAll(".graviss-rule-row").length, 1);
    assert.equal(filter.total.textContent, "2 of 2 elements");
    assert.equal("filter" in viewer.activeGraphic, false);

    // Choosing a dimension and typing an expression narrows the model and
    // reaches the document in the shape a hand could have written.
    const first = ruleRow(filter, 0);
    chooseSubject(filter, first, "Number");
    typeExpression(first, "1");
    assert.equal(filter.total.textContent, "1 of 2 elements");
    assert.equal(first.count.textContent, "1");
    assert.deepEqual(viewer.activeGraphic.filter, {
      rules: [{ sign: "+", type: "@number", text: "1" }],
    });
    // Opening by adding starts from nothing, and the seed row says which.
    assert.equal(filter.seed.textContent, "Starting from nothing:");

    // An expression nobody can read says so on the row and changes nothing.
    typeExpression(first, "1-");
    assert.equal(first.field.classList.contains("graviss-invalid"), true);
    assert.equal(viewer.getFilterState().rules[0].text, "1");
    typeExpression(first, "1");
    assert.equal(first.field.classList.contains("graviss-invalid"), false);

    // The sign flips on its button, and a leading subtraction starts whole.
    first.sign.click();
    assert.equal(viewer.getFilterState().rules[0].sign, "-");
    assert.equal(filter.seed.textContent, "Starting from the whole model:");
    assert.equal(filter.total.textContent, "1 of 2 elements");

    // The x takes the rule out, and an empty list takes the key out of the file.
    first.remove.click();
    assert.equal(filter.list.querySelectorAll(".graviss-rule-row").length, 0);
    assert.equal("filter" in viewer.activeGraphic, false);
    assert.equal(filter.total.textContent, "2 of 2 elements");
  });

  it("offers the source's own dimensions without knowing what they mean", async () => {
    const filter = await lumine.workspace.open(FILTER_PANEL_URI);
    await openViewer(ANALYSED_MODEL);

    filter.body.querySelector(".graviss-add-rule").click();
    const first = ruleRow(filter, 0);
    await first.select.open();
    const titles = [...document.querySelectorAll(".select-box-option")].map(
      (option) => option.textContent,
    );
    first.select.close();
    // The two dimensions Graviss owns, the source's own by its declared title,
    // and the kind-narrowed variants this model can actually distinguish.
    assert.ok(titles.includes("Kind"));
    assert.ok(titles.includes("Number"));
    assert.ok(titles.includes("Group"));
    assert.ok(titles.includes("Group (trusses)"));

    chooseSubject(filter, first, "Group");
    typeExpression(first, "2");
    assert.deepEqual(viewer.activeGraphic.filter, {
      rules: [{ sign: "+", type: "group", text: "2" }],
    });
    assert.deepEqual(viewer.elementCounts().get("beam"), { total: 1, shown: 0 });
    assert.deepEqual(viewer.elementCounts().get("truss"), { total: 1, shown: 1 });

    // The kind-narrowed variant writes the kind into the rule rather than the
    // expression, which is the whole trick: the type id itself is never parsed.
    chooseSubject(filter, first, "Group (trusses)");
    {
      const actualFields = viewer.getFilterState().rules[0];
      assert.deepEqual(
        { type: actualFields.type, kinds: actualFields.kinds },
        { type: "group", kinds: ["truss"] },
      );
    }
    // And the swatch takes the renderer's own resolved colour for that kind, so
    // it cannot disagree with what is on screen.
    assert.equal(first.swatch.hidden, false);
    assert.ok(
      first.swatch.style.background.includes(
        String(viewer.renderer.colors.truss.getHexString())
          .match(/../g)
          .map((pair) => parseInt(pair, 16))
          .join(", "),
      ),
    );
  });

  it("reorders rules, and the order is the meaning", async () => {
    const filter = await lumine.workspace.open(FILTER_PANEL_URI);
    await openViewer(ANALYSED_MODEL);

    // "Everything but group 2" then "and the trusses back".
    const dropId = viewer.addRule({ sign: "-", type: "group", text: "2" });
    viewer.addRule({ sign: "+", type: "@kind", text: "truss" });
    assert.equal(filter.total.textContent, "2 of 2 elements");

    // The other way round the truss arrives first and group 2 takes it away.
    viewer.moveRule(dropId, 1);
    assert.deepEqual(
      viewer.getFilterState().rules.map(({ sign }) => sign),
      ["+", "-"],
    );
    assert.equal(filter.seed.textContent, "Starting from nothing:");
    assert.equal(filter.total.textContent, "0 of 2 elements");

    // Reordering from the keyboard finds the row that holds focus.
    const second = ruleRow(filter, 1);
    second.field.focus();
    lumine.commands.dispatch(second.field, "graviss:move-rule-up");
    assert.deepEqual(
      viewer.getFilterState().rules.map(({ sign }) => sign),
      ["-", "+"],
    );
    assert.equal(filter.total.textContent, "2 of 2 elements");
    // The row that moved is the same element it was, still holding focus.
    assert.equal(document.activeElement, second.field);
  });

  it("reorders rules by dragging the grip", async () => {
    const filter = await lumine.workspace.open(FILTER_PANEL_URI);
    await openViewer(ANALYSED_MODEL);
    viewer.applyFilterState({
      rules: [
        { sign: "+", type: "@kind", text: "beam" },
        { sign: "+", type: "@kind", text: "truss" },
      ],
    });

    const rows = () => [...filter.list.querySelectorAll(".graviss-rule-row")];
    const [first, second] = rows();

    // The drag starts on the grip and carries the rule's own id under the
    // panel's own type - which is also what gates dragover, read from `items`
    // because that is the half of a DataTransfer a synthetic event can carry.
    const dataTransfer = {
      data: {},
      setData(key, value) {
        this.data[key] = String(value);
      },
      getData(key) {
        return this.data[key];
      },
      get items() {
        return Object.keys(this.data).map((type) => ({ type }));
      },
    };
    const dragstart = new MouseEvent("dragstart", { bubbles: true, cancelable: true });
    Object.defineProperty(dragstart, "dataTransfer", { value: dataTransfer });
    first.querySelector(".graviss-rule-grip").dispatchEvent(dragstart);
    assert.equal(dataTransfer.getData("graviss-filter-rule-event"), first.dataset.ruleId);

    // Dropped below the midpoint of the second row, the first rule lands after
    // it - and the order is the meaning, so the state says so too.
    const rect = second.getBoundingClientRect();
    const drop = new MouseEvent("drop", {
      bubbles: true,
      cancelable: true,
      clientY: rect.bottom + 1,
    });
    Object.defineProperty(drop, "dataTransfer", { value: dataTransfer });
    second.dispatchEvent(drop);

    assert.deepEqual(
      viewer.getFilterState().rules.map(({ text }) => text),
      ["truss", "beam"],
    );
    assert.equal(rows()[0], second);
    assert.equal(rows()[1], first);
  });

  it("keeps a rule whose dimension this model has not got, and says so", async () => {
    const filter = await lumine.workspace.open(FILTER_PANEL_URI);
    await openViewer(ANALYSED_MODEL);

    viewer.applyFilterState({
      rules: [
        { sign: "+", type: "storey", text: "3" },
        { sign: "+", type: "@kind", text: "truss" },
      ],
    });
    const first = ruleRow(filter, 0);
    // The rule names nothing here, still holds its place in the fold, and the
    // dropdown shows the stored id rather than quietly rewriting the rule.
    assert.equal(first.row.classList.contains("graviss-rule-unresolved"), true);
    assert.ok(
      first.select.element.querySelector(".select-box-label").textContent.includes("storey"),
    );
    assert.equal(first.count.textContent, "0");
    assert.equal(filter.total.textContent, "1 of 2 elements");
    // And it survives a round trip through the document untouched.
    assert.deepEqual(viewer.activeGraphic.filter.rules[0], {
      sign: "+",
      type: "storey",
      text: "3",
    });
  });

  it("keeps the caret in a rule while the rest of the workspace changes", async () => {
    const filter = await lumine.workspace.open(FILTER_PANEL_URI);
    await openViewer(ANALYSED_MODEL);

    filter.body.querySelector(".graviss-add-rule").click();
    const first = ruleRow(filter, 0);
    chooseSubject(filter, first, "Number");
    first.field.focus();
    typeExpression(first, "12");
    first.field.setSelectionRange(1, 1);

    // A toolbar toggle re-renders this panel through the same event a filter
    // change does, and must not rebuild the row out from under the typing.
    viewer.toggleVisibility("grid");
    assert.equal(document.activeElement, first.field);
    assert.equal(first.field.value, "12");
    assert.equal(first.field.selectionStart, 1);
  });

  it("recounts rules only when the model selection changes", async (t) => {
    const filter = await lumine.workspace.open(FILTER_PANEL_URI);
    await openViewer(ANALYSED_MODEL);
    const id = viewer.addRule({ sign: "+", type: "group", text: "1" });
    const subject = viewer.subjectForRule(viewer.getFilterState().rules[0]);
    const read = t.mock.method(subject, "read");
    viewer.toggleVisibility("grid");
    viewer.setDeformationScale(100);
    viewer.getRuleCounts();
    assert.equal(read.mock.callCount(), 0);
    assert.equal(filter.total.textContent, "1 of 2 elements");
    viewer.updateRule(id, { text: "1, 2" });
    assert.ok(read.mock.callCount() > 0);
    assert.equal(filter.total.textContent, "2 of 2 elements");
  });

  it("steps the cases without reading every one it passes", async () => {
    const results = await lumine.workspace.open(RESULTS_PANEL_URI);
    await openViewer(ANALYSED_MODEL);
    const session = viewer.session;

    assert.deepEqual(
      [...results.caseList.querySelectorAll(".graviss-case-title")].map((n) => n.textContent),
      ["self-weight", "dead-load", "1st mode"],
    );
    assert.ok(results.systemButton.classList.contains("graviss-case-selected"));

    // A preview moves the cursor and reads nothing, because reading a case is
    // thousands of records and a list being stepped through would queue one a
    // row.
    results.previewBy(1);
    assert.equal(results.previewIndex, 0);
    assert.equal(session.lastResultRequest, undefined);
    results.previewBy(1);
    assert.equal(results.previewIndex, 1);
    assert.equal(session.lastResultRequest, undefined);
    results.previewBy(1);
    assert.equal(results.previewIndex, 2);
    assert.equal(session.lastResultRequest, undefined);

    // What is under the cursor is shown once the stepping stops.
    results.commitPreview();
    await conditionPromise(() => viewer.result != null, "the case under the cursor to be read");
    assert.deepEqual(session.lastResultRequest, { loadCaseId: 901, kind: "displacement" });
    assert.equal(results.caseList.children[2].classList.contains("graviss-case-selected"), true);

    // And a cursor moved and then abandoned leaves the model where it was.
    results.previewBy(-1);
    results.cancelPreview();
    assert.equal(results.previewIndex, null);
    assert.equal(viewer.result.loadCaseId, 901);
  });

  it("lets the wheel scroll the case list without changing the active case", async () => {
    const results = await lumine.workspace.open(RESULTS_PANEL_URI);
    await openViewer(ANALYSED_MODEL);
    results.caseList.children[0].click();
    await conditionPromise(() => viewer.result != null, "the first case to be read");

    const list = results.caseList;
    list.style.cssText = "flex:none;min-height:0;height:32px";
    list.scrollTop = 0;
    await waitForFrames(
      () => list.classList.contains("lumine-scrollport") && list.scrollHeight > list.clientHeight,
    );
    const wheel = new WheelEvent("wheel", {
      bubbles: true,
      cancelable: true,
      deltaY: 120,
    });
    list.dispatchEvent(wheel);

    assert.equal(wheel.defaultPrevented, true);
    await waitForFrames(() => list.scrollTop > 0);
    assert.equal(results.previewIndex, null);
    assert.equal(results.previewTimer, null);
    assert.equal(viewer.getResultsState().loadCaseId, 101);
    assert.ok(results.caseList.children[0].classList.contains("graviss-case-selected"));
  });

  it("drives the amplification, the animation and the legend", async () => {
    const results = await lumine.workspace.open(RESULTS_PANEL_URI);
    await openViewer(ANALYSED_MODEL);
    results.caseList.children[0].click();
    await conditionPromise(() => viewer.result != null, "the first case to be read");

    // The scale reads back as a factor rather than as a slider position.
    assert.match(results.scaleValue.textContent, /\(auto\)$/);
    results.scalePresets.querySelector('[data-scale="100"]').click();
    assert.equal(results.scaleValue.textContent, "×100");
    assert.equal(viewer.renderer.getDeformation().scale, 100);
    results.scaleAuto.click();
    assert.equal(viewer.renderer.getDeformation().automatic, true);

    results.playButton.click();
    assert.equal(results.playButton.textContent, "Pause");
    const animation = viewer.renderer.getAnimation();
    assert.equal(animation.running, true);
    viewer.renderer.setDeformationPhase(0.25);
    results.scalePresets.querySelector('[data-scale="100"]').click();
    assert.equal(viewer.renderer.getDeformation().phase, 0.25);
    assert.equal(animation.running, true);
    results.scaleAuto.click();
    assert.equal(viewer.renderer.getDeformation().phase, 0.25);
    assert.equal(animation.running, true);
    results.playButton.click();
    assert.equal(animation.running, false);

    assert.equal(results.cycleSelect.value, "default");
    results.cycleSelect.setValue("pingPong", { emit: true });
    assert.equal(viewer.getResultsState().cycle, "pingPong");
    results.cycleSelect.setValue("default", { emit: true });
    assert.equal(viewer.getResultsState().cycle, null);
    assert.equal(viewer.renderer.getAnimation().cycle, "thereAndBack");

    // The legend appears with the colouring and states the ends of the field in
    // the unit somebody would say them in.
    assert.equal(results.legend.hidden, true);
    results.colorToggle.click();
    assert.equal(viewer.renderer.colorByDisplacement, true);
    assert.equal(results.legend.hidden, false);
    assert.equal(results.legend.querySelector(".graviss-legend-max").textContent, "10.0 mm");

    // System is the undeformed state, not another result to read.
    results.systemButton.click();
    assert.equal(viewer.getResultsState().loadCaseId, null);
    assert.equal(viewer.result, null);
    assert.equal(viewer.renderer.getDeformation().result, null);
    assert.equal(viewer.renderer.getAnimation().running, false);
    assert.ok(results.systemButton.classList.contains("graviss-case-selected"));
  });

  it("knows whether it is on screen, not merely whether it is open", async () => {
    const filter = await lumine.workspace.open(FILTER_PANEL_URI);
    const results = await lumine.workspace.open(RESULTS_PANEL_URI);
    await openViewer(ANALYSED_MODEL);

    // Both land in the same dock, so only one of them is its pane's active item
    // and the other is behind a tab. An open panel nobody can see is not showing.
    assert.equal(
      lumine.workspace.paneContainerForURI(FILTER_PANEL_URI),
      lumine.workspace.paneContainerForURI(RESULTS_PANEL_URI),
    );
    assert.equal([filter.isShowing(), results.isShowing()].filter(Boolean).length, 1);

    const container = lumine.workspace.paneContainerForURI(FILTER_PANEL_URI);
    container.getActivePane().activateItem(filter);
    assert.equal(filter.isShowing(), true);
    assert.equal(results.isShowing(), false);

    // And a dock nobody has opened shows neither.
    container.hide();
    assert.equal(filter.isShowing(), false);
    assert.equal(results.isShowing(), false);
  });

  it("brings a panel up and focuses it, then hands focus back", async () => {
    const filter = await lumine.workspace.open(FILTER_PANEL_URI);
    await openViewer(ANALYSED_MODEL);
    lumine.workspace.paneContainerForURI(FILTER_PANEL_URI).hide();
    assert.equal(filter.isShowing(), false);

    // Not showing: come up and take focus.
    assert.equal(await filter.toggleFocus(), true);
    assert.equal(filter.isShowing(), true);
    assert.equal(filter.isFocused(), true);

    // Showing and focused: hand focus back to the model, and stay open - hiding
    // a panel you are looking at is not what anyone asks for.
    assert.equal(await filter.toggleFocus(), false);
    assert.equal(filter.isFocused(), false);
    assert.equal(filter.isShowing(), true);
    assert.equal(lumine.workspace.getCenter().getActivePaneItem(), viewer);

    // Showing but not focused: take focus without closing anything.
    assert.equal(await filter.toggleFocus(), true);
    assert.equal(filter.isFocused(), true);
  });

  it("brings a panel up from the toolbar without taking focus off it", async () => {
    await openViewer(ANALYSED_MODEL);
    const button = viewer.element.querySelector('[data-action="filter-panel"]');
    assert.notEqual(button, null);
    assert.equal(button.dataset.command, "graviss:toggle-focus-filter-panel");
    assert.equal(button.getAttribute("aria-pressed"), "false");

    // With the panel elsewhere, ordinary button focus is allowed: in a split
    // centre that is what activates the model whose toolbar was clicked.
    const mousedown = new MouseEvent("mousedown", { bubbles: true, cancelable: true });
    button.dispatchEvent(mousedown);
    assert.equal(mousedown.defaultPrevented, false);
    button.focus();

    button.click();
    // Opening a dock item is asynchronous, so the panel is not there the instant
    // the click returns.
    await conditionPromise(
      () => lumine.workspace.getPaneItems().some((i) => i.getURI?.() === FILTER_PANEL_URI),
      "the filter panel to be opened",
    );
    const filter = lumine.workspace.getPaneItems().find((i) => i.getURI?.() === FILTER_PANEL_URI);
    await conditionPromise(() => filter.isFocused(), "the filter panel to take focus");
    assert.equal(filter.isShowing(), true);
    // Pressed says the panel is on screen, not that it has the cursor.
    assert.equal(button.getAttribute("aria-pressed"), "true");
    assert.equal(button.classList.contains("selected"), true);

    // Once the panel has focus, the default is cancelled so the click can see
    // that state and hand focus back to the model. The panel stays open.
    const returnMouseDown = new MouseEvent("mousedown", { bubbles: true, cancelable: true });
    button.dispatchEvent(returnMouseDown);
    assert.equal(returnMouseDown.defaultPrevented, true);
    button.click();
    await conditionPromise(() => !filter.isFocused(), "focus to return to the model");
    assert.equal(filter.isShowing(), true);
    assert.equal(button.getAttribute("aria-pressed"), "true");
  });

  it("addresses the model whose panel button is clicked in a split centre", async () => {
    const first = await openViewer(ANALYSED_MODEL);
    const left = lumine.workspace.paneForItem(first);
    const secondDocument = mainModule.createViewDocument({ fallbackData: { graphics: [{}] } });
    const second = mainModule.createViewer(new TestSession(OTHER_ANALYSED_MODEL), {
      title: OTHER_ANALYSED_MODEL.title,
      viewDocument: secondDocument,
    });
    const right = left.splitRight({ items: [second] });
    await conditionPromise(
      () => second.renderer != null,
      "the second Three.js scene to initialize",
    );
    left.activateItem(first);
    left.activate();

    const button = second.element.querySelector('[data-action="results-panel"]');
    const openMouseDown = new MouseEvent("mousedown", { bubbles: true, cancelable: true });
    button.dispatchEvent(openMouseDown);
    assert.equal(openMouseDown.defaultPrevented, false);
    // The browser's mousedown default focuses the clicked button, which makes
    // its split the current one before the click command opens the panel.
    button.focus();
    right.activate();
    button.click();
    await conditionPromise(
      () => lumine.workspace.getPaneItems().some((item) => item.getURI?.() === RESULTS_PANEL_URI),
      "the results panel to open",
    );
    const results = mainModule.getResultsPanel();
    await conditionPromise(() => results.isFocused(), "the results panel to take focus");
    assert.equal(results.viewer, second);

    // Leave A as the centre's last item, then focus the shared panel. Clicking
    // B while it is focused must return to B, not to the viewer the panel used
    // to describe.
    left.activate();
    results.focus();
    assert.equal(lumine.workspace.getCenter().getActivePaneItem(), first);
    assert.equal(results.isFocused(), true);
    const returnMouseDown = new MouseEvent("mousedown", { bubbles: true, cancelable: true });
    button.dispatchEvent(returnMouseDown);
    assert.equal(returnMouseDown.defaultPrevented, true);
    button.click();
    await conditionPromise(() => !results.isFocused(), "focus to return to the clicked model");
    assert.equal(lumine.workspace.getCenter().getActivePaneItem(), second);
    assert.equal(results.viewer, second);
  });

  it("keeps the toolbar honest about which panel is on screen", async () => {
    await openViewer(ANALYSED_MODEL);
    const filterButton = viewer.element.querySelector('[data-action="filter-panel"]');
    const resultsButton = viewer.element.querySelector('[data-action="results-panel"]');

    const filter = await lumine.workspace.open(FILTER_PANEL_URI);
    await lumine.workspace.open(RESULTS_PANEL_URI);
    await conditionPromise(
      () => resultsButton.getAttribute("aria-pressed") === "true",
      "the results button to report the panel it can see",
    );
    // Both are open but they share a dock, so only one is on screen at a time
    // and only one button may claim it.
    assert.equal(filterButton.getAttribute("aria-pressed"), "false");

    const container = lumine.workspace.paneContainerForURI(FILTER_PANEL_URI);
    container.getActivePane().activateItem(filter);
    await conditionPromise(
      () => filterButton.getAttribute("aria-pressed") === "true",
      "the filter button to take over",
    );
    assert.equal(resultsButton.getAttribute("aria-pressed"), "false");

    // A dock nobody has open leaves both of them unpressed, without either
    // button having been touched.
    container.hide();
    await conditionPromise(
      () => filterButton.getAttribute("aria-pressed") === "false",
      "both buttons to let go when the dock closes",
    );
    assert.equal(resultsButton.getAttribute("aria-pressed"), "false");
  });

  it("gets back to the model from the panel", async (t) => {
    const filter = await lumine.workspace.open(FILTER_PANEL_URI);
    await openViewer(ANALYSED_MODEL);
    lumine.workspace.paneForItem(filter).activateItem(filter);
    filter.focus();
    assert.equal(filter.isFocused(), true);

    const reopen = t.mock.method(lumine.workspace, "open");
    lumine.commands.dispatch(filter.element, "graviss:focus-viewer");
    await conditionPromise(() => !filter.isFocused(), "focus to return to the viewer");
    assert.equal(reopen.mock.calls.at(-1).arguments[0], viewer);
    assert.deepEqual(reopen.mock.calls.at(-1).arguments[1], { searchAllPanes: true });
    assert.equal(lumine.workspace.getCenter().getActivePaneItem(), viewer);
  });
});

describe("the results panel's own arithmetic", () => {
  it("names the one-sided animation Positive", () => {
    assert.deepEqual(CYCLE_LABELS, {
      default: "Default",
      pingPong: "Swing",
      thereAndBack: "Positive",
    });
  });

  it("moves the amplification slider in factors, not in numbers", () => {
    // A hundredfold is one step of interest and a hundred and one is not, so
    // the slider runs over decades. A thousand steps across six of them is one
    // part in seven hundred, so a value put on the slider comes back within a
    // percent of itself rather than exactly - which is why the presets exist
    // and why the readout shows the factor rather than the position.
    for (const scale of [0.05, 1, 2, 10, 100, 1000]) {
      assert.ok(scaleForSlider(sliderForScale(scale)) / scale > 0.99);
      assert.ok(scaleForSlider(sliderForScale(scale)) / scale < 1.01);
    }
    // Zero is not on the slider at all - it is a preset - so it clamps to the
    // bottom rather than pretending to be reachable.
    assert.equal(sliderForScale(0), 0);
    assert.ok(isCloseTo(scaleForSlider(0), 0.01, 9));
  });

  it("says a displacement in the unit somebody would say it in", () => {
    assert.equal(formatDisplacement(0.0003), "0.300 mm");
    assert.equal(formatDisplacement(0.01), "10.0 mm");
    assert.equal(formatDisplacement(2.5), "2.50 m");
    assert.equal(formatDisplacement(Number.NaN), "");
  });
});

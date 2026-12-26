const { describe, beforeEach, afterEach, it } = require("node:test");
const assert = require("node:assert/strict");
const { TestSession } = require("../support/test-model");

const MODEL = {
  id: "catalogue",
  title: "Catalogue",
  format: "Spec fixture",
  createGeometry: () => ({
    nodes: [
      { id: 1, x: 0, y: 0, z: 0 },
      { id: 2, x: 2, y: 0, z: 0 },
      { id: 3, x: 4, y: 0, z: 0 },
      { id: 4, x: 6, y: 0, z: 0 },
    ],
    filterTypes: [
      {
        id: "group:all|opaque",
        title: "Group",
        numeric: true,
        values: [
          { id: 1, title: "Deck" },
          { id: 2, title: "Piers" },
          { id: 9, title: "Unused" },
        ],
      },
      {
        id: "name:opaque",
        title: "Named set",
        multiple: true,
        values: [
          { id: "A B", title: "Space" },
          { id: "A*", title: "Literal star" },
          { id: "AB", title: "Plain" },
        ],
      },
      {
        id: "beam-flag",
        title: "Beam flag",
        kinds: ["beam"],
        values: [{ id: "B", title: "Beam only" }],
      },
    ],
    elements: [
      {
        id: "B1",
        kind: "beam",
        number: 1,
        nodeIds: [1, 2],
        filterValues: { "group:all|opaque": 1, "name:opaque": ["A B", "A*"], "beam-flag": "B" },
      },
      {
        id: "T2",
        kind: "truss",
        number: 2,
        nodeIds: [2, 3],
        filterValues: { "group:all|opaque": 2, "name:opaque": ["AB"] },
      },
      {
        id: "B3",
        kind: "beam",
        number: 3,
        nodeIds: [3, 4],
        filterValues: { "group:all|opaque": 2, "name:opaque": ["AB"] },
      },
    ],
    supports: [],
  }),
};

describe("the Filter overview", () => {
  let panel;
  let viewer;

  beforeEach(async () => {
    globalThis.attachToDOM(lumine.workspace.getElement());
    const pack = await lumine.packages.activatePackage("graviss");
    const main = pack.mainModule;
    viewer = main.createViewer(new TestSession(MODEL), {
      title: MODEL.title,
      viewDocument: main.createViewDocument({ fallbackData: { graphics: [{}] } }),
    });
    const pane = lumine.workspace.getCenter().getActivePane();
    pane.addItem(viewer);
    pane.activateItem(viewer);
    await conditionPromise(() => viewer.renderer != null, "the catalogue model to load");
    panel = await lumine.workspace.open("graviss://filter");
  });

  afterEach(async () => {
    await lumine.packages.deactivatePackage("graviss");
  });

  function chooseDimension(title) {
    const index = viewer.getFilterSubjects().findIndex((subject) => subject.title === title);
    assert.ok(index >= 0);
    panel.dimensionSelect.setValue(String(index), { emit: true });
  }

  function type(field, text) {
    field.value = text;
    field.dispatchEvent(new Event("input", { bubbles: true }));
  }

  it("shows real values, searches locally and retains a hidden selection", () => {
    assert.equal(panel.catalogSubject.title, "Group");
    assert.equal(panel.catalogRows.size, 3);
    assert.equal(
      panel.catalogRows.get("9").querySelector(".graviss-catalog-value-count").textContent,
      "0",
    );
    panel.catalogRows.get("1").click();
    type(panel.catalogSearch, "Piers");
    assert.deepEqual([...panel.catalogRows.keys()], ["2"]);
    assert.equal(panel.selectedValues.has("1"), true);
    assert.deepEqual(viewer.getFilterState().rules, []);
    panel.catalogRows.get("2").click();
    assert.equal(panel.catalogStatus.textContent, "2 selected");
    panel.catalogButtons[0].click();
    assert.deepEqual(viewer.activeGraphic.filter.rules, [
      { sign: "+", type: "group:all|opaque", text: "1, 2" },
    ]);
    assert.ok(panel.selectedValues.size === 0);
    assert.equal(panel.catalogButtons[0].disabled, true);
  });

  it("appends one scoped subtraction and never applies an empty selection", (t) => {
    const add = t.mock.method(viewer, "addRule");
    assert.equal(panel.appendCatalogRule("+"), null);
    assert.equal(add.mock.callCount(), 0);
    chooseDimension("Group (trusses)");
    panel.catalogRows.get("2").click();
    panel.catalogButtons[1].click();
    assert.equal(add.mock.callCount(), 1);
    assert.deepEqual(viewer.activeGraphic.filter.rules, [
      { sign: "-", type: "group:all|opaque", kinds: ["truss"], text: "2" },
    ]);
    assert.deepEqual(viewer.getRuleCounts().named, [1]);
    assert.equal(viewer.getRuleCounts().shown, 2);
  });

  it("selects named values exactly without changing wildcard or whitespace meaning", () => {
    chooseDimension("Named set");
    panel.catalogRows.get("A B").click();
    panel.catalogRows.get("A*").click();
    panel.catalogButtons[0].click();
    assert.equal(viewer.activeGraphic.filter.rules[0].text, '"A B", "A*"');
    assert.equal(viewer.getRuleCounts().shown, 1);
    assert.deepEqual(viewer.getRuleCounts().named, [1]);
  });

  it("uses a number expression without listing the model's element IDs", () => {
    chooseDimension("Number (trusses)");
    assert.equal(panel.catalogList.hidden, true);
    assert.equal(panel.catalogNumber.hidden, false);
    assert.ok(panel.catalogRows.size === 0);
    type(panel.catalogNumber, " , , ");
    assert.equal(panel.catalogButtons[0].disabled, true);
    assert.equal(panel.appendCatalogRule("+"), null);
    type(panel.catalogNumber, "2-");
    assert.equal(panel.catalogButtons[0].disabled, true);
    assert.ok(panel.catalogError.textContent.includes("not a number, a range"));
    assert.equal(panel.appendCatalogRule("+"), null);
    type(panel.catalogNumber, "1-3");
    panel.catalogButtons[0].click();
    assert.deepEqual(viewer.activeGraphic.filter.rules, [
      { sign: "+", type: "@number", kinds: ["truss"], text: "1-3" },
    ]);
    assert.equal(viewer.getRuleCounts().shown, 1);
  });

  it("keeps the source domain for a dimension declared on one kind", () => {
    chooseDimension("Beam flag");
    panel.catalogRows.get("B").click();
    panel.catalogButtons[0].click();
    assert.deepEqual(viewer.activeGraphic.filter.rules, [
      { sign: "+", type: "beam-flag", text: '"B"' },
    ]);
    assert.equal(viewer.getRuleCounts().shown, 1);
    const row = [...panel.rows.values()][0];
    assert.equal(row.select.element.querySelector(".select-box-label").textContent, "Beam flag");
  });

  it("keeps an invalid draft visible and leaves the last valid filter active", () => {
    const id = viewer.addRule({ sign: "+", type: "@number", text: "1" });
    const row = panel.rows.get(id);
    row.field.focus();
    type(row.field, "1-");
    assert.equal(row.field.getAttribute("aria-invalid"), "true");
    assert.equal(row.error.hidden, false);
    assert.ok(row.error.textContent.includes("not a number, a range"));
    assert.equal(viewer.getFilterState().rules[0].text, "1");
    assert.equal(viewer.getRuleCounts().shown, 1);
    row.sign.click();
    viewer.toggleVisibility("grid");
    assert.equal(row.field.value, "1-");
    assert.equal(row.error.hidden, false);
    type(row.field, "2");
    assert.equal(row.error.hidden, true);
    assert.equal(viewer.getFilterState().rules[0].text, "2");
  });

  it("preserves rows and input focus while reordering, with labelled button alternatives", () => {
    const first = viewer.addRule({ sign: "+", type: "@number", text: "1" });
    const second = viewer.addRule({ sign: "-", type: "@number", text: "2" });
    const row = panel.rows.get(second);
    row.field.focus();
    row.field.setSelectionRange(1, 1);
    panel.moveFocusedRule(-1);
    assert.deepEqual(
      viewer.getFilterState().rules.map(({ id }) => id),
      [second, first],
    );
    assert.equal(panel.rows.get(second), row);
    assert.equal(document.activeElement, row.field);
    assert.equal(row.field.selectionStart, 1);
    assert.equal(row.up.disabled, true);
    assert.equal(row.down.getAttribute("aria-label"), "Move this rule down");
    row.down.focus();
    row.down.click();
    assert.deepEqual(
      viewer.getFilterState().rules.map(({ id }) => id),
      [first, second],
    );
    assert.equal(document.activeElement, row.field);
    assert.equal(row.sign.textContent, "Subtract");
  });

  it("reports an unfinished exact named value while retaining the displayed set", () => {
    const id = viewer.addRule({ sign: "+", type: "name:opaque", text: '"A B"' });
    const row = panel.rows.get(id);
    row.field.focus();
    type(row.field, '"A B');
    assert.equal(row.field.getAttribute("aria-invalid"), "true");
    assert.equal(row.error.textContent, "Close the quoted value with a double quote.");
    assert.equal(viewer.getFilterState().rules[0].text, '"A B"');
    assert.equal(viewer.getRuleCounts().shown, 1);
    type(row.field, '"AB"');
    assert.equal(row.error.hidden, true);
    assert.equal(viewer.getRuleCounts().shown, 2);
  });

  it("keeps catalogue rows and selection while unrelated model controls change", () => {
    const first = panel.catalogRows.get("1");
    first.click();
    first.focus();
    viewer.toggleVisibility("grid");
    assert.equal(panel.catalogRows.get("1"), first);
    assert.equal(document.activeElement, first);
    assert.equal(first.getAttribute("aria-pressed"), "true");
  });

  it("clears unfinished work when another graphic repeats a rule ID and stored text", () => {
    const filter = { rules: [{ id: "shared", sign: "+", type: "@number", text: "1" }] };
    viewer.viewDocument.update((document) => {
      document.graphics = [
        { title: "First", filter },
        { title: "Second", filter },
      ];
    }, "fixture");
    viewer.activateGraphic(0);
    const row = panel.rows.get("shared");
    row.field.focus();
    type(row.field, "1-");
    type(panel.catalogSearch, "Deck");
    panel.catalogRows.get("1").click();
    panel.dragging = "shared";
    viewer.activateGraphic(1);
    assert.equal(panel.rows.get("shared"), row);
    assert.equal(row.field.value, "1");
    assert.equal(row.error.hidden, true);
    assert.ok(panel.selectedValues.size === 0);
    assert.equal(panel.catalogButtons[0].disabled, true);
    assert.equal(panel.dragging, null);
    assert.equal(panel.catalogSearch.value, "Deck");
  });

  it("retains unfinished work when only the current graphic title changes", () => {
    const id = viewer.addRule({ sign: "+", type: "@number", text: "1" });
    const row = panel.rows.get(id);
    row.field.focus();
    type(row.field, "1-");
    row.field.setSelectionRange(1, 1);
    panel.catalogRows.get("1").click();
    viewer.viewDocument.update((document) => {
      document.graphics[0].title = "Renamed";
    }, "rename");
    assert.equal(row.field.value, "1-");
    assert.equal(document.activeElement, row.field);
    assert.equal(row.field.selectionStart, 1);
    assert.equal(panel.selectedValues.has("1"), true);
    assert.equal(row.error.hidden, false);
  });
});

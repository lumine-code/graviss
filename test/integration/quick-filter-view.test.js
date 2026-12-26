const { describe, beforeEach, afterEach, it } = require("node:test");
const assert = require("node:assert/strict");
const { TestSession } = require("../support/test-model");

const MODEL = {
  id: "quick-filter",
  title: "Quick filter",
  format: "Spec fixture",
  createGeometry: () => ({
    nodes: [
      { id: 1, x: 0, y: 0, z: 0 },
      { id: 2, x: 4, y: 0, z: 0 },
      { id: 3, x: 4, y: 4, z: 0 },
      { id: 4, x: 0, y: 4, z: 0 },
    ],
    filterTypes: [
      {
        id: "groups:opaque",
        title: "Group",
        numeric: true,
        quickFilterCode: "G",
        values: [
          { id: 12, title: "Deck" },
          { id: 13, title: "Piers" },
          { id: 14, title: "Bracing" },
          { id: 15, title: "Side slab" },
        ],
      },
    ],
    elements: [
      {
        id: "B1",
        kind: "beam",
        number: 1201,
        nodeIds: [1, 2],
        filterValues: { "groups:opaque": 12 },
      },
      {
        id: "B2",
        kind: "beam",
        number: 1301,
        nodeIds: [2, 3],
        filterValues: { "groups:opaque": 13 },
      },
      {
        id: "B3",
        kind: "beam",
        number: 1401,
        nodeIds: [3, 4],
        filterValues: { "groups:opaque": 14 },
      },
      {
        id: "Q1",
        kind: "shell",
        number: 1111,
        nodeIds: [1, 2, 3, 4],
        filterValues: { "groups:opaque": 14 },
      },
      {
        id: "Q2",
        kind: "shell",
        number: 2111,
        nodeIds: [1, 2, 3, 4],
        filterValues: { "groups:opaque": 15 },
      },
    ],
    supports: [],
  }),
};

describe("the Graviss toolbar quick filter", () => {
  let main;
  let viewer;
  let editor;

  beforeEach(async () => {
    globalThis.attachToDOM(lumine.workspace.getElement());
    main = (await lumine.packages.activatePackage("graviss")).mainModule;
  });

  afterEach(async () => {
    await lumine.packages.deactivatePackage("graviss");
    viewer = null;
    editor = null;
  });

  async function openViewer(graphics = [{}]) {
    viewer = main.createViewer(new TestSession(MODEL), {
      title: MODEL.title,
      viewDocument: main.createViewDocument({ fallbackData: { graphics, activeGraphic: 0 } }),
    });
    const pane = lumine.workspace.getCenter().getActivePane();
    pane.addItem(viewer);
    pane.activateItem(viewer);
    await conditionPromise(
      () => viewer.renderer != null && !viewer.loading,
      "the quick-filter model to load",
    );
    editor = viewer.quickFilterEditor;
    return viewer;
  }

  function keptIds() {
    const predicate = viewer.renderer.getElementFilter();
    return viewer.geometry.elements
      .filter((element) => !predicate || predicate(element))
      .map((element) => element.id);
  }

  function draft(text) {
    editor.element.focus();
    editor.setText(text);
  }

  function press(key) {
    const event = lumine.keymaps.constructor.buildKeydownEvent(key, { target: editor.element });
    lumine.keymaps.handleKeyboardEvent(event);
    return event;
  }

  function modelHasFocus() {
    return (
      document.activeElement === viewer.element ||
      document.activeElement === viewer.renderer.canvasRenderer.domElement
    );
  }

  it("uses a registered native mini editor with standard typography and destroys it with the viewer", async () => {
    await openViewer();
    assert.equal(editor.isMini(), true);
    assert.equal(editor.element.getModel(), editor);
    assert.equal(editor.element.classList.contains("graviss-quick-filter-editor"), true);
    assert.equal(editor.element.classList.contains("native-key-bindings"), false);
    assert.equal(lumine.textEditors.roleFor(editor), "input");
    const reference = lumine.workspace.buildTextEditor({ mini: true });
    viewer.element.append(reference.element);
    try {
      await conditionPromise(
        () => editor.element.querySelector(".lines") && reference.element.querySelector(".lines"),
        "the native mini editor typography to render",
      );
      assert.equal(
        getComputedStyle(editor.element.querySelector(".lines")).fontFamily,
        getComputedStyle(reference.element.querySelector(".lines")).fontFamily,
      );
    } finally {
      reference.destroy();
      reference.element.remove();
    }
    const owned = editor;
    viewer.destroy();
    assert.equal(owned.isDestroyed(), true);
    assert.equal(lumine.textEditors.roleFor(owned), null);
  });

  it("applies the compact expression only on Enter and strips whitespace from typed or pasted input", async () => {
    await openViewer();
    const original = viewer.viewDocument.serialize().data;
    draft("");
    editor.insertText(" G 12 - 15 ; \n - Q1??1* ");
    assert.equal(editor.getText(), "G12-15;-Q1??1*");
    assert.equal(editor.getLineCount(), 1);
    assert.deepEqual(keptIds(), ["B1", "B2", "B3", "Q1", "Q2"]);
    assert.deepEqual(viewer.viewDocument.serialize().data, original);
    press("enter");
    assert.equal(viewer.quickFilterText, "G12-15;-Q1??1*");
    assert.equal(viewer.getQuickFilterState().error, null);
    assert.deepEqual(keptIds(), ["B1", "B2", "B3", "Q2"]);
    assert.equal(viewer.activeGraphic.quickFilter, "G12-15;-Q1??1*");
    assert.equal(modelHasFocus(), true);
  });

  it("retains the last valid filter on an invalid Enter and Escape restores it without changing the document", async () => {
    await openViewer();
    assert.equal(viewer.applyQuickFilter("G12"), true);
    const saved = viewer.viewDocument.serialize().data;
    draft("G12-");
    press("enter");
    assert.notEqual(viewer.quickFilterIssue, null);
    assert.equal(viewer.quickFilterError.hidden, false);
    assert.ok(viewer.quickFilterError.textContent.length > 0);
    assert.equal(editor.element.getAttribute("aria-invalid"), "true");
    assert.equal(editor.element.contains(document.activeElement), true);
    assert.equal(editor.getText(), "G12-");
    assert.equal(viewer.quickFilterText, "G12");
    assert.deepEqual(keptIds(), ["B1"]);
    assert.deepEqual(viewer.viewDocument.serialize().data, saved);
    editor.setCursorBufferPosition([0, 2]);
    viewer.toggleVisibility("grid");
    assert.equal(editor.getText(), "G12-");
    assert.equal(editor.getCursorBufferPosition().column, 2);
    const afterGridToggle = viewer.viewDocument.serialize().data;
    press("escape");
    assert.equal(editor.getText(), "G12");
    assert.equal(viewer.quickFilterIssue, null);
    assert.equal(viewer.quickFilterError.hidden, true);
    assert.deepEqual(viewer.viewDocument.serialize().data, afterGridToggle);
    assert.equal(modelHasFocus(), true);
  });

  it("combines quick and panel filters with AND and clears only the quick filter", async () => {
    await openViewer();
    viewer.applyFilterState({ rules: [{ sign: "+", type: "@number", text: "13*,21*" }] });
    const panelState = viewer.getFilterState();
    assert.deepEqual(keptIds(), ["B2", "Q2"]);
    assert.equal(viewer.applyQuickFilter("G14-15"), true);
    assert.deepEqual(keptIds(), ["Q2"]);
    assert.deepEqual(viewer.getRuleCounts().named, [2]);
    assert.equal(viewer.getRuleCounts().shown, 1);
    draft("");
    press("enter");
    assert.equal(viewer.quickFilterText, "");
    assert.deepEqual(keptIds(), ["B2", "Q2"]);
    assert.deepEqual(viewer.getFilterState(), panelState);
    assert.equal("quickFilter" in viewer.activeGraphic, false);
    assert.equal(viewer.applyQuickFilter("G14-15"), true);
    viewer.element.querySelector('[data-action="clear-quick-filter"]').click();
    assert.equal(editor.getText(), "");
    assert.deepEqual(keptIds(), ["B2", "Q2"]);
    assert.deepEqual(viewer.getFilterState(), panelState);
    assert.equal("quickFilter" in viewer.activeGraphic, false);
  });

  it("clears panel rules while retaining the independent quick filter and its final counts", async () => {
    await openViewer();
    viewer.applyQuickFilter("G14");
    viewer.applyFilterState({ rules: [{ sign: "+", type: "@number", text: "14*" }] });
    assert.deepEqual(keptIds(), ["B3"]);
    viewer.clearFilter();
    assert.equal(viewer.quickFilterText, "G14");
    assert.equal(editor.getText(), "G14");
    assert.equal(viewer.activeGraphic.quickFilter, "G14");
    assert.deepEqual(viewer.getFilterState().rules, []);
    assert.deepEqual(keptIds(), ["B3", "Q1"]);
    assert.equal(viewer.getRuleCounts().shown, 2);
    assert.deepEqual(viewer.getRuleCounts().named, []);
    assert.equal("filter" in viewer.activeGraphic, false);
  });

  it("restores each graphic's committed filter while discarding drafts from the previous graphic", async () => {
    await openViewer([
      { title: "Deck", quickFilter: "G12" },
      {
        title: "Bracing",
        quickFilter: "GB14",
        filter: { rules: [{ sign: "+", type: "@number", text: "14*" }] },
      },
    ]);
    assert.equal(editor.getText(), "G12");
    assert.deepEqual(keptIds(), ["B1"]);
    draft("G12-");
    const publications = [];
    const subscription = viewer.onDidChangeFilter(() =>
      publications.push({ ids: keptIds(), named: viewer.getRuleCounts().named }),
    );
    viewer.activateGraphic(1);
    subscription.dispose();
    assert.ok(publications.length > 0);
    for (const publication of publications) {
      assert.deepEqual(publication.ids, ["B3"]);
      assert.deepEqual(publication.named, [1]);
    }
    assert.equal(editor.getText(), "GB14");
    assert.equal(viewer.quickFilterText, "GB14");
    assert.deepEqual(keptIds(), ["B3"]);
    assert.equal(viewer.quickFilterIssue, null);
    viewer.activateGraphic(0);
    assert.equal(editor.getText(), "G12");
    assert.deepEqual(keptIds(), ["B1"]);
    assert.deepEqual(
      viewer.viewDocument.serialize().data.graphics.map((graphic) => graphic.quickFilter),
      ["G12", "GB14"],
    );
  });

  it("keeps native copy, cut, paste and undo inside the draft instead of changing the graphic history", async () => {
    await openViewer();
    viewer.applyQuickFilter("G12");
    const documentState = viewer.viewDocument.serialize().data;
    draft("G12");
    editor.setSelectedBufferRange([
      [0, 1],
      [0, 3],
    ]);
    lumine.commands.dispatch(editor.element, "core:copy");
    assert.equal(lumine.clipboard.read(), "12");
    lumine.commands.dispatch(editor.element, "core:cut");
    assert.equal(editor.getText(), "G");
    lumine.commands.dispatch(editor.element, "core:undo");
    assert.equal(editor.getText(), "G12");
    editor.setCursorBufferPosition([0, 3]);
    lumine.clipboard.write(" \n - 15");
    lumine.commands.dispatch(editor.element, "core:paste");
    assert.equal(editor.getText(), "G12-15");
    assert.equal(viewer.quickFilterText, "G12");
    assert.deepEqual(viewer.viewDocument.serialize().data, documentState);
    assert.deepEqual(keptIds(), ["B1"]);
  });

  it("keeps the draft and caret while help opens, updates and closes, and removes the popup on destruction", async () => {
    await openViewer();
    viewer.applyQuickFilter("G12");
    const control = viewer.quickFilterControl;
    draft("G12-");
    editor.setCursorBufferPosition([0, 2]);
    const mousedown = new MouseEvent("mousedown", { bubbles: true, cancelable: true, button: 0 });
    control.help.dispatchEvent(mousedown);
    assert.equal(mousedown.defaultPrevented, true);
    assert.equal(editor.element.contains(document.activeElement), true);
    control.help.click();
    assert.equal(control.help.getAttribute("aria-expanded"), "true");
    assert.equal(control.helpView.element.isConnected, true);
    assert.equal(control.guide.hidden, false);
    const aliases = new Map(viewer.quickFilterAliases);
    aliases.set("G", { ...aliases.get("G"), title: "Updated group" });
    viewer.quickFilterAliases = aliases;
    assert.doesNotThrow(() => control.sync());
    const group = [...control.codes.querySelectorAll("dt")].find(
      (node) => node.textContent === "G",
    );
    assert.equal(group.nextElementSibling.textContent, "Updated group");
    press("escape");
    assert.equal(control.helpView, null);
    assert.equal(control.help.getAttribute("aria-expanded"), "false");
    assert.equal(editor.getText(), "G12-");
    assert.equal(editor.getCursorBufferPosition().column, 2);
    assert.equal(viewer.quickFilterText, "G12");
    assert.deepEqual(keptIds(), ["B1"]);
    control.help.click();
    const popup = control.helpView.element;
    viewer.destroy();
    assert.equal(popup.isConnected, false);
    assert.equal(editor.isDestroyed(), true);
  });

  it("lets camera shortcut letters and punctuation be typed without moving the view or toggling layers", async (t) => {
    await openViewer();
    draft("");
    const camera = viewer.renderer.camera.position.clone();
    const target = viewer.renderer.controls.target.clone();
    const toggle = t.mock.method(viewer, "toggleVisibility");
    const action = t.mock.method(viewer, "performViewerAction");
    for (const key of ["g", "b", "m", "f", "+", "-", "[", "]"]) {
      const event = press(key);
      assert.equal(event.defaultPrevented, false);
      // Keymap dispatch alone has no Chromium default text insertion, so make
      // the input event's effect explicit after checking the key was free.
      editor.insertText(key);
    }
    assert.equal(editor.getText(), "gbmf+-[]");
    assert.equal(toggle.mock.callCount(), 0);
    assert.equal(action.mock.callCount(), 0);
    assert.equal(viewer.renderer.camera.position.equals(camera), true);
    assert.equal(viewer.renderer.controls.target.equals(target), true);
    const cursor = editor.getCursorBufferPosition().column;
    press("left");
    assert.equal(editor.getCursorBufferPosition().column, cursor - 1);
    assert.equal(viewer.renderer.controls.target.equals(target), true);
  });

  it("fails closed for an unreadable restored expression without modifying the saved graphic", async () => {
    await openViewer([{ quickFilter: "ZZ12" }]);
    assert.equal(editor.getText(), "ZZ12");
    assert.notEqual(viewer.quickFilterIssue, null);
    assert.equal(viewer.quickFilterError.hidden, false);
    assert.deepEqual(keptIds(), []);
    assert.deepEqual(viewer.viewDocument.serialize().data, {
      graphics: [{ quickFilter: "ZZ12" }],
      activeGraphic: 0,
    });
    const savedIssue = viewer.quickFilterIssue;
    draft("G12-");
    press("enter");
    press("escape");
    assert.equal(editor.getText(), "ZZ12");
    assert.equal(viewer.quickFilterIssue, savedIssue);
    assert.equal(viewer.quickFilterError.hidden, false);
    assert.deepEqual(keptIds(), []);
    draft("");
    press("enter");
    assert.deepEqual(keptIds(), ["B1", "B2", "B3", "Q1", "Q2"]);
    assert.equal(viewer.quickFilterIssue, null);
  });
});

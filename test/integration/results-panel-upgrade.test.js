const { describe, beforeEach, afterEach, it } = require("node:test");
const assert = require("node:assert/strict");

const isCloseTo = require("../support/is-close-to");
const { TestSession } = require("../support/test-model");

const CASES = [
  { id: 101, title: "Self weight", kind: "linear", hasResults: true },
  { id: 102, title: "Permanent load", kind: "linear", hasResults: true },
  { id: 901, title: "First mode", kind: "eigenmode", hasResults: true },
  ...Array.from({ length: 36 }, (_, index) => ({
    id: 2000 + index,
    title: `Wind ${index + 1}`,
    kind: "linear",
    hasResults: true,
  })),
];
const MODEL = {
  id: "results-upgrade",
  title: "Results upgrade",
  format: "Spec fixture",
  loadCases: CASES,
  createGeometry: () => ({
    nodes: [
      { id: 1, x: 0, y: 0, z: 0 },
      { id: 2, x: 8, y: 0, z: 0 },
    ],
    elements: [{ id: 1, kind: "beam", nodeIds: [1, 2] }],
    supports: [],
  }),
  createResult: (loadCaseId) => ({
    kind: "displacement",
    loadCaseId,
    components: 3,
    nodes: { ids: [2], values: [0, 0, -0.01] },
    extent: 0.01,
  }),
};

describe("the Results panel case browser and precise controls", () => {
  let mainModule;
  let viewer;
  let panel;

  beforeEach(async () => {
    globalThis.attachToDOM(lumine.workspace.getElement());
    mainModule = (await lumine.packages.activatePackage("graviss")).mainModule;
    panel = await lumine.workspace.open("graviss://results");
  });

  afterEach(async () => {
    await lumine.packages.deactivatePackage("graviss");
    viewer = null;
    panel = null;
  });

  async function openViewer(session = new TestSession(MODEL), graphics = [{}]) {
    const viewDocument = mainModule.createViewDocument({ fallbackData: { graphics } });
    const pane = lumine.workspace.getCenter().getActivePane();
    viewer = mainModule.createViewer(session, { title: MODEL.title, viewDocument });
    pane.addItem(viewer);
    pane.activateItem(viewer);
    await conditionPromise(() => viewer.renderer != null, "the model to initialize");
    return viewer;
  }

  function input(field, value) {
    field.value = String(value);
    field.dispatchEvent(new Event("input", { bubbles: true }));
  }

  function wheel(field, deltaY, shiftKey = false) {
    const event = new WheelEvent("wheel", { deltaY, shiftKey, bubbles: true, cancelable: true });
    field.dispatchEvent(event);
    return event;
  }

  function shownIds() {
    return [...panel.caseList.children].map(
      (row) => row.querySelector(".graviss-case-number").textContent,
    );
  }

  it("searches case numbers and names with types derived from the model, without reading results", async (t) => {
    await openViewer();
    const read = t.mock.method(viewer.session, "getResult");
    assert.deepEqual(
      panel.kindSelect.items.map((item) => item.value),
      ["all", "eigenmode", "linear"],
    );
    input(panel.caseSearch, "PERMANENT");
    assert.deepEqual(shownIds(), ["102"]);
    assert.equal(panel.caseCount.textContent, "1 of 39");
    input(panel.caseSearch, "901");
    assert.deepEqual(shownIds(), ["901"]);
    panel.kindSelect.setValue("linear", { emit: true });
    assert.deepEqual(shownIds(), []);
    assert.equal(panel.body.querySelector(".graviss-case-no-matches").hidden, false);
    input(panel.caseSearch, "");
    assert.ok(!shownIds().includes("901"));
    assert.equal(read.mock.callCount(), 0);
  });

  it("keeps numeric and string load case identities separate when selecting rows", async () => {
    await openViewer(
      new TestSession({
        ...MODEL,
        loadCases: [
          { id: 1, title: "Numeric case", kind: "linear", hasResults: true },
          { id: "1", title: "Named case", kind: "linear", hasResults: true },
        ],
      }),
    );
    const numeric = panel.caseRows.get("number:1");
    const named = panel.caseRows.get("string:1");
    assert.notEqual(numeric, named);
    numeric.click();
    await conditionPromise(() => viewer.result?.loadCaseId === 1, "the numeric case to load");
    assert.equal(numeric.getAttribute("aria-selected"), "true");
    assert.equal(named.getAttribute("aria-selected"), "false");
    named.click();
    await conditionPromise(() => viewer.result?.loadCaseId === "1", "the string case to load");
    assert.equal(numeric.getAttribute("aria-selected"), "false");
    assert.equal(named.getAttribute("aria-selected"), "true");
    assert.equal(panel.resultStatus.textContent, "LC 1 · Named case · Displacement");
  });

  it("steps only matching cases and debounces keyboard preview before reading", async (t) => {
    await openViewer();
    input(panel.caseSearch, "load");
    const read = t.mock.method(viewer.session, "getResult");
    lumine.commands.dispatch(panel.caseList, "core:move-down");
    assert.equal(panel.previewIndex, 0);
    assert.equal(read.mock.callCount(), 0);
    assert.equal(panel.caseList.children[0].classList.contains("graviss-case-preview"), true);
    await conditionPromise(() => viewer.result?.loadCaseId === 102, "the stopped preview to load");
    assert.equal(read.mock.callCount(), 1);
    input(panel.caseSearch, "");
    panel.kindSelect.setValue("eigenmode", { emit: true });
    panel.caseNext.click();
    await conditionPromise(
      () => viewer.result?.loadCaseId === 901,
      "the matching next case to load",
    );
    assert.equal(read.mock.callCount(), 2);
    assert.equal(panel.casePrevious.disabled, true);
    assert.equal(panel.caseNext.disabled, true);
    assert.equal(panel.casePosition.textContent, "1 of 1");
  });

  it("retains keyed rows, list scroll and the search caret across control updates", async () => {
    await openViewer();
    await viewer.selectLoadCase(101);
    const rows = [...panel.caseList.children];
    const firstTitle = rows[0].querySelector(".graviss-case-title").firstChild;
    panel.caseList.style.height = "90px";
    panel.caseList.style.maxHeight = "90px";
    panel.caseList.style.overflow = "auto";
    panel.caseList.scrollTop = 80;
    const scroll = panel.caseList.scrollTop;
    panel.caseSearch.focus();
    input(panel.caseSearch, " ");
    panel.caseSearch.setSelectionRange(1, 1);
    viewer.setDeformationScale(12.375);
    viewer.setAnimationPeriod(2750);
    viewer.toggleVisibility("grid");
    assert.deepEqual([...panel.caseList.children], rows);
    assert.equal(rows[0].querySelector(".graviss-case-title").firstChild, firstTitle);
    assert.equal(panel.caseList.scrollTop, scroll);
    assert.equal(document.activeElement, panel.caseSearch);
    assert.equal(panel.caseSearch.selectionStart, 1);
    assert.equal(panel.caseSearch.value, " ");
  });

  it("cancels a pending case preview when another graphic of the same model becomes active", async (t) => {
    await openViewer(new TestSession(MODEL), [
      { title: "First" },
      { title: "Second", results: { loadCaseId: 901, scale: 10 } },
    ]);
    const read = t.mock.method(viewer.session, "getResult");
    input(panel.caseSearch, "load");
    panel.previewBy(1);
    assert.equal(panel.previewIndex, 0);
    assert.equal(read.mock.callCount(), 0);
    viewer.activateGraphic(1);
    assert.equal(panel.previewIndex, null);
    assert.equal(panel.previewTimer, null);
    assert.equal(panel.caseSearch.value, "load");
    await conditionPromise(() => viewer.result?.loadCaseId === 901, "the second graphic to load");
    await new Promise((resolve) => setTimeout(resolve, 300));
    assert.equal(viewer.getResultsState().loadCaseId, 901);
    assert.equal(viewer.activeGraphic.results.loadCaseId, 901);
    assert.deepEqual(
      globalThis.callArgs(read).map(([request]) => request.loadCaseId),
      [901],
    );
  });

  it("shows a pending and failed selection separately from the result still displayed, and retries in place", async (t) => {
    await openViewer();
    await viewer.selectLoadCase(101);
    let reject;
    let attempts = 0;
    t.mock.method(viewer.session, "getResult", ({ loadCaseId }) => {
      if (loadCaseId === 102 && ++attempts === 1) {
        return new Promise((_resolve, rejectPromise) => {
          reject = rejectPromise;
        });
      }
      return Promise.resolve(MODEL.createResult(loadCaseId));
    });
    const oldRow = panel.caseRows.get("number:101");
    const nextRow = panel.caseRows.get("number:102");
    const selected = viewer.selectLoadCase(102);
    assert.equal(panel.body.hidden, false);
    assert.equal(nextRow.classList.contains("graviss-case-pending"), true);
    assert.equal(nextRow.getAttribute("aria-selected"), "true");
    assert.equal(nextRow.querySelector(".graviss-case-state").textContent, "Loading…");
    assert.equal(oldRow.classList.contains("graviss-case-displayed"), true);
    assert.equal(oldRow.querySelector(".graviss-case-state").hidden, true);
    assert.ok(!oldRow.textContent.includes("Displayed"));
    assert.ok(panel.resultStatus.textContent.includes("still displaying LC 101"));
    assert.equal(panel.resultStatus.title, panel.resultStatus.textContent);
    reject(new Error("CDB unavailable"));
    await selected;
    assert.equal(panel.body.hidden, false);
    assert.equal(panel.resultError.hidden, false);
    assert.ok(panel.resultError.textContent.includes("CDB unavailable"));
    assert.equal(nextRow.classList.contains("graviss-case-failed"), true);
    assert.equal(nextRow.querySelector(".graviss-case-state").textContent, "Failed");
    assert.equal(viewer.result.loadCaseId, 101);
    panel.retryButton.click();
    await conditionPromise(() => viewer.result?.loadCaseId === 102, "the failed case to retry");
    assert.equal(panel.resultError.hidden, true);
    assert.equal(panel.caseRows.get("number:102"), nextRow);
    assert.equal(panel.resultStatus.textContent, "LC 102 · Permanent load · Displacement");
    assert.equal(panel.resultStatus.title, panel.resultStatus.textContent);
    assert.equal(nextRow.querySelector(".graviss-case-state").hidden, true);
  });

  it("keeps the controls available when the load case index fails and offers Retry", async (t) => {
    const session = new TestSession(MODEL);
    let reads = 0;
    t.mock.method(session, "getLoadCases", () =>
      ++reads === 1 ? Promise.reject(new Error("Index unavailable")) : Promise.resolve(CASES),
    );
    await openViewer(session);
    assert.equal(viewer.hasResults(), false);
    assert.equal(panel.body.hidden, false);
    assert.equal(panel.resultError.hidden, false);
    assert.ok(panel.resultError.textContent.includes("load cases: Index unavailable"));
    assert.equal(panel.retryButton.disabled, false);
    panel.retryButton.click();
    await conditionPromise(() => viewer.hasResults(), "the load case index to retry");
    assert.equal(shownIds().length, CASES.length);
    assert.equal(panel.resultError.hidden, true);
  });

  it("accepts precise nonnegative factors, validates invalid edits and toggles Auto without changing the factor", async () => {
    await openViewer();
    await viewer.selectLoadCase(101);
    panel.scaleInput.focus();
    input(panel.scaleInput, "12.375");
    assert.equal(viewer.getResultsState().scale, 12.375);
    assert.equal(panel.scaleInput.value, "12.375");
    assert.equal(panel.scaleMode.textContent, "Manual");
    input(panel.scaleInput, "-1");
    assert.equal(viewer.getResultsState().scale, 12.375);
    assert.equal(panel.scaleInput.getAttribute("aria-invalid"), "true");
    assert.equal(panel.scaleError.hidden, false);
    input(panel.scaleInput, "");
    assert.equal(viewer.getResultsState().scale, 12.375);
    input(panel.scaleInput, "0");
    assert.equal(viewer.renderer.getDeformation().scale, 0);
    assert.equal(panel.scaleError.hidden, true);
    panel.scaleAuto.click();
    assert.equal(viewer.getResultsState().scale, "auto");
    const automaticFactor = viewer.renderer.getDeformation().scale;
    panel.scaleAuto.click();
    assert.equal(viewer.getResultsState().scale, automaticFactor);
    assert.equal(viewer.renderer.getDeformation().scale, automaticFactor);
    assert.deepEqual(
      [...panel.scalePresets.children].map((button) => button.dataset.scale),
      ["0", "1", "10", "100", "1000"],
    );
  });

  it("scrubs deformation while preserving the return direction and updates only the thumb for clock events", async (t) => {
    await openViewer();
    await viewer.selectLoadCase(101);
    viewer.setAnimationPosition(0.73);
    panel.playButton.click();
    assert.equal(viewer.getResultsState().playing, true);
    input(panel.positionSlider, "73");
    assert.equal(viewer.getResultsState().playing, false);
    assert.equal(panel.playButton.textContent, "Play");
    const pausedPosition = viewer.getAnimationPosition();
    assert.ok(pausedPosition > 0.5);
    assert.ok(isCloseTo(viewer.renderer.getDeformation().phase, 0.73, 8));
    assert.equal(panel.positionValue.textContent, "Deformation +73%");
    const renderCases = t.mock.method(panel, "renderCases");
    const row = panel.caseList.firstElementChild;
    panel.positionSlider.focus();
    viewer.emitter.emit("did-change-animation-position", 0.25);
    assert.equal(panel.positionValue.textContent, "Deformation +50%");
    assert.ok(isCloseTo(Number(panel.positionSlider.value), 50, 8));
    viewer.emitter.emit("did-change-animation-position", 0.5);
    assert.equal(panel.positionValue.textContent, "Deformation +100%");
    assert.equal(panel.positionSlider.value, "100");
    assert.equal(renderCases.mock.callCount(), 0);
    assert.equal(panel.caseList.firstElementChild, row);
    input(panel.periodInput, "3.75");
    assert.equal(viewer.getResultsState().period, 3750);
    assert.ok(isCloseTo(viewer.getAnimationPosition(), pausedPosition, 8));
    input(panel.periodInput, "0");
    assert.equal(viewer.getResultsState().period, 3750);
    assert.equal(panel.periodInput.getAttribute("aria-invalid"), "true");
  });

  it("adjusts all four result controls under the wheel with or without focus, without scrolling or stealing focus", async () => {
    await openViewer();
    await viewer.selectLoadCase(101);
    const scroller = panel.body.querySelector(".graviss-panel-scroll");
    const controls = [
      {
        field: panel.scaleInput,
        reset: () => viewer.setDeformationScale(12.375),
        value: () => viewer.getResultsState().scale,
        step: 1,
      },
      {
        field: panel.periodInput,
        reset: () => viewer.setAnimationPeriod(3750),
        value: () => viewer.getResultsState().period / 1000,
        step: 0.05,
      },
      {
        field: panel.scaleSlider,
        reset: () => viewer.setDeformationScale(10),
        value: () => Number(panel.scaleSlider.value),
        step: 10,
      },
      {
        field: panel.positionSlider,
        reset: () => viewer.setAnimationPosition(0.25),
        value: () => Number(panel.positionSlider.value),
        step: 1,
      },
    ];
    for (const focused of [false, true]) {
      for (const control of controls) {
        control.reset();
        const focusTarget = focused ? control.field : panel.caseSearch;
        focusTarget.focus();
        const initial = control.value();
        const scroll = scroller.scrollTop;
        assert.equal(wheel(control.field, -100).defaultPrevented, true);
        assert.ok(isCloseTo(control.value(), initial + control.step, 8));
        assert.equal(document.activeElement, focusTarget);
        assert.equal(scroller.scrollTop, scroll);
        assert.equal(wheel(control.field, 100, true).defaultPrevented, true);
        assert.ok(isCloseTo(control.value(), initial - 9 * control.step, 8));
        assert.equal(document.activeElement, focusTarget);
        assert.equal(scroller.scrollTop, scroll);
      }
    }
  });

  it("clamps wheel adjustments to control bounds and pauses a signed deformation on its existing return branch", async (t) => {
    await openViewer();
    await viewer.selectLoadCase(101);
    panel.caseSearch.focus();
    viewer.setDeformationScale(0);
    wheel(panel.scaleInput, 100, true);
    assert.equal(viewer.getResultsState().scale, 0);
    viewer.setAnimationPeriod(250);
    wheel(panel.periodInput, 100, true);
    assert.equal(viewer.getResultsState().period, 250);
    input(panel.scaleSlider, panel.scaleSlider.max);
    wheel(panel.scaleSlider, -100, true);
    assert.equal(panel.scaleSlider.value, panel.scaleSlider.max);
    input(panel.scaleSlider, panel.scaleSlider.min);
    wheel(panel.scaleSlider, 100, true);
    assert.equal(panel.scaleSlider.value, panel.scaleSlider.min);
    input(panel.positionSlider, "0");
    wheel(panel.positionSlider, 100, true);
    assert.equal(panel.positionSlider.value, "0");
    input(panel.positionSlider, "100");
    wheel(panel.positionSlider, -100, true);
    assert.equal(panel.positionSlider.value, "100");
    await viewer.selectLoadCase(901);
    input(panel.positionSlider, "-100");
    wheel(panel.positionSlider, 100, true);
    assert.equal(panel.positionSlider.value, "-100");
    input(panel.positionSlider, "100");
    wheel(panel.positionSlider, -100, true);
    assert.equal(panel.positionSlider.value, "100");
    viewer.setAnimationPosition(11 / 12);
    panel.playButton.click();
    assert.equal(viewer.getResultsState().playing, true);
    const seek = t.mock.method(viewer, "setAnimationPosition");
    wheel(panel.positionSlider, -100);
    assert.equal(seek.mock.callCount(), 1);
    assert.equal(viewer.getResultsState().playing, false);
    assert.ok(isCloseTo(viewer.renderer.getDeformation().phase, -0.49, 8));
    assert.ok(isCloseTo(viewer.getAnimationPosition(), 1 + Math.asin(-0.49) / (2 * Math.PI), 8));
    assert.equal(document.activeElement, panel.caseSearch);
    panel.systemButton.click();
    for (const field of [
      panel.scaleInput,
      panel.periodInput,
      panel.scaleSlider,
      panel.positionSlider,
    ]) {
      const value = field.value;
      assert.equal(field.disabled, true);
      assert.equal(wheel(field, -100).defaultPrevented, false);
      assert.equal(field.value, value);
    }
  });

  it("follows the eased positive or signed swing deformation, including the default mode shape", async () => {
    await openViewer();
    await viewer.selectLoadCase(101);
    assert.equal(panel.positionSlider.min, "0");
    viewer.setAnimationPosition(0.125);
    assert.ok(isCloseTo(Number(panel.positionSlider.value), 14.6, 1));
    viewer.setAnimationPosition(0.25);
    assert.ok(isCloseTo(Number(panel.positionSlider.value), 50, 8));
    await viewer.selectLoadCase(901);
    assert.equal(panel.positionSlider.min, "-100");
    viewer.setAnimationPosition(0.75);
    assert.equal(panel.positionSlider.value, "-100");
    assert.equal(panel.positionValue.textContent, "Deformation -100%");
    assert.equal(panel.positionSlider.getAttribute("aria-valuetext"), "-100% deformation");
    viewer.setAnimationPosition(0.5);
    input(panel.positionSlider, "-50");
    assert.ok(isCloseTo(viewer.renderer.getDeformation().phase, -0.5, 8));
    assert.ok(isCloseTo(viewer.getAnimationPosition(), 7 / 12, 8));
    viewer.setAnimationPosition(0.875);
    input(panel.positionSlider, "-50");
    assert.ok(isCloseTo(viewer.renderer.getDeformation().phase, -0.5, 8));
    assert.ok(isCloseTo(viewer.getAnimationPosition(), 11 / 12, 8));
    panel.cycleSelect.setValue("thereAndBack", { emit: true });
    assert.equal(panel.positionSlider.min, "0");
    assert.ok(isCloseTo(Number(panel.positionSlider.value), 6.7, 1));
    panel.cycleSelect.setValue("pingPong", { emit: true });
    assert.equal(panel.positionSlider.min, "-100");
    assert.ok(isCloseTo(Number(panel.positionSlider.value), -50, 8));
  });

  it("pauses animation updates behind another panel and catches up on reveal", async (t) => {
    await openViewer();
    await viewer.selectLoadCase(101);
    const animate = t.mock.method(panel, "renderPosition");
    const pane = lumine.workspace.paneForItem(panel);
    const filter = mainModule.getFilterPanel();
    pane.activateItem(filter);
    animate.mock.resetCalls();
    viewer.emitter.emit("did-change-animation-position", 0.125);
    viewer.emitter.emit("did-change-animation-position", 0.25);
    assert.equal(animate.mock.callCount(), 0);
    t.mock.method(viewer, "getAnimationPosition", () => 0.25);
    pane.activateItem(panel);
    assert.ok(isCloseTo(Number(panel.positionSlider.value), 50, 8));
    assert.equal(animate.mock.callCount(), 1);
    viewer.emitter.emit("did-change-animation-position", 0.125);
    assert.ok(isCloseTo(Number(panel.positionSlider.value), 14.6, 1));
  });

  it("moves the keyboard preview without rewriting unrelated load case rows", async (t) => {
    await openViewer();
    await viewer.selectLoadCase(101);
    const render = t.mock.method(panel, "renderCases");
    const previous = panel.caseRows.get("number:102");
    const next = panel.caseRows.get("number:901");
    const observer = new MutationObserver(() => {});
    observer.observe(panel.caseRows.get("number:2000"), {
      childList: true,
      attributes: true,
      subtree: true,
    });
    try {
      panel.previewTo(1);
      assert.equal(previous.classList.contains("graviss-case-preview"), true);
      panel.previewTo(2);
      assert.equal(previous.classList.contains("graviss-case-preview"), false);
      assert.equal(next.classList.contains("graviss-case-preview"), true);
      assert.equal(panel.caseList.getAttribute("aria-activedescendant"), next.id);
      assert.equal(render.mock.callCount(), 0);
      viewer.setAnimationPosition(0.25);
      assert.deepEqual(observer.takeRecords(), []);
    } finally {
      observer.disconnect();
      panel.cancelPreview();
    }
  });

  it("keeps System separate from the case filter and labels colours with true displacement units", async () => {
    await openViewer();
    await viewer.selectLoadCase(101);
    panel.colorToggle.click();
    assert.equal(panel.legend.hidden, false);
    assert.equal(panel.legend.querySelector(".graviss-legend-max").textContent, "10.0 mm");
    input(panel.caseSearch, "no such case");
    assert.equal(panel.caseList.children.length, 0);
    panel.systemButton.click();
    assert.equal(viewer.result, null);
    assert.equal(viewer.getResultsState().loadCaseId, null);
    assert.equal(panel.systemButton.getAttribute("aria-pressed"), "true");
    assert.equal(panel.resultStatus.textContent, "System · No result field");
    assert.equal(panel.playButton.disabled, true);
    assert.equal(panel.scaleInput.disabled, true);
    assert.equal(panel.colorToggle.disabled, true);
    assert.equal(panel.legend.hidden, true);
  });
});

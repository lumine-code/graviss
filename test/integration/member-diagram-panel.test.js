const { describe, beforeEach, afterEach, it } = require("node:test");
const assert = require("node:assert/strict");

const isCloseTo = require("../support/is-close-to");
const { TestSession } = require("../support/test-model");

const MODEL = {
  id: "beam-panel",
  title: "Beam results",
  format: "Spec fixture",
  loadCases: [{ id: 1, title: "Member loads", kind: "linear", hasResults: true }],
  createGeometry: () => ({
    nodes: [
      { id: 1, x: 0, y: 0, z: 0 },
      { id: 2, x: 8, y: 0, z: 0 },
    ],
    elements: [
      {
        id: 10,
        kind: "beam",
        nodeIds: [1, 2],
        localAxes: { x: [1, 0, 0], y: [0, 1, 0], z: [0, 0, 1] },
      },
    ],
    supports: [],
  }),
  createResult: (loadCaseId) => ({
    kind: "displacement",
    loadCaseId,
    components: 3,
    nodes: { ids: [2], values: [0, 0, -0.01] },
  }),
};

function memberResult() {
  return {
    kind: "memberDiagram",
    loadCaseId: 1,
    components: [
      {
        id: "N",
        title: "Axial force",
        group: "Forces",
        unit: "N",
        displayUnit: "kN",
        displayFactor: 0.001,
        plane: "y",
        directionSign: 1,
      },
      {
        id: "Mz",
        title: "Bending moment",
        group: "Forces",
        unit: "N·m",
        displayUnit: "kN·m",
        displayFactor: 0.001,
        plane: "y",
        directionSign: -1,
      },
      {
        id: "ux",
        title: "Axial displacement",
        group: "Displacements",
        unit: "m",
        displayUnit: "mm",
        displayFactor: 1000,
        plane: "y",
        directionSign: 1,
      },
      {
        id: "py",
        title: "Bedding force",
        group: "Bedding",
        unit: "N/m",
        displayUnit: "kN/m",
        displayFactor: 0.001,
        plane: "y",
        directionSign: 1,
      },
      {
        id: "stressTop",
        title: "Top fibre stress",
        group: "Stresses",
        unit: "Pa",
        displayUnit: "MPa",
        displayFactor: 0.000001,
        plane: "z",
        directionSign: 1,
      },
    ],
    elements: [
      {
        id: 10,
        stations: [
          { x: 0, values: [-12000, 0, 0, null, 2e6] },
          { x: 4, values: [-12000, 24000, 0.002, 3000, null] },
          { x: 4, values: [6000, 24000, 0.002, null, -1e6] },
          { x: 8, values: [6000, 0, 0.004, 7000, 4e6] },
        ],
      },
    ],
  };
}

describe("the Results panel's source-defined member diagrams", () => {
  let mainModule;
  let viewer;
  let panel;
  let session;

  beforeEach(async () => {
    globalThis.attachToDOM(lumine.workspace.getElement());
    mainModule = (await lumine.packages.activatePackage("graviss")).mainModule;
    panel = await lumine.workspace.open("graviss://results");
    session = new TestSession(MODEL);
    const originalDescription = session.describe.bind(session);
    session.describe = async () => {
      const description = await originalDescription();
      description.capabilities.results.memberDiagram = true;
      return description;
    };
    session.getResult = async ({ kind, loadCaseId }) =>
      kind === "memberDiagram" ? memberResult() : MODEL.createResult(loadCaseId);
    const viewDocument = mainModule.createViewDocument({ fallbackData: { graphics: [{}] } });
    viewer = mainModule.createViewer(session, { title: MODEL.title, viewDocument });
    const pane = lumine.workspace.getCenter().getActivePane();
    pane.addItem(viewer);
    pane.activateItem(viewer);
    await conditionPromise(() => viewer.renderer != null, "the model to initialize");
  });

  afterEach(async () => {
    await lumine.packages.deactivatePackage("graviss");
  });

  function input(field, value) {
    field.value = String(value);
    field.dispatchEvent(new Event("input", { bubbles: true }));
  }

  async function showForces() {
    await viewer.selectLoadCase(1);
    panel.resultKindSelect.setValue("memberDiagram", { emit: true });
    await conditionPromise(() => viewer.result?.kind === "memberDiagram", "member results to load");
  }

  function selectMember() {
    const object = viewer.renderer.pickables.find((candidate) =>
      candidate.userData.gravissEntities?.some((entity) => entity.id === 10),
    );
    viewer.renderer.setSelected({
      type: "element",
      entity: viewer.geometry.elements[0],
      entityIndex: 0,
      instanceId: 0,
      object,
    });
  }

  it("offers source-supported quantities and actual components, with signed engineering units", async () => {
    assert.deepEqual(
      panel.resultKindSelect.items.map(({ value }) => value),
      ["displacement", "memberDiagram"],
    );
    await showForces();
    assert.equal(panel.beamSection.hidden, false);
    assert.deepEqual(
      panel.forceComponentSelect.items
        .filter(({ disabled }) => !disabled)
        .map(({ value }) => value),
      ["N", "Mz"],
    );
    assert.equal(panel.forceMin.textContent, "-12 kN");
    assert.equal(panel.forceMax.textContent, "+6 kN");
    assert.equal(panel.forceMinLocation.textContent, "Member 10 · x = 0 m");
    assert.equal(panel.forceCount.textContent, "1 of 1 members · 4 stations");
    panel.forceComponentSelect.setValue("Mz", { emit: true });
    assert.equal(viewer.getResultsState().component, "Mz");
    assert.equal(panel.forceMin.textContent, "0 kN·m");
    assert.equal(panel.forceMax.textContent, "+24 kN·m");
    assert.equal(panel.forceScaleUnit.textContent, "m/(kN·m)");
    assert.equal(panel.forcePlaneSelect.element.title, "Positive ordinate: −local y");
    assert.equal(panel.playButton.disabled, true);
    assert.equal(panel.periodInput.disabled, true);
    assert.equal(panel.positionSlider.disabled, true);
    assert.equal(panel.scaleInput.disabled, true);
    assert.equal(panel.colorToggle.disabled, true);
    assert.equal(panel.resultStatus.textContent, "LC 1 · Member loads · Member results");
  });

  it("derives categories, arbitrary quantity names, display units and scale conversion from the source catalog", async () => {
    await showForces();
    assert.deepEqual(
      panel.memberGroupSelect.items.map(({ label }) => label),
      ["Forces", "Displacements", "Bedding", "Stresses"],
    );
    panel.memberGroupSelect.setValue("Displacements", { emit: true });
    assert.equal(viewer.getResultsState().component, "ux");
    assert.deepEqual(
      panel.forceComponentSelect.items.map(({ label }) => label),
      ["Axial displacement [mm]"],
    );
    assert.equal(panel.forceMin.textContent, "0 mm");
    assert.equal(panel.forceMax.textContent, "+4 mm");
    assert.equal(panel.forceScaleUnit.textContent, "m/mm");
    input(panel.forceScaleInput, "0.25");
    assert.equal(viewer.getResultsState().diagramScale, 250);
    assert.equal(Number(panel.forceScaleInput.value), 0.25);
    panel.forceScaleAuto.click();
    panel.memberGroupSelect.setValue("Stresses", { emit: true });
    assert.equal(viewer.getResultsState().component, "stressTop");
    assert.equal(panel.forceMin.textContent, "-1 MPa");
    assert.equal(panel.forceMax.textContent, "+4 MPa");
    assert.equal(panel.forceScaleUnit.textContent, "m/MPa");
    assert.equal(panel.forcePlaneSelect.element.title, "Positive ordinate: +local z");
  });

  it("keeps unavailable station values distinct from zero for partial and entirely missing quantities", async () => {
    await showForces();
    panel.memberGroupSelect.setValue("Bedding", { emit: true });
    assert.equal(panel.forceMin.textContent, "+3 kN/m");
    assert.equal(panel.forceMax.textContent, "+7 kN/m");
    assert.equal(panel.forceScaleUnit.textContent, "m/(kN/m)");
    selectMember();
    assert.deepEqual(
      [...panel.forceStations.children].map((row) => row.lastElementChild.textContent),
      ["Unavailable", "+3", "Unavailable", "+7"],
    );
    session.getResult = async () => {
      const result = memberResult();
      result.elements[0].stations.forEach(({ values }) => {
        values[3] = null;
      });
      return result;
    };
    await viewer.selectLoadCase(1);
    assert.equal(panel.forceExtrema.hidden, true);
    assert.equal(panel.forceMin.textContent, "—");
    assert.equal(panel.forceMax.textContent, "—");
    assert.equal(panel.forceEmpty.textContent, "No values for Bedding force in the visible model.");
  });

  it("converts diagram scale to SI independently of deformation amplification and changes drawing options", async () => {
    await showForces();
    const amplification = viewer.getResultsState().scale;
    panel.forceScaleInput.focus();
    input(panel.forceScaleInput, "0.25");
    assert.ok(isCloseTo(viewer.getResultsState().diagramScale, 0.00025, 10));
    assert.ok(isCloseTo(viewer.renderer.getMemberDiagramSummary().scale, 0.00025, 10));
    assert.equal(viewer.getResultsState().scale, amplification);
    input(panel.forceScaleInput, "0");
    assert.equal(panel.forceScaleInput.getAttribute("aria-invalid"), "true");
    assert.equal(panel.forceScaleError.hidden, false);
    assert.ok(isCloseTo(viewer.getResultsState().diagramScale, 0.00025, 10));
    input(panel.forceScaleInput, "-2");
    assert.ok(isCloseTo(viewer.getResultsState().diagramScale, 0.00025, 10));
    input(panel.forceScaleInput, "1e308");
    assert.equal(panel.forceScaleInput.getAttribute("aria-invalid"), "true");
    assert.equal(panel.forceScaleError.hidden, false);
    assert.match(panel.forceScaleError.textContent, /coordinate|range|finite/i);
    assert.ok(isCloseTo(viewer.getResultsState().diagramScale, 0.00025, 10));
    assert.ok(isCloseTo(viewer.activeGraphic.results.diagramScale, 0.00025, 10));
    assert.ok(isCloseTo(viewer.renderer.getMemberDiagramSummary().scale, 0.00025, 10));
    panel.forceScaleAuto.click();
    assert.equal(viewer.getResultsState().diagramScale, "auto");
    const automatic = viewer.renderer.getMemberDiagramSummary().scale;
    panel.forceScaleAuto.click();
    assert.equal(viewer.getResultsState().diagramScale, automatic);
    panel.forcePlaneSelect.setValue("z", { emit: true });
    panel.forceFlip.click();
    panel.forceFilled.click();
    panel.forceLabels.click();
    const state = viewer.getResultsState();
    assert.equal(state.diagramPlane, "z");
    assert.equal(state.diagramFlip, true);
    assert.equal(state.diagramFilled, false);
    assert.equal(state.diagramLabels, false);
    assert.equal(panel.forceMin.textContent, "-12 kN");
    assert.equal(panel.forceMax.textContent, "+6 kN");
    assert.equal(viewer.activeGraphic.results.diagramScale, automatic);
  });

  it("distinguishes a quantity being loaded or failing from the displacement still displayed", async (t) => {
    await viewer.selectLoadCase(1);
    let reject;
    t.mock.method(
      session,
      "getResult",
      () =>
        new Promise((_resolve, rejectPromise) => {
          reject = rejectPromise;
        }),
    );
    const loading = viewer.setResultKind("memberDiagram");
    assert.equal(panel.resultKindSelect.value, "memberDiagram");
    assert.equal(panel.forceEmpty.textContent, "Loading member results…");
    assert.equal(
      panel.resultStatus.textContent,
      "Loading LC 1 · Member loads · Member results · still displaying LC 1 · Member loads · Displacement",
    );
    assert.equal(panel.forceComponentSelect.element.disabled, true);
    reject(new Error("Member results unavailable"));
    await loading;
    assert.equal(viewer.result.kind, "displacement");
    assert.ok(panel.resultError.textContent.includes("Member results: Member results unavailable"));
    assert.equal(panel.resultStatus.textContent, "LC 1 · Member loads · Displacement");
    assert.equal(panel.resultKindSelect.value, "memberDiagram");
    const diagramRequest = Promise.resolve(memberResult());
    session.getResult.mock.mockImplementation(() => diagramRequest);
    panel.retryButton.click();
    await conditionPromise(
      () => viewer.result?.kind === "memberDiagram",
      "failed member results to retry",
    );
    assert.equal(panel.resultError.hidden, true);
  });

  it("reports an empty field or hidden members without fabricating zero extrema", async () => {
    await showForces();
    viewer.toggleVisibility("members");
    assert.equal(panel.forceExtrema.hidden, true);
    assert.equal(panel.forceEmpty.textContent, "No values for Axial force in the visible model.");
    assert.equal(panel.forceMin.textContent, "—");
    viewer.toggleVisibility("members");
    assert.equal(panel.forceExtrema.hidden, false);
    session.getResult = async () => ({ ...memberResult(), elements: [] });
    await viewer.selectLoadCase(1);
    assert.equal(panel.forceExtrema.hidden, true);
    assert.equal(panel.forceEmpty.textContent, "This load case contains no member results.");
    assert.equal(panel.forceMax.textContent, "—");
  });

  it("discloses when the viewport label budget leaves values available only in the station readout", async (t) => {
    await showForces();
    const summary = viewer.renderer.getMemberDiagramSummary();
    const diagramSummary = {
      ...summary,
      labelsTotal: 340,
      labelsShown: 300,
    };
    t.mock.method(viewer.renderer, "getMemberDiagramSummary", () => diagramSummary);
    panel.update();
    assert.equal(panel.forceLabelNotice.hidden, false);
    assert.equal(
      panel.forceLabelNotice.textContent,
      "Showing 300 of 340 labels. Select a member to inspect its stations.",
    );
    panel.forceLabels.click();
    assert.equal(panel.forceLabelNotice.hidden, true);
  });

  it("shows selected member stations with distinct left and right limits at force jumps", async () => {
    await showForces();
    selectMember();
    assert.equal(panel.forceSelected.hidden, false);
    assert.equal(panel.forceSelectedTitle.textContent, "Member 10");
    assert.deepEqual(
      [...panel.forceStations.children].map((row) =>
        [...row.children].map((cell) => cell.textContent),
      ),
      [
        ["0", "-12"],
        ["4−", "-12"],
        ["4+", "+6"],
        ["8", "+6"],
      ],
    );
    panel.forceComponentSelect.setValue("Mz", { emit: true });
    assert.equal(panel.forceStationQuantity.textContent, "Mz [kN·m]");
    viewer.renderer.setSelected(null);
    assert.equal(panel.forceSelected.hidden, true);
    assert.equal(panel.forceStations.children.length, 0);
  });
});

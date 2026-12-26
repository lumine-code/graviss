const { describe, before, afterEach, it } = require("node:test");
const assert = require("node:assert/strict");
const { GravissRenderer } = require("../../lib/renderer");
const { loadThreeRuntime } = require("../../lib/three-runtime");

const AXIAL = {
  id: "N",
  title: "Axial force",
  group: "Internal forces",
  unit: "N",
  displayUnit: "kN",
  displayFactor: 0.001,
  plane: "y",
  directionSign: 1,
};
const MOMENT = {
  id: "Mz",
  title: "Bending moment z",
  group: "Internal forces",
  unit: "N·m",
  displayUnit: "kN·m",
  displayFactor: 0.001,
  plane: "y",
  directionSign: -1,
};

describe("Graviss member-diagram result rendering", () => {
  let runtime;
  let renderer;

  before(async () => {
    runtime = await loadThreeRuntime();
  });
  afterEach(() => {
    renderer?.memberDiagram?.dispose();
    renderer?.scene.traverse((object) => {
      object.geometry?.dispose();
      if (Array.isArray(object.material)) object.material.forEach((material) => material.dispose());
      else object.material?.dispose();
    });
    renderer?.frameRateMeter.dispose();
    renderer = null;
  });

  function create(prepare = null) {
    const { THREE, OrbitControls, ...wideLines } = runtime;
    const geometry = {
      nodes: [
        { id: 1, x: 0, y: 0, z: 0 },
        { id: 2, x: 4, y: 0, z: 0 },
        { id: 3, x: 8, y: 0, z: 0 },
      ],
      elements: [
        { id: "a", kind: "beam", nodeIds: [1, 2] },
        { id: "b", kind: "beam", nodeIds: [2, 3] },
      ].map((element) => ({ ...element, localAxes: { x: [1, 0, 0], y: [0, 1, 0], z: [0, 0, 1] } })),
      supports: [],
    };
    prepare?.(geometry);
    renderer = new GravissRenderer({}, geometry, {}, THREE, OrbitControls, wideLines);
    renderer.requestRender = () => {};
    renderer.updateDepthRange = () => {};
    renderer.scene = new THREE.Scene();
    renderer.worldUp = new THREE.Vector3(0, 0, 1);
    renderer.modelYAxis = new THREE.Vector3(0, 1, 0);
    renderer.colors = Object.fromEntries(
      ["element", "shell", "node", "support", "spring", "coupling", "ineffective"].map((key) => [
        key,
        new THREE.Color(0xffffff),
      ]),
    );
    renderer.colors.selected = new THREE.Color(0xffcc00);
    renderer.createModelGeometry();
    renderer.applyVisibility();
    renderer.setMemberDiagramOptions({ labels: false });
    return renderer;
  }

  function result() {
    return {
      kind: "memberDiagram",
      loadCaseId: 1,
      components: [AXIAL, MOMENT],
      elements: [
        {
          id: "a",
          stations: [
            { x: 0, values: [1000, -2000] },
            { x: 2, values: [1000, 2000] },
            { x: 2, values: [-500, 2000] },
            { x: 4, values: [-500, 0] },
          ],
        },
        {
          id: "b",
          stations: [
            { x: 0, values: [3000, 0] },
            { x: 4, values: [3000, 0] },
          ],
        },
      ],
    };
  }

  it("draws a force result on the undeformed model and stops displacement colour and animation", () => {
    const model = create();
    model.setResult({
      kind: "displacement",
      loadCaseId: 1,
      components: 3,
      nodes: { ids: [2], values: [0, 0, 1] },
    });
    model.setDeformationScale(1);
    model.setColorByDisplacement(true);
    model.getAnimation().start();
    model.setResult(result());
    assert.deepEqual(Array.from(model.nodePositions), Array.from(model.restPositions));
    assert.equal(model.deformation.result, null);
    assert.equal(model.colorByDisplacement, false);
    assert.equal(model.getAnimation().running, false);
    model.getAnimation().start();
    assert.equal(model.getAnimation().running, false);
    assert.equal(model.setColorByDisplacement(true), false);
    assert.partialDeepStrictEqual(model.getMemberDiagramSummary(), {
      min: -500,
      max: 3000,
      elementCount: 2,
      stationCount: 6,
    });
  });

  it("keeps all one-sided station data and resolves selections from diagram faces", (t) => {
    const model = create();
    model.setResult(result());
    const mesh = model.memberDiagram.pickables.find((object) => object.isMesh);
    const hit = model.resolveIntersection({ object: mesh, faceIndex: 0 });
    assert.equal(hit.entity.id, "a");
    model.setSelected(hit);
    assert.deepEqual(model.getMemberDiagramSummary().selected.stations, [
      { x: 0, value: 1000 },
      { x: 2, value: 1000 },
      { x: 2, value: -500 },
      { x: 4, value: -500 },
    ]);
    const oldGeometry = mesh.geometry;
    const dispose = t.mock.method(oldGeometry, "dispose");
    model.setMemberDiagramOptions({ component: "Mz" });
    assert.ok(dispose.mock.callCount() > 0);
    assert.equal(model.selected.entity.id, "a");
    assert.notEqual(model.selected.object.geometry, oldGeometry);
    assert.equal(model.getMemberDiagramSummary().directionSign, -1);
    assert.equal(model.getMemberDiagramSummary().selected.stations[0].value, -2000);
  });

  it("intersects activity, element filtering and member-layer visibility in geometry and extrema", () => {
    const model = create();
    model.setResult({ ...result(), activeElementIds: ["a"] });
    assert.equal(model.getMemberDiagramSummary().max, 1000);
    assert.equal(model.getMemberDiagramSummary().elementCount, 1);
    model.setElementFilter((element) => element.id === "b");
    assert.partialDeepStrictEqual(model.getMemberDiagramSummary(), {
      empty: true,
      min: null,
      max: null,
    });
    assert.ok(model.memberDiagram.pickables.length === 0);
    model.setElementFilter(null);
    model.setVisibility("members", false);
    assert.equal(model.getMemberDiagramSummary().empty, true);
    model.setVisibility("members", true);
    assert.equal(model.getMemberDiagramSummary().max, 1000);
    model.setResult(null);
    assert.equal(model.getMemberDiagramSummary(), null);
    assert.equal(
      model.pickables.some((object) => object.userData.gravissMemberDiagram),
      false,
    );
  });

  it("fills only intervals with area and includes manually scaled ordinates in export bounds", () => {
    const model = create();
    const field = result();
    field.elements = [field.elements[0]];
    model.setMemberDiagramOptions({ scale: 0.01 });
    model.setResult(field);
    const fills = model.memberDiagram.pickables.filter((object) => object.isMesh);
    // Two rectangular intervals, four triangles; the x=2 jump has no area.
    assert.equal(
      fills.reduce((sum, mesh) => sum + mesh.geometry.attributes.position.count, 0),
      12,
    );
    const bounds = model.visibleModelBounds();
    assert.equal(bounds.max.y, 10);
    assert.equal(bounds.min.y, -5);
    model.setMemberDiagramOptions({ flip: true, filled: false });
    assert.equal(model.visibleModelBounds().min.y, -10);
    assert.equal(
      model.memberDiagram.pickables.every((object) => object.isLineSegments),
      true,
    );
    assert.equal(model.getMemberDiagramSummary().min, -500);
  });

  it("disposes label textures on option changes and includes their camera-facing corners", (t) => {
    const model = create();
    model.camera = new model.THREE.OrthographicCamera(-20, 20, 20, -20, 0.1, 100);
    model.camera.position.set(0, 0, 10);
    model.camera.lookAt(0, 0, 0);
    model.camera.updateMatrixWorld(true);
    model.setResult(result());
    model.setMemberDiagramOptions({ labels: true });
    const label = model.memberDiagram.labels[0];
    const dispose = t.mock.method(label.material.map, "dispose");
    let corners = 0;
    model.memberDiagram.forEachLabelCorner(model.camera, (point) => {
      assert.equal(model.visibleModelBounds().containsPoint(point), true);
      corners += 1;
    });
    assert.equal(corners, model.getMemberDiagramSummary().labelsShown * 4);
    model.setMemberDiagramOptions({ labels: false });
    assert.ok(dispose.mock.callCount() > 0);
    assert.ok(model.memberDiagram.labels.length === 0);
  });

  it("culls overlapping labels by selection priority without rebuilding textures or fitting feedback", (t) => {
    const model = create();
    model.camera = new model.THREE.OrthographicCamera(-10, 10, 10, -10, 0.1, 100);
    model.camera.position.set(0, 0, 10);
    model.camera.lookAt(0, 0, 0);
    const field = result();
    field.elements.forEach((row) => {
      row.stations = [
        { x: 0, values: [1000, 0] },
        { x: 4, values: [1000, 0] },
      ];
    });
    model.setResult(field, { labels: true });
    assert.equal(model.getMemberDiagramSummary().labelsTotal, 4);
    assert.equal(model.getMemberDiagramSummary().labelsShown, 3);
    const bounds = model.visibleModelBounds();
    model.memberDiagram.select("b");
    model.updateMemberDiagramLabels();
    assert.equal(
      model.memberDiagram.labels.find(
        (sprite) =>
          sprite.userData.gravissMemberId === "b" && sprite.userData.gravissMemberStation === 0,
      ).visible,
      true,
    );
    assert.equal(
      model.memberDiagram.labels.find(
        (sprite) =>
          sprite.userData.gravissMemberId === "a" && sprite.userData.gravissMemberStation === 4,
      ).visible,
      false,
    );
    assert.equal(model.visibleModelBounds().equals(bounds), true);
    let corners = 0;
    model.memberDiagram.forEachLabelCorner(model.camera, () => {
      corners += 1;
    });
    assert.equal(corners, 12);
    const textures = model.memberDiagram.labels.map((sprite) => sprite.material.map);
    const createLabels = t.mock.method(model.memberDiagram, "createLabels");
    model.camera.position.set(10, 0, 0);
    model.camera.lookAt(0, 0, 0);
    model.updateMemberDiagramLabels();
    model.updateMemberDiagramLabels();
    assert.equal(model.getMemberDiagramSummary().labelsShown, 1);
    assert.equal(createLabels.mock.callCount(), 0);
    assert.equal(
      model.memberDiagram.labels.every((sprite, index) => sprite.material.map === textures[index]),
      true,
    );
  });

  it("preserves typed element and node ids and normalizes supplied axis lengths", () => {
    // Numeric 1 and string "1" are distinct ids throughout the source contract.
    const model = create((geometry) => {
      geometry.nodes[0].id = "1";
      geometry.nodes[2].id = 1;
      geometry.elements[0].id = 1;
      geometry.elements[0].nodeIds = ["1", 2];
      geometry.elements[1].id = "1";
      geometry.elements[1].nodeIds = [2, 1];
      geometry.elements[0].localAxes = { x: [2, 0, 0], y: [0, 3, 0], z: [0, 0, 4] };
    });
    model.setMemberDiagramOptions({ scale: 0.001 });
    const field = result();
    field.elements[0].id = 1;
    field.elements[1].id = "1";
    model.setResult(field);
    const records = model.memberDiagram.records;
    assert.deepEqual(records[0].origin, [0, 0, 0]);
    assert.deepEqual(records[1].origin, [4, 0, 0]);
    assert.deepEqual(records[0].point({ x: 2, value: 1000 }), [2, 1, 0]);
    model.memberDiagram.select("1");
    assert.equal(model.getMemberDiagramSummary().selected.max, 3000);
    model.memberDiagram.select(1);
    assert.equal(model.getMemberDiagramSummary().selected.max, 1000);
  });

  it("preserves the displayed result and options when finite values overflow GPU coordinates", (t) => {
    const model = create();
    const field = result();
    model.setMemberDiagramOptions({ scale: 0.001 });
    model.setResult(field);
    const diagram = model.memberDiagram;
    const pickables = model.pickables.slice();
    const dispose = t.mock.method(diagram, "dispose");
    assert.throws(() => model.setMemberDiagramOptions({ scale: 1e300 }), RangeError);
    assert.equal(model.memberDiagramOptions.scale, 0.001);
    assert.equal(model.memberDiagram === diagram, true);
    const impossible = result();
    impossible.elements[0].stations[0].values[0] = 1e100;
    impossible.activeElementIds = ["a"];
    assert.throws(() => model.setResult(impossible), RangeError);
    assert.equal(model.memberDiagramResult, field);
    assert.equal(model.activeElementIds, null);
    assert.equal(model.pickables.length, pickables.length);
    assert.equal(
      model.pickables.every((object, index) => object === pickables[index]),
      true,
    );
    assert.equal(model.memberDiagram === diagram, true);
    assert.equal(dispose.mock.callCount(), 0);
    model.setVisibility("members", false);
    assert.throws(() => model.setMemberDiagramOptions({ scale: 1e300 }), RangeError);
    model.setVisibility("members", true);
    assert.equal(model.getMemberDiagramSummary().scale, 0.001);
  });

  it("renders source-defined quantities in their own units without core registration", () => {
    const model = create();
    const quantity = {
      id: "custom-rotation",
      title: "Section rotation",
      group: "Local deformation",
      unit: "rad",
      displayUnit: "mrad",
      displayFactor: 1000,
      plane: "z",
      directionSign: -1,
    };
    model.setResult(
      {
        kind: "memberDiagram",
        loadCaseId: 1,
        components: [quantity],
        elements: [
          {
            id: "a",
            stations: [
              { x: 0, values: [0.001] },
              { x: 4, values: [-0.002] },
            ],
          },
        ],
      },
      { component: quantity.id, scale: 100 },
    );
    {
      const actualFields = model.getMemberDiagramSummary();
      assert.deepEqual(
        {
          component: actualFields.component,
          quantity: actualFields.quantity,
          unit: actualFields.unit,
          displayUnit: actualFields.displayUnit,
          displayFactor: actualFields.displayFactor,
          min: actualFields.min,
          max: actualFields.max,
          scale: actualFields.scale,
          plane: actualFields.plane,
          directionSign: actualFields.directionSign,
        },
        {
          component: quantity.id,
          quantity,
          unit: "rad",
          displayUnit: "mrad",
          displayFactor: 1000,
          min: -0.002,
          max: 0.001,
          scale: 100,
          plane: "z",
          directionSign: -1,
        },
      );
    }
    assert.deepEqual(model.memberDiagram.records[0].point({ x: 4, value: -0.002 }), [4, 0, 0.2]);
    const damping = {
      ...quantity,
      id: "provider-damping",
      title: "Damping coefficient",
      unit: "N·s/m",
      displayUnit: "kN·s/m",
      displayFactor: 0.001,
    };
    model.setResult(
      {
        kind: "memberDiagram",
        loadCaseId: 1,
        components: [damping],
        elements: [
          {
            id: "a",
            stations: [
              { x: 0, values: [2000] },
              { x: 4, values: [4000] },
            ],
          },
        ],
      },
      { component: damping.id, scale: "auto" },
    );
    assert.partialDeepStrictEqual(model.getMemberDiagramSummary(), {
      unit: "N·s/m",
      displayUnit: "kN·s/m",
      displayFactor: 0.001,
      min: 2000,
      max: 4000,
    });
  });

  it("leaves gaps unfilled, preserves missing station values and draws isolated ordinates", () => {
    const model = create();
    model.setResult({
      kind: "memberDiagram",
      loadCaseId: 1,
      components: [AXIAL],
      elements: [
        {
          id: "a",
          stations: [
            { x: 0, values: [1000] },
            { x: 1, values: [null] },
            { x: 2, values: [-500] },
            { x: 3, values: [null] },
            { x: 4, values: [null] },
          ],
        },
        {
          id: "b",
          stations: [
            { x: 0, values: [null] },
            { x: 4, values: [null] },
          ],
        },
      ],
    });
    assert.partialDeepStrictEqual(model.getMemberDiagramSummary(), {
      min: -500,
      max: 1000,
      elementCount: 1,
      stationCount: 2,
      empty: false,
    });
    assert.equal(
      model.memberDiagram.pickables.every((object) => object.isLineSegments),
      true,
    );
    assert.equal(
      model.memberDiagram.pickables.reduce(
        (count, object) => count + object.geometry.attributes.position.count,
        0,
      ),
      4,
    );
    model.memberDiagram.select("a");
    assert.deepEqual(model.getMemberDiagramSummary().selected.stations[1], { x: 1, value: null });
    model.memberDiagram.select("b");
    assert.equal(model.getMemberDiagramSummary().selected.min, null);
    assert.equal(model.getMemberDiagramSummary().selected.max, null);
    model.setElementFilter((element) => element.id === "b");
    assert.partialDeepStrictEqual(model.getMemberDiagramSummary(), {
      empty: true,
      min: null,
      max: null,
      stationCount: 0,
    });
  });

  it("commits the new result and final diagram options together", () => {
    const model = create();
    const oldResult = result();
    oldResult.elements[0].stations[0].values[0] = 1e30;
    model.setResult(oldResult, { scale: "auto" });
    // This scale cannot draw the old result, but is valid for the new one.
    const scale = 1e10;
    assert.throws(() => model.setMemberDiagramOptions({ scale }), RangeError);
    model.setResult(result(), { scale, component: "Mz" });
    assert.equal(model.getMemberDiagramSummary().component, "Mz");
    assert.equal(model.getMemberDiagramSummary().scale, scale);
    assert.equal(model.memberDiagramOptions.scale, scale);
  });

  it("draws each point quantity as a separate ordinate without interpolation or fill", () => {
    const model = create();
    const quantity = {
      ...MOMENT,
      id: "hinge-reaction",
      title: "Hinge reaction",
      interpolation: "point",
    };
    model.setResult(
      {
        kind: "memberDiagram",
        loadCaseId: 1,
        components: [quantity],
        elements: [
          {
            id: "a",
            stations: [
              { x: 0, values: [1000] },
              { x: 1, values: [500] },
              { x: 2, values: [null] },
              { x: 3, values: [-750] },
              { x: 4, values: [0] },
            ],
          },
        ],
      },
      { component: quantity.id, scale: 0.001, filled: true, labels: true },
    );
    {
      const actualFields = model.getMemberDiagramSummary();
      assert.deepEqual(
        {
          min: actualFields.min,
          max: actualFields.max,
          stationCount: actualFields.stationCount,
          labelsShown: actualFields.labelsShown,
          quantity: actualFields.quantity,
        },
        {
          min: -750,
          max: 1000,
          stationCount: 4,
          labelsShown: 4,
          quantity,
        },
      );
    }
    assert.equal(
      model.memberDiagram.pickables.every((object) => object.isLineSegments),
      true,
    );
    let vertices = 0;
    for (const object of model.memberDiagram.pickables) {
      const position = object.geometry.attributes.position;
      vertices += position.count;
      for (let vertex = 0; vertex < position.count; vertex += 2)
        assert.equal(position.getX(vertex), position.getX(vertex + 1));
    }
    assert.equal(vertices, 6);
    model.memberDiagram.select("a");
    assert.deepEqual(model.getMemberDiagramSummary().selected.stations[2], { x: 2, value: null });
  });

  it("falls back to the first component carrying samples when restoring an unknown quantity", () => {
    const model = create();
    model.setResult(
      {
        kind: "memberDiagram",
        loadCaseId: 1,
        components: [AXIAL, MOMENT],
        elements: [
          {
            id: "a",
            stations: [
              { x: 0, values: [null, 2] },
              { x: 4, values: [null, 4] },
            ],
          },
        ],
      },
      { component: "quantity-from-another-source" },
    );
    assert.equal(model.getMemberDiagramSummary().component, "Mz");
    assert.equal(model.getMemberDiagramSummary().max, 4);
  });

  it("restores saved graphic options atomically through the real view loading path", async (t) => {
    const { Emitter } = require("lumine");
    const GravissView = require("../../lib/graviss-view");
    const model = create();
    const previous = result();
    previous.elements[0].stations[0].values[0] = 1e30;
    model.setResult(previous);
    let resolveRead;
    const viewer = Object.create(GravissView.prototype);
    Object.assign(viewer, {
      destroyed: false,
      renderer: model,
      geometry: model.geometry,
      result: previous,
      resultsState: { kind: "memberDiagram", component: "N", diagramLabels: false, loadCaseId: 1 },
      description: { capabilities: { results: { loadCases: true, memberDiagram: true } } },
      loadCases: [
        { id: 1, title: "Previous", kind: "linear" },
        { id: 2, title: "Next", kind: "linear" },
      ],
      resultRequest: 0,
      resultSelection: null,
      resultRead: null,
      emitter: new Emitter(),
      recordResultsState: t.mock.fn(),
      session: {
        getResult: () =>
          new Promise((resolve) => {
            resolveRead = resolve;
          }),
      },
    });
    try {
      const pending = viewer.applyGraphicResults({
        kind: "memberDiagram",
        loadCaseId: 2,
        component: "N",
        diagramScale: 1e10,
        diagramLabels: false,
      });
      assert.equal(model.memberDiagramResult === previous, true);
      assert.equal(model.getMemberDiagramSummary().automatic, true);
      const next = { ...result(), loadCaseId: 2 };
      resolveRead(next);
      assert.equal((await pending) === next, true);
      assert.equal(viewer.result === next, true);
      assert.equal(viewer.resultsError, null);
      assert.equal(model.memberDiagramResult === next, true);
      assert.equal(model.getMemberDiagramSummary().scale, 1e10);
      assert.equal(model.getMemberDiagramSummary().max, 3000);
      assert.equal(viewer.recordResultsState.mock.callCount(), 0);

      const validDiagram = model.memberDiagram;
      const invalidRead = viewer.applyGraphicResults({
        kind: "memberDiagram",
        loadCaseId: 1,
        component: "N",
        diagramScale: 1e10,
        diagramLabels: false,
      });
      resolveRead(previous);
      assert.equal(await invalidRead, null);
      assert.equal(viewer.resultsError instanceof RangeError, true);
      assert.equal(viewer.result === next, true);
      assert.equal(model.memberDiagram === validDiagram, true);
      assert.equal(model.getMemberDiagramSummary().max, 3000);
    } finally {
      viewer.cancelResultSelection();
      viewer.emitter.dispose();
    }
  });
});

describe("Graviss member-diagram WebGL export", () => {
  let renderer;
  let root;

  afterEach(() => {
    renderer?.destroy();
    root?.remove();
  });

  it("renders signed diagrams and value labels in the exported PNG", async () => {
    root = document.createElement("div");
    root.className = "graviss";
    root.style.cssText = "position:absolute;inset:0;width:800px;height:500px";
    root.innerHTML = `<div class="host" style="width:800px;height:500px"></div>
      <canvas class="graviss-view-cube" style="width:80px;height:80px"></canvas>
      <svg class="graviss-axis-gizmo">${["x", "y", "z"].map((axis) => `<g data-gizmo-axis="${axis}"><line/><circle/><text/></g>`).join("")}</svg>`;
    globalThis.attachToDOM(root);
    renderer = await GravissRenderer.create(
      root.querySelector(".host"),
      {
        nodes: [
          { id: 1, x: 0, y: 0, z: 0 },
          { id: 2, x: 8, y: 0, z: 0 },
        ],
        elements: [
          {
            id: 1,
            kind: "beam",
            nodeIds: [1, 2],
            localAxes: { x: [1, 0, 0], y: [0, 1, 0], z: [0, 0, 1] },
          },
        ],
        supports: [],
      },
      {},
      { deferInitialRender: true },
    );
    renderer.setResult({
      kind: "memberDiagram",
      loadCaseId: 1,
      components: [MOMENT],
      elements: [
        {
          id: 1,
          stations: [
            { x: 0, values: [-12000] },
            { x: 2, values: [0] },
            { x: 4, values: [18000] },
            { x: 6, values: [0] },
            { x: 8, values: [-8000] },
          ],
        },
      ],
    });
    renderer.setMemberDiagramOptions({ component: "Mz", scale: 0.0001 });
    renderer.setProjection("orthographic");
    renderer.setStandardView("top");
    renderer.setVisibility("axes", false);
    renderer.setAppearance("cloud");
    renderer.resumeRendering();
    const viewportVisibility = renderer.memberDiagram.labels.map((label) => label.visible);
    const image = renderer.renderPrintImage(null, { maxEdge: 1000 });
    assert.deepEqual(
      renderer.memberDiagram.labels.map((label) => label.visible),
      viewportVisibility,
    );
    assert.equal(image.dataUrl.startsWith("data:image/png;base64,"), true);
    assert.ok(image.width > 0);
    const png = Buffer.from(image.dataUrl.split(",")[1], "base64");
    assert.ok(png.length > 3000);
    // Decode the actual export and verify both signed diagram colours, rather
    // than accepting a nonempty PNG containing only the structure/background.
    const decoded = new Image();
    decoded.src = image.dataUrl;
    await decoded.decode();
    const canvas = document.createElement("canvas");
    canvas.width = decoded.width;
    canvas.height = decoded.height;
    const context = canvas.getContext("2d");
    context.drawImage(decoded, 0, 0);
    const pixels = context.getImageData(0, 0, canvas.width, canvas.height).data;
    let red = 0;
    let blue = 0;
    for (let index = 0; index < pixels.length; index += 4) {
      if (pixels[index] > pixels[index + 2] + 50) red += 1;
      if (pixels[index + 2] > pixels[index] + 50) blue += 1;
    }
    assert.ok(red > 100);
    assert.ok(blue > 100);
    if (process.env.GRAVISS_MEMBER_DIAGRAM_SMOKE_OUTPUT)
      require("node:fs").writeFileSync(process.env.GRAVISS_MEMBER_DIAGRAM_SMOKE_OUTPUT, png);
    renderer.setResult({
      ...renderer.memberDiagramResult,
      components: [{ ...MOMENT, interpolation: "point" }],
    });
    const pointImage = renderer.renderPrintImage(null, { maxEdge: 1000 });
    const pointPng = Buffer.from(pointImage.dataUrl.split(",")[1], "base64");
    assert.ok(pointPng.length > 3000);
    assert.equal(renderer.getMemberDiagramSummary().labelsShown, 5);
    assert.equal(
      renderer.memberDiagram.pickables.every((object) => object.isLineSegments),
      true,
    );
    if (process.env.GRAVISS_MEMBER_DIAGRAM_SMOKE_OUTPUT)
      require("node:fs").writeFileSync(
        `${process.env.GRAVISS_MEMBER_DIAGRAM_SMOKE_OUTPUT}.points.png`,
        pointPng,
      );
  });
});

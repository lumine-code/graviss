const { describe, before, afterEach, it } = require("node:test");
const assert = require("node:assert/strict");
const { GravissRenderer } = require("../../lib/renderer");
const { loadThreeRuntime } = require("../../lib/three-runtime");

describe("Graviss deformation work", () => {
  let runtime;
  let renderer;

  before(async () => {
    runtime = await loadThreeRuntime();
  });

  afterEach(() => {
    renderer?.scene.traverse((object) => {
      object.geometry?.dispose();
      if (Array.isArray(object.material)) object.material.forEach((material) => material.dispose());
      else object.material?.dispose();
    });
    renderer?.frameRateMeter.dispose();
    renderer = null;
  });

  function create(geometry) {
    const { THREE, OrbitControls, ...wideLines } = runtime;
    renderer = new GravissRenderer({}, geometry, {}, THREE, OrbitControls, wideLines);
    renderer.requestRender = () => {};
    renderer.updateDepthRange = () => {};
    renderer.scene = new THREE.Scene();
    renderer.worldUp = new THREE.Vector3(0, 0, 1);
    renderer.modelYAxis = new THREE.Vector3(0, 1, 0);
    renderer.createModelGeometry();
    renderer.applyVisibility();
    return renderer;
  }

  function shells() {
    return {
      nodes: [
        { id: 1, x: 0, y: 0, z: 0 },
        { id: 2, x: 1, y: 0, z: 0 },
        { id: 3, x: 2, y: 0, z: 0 },
        { id: 4, x: 0, y: 1, z: 0 },
        { id: 5, x: 1, y: 1, z: 0 },
        { id: 6, x: 2, y: 1, z: 0 },
      ],
      elements: [
        {
          id: "A",
          kind: "shell",
          nodeIds: [1, 2, 5, 4],
          thickness: [0.2, 0.3, 0.3, 0.2],
          offset: 0.1,
        },
        {
          id: "B",
          kind: "shell",
          nodeIds: [2, 3, 6, 5],
          thickness: [0.3, 0.4, 0.4, 0.3],
          offset: 0.1,
        },
      ],
      supports: [],
    };
  }

  function result(nodes) {
    return {
      kind: "displacement",
      loadCaseId: 1,
      components: 6,
      nodes: {
        ids: nodes.map((node) => node.id),
        values: nodes.flatMap((node) => [
          0,
          0,
          node.x * node.y * 0.02,
          0.01 * node.y,
          0.01 * node.x,
          0,
        ]),
      },
      extent: 0.04,
    };
  }

  it("rebuilds thick shell topology and rest directors independently of the current phase", () => {
    const geometry = shells();
    const model = create(geometry);
    model.setResult(result(geometry.nodes));
    model.setDeformationScale(10);
    model.setDeformationPhase(0);
    const restNormals = Array.from(model.shellState.restNormals);
    const restPositions = Array.from(model.shellState.positions);
    const indices = Array.from(model.shellState.indexValues);
    for (const phase of [0.5, -0.5]) {
      model.setDeformationPhase(phase);
      const positions = Array.from(model.shellState.positions);
      model.setSectionRendering(false);
      model.setSectionRendering(true);
      assert.deepEqual(Array.from(model.shellState.restNormals), restNormals);
      assert.deepEqual(Array.from(model.shellState.indexValues), indices);
      assert.deepEqual(Array.from(model.shellState.positions), positions);
      model.setDeformationPhase(0);
      assert.deepEqual(Array.from(model.shellState.positions), restPositions);
    }
  });

  it("allocates one line segment for linear members and independent ranges for Hermite members", () => {
    const geometry = {
      nodes: [
        { id: 1, x: 0, y: 0, z: 0 },
        { id: 2, x: 1, y: 0, z: 0 },
        { id: 3, x: 2, y: 0, z: 0 },
      ],
      elements: [
        { id: "A", kind: "beam", nodeIds: [1, 2], lineInterpolation: "linear" },
        { id: "B", kind: "beam", nodeIds: [2, 3] },
      ],
      supports: [],
    };
    const model = create(geometry);
    const field = result(geometry.nodes);
    field.elements = geometry.elements.map((element) => ({
      id: element.id,
      stations: [
        { x: 0, u: [0, 0, 0], phi: [0.1, 0, 0.1], warping: 0.1 },
        { x: 1, u: [0, 0, 0], phi: [0.2, 0, -0.1], warping: 0.2 },
      ],
    }));
    model.setResult(field);
    model.setSectionRendering(false);
    assert.deepEqual(model.memberLines.userData.gravissLineSteps, [1, 8]);
    assert.deepEqual(model.memberLines.userData.gravissEntityRanges, [
      { start: 0, count: 2 },
      { start: 2, count: 16 },
    ]);
    assert.equal(model.memberLines.geometry.getAttribute("position").count, 18);
    model.setResult({ ...field, elements: [] });
    assert.deepEqual(model.memberLines.userData.gravissLineSteps, [1, 1]);
    assert.equal(model.memberLines.geometry.getAttribute("position").count, 4);
  });

  it("keeps local-axis buffers and materials while following the current element centre", () => {
    const geometry = shells();
    geometry.elements[0].localAxes = { x: [1, 0, 0], y: [0, 1, 0], z: [0, 0, 1] };
    const model = create(geometry);
    model.setResult(result(geometry.nodes));
    model.setVisibility("localAxes", true);
    const object = model.localAxes;
    const buffer = object.geometry.getAttribute("position");
    const colors = object.geometry.getAttribute("color");
    const positions = Array.from(buffer.array);
    model.setDeformationPhase(-0.5);
    assert.equal(model.localAxes, object);
    assert.equal(model.localAxes.geometry.getAttribute("position"), buffer);
    assert.equal(model.localAxes.geometry.getAttribute("color"), colors);
    assert.notDeepEqual(Array.from(buffer.array), positions);
    model.setSectionRendering(false);
    assert.equal(model.localAxes, object);
  });

  it("does not rewrite a zero-scaled pose, but accepts a new rotational field", (t) => {
    const geometry = shells();
    const model = create(geometry);
    model.setResult(result(geometry.nodes));
    model.setDeformationScale(0);
    const update = t.mock.method(model, "updateShellSurface");
    model.setDeformationPhase(-0.5);
    model.setDeformationPhase(0.5);
    assert.equal(update.mock.callCount(), 0);
    const field = result(geometry.nodes);
    field.extent = 0;
    field.nodes.values = geometry.nodes.flatMap(() => [0, 0, 0, 0.1, 0, 0]);
    model.setResult(field);
    model.setDeformationScale(1);
    assert.ok(update.mock.callCount() > 0);
    assert.notEqual(model.shellState.positions[2], 0.2);
  });

  it("filters shell triangles, zoom and edges without recomputing hidden element surfaces", () => {
    const geometry = shells();
    const model = create(geometry);
    model.setResult(result(geometry.nodes));
    const hidden = model.shellState.prepared[0];
    const positions = model.shellState.positions;
    const before = Array.from(
      positions.subarray(hidden.vertexStart * 3, (hidden.vertexStart + hidden.vertexCount) * 3),
    );
    model.setElementFilter((element) => element.id === "B");
    const state = model.shellState;
    assert.deepEqual(state.activeElementIndices, [1]);
    assert.equal(state.geometry.drawRange.count, state.prepared[1].indexCount);
    assert.equal(state.edgeGeometry.instanceCount, state.prepared[1].edgeCount);
    assert.equal(
      model.meshes.shells.userData.gravissZoomProxy.geometry.drawRange.count,
      state.zoomEntityRanges[1].count,
    );
    model.setDeformationPhase(-0.5);
    assert.deepEqual(
      Array.from(
        positions.subarray(hidden.vertexStart * 3, (hidden.vertexStart + hidden.vertexCount) * 3),
      ),
      before,
    );
    model.setElementFilter(null);
    assert.equal(state.geometry.drawRange.count, state.indexValues.length);
    assert.deepEqual(state.activeElementIndices, [0, 1]);
  });

  it("does not rewrite hidden edge buffers until they are shown again", () => {
    const geometry = shells();
    const model = create(geometry);
    model.setResult(result(geometry.nodes));
    const edges = model.shellState.edgeBuffer;
    model.setVisibility("mesh", false);
    const before = Array.from(edges.array);
    const version = edges.version;
    model.setDeformationPhase(-0.5);
    assert.deepEqual(Array.from(edges.array), before);
    assert.equal(edges.version, version);
    model.setVisibility("mesh", true);
    assert.notDeepEqual(Array.from(edges.array), before);
    assert.ok(edges.version > version);
  });

  it("clears a selected shell that the filter removes", () => {
    const geometry = shells();
    const model = create(geometry);
    model.colors = {
      shell: new model.THREE.Color(0xffffff),
      selected: new model.THREE.Color(0xff0000),
    };
    model.setSelected({
      type: "element",
      entity: geometry.elements[0],
      entityIndex: 0,
      object: model.meshes.shells,
    });
    assert.equal(model.selected.entity.id, "A");
    model.setElementFilter((element) => element.id === "B");
    assert.equal(model.selected, null);
  });
});

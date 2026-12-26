const { describe, it } = require("node:test");
const { sampleColorScale } = require("../../lib/color-scale");
const { useViewer, waitForScene, mountModel } = require("../support/viewer-fixture");
const assert = require("node:assert/strict");
const isCloseTo = require("../support/is-close-to");

describe("Graviss scalar and displacement fields", () => {
  const fixture = useViewer();

  it("reads the model as a field when asked, and as a structure otherwise", async () => {
    const model = {
      id: "coloured",
      title: "Coloured",
      format: "Spec fixture",
      createGeometry: () => ({
        nodes: [
          { id: 1, x: 0, y: 0, z: 0 },
          { id: 2, x: 6, y: 0, z: 0 },
          { id: 3, x: 12, y: 0, z: 0 },
        ],
        elements: [
          { id: "B1", kind: "beam", nodeIds: [1, 2], sectionId: "R" },
          { id: "B2", kind: "beam", nodeIds: [2, 3], sectionId: "R" },
        ],
        sections: [{ id: "R", shape: { kind: "rectangle", width: 0.2, height: 0.4 } }],
        supports: [],
      }),
    };
    const viewer = mountModel(fixture.mainModule, model);
    try {
      const renderer = await waitForScene(viewer);
      const fill = renderer.pickables.find((m) => m.userData.gravissColorKey === "element");
      const of = (id) => {
        const index = fill.userData.gravissEntities.findIndex((entity) => entity.id === id);
        const at = fill.userData.gravissEntityRanges[index].start * 3;
        return Array.from(fill.instanceColor.array.slice(at, at + 3));
      };
      const expectColor = (actual, expected) => {
        expected.forEach((channel, index) => assert.ok(isCloseTo(actual[index], channel, 6)));
      };
      const structure = of("B1");

      // A model with nothing to read is still read as a structure, whatever the
      // switch says.
      assert.equal(renderer.setColorByDisplacement(true), true);
      assert.equal(renderer.colorScaleRange(), null);
      assert.deepEqual(of("B1"), structure);

      // Only the far end moves, so the two elements cannot be the same colour.
      renderer.setResult({
        kind: "displacement",
        loadCaseId: 1,
        components: 3,
        nodes: { ids: [2, 3], values: [0, 0, -0.005, 0, 0, -0.02] },
        extent: 0.02,
      });
      assert.deepEqual(renderer.colorScaleRange(), { min: 0, max: 0.02 });
      assert.deepEqual(of("B1"), [0, 0.25, 2]);
      assert.deepEqual(of("B2"), [0.25, 1, 2]);
      // The existing instance-colour attribute carries the two end values and
      // a field marker. The shader samples the shared ramp between them, which
      // avoids another vertex attribute on already full WebGL layouts.
      assert.equal(fill.material.customProgramCacheKey(), "graviss-bend-displacement-field");

      // The phase moves the whole field at once, so it changes no colour.
      const painted = of("B2");
      renderer.setDeformationPhase(0.25);
      renderer.refreshInstanceColors();
      assert.deepEqual(of("B2"), painted);

      // A selection still says what is selected, and dropping it restores the
      // two-end field rather than its former constant average.
      renderer.setSelected({
        type: "element",
        entity: fill.userData.gravissEntities[1],
        entityIndex: 1,
        instanceId: 1,
        object: fill,
      });
      expectColor(of("B2"), renderer.colors.selected.toArray());
      renderer.setSelected(null);
      assert.deepEqual(of("B2"), painted);

      // Centreline mode interpolates the same field into its vertex colours.
      renderer.setSectionRendering(false);
      const lineColors = renderer.memberLines.geometry.getAttribute("color");
      const firstRange = renderer.memberLines.userData.gravissEntityRanges[0];
      expectColor(
        Array.from(lineColors.array.slice(firstRange.start * 3, firstRange.start * 3 + 3)),
        sampleColorScale(0),
      );
      expectColor(
        Array.from(lineColors.array.slice(firstRange.start * 3 + 3, firstRange.start * 3 + 6)),
        sampleColorScale(0.25),
      );

      renderer.setColorByDisplacement(false);
      renderer.setSectionRendering(true);
      const rebuilt = renderer.pickables.find(
        (mesh) => mesh.userData.gravissColorKey === "element",
      );
      assert.deepEqual(Array.from(rebuilt.instanceColor.array.slice(0, 3)), structure);
    } finally {
      viewer.destroy();
    }
  });

  it("interpolates displacement colours with the shell shape functions", async () => {
    const model = {
      id: "shell-field",
      title: "Shell field",
      format: "Spec fixture",
      createGeometry: () => ({
        nodes: [
          { id: 1, x: 0, y: 0, z: 0 },
          { id: 2, x: 2, y: 0, z: 0 },
          { id: 3, x: 2, y: 2, z: 0 },
          { id: 4, x: 0, y: 2, z: 0 },
        ],
        elements: [{ id: "Q1", kind: "shell", nodeIds: [1, 2, 3, 4] }],
        sections: [],
        supports: [],
      }),
    };
    const viewer = mountModel(fixture.mainModule, model);
    try {
      await conditionPromise(() => viewer.renderer != null, "the shell field to initialize");
      const renderer = viewer.renderer;
      renderer.setResult({
        kind: "displacement",
        loadCaseId: 1,
        components: 3,
        nodes: {
          ids: [1, 2, 3, 4],
          values: [0, 0, 0, 0.25, 0, 0, 0.5, 0, 0, 1, 0, 0],
        },
        extent: 1,
      });
      renderer.setColorByDisplacement(true);

      const shell = renderer.meshes.shells;
      const colors = shell.geometry.getAttribute("color");
      const displacement = shell.geometry.getAttribute("gravissDisplacement");
      const colorAt = (vertex) => Array.from(colors.array.slice(vertex * 3, vertex * 3 + 3));
      const expectColor = (actual, expected) => {
        expected.forEach((channel, index) => assert.ok(isCloseTo(actual[index], channel, 6)));
      };
      assert.deepEqual(Array.from(displacement.array.slice(0, 4)), [0, 0.25, 0.5, 1]);
      // The fifth Q4 vertex is the natural centre: four equal shape-function
      // weights, hence one quarter of the four nodal scalar values. The scalar
      // reaches the fragment shader before the ramp is sampled, so a blue-red
      // span still passes through cyan, green and yellow rather than purple.
      assert.ok(isCloseTo(displacement.getX(4), (0 + 0.25 + 0.5 + 1) / 4, 6));
      assert.equal(shell.material.customProgramCacheKey(), "graviss-shell-displacement-field");

      const entity = shell.userData.gravissEntities[0];
      renderer.setSelected({
        type: "element",
        entity,
        entityIndex: 0,
        instanceId: 0,
        object: shell,
      });
      assert.equal(displacement.getX(4), -1);
      expectColor(colorAt(4), renderer.colors.selected.toArray());
      renderer.setSelected(null);
      assert.ok(isCloseTo(displacement.getX(4), (0 + 0.25 + 0.5 + 1) / 4, 6));
    } finally {
      viewer.destroy();
    }
  });

  it("moves the model by a displacement field, and puts it back exactly", async (testContext) => {
    const model = {
      id: "deformed",
      title: "Deformed",
      format: "Spec fixture",
      createGeometry: () => ({
        nodes: [
          { id: 1, x: 0, y: 0, z: 0 },
          { id: 2, x: 6, y: 0, z: 0 },
          { id: 3, x: 12, y: 0, z: 0 },
        ],
        elements: [
          { id: "B1", kind: "beam", nodeIds: [1, 2], sectionId: "R" },
          { id: "B2", kind: "beam", nodeIds: [2, 3], sectionId: "R" },
        ],
        sections: [{ id: "R", shape: { kind: "rectangle", width: 0.2, height: 0.4 } }],
        supports: [],
      }),
    };
    const viewer = mountModel(fixture.mainModule, model);
    try {
      const renderer = await waitForScene(viewer);
      const fill = renderer.pickables.find((m) => m.userData.gravissColorKey === "element");
      const rest = Float32Array.from(fill.instanceMatrix.array);
      const restNodes = Float32Array.from(renderer.nodePositions);

      // The middle node sags a hundredth of a metre.
      const deformation = renderer.setResult({
        kind: "displacement",
        loadCaseId: 1,
        components: 3,
        nodes: { ids: [2], values: [0, 0, -0.01] },
        extent: 0.01,
      });

      // It picks its own scale, aiming the largest displacement at a fraction
      // of the model rather than at its true size.
      assert.equal(deformation.automatic, true);
      assert.ok(deformation.scale > 1);

      // Both members moved, because both meet that node.
      assert.notDeepEqual(Array.from(fill.instanceMatrix.array), Array.from(rest));
      const sagged = renderer.nodePositions[1 * 3 + 2];
      assert.ok(sagged < 0);
      assert.ok(isCloseTo(sagged, -0.01 * deformation.scale, 6));
      // The records the shells and the symbols read say the same thing as the
      // flat array the members read; two shapes of one answer.
      assert.ok(isCloseTo(renderer.drawnNodes[1].z, sagged, 6));
      // And the ends did not move at all.
      assert.equal(renderer.nodePositions[0], restNodes[0]);

      // Hidden marks do not rewrite thousands of instance matrices on every
      // frame. Revealing them catches them up once to the phase that is current
      // then, so the optimisation can never expose stale positions.
      renderer.setVisibility("nodes", false);
      const placeNodeSymbols = testContext.mock.method(renderer, "placeNodeSymbols");
      const nodeIndex = testContext.mock.method(renderer, "nodeIndex");
      renderer.setDeformationPhase(0.5);
      assert.equal(placeNodeSymbols.mock.callCount(), 0);
      assert.equal(nodeIndex.mock.callCount(), 0);
      renderer.setVisibility("nodes", true);
      assert.equal(placeNodeSymbols.mock.callCount(), 1);
      const nodeMatrix = new renderer.THREE.Matrix4();
      const nodePosition = new renderer.THREE.Vector3();
      renderer.nodeMesh.getMatrixAt(1, nodeMatrix);
      nodePosition.setFromMatrixPosition(nodeMatrix);
      assert.ok(isCloseTo(nodePosition.z, renderer.nodePositions[1 * 3 + 2], 6));
      renderer.setVisibility("nodes", false);

      // A scale of zero is the undeformed model, bit for bit — which is how a
      // user checks what moved against what did not.
      renderer.setDeformationScale(0);
      assert.deepEqual(Array.from(renderer.nodePositions), Array.from(restNodes));
      assert.deepEqual(Array.from(fill.instanceMatrix.array), Array.from(rest));

      // A phase runs the same field part of the way, and a negative one runs it
      // the other way — which is what a mode shape needs.
      renderer.setDeformationScale(100);
      renderer.setDeformationPhase(1);
      const up = renderer.nodePositions[1 * 3 + 2];
      renderer.setDeformationPhase(-1);
      assert.ok(isCloseTo(renderer.nodePositions[1 * 3 + 2], -up, 6));

      // Dropping the result puts it back for good.
      renderer.setResult(null);
      assert.deepEqual(Array.from(renderer.nodePositions), Array.from(restNodes));
    } finally {
      viewer.destroy();
    }
  });
});

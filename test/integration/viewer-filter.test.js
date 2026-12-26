const { describe, it } = require("node:test");
const { compileRules } = require("../../lib/filter-rules");
const { buildSubjects, subjectsByKey } = require("../../lib/filter-types");
const { SHELL_MODEL } = require("../support/test-model");
const {
  useViewer,
  waitForScene,
  mountModel,
  createFixtureViewer,
} = require("../support/viewer-fixture");
const assert = require("node:assert/strict");
const isCloseTo = require("../support/is-close-to");

describe("Graviss visibility filters", () => {
  const fixture = useViewer();

  it("narrows the area elements as well as the line ones", async () => {
    const viewer = createFixtureViewer(fixture.mainModule, SHELL_MODEL);
    globalThis.attachToDOM(viewer.element);
    try {
      const renderer = await waitForScene(viewer);
      const shells = renderer.pickables.find((mesh) => mesh.userData.gravissColorKey === "shell");
      const positions = shells.geometry.getAttribute("position");
      const first = renderer.geometry.elements.find((element) => element.kind === "shell");
      const area = () => {
        const range = shells.userData.gravissEntityRanges[0];
        const box = new Set();
        for (let vertex = range.start; vertex < range.start + range.count; vertex += 1) {
          box.add(`${positions.getX(vertex)}:${positions.getY(vertex)}:${positions.getZ(vertex)}`);
        }
        return box.size;
      };
      assert.ok(area() > 1);
      const firstRange = shells.userData.gravissEntityRanges[0];
      const rest = Array.from(
        positions.array.subarray(firstRange.start * 3, (firstRange.start + firstRange.count) * 3),
      );
      const center = renderer.elementCenter(first);
      const ray = new renderer.THREE.Raycaster(
        center.clone().add(new renderer.THREE.Vector3(0, 0, 10)),
        new renderer.THREE.Vector3(0, 0, -1),
      );
      shells.updateMatrixWorld(true);

      // Filtering removes the drawn indices and edge instances. Hidden
      // surfaces retain their coordinates without costing another write pass.
      renderer.setElementFilter(() => false);
      assert.deepEqual(renderer.shellState.activeElementIndices, []);
      assert.equal(shells.geometry.drawRange.count, 0);
      assert.equal(renderer.shellState.edgeGeometry.instanceCount, 0);
      assert.equal(shells.userData.gravissZoomProxy.geometry.drawRange.count, 0);
      assert.deepEqual(ray.intersectObject(shells, false), []);
      assert.deepEqual(
        Array.from(
          positions.array.subarray(firstRange.start * 3, (firstRange.start + firstRange.count) * 3),
        ),
        rest,
      );
      assert.ok(shells.userData.gravissEntityRanges[0].count > 1);
      assert.equal(renderer.elementCounts().get("shell").shown, 0);

      // And it comes back where it was, not somewhere near it.
      renderer.setElementFilter((element) => element.id === first.id);
      assert.ok(area() > 1);
      assert.deepEqual(renderer.shellState.activeElementIndices, [0]);
      assert.equal(shells.geometry.drawRange.count, renderer.shellState.prepared[0].indexCount);
      assert.equal(
        ray
          .intersectObject(shells, false)
          .some((hit) => shells.userData.gravissFaceToEntityIndex[hit.faceIndex] === 0),
        true,
      );
      assert.deepEqual(renderer.elementCounts().get("shell"), {
        total: renderer.elementCounts().get("shell").total,
        shown: 1,
      });
    } finally {
      viewer.destroy();
    }
  });

  it("draws only the elements a filter keeps, and all of them again when it is dropped", async () => {
    const model = {
      id: "filtered",
      title: "Filtered",
      format: "Spec fixture",
      createGeometry: () => ({
        nodes: [
          { id: 1, x: 0, y: 0, z: 0 },
          { id: 2, x: 6, y: 0, z: 0 },
          { id: 3, x: 12, y: 0, z: 0 },
          { id: 4, x: 18, y: 0, z: 0 },
        ],
        filterTypes: [
          {
            id: "group",
            title: "Group",
            numeric: true,
            values: [{ id: 11, title: "Deck" }, { id: 12 }],
          },
        ],
        elements: [
          {
            id: "B1",
            kind: "beam",
            number: 101,
            sectionId: "R",
            nodeIds: [1, 2],
            filterValues: { group: 11 },
          },
          {
            id: "B2",
            kind: "beam",
            number: 102,
            sectionId: "R",
            nodeIds: [2, 3],
            filterValues: { group: 11 },
          },
          {
            id: "B3",
            kind: "beam",
            number: 201,
            sectionId: "R",
            nodeIds: [3, 4],
            filterValues: { group: 12 },
          },
        ],
        sections: [{ id: "R", shape: { kind: "rectangle", width: 0.2, height: 0.4 } }],
        supports: [],
      }),
    };
    const viewer = mountModel(fixture.mainModule, model);
    try {
      const renderer = await waitForScene(viewer);
      const fill = renderer.pickables.find((m) => m.userData.gravissColorKey === "element");
      const contours = renderer.memberContours[0];
      assert.equal(fill.count, 3);

      // Hiding is drawing fewer instances rather than drawing them invisibly:
      // the ones that survive are moved to the front and the count is cut.
      const subjects = subjectsByKey(buildSubjects(renderer.geometry));
      renderer.setElementFilter(
        compileRules([{ sign: "+", type: "@number", text: "1*" }], subjects),
      );
      assert.equal(fill.count, 2);
      assert.equal(contours.geometry.instanceCount, 2);
      // Both survivors are still findable by what they are, wherever they now
      // sit in the buffer.
      const drawn = new Set();
      for (let instance = 0; instance < fill.count; instance += 1) {
        drawn.add(
          fill.userData.gravissEntities[fill.userData.gravissSegmentToEntityIndex[instance]].id,
        );
      }
      assert.deepEqual([...drawn].sort(), ["B1", "B2"]);
      assert.equal(fill.boundingBox, null);
      fill.computeBoundingBox();
      assert.ok(fill.boundingBox.max.x < 13);

      // A facet narrows it the same way, and the counts a panel shows follow.
      renderer.setElementFilter(compileRules([{ sign: "+", type: "group", text: "12" }], subjects));
      assert.equal(fill.count, 1);
      assert.deepEqual(renderer.elementCounts().get("beam"), { total: 3, shown: 1 });
      // The last member lies beyond the bound just cached for the first two.
      // Changing a filter must invalidate that lazy instance bound or measuring
      // and picking would keep missing the member that has just appeared.
      assert.equal(fill.boundingBox, null);
      fill.computeBoundingBox();
      assert.ok(fill.boundingBox.max.x > 17);

      // Dropping the filter draws everything again, and every element answers
      // for itself once more — a stale mapping here would name the wrong one.
      renderer.setElementFilter(null);
      assert.equal(fill.count, 3);
      const matrix = new renderer.THREE.Matrix4();
      const position = new renderer.THREE.Vector3();
      for (let instance = 0; instance < fill.count; instance += 1) {
        assert.equal(fill.userData.gravissSegmentToEntityIndex[instance], instance);
        fill.getMatrixAt(instance, matrix);
        position.setFromMatrixPosition(matrix);
        assert.ok(isCloseTo(position.x, 3 + instance * 6, 6));
      }
      assert.deepEqual(renderer.elementCounts().get("beam"), { total: 3, shown: 3 });
    } finally {
      viewer.destroy();
    }
  });
});

const { describe, it } = require("node:test");
const { entityIndexAtVertex } = require("../../lib/renderer");
const { compileRules } = require("../../lib/filter-rules");
const { buildSubjects, subjectsByKey } = require("../../lib/filter-types");
const { useViewer, waitForScene, mountModel } = require("../support/viewer-fixture");
const assert = require("node:assert/strict");
const isCloseTo = require("../support/is-close-to");

describe("Graviss member rendering", () => {
  const fixture = useViewer();

  it("draws springs and couplings as marks between the nodes they join", async () => {
    const model = {
      id: "connectors",
      title: "Connectors",
      format: "Spec fixture",
      createGeometry: () => ({
        nodes: [
          { id: 1, x: 0, y: 0, z: 0 },
          { id: 2, x: 0, y: 0, z: 2 },
          { id: 3, x: 4, y: 0, z: 0 },
          { id: 4, x: 4, y: 0, z: 2 },
          { id: 5, x: 8, y: 0, z: 0 },
        ],
        elements: [
          { id: "S1", kind: "spring", nodeIds: [1, 2], stiffness: 1000 },
          { id: "C1", kind: "coupling", nodeIds: [3, 4] },
          // A spring between a node and the ground names one node and says
          // which way it acts.
          { id: "S2", kind: "spring", nodeIds: [5], direction: [0, 0, 1], stiffness: 250 },
        ],
        sections: [],
        supports: [],
      }),
    };
    const viewer = mountModel(fixture.mainModule, model);
    try {
      const renderer = await waitForScene(viewer);
      assert.notEqual(renderer.meshes.springs, undefined);
      assert.notEqual(renderer.meshes.couplings, undefined);

      const spread = (mesh) => {
        const box = new renderer.THREE.Box3().setFromObject(mesh);
        return box.getSize(new renderer.THREE.Vector3());
      };

      // A coupling is a rigid link, and a line between the nodes is the whole
      // of what it is: nothing of it stands off that line.
      const coupling = spread(renderer.meshes.couplings);
      assert.ok(isCloseTo(coupling.z, 2, 5));
      assert.ok(isCloseTo(coupling.x, 0, 6));
      assert.ok(isCloseTo(coupling.y, 0, 6));

      // A spring acting along its axis is a helix, so it turns about that axis
      // rather than running straight down it — in both directions square to it,
      // which is what makes it a helix and not a zigzag.
      const springs = new renderer.THREE.Box3().setFromObject(renderer.meshes.springs);
      const size = renderer.getSymbolSize();
      assert.ok(isCloseTo(springs.min.z, 0, 5));
      const reach = springs.getSize(new renderer.THREE.Vector3());
      assert.ok(isCloseTo(reach.y, size * 2, 5));
      // The grounded one starts at the node it holds and reaches out the way it
      // was told to, rather than joining anything.
      assert.ok(isCloseTo(springs.max.x, 8 + size, 5));

      const springLines = renderer.connectors.spring.lines;
      const springRanges = springLines.userData.gravissEntityRanges;
      const springWidth = (index) => {
        const positions = springLines.geometry.getAttribute("position");
        const range = springRanges[index];
        let minimum = Infinity;
        let maximum = -Infinity;
        for (let vertex = range.start; vertex < range.start + range.count; vertex += 1) {
          minimum = Math.min(minimum, positions.getY(vertex));
          maximum = Math.max(maximum, positions.getY(vertex));
        }
        return maximum - minimum;
      };
      assert.ok(isCloseTo(springWidth(1), springWidth(0), 5));
      assert.equal(renderer.isScalingSpringsByStiffness(), false);
      renderer.setScaleSpringsByStiffness(true);
      assert.ok(isCloseTo(springWidth(1), springWidth(0) * 0.25, 5));

      // Both are marks, so the one size covers them with the nodes.
      const before = spread(renderer.meshes.springs).y;
      renderer.setSymbolSize(renderer.getSymbolSize() * 2);
      assert.ok(isCloseTo(spread(renderer.meshes.springs).y, before * 2, 5));
      assert.ok(isCloseTo(springWidth(1), springWidth(0) * 0.25, 5));

      // Clicking anywhere on a spring selects that spring. A helix owns a whole
      // run of vertices rather than the two a straight member does, so which
      // entity a vertex belongs to is a question for the range table and not
      // for arithmetic on the index.
      const lines = renderer.pickables.find((mesh) => mesh.userData.gravissType === "spring");
      const ranges = lines.userData.gravissEntityRanges;
      assert.equal(ranges.length, 2);
      assert.ok(ranges[0].count > 2);
      for (const [index, range] of ranges.entries()) {
        for (const vertex of [range.start, range.start + range.count - 1]) {
          assert.equal(entityIndexAtVertex(ranges, vertex), index);
        }
      }
      // Past the last vertex nothing owns it, and nothing is selected.
      const last = ranges.at(-1);
      assert.equal(entityIndexAtVertex(ranges, last.start + last.count), undefined);
      assert.equal(entityIndexAtVertex(ranges, -1), undefined);

      // And both can be put away on their own.
      renderer.setVisibility("springs", false);
      assert.equal(renderer.meshes.springs.visible, false);
      assert.equal(renderer.meshes.couplings.visible, true);
    } finally {
      viewer.destroy();
    }
  });

  it("draws transverse springs in their plane and rotational springs about their axis", async () => {
    const model = {
      id: "spring-components",
      title: "Spring components",
      format: "Spec fixture",
      createGeometry: () => ({
        nodes: [
          { id: 1, x: 0, y: 0, z: 0 },
          { id: 2, x: 0, y: 0, z: 2 },
          { id: 3, x: 4, y: 0, z: 0 },
          { id: 4, x: 4, y: 0, z: 2 },
        ],
        elements: [
          {
            id: "transverse",
            kind: "spring",
            nodeIds: [1, 2],
            transverseStiffness: 1000,
          },
          {
            id: "rotational",
            kind: "spring",
            nodeIds: [3, 4],
            rotational: true,
            rotationalStiffness: 500,
          },
        ],
        sections: [],
        supports: [],
      }),
    };
    const viewer = mountModel(fixture.mainModule, model);
    try {
      await conditionPromise(() => viewer.renderer != null, "the spring components to initialize");
      const renderer = viewer.renderer;
      const lines = renderer.connectors.spring.lines;
      const positions = lines.geometry.getAttribute("position");
      const ranges = lines.userData.gravissEntityRanges;
      const extent = (index) => {
        const box = new renderer.THREE.Box3();
        const point = new renderer.THREE.Vector3();
        const range = ranges[index];
        for (let vertex = range.start; vertex < range.start + range.count; vertex += 1) {
          box.expandByPoint(point.fromBufferAttribute(positions, vertex));
        }
        return box.getSize(new renderer.THREE.Vector3());
      };
      const size = renderer.getSymbolSize();
      const transverse = extent(0);
      const rotational = extent(1);

      // CQ is a plane, not an axial coil: both directions square to Z carry a
      // full helix, while the principal axis still identifies the connection.
      assert.ok(transverse.x > size * 4);
      assert.ok(transverse.y > size * 4);
      assert.ok(isCloseTo(transverse.z, 2, 5));
      // CM is a ring about the same axis, so its transverse diameter is only
      // the requested symbol size twice rather than a pair of long coils.
      assert.ok(isCloseTo(rotational.x, size * 2, 5));
      assert.ok(isCloseTo(rotational.y, size * 2, 5));
      assert.ok(isCloseTo(rotational.z, 2, 5));
    } finally {
      viewer.destroy();
    }
  });

  it("draws trusses and cables as members, section and all", async () => {
    const model = {
      id: "members",
      title: "Members",
      format: "Spec fixture",
      createGeometry: () => ({
        nodes: [
          { id: 1, x: 0, y: 0, z: 0 },
          { id: 2, x: 4, y: 0, z: 0 },
          { id: 3, x: 8, y: 0, z: 0 },
          { id: 4, x: 12, y: 0, z: 0 },
        ],
        // A truss and a cable are structure, so they are drawn as members
        // beside the beams rather than as marks. Neither states local axes —
        // an axial member has no bending for a section orientation to matter
        // to, and a source that has none says none.
        elements: [
          {
            id: "B1",
            kind: "beam",
            nodeIds: [1, 2],
            sectionId: "S1",
            localAxes: { x: [1, 0, 0], y: [0, 1, 0], z: [0, 0, 1] },
          },
          { id: "T1", kind: "truss", nodeIds: [2, 3], sectionId: "S1" },
          { id: "K1", kind: "cable", nodeIds: [3, 4], sectionId: "S1" },
        ],
        sections: [{ id: "S1", shape: { kind: "rectangle", width: 0.2, height: 0.3 } }],
        supports: [],
      }),
    };
    const viewer = mountModel(fixture.mainModule, model);
    try {
      const renderer = await waitForScene(viewer);
      assert.equal(renderer.getSceneSummary().members, 3);
      assert.equal(viewer.getGeometrySummary().members, 3);

      // All three share one section, so they are baked into one fill: three
      // boxes of thirty-six vertices, one entity range each.
      const memberMesh = renderer.pickables.find(
        (mesh) => mesh.userData.gravissColorKey === "element",
      );
      assert.equal(memberMesh.userData.gravissEntityRanges.length, 3);
      // Three members sharing one section is one upload of that section and
      // three placements, not three copies of its triangles.
      assert.equal(memberMesh.count, 3);
      assert.equal(memberMesh.geometry.getAttribute("position").count, 24);
      const box = new renderer.THREE.Box3().setFromObject(renderer.meshes.members);
      assert.ok(isCloseTo(box.min.x, 0, 5));
      assert.ok(isCloseTo(box.max.x, 12, 5));

      // Section rendering off puts every member back on its centreline, and
      // the axial ones go with the beam rather than disappearing.
      renderer.setSectionRendering(false);
      assert.equal(renderer.getSceneSummary().members, 3);
      const lines = renderer.pickables.find((mesh) => mesh.userData.gravissLineSegments);
      assert.equal(lines.userData.gravissEntityRanges.length, 3);
      const detachedPositions = lines.geometry.getAttribute("position");

      // One switch covers the members, whatever they carry.
      renderer.setVisibility("members", false);
      assert.equal(renderer.meshes.members.visible, false);
      renderer.setVisibility("members", true);

      // Rebuilding the members paints what it built. The fill is drawn by
      // vertex colour and a fresh bake carries an attribute of zeros, so a
      // rebuild that left it alone would render every member black.
      renderer.setSectionRendering(true);
      assert.equal(renderer.memberLines, null);
      const detachedVersion = detachedPositions.version;
      renderer.setResult({
        kind: "displacement",
        loadCaseId: 1,
        components: 3,
        nodes: { ids: [renderer.geometry.nodes[0].id], values: [0, 0, 0.1] },
        extent: 0.1,
      });
      // The centreline was detached and disposed when sections returned. An
      // animation frame must not keep rewriting that dead buffer behind the
      // visible section meshes.
      assert.equal(detachedPositions.version, detachedVersion);
      const painted = () => {
        const mesh = renderer.pickables.find((m) => m.userData.gravissColorKey === "element");
        const colors = mesh.instanceColor?.array;
        return Boolean(colors) && [...colors].some((value) => value > 0);
      };
      assert.equal(painted(), true);
      renderer.rebuildMemberMeshes();
      assert.equal(painted(), true);

      // And a selection does not outlive the geometry it was picked from.
      const mesh = renderer.pickables.find((m) => m.userData.gravissColorKey === "element");
      renderer.setSelected({
        type: "element",
        entity: mesh.userData.gravissEntities[0],
        entityIndex: 0,
        instanceId: 0,
        object: mesh,
      });
      assert.notEqual(renderer.selected, null);
      renderer.rebuildMemberMeshes();
      assert.equal(renderer.selected, null);
    } finally {
      viewer.destroy();
    }
  });

  it("gives each member kind its own colour and its own switch", async () => {
    const model = {
      id: "kinds",
      title: "Kinds",
      format: "Spec fixture",
      createGeometry: () => ({
        nodes: [
          { id: 1, x: 0, y: 0, z: 0 },
          { id: 2, x: 6, y: 0, z: 0 },
          { id: 3, x: 12, y: 0, z: 0 },
          { id: 4, x: 18, y: 0, z: 0 },
        ],
        elements: [
          { id: "B1", kind: "beam", number: 1, sectionId: "R", nodeIds: [1, 2] },
          { id: "T1", kind: "truss", number: 2, sectionId: "R", nodeIds: [2, 3] },
          { id: "C1", kind: "cable", number: 3, sectionId: "R", nodeIds: [3, 4] },
        ],
        sections: [{ id: "R", shape: { kind: "rectangle", width: 0.2, height: 0.4 } }],
        supports: [],
      }),
    };
    const viewer = mountModel(fixture.mainModule, model);
    try {
      const renderer = await waitForScene(viewer);
      const fill = renderer.pickables.find((m) => m.userData.gravissColorKey === "element");
      const colorAt = (instance) => {
        const at = instance * 3;
        return [
          fill.instanceColor.array[at],
          fill.instanceColor.array[at + 1],
          fill.instanceColor.array[at + 2],
        ].map((channel) => Math.round(channel * 1000));
      };
      const of = (id) => {
        const index = fill.userData.gravissEntities.findIndex((entity) => entity.id === id);
        return colorAt(fill.userData.gravissEntityRanges[index].start);
      };
      // A beam is the member colour the scheme names; the other two step off it,
      // so all three differ and none of them is black.
      const beam = of("B1");
      assert.deepEqual(
        beam,
        [...renderer.colors.element.toArray()].map((c) => Math.round(c * 1000)),
      );
      assert.notDeepEqual(of("T1"), beam);
      assert.notDeepEqual(of("C1"), beam);
      assert.notDeepEqual(of("C1"), of("T1"));

      // A kind is narrowed away as a rule like any other question, and the
      // members umbrella is still the layer switch above all of them.
      const subjects = subjectsByKey(buildSubjects(renderer.geometry));
      renderer.setElementFilter(
        compileRules([{ sign: "-", type: "@kind", text: "truss" }], subjects),
      );
      assert.equal(fill.count, 2);
      assert.deepEqual(renderer.elementCounts().get("truss"), { total: 1, shown: 0 });
      assert.deepEqual(renderer.elementCounts().get("beam"), { total: 1, shown: 1 });
      assert.equal(renderer.meshes.members.visible, true);
      renderer.setVisibility("members", false);
      assert.equal(renderer.meshes.members.visible, false);
      renderer.setVisibility("members", true);
      renderer.setElementFilter(null);
      assert.equal(fill.count, 3);

      // Two rules narrow the same model together, for all six kinds rather
      // than the three that used to have switches.
      renderer.setElementFilter(
        compileRules(
          [
            { sign: "+", type: "@number", text: "2,3" },
            { sign: "-", type: "@kind", text: "cable" },
          ],
          subjects,
        ),
      );
      assert.equal(fill.count, 1);
      assert.equal(
        fill.userData.gravissEntities[fill.userData.gravissSegmentToEntityIndex[0]].id,
        "T1",
      );

      // Selecting something and then narrowing it away does not leave a
      // selection pointing at an instance another element now occupies.
      renderer.setElementFilter(null);
      renderer.setSelected({
        type: "element",
        entity: fill.userData.gravissEntities.find((entity) => entity.id === "C1"),
        entityIndex: fill.userData.gravissEntities.findIndex((entity) => entity.id === "C1"),
        object: fill,
        instanceId: 2,
      });
      assert.notEqual(renderer.selected, null);
      renderer.setElementFilter(
        compileRules([{ sign: "-", type: "@kind", text: "cable" }], subjects),
      );
      assert.equal(renderer.selected, null);
    } finally {
      viewer.destroy();
    }
  });
});

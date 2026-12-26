const { describe, it } = require("node:test");
const { useViewer, waitForScene, openFrame, mountModel } = require("../support/viewer-fixture");
const assert = require("node:assert/strict");
const isCloseTo = require("../support/is-close-to");

describe("Graviss shell surfaces", () => {
  const fixture = useViewer({ models: true });

  it("tapers an area element that is thicker at one corner than another", async () => {
    // SOFiSTiK stores a thickness per corner, so a slab that tapers across
    // itself is one element rather than a stack of them. Drawn from a single
    // number the whole plate would be parallel plates of the first corner's
    // thickness, which is neither what it is nor where it is.
    const model = {
      id: "tapered",
      title: "Tapered slab",
      format: "Spec fixture",
      createGeometry: () => ({
        nodes: [
          { id: 1, x: 0, y: 0, z: 0 },
          { id: 2, x: 1, y: 0, z: 0 },
          { id: 3, x: 1, y: 1, z: 0 },
          { id: 4, x: 0, y: 1, z: 0 },
        ],
        elements: [
          { id: 1, kind: "shell", nodeIds: [1, 2, 3, 4], thickness: [0.2, 0.2, 0.6, 0.6] },
        ],
        sections: [],
        supports: [],
      }),
    };
    const viewer = mountModel(fixture.mainModule, model);
    try {
      const renderer = await waitForScene(viewer);
      const bounds = new renderer.THREE.Box3().setFromObject(renderer.meshes.shells);
      // Half of the thickest corner either side of the plane the nodes are on.
      assert.ok(isCloseTo(bounds.min.z, -0.3, 5));
      assert.ok(isCloseTo(bounds.max.z, 0.3, 5));

      // The thin end is thin: no vertex out there reaches the thick end's face.
      const position = renderer.meshes.shells.geometry.getAttribute("position");
      let thinnest = 0;
      for (let index = 0; index < position.count; index += 1) {
        if (position.getY(index) < 0.5)
          thinnest = Math.max(thinnest, Math.abs(position.getZ(index)));
      }
      assert.ok(isCloseTo(thinnest, 0.1, 5));
    } finally {
      viewer.destroy();
    }
  });

  it("extrudes every part of a composed section", async () => {
    const item = await openFrame();
    const renderer = item.renderer;
    const plate = [
      [-1, -0.12],
      [1, -0.12],
      [1, 0],
      [-1, 0],
    ];
    const web = [
      [-0.13, 0],
      [0.13, 0],
      [0.16, 0.72],
      [-0.16, 0.72],
    ];
    const single = renderer.createSectionGeometry({ kind: "polygon", points: plate });
    const composed = renderer.createSectionGeometry({
      kind: "polygon",
      parts: [{ points: plate }, { points: web }],
    });
    // Both areas are in the one extrusion, so the composed section carries
    // more geometry than either area alone — a section that kept only its
    // last area was the bug this pins.
    assert.ok(single.getAttribute("position").count > 0);
    assert.ok(composed.getAttribute("position").count > single.getAttribute("position").count);
    single.dispose();
    composed.dispose();
  });

  it("keeps neighbouring scalar thicknesses and offsets exact", async () => {
    // Two elements sharing nodes may intentionally have different ranges. A
    // scalar belongs to its own element; only explicit per-node lists describe
    // a taper and authorise interpolation.
    const model = {
      id: "stepped",
      title: "Stepped plates",
      format: "Spec fixture",
      createGeometry: () => ({
        nodes: [
          { id: 1, x: 0, y: 0, z: 0 },
          { id: 2, x: 1, y: 0, z: 0 },
          { id: 3, x: 2, y: 0, z: 0 },
          { id: 4, x: 0, y: 1, z: 0 },
          { id: 5, x: 1, y: 1, z: 0 },
          { id: 6, x: 2, y: 1, z: 0 },
        ],
        elements: [
          { id: "A", kind: "shell", nodeIds: [1, 2, 5, 4], thickness: 0.2, offset: 0.1 },
          { id: "B", kind: "shell", nodeIds: [2, 3, 6, 5], thickness: 0.4, offset: 0.2 },
        ],
        sections: [],
        supports: [],
      }),
    };
    const viewer = mountModel(fixture.mainModule, model);
    try {
      const renderer = await waitForScene(viewer);
      const position = renderer.meshes.shells.geometry.getAttribute("position");
      const seam = [];
      for (let index = 0; index < position.count; index += 1) {
        if (Math.abs(position.getX(index) - 1) < 1e-6) seam.push(position.getZ(index));
      }
      // Both elements sit on their nodes, while their far faces remain at the
      // two values they declared. The shared edge is a real step, not a mean.
      assert.ok(seam.length > 0);
      assert.ok(isCloseTo(Math.min(...seam), 0, 5));
      assert.ok(isCloseTo(Math.max(...seam), 0.4, 5));
      assert.equal(
        seam.some((z) => Math.abs(z - 0.2) < 1e-3),
        true,
      );
      assert.equal(
        seam.some((z) => Math.abs(z - 0.4) < 1e-3),
        true,
      );

      // The corners nothing is shared with keep their own element's numbers.
      const box = new renderer.THREE.Box3().setFromObject(renderer.meshes.shells);
      assert.ok(isCloseTo(box.max.z, 0.4, 5));
      assert.ok(isCloseTo(box.min.z, 0, 5));
    } finally {
      viewer.destroy();
    }
  });

  it("does not average thickness or directors across a folded shell corner", async () => {
    const model = {
      id: "folded-thickness",
      title: "Folded thickness",
      format: "Spec fixture",
      createGeometry: () => ({
        nodes: [
          { id: 1, x: 0, y: 0, z: 0 },
          { id: 2, x: 1, y: 0, z: 0 },
          { id: 3, x: 1, y: 1, z: 0 },
          { id: 4, x: 0, y: 1, z: 0 },
          { id: 5, x: 0, y: 0, z: 1 },
          { id: 6, x: 1, y: 0, z: 1 },
        ],
        elements: [
          { id: "floor", kind: "shell", nodeIds: [1, 2, 3, 4], thickness: 0.2 },
          { id: "wall", kind: "shell", nodeIds: [1, 5, 6, 2], thickness: 0.6 },
        ],
        sections: [],
        supports: [],
      }),
    };
    const viewer = mountModel(fixture.mainModule, model);
    try {
      await conditionPromise(() => viewer.renderer != null, "the folded shell to initialize");
      const [floor, wall] = viewer.renderer.shellState.prepared;
      // Sharing nodes does not make perpendicular surfaces one taper. Each
      // keeps its declared range and its own director at the fold.
      assert.ok(isCloseTo(floor.half[0], 0.1, 6));
      assert.ok(isCloseTo(floor.half[1], 0.1, 6));
      assert.ok(isCloseTo(wall.half[0], 0.3, 6));
      assert.ok(isCloseTo(wall.half[3], 0.3, 6));
      assert.ok(isCloseTo(floor.normals[0].x, 0, 6));
      assert.ok(isCloseTo(floor.normals[0].y, 0, 6));
      assert.ok(isCloseTo(floor.normals[0].z, 1, 6));
      assert.ok(isCloseTo(wall.normals[0].x, 0, 6));
      assert.ok(isCloseTo(wall.normals[0].y, 1, 6));
      assert.ok(isCloseTo(wall.normals[0].z, 0, 6));
    } finally {
      viewer.destroy();
    }
  });

  it("extrudes a warped quad along each corner's own normal", async () => {
    // A quad's four base nodes need not lie on one plane. Displacing every
    // corner along one element normal flattens the extrusion onto the plane of
    // the first three corners, which is a different element than the one the
    // mesh describes.
    const model = {
      id: "warped",
      title: "Warped quad",
      format: "Spec fixture",
      createGeometry: () => ({
        nodes: [
          { id: 1, x: 0, y: 0, z: 0 },
          { id: 2, x: 1, y: 0, z: 0 },
          { id: 3, x: 1, y: 1, z: 1 },
          { id: 4, x: 0, y: 1, z: 0 },
        ],
        elements: [{ id: 1, kind: "shell", nodeIds: [1, 2, 3, 4], thickness: 0.2 }],
        sections: [],
        supports: [],
      }),
    };
    const viewer = mountModel(fixture.mainModule, model);
    try {
      const renderer = await waitForScene(viewer);
      // The normal at the lifted corner, from the two edges meeting there.
      const lifted = { x: 1, y: 1, z: 1 };
      const next = { x: 0, y: 1, z: 0 };
      const previous = { x: 1, y: 0, z: 0 };
      const a = [next.x - lifted.x, next.y - lifted.y, next.z - lifted.z];
      const b = [previous.x - lifted.x, previous.y - lifted.y, previous.z - lifted.z];
      const cross = [
        a[1] * b[2] - a[2] * b[1],
        a[2] * b[0] - a[0] * b[2],
        a[0] * b[1] - a[1] * b[0],
      ];
      const length = Math.hypot(...cross);
      const expected = {
        x: lifted.x + (cross[0] / length) * 0.1,
        y: lifted.y + (cross[1] / length) * 0.1,
        z: lifted.z + (cross[2] / length) * 0.1,
      };
      const position = renderer.meshes.shells.geometry.getAttribute("position");
      let found = false;
      for (let index = 0; index < position.count; index += 1) {
        if (
          Math.abs(position.getX(index) - expected.x) < 1e-4 &&
          Math.abs(position.getY(index) - expected.y) < 1e-4 &&
          Math.abs(position.getZ(index) - expected.z) < 1e-4
        ) {
          found = true;
          break;
        }
      }
      assert.equal(found, true);
    } finally {
      viewer.destroy();
    }
  });

  it("draws an area element where it sits, not where its nodes are", async () => {
    // A SOFiSTiK quad can be eccentric: a slab meshed at its top face, a deck
    // sitting on beams. The nodes stay where the analysis put them, so the
    // element has to carry the offset itself — nodes are shared between
    // elements that offset differently and cannot be moved for one of them.
    const square = [
      { id: 1, x: 0, y: 0, z: 0 },
      { id: 2, x: 1, y: 0, z: 0 },
      { id: 3, x: 1, y: 1, z: 0 },
      { id: 4, x: 0, y: 1, z: 0 },
    ];
    const model = {
      id: "offset-quad",
      title: "Offset quad",
      format: "Spec fixture",
      createGeometry: () => ({
        nodes: square,
        // Wound counter-clockwise in the XY plane, so the element normal is +Z
        // and a positive offset lifts it.
        elements: [
          {
            id: 1,
            kind: "shell",
            nodeIds: [1, 2, 3, 4],
            thickness: 0.2,
            offset: 0.5,
            localAxes: { x: [1, 0, 0], y: [0, 1, 0], z: [0, 0, 1] },
          },
        ],
        sections: [],
        supports: [],
      }),
    };
    const viewer = mountModel(fixture.mainModule, model);
    try {
      const renderer = await waitForScene(viewer);
      // The triads are asked for up front, because they are rebuilt lazily: a
      // model that moves every frame must not dispose and rebuild a geometry
      // nobody is looking at, so the rebuild is owed until they are shown.
      renderer.setVisibility("localAxes", true);
      const bounds = new renderer.THREE.Box3().setFromObject(renderer.meshes.shells);
      // Half the thickness either side of a mid-surface half a metre up. Six
      // places, because positions are held in a Float32Array.
      assert.ok(isCloseTo(bounds.min.z, 0.4, 6));
      assert.ok(isCloseTo(bounds.max.z, 0.6, 6));
      // Only along the normal: the element keeps the footprint its nodes gave it.
      assert.ok(isCloseTo(bounds.min.x, 0, 6));
      assert.ok(isCloseTo(bounds.max.x, 1, 6));

      // Without sections the element is not a body but the analysis surface
      // itself, and that surface is where the nodes are: drawn eccentric it
      // would hang half a thickness clear of the supports, springs and
      // couplings that meet it at those nodes — which is how main-2's deck
      // floated over its own bearings.
      renderer.setSectionRendering(false);
      const flat = new renderer.THREE.Box3().setFromObject(renderer.meshes.shells);
      assert.ok(isCloseTo(flat.min.z, 0, 6));
      assert.ok(isCloseTo(flat.max.z, 0, 6));

      // The mesh lines follow whichever surface is drawn.
      assert.equal(renderer.meshes.shells.visible, true);

      // So does the local-axis triad: the node plane here, the body when the
      // sections come back — left behind either way, it marks a plane rather
      // than the element.
      assert.ok(isCloseTo(renderer.elementCenter(renderer.geometry.elements[0]).z, 0, 9));
      assert.ok(isCloseTo(renderer.localAxes.geometry.getAttribute("position").getZ(0), 0, 6));
      renderer.setSectionRendering(true);
      const centre = renderer.elementCenter(renderer.geometry.elements[0]);
      assert.ok(isCloseTo(centre.z, 0.5, 9));
      assert.ok(isCloseTo(centre.x, 0.5, 9));
      assert.ok(isCloseTo(renderer.localAxes.geometry.getAttribute("position").getZ(0), 0.5, 6));
      assert.ok(isCloseTo(renderer.elementNormal(renderer.geometry.elements[0]).z, 1, 9));
    } finally {
      viewer.destroy();
    }
  });
});

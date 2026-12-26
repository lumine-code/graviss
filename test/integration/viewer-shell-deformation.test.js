const { describe, it } = require("node:test");
const { useViewer, waitForScene, mountModel } = require("../support/viewer-fixture");
const assert = require("node:assert/strict");
const isCloseTo = require("../support/is-close-to");

describe("Graviss shell deformation", () => {
  const fixture = useViewer();

  it("turns a slab rather than shearing it when the model moves", async () => {
    // Two quads meeting along an edge, thick enough to have two faces. Rotating
    // them about that edge is the case that decides whether the corner normals
    // are computed again or frozen: frozen, the mid-surface bends while the
    // faces stay parallel to the shape at rest, and a slab swinging about its
    // root renders edge on with no thickness at all.
    const model = {
      id: "turning-slab",
      title: "Turning slab",
      format: "Spec fixture",
      createGeometry: () => ({
        nodes: [
          { id: 1, x: 0, y: 0, z: 0 },
          { id: 2, x: 1, y: 0, z: 0 },
          { id: 3, x: 1, y: 1, z: 0 },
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
      // Measured from the positions themselves rather than through Box3: a
      // mesh's bounding box is cached on its geometry, and nothing invalidates
      // it when the surface is written again.
      const thickness = () => {
        const positions = renderer.meshes.shells.geometry.getAttribute("position");
        const span = { x: [Infinity, -Infinity], z: [Infinity, -Infinity] };
        for (let vertex = 0; vertex < positions.count; vertex += 1) {
          span.x[0] = Math.min(span.x[0], positions.getX(vertex));
          span.x[1] = Math.max(span.x[1], positions.getX(vertex));
          span.z[0] = Math.min(span.z[0], positions.getZ(vertex));
          span.z[1] = Math.max(span.z[1], positions.getZ(vertex));
        }
        return { x: span.x[1] - span.x[0], z: span.z[1] - span.z[0] };
      };
      // At rest: a fifth of a metre thick, lying flat.
      assert.ok(isCloseTo(thickness().z, 0.2, 6));

      // Stand it on the edge through nodes 1 and 4, which is a rigid rotation
      // and not a bend, so it keeps every bit of its thickness - now measured
      // across x rather than up z.
      renderer.setResult({
        kind: "displacement",
        loadCaseId: 1,
        components: 3,
        nodes: { ids: [2, 3], values: [-1, 0, 1, -1, 0, 1] },
        extent: 1,
      });
      renderer.setDeformationScale(1);
      const turned = thickness();
      assert.ok(isCloseTo(turned.x, 0.2, 5));
      assert.ok(turned.z > 0.9);

      // What the model measures is what it measures now. A bounding box is
      // cached on a geometry, and nothing invalidates it when the positions
      // underneath are written again - so a model that has moved would
      // otherwise be framed, printed and picked against where it was at rest.
      const measured = renderer.visibleModelBounds();
      assert.ok(measured.max.z > 0.9);

      // And back exactly, which is what a scale of zero is for.
      renderer.setDeformationScale(0);
      assert.ok(isCloseTo(thickness().z, 0.2, 6));
      assert.ok(renderer.visibleModelBounds().max.z < 0.2);
    } finally {
      viewer.destroy();
    }
  });

  it("interpolates a four-node shell with its bilinear QUAD shape functions", async () => {
    const model = {
      id: "bilinear-quad",
      title: "Bilinear QUAD",
      format: "Spec fixture",
      createGeometry: () => ({
        nodes: [
          { id: 1, x: 0, y: 0, z: 0 },
          { id: 2, x: 1, y: 0, z: 0 },
          { id: 3, x: 1, y: 1, z: 0 },
          { id: 4, x: 0, y: 1, z: 0 },
        ],
        elements: [{ id: 1, kind: "shell", nodeIds: [1, 2, 3, 4] }],
        sections: [],
        supports: [],
      }),
    };
    const viewer = mountModel(fixture.mainModule, model);
    try {
      await conditionPromise(() => viewer.renderer != null, "the QUAD scene to initialize");
      const renderer = viewer.renderer;
      renderer.setResult({
        kind: "displacement",
        loadCaseId: 1,
        components: 3,
        nodes: { ids: [3], values: [0, 0, 1] },
        extent: 1,
      });
      renderer.setDeformationScale(1);

      // At the natural centre every corner has weight 1/4, hence z=0.25. A
      // split into the two corner triangles puts this same point on their
      // diagonal at z=0.5 and is the sharp facet this test rules out.
      const positions = renderer.meshes.shells.geometry.getAttribute("position");
      let centre = null;
      for (let vertex = 0; vertex < positions.count; vertex += 1) {
        if (
          Math.abs(positions.getX(vertex) - 0.5) < 1e-6 &&
          Math.abs(positions.getY(vertex) - 0.5) < 1e-6
        ) {
          centre = positions.getZ(vertex);
          break;
        }
      }
      assert.ok(isCloseTo(centre, 0.25, 6));
    } finally {
      viewer.destroy();
    }
  });

  it("keeps adapted-shell rotations out of the Q4 translation field", async (testContext) => {
    const model = {
      id: "adapted-shell-quad",
      title: "Adapted-shell QUAD",
      format: "Spec fixture",
      createGeometry: () => ({
        nodes: [
          { id: 1, x: 0, y: 0, z: 0 },
          { id: 2, x: 1, y: 0, z: 0 },
          { id: 3, x: 1, y: 1, z: 0 },
          { id: 4, x: 0, y: 1, z: 0 },
        ],
        elements: [{ id: 1, kind: "shell", nodeIds: [1, 2, 3, 4] }],
        sections: [],
        supports: [],
      }),
    };
    const viewer = mountModel(fixture.mainModule, model);
    try {
      await conditionPromise(() => viewer.renderer != null, "the adapted QUAD scene to initialize");
      const renderer = viewer.renderer;
      renderer.setResult({
        kind: "displacement",
        loadCaseId: 1,
        components: 6,
        nodes: {
          ids: [1, 2, 3, 4],
          // Only node 3 translates. The rotations are independent directors of
          // an adapted shell, not Hermite derivatives of that translation.
          values: [
            0, 0, 0, 0, -0.5, 0, 0, 0, 0, 0, 0.5, 0, 0, 0, 1, 0, 0.5, 0, 0, 0, 0, 0, -0.5, 0,
          ],
        },
        extent: 1,
      });
      renderer.setDeformationScale(1);

      const positions = renderer.meshes.shells.geometry.getAttribute("position");
      assert.equal(positions.count, 25);
      const zoomProxy = renderer.meshes.shells.userData.gravissZoomProxy;
      assert.equal(zoomProxy.geometry.getAttribute("position"), positions);
      assert.equal(zoomProxy.geometry.index.count, 12);
      assert.equal(renderer.meshes.shells.geometry.index.count, 96);
      // Wheel depth uses the four-triangle live proxy, not the 32 triangles
      // that make the displayed sampled patch. Exact selection keeps the full
      // surface; only the depth-only zoom path substitutes it.
      renderer.host.style.width = "800px";
      renderer.host.style.height = "400px";
      renderer.resize();
      const intersections = [];
      const raycast = testContext.mock.method(
        renderer.raycaster,
        "intersectObjects",
        () => intersections,
      );
      const canvasBounds = renderer.canvasRenderer.domElement.getBoundingClientRect();
      renderer.zoomIntersectionAt({
        clientX: canvasBounds.left + canvasBounds.width / 2,
        clientY: canvasBounds.top + canvasBounds.height / 2,
      });
      assert.ok(raycast.mock.callCount() > 0);
      const zoomObjects = raycast.mock.calls.at(-1).arguments[0];
      assert.ok(zoomObjects.includes(zoomProxy));
      assert.ok(!zoomObjects.includes(renderer.meshes.shells));
      // Q4 shape functions put the natural centre at one quarter of the one
      // translated corner. Treating the rotations as slopes changes this value
      // and can turn a true displacement maximum into an inward cusp.
      assert.ok(isCloseTo(positions.getZ(12), 0.25, 6));
      const normals = renderer.meshes.shells.geometry.getAttribute("normal");
      const tangentS = new renderer.THREE.Vector3(
        positions.getX(7) - positions.getX(5),
        positions.getY(7) - positions.getY(5),
        positions.getZ(7) - positions.getZ(5),
      );
      const tangentT = new renderer.THREE.Vector3(
        positions.getX(11) - positions.getX(1),
        positions.getY(11) - positions.getY(1),
        positions.getZ(11) - positions.getZ(1),
      );
      const surfaceNormal = tangentS.cross(tangentT).normalize();
      const lightingNormal = new renderer.THREE.Vector3(
        normals.getX(6),
        normals.getY(6),
        normals.getZ(6),
      );
      assert.ok(lightingNormal.dot(surfaceNormal) > 0.999999);
      // Mesh lines use the same boundary samples as the fill.
      assert.ok(
        Math.max(...renderer.shellState.edgeBuffer.array.filter((unused, at) => at % 3 === 2)) >
          0.1,
      );
      let edge = 0;
      for (const boundary of renderer.shellState.prepared[0].surfaceLayout.boundaries) {
        for (let segment = 0; segment + 1 < boundary.length; segment += 1) {
          const from = boundary[segment];
          const to = boundary[segment + 1];
          assert.deepEqual(
            Array.from(renderer.shellState.edgeBuffer.array.slice(edge * 6, edge * 6 + 6)),
            [
              positions.getX(from),
              positions.getY(from),
              positions.getZ(from),
              positions.getX(to),
              positions.getY(to),
              positions.getZ(to),
            ],
          );
          edge += 1;
        }
      }

      renderer.setDeformationScale(0);
      let returned = 0;
      for (let vertex = 0; vertex < positions.count; vertex += 1) {
        returned = Math.max(returned, Math.abs(positions.getZ(vertex)));
      }
      assert.ok(returned < 1e-7);
    } finally {
      viewer.destroy();
    }
  });

  it("draws a provider-selected linear QUAD as two displaced triangles", async () => {
    const model = {
      id: "linear-shell-quad",
      title: "Linear shell QUAD",
      format: "Spec fixture",
      createGeometry: () => ({
        nodes: [
          { id: 1, x: 0, y: 0, z: 0 },
          { id: 2, x: 1, y: 0, z: 0 },
          { id: 3, x: 1, y: 1, z: 0 },
          { id: 4, x: 0, y: 1, z: 0 },
        ],
        elements: [
          {
            id: 1,
            kind: "shell",
            nodeIds: [1, 2, 3, 4],
            surfaceInterpolation: "linear",
          },
        ],
        sections: [],
        supports: [],
      }),
    };
    const viewer = mountModel(fixture.mainModule, model);
    try {
      await conditionPromise(() => viewer.renderer != null, "the linear QUAD scene to initialize");
      const renderer = viewer.renderer;
      renderer.setResult({
        kind: "displacement",
        loadCaseId: 1,
        components: 6,
        nodes: {
          ids: [1, 2, 3, 4],
          values: [
            0, 0, 0, 0, -0.5, 0, 0, 0, 0, 0, 0.5, 0, 0, 0, 1, 0, 0.5, 0, 0, 0, 0, 0, -0.5, 0,
          ],
        },
        extent: 1,
      });
      renderer.setDeformationScale(1);

      const shell = renderer.meshes.shells;
      const positions = shell.geometry.getAttribute("position");
      assert.equal(positions.count, 4);
      assert.equal(shell.geometry.index.count, 6);
      assert.deepEqual(
        Array.from({ length: positions.count }, (unused, at) => positions.getZ(at)),
        [0, 0, 1, 0],
      );
      assert.equal(shell.userData.gravissZoomProxy.geometry.index.count, 6);
    } finally {
      viewer.destroy();
    }
  });

  it("uses nodal slopes only when the provider selects Hermite shell interpolation", async () => {
    const model = {
      id: "hermite-shell-quad",
      title: "Hermite shell QUAD",
      format: "Spec fixture",
      createGeometry: () => ({
        nodes: [
          { id: 1, x: 0, y: 0, z: 0 },
          { id: 2, x: 1, y: 0, z: 0 },
          { id: 3, x: 1, y: 1, z: 0 },
          { id: 4, x: 0, y: 1, z: 0 },
        ],
        elements: [
          {
            id: 1,
            kind: "shell",
            nodeIds: [1, 2, 3, 4],
            surfaceInterpolation: "hermite",
          },
        ],
        sections: [],
        supports: [],
      }),
    };
    const viewer = mountModel(fixture.mainModule, model);
    try {
      await conditionPromise(() => viewer.renderer != null, "the Hermite QUAD scene to initialize");
      const renderer = viewer.renderer;
      renderer.setResult({
        kind: "displacement",
        loadCaseId: 1,
        components: 6,
        nodes: {
          ids: [1, 2, 3, 4],
          values: [
            0, 0, 0, 0, -0.5, 0, 0, 0, 0, 0, 0.5, 0, 0, 0, 0, 0, 0.5, 0, 0, 0, 0, 0, -0.5, 0,
          ],
        },
        extent: 0,
      });
      renderer.setDeformationScale(1);

      const positions = renderer.meshes.shells.geometry.getAttribute("position");
      assert.equal(positions.count, 25);
      assert.ok(positions.getZ(12) > 0.1);

      // Both natural directions at a corner are transformed by that corner's
      // one rotation. Their plane therefore agrees with its director and every
      // incident Hermite element meets there without the inward cusp caused by
      // borrowing a different neighbour's rotation for each tangent.
      const tangents = new Float64Array(24);
      const shell = renderer.shellState.prepared[0];
      assert.equal(
        renderer.prepareShellSurfaceTangents(renderer.shellState, shell, tangents),
        true,
      );
      const alongS = new renderer.THREE.Vector3(tangents[0], tangents[1], tangents[2]);
      const alongT = new renderer.THREE.Vector3(tangents[18], tangents[19], tangents[20]);
      const tangentNormal = alongS.cross(alongT).normalize();
      assert.ok(tangentNormal.dot(shell.normals[0]) > 0.999999);
    } finally {
      viewer.destroy();
    }
  });

  it("turns a shell's thickness director with the nodal rotations", async () => {
    const model = {
      id: "rotating-director",
      title: "Rotating director",
      format: "Spec fixture",
      createGeometry: () => ({
        nodes: [
          { id: 1, x: 0, y: 0, z: 0 },
          { id: 2, x: 1, y: 0, z: 0 },
          { id: 3, x: 1, y: 1, z: 0 },
          { id: 4, x: 0, y: 1, z: 0 },
        ],
        elements: [{ id: 1, kind: "shell", nodeIds: [1, 2, 3, 4], thickness: 0.2 }],
        sections: [],
        supports: [],
      }),
    };
    const viewer = mountModel(fixture.mainModule, model);
    try {
      await conditionPromise(() => viewer.renderer != null, "the director scene to initialize");
      const renderer = viewer.renderer;
      const values = [];
      for (let node = 0; node < 4; node += 1) {
        values.push(0, 0, 0, 0, Math.PI / 2, 0);
      }
      renderer.setResult({
        kind: "displacement",
        loadCaseId: 1,
        components: 6,
        nodes: { ids: [1, 2, 3, 4], values },
        extent: 0,
      });
      renderer.setDeformationScale(1);

      const positions = renderer.meshes.shells.geometry.getAttribute("position");
      let minimumX = Infinity;
      let maximumX = -Infinity;
      let minimumZ = Infinity;
      let maximumZ = -Infinity;
      for (let vertex = 0; vertex < positions.count; vertex += 1) {
        minimumX = Math.min(minimumX, positions.getX(vertex));
        maximumX = Math.max(maximumX, positions.getX(vertex));
        minimumZ = Math.min(minimumZ, positions.getZ(vertex));
        maximumZ = Math.max(maximumZ, positions.getZ(vertex));
      }
      // +Z rotated 90 degrees about +Y is +X: the thickness follows the
      // solver's rotational DOF even though none of the nodes translated.
      assert.ok(isCloseTo(minimumX, -0.1, 5));
      assert.ok(isCloseTo(maximumX, 1.1, 5));
      assert.ok(maximumZ - minimumZ < 1e-5);
    } finally {
      viewer.destroy();
    }
  });
});

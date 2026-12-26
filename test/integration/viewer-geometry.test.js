const { describe, it } = require("node:test");
const { appearanceDefinition } = require("../../lib/appearance");
const { SHELL_MODEL, createFrameGeometry } = require("../support/test-model");
const { useViewer } = require("../support/viewer-fixture");
const assert = require("node:assert/strict");
const isCloseTo = require("../support/is-close-to");

describe("Graviss model geometry", () => {
  const fixture = useViewer({ models: true });

  it("renders signed model coordinates without rewriting them", async () => {
    const geometry = createFrameGeometry();
    const session = {
      async describe() {
        return {
          model: {
            id: "downward-z",
            title: "Downward Z model",
            source: "Spec fixture",
            coordinateSystem: { upAxis: "-z", handedness: "right", gravityAxis: "+z" },
          },
          capabilities: { geometry: { elementKinds: ["beam"], supports: true } },
        };
      },
      async getGeometry() {
        return geometry;
      },
      dispose() {},
    };
    const item = fixture.mainModule.createViewer(session, { title: "Downward Z model" });

    try {
      await conditionPromise(
        () => item.renderer != null || !item.element.querySelector(".graviss-error").hidden,
        "the downward-Z model to initialize",
      );
      assert.notEqual(item.renderer, null);
      assert.partialDeepStrictEqual(item.geometry.nodes[3], { x: 4, y: 0, z: 7 });
      assert.equal(item.renderer.coordinateSystem.upAxis, "-z");
      assert.deepEqual(item.renderer.worldUp.toArray(), [0, 0, -1]);

      item.renderer.setStandardView("top");
      const cameraDirection = item.renderer.camera.position
        .clone()
        .sub(item.renderer.controls.target)
        .normalize();
      assert.ok(isCloseTo(cameraDirection.z, -1, 6));
      assert.deepEqual(item.renderer.camera.up.toArray(), [0, 0, -1]);
      const cameraInverse = item.renderer.camera.quaternion.clone().invert();
      const screenX = new item.renderer.THREE.Vector3(1, 0, 0).applyQuaternion(cameraInverse);
      const screenUp = new item.renderer.THREE.Vector3(0, -1, 0).applyQuaternion(cameraInverse);
      assert.ok(screenX.x > 0);
      assert.ok(isCloseTo(screenX.y, 0, 6));
      assert.ok(isCloseTo(screenUp.x, 0, 6));
      assert.ok(screenUp.y > 0);

      item.renderer.applyCameraState({
        projection: "orthographic",
        position: [4, 0, -10],
        target: [4, 0, 0],
        up: [0, -1, 0],
        frustumHeight: 10,
      });
      const restoredInverse = item.renderer.camera.quaternion.clone().invert();
      const restoredX = new item.renderer.THREE.Vector3(1, 0, 0).applyQuaternion(restoredInverse);
      const restoredUp = new item.renderer.THREE.Vector3(0, -1, 0).applyQuaternion(restoredInverse);
      assert.ok(isCloseTo(restoredX.y, 0, 6));
      assert.ok(isCloseTo(restoredUp.x, 0, 6));
      assert.ok(restoredUp.y > 0);

      const supportMatrix = new item.renderer.THREE.Matrix4();
      const supportPosition = new item.renderer.THREE.Vector3();
      item.renderer.meshes.supports.getMatrixAt(0, supportMatrix);
      supportPosition.setFromMatrixPosition(supportMatrix);
      assert.equal(supportPosition.x, 0);
      assert.equal(supportPosition.y, 0);
      // Hung below the node along the model's own up axis, which points down
      // here — and hung by its own size rather than by a fixed distance, so it
      // meets the node at whatever size the symbols are drawn.
      assert.ok(supportPosition.z > 0);
      const hung = supportPosition.z;
      item.renderer.setSymbolSize(item.renderer.getSymbolSize() * 2);
      item.renderer.meshes.supports.getMatrixAt(0, supportMatrix);
      supportPosition.setFromMatrixPosition(supportMatrix);
      assert.ok(isCloseTo(supportPosition.z, hung * 2, 6));
    } finally {
      item.destroy();
    }
  });

  it("renders section profiles and element-local axes", async () => {
    const geometry = {
      nodes: [
        { id: 1, x: 0, y: 0, z: 0 },
        { id: 2, x: 4, y: 0, z: 0 },
      ],
      sections: [
        {
          id: "R1",
          name: "200 x 300",
          area: 0.06,
          shape: { kind: "rectangle", width: 0.2, height: 0.3 },
        },
      ],
      elements: [
        {
          id: 10,
          kind: "beam",
          nodeIds: [1, 2],
          sectionId: "R1",
          localAxes: { x: [1, 0, 0], y: [0, 1, 0], z: [0, 0, 1] },
        },
      ],
      supports: [],
    };
    const session = {
      async describe() {
        return {
          model: {
            id: "sections",
            title: "Section rendering",
            source: "Spec",
            coordinateSystem: { upAxis: "z", handedness: "right" },
          },
          capabilities: {
            geometry: {
              elementKinds: ["beam"],
              supports: false,
              sections: true,
              localAxes: true,
            },
          },
        };
      },
      async getGeometry() {
        return geometry;
      },
      dispose() {},
    };
    const item = fixture.mainModule.createViewer(session, { title: "Section rendering" });
    globalThis.attachToDOM(item.element);
    await conditionPromise(() => item.renderer != null, "the section scene to initialize");

    const memberMesh = item.renderer.pickables.find(
      (mesh) => mesh.userData.gravissColorKey === "element",
    );
    assert.deepEqual(item.getGeometrySummary(), {
      nodes: 2,
      members: 1,
      shells: 0,
      supports: 0,
      sections: 1,
    });
    // A graphic that says nothing begins without node symbols. An explicit
    // `nodes: true` in a document still overrides this default.
    assert.equal(item.renderer.meshes.nodes.visible, false);
    assert.equal(
      item.element.querySelector('[data-visible="nodes"]').getAttribute("aria-pressed"),
      "false",
    );
    assert.equal(item.renderer.grid.visible, false);
    assert.equal(
      item.element.querySelector('[data-visible="grid"]').getAttribute("aria-pressed"),
      "false",
    );
    // The member fill is instanced: the section is uploaded once and each
    // member is sixteen floats of placement. Baking it vertex by vertex cost a
    // fifth of a second a frame on a real model, which is not something an
    // animation can pay. One rectangle section is the twelve triangles of its
    // box, uploaded once however many members share it.
    assert.equal(memberMesh.isInstancedMesh, true);
    assert.equal(memberMesh.count, 1);
    // A box is indexed, so its twelve triangles are twenty-four vertices.
    assert.equal(memberMesh.geometry.getAttribute("position").count, 24);
    // An instanced geometry carries no colour attribute: declaring vertex
    // colours anyway would make the shader read the missing attribute as black
    // and swallow the instance colour.
    assert.equal(memberMesh.geometry.getAttribute("color"), undefined);
    assert.equal(memberMesh.material.vertexColors, false);
    // Ranges count instances now, not vertices — one member is one segment
    // until it bends.
    assert.deepEqual(memberMesh.userData.gravissEntityRanges, [{ start: 0, count: 1 }]);
    // The contours read the very same matrix buffer, which is what keeps an
    // arris on its fill to the bit with no offset and no inflation: two buffers
    // holding the same numbers would still be two roundings.
    const memberArris = item.renderer.memberContours[0];
    assert.equal(memberArris.geometry.getAttribute("instanceMatrix"), memberMesh.instanceMatrix);
    assert.equal(memberArris.material.defines.USE_INSTANCING, "");
    // The marks stay instanced, and an instanced geometry carries no colour
    // attribute: declaring vertex colours anyway would make the shader read
    // the missing attribute as black and swallow the instance colour.
    for (const mesh of [item.renderer.meshes.nodes, item.renderer.meshes.supports]) {
      if (!mesh) continue;
      assert.equal(mesh.isInstancedMesh, true);
      assert.equal(mesh.geometry.getAttribute("color"), undefined);
      assert.equal(mesh.material.vertexColors, false);
      assert.notEqual(mesh.instanceColor, null);
    }
    const sectionCases = [
      [{ kind: "tube", diameter: 0.4, thickness: 0.02 }, [1, 0.4, 0.4]],
      [
        {
          kind: "tee",
          webWidth: 0.1,
          height: 0.5,
          flangeWidth: 0.3,
          flangeThickness: 0.08,
        },
        [1, 0.3, 0.5],
      ],
      [
        {
          kind: "polygon",
          points: [
            [-0.2, -0.1],
            [0.2, -0.1],
            [0.1, 0.15],
            [-0.1, 0.15],
          ],
        },
        [1, 0.4, 0.25],
      ],
      // A welded plate girder: a web trimmed to the inner face of each flange,
      // so the three bands abut and the section stands 2 x 0.5065 + 0.017 deep
      // rather than the 0.996 of the web's own run.
      [
        {
          kind: "plates",
          plates: [
            { from: [0, -0.498], to: [0, 0.498], thickness: 0.01 },
            { from: [-0.13, -0.5065], to: [0.13, -0.5065], thickness: 0.017 },
            { from: [-0.13, 0.5065], to: [0.13, 0.5065], thickness: 0.017 },
          ],
        },
        [1, 0.26, 1.03],
      ],
    ];
    for (const [shape, expectedSize] of sectionCases) {
      const sectionGeometry = item.renderer.createSectionGeometry(shape);
      sectionGeometry.computeBoundingBox();
      const size = sectionGeometry.boundingBox.getSize(new item.renderer.THREE.Vector3());
      assert.ok(isCloseTo(size.x, expectedSize[0], 6));
      assert.ok(isCloseTo(size.y, expectedSize[1], 6));
      assert.ok(isCloseTo(size.z, expectedSize[2], 6));
      sectionGeometry.dispose();
    }
    assert.equal(item.renderer.localAxes.visible, false);
    item.setVisibility("localAxes", true);
    assert.equal(item.renderer.localAxes.visible, true);
    assert.ok(
      item.element.querySelector('[data-visible="localAxes"]').classList.contains("selected"),
    );
    // Local axes sit at the element centres and are geometry like any other, so
    // an opaque section in front of one has to hide it.
    assert.equal(item.renderer.localAxes.material.depthTest, true);

    // There are two display modes: line elements either carry their extruded
    // cross-section or are drawn as lines.
    const sectionButton = item.element.querySelector('[data-action="toggle-sections"]');
    assert.equal(item.isSectionRenderingEnabled(), true);
    assert.equal(sectionButton.getAttribute("aria-pressed"), "true");

    assert.equal(item.toggleSectionRendering(), false);
    assert.equal(sectionButton.getAttribute("aria-pressed"), "false");
    assert.equal(sectionButton.getAttribute("aria-label"), "Draw elements with their sections");
    // Without section rendering a line element is a line, not a thin solid.
    const memberLines = item.renderer.pickables.find(
      (mesh) => mesh.userData.gravissColorKey === "element",
    );
    assert.equal(memberLines.isLineSegments, true);
    assert.equal(memberLines.geometry.getAttribute("position").count, 2);
    assert.deepEqual(memberLines.userData.gravissEntityRanges, [{ start: 0, count: 2 }]);

    assert.equal(item.toggleSectionRendering(), true);
    assert.equal(sectionButton.getAttribute("aria-pressed"), "true");
    // Instanced, and the contours read the same matrix buffer, so the two tie
    // exactly: one box section is uploaded once and the member is a placement.
    const rebuiltMember = item.renderer.pickables.find(
      (mesh) => mesh.userData.gravissColorKey === "element",
    );
    assert.equal(rebuiltMember.isInstancedMesh, true);
    assert.equal(rebuiltMember.count, 1);
    assert.equal(rebuiltMember.geometry.getAttribute("position").count, 24);

    // Rendered members carry their section contours in the mesh-line layer:
    // the twelve edges of the unit box, stamped by the element's own matrix.
    assert.equal(item.renderer.memberContours.length, 1);
    const contours = item.renderer.memberContours[0];
    assert.equal(contours.isLineSegments, true);
    assert.equal(contours.geometry.getAttribute("position").count, 24);
    assert.equal(contours.visible, true);
    item.setVisibility("mesh", false);
    assert.equal(contours.visible, false);
    item.setVisibility("mesh", true);
    assert.equal(contours.visible, true);

    const matrix = new item.renderer.THREE.Matrix4();
    const position = new item.renderer.THREE.Vector3();
    item.renderer.meshes.nodes.getMatrixAt(0, matrix);
    position.setFromMatrixPosition(matrix);
    assert.deepEqual(position.toArray(), [0, 0, 0]);
    item.destroy();
  });

  it("gives a thick area element its thickness only while sections render", async () => {
    const geometry = {
      nodes: [
        { id: 1, x: 0, y: 0, z: 0 },
        { id: 2, x: 1, y: 0, z: 0 },
        { id: 3, x: 1, y: 1, z: 0 },
        { id: 4, x: 0, y: 1, z: 0 },
      ],
      sections: [],
      elements: [{ id: 20, kind: "shell", nodeIds: [1, 2, 3, 4], thickness: 0.2 }],
      supports: [],
    };
    const session = {
      async describe() {
        return {
          model: {
            id: "thick-shell",
            title: "Thick shell",
            source: "Spec",
            coordinateSystem: { upAxis: "z", handedness: "right" },
          },
          capabilities: { geometry: { elementKinds: ["shell"], supports: false } },
        };
      },
      async getGeometry() {
        return geometry;
      },
      dispose() {},
    };
    const item = fixture.mainModule.createViewer(session, { title: "Thick shell" });
    globalThis.attachToDOM(item.element);
    await conditionPromise(() => item.renderer != null, "the thick-shell scene to initialize");

    const zSpan = () => {
      const positions = item.renderer.meshes.shells.geometry.getAttribute("position");
      let minimum = Infinity;
      let maximum = -Infinity;
      for (let index = 0; index < positions.count; index += 1) {
        minimum = Math.min(minimum, positions.getZ(index));
        maximum = Math.max(maximum, positions.getZ(index));
      }
      return maximum - minimum;
    };

    // Section rendering draws a closed solid: both faces half the thickness
    // either side, plus a side face for each of the four perimeter edges.
    assert.equal(item.renderer.meshes.shells.geometry.getAttribute("position").count, 26);
    assert.ok(isCloseTo(zSpan(), 0.2, 6));

    // Without it the element is its reference surface alone.
    assert.equal(item.toggleSectionRendering(), false);
    assert.equal(item.renderer.meshes.shells.geometry.getAttribute("position").count, 5);
    assert.equal(zSpan(), 0);
    item.destroy();
  });

  it("closes only the exposed perimeter of a run of thick elements", async () => {
    const buildViewer = async (thicknesses) => {
      const geometry = {
        nodes: [
          { id: 1, x: 0, y: 0, z: 0 },
          { id: 2, x: 1, y: 0, z: 0 },
          { id: 3, x: 1, y: 1, z: 0 },
          { id: 4, x: 0, y: 1, z: 0 },
          { id: 5, x: 2, y: 0, z: 0 },
          { id: 6, x: 2, y: 1, z: 0 },
        ],
        sections: [],
        elements: [
          { id: 30, kind: "shell", nodeIds: [1, 2, 3, 4], thickness: thicknesses[0] },
          { id: 31, kind: "shell", nodeIds: [2, 5, 6, 3], thickness: thicknesses[1] },
        ],
        supports: [],
      };
      const session = {
        async describe() {
          return {
            model: {
              id: "shell-run",
              title: "Shell run",
              source: "Spec",
              coordinateSystem: { upAxis: "z", handedness: "right" },
            },
            capabilities: { geometry: { elementKinds: ["shell"], supports: false } },
          };
        },
        async getGeometry() {
          return geometry;
        },
        dispose() {},
      };
      const item = fixture.mainModule.createViewer(session, { title: "Shell run" });
      globalThis.attachToDOM(item.element);
      await conditionPromise(() => item.renderer != null, "the shell-run scene to initialize");
      return item;
    };

    // Two elements continuing through their seam: the walls either would put
    // there coincide exactly, twins the depth buffer cannot order, so neither
    // is drawn — three exposed side faces each beside the four parallel-face
    // triangles. Indexed faces share their corner and centre samples, so both
    // elements together carry 44 vertices without the old biased diagonal.
    const continuous = await buildViewer([0.2, 0.2]);
    assert.equal(continuous.renderer.meshes.shells.geometry.getAttribute("position").count, 44);
    const shellFill = continuous.renderer.meshes.shells.material;
    assert.equal(shellFill.polygonOffset, false);
    assert.equal(shellFill.depthFunc, continuous.renderer.THREE.LessDepth);
    // Winning a pixel takes the member mark away, so no arris outlives the
    // surface that hid its member.
    assert.equal(shellFill.stencilWrite, true);
    assert.equal(shellFill.stencilRef, 0);
    assert.equal(shellFill.stencilZPass, continuous.renderer.THREE.ReplaceStencilOp);
    continuous.destroy();

    // A genuine step keeps both walls: its corners differ by the length of the
    // step, so each element still closes its own body with all four.
    const stepped = await buildViewer([
      [0.2, 0.2, 0.2, 0.2],
      [0.3, 0.3, 0.3, 0.3],
    ]);
    assert.equal(stepped.renderer.meshes.shells.geometry.getAttribute("position").count, 52);
    stepped.destroy();

    // Depth resolution does not fall as the camera backs away: from outside
    // everything drawable the near plane rides up to its front instead of
    // trailing at a thousandth of the target distance. The front is a box, not
    // a sphere — hovering over the middle of a long deck is outside the box by
    // exactly the height above it.
    const viewer = await buildViewer([0.2, 0.2]);
    const renderer = viewer.renderer;
    const gridBox = new renderer.THREE.Box3().setFromObject(renderer.grid);
    renderer.setResult({
      kind: "displacement",
      loadCaseId: 1,
      components: 3,
      nodes: { ids: [2], values: [0, 0, 0.1] },
      extent: 0.1,
    });
    // Animation replaces the expensive scene walk with a node-derived box.
    // Hidden reference geometry stays out of it, or a large invisible grid
    // holds the near plane back and wastes depth precision at middle zoom.
    assert.equal(renderer.grid.visible, false);
    assert.equal(renderer.sceneBox.containsBox(gridBox), false);
    renderer.setVisibility("grid", true);
    assert.equal(renderer.sceneBox.containsBox(gridBox), true);
    const box = renderer.computeSceneBox();
    const middle = box.getCenter(new renderer.THREE.Vector3());
    renderer.controls.target.copy(middle);
    renderer.camera.up.set(0, 1, 0);
    renderer.camera.position.set(middle.x, middle.y, box.max.z + 5);
    renderer.camera.lookAt(middle);
    renderer.updateDepthRange();
    let distance = renderer.camera.position.distanceTo(renderer.controls.target);
    assert.ok(isCloseTo(renderer.camera.far, distance + renderer.bounds.radius * 20, 5));
    assert.ok(isCloseTo(renderer.camera.near, 5 * 0.9, 5));

    // Far out the ride is held under a third of far, so the camera-centred sky
    // keeps a shell between the planes to sit in.
    renderer.camera.position.set(middle.x, middle.y, box.max.z + 500);
    renderer.camera.lookAt(middle);
    renderer.updateDepthRange();
    distance = renderer.camera.position.distanceTo(renderer.controls.target);
    assert.ok(isCloseTo(renderer.camera.near, (distance + renderer.bounds.radius * 20) / 3, 5));
    assert.ok(renderer.camera.near * 2 < renderer.camera.far);

    // Inside the box nothing rides: the old floor keeps close work unclipped.
    renderer.camera.position.set(middle.x + 0.2, middle.y, middle.z);
    renderer.camera.lookAt(middle);
    renderer.updateDepthRange();
    const inside = renderer.camera.position.distanceTo(renderer.controls.target);
    const insideFar = inside + renderer.bounds.radius * 20;
    assert.ok(isCloseTo(renderer.camera.far, insideFar, 6));
    assert.ok(isCloseTo(renderer.camera.near, Math.max(insideFar / 10000, inside / 1000), 6));
    viewer.destroy();
  });

  it("renders the large quadrilateral shell example as one pickable surface", async () => {
    const item = await lumine.workspace.open(SHELL_MODEL.viewDocumentPath, {
      searchAllPanes: true,
    });
    await conditionPromise(
      () => item.renderer != null || !item.element.querySelector(".graviss-error").hidden,
      "the shell scene to initialize",
    );
    const renderedError = item.element.querySelector(".graviss-error-message").textContent;
    if (!item.renderer) assert.fail(`Shell renderer initialization failed: ${renderedError}`);

    assert.equal(item.getTitle(), SHELL_MODEL.title);
    assert.deepEqual(item.renderer.getSceneSummary(), {
      members: 0,
      shells: 4900,
      nodes: 5041,
      supports: 4,
      pickables: 3,
    });
    // A model of nothing but shells still owns the switch that hides members,
    // and that switch works through what is registered — so the group is there
    // and empty rather than missing, or the toolbar would show members as shown
    // with nothing answering for them.
    assert.equal(item.renderer.meshes.members.children.length, 0);
    item.renderer.setVisibility("members", false);
    assert.equal(item.renderer.meshes.members.visible, false);
    item.renderer.setVisibility("members", true);
    assert.equal(item.renderer.meshes.shells.isMesh, true);
    assert.equal(item.renderer.meshes.shells.userData.gravissEntityRanges.length, 4900);
    assert.deepEqual(
      [...item.renderer.meshes.shells.userData.gravissFaceToEntityIndex.slice(0, 4)],
      [0, 0, 0, 0],
    );
    assert.equal(item.renderer.meshes.shells.geometry.getAttribute("position").count, 24500);
    assert.notEqual(item.renderer.meshes.shells.geometry.getAttribute("normal"), undefined);
    assert.equal(item.renderer.meshes.shells.material.flatShading, false);
    assert.equal(item.renderer.meshes.nodes.visible, false);
    assert.equal(
      item.element.querySelector('[data-visible="shells"]').getAttribute("aria-pressed"),
      "true",
    );

    // Mesh lines are a late layer over the surfaces they describe. They carry
    // no depth offset and do not rewrite depth: LessEqual keeps a line on its
    // own fill, while the front fill rejects every line behind it. Stencil zero
    // additionally keeps them off a visible member surface.
    const edges = item.renderer.meshes.shells.userData.gravissEdges;
    assert.equal(item.renderer.meshes.mesh, edges);
    assert.equal(edges.material.transparent, false);
    assert.equal(edges.material.depthWrite, false);
    assert.equal(edges.material.depthFunc, item.renderer.THREE.LessEqualDepth);
    assert.equal(edges.material.stencilWrite, true);
    assert.equal(edges.material.stencilWriteMask, 0);
    assert.equal(edges.material.stencilFunc, item.renderer.THREE.EqualStencilFunc);
    assert.equal(edges.material.stencilRef, 0);
    assert.ok(isCloseTo(edges.material.linewidth, 1.25, 6));
    assert.equal(edges.isLineSegments2, true);
    assert.ok(!edges.material.onBeforeCompile.toString().includes("clip.z"));
    item.renderer.updateLighting();
    const towardCamera = item.renderer.camera.position
      .clone()
      .sub(item.renderer.controls.target)
      .normalize();
    assert.ok(item.renderer.fillLight.position.clone().normalize().dot(towardCamera) < 0);
    assert.equal(edges.renderOrder, 5);
    // After the member and shell fills, at the same final contour tier as the
    // stencil-gated member arrises.
    assert.equal(item.renderer.meshes.shells.renderOrder, 4);
    assert.equal(edges.visible, true);
    assert.equal(item.setVisibility("mesh", false), false);
    assert.equal(edges.visible, false);
    assert.equal(item.renderer.meshes.shells.visible, true);
    assert.equal(
      item.element.querySelector('[data-visible="mesh"]').getAttribute("aria-pressed"),
      "false",
    );

    // Switching section rendering off takes the extrusion away from line
    // elements. An area element is still drawn as its area, and the mesh-line
    // switch keeps whatever state it was left in across the rebuild.
    assert.equal(item.toggleSectionRendering(), false);
    assert.equal(item.renderer.meshes.shells.visible, true);
    assert.equal(item.renderer.meshes.shells.material.visible, true);
    assert.equal(item.renderer.meshes.shells.userData.gravissEdges.visible, false);
    assert.equal(item.setVisibility("mesh", true), true);
    assert.equal(item.renderer.meshes.shells.userData.gravissEdges.visible, true);
    assert.equal(item.toggleSectionRendering(), true);
    assert.equal(item.renderer.meshes.shells.material.visible, true);
    assert.equal(item.renderer.meshes.shells.userData.gravissEdges.visible, true);
    // A rebuild outside applyTheme must not reset the mesh lines to white.
    const definition = appearanceDefinition(item.renderer.activeAppearance);
    assert.equal(
      item.renderer.meshes.shells.userData.gravissEdges.material.color.getHex(),
      item.renderer.mixedLineColor(definition.shellEdge, definition.shell),
    );
  });
});

const { describe, it } = require("node:test");
const { compileRules } = require("../../lib/filter-rules");
const { buildSubjects, subjectsByKey } = require("../../lib/filter-types");
const { useViewer, waitForScene, openFrame, mountModel } = require("../support/viewer-fixture");
const assert = require("node:assert/strict");
const isCloseTo = require("../support/is-close-to");

describe("Graviss member results", () => {
  const fixture = useViewer({ models: true });

  it("bends a member between its ends when a result says how, and not before", async () => {
    const model = {
      id: "cantilever",
      title: "Cantilever",
      format: "Spec fixture",
      createGeometry: () => ({
        nodes: [
          { id: 1, x: 0, y: 0, z: 0 },
          { id: 2, x: 10, y: 0, z: 0 },
          { id: 3, x: 20, y: 0, z: 0 },
        ],
        elements: [
          { id: "B1", kind: "beam", number: 1, nodeIds: [1, 2], sectionId: "R" },
          { id: "B2", kind: "beam", number: 2, nodeIds: [2, 3], sectionId: "R" },
        ],
        sections: [{ id: "R", shape: { kind: "rectangle", width: 0.4, height: 0.8 } }],
        supports: [],
      }),
    };
    const viewer = mountModel(fixture.mainModule, model);
    try {
      const renderer = await waitForScene(viewer);
      const unitVertices = () =>
        renderer.pickables
          .find((mesh) => mesh.userData.gravissColorKey === "element")
          .geometry.getAttribute("position").count;
      // A straight member has nothing to say between its ends, so it is drawn
      // as the eight corners of a box and no rings in between.
      assert.equal(renderer.memberBendSteps, 1);
      const straight = unitVertices();

      // A result with no stations is still a result: the members move with
      // their nodes and stay straight, which is the best anyone can say.
      renderer.setResult({
        kind: "displacement",
        loadCaseId: 1,
        components: 3,
        nodes: { ids: [2], values: [0, 0, -0.5] },
        extent: 0.5,
      });
      assert.equal(renderer.memberBendSteps, 1);
      assert.equal(unitVertices(), straight);

      // With stations the section gains rings along its length - there has to
      // be something between the ends for the bow to move.
      const tip = -0.5;
      const slope = (1.5 * 0.5) / 10;
      renderer.setResult({
        kind: "displacement",
        loadCaseId: 2,
        components: 3,
        nodes: { ids: [2], values: [0, 0, tip] },
        extent: 0.5,
        elements: [
          {
            id: "B1",
            stations: [
              { x: 0, u: [0, 0, 0], phi: [0, 0, 0], warping: -0.003 },
              // Twist about the member's own axis first, then the rotation
              // that bends it: the tip of a cantilever turns by one and a half
              // times its deflection over its length.
              { x: 10, u: [0, 0, tip], phi: [0.02, slope, 0], warping: 0.004 },
            ],
          },
        ],
      });
      assert.ok(renderer.memberBendSteps > 1);
      assert.ok(unitVertices() > straight);

      // Both ends of the member that has stations, and nothing for the one that
      // does not - which draws it straight between its moved ends.
      const placement = renderer.memberInstances[0];
      const first = placement.elements.findIndex((element) => element.id === "B1");
      const second = placement.elements.findIndex((element) => element.id === "B2");
      // Held in a Float32Array, so read back to the precision one keeps.
      const farEnd = Array.from(placement.bendB.array.slice(first * 4, first * 4 + 4));
      assert.deepEqual(farEnd.slice(0, 3), [0, 0, tip]);
      assert.ok(isCloseTo(farEnd[3], 0.02, 6));
      assert.ok(isCloseTo(placement.bendR.array[first * 4 + 2], slope, 6));
      assert.ok(isCloseTo(placement.bendW.array[first * 2], -0.003, 6));
      assert.ok(isCloseTo(placement.bendW.array[first * 2 + 1], 0.004, 6));
      assert.ok(isCloseTo(placement.bendLength.array[first], 10, 6));
      assert.deepEqual(
        Array.from(placement.bendB.array.slice(second * 4, second * 4 + 4)),
        [0, 0, 0, 0],
      );

      // Filtering compacts every per-instance field together. A matrix moved
      // into slot zero with another member's station data would put the wrong
      // bow on the right beam, and changing the filter must start from source
      // order rather than from the already compacted buffer.
      const memberSubjects = subjectsByKey(buildSubjects(renderer.geometry));
      renderer.setElementFilter(
        compileRules([{ sign: "+", type: "@number", text: "2" }], memberSubjects),
      );
      assert.deepEqual(Array.from(placement.bendB.array.slice(0, 4)), [0, 0, 0, 0]);
      assert.equal(placement.bendLength.array[0], 0);
      renderer.setElementFilter(
        compileRules([{ sign: "+", type: "@number", text: "1" }], memberSubjects),
      );
      assert.deepEqual(Array.from(placement.bendB.array.slice(0, 4)), farEnd);
      assert.ok(isCloseTo(placement.bendLength.array[0], 10, 6));
      renderer.setElementFilter(null);

      // The arrises read the very same three buffers as the fill they lie on,
      // for the same reason they read the same instance matrix.
      const contours = renderer.memberContours[0];
      assert.equal(contours.geometry.getAttribute("instanceBendA"), placement.bendA);
      assert.equal(contours.geometry.getAttribute("instanceBendW"), placement.bendW);
      assert.equal(contours.geometry.getAttribute("instanceBendLength"), placement.bendLength);
      assert.equal(contours.geometry.getAttribute("instanceBendY"), placement.bendY);
      assert.equal(contours.geometry.getAttribute("instanceBendZ"), placement.bendZ);
      assert.equal(contours.material.defines.GRAVISS_BEND, "");

      // How far the bow is drawn is one number the materials share, so a frame
      // of animation costs a uniform rather than a walk over every vertex.
      renderer.setDeformationScale(3);
      assert.equal(renderer.bendFactor.value, 3);
      renderer.setDeformationPhase(0.5);
      assert.equal(renderer.bendFactor.value, 1.5);
      renderer.setDeformationScale(0);
      assert.equal(renderer.bendFactor.value, 0);

      // A member drawn as its centreline bends by the same cubic, because it is
      // the same member - it just has no card doing it, having no vertices
      // between its ends to bend. The run becomes the chain of short segments
      // it takes to look like a curve.
      renderer.setDeformationScale(1);
      renderer.setDeformationPhase(1);
      renderer.setSectionRendering(false);
      const line = renderer.memberLines.geometry.getAttribute("position");
      const range = renderer.memberLines.userData.gravissEntityRanges[first];
      assert.equal(range.count, renderer.memberLines.userData.gravissLineSteps[first] * 2);
      // Mid-span of the bent member, against the straight line between its own
      // two ends. A cantilever's curve stands above its chord. The endpoint
      // rotation is treated as a finite direction, so this is the Hermite
      // answer to first order and remains bounded when a factor makes the angle
      // large.
      const middle = range.start + range.count / 2;
      const chordZ = (line.getZ(range.start) + line.getZ(range.start + range.count - 1)) / 2;
      assert.ok(isCloseTo(line.getZ(middle) - chordZ, (1.25 * slope) / Math.hypot(1, slope), 5));
      // And the member the result said nothing about is straight, as it should
      // be: every point of it on the line between its ends.
      const plain = renderer.memberLines.userData.gravissEntityRanges[second];
      assert.equal(plain.count, 2);
      for (let endpoint = 0; endpoint < 2; endpoint += 1) {
        const nodeId = renderer.memberLines.userData.gravissEntities[second].nodeIds[endpoint];
        const node = renderer.nodeIndex(nodeId) * 3;
        assert.equal(line.getX(plain.start + endpoint), renderer.nodePositions[node]);
        assert.equal(line.getY(plain.start + endpoint), renderer.nodePositions[node + 1]);
        assert.equal(line.getZ(plain.start + endpoint), renderer.nodePositions[node + 2]);
      }
      // A filter reaches the centrelines too. With sections off these are the
      // only members there are, so one that did not would be a filter that
      // worked in one display mode and not the other.
      renderer.setElementFilter(
        compileRules(
          [{ sign: "+", type: "@number", text: "2" }],
          subjectsByKey(buildSubjects(renderer.geometry)),
        ),
      );
      const collapsed = renderer.memberLines.userData.gravissEntityRanges[first];
      const only = new Set();
      for (let vertex = collapsed.start; vertex < collapsed.start + collapsed.count; vertex += 1) {
        only.add(`${line.getX(vertex)}:${line.getY(vertex)}:${line.getZ(vertex)}`);
      }
      assert.equal(only.size, 1);
      renderer.setElementFilter(null);
      renderer.setSectionRendering(true);

      // A display factor can make the drawn chord many times longer than the
      // element. The cubic still uses the ten-metre reference length:
      // using the hundred-metre drawn chord here was the feedback that made
      // highly amplified members wave and loop.
      renderer.setResult({
        kind: "displacement",
        loadCaseId: 3,
        components: 7,
        nodes: { ids: [2], values: [0.09, 0, 0, 0, 0, 0, 0] },
        extent: 0.09,
        elements: [
          {
            id: "B1",
            stations: [
              { x: 0, u: [0, 0, 0], phi: [0, 0, 0], warping: 0 },
              { x: 10, u: [0.09, 0, 0], phi: [0, 0, 0.01], warping: 0 },
            ],
          },
        ],
      });
      renderer.setDeformationScale(1000);
      renderer.setDeformationPhase(1);
      renderer.setSectionRendering(false);
      const stretchedLine = renderer.memberLines.geometry.getAttribute("position");
      const stretchedRange = renderer.memberLines.userData.gravissEntityRanges[first];
      const stretchedMiddle = stretchedRange.start + stretchedRange.count / 2;
      const stretchedChordY =
        (stretchedLine.getY(stretchedRange.start) +
          stretchedLine.getY(stretchedRange.start + stretchedRange.count - 1)) /
        2;
      assert.ok(
        isCloseTo(
          stretchedLine.getY(stretchedMiddle) - stretchedChordY,
          (-1.25 * 10) / Math.hypot(1, 10),
          5,
        ),
      );
      assert.ok(isCloseTo(placement.bendLength.array[first], 10, 6));
      renderer.setSectionRendering(true);

      // And a result that goes away takes the tessellation with it.
      renderer.setResult(null);
      assert.equal(renderer.memberBendSteps, 1);
      assert.equal(unitVertices(), straight);
    } finally {
      viewer.destroy();
    }
  });

  it("keeps provider-selected linear members on their displaced chord", async () => {
    const model = {
      id: "linear-member",
      title: "Linear member",
      format: "Spec fixture",
      createGeometry: () => ({
        nodes: [
          { id: 1, x: 0, y: 0, z: 0 },
          { id: 2, x: 10, y: 0, z: 0 },
        ],
        elements: [
          {
            id: "B1",
            kind: "beam",
            nodeIds: [1, 2],
            lineInterpolation: "linear",
            localAxes: { x: [1, 0, 0], y: [0, 1, 0], z: [0, 0, 1] },
          },
        ],
        sections: [],
        supports: [],
      }),
    };
    const viewer = mountModel(fixture.mainModule, model);
    try {
      await conditionPromise(() => viewer.renderer != null, "the linear member to initialize");
      const renderer = viewer.renderer;
      renderer.setResult({
        kind: "displacement",
        loadCaseId: 1,
        components: 3,
        nodes: { ids: [2], values: [0, 0, -0.5] },
        extent: 0.5,
        elements: [
          {
            id: "B1",
            stations: [
              { x: 0, u: [0, 0, 0], phi: [0.01, 0, 0], warping: -0.003 },
              { x: 10, u: [0, 0, -0.5], phi: [0.02, 0.2, 0], warping: 0.004 },
            ],
          },
        ],
      });
      renderer.setDeformationScale(1);
      const placement = renderer.memberInstances[0];
      assert.ok(isCloseTo(placement.bendLength.array[0], -10, 6));
      assert.ok(isCloseTo(placement.bendA.array[3], 0.01, 6));
      assert.ok(isCloseTo(placement.bendW.array[0], -0.003, 6));
      assert.ok(isCloseTo(placement.bendW.array[1], 0.004, 6));

      // The stations still carry twist and warping for the section, but the
      // centreline itself is exactly the chord between translated end nodes.
      renderer.setSectionRendering(false);
      const line = renderer.memberLines.geometry.getAttribute("position");
      const range = renderer.memberLines.userData.gravissEntityRanges[0];
      assert.equal(range.count, 2);
      for (let vertex = range.start; vertex < range.start + range.count; vertex += 1) {
        const local = vertex - range.start;
        const fraction = (Math.floor(local / 2) + (local % 2)) / (range.count / 2);
        assert.ok(isCloseTo(line.getX(vertex), 10 * fraction, 6));
        assert.ok(isCloseTo(line.getY(vertex), 0, 6));
        assert.ok(isCloseTo(line.getZ(vertex), -0.5 * fraction, 6));
      }
    } finally {
      viewer.destroy();
    }
  });

  it("maps a thin-walled section's unit warping onto its drawn vertices", async () => {
    const item = await openFrame();
    const geometry = item.renderer.createSectionGeometry({
      kind: "plates",
      plates: [
        {
          from: [0, -1],
          to: [0, 1],
          thickness: 0.1,
          unitWarping: [-0.25, 0.25],
        },
      ],
    });
    const warping = Array.from(geometry.getAttribute("gravissSectionWarping").array);
    assert.ok(isCloseTo(Math.min(...warping), -0.25, 5));
    assert.ok(isCloseTo(Math.max(...warping), 0.25, 5));
    geometry.dispose();
  });

  it("greys the part of a section that does not carry", async () => {
    // A welded girder whose lower flange is left out: the section is the whole
    // of it and one area of it is drawn without being counted.
    const flange = [
      [-0.13, 0.498],
      [0.13, 0.498],
      [0.13, 0.515],
      [-0.13, 0.515],
    ];
    const geometry = {
      nodes: [
        { id: 1, x: 0, y: 0, z: 0 },
        { id: 2, x: 6, y: 0, z: 0 },
      ],
      sections: [
        {
          id: "G",
          shape: {
            kind: "plates",
            plates: [
              { from: [0, -0.498], to: [0, 0.498], thickness: 0.01 },
              { from: [-0.13, -0.5065], to: [0.13, -0.5065], thickness: 0.017 },
              { from: [-0.13, 0.5065], to: [0.13, 0.5065], thickness: 0.017 },
            ],
          },
          ineffective: [{ points: flange }],
        },
      ],
      elements: [
        {
          id: 1,
          kind: "beam",
          nodeIds: [1, 2],
          sectionId: "G",
          localAxes: { x: [1, 0, 0], y: [0, 1, 0], z: [0, 0, 1] },
        },
      ],
      supports: [],
    };
    const session = {
      async describe() {
        return {
          model: {
            id: "ineffective",
            title: "Ineffective",
            source: "Spec",
            coordinateSystem: { upAxis: "z", handedness: "right" },
          },
          capabilities: { geometry: { elementKinds: ["beam"], sections: true, localAxes: true } },
        };
      },
      async getGeometry() {
        return geometry;
      },
      dispose() {},
    };
    const item = fixture.mainModule.createViewer(session, { title: "Ineffective" });
    globalThis.attachToDOM(item.element);
    try {
      await conditionPromise(() => item.renderer != null, "the section scene to initialize");
      const renderer = item.renderer;

      // Two fills for one member: the section, and the area of it that does
      // not carry, stamped through the same matrices so the two are exactly
      // coincident where they meet.
      const fills = renderer.pickables.filter(
        (mesh) => mesh.userData.visibilityKey === "members" && mesh.isMesh,
      );
      assert.equal(fills.length, 2);
      const greyed = fills.find((mesh) => mesh.userData.gravissColorKey === "ineffective");
      assert.notEqual(greyed, undefined);
      // One rectangle extruded, uploaded once and placed per member.
      assert.equal(greyed.isInstancedMesh, true);
      assert.equal(greyed.count, 1);
      // It draws after the member so it wins every depth tie it makes.
      assert.ok(greyed.renderOrder > fills.find((mesh) => mesh !== greyed).renderOrder);

      // Once a result bends the member, both coincident fills carry the same
      // rings along its length. Leaving the grey overlay with only its two end
      // rings makes its long triangles cut through the finely bent section.
      renderer.setResult({
        kind: "displacement",
        loadCaseId: 1,
        components: 3,
        nodes: { ids: [2], values: [0, 0, -0.2] },
        extent: 0.2,
        elements: [
          {
            id: 1,
            stations: [
              { x: 0, u: [0, 0, 0], phi: [0, 0, 0] },
              { x: 6, u: [0, 0, -0.2], phi: [0, 0.05, 0] },
            ],
          },
        ],
      });
      const bentFills = renderer.pickables.filter(
        (mesh) => mesh.userData.visibilityKey === "members" && mesh.isMesh,
      );
      const bentMember = bentFills.find((mesh) => mesh.userData.gravissColorKey === "element");
      const bentGreyed = bentFills.find((mesh) => mesh.userData.gravissColorKey === "ineffective");
      const rings = (mesh) =>
        [
          ...new Set(
            Array.from(mesh.geometry.getAttribute("position").array, (value, index) =>
              index % 3 === 0 ? (Math.abs(value) < 1e-6 ? "0.000000" : value.toFixed(6)) : null,
            ).filter((value) => value != null),
          ),
        ].sort();
      assert.equal(rings(bentMember).length, renderer.memberBendSteps + 1);
      assert.deepEqual(rings(bentGreyed), rings(bentMember));

      // Grey, and nothing like the member colour beside it.
      const member = renderer.colors.element;
      const ineffective = renderer.colors.ineffective;
      assert.notEqual(ineffective, undefined);
      const saturation = (color) => {
        const hsl = { h: 0, s: 0, l: 0 };
        color.getHSL(hsl);
        return hsl.s;
      };
      assert.ok(saturation(ineffective) < saturation(member));
      // Every scheme carries one, so switching never leaves it undefined.
      for (const scheme of ["cloud", "midnight", "paper", "white"]) {
        renderer.setAppearance(scheme);
        assert.notEqual(renderer.colors.ineffective, undefined);
        assert.ok(saturation(renderer.colors.ineffective) < 0.35);
      }

      // It hides and shows with the member it belongs to, being part of it.
      renderer.setVisibility("members", false);
      assert.equal(renderer.meshes.members.visible, false);
    } finally {
      item.destroy();
    }
  });
});

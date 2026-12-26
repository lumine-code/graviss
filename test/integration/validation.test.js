const { describe, it } = require("node:test");
const assert = require("node:assert/strict");

const isCloseTo = require("../support/is-close-to");
const {
  FRAME_MODEL,
  SHELL_MODEL,
  TestSession,
  createFrameGeometry,
  createShellGeometry,
} = require("../support/test-model");
const {
  UNSIGNED_LOAD_CASE_KINDS,
  validateChangeEvent,
  validateDescription,
  validateGeometry,
  validateLoadCases,
  validateResult,
  validateSession,
} = require("../../lib/validation");
const { geometryBounds } = require("../../lib/renderer");

function createMain1Geometry() {
  return createFrameGeometry();
}

function createMain2Geometry() {
  return createShellGeometry();
}

describe("Graviss model validation", () => {
  it("accepts the portal-frame geometry and reports its bounds", () => {
    const geometry = createMain1Geometry();
    assert.equal(validateGeometry(geometry), geometry);
    assert.equal(geometry.nodes.length, 15);
    assert.equal(geometry.elements.length, 18);
    assert.equal(geometry.supports.length, 6);
    const bounds = geometryBounds(geometry);
    assert.deepEqual(bounds.min, [0, 0, 0]);
    assert.deepEqual(bounds.max, [8, 10, 7]);
    assert.deepEqual(bounds.center, [4, 5, 3.5]);
    assert.ok(isCloseTo(bounds.radius, 7.297, 3));
    // A portal frame has extent along all three axes, so there is no plane to
    // name and nothing to look at face on.
    assert.equal(bounds.planeNormal, null);

    // Nor is there one when the nodes run in a straight line: a line lies in
    // infinitely many planes and none of them is the model's.
    const line = createMain1Geometry();
    for (const node of line.nodes) {
      node.y = 0;
      node.z = 0;
    }
    assert.equal(geometryBounds(line).planeNormal, null);
  });

  it("accepts the 5k-node quadrilateral shell geometry", async () => {
    const geometry = createMain2Geometry();
    assert.equal(validateGeometry(geometry), geometry);
    assert.equal(geometry.nodes.length, 5041);
    assert.equal(geometry.elements.length, 4900);
    assert.equal(
      geometry.elements.every(({ kind, nodeIds }) => kind === "shell" && nodeIds.length === 4),
      true,
    );
    assert.equal(geometry.supports.length, 4);
    // Every node of a slab lies in one plane, and the axis it has no extent
    // along is that plane's normal — measured, so a source states nothing.
    assert.deepEqual(geometryBounds(geometry), {
      min: [-20, -20, 0],
      max: [20, 20, 0],
      center: [0, 0, 0],
      radius: Math.hypot(40, 40) / 2,
      planeNormal: [0, 0, 1],
    });

    // A slab with any depth to it at all is a body, not a plane.
    const domed = createMain2Geometry();
    domed.nodes[12].z = 0.001;
    assert.equal(geometryBounds(domed).planeNormal, null);

    const description = validateDescription(await new TestSession(SHELL_MODEL).describe());
    assert.deepEqual(description.capabilities.geometry.elementKinds, ["shell"]);

    description.capabilities.geometry.elementKinds = ["solid"];
    assert.throws(
      () => validateDescription(description),
      (error) => error instanceof Error && /unique supported kinds/.test(error.message),
    );
  });

  it("rejects duplicate IDs, invalid coordinates, and missing references", () => {
    const duplicate = createMain1Geometry();
    duplicate.nodes[1].id = duplicate.nodes[0].id;
    assert.throws(
      () => validateGeometry(duplicate),
      (error) => error instanceof Error && /duplicates/.test(error.message),
    );

    const invalidCoordinate = createMain1Geometry();
    invalidCoordinate.nodes[0].z = Infinity;
    assert.throws(
      () => validateGeometry(invalidCoordinate),
      (error) => error instanceof Error && /must be finite/.test(error.message),
    );

    const missingReference = createMain1Geometry();
    missingReference.elements[0].nodeIds[0] = "missing";
    assert.throws(
      () => validateGeometry(missingReference),
      (error) => error instanceof Error && /unknown node/.test(error.message),
    );
  });

  it("rejects unsupported elements, malformed restraints, and zero-length members", () => {
    const unsupported = createMain1Geometry();
    unsupported.elements[0].kind = "solid";
    assert.throws(
      () => validateGeometry(unsupported),
      (error) => error instanceof Error && /kind must be one of/.test(error.message),
    );

    const malformedSupport = createMain1Geometry();
    malformedSupport.supports[0].restraints = [true];
    assert.throws(
      () => validateGeometry(malformedSupport),
      (error) => error instanceof Error && /six booleans/.test(error.message),
    );

    const zeroLength = createMain1Geometry();
    zeroLength.elements[0].nodeIds[1] = zeroLength.elements[0].nodeIds[0];
    assert.throws(
      () => validateGeometry(zeroLength),
      (error) => error instanceof Error && /zero length/.test(error.message),
    );

    const zeroArea = createMain2Geometry();
    zeroArea.elements[0].nodeIds = [1, 2, 3, 2];
    assert.throws(
      () => validateGeometry(zeroArea),
      (error) => error instanceof Error && /zero area|repeats shell nodes/.test(error.message),
    );
  });

  it("validates provider-selected shell surface interpolation", () => {
    for (const surfaceInterpolation of ["linear", "q4", "hermite"]) {
      const geometry = createMain2Geometry();
      geometry.elements[0].surfaceInterpolation = surfaceInterpolation;
      assert.equal(validateGeometry(geometry), geometry);
    }

    const unknown = createMain2Geometry();
    unknown.elements[0].surfaceInterpolation = "adapted";
    assert.throws(
      () => validateGeometry(unknown),
      (error) =>
        error instanceof Error && /surfaceInterpolation must be one of/.test(error.message),
    );

    const triangle = createMain2Geometry();
    triangle.elements[0].nodeIds.pop();
    triangle.elements[0].surfaceInterpolation = "hermite";
    assert.throws(
      () => validateGeometry(triangle),
      (error) => error instanceof Error && /hermite requires four nodes/.test(error.message),
    );

    const member = createMain1Geometry();
    member.elements[0].surfaceInterpolation = "q4";
    assert.throws(
      () => validateGeometry(member),
      (error) => error instanceof Error && /belongs only to shell elements/.test(error.message),
    );
  });

  it("validates provider-selected line interpolation", () => {
    for (const lineInterpolation of ["linear", "hermite"]) {
      const geometry = createMain1Geometry();
      geometry.elements[0].lineInterpolation = lineInterpolation;
      assert.equal(validateGeometry(geometry), geometry);
    }

    const unknown = createMain1Geometry();
    unknown.elements[0].lineInterpolation = "spline";
    assert.throws(
      () => validateGeometry(unknown),
      (error) => error instanceof Error && /lineInterpolation must be one of/.test(error.message),
    );

    const shell = createMain2Geometry();
    shell.elements[0].lineInterpolation = "linear";
    assert.throws(
      () => validateGeometry(shell),
      (error) => error instanceof Error && /belongs only to line elements/.test(error.message),
    );
  });

  it("validates optional spring stiffness", () => {
    const geometry = createMain1Geometry();
    geometry.elements[0] = {
      id: geometry.elements[0].id,
      kind: "spring",
      nodeIds: geometry.elements[0].nodeIds,
      stiffness: 2500,
      transverseStiffness: 1250,
      rotationalStiffness: 500,
    };
    assert.equal(validateGeometry(geometry), geometry);

    geometry.elements[0].stiffness = 0;
    assert.throws(
      () => validateGeometry(geometry),
      (error) => error instanceof Error && /stiffness must be a positive/.test(error.message),
    );
    geometry.elements[0].stiffness = 2500;
    geometry.elements[0].transverseStiffness = -1;
    assert.throws(
      () => validateGeometry(geometry),
      (error) =>
        error instanceof Error && /transverseStiffness must be a positive/.test(error.message),
    );
    delete geometry.elements[0].transverseStiffness;
    geometry.elements[1].stiffness = 1000;
    assert.throws(
      () => validateGeometry(geometry),
      (error) => error instanceof Error && /stiffness belongs only to spring/.test(error.message),
    );
  });

  it("accepts trusses and cables as members, and holds them to two nodes of some length", async () => {
    const description = validateDescription(await new TestSession(FRAME_MODEL).describe());
    for (const kind of ["truss", "cable"]) {
      const geometry = createMain1Geometry();
      geometry.elements[0].kind = kind;
      assert.equal(validateGeometry(geometry), geometry);

      // A provider says which kinds it reads, and these are two of them.
      description.capabilities.geometry.elementKinds = ["beam", kind];
      assert.equal(validateDescription(description), description);

      const oneNode = createMain1Geometry();
      oneNode.elements[0].kind = kind;
      oneNode.elements[0].nodeIds = [oneNode.elements[0].nodeIds[0]];
      assert.throws(
        () => validateGeometry(oneNode),
        (err) => err instanceof Error && new RegExp(`2 node IDs for a ${kind}`).test(err.message),
      );

      // The zero-length refusal is the members' own, not the beam's: a member
      // of no length has no axis to orient its section about.
      const zeroLength = createMain1Geometry();
      zeroLength.elements[0].kind = kind;
      zeroLength.elements[0].nodeIds[1] = zeroLength.elements[0].nodeIds[0];
      assert.throws(
        () => validateGeometry(zeroLength),
        (error) => error instanceof Error && /zero length/.test(error.message),
      );
    }
  });

  it("validates section shapes, references, thickness, and local axes", () => {
    const geometry = createMain1Geometry();
    geometry.sections = [
      {
        id: "R1",
        name: "Rectangular section",
        area: 0.06,
        shape: { kind: "rectangle", width: 0.2, height: 0.3 },
      },
    ];
    geometry.elements[0].sectionId = "R1";
    geometry.elements[0].localAxes = {
      x: [0, 0, 1],
      y: [1, 0, 0],
      z: [0, 1, 0],
    };
    geometry.elements[1].thickness = 0.02;
    assert.equal(validateGeometry(geometry), geometry);

    geometry.elements[0].sectionId = "missing";
    assert.throws(
      () => validateGeometry(geometry),
      (error) => error instanceof Error && /unknown section/.test(error.message),
    );
    geometry.elements[0].sectionId = "R1";
    geometry.sections[0].shape.width = 0;
    assert.throws(
      () => validateGeometry(geometry),
      (error) => error instanceof Error && /positive/.test(error.message),
    );
    geometry.sections[0].shape.width = 0.2;
    geometry.sections.push({
      id: "P1",
      shape: {
        kind: "polygon",
        points: [
          [-0.1, -0.2],
          [0.1, -0.2],
          [0, 0.2],
        ],
      },
    });
    assert.equal(validateGeometry(geometry), geometry);
    geometry.sections[1].shape.points[2] = [0, Number.NaN];
    assert.throws(
      () => validateGeometry(geometry),
      (error) => error instanceof Error && /two finite coordinates/.test(error.message),
    );

    // A composed section is several parts, each an outline with its own holes.
    geometry.sections[1].shape = {
      kind: "polygon",
      parts: [
        {
          points: [
            [-1, -0.12],
            [1, -0.12],
            [1, 0],
            [-1, 0],
          ],
          holes: [
            [
              [-0.5, -0.09],
              [0.5, -0.09],
              [0, -0.03],
            ],
          ],
        },
        {
          points: [
            [-0.13, 0],
            [0.13, 0],
            [0.16, 0.72],
            [-0.16, 0.72],
          ],
        },
      ],
    };
    assert.equal(validateGeometry(geometry), geometry);
    // Never both spellings at once.
    geometry.sections[1].shape.points = geometry.sections[1].shape.parts[0].points;
    assert.throws(
      () => validateGeometry(geometry),
      (error) => error instanceof Error && /not both/.test(error.message),
    );
    delete geometry.sections[1].shape.points;
    geometry.sections[1].shape.parts[1].points = [[0, 0]];
    assert.throws(
      () => validateGeometry(geometry),
      (error) => error instanceof Error && /at least three/.test(error.message),
    );
    geometry.sections.pop();

    // A thin-walled section is the plates it is built from, each a run of one
    // thickness, and every run has to go somewhere.
    geometry.sections.push({
      id: "T1",
      shape: {
        kind: "plates",
        plates: [
          {
            from: [0, -0.498],
            to: [0, 0.498],
            thickness: 0.01,
            unitWarping: [-0.02, 0.02],
          },
          { from: [-0.13, 0.5065], to: [0.13, 0.5065], thickness: 0.017 },
        ],
      },
    });
    assert.equal(validateGeometry(geometry), geometry);
    geometry.sections[1].shape.plates[0].thickness = 0;
    assert.throws(
      () => validateGeometry(geometry),
      (error) => error instanceof Error && /thickness must be a positive/.test(error.message),
    );
    geometry.sections[1].shape.plates[0].thickness = 0.01;
    geometry.sections[1].shape.plates[0].unitWarping = [0];
    assert.throws(
      () => validateGeometry(geometry),
      (error) => error instanceof Error && /unitWarping must be two finite/.test(error.message),
    );
    geometry.sections[1].shape.plates[0].unitWarping = [-0.02, 0.02];
    geometry.sections[1].shape.plates[1].to = [-0.13, 0.5065];
    assert.throws(
      () => validateGeometry(geometry),
      (error) => error instanceof Error && /two different points/.test(error.message),
    );
    geometry.sections[1].shape.plates[1].to = [0.13, Number.NaN];
    assert.throws(
      () => validateGeometry(geometry),
      (error) => error instanceof Error && /two finite coordinates/.test(error.message),
    );
    geometry.sections[1].shape.plates = [];
    assert.throws(
      () => validateGeometry(geometry),
      (error) => error instanceof Error && /plates must be a non-empty array/.test(error.message),
    );
    geometry.sections.pop();

    // The parts of a section that do not carry are plain areas in its own
    // plane, spelt exactly as a polygon's parts are.
    geometry.sections[0].ineffective = [
      {
        points: [
          [-0.1, -0.15],
          [0.1, -0.15],
          [0.1, -0.05],
          [-0.1, -0.05],
        ],
      },
    ];
    assert.equal(validateGeometry(geometry), geometry);
    geometry.sections[0].ineffective[0].points.pop();
    geometry.sections[0].ineffective[0].points.pop();
    assert.throws(
      () => validateGeometry(geometry),
      (error) => error instanceof Error && /at least three/.test(error.message),
    );
    geometry.sections[0].ineffective = [];
    assert.throws(
      () => validateGeometry(geometry),
      (error) => error instanceof Error && /must be a non-empty array/.test(error.message),
    );
    delete geometry.sections[0].ineffective;

    geometry.elements[0].localAxes.z = [0, 0, 0];
    assert.throws(
      () => validateGeometry(geometry),
      (error) => error instanceof Error && /must not be zero/.test(error.message),
    );
  });

  it("requires every session method the contract makes mandatory", () => {
    assert.ok(validateSession(new TestSession(FRAME_MODEL)) instanceof TestSession);

    for (const method of ["describe", "getGeometry", "dispose"]) {
      const incomplete = new TestSession(FRAME_MODEL);
      incomplete[method] = null;
      assert.throws(
        () => validateSession(incomplete),
        (err) => err instanceof Error && new RegExp(`${method}\\(\\)`).test(err.message),
      );
    }

    const badObserver = new TestSession(FRAME_MODEL);
    badObserver.onDidChange = "soon";
    assert.throws(
      () => validateSession(badObserver),
      (error) => error instanceof Error && /onDidChange must be a function/.test(error.message),
    );

    // Results are optional, so a session without them is whole; one that offers
    // them has to offer something callable.
    for (const method of ["getLoadCases", "getResult"]) {
      const withResults = new TestSession(FRAME_MODEL);
      withResults[method] = () => [];
      assert.equal(validateSession(withResults), withResults);
      withResults[method] = "later";
      assert.throws(
        () => validateSession(withResults),
        (err) =>
          err instanceof Error && new RegExp(`${method} must be a function`).test(err.message),
      );
    }
  });

  it("reads a change scope of results, and no scope it does not know", () => {
    assert.deepEqual(validateChangeEvent({ scope: "results" }), { scope: "results" });
    assert.deepEqual(validateChangeEvent({}), { scope: "all" });
    assert.throws(
      () => validateChangeEvent({ scope: "colours" }),
      (error) => error instanceof Error && /all, geometry, results/.test(error.message),
    );
  });

  it("takes results and filter types as capabilities a source may simply not have", async () => {
    const description = await new TestSession(FRAME_MODEL).describe();
    assert.equal(validateDescription(description), description);

    description.capabilities.results = { displacement: true, loadCases: true };
    description.capabilities.filterTypes = true;
    assert.equal(validateDescription(description), description);
    description.capabilities.results.beamStations = true;
    assert.equal(validateDescription(description), description);

    // Stated as true, never as a boolean: a source that cannot answer is silent.
    description.capabilities.results.displacement = false;
    assert.throws(
      () => validateDescription(description),
      (error) =>
        error instanceof Error && /must support displacement or memberDiagram/.test(error.message),
    );
    description.capabilities.results = { displacement: true };
    assert.throws(
      () => validateDescription(description),
      (error) => error instanceof Error && /loadCases must be true/.test(error.message),
    );
    delete description.capabilities.results;
    description.capabilities.filterTypes = false;
    assert.throws(
      () => validateDescription(description),
      (error) => error instanceof Error && /filterTypes must be true/.test(error.message),
    );
  });

  it("holds a filter type together, and holds an element to it", () => {
    const geometry = createMain1Geometry();
    geometry.filterTypes = [
      {
        id: "group",
        title: "Group",
        numeric: true,
        values: [{ id: 11, title: "Deck" }, { id: 12 }],
      },
      { id: "set", title: "Selection set", multiple: true, values: [{ id: "a" }, { id: "b" }] },
      // No values at all: a dimension whose values are numbers needs no list,
      // and a source with hundreds of them should not have to enumerate them.
      { id: "line", title: "Structural line", numeric: true, kinds: ["beam", "truss", "cable"] },
    ];
    geometry.elements[0].number = 110001;
    geometry.elements[0].filterValues = { group: 11, set: ["a", "b"], line: 1030 };
    assert.equal(validateGeometry(geometry), geometry);

    // A dimension nothing declared, a value it never listed, and a list where
    // the type holds one.
    geometry.elements[0].filterValues = { storey: 1 };
    assert.throws(
      () => validateGeometry(geometry),
      (error) => error instanceof Error && /unknown filter type/.test(error.message),
    );
    geometry.elements[0].filterValues = { group: 99 };
    assert.throws(
      () => validateGeometry(geometry),
      (error) => error instanceof Error && /unknown value/.test(error.message),
    );
    geometry.elements[0].filterValues = { group: [11, 12] };
    assert.throws(
      () => validateGeometry(geometry),
      (error) => error instanceof Error && /does not declare multiple/.test(error.message),
    );
    geometry.elements[0].filterValues = { set: [] };
    assert.throws(
      () => validateGeometry(geometry),
      (error) => error instanceof Error && /non-empty array/.test(error.message),
    );
    // Where no values were declared there is nothing to check membership
    // against, but a numeric dimension still holds numbers.
    geometry.elements[0].filterValues = { line: "over there" };
    assert.throws(
      () => validateGeometry(geometry),
      (error) => error instanceof Error && /finite numbers/.test(error.message),
    );
    delete geometry.elements[0].filterValues;

    geometry.elements[0].number = "110001";
    assert.throws(
      () => validateGeometry(geometry),
      (error) => error instanceof Error && /number must be a finite number/.test(error.message),
    );
    delete geometry.elements[0].number;

    geometry.filterTypes[1].id = "group";
    assert.throws(
      () => validateGeometry(geometry),
      (error) => error instanceof Error && /not unique/.test(error.message),
    );
    geometry.filterTypes = [{ id: "group", title: "" }];
    assert.throws(
      () => validateGeometry(geometry),
      (error) => error instanceof Error && /title must be a non-empty string/.test(error.message),
    );
    // An id beginning with @ is reserved to the two dimensions Graviss owns.
    geometry.filterTypes = [{ id: "@storey", title: "Storey" }];
    assert.throws(
      () => validateGeometry(geometry),
      (error) => error instanceof Error && /reserved to Graviss/.test(error.message),
    );
    // A kind the contract does not know is refused by name.
    geometry.filterTypes = [{ id: "g", title: "G", kinds: ["girder"] }];
    assert.throws(
      () => validateGeometry(geometry),
      (error) => error instanceof Error && /unknown element kind/.test(error.message),
    );
  });

  it("accepts optional quick-filter codes without changing the provider's spelling or type ids", () => {
    const geometry = createMain1Geometry();
    geometry.filterTypes = [
      { id: "opaque:group|beam", title: "Group", numeric: true, quickFilterCode: "g" },
      { id: "sets", title: "Secondary groups", multiple: true, quickFilterCode: "sG" },
      { id: "uncoded", title: "Uncoded" },
    ];
    assert.equal(validateGeometry(geometry), geometry);
    assert.equal(geometry.filterTypes[0].id, "opaque:group|beam");
    assert.equal(geometry.filterTypes[0].quickFilterCode, "g");
    assert.equal(geometry.filterTypes[1].quickFilterCode, "sG");
  });

  it("rejects malformed quick-filter codes as standard model-validation errors", () => {
    const geometry = createMain1Geometry();
    for (const quickFilterCode of ["", "G1", "G B", "Ł", 12]) {
      geometry.filterTypes = [{ id: "group", title: "Group", quickFilterCode }];
      assert.throws(
        () => validateGeometry(geometry),
        (error) =>
          error instanceof TypeError &&
          /Invalid Graviss model: geometry\.filterTypes\[0\]\.quickFilterCode.*ASCII letters/.test(
            error.message,
          ),
      );
    }
    geometry.filterTypes = [{ id: "group", title: "", quickFilterCode: "G1" }];
    assert.throws(
      () => validateGeometry(geometry),
      (error) => error instanceof Error && /title must be a non-empty string/.test(error.message),
    );
  });

  it("rejects reserved, duplicate and generated quick-filter code collisions", () => {
    const geometry = createMain1Geometry();
    for (const quickFilterCode of ["N", "b", "Q", "T", "C", "S", "K"]) {
      geometry.filterTypes = [{ id: "group", title: "Group", quickFilterCode }];
      assert.throws(
        () => validateGeometry(geometry),
        (error) => error instanceof TypeError && /conflicts.*built-in codes/.test(error.message),
      );
    }
    for (const codes of [
      ["G", "g"],
      ["G", "GB"],
      ["SG", "sgq"],
    ]) {
      geometry.filterTypes = codes.map((quickFilterCode, index) => ({
        id: `type-${index}`,
        title: `Type ${index}`,
        quickFilterCode,
        kinds: ["shell"],
      }));
      assert.throws(
        () => validateGeometry(geometry),
        (error) => error instanceof TypeError && /quickFilterCode.*conflicts/.test(error.message),
      );
    }
  });

  it("holds a displacement field to one value a component a node", () => {
    const geometry = createMain1Geometry();
    const nodes = geometry.nodes.length;
    const result = {
      kind: "displacement",
      loadCaseId: 101,
      components: 3,
      nodes: { values: new Float32Array(nodes * 3) },
      extent: 0.012,
    };
    assert.equal(validateResult(result, geometry), result);

    result.components = 6;
    assert.throws(
      () => validateResult(result, geometry),
      (error) => error instanceof Error && /6 components for each of/.test(error.message),
    );
    result.components = 7;
    result.nodes.values = new Float32Array(nodes * 7);
    assert.equal(validateResult(result, geometry), result);
    result.components = 5;
    assert.throws(
      () => validateResult(result, geometry),
      (error) => error instanceof Error && /must be 3, 6 or 7/.test(error.message),
    );
    result.components = 3;
    result.nodes.values = new Float32Array(nodes * 3);

    result.nodes.values = new Float32Array(nodes * 3).fill(Number.NaN);
    assert.throws(
      () => validateResult(result, geometry),
      (error) => error instanceof Error && /must be finite/.test(error.message),
    );
    result.nodes.values = new Float32Array(nodes * 3);

    // A field that names its own nodes is measured against that list instead.
    result.nodes = { ids: [geometry.nodes[0].id], values: [1, 2, 3] };
    assert.equal(validateResult(result, geometry), result);

    result.kind = "force";
    assert.throws(
      () => validateResult(result, geometry),
      (error) => error instanceof Error && /must be "displacement"/.test(error.message),
    );
    result.kind = "displacement";
    result.extent = -1;
    assert.throws(
      () => validateResult(result, geometry),
      (error) => error instanceof Error && /non-negative/.test(error.message),
    );
  });

  it("accepts a complete active-element set, including an empty load-case topology", () => {
    const geometry = { nodes: [], elements: [{ id: 1 }, { id: "1" }] };
    const result = {
      kind: "displacement",
      loadCaseId: 1,
      components: 3,
      nodes: { values: [] },
      activeElementIds: [1, "1"],
    };
    assert.equal(validateResult(result, geometry), result);
    result.activeElementIds = [];
    assert.equal(validateResult(result, geometry), result);
    delete result.activeElementIds;
    assert.equal(validateResult(result, geometry), result);
  });

  it("rejects malformed, duplicate and unknown active-element identifiers", () => {
    const geometry = { nodes: [], elements: [{ id: 1 }] };
    const result = { kind: "displacement", loadCaseId: 1, components: 3, nodes: { values: [] } };
    for (const [activeElementIds, message] of [
      ["1", /activeElementIds must be an array/],
      [Int32Array.of(1), /activeElementIds must be an array/],
      [[null], /activeElementIds\[0\].*non-empty string or finite number/],
      [[1, 1], /activeElementIds\[1\] duplicates/],
      [["1"], /activeElementIds\[0\] references unknown element/],
      [[2], /activeElementIds\[0\] references unknown element/],
    ]) {
      result.activeElementIds = activeElementIds;
      assert.throws(
        () => validateResult(result, geometry),
        (err) => err instanceof Error && message.test(err.message),
      );
    }
  });

  it("takes the stations a member bends through, in its own frame", () => {
    const geometry = createMain1Geometry();
    const result = {
      kind: "displacement",
      loadCaseId: 101,
      components: 3,
      nodes: { values: new Float32Array(geometry.nodes.length * 3) },
      elements: [
        {
          id: geometry.elements[0].id,
          stations: [
            { x: 0, u: [0, 0, 0], phi: [0, 0, 0], warping: -0.001 },
            { x: 4, u: [0, 0, -0.01], warping: 0.001 },
          ],
        },
      ],
    };
    assert.equal(validateResult(result, geometry), result);

    result.elements[0].stations = [];
    assert.throws(
      () => validateResult(result, geometry),
      (error) => error instanceof Error && /non-empty array/.test(error.message),
    );
    result.elements[0].stations = [{ u: [0, 0, 0] }];
    assert.throws(
      () => validateResult(result, geometry),
      (error) => error instanceof Error && /\.x must be finite/.test(error.message),
    );
    result.elements[0].stations = [{ x: 0, u: [0, 0] }];
    assert.throws(
      () => validateResult(result, geometry),
      (error) => error instanceof Error && /three finite numbers/.test(error.message),
    );
    result.elements[0].stations = [{ x: 0, u: [0, 0, 0], warping: Number.NaN }];
    assert.throws(
      () => validateResult(result, geometry),
      (error) => error instanceof Error && /warping must be finite/.test(error.message),
    );
  });

  it("lists what a model was solved for, and what it only names", () => {
    const cases = [
      { id: 101, title: "self-weight", kind: "linear", actionType: "G_1", factor: 1 },
      { id: 192, title: "dead-load", hasResults: false },
      { id: 1, title: "1st mode", kind: "eigenmode" },
    ];
    assert.equal(validateLoadCases(cases), cases);
    // Only these two are animated about zero; the rest run up from it.
    assert.equal(UNSIGNED_LOAD_CASE_KINDS.has("eigenmode"), true);
    assert.equal(UNSIGNED_LOAD_CASE_KINDS.has("buckling"), true);
    assert.equal(UNSIGNED_LOAD_CASE_KINDS.has("linear"), false);

    assert.throws(
      () =>
        validateLoadCases([
          { id: 1, title: "a" },
          { id: 1, title: "b" },
        ]),
      (error) => error instanceof Error && /duplicates/.test(error.message),
    );
    assert.throws(
      () => validateLoadCases([{ id: 1, title: "" }]),
      (error) => error instanceof Error && /non-empty string/.test(error.message),
    );
    assert.throws(
      () => validateLoadCases([{ id: 1, title: "a", kind: "creep" }]),
      (error) => error instanceof Error && /kind must be one of/.test(error.message),
    );
    assert.throws(
      () => validateLoadCases([{ id: 1, title: "a", factor: "1" }]),
      (error) => error instanceof Error && /factor must be a finite number/.test(error.message),
    );
  });

  it("accepts signed model up axes and rejects ambiguous coordinate systems", async () => {
    const description = await new TestSession(FRAME_MODEL).describe();
    description.model.coordinateSystem.upAxis = "-z";
    assert.equal(validateDescription(description), description);

    description.model.coordinateSystem.upAxis = "vertical";
    assert.throws(
      () => validateDescription(description),
      (error) => error instanceof Error && /signed X, Y, or Z axis/.test(error.message),
    );
  });
});

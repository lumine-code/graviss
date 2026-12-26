const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const {
  memberDiagramDirection,
  memberDiagramLabelIndices,
  memberDiagramOptions,
  memberDiagramSegments,
  formatMemberDiagram,
  stationPoint,
} = require("../../lib/member-diagram");

describe("Graviss member diagram mathematics", () => {
  const stations = (...rows) => rows.map(([x, value]) => ({ x, value }));

  it("splits a signed linear interval exactly at zero", () => {
    const segments = memberDiagramSegments(stations([0, -2], [3, 4]));
    assert.deepEqual(segments, [
      { a: { x: 0, value: -2 }, b: { x: 1, value: 0 }, sign: -1 },
      { a: { x: 1, value: 0 }, b: { x: 3, value: 4 }, sign: 1 },
    ]);
  });

  it("preserves both sides of a point-force jump without spreading it over an interval", () => {
    const segments = memberDiagramSegments(stations([0, 10], [2, 10], [2, -5], [4, -5]));
    assert.equal(segments.length, 4);
    assert.deepEqual(segments[1], { a: { x: 2, value: 10 }, b: { x: 2, value: 0 }, sign: 1 });
    assert.deepEqual(segments[2], { a: { x: 2, value: 0 }, b: { x: 2, value: -5 }, sign: -1 });
    assert.deepEqual(segments[3].a, { x: 2, value: -5 });
  });

  it("does not invent curves, samples or member-end values for a partial result", () => {
    const values = stations([1, 2], [2, 8], [3, 4]);
    assert.deepEqual(memberDiagramSegments(values), [
      { a: values[0], b: values[1], sign: 1 },
      { a: values[1], b: values[2], sign: 1 },
    ]);
  });

  it("uses source-defined plane and polarity, with explicit display-plane overrides", () => {
    const momentZ = { id: "Mz", plane: "y", directionSign: -1 };
    const arbitrary = { id: "provider-specific-quantity", plane: "z", directionSign: 1 };
    assert.deepEqual(memberDiagramDirection(momentZ), { plane: "y", directionSign: -1 });
    assert.deepEqual(memberDiagramDirection(arbitrary), { plane: "z", directionSign: 1 });
    assert.deepEqual(memberDiagramDirection(momentZ, "y"), { plane: "y", directionSign: 1 });
    assert.deepEqual(memberDiagramDirection(arbitrary, "auto", true), {
      plane: "z",
      directionSign: -1,
    });
  });

  it("places stations from the first node in the supplied rolled and reversed local frame", () => {
    const axes = { x: [0, 0, -1], y: [1, 0, 0], z: [0, -1, 0] };
    assert.deepEqual(
      stationPoint([3, 4, 5], axes, { x: 2, value: 1000 }, 0.002, "y", 1),
      [5, 4, 3],
    );
    assert.deepEqual(
      stationPoint([3, 4, 5], axes, { x: 2, value: 1000 }, 0.002, "z", -1),
      [3, 6, 3],
    );
    assert.deepEqual(
      stationPoint([3, 4, 5], axes, { x: 2, value: 1000 }, 0.002, "z", -1, true),
      [3, 4, 3],
    );
  });

  it("retains endpoints, interior extrema and one-sided jump labels", () => {
    const values = stations([0, 0], [1, 3], [2, 8], [3, 2], [3, -2], [4, -1], [5, 0]);
    assert.deepEqual(memberDiagramLabelIndices(values), [0, 2, 3, 4, 6]);
  });

  it("keeps zero and constant fields defined and rejects invalid display scales", () => {
    assert.equal(memberDiagramSegments(stations([0, 0], [2, 0])).length, 1);
    for (const scale of [0, -1, NaN, Infinity, "1"])
      assert.throws(() => memberDiagramOptions({ scale }));
    assert.equal(memberDiagramOptions({ scale: 0.001 }).scale, 0.001);
    assert.equal(memberDiagramOptions({ scale: "auto" }).scale, "auto");
  });

  it("finds zero crossings without overflowing finite extreme values", () => {
    const segments = memberDiagramSegments(stations([0, -1e308], [2, 1e308]));
    assert.equal(segments[0].b.x, 1);
  });

  it("breaks runs at missing values and labels isolated known stations", () => {
    const values = stations([0, 5], [1, null], [2, -2], [3, null], [4, null]);
    assert.deepEqual(memberDiagramSegments(values), []);
    assert.deepEqual(memberDiagramLabelIndices(values), [0, 2]);
    assert.deepEqual(memberDiagramLabelIndices(stations([0, null], [1, null])), []);
    assert.deepEqual(memberDiagramSegments(stations([0, 2], [1, 4], [2, null], [3, 6])), [
      { a: { x: 0, value: 2 }, b: { x: 1, value: 4 }, sign: 1 },
    ]);
  });

  it("formats any source quantity with its stated display conversion", () => {
    assert.equal(formatMemberDiagram(0.0012, 1000), "+1.2");
    assert.equal(formatMemberDiagram(-2500, 0.001), "-2.5");
    assert.equal(formatMemberDiagram(0.2, 1), "+0.2");
    assert.equal(
      memberDiagramOptions({ component: "arbitrary/source-specific-quantity" }).component,
      "arbitrary/source-specific-quantity",
    );
  });

  it("never interpolates point quantities and labels every known point", () => {
    const values = stations([0, 5], [1, 3], [2, 2], [3, null], [4, 0], [5, -1]);
    assert.deepEqual(memberDiagramSegments(values, "point"), []);
    assert.deepEqual(memberDiagramLabelIndices(values, "point"), [0, 1, 2, 4, 5]);
    assert.ok(memberDiagramSegments(values, "linear").length > 0);
  });
});

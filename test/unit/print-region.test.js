const { describe, it } = require("node:test");
const assert = require("node:assert/strict");

const isCloseTo = require("../support/is-close-to");
const {
  EXPORT_MAX_EDGE,
  EXPORT_MAX_PIXELS,
  MINIMUM_REGION_FRACTION,
  PRINT_MARGIN_FRACTION,
  resizePrintRegion,
  validateWorldFrustum,
  printPixelSize,
  printRegionForExtent,
  validatePrintRegion,
} = require("../../lib/print-region");

describe("print regions", () => {
  it("margins the model by a fraction of its longer side", () => {
    assert.equal(PRINT_MARGIN_FRACTION, 0.02);

    // A long thin structure gets the same breathing room on both axes, rather
    // than a margin that vanishes across its short one.
    const region = printRegionForExtent({ width: 200, height: 10 });
    assert.ok(isCloseTo(region.width, 208, 9));
    assert.ok(isCloseTo(region.height, 18, 9));

    const square = printRegionForExtent({ width: 40, height: 40 });
    assert.ok(isCloseTo(square.width, 41.6, 9));
    assert.ok(isCloseTo(square.height, 41.6, 9));
  });

  it("refuses an extent that describes no area", () => {
    assert.throws(
      () => printRegionForExtent({ width: 0, height: 5 }),
      (error) => error instanceof Error && /positive width/.test(error.message),
    );
    assert.throws(
      () => printRegionForExtent({ width: 5, height: Infinity }),
      (error) => error instanceof Error && /positive width/.test(error.message),
    );
    assert.throws(
      () => printRegionForExtent({ width: 5, height: 5 }, -0.1),
      (error) => error instanceof Error && /negative/.test(error.message),
    );
    assert.throws(
      () => validateWorldFrustum(null),
      (error) => error instanceof Error && /positive width/.test(error.message),
    );
  });

  it("holds the region as a view window, unbounded by any pane", () => {
    // The centre may be anywhere about the view axis and the extents any
    // positive size: the window is the view's, and the view does not end at
    // a pane.
    assert.deepEqual(validatePrintRegion({ center: [-1.5, 0.75], width: 4, height: 0.8 }), {
      center: [-1.5, 0.75],
      width: 4,
      height: 0.8,
    });

    // But it has to be a real rectangle about a real centre.
    assert.throws(
      () => validatePrintRegion({ center: [0, 0], width: 0, height: 4 }),
      (error) => error instanceof Error && /view tangents/.test(error.message),
    );
    assert.throws(
      () => validatePrintRegion({ center: [NaN, 0], width: 4, height: 4 }),
      (error) => error instanceof Error && /view tangents/.test(error.message),
    );
    assert.throws(
      () => validatePrintRegion({ x: 0.1, y: 0.2, width: 0.5, height: 0.4 }),
      (error) => error instanceof Error && /view tangents/.test(error.message),
    );
  });

  it("exports at a resolution worth looking at, bounded by what fits", () => {
    // A square asks for four times the area of the edge limit, so the area cap
    // is what actually bounds the allocation.
    assert.equal(EXPORT_MAX_EDGE, 8192);
    const square = printPixelSize({ width: 10, height: 10 });
    assert.equal(square.width, square.height);
    assert.ok(square.width * square.height <= EXPORT_MAX_PIXELS + 1);
    assert.ok(square.width > 3500);

    // A long thin region reaches the edge limit instead.
    const strip = printPixelSize({ width: 400, height: 10 });
    assert.equal(strip.width, EXPORT_MAX_EDGE);
  });

  it("keeps the region's shape in the raster it prints from", () => {
    const wide = printPixelSize({ width: 200, height: 50 }, { maxEdge: 4000, maxPixels: 1e9 });
    assert.equal(wide.width, 4000);
    assert.equal(wide.height, 1000);

    const tall = printPixelSize({ width: 50, height: 200 }, { maxEdge: 4000, maxPixels: 1e9 });
    assert.equal(tall.width, 1000);
    assert.equal(tall.height, 4000);

    // The area cap holds the buffer to something a context will allocate,
    // without distorting what it covers.
    const capped = printPixelSize({ width: 100, height: 100 }, { maxEdge: 4000, maxPixels: 1e6 });
    assert.equal(capped.width, 1000);
    assert.equal(capped.height, 1000);
    assert.ok(isCloseTo(capped.width / capped.height, 1, 9));
  });
});

describe("reshaping a print region", () => {
  const start = { x: 0.2, y: 0.2, width: 0.4, height: 0.4 };

  it("moves the whole frame when no handle is held", () => {
    assert.deepEqual(resizePrintRegion(start, null, { x: 0.1, y: -0.05 }), {
      x: 0.30000000000000004,
      y: 0.15000000000000002,
      width: 0.4,
      height: 0.4,
    });

    // Moving keeps its size and is free to leave the viewport: the frame
    // marks structure, and structure does not end at the pane.
    const pushed = resizePrintRegion(start, null, { x: 5, y: 5 });
    assert.ok(isCloseTo(pushed.width, 0.4, 9));
    assert.ok(isCloseTo(pushed.height, 0.4, 9));
    assert.ok(isCloseTo(pushed.x, 5.2, 9));
    assert.ok(isCloseTo(pushed.y, 5.2, 9));
  });

  it("moves only the edges a handle names", () => {
    const east = resizePrintRegion(start, "e", { x: 0.1, y: 0.3 });
    assert.ok(isCloseTo(east.x, 0.2, 9));
    assert.ok(isCloseTo(east.width, 0.5, 9));
    assert.ok(isCloseTo(east.height, 0.4, 9));

    // A west drag moves the left edge and takes the width with it, so the right
    // edge stays put.
    const west = resizePrintRegion(start, "w", { x: 0.1, y: 0 });
    assert.ok(isCloseTo(west.x, 0.30000000000000004, 9));
    assert.ok(isCloseTo(west.x + west.width, 0.6, 9));

    const corner = resizePrintRegion(start, "nw", { x: 0.1, y: 0.1 });
    assert.ok(isCloseTo(corner.x, 0.30000000000000004, 9));
    assert.ok(isCloseTo(corner.y, 0.30000000000000004, 9));
    assert.ok(isCloseTo(corner.x + corner.width, 0.6, 9));
    assert.ok(isCloseTo(corner.y + corner.height, 0.6, 9));
  });

  it("never lets an edge cross the one opposite it", () => {
    const collapsed = resizePrintRegion(start, "e", { x: -5, y: 0 });
    assert.ok(isCloseTo(collapsed.width, MINIMUM_REGION_FRACTION, 9));

    const crossed = resizePrintRegion(start, "w", { x: 5, y: 0 });
    assert.ok(isCloseTo(crossed.width, MINIMUM_REGION_FRACTION, 9));
    assert.ok(isCloseTo(crossed.x + crossed.width, 0.6, 9));

    // Growing past the viewport is allowed; only inversion is not.
    const stretched = resizePrintRegion(start, "se", { x: 5, y: 5 });
    assert.ok(isCloseTo(stretched.x + stretched.width, 5.6, 9));
    assert.ok(isCloseTo(stretched.y + stretched.height, 5.6, 9));

    assert.throws(
      () => resizePrintRegion(null, "e", { x: 0 }),
      (error) => error instanceof Error && /viewport fractions/.test(error.message),
    );
  });
});

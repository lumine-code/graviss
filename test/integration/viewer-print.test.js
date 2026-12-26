const { describe, it } = require("node:test");
const { useViewer, openFrame } = require("../support/viewer-fixture");
const assert = require("node:assert/strict");
const isCloseTo = require("../support/is-close-to");

describe("Graviss printing and frame gestures", () => {
  useViewer({ models: true });

  it("covers the whole model when a print is requested without a region", async () => {
    const item = await openFrame();
    const renderer = item.renderer;

    assert.equal(item.getPrintRegion(), null);
    assert.equal(item.element.querySelector(".graviss-print-region").hidden, true);

    // Without a region an image covers the whole model plus a margin, measured
    // from what is drawn rather than from where the nodes are, and regardless
    // of what the viewport is cropping away.
    const extent = renderer.projectedModelExtent();
    // The frame is centred on the middle of what the model projects to, which
    // under perspective is not quite the middle of the model itself — that is
    // what keeps the margins even rather than lopsided.
    const drawn = renderer.visibleModelBounds();
    const boxCenter = drawn.getCenter(new renderer.THREE.Vector3());
    assert.ok(
      new renderer.THREE.Vector3(...extent.center).distanceTo(boxCenter) <
        drawn.getSize(new renderer.THREE.Vector3()).length(),
    );
    const derived = renderer.resolvePrintRegion(null);
    assert.deepEqual(derived.center, extent.center);
    const margin = Math.max(extent.width, extent.height) * 0.02;
    assert.ok(isCloseTo(derived.width, extent.width + margin * 2, 6));
    assert.ok(isCloseTo(derived.height, extent.height + margin * 2, 6));

    // The derived region contains the model whatever the window is doing, so
    // resizing the viewport cannot change what a print covers.
    renderer.host.style.width = "1200px";
    renderer.host.style.height = "300px";
    renderer.resize();
    const wideExtent = renderer.projectedModelExtent();
    assert.ok(isCloseTo(wideExtent.width, extent.width, 6));
    assert.ok(isCloseTo(wideExtent.height, extent.height, 6));

    // A region taken from the view is written down as the whole view window:
    // centred on the view axis, two view units tall, and as wide as the pane
    // aspect makes the view. The file holds a window through the camera, not
    // a description of this pane.
    const viewport = renderer.viewportPixels();
    const half = Math.tan((renderer.camera.fov * Math.PI) / 360) / renderer.camera.zoom;
    const region = item.setPrintRegionFromView();
    assert.deepEqual(region.center, [0, 0]);
    assert.ok(isCloseTo(region.width, (2 * half * viewport.width) / viewport.height, 6));
    assert.ok(isCloseTo(region.height, 2 * half, 6));
    assert.deepEqual(item.getPrintRegion(), region);
    assert.equal(item.element.querySelector(".graviss-print-region").hidden, false);
    assert.deepEqual(
      item.viewDocument.getData().graphics.find(({ id }) => id === "overview").printRegion,
      region,
    );

    assert.equal(item.clearPrintRegion(), true);
    assert.equal(item.getPrintRegion(), null);
    assert.equal(item.element.querySelector(".graviss-print-region").hidden, true);
  });

  it("keeps the drawn rectangle where it was drawn and composes through it", async () => {
    const item = await openFrame();
    const renderer = item.renderer;
    renderer.host.style.width = "800px";
    renderer.host.style.height = "400px";
    renderer.resize();
    const targetBefore = renderer.controls.target.clone();

    // The rectangle is held in fractions of the viewport it was drawn over.
    const drawn = renderer.regionForScreenRect({ x: 200, y: 100 }, { x: 600, y: 300 });
    assert.deepEqual(drawn, { x: 0.25, y: 0.25, width: 0.5, height: 0.5 });
    // Drawing it moves no camera; it is a frame over the viewport, not a pick.
    assert.ok(isCloseTo(renderer.controls.target.distanceTo(targetBefore), 0, 9));

    // A drag too small to have been meant as a rectangle sets nothing.
    assert.equal(renderer.regionForScreenRect({ x: 300, y: 150 }, { x: 304, y: 250 }), null);

    // The whole gesture, through the command the palette offers. What the
    // fractions drew is stored as a window of angles about the view axis:
    // half the viewport across and down is half the view either way, centred.
    assert.equal(item.getPrintRegion(), null);
    assert.equal(item.selectPrintRegion(), true);
    assert.equal(renderer.controls.enabled, false);
    renderer.endRegionSelection(drawn);
    assert.equal(renderer.controls.enabled, true);
    const visible = renderer.visibleExtentAtTarget();
    const stored = item.getPrintRegion();
    const half = Math.tan((renderer.camera.fov * Math.PI) / 360) / renderer.camera.zoom;
    assert.ok(isCloseTo(stored.center[0], 0, 9));
    assert.ok(isCloseTo(stored.center[1], 0, 9));
    assert.ok(isCloseTo(stored.width, 2 * half, 9));
    assert.ok(isCloseTo(stored.height, half, 9));

    const overlay = item.element.querySelector(".graviss-print-region");
    assert.equal(overlay.hidden, false);
    assert.equal(overlay.style.left, "25%");
    assert.equal(overlay.style.width, "50%");

    const covered = renderer.resolvePrintRegion(stored);
    assert.ok(isCloseTo(covered.width, visible.width / 2, 6));
    assert.ok(isCloseTo(covered.height, visible.height / 2, 6));

    // The frame is stable on the user's screen under every camera action:
    // zooming and dollying recompose what stands inside it — the window is
    // the view's, so a closer view plots a smaller piece of the structure —
    // and can never move the frame itself.
    renderer.zoomCamera("in");
    assert.deepEqual(item.getPrintRegion(), stored);
    const zoomed = renderer.resolvePrintRegion(stored);
    assert.ok(zoomed.width < covered.width);
    item.renderer.paintPrintRegion();
    assert.equal(overlay.style.left, "25%");
    assert.equal(overlay.style.width, "50%");

    // A wheel dolly also drags the orbit target sideways, toward whatever is
    // under the pointer. The window rides the view axis, not the target, so
    // even that leaves the frame exactly where it stands.
    renderer.controls.target.x += 2;
    renderer.controls.target.y += 1;
    renderer.controls.update();
    assert.deepEqual(item.getPrintRegion(), stored);
    const fractions = item.printRegionFractions();
    assert.ok(isCloseTo(fractions.x, 0.25, 9));
    assert.ok(isCloseTo(fractions.y, 0.25, 9));
    assert.ok(isCloseTo(fractions.width, 0.5, 9));
    assert.ok(isCloseTo(fractions.height, 0.5, 9));

    // Escaping a selection leaves the region the graphic already had.
    assert.equal(item.selectPrintRegion(), true);
    renderer.endRegionSelection(null);
    assert.deepEqual(item.getPrintRegion(), stored);
  });

  it("discards an interrupted modifier drag without changing the saved print region", async (testContext) => {
    const viewer = await openFrame();
    const viewport = viewer.element.querySelector(".graviss-viewport");
    const overlay = viewer.element.querySelector(".graviss-print-region");
    viewport.style.width = "800px";
    viewport.style.height = "400px";
    viewer.renderer.resize();
    viewer.writePrintRegionFractions({ x: 0.25, y: 0.25, width: 0.5, height: 0.5 });
    const saved = viewer.getPrintRegion();
    assert.notEqual(saved, null);
    const write = testContext.mock.method(viewer, "writePrintRegionFractions");
    const clear = testContext.mock.method(viewer, "clearPrintRegion");
    const bounds = viewport.getBoundingClientRect();
    const send = (type, x) =>
      viewport.dispatchEvent(
        new PointerEvent(type, {
          bubbles: true,
          pointerId: 7,
          ctrlKey: process.platform !== "darwin",
          metaKey: process.platform === "darwin",
          clientX: bounds.left + x,
          clientY: bounds.top + x,
        }),
      );
    for (const reason of ["pointercancel", "blur"]) {
      send("pointerdown", 10);
      send("pointermove", 110);
      assert.equal(overlay.classList.contains("is-dragging"), true);
      if (reason === "blur") window.dispatchEvent(new FocusEvent("blur"));
      else send(reason, 110);
      assert.equal(overlay.classList.contains("is-dragging"), false);
      send("pointerup", 110);
      assert.equal(write.mock.callCount(), 0);
      assert.equal(clear.mock.callCount(), 0);
      assert.deepEqual(viewer.getPrintRegion(), saved);
    }
  });

  it("keeps every frame gesture behind the command modifier", async () => {
    const item = await openFrame();
    const viewport = item.element.querySelector(".graviss-viewport");
    const overlay = item.element.querySelector(".graviss-print-region");
    viewport.style.width = "800px";
    viewport.style.height = "400px";
    item.renderer.resize();

    // Nothing the frame draws can stand between the pointer and the model.
    assert.equal(overlay.children.length, 0);
    assert.equal(getComputedStyle(overlay).pointerEvents, "none");

    // The stored region is metres on the target plane; the gestures work in
    // fractions of the pane, so the assertions read the region back through
    // the same conversion. The camera never moves in this spec, so the
    // fraction arithmetic is exact.
    const fractionsOf = () => item.printRegionFractions();
    const start = { x: 0.25, y: 0.25, width: 0.5, height: 0.5 };
    assert.equal(item.selectPrintRegion(), true);
    item.renderer.endRegionSelection(start);
    const startStored = item.getPrintRegion();
    assert.ok(isCloseTo(fractionsOf().x, 0.25, 6));
    assert.ok(isCloseTo(fractionsOf().width, 0.5, 6));

    const bounds = viewport.getBoundingClientRect();
    const at = (x, y) => ({ clientX: bounds.left + x, clientY: bounds.top + y });
    const modifier = process.platform === "darwin" ? { metaKey: true } : { ctrlKey: true };
    const drag = (from, to, held = modifier) => {
      viewport.dispatchEvent(
        new PointerEvent("pointerdown", { bubbles: true, button: 0, ...held, ...from }),
      );
      window.dispatchEvent(new PointerEvent("pointermove", { bubbles: true, ...held, ...to }));
      window.dispatchEvent(new PointerEvent("pointerup", { bubbles: true, ...held, ...to }));
    };

    // Without the modifier the frame ignores the gesture entirely; the model
    // keeps it.
    drag(at(400, 200), at(480, 240), {});
    assert.deepEqual(item.getPrintRegion(), startStored);

    // Held, a press in the middle moves the frame and keeps its size.
    drag(at(400, 200), at(480, 240));
    const moved = fractionsOf();
    const movedStored = item.getPrintRegion();
    assert.ok(isCloseTo(moved.x, 0.35, 6));
    assert.ok(isCloseTo(moved.y, 0.35, 6));
    assert.ok(isCloseTo(moved.width, 0.5, 6));

    // A press on a corner resizes, leaving the opposite corner where it was.
    const corner = { x: moved.x * 800, y: moved.y * 400 };
    drag(at(corner.x, corner.y), at(corner.x + 40, corner.y + 20));
    const resized = fractionsOf();
    const resizedStored = item.getPrintRegion();
    assert.ok(isCloseTo(resized.x, 0.4, 6));
    assert.ok(isCloseTo(resized.x + resized.width, moved.x + moved.width, 6));
    assert.ok(isCloseTo(resized.y + resized.height, moved.y + moved.height, 6));

    // One gesture is one undo step, not one per pointer event.
    item.undo();
    assert.deepEqual(item.getPrintRegion(), movedStored);
    item.redo();
    assert.deepEqual(item.getPrintRegion(), resizedStored);

    // Held and pressed outside the frame, the gesture draws a new one.
    drag(at(40, 40), at(240, 140));
    const drawn = fractionsOf();
    const drawnStored = item.getPrintRegion();
    assert.ok(isCloseTo(drawn.x, 0.05, 6));
    assert.ok(isCloseTo(drawn.width, 0.25, 6));
    assert.ok(isCloseTo(drawn.height, 0.25, 6));

    // The cursor names the gesture the modifier would start, and follows the
    // modifier itself rather than only the pointer: pressing it without moving
    // has to change the answer.
    const hover = (x, y, held = modifier) =>
      viewport.dispatchEvent(
        new PointerEvent("pointermove", { bubbles: true, ...held, ...at(x, y) }),
      );
    const middle = { x: (drawn.x + drawn.width / 2) * 800, y: (drawn.y + drawn.height / 2) * 400 };
    hover(middle.x, middle.y, {});
    assert.equal(viewport.dataset.regionCursor, undefined);
    hover(middle.x, middle.y);
    assert.equal(viewport.dataset.regionCursor, "move");
    hover(drawn.x * 800, drawn.y * 400);
    assert.equal(viewport.dataset.regionCursor, "nw");
    hover(760, 380);
    assert.equal(viewport.dataset.regionCursor, "create");

    // Releasing the modifier without moving the pointer clears it.
    window.dispatchEvent(
      new KeyboardEvent("keyup", {
        bubbles: true,
        key: process.platform === "darwin" ? "Meta" : "Control",
      }),
    );
    assert.equal(viewport.dataset.regionCursor, undefined);

    // A held press outside the frame that never moves is a click, and a click
    // outside drops the frame.
    drag(at(760, 380), at(760, 380));
    assert.equal(item.getPrintRegion(), null);
    assert.equal(item.selectPrintRegion(), true);
    item.renderer.endRegionSelection(drawn);
    // Selected again from its own read-back fractions, so equal to rounding.
    const redrawn = item.getPrintRegion();
    assert.ok(isCloseTo(redrawn.center[0], drawnStored.center[0], 9));
    assert.ok(isCloseTo(redrawn.center[1], drawnStored.center[1], 9));
    assert.ok(isCloseTo(redrawn.width, drawnStored.width, 9));
    assert.ok(isCloseTo(redrawn.height, drawnStored.height, 9));

    // Holding the modifier is selection mode for as long as it is down, so the
    // frame shows its grips while a gesture is available.
    const modifierKey = process.platform === "darwin" ? "Meta" : "Control";
    assert.equal(item.element.dataset.selectionMode, undefined);
    window.dispatchEvent(
      new KeyboardEvent("keydown", { bubbles: true, key: modifierKey, ...modifier }),
    );
    assert.equal(item.element.dataset.selectionMode, "true");
    assert.equal(item.isInSelectionMode(), false);
    window.dispatchEvent(new KeyboardEvent("keyup", { bubbles: true, key: modifierKey }));
    assert.equal(item.element.dataset.selectionMode, undefined);

    // The wheel belongs to the frame's context in selection mode, so the model
    // does not move out from under a frame being placed.
    const wheelReaches = () => {
      const event = new WheelEvent("wheel", { bubbles: true, cancelable: true, deltaY: 100 });
      viewport.dispatchEvent(event);
      return !event.defaultPrevented;
    };
    assert.equal(wheelReaches(), true);
    item.setSelectionMode(true);
    assert.equal(wheelReaches(), false);
    item.setSelectionMode(false);
    assert.equal(wheelReaches(), true);

    // Selection mode latches the same thing on, so the gestures work with no
    // key held; leaving it hands every pointer back to the model.
    assert.equal(item.isInSelectionMode(), false);
    item.setSelectionMode(true);
    assert.equal(item.element.dataset.selectionMode, "true");
    const inside = () => {
      const region = fractionsOf();
      return { x: (region.x + region.width / 2) * 800, y: (region.y + region.height / 2) * 400 };
    };
    const held = inside();
    drag(at(held.x, held.y), at(held.x + 40, held.y), {});
    assert.ok(isCloseTo(fractionsOf().x, drawn.x + 0.05, 6));

    item.setSelectionMode(false);
    assert.equal(item.element.dataset.selectionMode, undefined);
    const latched = item.getPrintRegion();
    const free = inside();
    drag(at(free.x, free.y), at(free.x + 40, free.y), {});
    assert.deepEqual(item.getPrintRegion(), latched);

    // Right-clicking it, held, drops it; without the modifier it survives.
    const latchedFractions = fractionsOf();
    const centre = {
      x: (latchedFractions.x + latchedFractions.width / 2) * 800,
      y: (latchedFractions.y + latchedFractions.height / 2) * 400,
    };
    viewport.dispatchEvent(
      new MouseEvent("contextmenu", { bubbles: true, cancelable: true, ...at(centre.x, centre.y) }),
    );
    assert.deepEqual(item.getPrintRegion(), latched);
    viewport.dispatchEvent(
      new MouseEvent("contextmenu", {
        bubbles: true,
        cancelable: true,
        ...modifier,
        ...at(centre.x, centre.y),
      }),
    );
    assert.equal(item.getPrintRegion(), null);
    assert.equal(overlay.hidden, true);
  });

  it("exports the region as the very pixels the viewport shows there", async () => {
    const item = await openFrame();
    const renderer = item.renderer;
    renderer.host.style.width = "800px";
    renderer.host.style.height = "500px";
    renderer.resize();
    assert.equal(renderer.camera.isPerspectiveCamera, true);

    // A frame far off in a corner is where a head-on render and the oblique one
    // the viewport shows disagree most under perspective. The export crops the
    // view it is already in, so the two agree exactly.
    const region = renderer.printRegionFromViewportFractions({
      x: 0.02,
      y: 0.02,
      width: 0.34,
      height: 0.34,
    });
    const image = renderer.renderPrintImage(region, { maxEdge: 272 });

    assert.equal(image.width, 272);
    assert.equal(image.height, 170);
    assert.ok(isCloseTo(image.region.width, 0.34 * 800, 6));
    assert.ok(isCloseTo(image.region.height, 0.34 * 500, 6));

    // The camera is not moved to take the crop; an off-axis frustum is what
    // makes it the same view rather than a new one aimed at the frame.
    assert.ok(!renderer.camera.view?.enabled);

    // The same stored metres print the same picture from any pane — which is
    // what a region is for: an unambiguous plot area, for any window and for
    // a batch render that never had one.
    renderer.host.style.width = "320px";
    renderer.host.style.height = "400px";
    renderer.resize();
    const again = renderer.renderPrintImage(region, { maxEdge: 272 });
    assert.equal(again.width, image.width);
    assert.equal(again.height, image.height);
    assert.equal(again.dataUrl, image.dataUrl);
  });

  it("frames the structure itself, with and without a border", async () => {
    const item = await openFrame();
    const renderer = item.renderer;
    renderer.host.style.width = "800px";
    renderer.host.style.height = "500px";
    renderer.resize();
    assert.equal(renderer.camera.isPerspectiveCamera, true);

    // The loose world box is only a probe under perspective; the frame itself
    // follows pixels the model actually paints. Rendering that frame once more
    // leaves the same number of pixels on every side, including left and
    // bottom where an oblique world box otherwise protrudes furthest.
    const cameraBeforeBoundary = renderer.captureCameraState();
    const screenRect = renderer.modelScreenRect();
    const framedRect = renderer.marginedScreenRect(screenRect);
    const sample = renderer.rasterizedModelScreenRect(framedRect);
    const pixelMargins = [
      sample.rect.x * sample.resolution.width,
      (1 - sample.rect.x - sample.rect.width) * sample.resolution.width,
      sample.rect.y * sample.resolution.height,
      (1 - sample.rect.y - sample.rect.height) * sample.resolution.height,
    ];
    assert.ok(Math.min(...pixelMargins) > 0);
    assert.ok(Math.max(...pixelMargins) - Math.min(...pixelMargins) <= 4);
    assert.deepEqual(renderer.captureCameraState(), cameraBeforeBoundary);
    assert.ok(!renderer.camera.view?.enabled);

    const tight = item.autoSelectPrintRegion();
    assert.deepEqual(item.getPrintRegion(), tight);
    assert.ok(tight.width > 0);
    assert.ok(tight.height > 0);

    // The frame is measured from the structure, not from the reference grid,
    // which spreads well beyond it.
    assert.ok(renderer.grid.userData.gravissGridSize > renderer.bounds.radius * 2);
    assert.ok(item.printRegionFractions().width < 1);

    // It is measured from what is drawn rather than from where the nodes are.
    // A rendered section stands off its own centre line, and a support symbol
    // hangs below its node, so a frame taken from the node envelope alone would
    // cut both off.
    const drawn = renderer.visibleModelBounds();
    const nodes = new renderer.THREE.Box3(
      new renderer.THREE.Vector3(...renderer.bounds.min),
      new renderer.THREE.Vector3(...renderer.bounds.max),
    );
    assert.equal(drawn.containsBox(nodes), true);
    assert.ok(drawn.min.z < nodes.min.z);
    assert.ok(drawn.max.x > nodes.max.x);

    // Hiding a kind of element frees the room it was taking.
    item.setVisibility("supports", false);
    assert.ok(renderer.visibleModelBounds().min.z > drawn.min.z);
    item.setVisibility("supports", true);

    // A structure reaching past the viewport is framed whole anyway: the
    // frame reaches past the pane wherever the structure does, because the
    // plot area must not depend on the window it was asked from.
    renderer.zoomCamera("in");
    renderer.zoomCamera("in");
    renderer.zoomCamera("in");
    const raw = renderer.modelScreenRect();
    assert.equal(raw.x < 0 || raw.y < 0 || raw.x + raw.width > 1 || raw.y + raw.height > 1, true);
    const framed = item.autoSelectPrintRegion(0.02);
    assert.deepEqual(item.getPrintRegion(), framed);
    const framedFractions = item.printRegionFractions();
    assert.equal(
      framedFractions.x < 0 ||
        framedFractions.y < 0 ||
        framedFractions.x + framedFractions.width > 1 ||
        framedFractions.y + framedFractions.height > 1,
      true,
    );
    item.clearPrintRegion();
    item.dispatchCommand("graviss:fit-view");
    await conditionPromise(() => renderer.modelScreenRect().width < 1, "the fitted view");

    // With a border it grows by two per cent of its longer side on each side.
    // Measured afresh, because the fit above moved the camera; asserted in
    // fractions of the unmoving camera's view, where the margin rule lives.
    item.autoSelectPrintRegion();
    const refitted = item.printRegionFractions();
    const bordered = item.autoSelectPrintRegion(0.02);
    const borderedFractions = item.printRegionFractions();
    // The margin is one distance, so it is the same number of pixels on every
    // side rather than the same fraction of two axes of different length.
    const viewport = renderer.viewportPixels();
    const margin =
      Math.max(refitted.width * viewport.width, refitted.height * viewport.height) * 0.02;
    assert.ok(
      isCloseTo(borderedFractions.width, refitted.width + (margin * 2) / viewport.width, 6),
    );
    assert.ok(isCloseTo(borderedFractions.x, refitted.x - margin / viewport.width, 6));
    assert.deepEqual(item.getPrintRegion(), bordered);
  });

  it("frames the whole model without moving the camera", async () => {
    const item = await openFrame();
    const renderer = item.renderer;
    renderer.host.style.width = "700px";
    renderer.host.style.height = "440px";
    renderer.resize();
    renderer.moveCamera("left");
    renderer.zoomCamera("in");
    assert.equal(renderer.camera.isPerspectiveCamera, true);

    // Moving the camera to aim at the model would change the perspective, so an
    // image with no region reaches past the edges of the view instead of being
    // taken from somewhere the viewport never was.
    const before = renderer.captureCameraState();
    assert.equal(item.getPrintRegion(), null);
    const image = renderer.renderPrintImage(null, { maxEdge: 400 });

    assert.equal(image.dataUrl.startsWith("data:image/png;base64,"), true);
    assert.deepEqual(renderer.captureCameraState(), before);
    assert.ok(!renderer.camera.view?.enabled);
  });

  it("renders a print at the region's shape and leaves the viewport as it was", async () => {
    const item = await openFrame();
    const renderer = item.renderer;
    renderer.host.style.width = "640px";
    renderer.host.style.height = "480px";
    renderer.resize();
    const before = renderer.captureCameraState();
    const beforeSize = renderer.canvasRenderer.getSize(new renderer.THREE.Vector2());

    const image = renderer.renderPrintImage(
      renderer.printRegionFromViewportFractions({ x: 0, y: 0.25, width: 1, height: 0.5 }),
      {
        maxEdge: 800,
      },
    );

    assert.equal(image.dataUrl.startsWith("data:image/png;base64,"), true);
    // The raster keeps the shape of what the region covers.
    assert.ok(isCloseTo(image.width / image.height, image.region.width / image.region.height, 3));

    // Printing from the viewport must not disturb it.
    assert.deepEqual(renderer.captureCameraState(), before);
    assert.deepEqual(renderer.canvasRenderer.getSize(new renderer.THREE.Vector2()), beforeSize);
  });
});

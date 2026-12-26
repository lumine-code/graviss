const { describe, it } = require("node:test");
const { FRAME_MODEL } = require("../support/test-model");
const {
  useViewer,
  waitForScene,
  openFrame,
  mountModel,
  createFixtureViewer,
} = require("../support/viewer-fixture");
const assert = require("node:assert/strict");
const isCloseTo = require("../support/is-close-to");

describe("Graviss camera navigation", () => {
  const fixture = useViewer({ models: true });

  it("updates the screen axes only while the world axes are out of view", async (testContext) => {
    const item = await openFrame();
    const renderer = item.renderer;
    const gizmo = renderer.orientationGizmo;
    testContext.mock.method(renderer, "isViewportDrawable", () => true);
    const update = testContext.mock.method(gizmo, "update");
    renderer.paintFrame();
    assert.equal(gizmo.element.hidden, true);
    assert.equal(update.mock.callCount(), 0);

    renderer.axes.position.set(1e8, 1e8, 1e8);
    renderer.paintFrame();
    assert.equal(gizmo.element.hidden, false);
    assert.equal(update.mock.callCount(), 1);
    assert.match(gizmo.element.dataset.cameraOrientation, /.+/);

    renderer.setVisibility("axes", false);
    renderer.paintFrame();
    assert.equal(gizmo.element.hidden, true);
    assert.equal(update.mock.callCount(), 1);
  });

  it("turns the model about the element under the pointer", async (testContext) => {
    const item = await openFrame();
    const renderer = item.renderer;
    const viewport = item.element.querySelector(".graviss-viewport");
    const marker = item.element.querySelector(".graviss-orbit-pivot");
    viewport.style.width = "800px";
    viewport.style.height = "400px";
    renderer.resize();

    const canvas = renderer.canvasRenderer.domElement;
    // A dispatched pointer is not an active one, so the capture the controls
    // take on it would throw. Nothing else in the gesture depends on it.
    canvas.setPointerCapture = () => {};
    canvas.releasePointerCapture = () => {};

    const bounds = canvas.getBoundingClientRect();
    const send = (type, point, held = {}) =>
      canvas.dispatchEvent(
        new PointerEvent(type, {
          bubbles: true,
          button: 0,
          buttons: 1,
          pointerId: 1,
          clientX: bounds.left + point.x,
          clientY: bounds.top + point.y,
          ...held,
        }),
      );
    const screenOf = (world) => {
      renderer.camera.updateMatrixWorld(true);
      return renderer.projectToScreen(world.toArray());
    };

    // Press over a node, so the ray has something to pin to.
    const node = renderer.geometry.nodes[0];
    const over = renderer.projectToScreen([node.x, node.y, node.z]);
    const positionBefore = renderer.camera.position.clone();
    const targetBefore = renderer.controls.target.clone();
    const quaternionBefore = renderer.camera.quaternion.clone();
    const distanceBefore = positionBefore.distanceTo(targetBefore);
    const updateCamera = testContext.mock.method(item, "updateCamera");
    const cameraBefore = item.serialize().viewDocument.data.graphics[0].camera;
    const paintPivot = testContext.mock.method(renderer, "paintOrbitPivot");

    // Pressing pins the pivot and moves nothing at all.
    send("pointerdown", over);
    assert.notEqual(renderer.orbitPivot, null);
    assert.equal(renderer.camera.position.equals(positionBefore), true);
    assert.equal(renderer.controls.target.equals(targetBefore), true);
    assert.equal(renderer.camera.quaternion.equals(quaternionBefore), true);
    assert.equal(marker.hidden, true);

    const pivot = renderer.orbitPivot.point.clone();
    const pinned = screenOf(pivot);

    send("pointermove", { x: over.x + 60, y: over.y + 25 });
    assert.equal(marker.hidden, false);
    assert.ok(isCloseTo(Number.parseFloat(marker.style.left), pinned.x, 2));
    assert.ok(isCloseTo(Number.parseFloat(marker.style.top), pinned.y, 2));
    send("pointermove", { x: over.x + 120, y: over.y + 50 });
    assert.equal(paintPivot.mock.callCount(), 1);
    // A pinned point stays at the same pixel throughout the drag. Repainting
    // it on every input event invalidates layout before the controls read it.
    // Resizing still paints the marker against the new viewport dimensions.
    renderer.resize();
    assert.equal(paintPivot.mock.callCount(), 2);
    assert.ok(isCloseTo(Number.parseFloat(marker.style.left), screenOf(pivot).x, 2));
    assert.ok(isCloseTo(Number.parseFloat(marker.style.top), screenOf(pivot).y, 2));
    send("pointerup", { x: over.x + 120, y: over.y + 50 });
    assert.equal(marker.hidden, true);
    assert.equal(renderer.orbitPivot, null);

    // The contract: the point that was under the pointer is still under it.
    const settled = screenOf(pivot);
    assert.ok(Math.hypot(settled.x - pinned.x, settled.y - pinned.y) < 0.01);

    // It was a rotation and not a pan, and turning about the pointer is what
    // carries the target along with it.
    assert.ok(renderer.camera.quaternion.angleTo(quaternionBefore) > 0.1);
    assert.ok(
      isCloseTo(renderer.camera.position.distanceTo(renderer.controls.target), distanceBefore, 6),
    );
    assert.ok(renderer.controls.target.distanceTo(targetBefore) > 1e-6);

    // One drag is one undo step, not one per pointer event.
    assert.equal(updateCamera.mock.callCount(), 1);
    assert.deepEqual(
      item.serialize().viewDocument.data.graphics[0].camera,
      renderer.captureCameraState(),
    );
    item.undo();
    assert.deepEqual(item.serialize().viewDocument.data.graphics[0].camera, cameraBefore);
  });

  it("zooms along the ray under the pointer", async () => {
    const item = await openFrame();
    const renderer = item.renderer;
    const viewport = item.element.querySelector(".graviss-viewport");
    viewport.style.width = "800px";
    viewport.style.height = "400px";
    renderer.resize();

    const canvas = renderer.canvasRenderer.domElement;
    const bounds = canvas.getBoundingClientRect();
    const spin = (point, deltaY) =>
      canvas.dispatchEvent(
        new WheelEvent("wheel", {
          bubbles: true,
          cancelable: true,
          deltaY,
          clientX: bounds.left + point.x,
          clientY: bounds.top + point.y,
        }),
      );
    // The camera eases onto the depth a notch asks for, so a spec that measures
    // where it ended up has to let it get there.
    const wheel = async (point, deltaY) => {
      spin(point, deltaY);
      await conditionPromise(() => renderer.zoomFlight == null, "the zoom to settle");
    };
    const screenOf = (world) => {
      renderer.camera.updateMatrixWorld(true);
      return renderer.projectToScreen(world);
    };

    // Well away from the middle, which is where anchoring at the pointer and
    // anchoring at the viewport disagree most. A pointer event carries whole
    // pixels, so the anchor is read back from the exact pixel the wheel will
    // name rather than from the node, whose own projection falls between two.
    const node = renderer.geometry.nodes[0];
    const projected = screenOf([node.x, node.y, node.z]);
    const under = { x: Math.round(projected.x), y: Math.round(projected.y) };
    const hit = renderer.intersectionAt({
      clientX: bounds.left + under.x,
      clientY: bounds.top + under.y,
    });
    assert.notEqual(hit, null);
    const world = hit.point.toArray();
    const anchored = screenOf(world);
    const distanceBefore = renderer.camera.position.distanceTo(renderer.controls.target);
    const positionBefore = renderer.camera.position.clone();
    const depth = new renderer.THREE.Vector3(0, 0, -1)
      .applyQuaternion(renderer.camera.quaternion)
      .dot(hit.point.clone().sub(renderer.camera.position));

    // A notch does not arrive on the frame it is turned: the camera eases onto
    // the depth it asked for.
    spin(under, -240);
    assert.notEqual(renderer.zoomFlight, null);
    assert.ok(renderer.camera.position.distanceTo(renderer.controls.target) > depth * 0.64);
    await conditionPromise(() => renderer.zoomFlight == null, "the zoom to settle");

    assert.ok(renderer.camera.position.distanceTo(renderer.controls.target) < distanceBefore);
    // The step is a fraction of the gap to the surface, not of the gap to the
    // camera target: two notches close it to 0.8 squared of what it was.
    assert.ok(
      isCloseTo(renderer.camera.position.distanceTo(renderer.controls.target), depth * 0.64, 6),
    );

    // The contract: whatever the wheel was over has not moved under it.
    const held = screenOf(world);
    assert.ok(Math.hypot(held.x - anchored.x, held.y - anchored.y) < 0.01);

    // And back out again, still anchored, and back where it started. The
    // target does not come back to where it was, because it no longer marks
    // the middle of the model — it marks what the pointer is over.
    await wheel(under, 240);
    const returned = screenOf(world);
    assert.ok(Math.hypot(returned.x - anchored.x, returned.y - anchored.y) < 0.01);
    assert.ok(renderer.camera.position.distanceTo(positionBefore) < 1e-9);
    assert.ok(isCloseTo(renderer.camera.position.distanceTo(renderer.controls.target), depth, 6));

    // A wheel carrying the command modifier belongs to the frame, not the
    // camera. A trackpad pinch arrives as exactly that with no key ever
    // pressed, so what decides it is the event and not the tracked key state.
    const settled = renderer.captureCameraState();
    const pinch = new WheelEvent("wheel", {
      bubbles: true,
      cancelable: true,
      deltaY: -240,
      ctrlKey: true,
      clientX: bounds.left + under.x,
      clientY: bounds.top + under.y,
    });
    canvas.dispatchEvent(pinch);
    assert.equal(pinch.defaultPrevented, true);
    assert.equal(renderer.zoomFlight, null);
    assert.deepEqual(renderer.captureCameraState(), settled);

    // Without the easing a notch lands on the frame it is turned.
    lumine.config.set("graviss.smoothZoom", false);
    const stepped = renderer.camera.position.distanceTo(renderer.controls.target);
    spin(under, -120);
    assert.equal(renderer.zoomFlight, null);
    assert.ok(
      isCloseTo(renderer.camera.position.distanceTo(renderer.controls.target), stepped * 0.8, 6),
    );
    lumine.config.set("graviss.smoothZoom", true);
    await wheel(under, 120);

    // Turned off, the wheel pulls toward the middle and the point drifts.
    lumine.config.set("graviss.zoomTowardPointer", false);
    assert.equal(renderer.controls.zoomToCursor, false);
    const centred = screenOf(world);
    await wheel(under, -240);
    const drifted = screenOf(world);
    assert.ok(Math.hypot(drifted.x - centred.x, drifted.y - centred.y) > 1);

    // An anchor is measured against the canvas, so a canvas with nothing to
    // measure has to leave the zoom unanchored rather than aim it at infinity.
    lumine.config.set("graviss.zoomTowardPointer", true);
    viewport.style.height = "0px";
    spin(under, -240);
    assert.equal(renderer.captureCameraState().position.every(Number.isFinite), true);
    assert.equal(renderer.captureCameraState().target.every(Number.isFinite), true);
  });

  it("eases an orthographic notch onto its framing, holding the point under the wheel", async () => {
    const item = await openFrame();
    const renderer = item.renderer;
    const viewport = item.element.querySelector(".graviss-viewport");
    viewport.style.width = "800px";
    viewport.style.height = "400px";
    renderer.resize();
    renderer.setProjection("orthographic");

    const canvas = renderer.canvasRenderer.domElement;
    const bounds = canvas.getBoundingClientRect();
    const under = { x: bounds.width * 0.28, y: bounds.height * 0.34 };
    const spin = (deltaY) =>
      canvas.dispatchEvent(
        new WheelEvent("wheel", {
          bubbles: true,
          cancelable: true,
          deltaY,
          clientX: bounds.left + under.x,
          clientY: bounds.top + under.y,
        }),
      );
    const wheel = async (deltaY) => {
      spin(deltaY);
      await conditionPromise(() => renderer.zoomFlight == null, "the zoom to settle");
    };
    const framing = () => renderer.orthographicVisibleHeight();

    // An orthographic camera has no gap to close, so a notch narrows the
    // framing it draws through — and it eases onto it over several frames
    // exactly as the perspective camera eases onto a depth.
    const before = framing();
    spin(-120);
    assert.notEqual(renderer.zoomFlight, null);
    assert.ok(framing() > before * (1 - 0.2) * 1.05);
    await conditionPromise(() => renderer.zoomFlight == null, "the zoom to settle");
    assert.ok(isCloseTo(framing(), before * (1 - 0.2), 6));

    // Whatever the wheel is over stays where it is, which for a parallel
    // projection means the camera slides across its own image plane.
    const world = renderer
      .unprojectPointer({
        x: (under.x / bounds.width) * 2 - 1,
        y: -(under.y / bounds.height) * 2 + 1,
      })
      .toArray();
    const screenOf = (point) => renderer.projectToScreen(point);
    const held = screenOf(world);
    await wheel(-240);
    const still = screenOf(world);
    assert.ok(isCloseTo(still.x, held.x, 0));
    assert.ok(isCloseTo(still.y, held.y, 0));

    // Turned off, the notch still eases; it simply stops being aimed.
    lumine.config.set("graviss.zoomTowardPointer", false);
    const centred = screenOf(world);
    await wheel(-240);
    assert.ok(framing() < before);
    assert.ok(Math.hypot(screenOf(world).x - centred.x, screenOf(world).y - centred.y) > 1);
    lumine.config.set("graviss.zoomTowardPointer", true);

    // Without the easing a notch lands on the frame it is turned.
    lumine.config.set("graviss.smoothZoom", false);
    const stepped = framing();
    spin(-120);
    assert.equal(renderer.zoomFlight, null);
    assert.ok(isCloseTo(framing(), stepped * (1 - 0.2), 6));
    lumine.config.set("graviss.smoothZoom", true);

    // However long the wheel is turned the framing stays a framing: something
    // narrower than the model's own coordinates draws nothing.
    for (let index = 0; index < 60; index += 1) spin(-360);
    await conditionPromise(() => renderer.zoomFlight == null, "the zoom to settle");
    assert.ok(framing() > 0);
    assert.ok(isCloseTo(framing(), renderer.bounds.radius * 1e-4, 9));
    assert.ok(renderer.captureCameraState().frustumHeight > 0);
    for (let index = 0; index < 90; index += 1) spin(360);
    await conditionPromise(() => renderer.zoomFlight == null, "the zoom to settle");
    assert.ok(isCloseTo(framing(), renderer.bounds.radius * 1e4, 3));

    // The eased value is a depth in one projection and a framing in the other,
    // so switching projections lands whatever was in flight rather than
    // carrying it across.
    spin(-360);
    assert.notEqual(renderer.zoomFlight, null);
    renderer.setProjection("perspective");
    assert.equal(renderer.zoomFlight, null);
    assert.equal(renderer.captureCameraState().position.every(Number.isFinite), true);
  });

  it("reveals and crops on resize instead of rescaling the framed view", async () => {
    const item = await openFrame();
    const renderer = item.renderer;
    const viewport = item.element.querySelector(".graviss-viewport");
    viewport.style.width = "800px";
    viewport.style.height = "400px";
    renderer.resize();

    // A structure someone framed must stay exactly where it is on screen when
    // the pane changes height: more of the world appears above and below it,
    // rather than the same picture squeezed to the new height.
    const node = renderer.geometry.nodes[0];
    const centreOffset = () => {
      const seen = renderer.projectToScreen([node.x, node.y, node.z]);
      return {
        x: seen.x - renderer.host.clientWidth / 2,
        y: seen.y - renderer.host.clientHeight / 2,
      };
    };
    const before = centreOffset();
    const fovBefore = renderer.perspectiveCamera.fov;
    viewport.style.height = "800px";
    renderer.resize();
    const after = centreOffset();
    assert.ok(isCloseTo(after.x, before.x, 3));
    assert.ok(isCloseTo(after.y, before.y, 3));
    // The vertical angle follows the height, which is what holds the world a
    // pixel covers.
    assert.ok(
      isCloseTo(
        Math.tan((renderer.perspectiveCamera.fov * Math.PI) / 360),
        Math.tan((fovBefore * Math.PI) / 360) * 2,
        6,
      ),
    );

    // The orthographic projection holds its scale the same way.
    renderer.setProjection("orthographic");
    const orthoBefore = centreOffset();
    const heightBefore = renderer.orthographicHeight;
    viewport.style.height = "400px";
    renderer.resize();
    assert.ok(isCloseTo(renderer.orthographicHeight, heightBefore / 2, 9));
    const orthoAfter = centreOffset();
    assert.ok(isCloseTo(orthoAfter.x, orthoBefore.x, 3));
    assert.ok(isCloseTo(orthoAfter.y, orthoBefore.y, 3));
  });

  it("fits a long model by its projection instead of its circumscribed sphere", async () => {
    const model = {
      id: "long-fit",
      title: "Long fit",
      format: "Spec fixture",
      createGeometry: () => ({
        nodes: [
          { id: 1, x: -50, y: 0, z: 0 },
          { id: 2, x: 50, y: 0, z: 0 },
        ],
        elements: [{ id: 1, kind: "beam", nodeIds: [1, 2], sectionId: 1 }],
        sections: [{ id: 1, shape: { kind: "rectangle", width: 0.4, height: 0.4 } }],
        supports: [],
      }),
    };
    const viewer = mountModel(fixture.mainModule, model);
    try {
      const renderer = await waitForScene(viewer);
      renderer.host.style.width = "1000px";
      renderer.host.style.height = "500px";
      renderer.resize();

      const assertTight = () => {
        const rect = renderer.modelScreenRect();
        assert.ok(rect.width > 0.86);
        assert.ok(rect.width < 0.94);
        assert.ok(isCloseTo(rect.x + rect.width / 2, 0.5, 2));
      };
      renderer.setStandardView("front");
      assertTight();
      renderer.setProjection("orthographic");
      renderer.setStandardView("front");
      assertTight();
    } finally {
      viewer.destroy();
    }
  });

  it("keeps a floor under the camera however long the wheel is turned", async (testContext) => {
    const item = await openFrame();
    const renderer = item.renderer;
    const viewport = item.element.querySelector(".graviss-viewport");
    viewport.style.width = "800px";
    viewport.style.height = "400px";
    renderer.resize();
    const canvas = renderer.canvasRenderer.domElement;
    // A dispatched pointer is not an active one, so the capture the controls
    // take on it would throw. Nothing here depends on it.
    canvas.setPointerCapture = () => {};
    canvas.releasePointerCapture = () => {};
    const bounds = canvas.getBoundingClientRect();
    const node = renderer.geometry.nodes[0];
    const seen = renderer.projectToScreen([node.x, node.y, node.z]);
    const wheel = (deltaY) =>
      canvas.dispatchEvent(
        new WheelEvent("wheel", {
          bubbles: true,
          cancelable: true,
          deltaY,
          clientX: bounds.left + Math.round(seen.x),
          clientY: bounds.top + Math.round(seen.y),
        }),
      );
    const distance = () => renderer.camera.position.distanceTo(renderer.controls.target);
    const floor = renderer.controls.minDistance;

    const aimedAt = () =>
      renderer.intersectionAt({
        clientX: bounds.left + Math.round(seen.x),
        clientY: bounds.top + Math.round(seen.y),
      });
    assert.notEqual(aimedAt(), null);

    // Zoom scales the distance rather than subtracting from it, so a few dozen
    // clicks are enough to decay it by six orders of magnitude. Turned this
    // fast they compound onto one another rather than each starting again from
    // wherever the easing has got to.
    const zoomRaycast = testContext.mock.method(renderer, "zoomIntersectionAt");
    for (let step = 0; step < 300; step += 1) wheel(-120);
    assert.equal(zoomRaycast.mock.callCount(), 1);
    await conditionPromise(() => renderer.zoomFlight == null, "the zoom to settle");
    assert.ok(distance() >= floor - 1e-9);

    // And the camera is still on this side of what it was aimed at. Scaling the
    // step by the camera target instead walked it the target's whole distance
    // along the ray, straight through anything nearer than the target.
    const surface = aimedAt();
    assert.notEqual(surface, null);
    assert.ok(surface.distance >= floor - 1e-9);
    // The point of the floor: never inside the near plane. The depth range
    // follows the camera, so at the closest the wheel can rest the plane has
    // come back down below the surface being approached.
    assert.ok(distance() > renderer.camera.near);

    // Everything still moves down there, in the world and not just on paper.
    const beforePan = renderer.camera.position.clone();
    renderer.controls.pan(80, 0);
    renderer.controls.update();
    assert.ok(renderer.camera.position.distanceTo(beforePan) > floor * 0.1);
    const beforeOut = distance();
    wheel(240);
    await conditionPromise(() => renderer.zoomFlight == null, "the zoom to settle");
    assert.ok(distance() > beforeOut);

    // A drag takes the camera over from a zoom still settling, rather than
    // orbiting against a view that has not come to rest.
    wheel(-120);
    assert.notEqual(renderer.zoomFlight, null);
    canvas.dispatchEvent(
      new PointerEvent("pointerdown", { bubbles: true, button: 0, buttons: 1, pointerId: 1 }),
    );
    assert.equal(renderer.zoomFlight, null);
    canvas.dispatchEvent(new PointerEvent("pointerup", { bubbles: true, button: 0, pointerId: 1 }));

    // A camera that collapsed before there was a floor is pulled back out by
    // the restore, so an already-saved document is not stuck for good.
    renderer.applyCameraState({
      projection: "perspective",
      position: [4.0000001, 5, 3.5],
      target: [4, 5, 3.5],
      up: [0, 0, 1],
      fieldOfView: 42,
    });
    assert.ok(distance() >= renderer.controls.minDistance - 1e-9);
  });

  it("pins the pivot only where a gesture asks for one", async () => {
    const item = await openFrame();
    const renderer = item.renderer;
    const viewport = item.element.querySelector(".graviss-viewport");
    const marker = item.element.querySelector(".graviss-orbit-pivot");
    viewport.style.width = "800px";
    viewport.style.height = "400px";
    renderer.resize();

    const canvas = renderer.canvasRenderer.domElement;
    canvas.setPointerCapture = () => {};
    canvas.releasePointerCapture = () => {};

    const bounds = canvas.getBoundingClientRect();
    const at = (point, held = {}) => ({
      bubbles: true,
      button: 0,
      buttons: 1,
      pointerId: 1,
      clientX: bounds.left + point.x,
      clientY: bounds.top + point.y,
      ...held,
    });
    const send = (type, point, held) =>
      canvas.dispatchEvent(new PointerEvent(type, at(point, held)));
    const node = renderer.geometry.nodes[0];
    const over = renderer.projectToScreen([node.x, node.y, node.z]);

    // A press that never moved is a click: it marks nothing and turns nothing.
    const restingPosition = renderer.camera.position.clone();
    send("pointerdown", over);
    send("pointerup", over);
    assert.equal(marker.hidden, true);
    assert.equal(renderer.camera.position.equals(restingPosition), true);

    // Pressed where the model is not, there is nothing to pin to and the orbit
    // is the one it always was.
    const empty = [
      { x: 6, y: 6 },
      { x: 794, y: 6 },
      { x: 6, y: 394 },
      { x: 794, y: 394 },
    ].find((point) => !renderer.intersectionAt(at(point)));
    assert.notEqual(empty, undefined);
    send("pointerdown", empty);
    assert.equal(renderer.orbitPivot, null);
    const emptyTarget = renderer.controls.target.clone();
    send("pointermove", { x: empty.x + 80, y: empty.y + 40 });
    assert.equal(marker.hidden, true);
    send("pointerup", { x: empty.x + 80, y: empty.y + 40 });
    assert.ok(renderer.controls.target.distanceTo(emptyTarget) < 1e-8);

    // Held shift the controls pan, and a pan has no pivot: the offset survives.
    const panOffset = renderer.camera.position.clone().sub(renderer.controls.target);
    send("pointerdown", over, { shiftKey: true });
    assert.equal(renderer.orbitPivot, null);
    send("pointermove", { x: over.x + 70, y: over.y }, { shiftKey: true });
    send("pointerup", { x: over.x + 70, y: over.y }, { shiftKey: true });
    assert.ok(
      renderer.camera.position.clone().sub(renderer.controls.target).distanceTo(panOffset) < 1e-8,
    );

    // Turned off, the drag is the classic orbit about the target.
    lumine.config.set("graviss.orbitAroundPointer", false);
    const classicTarget = renderer.controls.target.clone();
    const classicPosition = renderer.camera.position.clone();
    send("pointerdown", over);
    assert.equal(renderer.orbitPivot, null);
    send("pointermove", { x: over.x + 90, y: over.y + 30 });
    send("pointerup", { x: over.x + 90, y: over.y + 30 });
    assert.ok(renderer.controls.target.distanceTo(classicTarget) < 1e-8);
    assert.ok(renderer.camera.position.distanceTo(classicPosition) > 0.1);

    // The mark can be dropped without dropping the pivot with it.
    lumine.config.set("graviss.orbitAroundPointer", true);
    lumine.config.set("graviss.showOrbitPivot", false);
    const marked = renderer.projectToScreen([node.x, node.y, node.z]);
    send("pointerdown", marked);
    send("pointermove", { x: marked.x + 40, y: marked.y + 20 });
    assert.equal(renderer.orbitPivot.rotating, true);
    assert.equal(marker.hidden, true);
    send("pointerup", { x: marked.x + 40, y: marked.y + 20 });
  });

  it("repaints the canvas in the same task as a resize", async (testContext) => {
    const item = createFixtureViewer(fixture.mainModule, FRAME_MODEL);
    globalThis.attachToDOM(item.element);
    try {
      await waitForScene(item);
      const renderer = item.renderer;
      await conditionPromise(
        () => renderer.isViewportDrawable(),
        "the viewport to be visibly drawable before resizing",
      );

      // Resizing the drawing buffer clears it on the spot, and the observer
      // fires before paint: a repaint deferred to the next animation frame
      // would let the compositor show the empty canvas first, flashing the
      // pane's bare background on every step of a resize drag.
      const rendered = testContext.mock.method(renderer.canvasRenderer, "render");
      renderer.host.style.width = "612px";
      renderer.host.style.height = "364px";
      renderer.resize();
      assert.ok(rendered.mock.callCount() > 0);
    } finally {
      item.destroy();
    }
  });
});

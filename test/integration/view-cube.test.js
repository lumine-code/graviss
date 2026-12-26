const { describe, before, beforeEach, afterEach, it } = require("node:test");
const assert = require("node:assert/strict");
const { ViewCube } = require("../../lib/view-cube");
const { loadThreeRuntime } = require("../../lib/three-runtime");

describe("Graviss view cube rendering", () => {
  let THREE;
  let canvas;
  let cube;

  before(async () => {
    ({ THREE } = await loadThreeRuntime());
  });

  beforeEach(() => {
    canvas = document.createElement("canvas");
    Object.assign(canvas.style, { width: "120px", height: "120px" });
    globalThis.attachToDOM(canvas);
    cube = new ViewCube(THREE, canvas);
  });

  afterEach(() => {
    cube?.destroy();
    canvas?.remove();
  });

  function pointerFor(viewId) {
    const region = cube.displayTargets
      .get(viewId)
      .displayObjects.find((object) => object.parent.name === "top-face");
    const point = region.getWorldPosition(new THREE.Vector3()).project(cube.camera);
    const bounds = canvas.getBoundingClientRect();
    return {
      clientX: bounds.left + ((point.x + 1) / 2) * bounds.width,
      clientY: bounds.top + ((1 - point.y) / 2) * bounds.height,
    };
  }

  it("keeps invisible faces, edges, and corners pickable without drawing their highlights", () => {
    assert.equal(
      cube.pickTargets.every((object) => !object.visible),
      true,
    );
    assert.equal(cube.renderer.info.render.calls, 13);
    for (const [viewId, part] of [
      ["top", "face"],
      ["top-front", "edge"],
      ["top-front-right", "corner"],
    ]) {
      const pointer = pointerFor(viewId);
      assert.equal(cube.pick(pointer)?.viewId, viewId);
      cube.handlePointerMove(pointer);
      assert.equal(cube.hoveredView, viewId);
      assert.equal(canvas.dataset.hoverPart, part);
      assert.equal(
        cube.displayTargets.get(viewId).displayObjects.every((object) => object.visible),
        true,
      );
      cube.handlePointerLeave();
      assert.equal(
        cube.pickTargets.every((object) => !object.visible),
        true,
      );
      assert.equal(cube.renderer.info.render.calls, 13);
    }
  });

  it("preserves selected highlights when rotating and clears a hover only once", (t) => {
    cube.setSelection("front");
    const paintTargets = t.mock.method(cube, "paintTargets");
    const camera = new THREE.PerspectiveCamera();
    camera.position.set(10, -8, 6);
    camera.lookAt(0, 0, 0);
    cube.update(camera.quaternion);
    assert.equal(paintTargets.mock.callCount(), 0);
    assert.equal(
      cube.displayTargets.get("front").displayObjects.every((object) => object.visible),
      true,
    );
    cube.update(new THREE.Quaternion());
    cube.handlePointerMove(pointerFor("top"));
    paintTargets.mock.resetCalls();
    camera.position.set(10, -7, 6);
    camera.lookAt(0, 0, 0);
    cube.update(camera.quaternion);
    assert.equal(paintTargets.mock.callCount(), 1);
    assert.equal(cube.hoveredView, null);
    assert.equal(
      cube.displayTargets.get("top").displayObjects.every((object) => !object.visible),
      true,
    );
    assert.equal(
      cube.displayTargets.get("front").displayObjects.every((object) => object.visible),
      true,
    );
    camera.position.set(10, -6, 6);
    camera.lookAt(0, 0, 0);
    cube.update(camera.quaternion);
    assert.equal(paintTargets.mock.callCount(), 1);
  });
});

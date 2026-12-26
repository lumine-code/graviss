const { describe, it } = require("node:test");
const { appearanceDefinition } = require("../../lib/appearance");
const { FRAME_MODEL, SHELL_MODEL, TestSession } = require("../support/test-model");
const { useViewer, waitForScene, openFrame } = require("../support/viewer-fixture");
const assert = require("node:assert/strict");
const isCloseTo = require("../support/is-close-to");

describe("Graviss initial framing and appearance", () => {
  const fixture = useViewer({ models: true });

  it("opens a planar model on its own plane, with its grid behind it", async () => {
    // The shell fixture is a slab in the model's x-y plane, and a model that
    // lies in a plane has nothing to see from anywhere but face on.
    const item = fixture.mainModule.createViewer(new TestSession(SHELL_MODEL), {
      title: SHELL_MODEL.title,
    });
    globalThis.attachToDOM(item.element);
    try {
      await waitForScene(item);
      const renderer = item.renderer;
      assert.deepEqual(renderer.bounds.planeNormal, [0, 0, 1]);
      assert.equal(renderer.planeView().viewId, "top");

      // Looked at along the plane's normal rather than from the isometric
      // corner a model with three dimensions opens at.
      const offset = renderer.camera.position.clone().sub(renderer.controls.target).normalize();
      assert.ok(isCloseTo(Math.abs(offset.z), 1, 6));

      // The grid lies in the model's plane instead of the horizontal one — for
      // a slab those are the same plane — and stands off it far enough not to
      // rule lines across what is meshed there.
      const gridNormal = new renderer.THREE.Vector3(0, 1, 0).applyQuaternion(
        renderer.grid.quaternion,
      );
      assert.ok(isCloseTo(Math.abs(gridNormal.z), 1, 6));
      assert.ok(
        isCloseTo(
          renderer.grid.position.z,
          -Math.sign(gridNormal.z) * renderer.bounds.radius * 0.02,
          6,
        ),
      );
    } finally {
      item.destroy();
    }
  });

  it("opens a model with three dimensions at the isometric corner", async () => {
    const item = fixture.mainModule.createViewer(new TestSession(FRAME_MODEL), {
      title: FRAME_MODEL.title,
    });
    globalThis.attachToDOM(item.element);
    try {
      await waitForScene(item);
      const renderer = item.renderer;
      assert.equal(renderer.bounds.planeNormal, null);
      assert.equal(renderer.planeView(), null);
      // Every component of the offset is doing something, which is what makes
      // it a corner rather than a face.
      const offset = renderer.camera.position.clone().sub(renderer.controls.target).normalize();
      for (const component of offset.toArray()) assert.ok(Math.abs(component) > 0.2);
      // And its grid is the ground at the world origin, as it always was.
      assert.ok(isCloseTo(renderer.grid.position.z, 0, 6));
    } finally {
      item.destroy();
    }
  });

  it("grades the background lighter towards the top by default", async () => {
    const item = await openFrame();
    const renderer = item.renderer;
    const button = item.element.querySelector('[data-action="toggle-gradient"]');

    // Lit until somebody asks otherwise: omitting the field means the world
    // gradient, and the button offers the flat alternative.
    assert.equal(renderer.isBackgroundGradient(), true);
    assert.equal(renderer.scene.background.isColor, true);
    assert.equal(button.getAttribute("aria-pressed"), "true");
    assert.equal(button.classList.contains("selected"), true);
    const sky = renderer.sky;
    assert.notEqual(sky, null);

    // The grade belongs to the world, not to the screen: it is measured along
    // the model's own up axis, so the bright side stays where the ceiling is
    // however the camera is turned.
    const position = sky.geometry.getAttribute("position");
    const colors = sky.geometry.getAttribute("color");
    const direction = new renderer.THREE.Vector3();
    let zenith = null;
    let nadir = null;
    let horizon = null;
    for (let index = 0; index < position.count; index += 1) {
      direction.fromBufferAttribute(position, index).normalize();
      const height = direction.dot(renderer.worldUp);
      const warmth = colors.getX(index) - colors.getZ(index);
      const value = { r: colors.getX(index), b: colors.getZ(index), warmth };
      if (zenith === null || height > zenith.height) zenith = { height, ...value };
      if (nadir === null || height < nadir.height) nadir = { height, ...value };
      if (horizon === null || Math.abs(height) < Math.abs(horizon.height)) {
        horizon = { height, ...value };
      }
    }

    // Cool above the horizon and warm below it, meeting at the colour the
    // appearance chose — one grade each way rather than one across the whole,
    // so the horizon is the scheme and neither half is a second one. Hue is
    // what carries it: a viewport that can be turned under its model needs a
    // stronger signal than which end is brighter.
    const flat = new renderer.THREE.Color(
      appearanceDefinition(renderer.activeAppearance).background,
    );
    assert.ok(isCloseTo(horizon.height, 0, 6));
    assert.ok(isCloseTo(horizon.r, flat.r, 5));
    assert.ok(isCloseTo(horizon.b, flat.b, 5));
    assert.ok(zenith.warmth < flat.r - flat.b);
    assert.ok(nadir.warmth > flat.r - flat.b);

    // It follows the camera, so it is a sky and not something the camera can
    // leave behind or fly through.
    renderer.moveCamera("left");
    renderer.placeSky();
    assert.ok(isCloseTo(sky.position.distanceTo(renderer.camera.position), 0, 9));
    assert.ok(sky.scale.x > renderer.camera.near);

    // It belongs to the graphic, and it is taken out of the scene when the
    // background goes back to flat rather than left in it unseen.
    button.click();
    assert.equal(item.viewDocument.getData().graphics[0].backgroundGradient, false);
    assert.equal(renderer.isBackgroundGradient(), false);
    assert.equal(button.getAttribute("aria-pressed"), "false");
    assert.equal(renderer.sky, null);
    assert.equal(renderer.scene.children.includes(sky), false);
    assert.equal(renderer.scene.background.isColor, true);
    button.click();
    assert.equal(renderer.isBackgroundGradient(), true);
    assert.notEqual(renderer.sky, null);

    // Switching graphics restores what each of them holds.
    item.activateGraphic(1);
    assert.equal(renderer.isBackgroundGradient(), true);
    item.setBackgroundGradient(false);
    assert.equal(renderer.isBackgroundGradient(), false);
    item.activateGraphic(0);
    assert.equal(renderer.isBackgroundGradient(), true);
    item.activateGraphic(1);
    assert.equal(renderer.isBackgroundGradient(), false);
  });

  it("sizes every mark from one field, as the length it is", async () => {
    const item = await openFrame();
    const renderer = item.renderer;
    const field = item.element.querySelector(".graviss-symbol-input");

    // Marks used to be fixed world sizes chosen for no model in particular, so
    // a small structure was buried under its own nodes. A graphic that has said
    // nothing takes a size from the model, and it is a real length either way.
    assert.ok(isCloseTo(renderer.getSymbolSize(), renderer.bounds.radius / 500, 9));
    // The field is millimetres; everything behind it is metres — and whatever
    // length the model suggests is a valid value of its own field.
    assert.ok(isCloseTo(Number(field.value), (renderer.bounds.radius / 500) * 1000, 1));
    assert.equal(field.validity.valid, true);

    const scaleMatrix = new renderer.THREE.Matrix4();
    const scaleVector = new renderer.THREE.Vector3();
    const radiusOf = (mesh) => {
      mesh.getMatrixAt(0, scaleMatrix);
      return scaleVector.setFromMatrixScale(scaleMatrix).x;
    };
    assert.ok(isCloseTo(radiusOf(renderer.meshes.nodes), renderer.getSymbolSize(), 6));

    // One field, and everything drawn as a mark takes its length from it.
    const supportBefore = radiusOf(renderer.meshes.supports);
    field.value = "500";
    field.dispatchEvent(new Event("input", { bubbles: true }));
    assert.equal(renderer.getSymbolSize(), 0.5);
    assert.ok(isCloseTo(radiusOf(renderer.meshes.nodes), 0.5, 6));
    assert.ok(radiusOf(renderer.meshes.supports) > supportBefore);

    // Nothing at all up to a metre: past a metre a mark is a shape in front of
    // the structure rather than a mark on it.
    assert.equal(renderer.setSymbolSize(9), 1);
    assert.equal(renderer.setSymbolSize(-3), 0);

    // And a size of nothing puts every mark away, whatever its own switch says.
    assert.equal(renderer.setSymbolSize(0), 0);
    assert.equal(renderer.meshes.nodes.visible, false);
    assert.equal(renderer.meshes.supports.visible, false);
    // The structure is untouched by it.
    assert.equal(renderer.meshes.members.visible, true);
    renderer.setSymbolSize(0.02);
    assert.equal(renderer.meshes.nodes.visible, true);

    // The wheel over the field turns the length, which is how anyone reaches
    // for a size: five millimetres a notch, decoupled from the step attribute
    // the field no longer constrains values by.
    const step = 0.005;
    const before = renderer.getSymbolSize();
    field.dispatchEvent(new WheelEvent("wheel", { bubbles: true, cancelable: true, deltaY: -100 }));
    assert.ok(isCloseTo(renderer.getSymbolSize(), before + step, 9));
    field.dispatchEvent(new WheelEvent("wheel", { bubbles: true, cancelable: true, deltaY: 100 }));
    assert.ok(isCloseTo(renderer.getSymbolSize(), before, 9));
    // Held, it steps ten times as far, for a size worth being fussy about.
    field.dispatchEvent(
      new WheelEvent("wheel", { bubbles: true, cancelable: true, deltaY: -100, shiftKey: true }),
    );
    assert.ok(isCloseTo(renderer.getSymbolSize(), before + step * 10, 9));

    // It belongs to the graphic, like every other thing the toolbar sets.
    assert.ok(isCloseTo(item.viewDocument.getData().graphics[0].symbolSize, before + step * 10, 9));
  });
});

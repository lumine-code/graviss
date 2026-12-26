const { describe, it } = require("node:test");
const { APPEARANCE_IDS } = require("../../lib/appearance");
const { CAMERA_VIEW_IDS } = require("../../lib/camera-navigation");
const { FRAME_MODEL } = require("../support/test-model");
const { useViewer, openFrame } = require("../support/viewer-fixture");
const assert = require("node:assert/strict");
const isCloseTo = require("../support/is-close-to");

describe("Graviss command routing and input", () => {
  useViewer({ models: true });

  it("debounces wheel zoom into one camera history snapshot", async (testContext) => {
    const item = await openFrame();

    const updateCamera = testContext.mock.method(item, "updateCamera");
    const canvas = item.renderer.canvasRenderer.domElement;
    for (let index = 0; index < 4; index += 1) {
      canvas.dispatchEvent(
        new window.WheelEvent("wheel", {
          bubbles: true,
          cancelable: true,
          clientX: 120,
          clientY: 90,
          deltaY: 100,
        }),
      );
    }

    assert.equal(updateCamera.mock.callCount(), 0);
    assert.equal(item.getFileState(), "unmodified");
    await new Promise((resolve) => setTimeout(resolve, 260));
    assert.equal(updateCamera.mock.callCount(), 1);
    assert.equal(item.getFileState(), "modified");
    assert.equal(item.canUndo(), true);

    assert.equal(item.undo(), true);
    assert.equal(item.getFileState(), "unmodified");
    for (let index = 0; index < 2; index += 1) {
      canvas.dispatchEvent(
        new window.WheelEvent("wheel", {
          bubbles: true,
          cancelable: true,
          clientX: 120,
          clientY: 90,
          deltaY: -100,
        }),
      );
    }
    assert.equal(updateCamera.mock.callCount(), 1);
    const serialized = item.serialize();
    assert.equal(updateCamera.mock.callCount(), 2);
    assert.deepEqual(
      serialized.viewDocument.data.graphics[0].camera,
      item.renderer.captureCameraState(),
    );
  });

  it("exposes viewer actions as commands only inside a Graviss pane", async (testContext) => {
    const item = await openFrame();

    const viewerCommandNames = new Set(
      lumine.commands.findCommands({ target: item.element }).map(({ name }) => name),
    );
    const workspaceCommandNames = new Set(
      lumine.commands
        .findCommands({ target: lumine.workspace.getElement() })
        .map(({ name }) => name),
    );
    for (const button of item.element.querySelectorAll("button[data-command]")) {
      assert.ok(viewerCommandNames.has(button.dataset.command));
    }
    for (const viewId of CAMERA_VIEW_IDS) {
      assert.ok(viewerCommandNames.has(`graviss:view-${viewId}`));
    }
    for (const appearance of ["auto", ...APPEARANCE_IDS]) {
      assert.ok(viewerCommandNames.has(`graviss:background-${appearance}`));
    }
    for (const commandName of [
      "graviss:move-left",
      "graviss:move-right",
      "graviss:move-up",
      "graviss:move-down",
      "graviss:rotate-left",
      "graviss:rotate-right",
      "graviss:rotate-up",
      "graviss:rotate-down",
      "graviss:zoom-in",
      "graviss:zoom-out",
    ]) {
      assert.ok(viewerCommandNames.has(commandName));
    }
    assert.ok(viewerCommandNames.has("graviss:toggle-projection"));
    assert.ok(viewerCommandNames.has("graviss:activate-graphic"));
    assert.ok(!workspaceCommandNames.has("graviss-meshio:open-example"));
    assert.ok(!workspaceCommandNames.has("graviss:fit-view"));
    assert.ok(!workspaceCommandNames.has("graviss:next-graphic"));

    lumine.commands.dispatch(lumine.workspace.getElement(), "graviss:next-graphic");
    assert.equal(item.activeGraphic.title, "3D overview");
    const escapedCommand = testContext.mock.fn();
    const outerCommand = lumine.commands.add(
      "lumine-workspace",
      "graviss:next-graphic",
      escapedCommand,
    );
    const dispatchCommand = testContext.mock.method(item, "dispatchCommand");
    item.element.querySelector('[data-action="next-graphic"]').click();
    globalThis.assertCalledWith(dispatchCommand, "graviss:next-graphic");
    assert.equal(item.activeGraphic.title, "Roof plan");
    assert.equal(escapedCommand.mock.callCount(), 0);
    outerCommand.dispose();

    const cameraPositionBeforeCubeClick = item.renderer.camera.position.toArray();
    const updateCamera = testContext.mock.method(item, "updateCamera");
    item.renderer.viewCube.onSelect("back");
    globalThis.assertCalledWith(dispatchCommand, "graviss:view-back", { animate: true });
    assert.equal(item.renderer.viewCube.selectedView, "back");
    assert.notEqual(item.renderer.cameraAnimationFrame, null);
    assert.deepEqual(item.renderer.camera.position.toArray(), cameraPositionBeforeCubeClick);
    await conditionPromise(
      () => item.renderer.cameraAnimationFrame == null,
      "the view-cube camera animation to finish",
    );
    const cameraOffset = item.renderer.camera.position.clone().sub(item.renderer.controls.target);
    cameraOffset.normalize();
    assert.ok(isCloseTo(cameraOffset.x, 0, 10));
    assert.ok(isCloseTo(cameraOffset.y, 1, 10));
    assert.ok(isCloseTo(cameraOffset.z, 0, 10));
    assert.equal(updateCamera.mock.callCount(), 1);
    assert.deepEqual(
      item.serialize().viewDocument.data.graphics[item.activeGraphicIndex].camera,
      item.renderer.captureCameraState(),
    );
    lumine.commands.dispatch(item.element, "graviss:toggle-nodes");
    assert.equal(item.renderer.meshes.nodes.visible, true);
    const springScaling = item.element.querySelector(
      '[data-action="toggle-spring-stiffness-scaling"]',
    );
    lumine.commands.dispatch(item.element, "graviss:toggle-spring-stiffness-scaling");
    assert.equal(item.renderer.isScalingSpringsByStiffness(), true);
    assert.equal(springScaling.getAttribute("aria-pressed"), "true");
    assert.equal(springScaling.getAttribute("aria-label"), "Use equal spring sizes");
    assert.equal(item.activeGraphic.scaleSpringsByStiffness, true);
    lumine.commands.dispatch(item.element, "graviss:background-midnight");
    assert.equal(item.element.dataset.appearance, "midnight");
  });

  it("moves, rotates, and zooms through pane-scoped keyboard commands", async (testContext) => {
    const item = await openFrame();

    const keystrokesFor = (command) =>
      lumine.keymaps
        .findKeyBindings({ command, target: item.renderer.canvasRenderer.domElement })
        .map(({ keystrokes }) => keystrokes)
        .sort();
    assert.deepEqual(keystrokesFor("graviss:move-left"), ["left"]);
    assert.deepEqual(keystrokesFor("graviss:move-right"), ["right"]);
    assert.deepEqual(keystrokesFor("graviss:move-up"), ["up"]);
    assert.deepEqual(keystrokesFor("graviss:move-down"), ["down"]);
    assert.deepEqual(keystrokesFor("graviss:rotate-left"), ["alt-left"]);
    assert.deepEqual(keystrokesFor("graviss:rotate-right"), ["alt-right"]);
    assert.deepEqual(keystrokesFor("graviss:rotate-up"), ["alt-up"]);
    assert.deepEqual(keystrokesFor("graviss:rotate-down"), ["alt-down"]);
    assert.deepEqual(keystrokesFor("graviss:zoom-in"), ["+", "="]);
    assert.deepEqual(keystrokesFor("graviss:zoom-out"), ["-", "_"]);
    assert.deepEqual(keystrokesFor("graviss:previous-graphic"), ["["]);
    assert.deepEqual(keystrokesFor("graviss:next-graphic"), ["]"]);
    assert.deepEqual(keystrokesFor("graviss:fit-view"), ["f"]);
    assert.deepEqual(keystrokesFor("graviss:view-isometric"), ["i"]);
    assert.deepEqual(keystrokesFor("graviss:view-top"), ["t"]);
    assert.deepEqual(keystrokesFor("graviss:view-front"), ["e"]);
    assert.deepEqual(keystrokesFor("graviss:view-right"), ["r"]);
    assert.deepEqual(keystrokesFor("graviss:perspective-projection"), ["p"]);
    assert.deepEqual(keystrokesFor("graviss:orthographic-projection"), ["o"]);
    assert.deepEqual(keystrokesFor("graviss:toggle-members"), ["m"]);
    assert.deepEqual(keystrokesFor("graviss:toggle-shells"), ["s"]);
    assert.deepEqual(keystrokesFor("graviss:toggle-nodes"), ["n"]);
    assert.deepEqual(keystrokesFor("graviss:toggle-supports"), ["u"]);
    assert.deepEqual(keystrokesFor("graviss:toggle-mesh"), ["w"]);
    assert.deepEqual(keystrokesFor("graviss:toggle-grid"), ["g"]);
    assert.deepEqual(keystrokesFor("graviss:toggle-axes"), ["a"]);
    assert.deepEqual(keystrokesFor("graviss:toggle-local-axes"), ["l"]);
    assert.deepEqual(keystrokesFor("graviss:toggle-section-rendering"), ["d"]);
    assert.deepEqual(keystrokesFor("graviss:choose-background"), ["b"]);

    // A binding that exists is not yet a binding that fires: core resolves
    // every arrow under .native-key-bindings to native! at higher specificity
    // than the package keymap, so that class on the root killed the camera
    // keys while findKeyBindings still reported them. The root must stay
    // clear of it; the symbol field carries it alone, keeping its own arrows
    // native while it has focus.
    assert.equal(item.element.classList.contains("native-key-bindings"), false);
    assert.equal(
      item.element.querySelector(".graviss-symbol-input").classList.contains("native-key-bindings"),
      true,
    );
    const pressOnRoot = (key) => {
      const event = lumine.keymaps.constructor.buildKeydownEvent(key, {
        target: item.element,
      });
      lumine.keymaps.handleKeyboardEvent(event);
    };
    const targetBeforeArrow = item.renderer.controls.target.clone();
    pressOnRoot("left");
    assert.equal(item.renderer.controls.target.equals(targetBeforeArrow), false);
    const positionBeforeAltArrow = item.renderer.camera.position.clone();
    const targetBeforeAltArrow = item.renderer.controls.target.clone();
    pressOnRoot("alt-left");
    assert.ok(item.renderer.controls.target.distanceTo(targetBeforeAltArrow) < 1e-8);
    assert.ok(item.renderer.camera.position.distanceTo(positionBeforeAltArrow) > 0.1);

    const updateCamera = testContext.mock.method(item, "updateCamera");
    const initialOffset = item.renderer.camera.position.clone().sub(item.renderer.controls.target);
    const initialTarget = item.renderer.controls.target.clone();
    lumine.commands.dispatch(item.element, "graviss:move-left");
    const movedOffset = item.renderer.camera.position.clone().sub(item.renderer.controls.target);
    assert.equal(item.renderer.controls.target.equals(initialTarget), false);
    assert.ok(movedOffset.distanceTo(initialOffset) < 1e-8);

    const targetBeforeRotation = item.renderer.controls.target.clone();
    const positionBeforeRotation = item.renderer.camera.position.clone();
    lumine.commands.dispatch(item.element, "graviss:rotate-left");
    assert.ok(item.renderer.controls.target.distanceTo(targetBeforeRotation) < 1e-8);
    assert.ok(item.renderer.camera.position.distanceTo(positionBeforeRotation) > 0.1);

    const distanceBeforeZoom = item.renderer.camera.position.distanceTo(
      item.renderer.controls.target,
    );
    lumine.commands.dispatch(item.element, "graviss:zoom-in");
    const distanceAfterZoomIn = item.renderer.camera.position.distanceTo(
      item.renderer.controls.target,
    );
    assert.ok(distanceAfterZoomIn < distanceBeforeZoom);
    lumine.commands.dispatch(item.element, "graviss:zoom-out");
    assert.ok(
      isCloseTo(
        item.renderer.camera.position.distanceTo(item.renderer.controls.target),
        distanceBeforeZoom,
        8,
      ),
    );

    assert.equal(updateCamera.mock.callCount(), 4);
    assert.deepEqual(
      item.serialize().viewDocument.data.graphics[0].camera,
      item.renderer.captureCameraState(),
    );
  });

  it("reserves the viewport context menu gesture for right-button panning", async (testContext) => {
    const item = await lumine.workspace.open(FRAME_MODEL.viewDocumentPath, {
      searchAllPanes: true,
    });
    const workspaceElement = lumine.workspace.getElement();
    const bubbled = testContext.mock.fn();
    workspaceElement.addEventListener("contextmenu", bubbled);

    try {
      const viewportEvent = new MouseEvent("contextmenu", {
        bubbles: true,
        cancelable: true,
        button: 2,
      });
      item.element.querySelector(".graviss-canvas-host").dispatchEvent(viewportEvent);

      assert.equal(viewportEvent.defaultPrevented, true);
      assert.equal(bubbled.mock.callCount(), 0);

      item.element
        .querySelector(".graviss-toolbar")
        .dispatchEvent(
          new MouseEvent("contextmenu", { bubbles: true, cancelable: true, button: 2 }),
        );
      assert.equal(bubbled.mock.callCount(), 1);
    } finally {
      workspaceElement.removeEventListener("contextmenu", bubbled);
    }
  });
});

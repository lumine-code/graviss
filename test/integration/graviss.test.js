const { describe, beforeEach, afterEach, it } = require("node:test");
const assert = require("node:assert/strict");
const { isDeepStrictEqual } = require("node:util");

const isCloseTo = require("../support/is-close-to");
const fs = require("node:fs");
const { createRequire } = require("node:module");
const os = require("node:os");
const path = require("node:path");
let GravissView;
const { APPEARANCE_IDS, appearanceDefinition } = require("../../lib/appearance");
const { CAMERA_VIEW_IDS } = require("../../lib/camera-navigation");
const {
  FRAME_MODEL,
  SHELL_MODEL,
  TEST_MODELS,
  TestSession,
  createFrameGeometry,
} = require("../support/test-model");
const { entityIndexAtVertex } = require("../../lib/renderer");
const { sampleColorScale } = require("../../lib/color-scale");
const { compileRules } = require("../../lib/filter-rules");
const { buildSubjects, subjectsByKey } = require("../../lib/filter-types");

const MAIN_EXAMPLE = FRAME_MODEL;
const MAIN_EXAMPLE_URI = MAIN_EXAMPLE.viewDocumentPath;
const SHELL_EXAMPLE = SHELL_MODEL;
const SHELL_EXAMPLE_URI = SHELL_EXAMPLE.viewDocumentPath;

function createMain1Geometry() {
  return createFrameGeometry();
}

function normalizedCameraZ(renderer) {
  const position = renderer.camera.position;
  const target = renderer.controls.target;
  const x = position.x - target.x;
  const y = position.y - target.y;
  const z = position.z - target.z;
  return z / Math.hypot(x, y, z);
}

describe("graviss", () => {
  let mainModule;
  let sourceProviderDisposable;

  function createFixtureViewer(model, options = {}) {
    const viewDocument = mainModule.createViewDocument({
      filePath: model.viewDocumentPath,
      state: options.viewDocumentState,
      fallbackData: model.viewDocument,
    });
    const viewer = mainModule.createViewer(new TestSession(model), {
      uri: model.viewDocumentPath,
      title: model.title,
      restorable: true,
      viewDocument,
      activeGraphic: options.activeGraphic ?? viewDocument.getData().activeGraphic,
    });
    // A standalone fixture shares the test document with the workspace. Keep
    // it inside the viewport instead of appending it below the workspace.
    viewer.element.style.position = "absolute";
    viewer.element.style.inset = "0";
    return viewer;
  }

  beforeEach(async (testContext) => {
    globalThis.attachToDOM(lumine.workspace.getElement());
    const pack = await lumine.packages.activatePackage("graviss");
    mainModule = pack.mainModule;
    const currentRequire = createRequire(__filename);
    GravissView = currentRequire("../../lib/graviss-view");
    // This suite checks the CPU geometry reference directly. GPU deformation
    // and readback parity have their own integration suite.
    const { GravissRenderer } = currentRequire("../../lib/renderer");
    const createRenderer = GravissRenderer.create;
    testContext.mock.method(GravissRenderer, "create", (host, geometry, callbacks, options) =>
      createRenderer.call(GravissRenderer, host, geometry, callbacks, {
        ...options,
        shellDeformationBackend: "cpu",
      }),
    );
    sourceProviderDisposable = mainModule.consumeGravissSource({
      id: "spec-models",
      createSession({ filePath }) {
        const model = TEST_MODELS.find(({ viewDocumentPath }) => viewDocumentPath === filePath);
        return model ? new TestSession(model) : null;
      },
    });
  });

  afterEach(async () => {
    sourceProviderDisposable.dispose();
    await lumine.packages.deactivatePackage("graviss");
  });

  it("previews repeated model backgrounds while its picker stays open", async () => {
    const item = createFixtureViewer(MAIN_EXAMPLE);
    try {
      item.showBackgroundList();
      await item.backgroundList.runAction("select-list:toggle-keep-open");
      const button = item.element.querySelector('[data-action="background"]');

      for (const appearance of ["white", "midnight", "paper"]) {
        await item.backgroundList.selectItemById(appearance);
        await item.backgroundList.confirmSelection();
        assert.equal(item.appearance, appearance);
        assert.equal(item.backgroundListHost.isVisible(), true);
        assert.equal(button.dataset.appearance, appearance);
        assert.equal(button.getAttribute("aria-expanded"), "true");
      }

      item.backgroundListHost.cancel();
      assert.equal(button.getAttribute("aria-expanded"), "false");
    } finally {
      item.destroy();
    }
  });

  it("opens a provider-backed view document", async (testContext) => {
    const item = await lumine.workspace.open(MAIN_EXAMPLE_URI, { searchAllPanes: true });
    assert.equal(item instanceof GravissView, true);
    assert.equal(item.getURI(), MAIN_EXAMPLE_URI);
    assert.equal(item.getTitle(), MAIN_EXAMPLE.title);
    assert.equal(item.getIconName(), "graph");
    assert.partialDeepStrictEqual(item.serialize(), {
      deserializer: "GravissView",
      uri: MAIN_EXAMPLE_URI,
      activeGraphic: 0,
      viewDocument: { filePath: MAIN_EXAMPLE.viewDocumentPath, fileState: "unmodified" },
    });
    assert.equal(item.getPath(), MAIN_EXAMPLE.viewDocumentPath);
    assert.deepEqual(item.getSaveDialogOptions().filters, [
      { name: "Graviss view", extensions: ["grv"] },
    ]);

    await conditionPromise(
      () => item.renderer != null || !item.element.querySelector(".graviss-error").hidden,
      "the Three.js scene to initialize",
    );
    const renderedError = item.element.querySelector(".graviss-error-message").textContent;
    if (!item.renderer) assert.fail(`Renderer initialization failed: ${renderedError}`);
    assert.deepEqual(item.renderer.getSceneSummary(), {
      members: 18,
      shells: 0,
      nodes: 15,
      supports: 6,
      pickables: 3,
    });
    const overviewNodesButton = item.element.querySelector('[data-visible="nodes"]');
    assert.equal(overviewNodesButton.getAttribute("aria-pressed"), "true");
    assert.equal(overviewNodesButton.getAttribute("aria-label"), "Show nodes");
    assert.equal(item.renderer.hovered, undefined);
    assert.equal(item.renderer.colors.hover, undefined);
    // Fills carry no polygon offset. Member fills win exact ties; the shell
    // fill then clears their stencil mark only where it is truly in front.
    // Members alone WIN ties: an eccentric girder's face lies exactly in the
    // slab's plane, where no strict test can put the flange over the slab's
    // mesh lines — and where the tie happens, the member is the physical
    // thing being looked at.
    const memberFill = item.renderer.memberMaterial;
    assert.equal(memberFill.polygonOffset, false);
    assert.equal(memberFill.depthFunc, item.renderer.THREE.LessEqualDepth);
    // The visibility chain is resolved with no epsilon anywhere: member fills
    // mark the pixels they claim; the strict shell fill takes the mark back
    // wherever it wins; and both contour families draw after every fill at
    // true depth, gated by the surviving stencil value.
    const memberMeshes = item.renderer.meshes.members.children.filter((child) => child.isMesh);
    assert.ok(memberMeshes.length > 0);
    assert.equal(
      memberMeshes.every((mesh) => mesh.renderOrder === 2),
      true,
    );
    // Instanced: the section once, the members as placements. A contour reads
    // the same matrix buffer its fill does, so the two evaluate an identical
    // transform and the arris needs no epsilon to win its tie.
    assert.equal(
      memberMeshes.every((mesh) => mesh.isInstancedMesh),
      true,
    );
    assert.equal(memberFill.stencilWrite, true);
    assert.equal(memberFill.stencilRef, 1);
    assert.equal(memberFill.stencilZPass, item.renderer.THREE.ReplaceStencilOp);
    assert.ok(item.renderer.memberContours.length > 0);
    assert.equal(
      item.renderer.memberContours.every(
        (contours) =>
          contours.renderOrder === 5 &&
          contours.material.transparent === false &&
          contours.material.depthWrite === true &&
          contours.material.stencilWrite === true &&
          contours.material.stencilWriteMask === 0 &&
          contours.material.stencilFunc === item.renderer.THREE.EqualStencilFunc &&
          contours.material.stencilRef === 1,
      ),
      true,
    );
    testContext.mock.method(item.renderer, "pick");
    item.renderer.canvasRenderer.domElement.dispatchEvent(new MouseEvent("pointermove"));
    assert.equal(item.renderer.pick.mock.callCount(), 0);
    assert.equal(item.element.querySelector(".graviss-inspector"), null);
    assert.equal(item.element.querySelector(".graviss-inspector-toggle"), null);
    assert.equal(item.element.querySelector(".graviss-hud"), null);
    const viewCube = item.element.querySelector(".graviss-view-cube");
    assert.equal(viewCube.dataset.faceTargets, "6");
    assert.equal(viewCube.dataset.edgeTargets, "12");
    assert.equal(viewCube.dataset.cornerTargets, "8");
    assert.equal(viewCube.dataset.selectedView, "");
    const axisGizmo = item.element.querySelector(".graviss-axis-gizmo");
    assert.deepEqual(item.renderer.axes.position.toArray(), [0, 0, 0]);
    assert.equal(axisGizmo.dataset.cameraOrientation, undefined);
    assert.equal(axisGizmo.hidden, true);
    const previousGraphic = item.element.querySelector('[data-action="previous-graphic"]');
    const nextGraphic = item.element.querySelector('[data-action="next-graphic"]');
    const graphicCounter = item.element.querySelector(".graviss-graphic-counter");
    const frameRateCounter = item.element.querySelector(".graviss-fps-counter");
    const toolbar = item.element.querySelector(".graviss-toolbar");
    assert.equal(toolbar.getAttribute("role"), "toolbar");
    assert.equal(toolbar.classList.contains("btn-toolbar"), false);
    assert.equal(
      [...toolbar.querySelectorAll("button[data-command]")].every(
        (button) => !button.textContent.trim(),
      ),
      true,
    );
    // The quick filter owns one native mini editor beside the existing model
    // controls and the number which sizes the marks.
    assert.equal(toolbar.querySelectorAll("lumine-text-editor[mini]").length, 1);
    assert.equal(toolbar.querySelector(':scope > input:not([type="number"])'), null);
    assert.equal(toolbar.querySelector(".graviss-graphic-title"), null);
    const symbolInput = toolbar.querySelector(".graviss-symbol-input");
    assert.notEqual(symbolInput, null);
    assert.equal(symbolInput.getAttribute("aria-label"), "Symbol size in millimetres");
    assert.equal(symbolInput.min, "0");
    assert.equal(symbolInput.max, "1000");
    // "any", not a number: a step constrains what counts as a valid value, and
    // a mark sized from the model is any length at all — a numeric step left
    // the field sitting in the browser's red :invalid state.
    assert.equal(symbolInput.step, "any");
    assert.equal(symbolInput.validity.valid, true);
    const springScaleButton = toolbar.querySelector(
      '[data-action="toggle-spring-stiffness-scaling"]',
    );
    assert.equal(springScaleButton.getAttribute("aria-pressed"), "false");
    assert.equal(springScaleButton.getAttribute("aria-label"), "Scale springs by stiffness");
    const toolbarButtons = [...toolbar.querySelectorAll("button[data-command]")];
    const perspectiveButton = toolbar.querySelector('[data-projection="perspective"]');
    const orthographicButton = toolbar.querySelector('[data-projection="orthographic"]');
    const isometricButton = toolbar.querySelector('[data-view="iso"]');
    assert.equal(perspectiveButton.closest(".btn-group"), orthographicButton.closest(".btn-group"));
    assert.notEqual(perspectiveButton.closest(".btn-group"), isometricButton.closest(".btn-group"));
    assert.notEqual(perspectiveButton.closest(".graviss-projection-actions"), null);
    assert.equal(
      toolbarButtons.every(
        (button) =>
          button.classList.contains("graviss-toolbar-button") &&
          button.querySelector(":scope > svg.icon.graviss-toolbar-icon[aria-hidden='true']"),
      ),
      true,
    );
    assert.equal(
      toolbarButtons.every((button) =>
        [...button.classList].every((className) => !className.startsWith("icon-")),
      ),
      true,
    );
    assert.deepEqual(
      toolbarButtons.map((button) => button.querySelector(".graviss-toolbar-icon").dataset.icon),
      [
        "previous-graphic",
        "next-graphic",
        "add-graphic",
        "delete-graphic",
        "fit",
        "isometric",
        "top",
        "front",
        "right",
        "perspective",
        "orthographic",
        "gradient",
        "background",
        "sections",
        "members",
        "shells",
        "nodes",
        "supports",
        "springs",
        "spring-scale",
        "couplings",
        "mesh",
        "grid",
        "axes",
        "local-axes",
        "filter-panel",
        "results-panel",
        "save-image",
        "copy-image",
      ],
    );
    for (const view of ["top", "front", "right"]) {
      const face = toolbar.querySelector(`[data-view="${view}"] .graviss-icon-active-face`);
      assert.notEqual(face, null);
      assert.equal(getComputedStyle(face).fillOpacity, "0.48");
      assert.equal(getComputedStyle(face).strokeWidth, "1.75px");
    }
    assert.equal(toolbar.querySelector('[data-view="iso"] .graviss-icon-active-face'), null);
    // Every visible group is a direct flex item. The one toolbar gap therefore
    // spaces every boundary, rather than being supplemented by nested regions
    // or the core toolbar's child margins.
    const directGroups = [...toolbar.querySelectorAll(":scope > .btn-group")];
    assert.equal(directGroups.length, 10);
    assert.equal(
      directGroups.every((group) => group.getAttribute("role") === "group"),
      true,
    );
    assert.equal(
      [...toolbar.children].every((child) =>
        child.matches(".btn-group, .graviss-symbol-input, .graviss-quick-filter"),
      ),
      true,
    );
    assert.equal(symbolInput.parentElement, toolbar);
    assert.equal(frameRateCounter.parentElement, item.element.querySelector(".graviss-viewport"));
    assert.equal(frameRateCounter.classList.contains("btn"), false);
    assert.equal(getComputedStyle(frameRateCounter).position, "absolute");
    assert.equal(getComputedStyle(frameRateCounter).top, "12px");
    assert.equal(getComputedStyle(frameRateCounter).left, "12px");
    const toolbarGap = getComputedStyle(toolbar).columnGap;
    assert.equal(toolbarGap, "8px");
    assert.equal(
      directGroups.every((group) => getComputedStyle(group).marginRight === "0px"),
      true,
    );
    assert.equal(
      toolbar.querySelector('[data-action="filter-panel"]').closest(".btn-group"),
      toolbar.querySelector('[data-action="results-panel"]').closest(".btn-group"),
    );
    assert.equal(
      toolbarButtons.every((button) => !button.getAttribute("title")),
      true,
    );
    for (const button of toolbarButtons) {
      const tooltips = lumine.tooltips.findTooltips(button);
      assert.equal(tooltips.length, 1);
      assert.equal(tooltips[0].options.keyBindingCommand, button.dataset.command);
      assert.equal(tooltips[0].options.keyBindingTarget, button);
      assert.ok(tooltips[0].options.title.call(button).includes(button.getAttribute("aria-label")));
    }
    const fitButton = toolbar.querySelector('[data-command="graviss:fit-view"]');
    assert.ok(
      lumine.tooltips
        .findTooltips(fitButton)[0]
        .options.title.call(fitButton)
        .includes('<span class="keystroke">F</span>'),
    );
    assert.notEqual(previousGraphic.querySelector('[data-icon="previous-graphic"]'), null);
    assert.notEqual(nextGraphic.querySelector('[data-icon="next-graphic"]'), null);
    assert.equal(previousGraphic.querySelectorAll("path").length, 1);
    assert.equal(nextGraphic.querySelectorAll("path").length, 1);
    assert.equal(previousGraphic.querySelector("rect"), null);
    assert.equal(nextGraphic.querySelector("rect"), null);
    assert.equal(previousGraphic.closest(".btn-group"), nextGraphic.closest(".btn-group"));
    const addGraphicButton = toolbar.querySelector('[data-action="add-graphic"]');
    const deleteGraphicButton = toolbar.querySelector('[data-action="delete-graphic"]');
    assert.equal(addGraphicButton.closest(".btn-group"), deleteGraphicButton.closest(".btn-group"));
    assert.notEqual(addGraphicButton.closest(".btn-group"), previousGraphic.closest(".btn-group"));
    assert.equal(previousGraphic.disabled, false);
    assert.equal(nextGraphic.disabled, false);
    assert.equal(addGraphicButton.disabled, false);
    assert.equal(deleteGraphicButton.disabled, false);
    assert.notEqual(toolbar.querySelector('[data-visible="nodes"] [data-icon="nodes"]'), null);
    assert.equal(
      item.element.querySelector(".graviss-graphic-actions").getAttribute("aria-label"),
      "3D overview, graphic 1 of 3",
    );
    assert.equal(graphicCounter.textContent, "1/3");
    assert.equal(graphicCounter.dataset.tooltip, "3D overview");
    assert.equal(lumine.tooltips.findTooltips(graphicCounter).length, 1);
    // The renderer may already have drawn a frame by this point \u2014 whether it
    // has depends on how fast requestAnimationFrame runs in the test window \u2014
    // so the idle reading is asserted from an explicit reset rather than from
    // whatever the meter happens to be showing.
    item.updateFrameRate(null);
    assert.equal(frameRateCounter.textContent, "\u2014 FPS");
    assert.equal(frameRateCounter.dataset.active, "false");
    assert.ok(lumine.tooltips.findTooltips(frameRateCounter).length === 0);
    item.updateFrameRate(59.6);
    assert.equal(frameRateCounter.textContent, "60 FPS");
    assert.equal(frameRateCounter.dataset.active, "true");
    assert.equal(
      frameRateCounter.getAttribute("aria-label"),
      "Render frame rate 60 frames per second",
    );
    item.updateFrameRate(null);
    assert.equal(frameRateCounter.textContent, "\u2014 FPS");
    assert.equal(frameRateCounter.dataset.active, "false");
    assert.equal(lumine.tooltips.findTooltips(viewCube).length, 1);
    assert.equal(
      [...item.element.querySelectorAll("[title]")].every(
        (element) => !element.getAttribute("title"),
      ),
      true,
    );

    previousGraphic.click();
    assert.equal(item.activeGraphic.title, "Frame elevation");
    assert.equal(graphicCounter.textContent, "3/3");
    assert.equal(
      item.element.querySelector(".graviss-graphic-actions").getAttribute("aria-label"),
      "Frame elevation, graphic 3 of 3",
    );
    nextGraphic.click();
    assert.equal(item.activeGraphic.title, "3D overview");
    nextGraphic.click();
    assert.equal(item.activeGraphic.title, "Roof plan");
    assert.equal(graphicCounter.textContent, "2/3");
    assert.equal(
      item.element.querySelector(".graviss-graphic-actions").getAttribute("aria-label"),
      "Roof plan, graphic 2 of 3",
    );
    assert.equal(item.element.dataset.appearance, "paper");
    const backgroundButton = item.element.querySelector('[data-action="background"]');
    assert.equal(
      backgroundButton.closest(".btn-group").classList.contains("graviss-background-control"),
      true,
    );
    assert.notEqual(backgroundButton.querySelector('[data-icon="background"]'), null);
    assert.equal(backgroundButton.dataset.appearance, "paper");
    assert.equal(toolbar.querySelectorAll('[data-action="background"]').length, 1);
    assert.equal(toolbar.querySelector("[data-appearance-option]"), null);
    assert.equal(item.backgroundList, null);
    backgroundButton.click();
    assert.equal(item.backgroundListHost.isVisible(), true);
    assert.equal(backgroundButton.getAttribute("aria-expanded"), "true");
    assert.deepEqual(
      item.backgroundList.getDisplayedItems().map(({ id }) => id),
      ["auto", "cloud", "midnight", "paper", "white"],
    );
    assert.equal(item.backgroundList.getSelectedItemId(), "paper");
    const whiteBackgroundList = item.backgroundList;
    await item.backgroundList.selectItemById("white");
    await item.backgroundList.confirmSelection();
    assert.equal(item.element.dataset.appearance, "white");
    assert.equal(item.backgroundList, whiteBackgroundList);
    assert.equal(item.backgroundListHost.isVisible(), false);
    assert.equal(whiteBackgroundList.isDestroyed(), false);
    assert.equal(backgroundButton.getAttribute("aria-expanded"), "false");
    assert.equal(backgroundButton.dataset.appearance, "white");
    backgroundButton.click();
    assert.equal(item.backgroundList.getSelectedItemId(), "white");
    await item.backgroundList.selectItemById("paper");
    await item.backgroundList.confirmSelection();
    assert.equal(item.element.dataset.appearance, "paper");
    assert.equal(item.renderer.projection, "orthographic");
    assert.equal(
      item.element.querySelector('[data-projection="orthographic"]').classList.contains("selected"),
      true,
    );
    assert.ok(
      Math.hypot(
        item.renderer.camera.position.x - 4,
        item.renderer.camera.position.y - 5,
        item.renderer.camera.position.z - 25,
      ) < 1e-4,
    );
    assert.equal(item.renderer.meshes.nodes.visible, false);
    assert.equal(
      item.element.querySelector('[data-visible="nodes"]').getAttribute("aria-pressed"),
      "false",
    );
    assert.equal(
      item.element.querySelector('[data-visible="nodes"]').classList.contains("selected"),
      false,
    );
    const nodesButton = item.element.querySelector('[data-visible="nodes"]');
    assert.ok(
      lumine.tooltips
        .findTooltips(nodesButton)[0]
        .options.title.call(nodesButton)
        .includes("Show nodes"),
    );
    item.element.querySelector('[data-view="top"]').click();
    assert.deepEqual(item.renderer.camera.up.toArray(), [0, 0, 1]);
    item.renderer.controls.rotateUp(-0.35);
    const polarZBefore = normalizedCameraZ(item.renderer);
    item.renderer.controls.rotateLeft(0.6);
    assert.ok(isCloseTo(normalizedCameraZ(item.renderer), polarZBefore, 10));
    assert.deepEqual(item.renderer.camera.up.toArray(), [0, 0, 1]);
    item.element.querySelector('[data-projection="perspective"]').click();
    assert.equal(item.renderer.projection, "perspective");
    assert.equal(
      item.element.querySelector('[data-projection="perspective"]').classList.contains("selected"),
      true,
    );
    assert.equal(item.getFileState(), "modified");
    assert.equal(item.shouldPromptToSave(), true);
    assert.equal(item.serialize().viewDocument.data.activeGraphic, 1);
    assert.equal(item.serialize().viewDocument.data.graphics[1].camera.projection, "perspective");

    const restored = mainModule.deserialize(item.serialize());
    assert.equal(restored instanceof GravissView, true);
    assert.equal(restored.getURI(), MAIN_EXAMPLE_URI);
    assert.equal(restored.activeGraphic.title, "Roof plan");
    assert.equal(restored.serialize().activeGraphic, 1);
    assert.equal(restored.getFileState(), "modified");
    restored.destroy();
  });

  it("repaints theme changes immediately and themes the complete view cube", async (testContext) => {
    const item = await lumine.workspace.open(MAIN_EXAMPLE_URI, { searchAllPanes: true });
    await conditionPromise(
      () => item.renderer != null || !item.element.querySelector(".graviss-error").hidden,
      "the Three.js scene to initialize",
    );
    if (!item.renderer) assert.fail("Renderer initialization failed");
    item.setAppearance("cloud");
    testContext.mock.method(item.renderer, "flushRender");

    const stylesheet = lumine.styles.addStyleSheet(`
      .graviss[data-appearance="cloud"] {
        --graviss-selected: rgb(1, 2, 3);
        --graviss-cube-face: rgb(4, 5, 6);
        --graviss-cube-border: rgb(7, 8, 9);
        --graviss-cube-text: rgb(10, 11, 12);
        --graviss-cube-hover: rgb(13, 14, 15);
        --graviss-cube-selected: rgb(16, 17, 18);
      }
    `);
    await null;

    const { renderer } = item;
    assert.ok(renderer.flushRender.mock.callCount() > 0);
    assert.equal(renderer.colors.selected.getHex(), 0x010203);
    assert.equal(renderer.viewCube.faceMaterials[0].color.getHex(), 0x040506);
    assert.equal(renderer.viewCube.outlineMaterial.color.getHex(), 0x070809);
    assert.equal(renderer.viewCube.labelMaterials[0].color.getHex(), 0x0a0b0c);
    assert.equal(renderer.viewCube.palette.cubeHover, 0x0d0e0f);
    assert.equal(renderer.viewCube.palette.cubeSelected, 0x101112);

    stylesheet.dispose();
    await null;
  });

  it("re-resolves the theme when a restored background tab becomes active", async (testContext) => {
    const foreground = await lumine.workspace.open(MAIN_EXAMPLE_URI, { searchAllPanes: true });
    await conditionPromise(() => foreground.renderer != null, "the foreground model to load");
    const background = mainModule.createViewer(new TestSession(MAIN_EXAMPLE), {
      title: "Restored background model",
      graphics: [{ title: "Auto background", appearance: "auto" }],
    });
    await conditionPromise(() => background.renderer != null, "the detached model to load");
    assert.equal(background.element.isConnected, false);

    const stylesheet = lumine.styles.addStyleSheet(`
      lumine-workspace {
        --base-background-color: rgb(250, 250, 250);
      }
    `);
    await null;
    // Detached computed styles have no inherited workspace colour, so the
    // renderer could only take its dark fallback while this tab was restored.
    assert.equal(background.renderer.activeAppearance, "midnight");

    const pane = lumine.workspace.paneForItem(foreground);
    pane.addItem(background);
    assert.equal(pane.getActiveItem(), foreground);
    const applyTheme = testContext.mock.method(background.renderer, "applyTheme");
    pane.activateItem(background);
    pane.activate();
    await null;

    assert.ok(applyTheme.mock.callCount() > 0);
    assert.equal(background.renderer.activeAppearance, "cloud");
    assert.equal(
      background.renderer.canvasRenderer
        .getClearColor(new background.renderer.THREE.Color())
        .getHex(),
      appearanceDefinition("cloud").background,
    );

    stylesheet.dispose();
    await pane.destroyItem(background, true);
  });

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
    const item = mainModule.createViewer(session, { title: "Downward Z model" });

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
      assert.ok(supportPosition.x === 0);
      assert.ok(supportPosition.y === 0);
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
    const item = mainModule.createViewer(session, { title: "Section rendering" });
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
    const item = mainModule.createViewer(session, { title: "Thick shell" });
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
    assert.ok(zSpan() === 0);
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
      const item = mainModule.createViewer(session, { title: "Shell run" });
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
    assert.ok(shellFill.stencilRef === 0);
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

  it("returns to a graphic with the camera it holds now, not the one it opened with", async () => {
    const item = await lumine.workspace.open(MAIN_EXAMPLE_URI, { searchAllPanes: true });
    await conditionPromise(() => item.renderer != null, "the Three.js scene to initialize");

    const original = item.renderer.captureCameraState();
    item.renderer.moveCamera("left");
    item.renderer.moveCamera("up");
    const moved = item.renderer.captureCameraState();
    assert.notDeepEqual(moved.position, original.position);

    item.switchGraphic(1);
    item.switchGraphic(-1);

    assert.equal(item.activeGraphic.title, "3D overview");
    assert.deepEqual(item.renderer.captureCameraState().position, moved.position);
    assert.deepEqual(item.renderer.captureCameraState().target, moved.target);
  });

  it("keeps every view setting per graphic across switches", async () => {
    const item = await lumine.workspace.open(MAIN_EXAMPLE_URI, { searchAllPanes: true });
    await conditionPromise(() => item.renderer != null, "the Three.js scene to initialize");
    assert.equal(item.activeGraphic.title, "3D overview");

    // Give the first graphic a distinct state of every kind.
    item.toggleSectionRendering();
    item.setVisibility("nodes", false);
    item.setAppearance("midnight");
    assert.equal(item.isSectionRenderingEnabled(), false);

    // The second graphic keeps its own document state, untouched by the first.
    item.switchGraphic(1);
    assert.notEqual(item.activeGraphic.title, "3D overview");
    assert.equal(item.isSectionRenderingEnabled(), true);
    assert.equal(item.renderer.isSectionRendering(), true);
    assert.equal(
      item.element.querySelector('[data-action="toggle-sections"]').getAttribute("aria-pressed"),
      "true",
    );

    // Returning restores the first graphic's complete state.
    item.switchGraphic(-1);
    assert.equal(item.activeGraphic.title, "3D overview");
    assert.equal(item.isSectionRenderingEnabled(), false);
    assert.equal(item.renderer.isSectionRendering(), false);
    assert.equal(item.isVisible("nodes"), false);
    assert.equal(item.renderer.activeAppearance, "midnight");

    // The state lives in the document, so it survives serialization too.
    const graphic = item.viewDocument.getData().graphics.find(({ id }) => id === "overview");
    assert.equal(graphic.sectionRendering, false);
    assert.equal(graphic.visibility.nodes, false);
    assert.equal(graphic.appearance, "midnight");
  });

  it("adds and deletes graphics from the toolbar, one document edit each", async (testContext) => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), "graviss-graphic-edit-"));
    const viewPath = path.join(directory, "model.grv");
    fs.writeFileSync(viewPath, "{}\n");
    const providerDisposable = mainModule.consumeGravissSource({
      id: "graphic-edit-models",
      createSession: ({ filePath }) =>
        filePath === viewPath ? new TestSession(MAIN_EXAMPLE) : null,
    });

    const item = await lumine.workspace.open(viewPath, { searchAllPanes: true });
    await conditionPromise(() => item.renderer != null, "the Three.js scene to initialize");
    const toolbar = item.element.querySelector(".graviss-toolbar");
    const counter = toolbar.querySelector(".graviss-graphic-counter");
    const previous = toolbar.querySelector('[data-action="previous-graphic"]');
    const next = toolbar.querySelector('[data-action="next-graphic"]');
    const add = toolbar.querySelector('[data-action="add-graphic"]');
    const remove = toolbar.querySelector('[data-action="delete-graphic"]');

    // A single-graphic document keeps every graphic control on screen; what
    // cannot be done yet is disabled rather than gone.
    assert.equal(item.element.querySelector(".graviss-graphic-actions").hidden, false);
    assert.equal(counter.textContent, "1/1");
    assert.equal(previous.disabled, true);
    assert.equal(next.disabled, true);
    assert.equal(add.disabled, false);
    assert.equal(remove.disabled, true);

    // Deleting the only graphic is refused with a reason, not performed.
    const warned = testContext.mock.method(lumine.notifications, "addWarning");
    assert.equal(item.deleteGraphic(), false);
    assert.ok(
      warned.mock.calls.some((call) =>
        isDeepStrictEqual(call.arguments, [
          "Graviss cannot delete the only graphic",
          {
            detail: "A view keeps at least one graphic. Add another before deleting this one.",
          },
        ]),
      ),
    );

    // Adding writes one blank graphic after the active one and shows it. The
    // new graphic states nothing, so the file gains exactly two empty objects
    // and a position — everything else stays worked out.
    add.click();
    assert.equal(counter.textContent, "2/2");
    assert.equal(item.activeGraphic.title, "Graphic 2");
    assert.equal(item.getFileState(), "modified");
    assert.equal(previous.disabled, false);
    assert.equal(next.disabled, false);
    assert.equal(remove.disabled, false);
    assert.deepEqual(item.viewDocument.getStoredData(), { graphics: [{}, {}], activeGraphic: 1 });

    // Deleting takes the active graphic out; its neighbour takes its place.
    remove.click();
    assert.equal(counter.textContent, "1/1");
    assert.deepEqual(item.viewDocument.getStoredData().graphics, [{}]);
    assert.ok(item.viewDocument.getStoredData().activeGraphic === 0);
    assert.equal(remove.disabled, true);

    // Each edit is one undo step of the document.
    item.undo();
    assert.equal(counter.textContent, "2/2");
    assert.equal(item.activeGraphic.title, "Graphic 2");
    item.undo();
    assert.equal(counter.textContent, "1/1");
    assert.deepEqual(item.viewDocument.getStoredData(), {});

    providerDisposable.dispose();
  });

  it("marks the canvas conflicted when the source is saved under pending edits", async (testContext) => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), "graviss-conflict-"));
    const viewPath = path.join(directory, "model.grv");
    fs.writeFileSync(viewPath, `${JSON.stringify(MAIN_EXAMPLE.viewDocument, null, 2)}\n`);
    const providerDisposable = mainModule.consumeGravissSource({
      id: "conflict-models",
      createSession: ({ filePath }) =>
        filePath === viewPath ? new TestSession(MAIN_EXAMPLE) : null,
    });

    const item = await lumine.workspace.open(viewPath, { searchAllPanes: true });
    await conditionPromise(() => item.renderer != null, "the Three.js scene to initialize");
    await item.viewDocument.whenWatcherReady();
    const editor = await lumine.workspace.open(viewPath, { opener: "text-editor" });
    assert.equal(item.getFileState(), "unmodified");

    // Camera moves make the canvas modified, exactly like typing in an editor.
    item.renderer.moveCamera("left");
    item.flushPendingCameraHistory();
    assert.equal(item.getFileState(), "modified");

    // Saving the source editor changes the file under those pending edits.
    const edited = JSON.parse(editor.getText());
    edited.title = "Edited on disk";
    editor.setText(`${JSON.stringify(edited, null, 2)}\n`);
    await editor.save();
    await conditionPromise(
      () => item.getFileState() === "conflicted",
      "the canvas to report the conflict",
    );

    assert.equal(item.getFileState(), "conflicted");
    assert.equal(item.serialize().viewDocument.fileState, "conflicted");

    // The pane save flow resolves the conflict the way it does for an editor:
    // it asks, cancel aborts the save, and overwrite commits the canvas state.
    lumine.config.set("core.promptOnSaveConflictedFile", true);
    const pane = lumine.workspace.paneForItem(item);
    const confirm = testContext.mock.method(pane.applicationDelegate, "confirm", async () => 1);
    let cancelled = null;
    await pane.saveItem(item).catch((error) => (cancelled = error));
    assert.ok(confirm.mock.callCount() > 0);
    assert.equal(cancelled?.constructor?.name, "SaveConflictedError");
    assert.equal(JSON.parse(fs.readFileSync(viewPath, "utf8")).title, "Edited on disk");
    assert.equal(item.getFileState(), "conflicted");

    confirm.mock.mockImplementation(async () => 0);
    await pane.saveItem(item);
    assert.equal(item.getFileState(), "unmodified");
    assert.equal(JSON.parse(fs.readFileSync(viewPath, "utf8")).title, MAIN_EXAMPLE.title);

    // Deleting the file keeps the canvas open, like an editor tab, and one
    // plain save writes the document back to its previous path. The settled
    // state arrives with the file-state event, not with the raw filesystem check.
    const deleted = new Promise((resolve) => {
      const subscription = item.onDidChangeFileState((fileState) => {
        if (fileState !== "removed") return;
        subscription.dispose();
        resolve();
      });
    });
    fs.rmSync(viewPath);
    await deleted;
    assert.equal(item.getFileState(), "removed");
    assert.equal(lumine.workspace.paneForItem(item), pane);
    assert.equal(item.shouldPromptToSave(), true);

    await item.save();
    assert.equal(fs.existsSync(viewPath), true);
    assert.equal(item.getFileState(), "unmodified");
    assert.equal(JSON.parse(fs.readFileSync(viewPath, "utf8")).title, MAIN_EXAMPLE.title);

    providerDisposable.dispose();
  });

  it("debounces wheel zoom into one camera history snapshot", async (testContext) => {
    const item = await lumine.workspace.open(MAIN_EXAMPLE_URI, { searchAllPanes: true });
    await conditionPromise(
      () => item.renderer != null || !item.element.querySelector(".graviss-error").hidden,
      "the Three.js scene to initialize",
    );
    const renderedError = item.element.querySelector(".graviss-error-message").textContent;
    if (!item.renderer) assert.fail(`Renderer initialization failed: ${renderedError}`);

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

  it("serializes modified canvas state without prompting during window shutdown", async (testContext) => {
    const item = await lumine.workspace.open(MAIN_EXAMPLE_URI, { searchAllPanes: true });
    await conditionPromise(
      () => item.renderer != null || !item.element.querySelector(".graviss-error").hidden,
      "the Three.js scene to initialize",
    );
    const renderedError = item.element.querySelector(".graviss-error-message").textContent;
    if (!item.renderer) assert.fail(`Renderer initialization failed: ${renderedError}`);

    item.setAppearance("midnight");
    const stateStoreConnected = testContext.mock.method(
      lumine.stateStore,
      "isConnected",
      () => true,
    );

    assert.equal(item.shouldPromptToSave(), true);
    assert.equal(
      item.shouldPromptToSave({ windowCloseRequested: true, projectHasPaths: true }),
      false,
    );
    assert.equal(
      item.shouldPromptToSave({ windowCloseRequested: true, projectHasPaths: false }),
      true,
    );
    stateStoreConnected.mock.mockImplementation(() => false);
    assert.equal(
      item.shouldPromptToSave({ windowCloseRequested: true, projectHasPaths: true }),
      true,
    );

    stateStoreConnected.mock.mockImplementation(() => true);
    const serialized = item.serialize();
    assert.equal(serialized.viewDocument.fileState, "modified");
    assert.equal(serialized.viewDocument.data.graphics[0].appearance, "midnight");
    const restored = mainModule.deserialize(serialized);
    assert.equal(restored.getFileState(), "modified");
    assert.equal(restored.appearance, "midnight");
    restored.destroy();

    const fileState = testContext.mock.method(item, "getFileState", () => "conflicted");
    assert.equal(
      item.shouldPromptToSave({ windowCloseRequested: true, projectHasPaths: true }),
      true,
    );
    fileState.mock.mockImplementation(() => "removed");
    assert.equal(
      item.shouldPromptToSave({ windowCloseRequested: true, projectHasPaths: true }),
      true,
    );
    lumine.config.set("core.promptOnCloseDirtyBuffer", false);
    assert.equal(item.shouldPromptToSave(), false);
  });

  it("exposes viewer actions as commands only inside a Graviss pane", async (testContext) => {
    const item = await lumine.workspace.open(MAIN_EXAMPLE_URI, { searchAllPanes: true });
    await conditionPromise(
      () => item.renderer != null || !item.element.querySelector(".graviss-error").hidden,
      "the Three.js scene to initialize",
    );
    const renderedError = item.element.querySelector(".graviss-error-message").textContent;
    if (!item.renderer) assert.fail(`Renderer initialization failed: ${renderedError}`);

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
    assert.ok(
      dispatchCommand.mock.calls.some((call) =>
        isDeepStrictEqual(call.arguments, ["graviss:next-graphic"]),
      ),
    );
    assert.equal(item.activeGraphic.title, "Roof plan");
    assert.equal(escapedCommand.mock.callCount(), 0);
    outerCommand.dispose();

    const cameraPositionBeforeCubeClick = item.renderer.camera.position.toArray();
    const updateCamera = testContext.mock.method(item, "updateCamera");
    item.renderer.viewCube.onSelect("back");
    assert.ok(
      dispatchCommand.mock.calls.some((call) =>
        isDeepStrictEqual(call.arguments, ["graviss:view-back", { animate: true }]),
      ),
    );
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
    const item = await lumine.workspace.open(MAIN_EXAMPLE_URI, { searchAllPanes: true });
    await conditionPromise(
      () => item.renderer != null || !item.element.querySelector(".graviss-error").hidden,
      "the Three.js scene to initialize",
    );
    const renderedError = item.element.querySelector(".graviss-error-message").textContent;
    if (!item.renderer) assert.fail(`Renderer initialization failed: ${renderedError}`);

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

  it("renders the large quadrilateral shell example as one pickable surface", async () => {
    const item = await lumine.workspace.open(SHELL_EXAMPLE_URI, { searchAllPanes: true });
    await conditionPromise(
      () => item.renderer != null || !item.element.querySelector(".graviss-error").hidden,
      "the shell scene to initialize",
    );
    const renderedError = item.element.querySelector(".graviss-error-message").textContent;
    if (!item.renderer) assert.fail(`Shell renderer initialization failed: ${renderedError}`);

    assert.equal(item.getTitle(), SHELL_EXAMPLE.title);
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
    assert.ok(item.renderer.meshes.members.children.length === 0);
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
    assert.ok(edges.material.stencilWriteMask === 0);
    assert.equal(edges.material.stencilFunc, item.renderer.THREE.EqualStencilFunc);
    assert.ok(edges.material.stencilRef === 0);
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

  it("opens .grv file paths as deduplicated canvas items and restores them", async () => {
    const item = await lumine.workspace.open(MAIN_EXAMPLE.viewDocumentPath, {
      searchAllPanes: true,
    });

    assert.equal(item instanceof GravissView, true);
    assert.equal(item.getURI(), MAIN_EXAMPLE.viewDocumentPath);
    assert.equal(item.getPath(), MAIN_EXAMPLE.viewDocumentPath);
    assert.equal(item.getTitle(), MAIN_EXAMPLE.title);
    assert.equal(
      await lumine.workspace.open(MAIN_EXAMPLE.viewDocumentPath, { searchAllPanes: true }),
      item,
    );

    const state = item.serialize();
    assert.equal(state.uri, MAIN_EXAMPLE.viewDocumentPath);
    const restored = mainModule.deserialize(state);
    assert.equal(restored instanceof GravissView, true);
    assert.equal(restored.getURI(), MAIN_EXAMPLE.viewDocumentPath);
    restored.destroy();
  });

  it("opens an empty .grv file as a fitted provider-backed canvas", async () => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), "graviss-empty-view-"));
    const viewPath = path.join(directory, "empty-model.grv");
    fs.writeFileSync(viewPath, "");
    const model = {
      id: "empty-model",
      title: "Provider model",
      format: "Spec fixture",
      createGeometry: createFrameGeometry,
    };
    const registration = mainModule.consumeGravissSource({
      id: "spec-empty-model",
      createSession: ({ filePath }) => (filePath === viewPath ? new TestSession(model) : null),
    });
    let item;

    try {
      item = await lumine.workspace.open(viewPath, { searchAllPanes: true });
      await conditionPromise(
        () => item.renderer != null || !item.element.querySelector(".graviss-error").hidden,
        "the empty Graviss view to initialize",
      );

      assert.equal(item instanceof GravissView, true);
      assert.notEqual(item.renderer, null);
      // A blank document names nothing, so the pane is named after its file
      // the way every other editor names one.
      assert.equal(item.getTitle(), "empty-model.grv");
      assert.equal(item.viewDocument.getData().title, undefined);
      assert.equal(item.viewDocument.isImplicit(), true);
      assert.equal(item.getFileState(), "unmodified");
      const fitted = item.renderer.modelScreenRect();
      assert.ok(isCloseTo(fitted.x + fitted.width / 2, 0.5, 1));
      assert.ok(isCloseTo(fitted.y + fitted.height / 2, 0.5, 1));
      assert.ok(Math.max(fitted.width, fitted.height) > 0.75);

      item.toggleVisibility("grid");
      assert.equal(item.viewDocument.isImplicit(), false);
      assert.equal(item.getFileState(), "modified");
      // Only what was touched reaches the file: no format, no version, no ids,
      // titles or camera Graviss worked out for itself.
      assert.deepEqual(JSON.parse(item.viewDocument.getSourceBuffer().getText()), {
        graphics: [{ visibility: { grid: true } }],
      });
    } finally {
      registration.dispose();
      if (item) await lumine.workspace.paneForItem(item)?.destroyItem(item, true);
      await lumine.fileWatchClient.settlePendingTeardown();
      await fs.promises.rm(directory, {
        recursive: true,
        force: true,
        maxRetries: 20,
        retryDelay: 50,
      });
    }
  });

  it("puts back every switch the graphic before it moved, not only the ones it names", async () => {
    const viewer = createFixtureViewer(MAIN_EXAMPLE);
    try {
      await conditionPromise(() => viewer.renderer != null, "the Three.js scene to initialize");
      // A graphic restores every switch the one before it moved, not only the
      // ones it names - one nobody restores is one left where the last graphic
      // had it.
      viewer.toggleVisibility("springs");
      viewer.toggleVisibility("localAxes");
      assert.equal(viewer.renderer.visibility.springs, false);
      assert.equal(viewer.renderer.visibility.localAxes, true);

      viewer.activateGraphic(1);
      assert.equal(viewer.renderer.visibility.springs, true);
      assert.equal(viewer.renderer.visibility.localAxes, false);

      viewer.activateGraphic(0);
      assert.equal(viewer.renderer.visibility.springs, false);
      assert.equal(viewer.renderer.visibility.localAxes, true);
    } finally {
      viewer.destroy();
    }
  });

  it("uses the last active graphic stored by the view document when reopening", () => {
    const first = createFixtureViewer(MAIN_EXAMPLE);
    first.activateGraphic(1);
    const viewDocumentState = first.serialize().viewDocument;
    first.destroy();

    const reopened = createFixtureViewer(MAIN_EXAMPLE, { viewDocumentState });
    assert.equal(reopened.activeGraphic.title, "Roof plan");
    assert.equal(reopened.serialize().viewDocument.data.activeGraphic, 1);
    reopened.destroy();
  });

  it("terminates pending state when a view becomes modified", async (testContext) => {
    const item = await lumine.workspace.open(MAIN_EXAMPLE.viewDocumentPath, {
      pending: true,
      searchAllPanes: true,
    });
    const pane = lumine.workspace.paneForItem(item);
    const didTerminate = testContext.mock.fn();
    item.onDidTerminatePendingState(didTerminate);

    assert.equal(pane.getPendingItem(), item);
    assert.equal(item.getFileState(), "unmodified");

    item.activateGraphic(1);

    assert.equal(item.getFileState(), "modified");
    assert.equal(pane.getPendingItem(), null);
    assert.equal(didTerminate.mock.callCount(), 1);

    item.activateGraphic(2);
    assert.equal(didTerminate.mock.callCount(), 1);
  });

  it("routes Lumine undo and redo commands to the active view document", async () => {
    const item = await lumine.workspace.open(MAIN_EXAMPLE.viewDocumentPath, {
      searchAllPanes: true,
    });

    assert.equal(item.activeGraphic.title, "3D overview");
    item.activateGraphic(1);
    assert.equal(item.activeGraphic.title, "Roof plan");
    assert.equal(item.canUndo(), true);

    lumine.commands.dispatch(item.element, "core:undo");
    assert.equal(item.activeGraphic.title, "3D overview");
    assert.equal(item.getFileState(), "unmodified");
    assert.equal(item.canRedo(), true);

    lumine.commands.dispatch(item.element, "core:redo");
    assert.equal(item.activeGraphic.title, "Roof plan");
    assert.equal(item.getFileState(), "modified");
  });

  it("reserves the viewport context menu gesture for right-button panning", async (testContext) => {
    const item = await lumine.workspace.open(MAIN_EXAMPLE.viewDocumentPath, {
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

  it("keeps the canvas and Text Editor separate when opening the same view document", async () => {
    await lumine.packages.activatePackage("language-json");
    const filePath = MAIN_EXAMPLE.viewDocumentPath;
    const canvas = await lumine.workspace.open(filePath, { searchAllPanes: true });
    const editor = await lumine.workspace.open(filePath, {
      opener: "text-editor",
      searchAllPanes: true,
    });
    assert.ok(canvas instanceof GravissView);
    assert.equal(lumine.workspace.isTextEditor(editor), true);
    assert.equal(editor.getGrammar().scopeName, "source.json");
    assert.equal(
      await lumine.workspace.open(filePath, { opener: "graviss", searchAllPanes: true }),
      canvas,
    );
    assert.equal(
      await lumine.workspace.open(filePath, { opener: "text-editor", searchAllPanes: true }),
      editor,
    );
  });

  it("covers the whole model when a print is requested without a region", async () => {
    const item = await lumine.workspace.open(MAIN_EXAMPLE_URI, { searchAllPanes: true });
    await conditionPromise(() => item.renderer != null, "the Three.js scene to initialize");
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
    const item = await lumine.workspace.open(MAIN_EXAMPLE_URI, { searchAllPanes: true });
    await conditionPromise(() => item.renderer != null, "the Three.js scene to initialize");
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
    const viewer = await lumine.workspace.open(MAIN_EXAMPLE_URI, { searchAllPanes: true });
    await conditionPromise(() => viewer.renderer != null, "the Three.js scene to initialize");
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
    const item = await lumine.workspace.open(MAIN_EXAMPLE_URI, { searchAllPanes: true });
    await conditionPromise(() => item.renderer != null, "the Three.js scene to initialize");
    const viewport = item.element.querySelector(".graviss-viewport");
    const overlay = item.element.querySelector(".graviss-print-region");
    viewport.style.width = "800px";
    viewport.style.height = "400px";
    item.renderer.resize();

    // Nothing the frame draws can stand between the pointer and the model.
    assert.ok(overlay.children.length === 0);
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

  it("updates the screen axes only while the world axes are out of view", async (testContext) => {
    const item = await lumine.workspace.open(MAIN_EXAMPLE_URI, { searchAllPanes: true });
    await conditionPromise(() => item.renderer != null, "the Three.js scene to initialize");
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
    const item = await lumine.workspace.open(MAIN_EXAMPLE_URI, { searchAllPanes: true });
    await conditionPromise(() => item.renderer != null, "the Three.js scene to initialize");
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
    const item = await lumine.workspace.open(MAIN_EXAMPLE_URI, { searchAllPanes: true });
    await conditionPromise(() => item.renderer != null, "the Three.js scene to initialize");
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
    const item = await lumine.workspace.open(MAIN_EXAMPLE_URI, { searchAllPanes: true });
    await conditionPromise(() => item.renderer != null, "the Three.js scene to initialize");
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
    const item = await lumine.workspace.open(MAIN_EXAMPLE_URI, { searchAllPanes: true });
    await conditionPromise(() => item.renderer != null, "the Three.js scene to initialize");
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
    const viewer = mainModule.createViewer(new TestSession(model), { title: model.title });
    globalThis.attachToDOM(viewer.element);
    try {
      const failure = viewer.element.querySelector(".graviss-error");
      await conditionPromise(
        () => viewer.renderer != null || !failure.hidden,
        "the Three.js scene to initialize",
      );
      if (!viewer.renderer) {
        assert.fail(viewer.element.querySelector(".graviss-error-message").textContent);
        return;
      }
      const renderer = viewer.renderer;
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
    const item = await lumine.workspace.open(MAIN_EXAMPLE_URI, { searchAllPanes: true });
    await conditionPromise(() => item.renderer != null, "the Three.js scene to initialize");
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
    const item = await lumine.workspace.open(MAIN_EXAMPLE_URI, { searchAllPanes: true });
    await conditionPromise(() => item.renderer != null, "the Three.js scene to initialize");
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

  it("exports the region as the very pixels the viewport shows there", async () => {
    const item = await lumine.workspace.open(MAIN_EXAMPLE_URI, { searchAllPanes: true });
    await conditionPromise(() => item.renderer != null, "the Three.js scene to initialize");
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
    const item = await lumine.workspace.open(MAIN_EXAMPLE_URI, { searchAllPanes: true });
    await conditionPromise(() => item.renderer != null, "the Three.js scene to initialize");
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

  it("repaints the canvas in the same task as a resize", async (testContext) => {
    const item = createFixtureViewer(MAIN_EXAMPLE);
    globalThis.attachToDOM(item.element);
    try {
      await conditionPromise(() => item.renderer != null, "the Three.js scene to initialize");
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

  it("frames the whole model without moving the camera", async () => {
    const item = await lumine.workspace.open(MAIN_EXAMPLE_URI, { searchAllPanes: true });
    await conditionPromise(() => item.renderer != null, "the Three.js scene to initialize");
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
    const item = await lumine.workspace.open(MAIN_EXAMPLE_URI, { searchAllPanes: true });
    await conditionPromise(() => item.renderer != null, "the Three.js scene to initialize");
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

  it("consumes source providers and owns viewer creation itself", () => {
    const calls = [];
    const session = {
      async describe() {
        calls.push("describe");
        return {
          model: {
            id: "service-model",
            title: "Service Model",
            source: "Spec provider",
            coordinateSystem: { upAxis: "z" },
          },
          capabilities: { geometry: true },
        };
      },
      async getGeometry() {
        calls.push("getGeometry");
        return createMain1Geometry();
      },
      dispose() {
        calls.push("dispose");
      },
    };
    assert.equal(mainModule.provideGraviss, undefined);
    assert.equal(mainModule.registerSourceProvider, undefined);

    const viewer = mainModule.createViewer(session, { title: "Service Test" });
    assert.equal(viewer instanceof GravissView, true);
    assert.equal(viewer.getTitle(), "Service Test");
    assert.equal(viewer.serialize(), null);
    // The graphic controls stay on screen even here, where there is no
    // document to page through or edit; they are disabled instead of gone.
    assert.equal(viewer.element.querySelector(".graviss-graphic-actions").hidden, false);
    for (const action of ["previous-graphic", "next-graphic", "add-graphic", "delete-graphic"]) {
      assert.equal(viewer.element.querySelector(`[data-action="${action}"]`).disabled, true);
    }
    viewer.destroy();
    assert.equal(calls[0], "describe");
    assert.ok(calls.includes("dispose"));
  });

  it("rejects a malformed graviss.source provider", () => {
    assert.throws(
      () => mainModule.consumeGravissSource({ createSession() {} }),
      (error) => error instanceof Error && /provider\.id/.test(error.message),
    );
    assert.throws(
      () => mainModule.consumeGravissSource({ id: "broken" }),
      (error) => error instanceof Error && /createSession/.test(error.message),
    );
  });

  it("reloads the model when a source reports that it changed", async (testContext) => {
    let notify = null;
    const model = {
      id: "changing-model",
      title: "Changing model",
      format: "Spec fixture",
      createGeometry: createFrameGeometry,
    };
    const session = new TestSession(model);
    session.onDidChange = (callback) => {
      notify = callback;
      return { dispose: () => (notify = null) };
    };
    testContext.mock.method(session, "getGeometry");
    const viewer = mainModule.createViewer(session, { title: "Changing" });
    try {
      await conditionPromise(() => viewer.renderer, "the model to load");
      assert.equal(typeof notify, "function");
      const geometryReads = session.getGeometry.mock.callCount();

      // Every scope Graviss understands rebuilds the scene, and the camera the
      // view document holds survives the rebuild.
      notify({ scope: "geometry" });
      await conditionPromise(
        () => session.getGeometry.mock.callCount() > geometryReads,
        "the model to reload after a geometry change",
      );

      const geometryReloads = session.getGeometry.mock.callCount();
      notify({ scope: "all" });
      await conditionPromise(
        () => session.getGeometry.mock.callCount() > geometryReloads,
        "the model to reload after a whole-source change",
      );

      assert.throws(
        () => notify({ scope: "loadCases" }),
        (error) => error instanceof Error && /scope/.test(error.message),
      );
      assert.throws(
        () => notify({ scope: "everything" }),
        (error) => error instanceof Error && /scope/.test(error.message),
      );
    } finally {
      viewer.destroy();
    }
    assert.equal(notify, null);
  });

  it("provides named graphics to navigation-panel and activates selections", (testContext) => {
    const adapter = mainModule.provideNavigationAdapter();
    const viewer = createFixtureViewer(MAIN_EXAMPLE);
    const updates = [];

    assert.equal(adapter.handlesItem(viewer), true);
    assert.equal(adapter.handlesItem({}), false);
    const disposable = adapter.observeHeaders(viewer, (headers, options) => {
      updates.push({ headers, options });
    });

    assert.deepEqual(updates[0].options, { instant: true });
    assert.deepEqual(
      updates[0].headers.map(({ text }) => text),
      ["3D overview", "Roof plan", "Frame elevation"],
    );
    assert.ok(updates[0].headers.find(({ currentCount }) => currentCount === 1).graphicIndex === 0);

    testContext.mock.method(viewer, "focus", () => {});
    const dispatchCommand = testContext.mock.method(viewer, "dispatchCommand");
    assert.equal(adapter.navigateTo(viewer, updates[0].headers[1], { focus: false }), true);
    assert.ok(dispatchCommand.mock.callCount() > 0);
    const [commandName, detail] = dispatchCommand.mock.calls.at(-1).arguments;
    assert.equal(commandName, "graviss:activate-graphic");
    assert.equal(detail.graphicIndex, 1);
    assert.equal(detail.activated, true);
    assert.equal(viewer.activeGraphic.title, "Roof plan");
    assert.equal(viewer.focus.mock.callCount(), 0);
    assert.equal(
      updates.at(-1).headers.find(({ currentCount }) => currentCount === 1).graphicIndex,
      1,
    );

    assert.equal(adapter.navigateTo(viewer, updates[0].headers[2]), true);
    assert.equal(viewer.activeGraphic.title, "Frame elevation");
    assert.ok(viewer.focus.mock.callCount() > 0);
    assert.equal(adapter.navigateTo(viewer, { graphicIndex: 99 }), false);

    const updateCount = updates.length;
    disposable.dispose();
    viewer.activateGraphic(0);
    assert.equal(updates.length, updateCount);
    viewer.destroy();
  });

  it("shows source errors inside the pane", async (testContext) => {
    const session = {
      async describe() {
        throw new Error("The engineering database is unavailable.");
      },
      async getGeometry() {
        return createMain1Geometry();
      },
      dispose: testContext.mock.fn(),
    };
    const viewer = mainModule.createViewer(session);
    await conditionPromise(
      () => !viewer.element.querySelector(".graviss-error").hidden,
      "the model error to appear",
    );
    assert.ok(
      viewer.element
        .querySelector(".graviss-error-message")
        .textContent.includes("database is unavailable"),
    );
    viewer.destroy();
    assert.ok(session.dispose.mock.callCount() > 0);
  });

  it("can dispose before a source finishes loading", async (testContext) => {
    let releaseDescribe;
    const session = {
      describe: () => new Promise((resolve) => (releaseDescribe = resolve)),
      getGeometry: testContext.mock.fn(),
      dispose: testContext.mock.fn(),
    };
    const viewer = mainModule.createViewer(session);
    viewer.destroy();
    releaseDescribe({});
    await Promise.resolve();
    assert.equal(session.getGeometry.mock.callCount(), 0);
    assert.ok(session.dispose.mock.callCount() > 0);
  });

  it("names a tab after the file when the document names nothing", async () => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), "graviss-tab-title-"));
    const untitled = { ...MAIN_EXAMPLE.viewDocument };
    delete untitled.title;
    const mainPath = path.join(directory, "main.grv");
    fs.writeFileSync(mainPath, `${JSON.stringify(untitled, null, 2)}\n`);
    const providerDisposable = mainModule.consumeGravissSource({
      id: "titled-models",
      createSession: ({ filePath }) =>
        path.extname(filePath) === ".grv" ? new TestSession(MAIN_EXAMPLE) : null,
    });

    const viewers = [];
    let other;
    try {
      // Extension included, exactly as the editor writes it for the source of
      // the same file, so the icon is what tells the two tabs apart.
      const viewer = mainModule.createFileViewer(mainPath);
      viewers.push(viewer);
      assert.equal(viewer.getTitle(), "main.grv");
      assert.equal(viewer.getIconName(), "graph");
      await conditionPromise(() => viewer.renderer != null, "the Three.js scene to initialize");
      // Loading resolves the title again and must not talk itself into the
      // model's own name.
      assert.equal(viewer.getTitle(), "main.grv");

      // Nothing to be told apart from, so the tab stays as it is even when the
      // bar asks — which it does whenever the source of this very file is open.
      assert.equal(viewer.getLongTitle(), "main.grv");

      // A second render of a same-named file in another folder is the case that
      // does need it.
      other = fs.mkdtempSync(path.join(os.tmpdir(), "graviss-tab-title-"));
      const otherPath = path.join(other, "main.grv");
      fs.writeFileSync(otherPath, `${JSON.stringify(untitled, null, 2)}\n`);
      const opened = await lumine.workspace.open(mainPath, { searchAllPanes: true });
      viewers.push(opened);
      const sibling = await lumine.workspace.open(otherPath, { searchAllPanes: true });
      viewers.push(sibling);
      assert.equal(opened.getLongTitle(), `main.grv — ${path.basename(directory)}`);
      assert.equal(sibling.getLongTitle(), `main.grv — ${path.basename(other)}`);

      // A document that names itself keeps its name.
      const named = path.join(directory, "named.grv");
      fs.writeFileSync(named, `${JSON.stringify(MAIN_EXAMPLE.viewDocument, null, 2)}\n`);
      const titled = mainModule.createFileViewer(named);
      viewers.push(titled);
      assert.equal(titled.getTitle(), MAIN_EXAMPLE.viewDocument.title);
    } finally {
      for (const item of new Set(viewers)) {
        const pane = lumine.workspace.paneForItem(item);
        if (pane) await pane.destroyItem(item, true);
        else item.destroy();
      }
      providerDisposable.dispose();
      await lumine.fileWatchClient.settlePendingTeardown();
      await fs.promises.rm(directory, {
        recursive: true,
        force: true,
        maxRetries: 20,
        retryDelay: 50,
      });
      if (other)
        await fs.promises.rm(other, {
          recursive: true,
          force: true,
          maxRetries: 20,
          retryDelay: 50,
        });
    }
  });

  it("draws springs and couplings as marks between the nodes they join", async () => {
    const model = {
      id: "connectors",
      title: "Connectors",
      format: "Spec fixture",
      createGeometry: () => ({
        nodes: [
          { id: 1, x: 0, y: 0, z: 0 },
          { id: 2, x: 0, y: 0, z: 2 },
          { id: 3, x: 4, y: 0, z: 0 },
          { id: 4, x: 4, y: 0, z: 2 },
          { id: 5, x: 8, y: 0, z: 0 },
        ],
        elements: [
          { id: "S1", kind: "spring", nodeIds: [1, 2], stiffness: 1000 },
          { id: "C1", kind: "coupling", nodeIds: [3, 4] },
          // A spring between a node and the ground names one node and says
          // which way it acts.
          { id: "S2", kind: "spring", nodeIds: [5], direction: [0, 0, 1], stiffness: 250 },
        ],
        sections: [],
        supports: [],
      }),
    };
    const viewer = mainModule.createViewer(new TestSession(model), { title: model.title });
    globalThis.attachToDOM(viewer.element);
    try {
      const failure = viewer.element.querySelector(".graviss-error");
      await conditionPromise(
        () => viewer.renderer != null || !failure.hidden,
        "the Three.js scene to initialize",
      );
      if (!viewer.renderer) {
        assert.fail(viewer.element.querySelector(".graviss-error-message").textContent);
        return;
      }
      const renderer = viewer.renderer;
      assert.notEqual(renderer.meshes.springs, undefined);
      assert.notEqual(renderer.meshes.couplings, undefined);

      const spread = (mesh) => {
        const box = new renderer.THREE.Box3().setFromObject(mesh);
        return box.getSize(new renderer.THREE.Vector3());
      };

      // A coupling is a rigid link, and a line between the nodes is the whole
      // of what it is: nothing of it stands off that line.
      const coupling = spread(renderer.meshes.couplings);
      assert.ok(isCloseTo(coupling.z, 2, 5));
      assert.ok(isCloseTo(coupling.x, 0, 6));
      assert.ok(isCloseTo(coupling.y, 0, 6));

      // A spring acting along its axis is a helix, so it turns about that axis
      // rather than running straight down it — in both directions square to it,
      // which is what makes it a helix and not a zigzag.
      const springs = new renderer.THREE.Box3().setFromObject(renderer.meshes.springs);
      const size = renderer.getSymbolSize();
      assert.ok(isCloseTo(springs.min.z, 0, 5));
      const reach = springs.getSize(new renderer.THREE.Vector3());
      assert.ok(isCloseTo(reach.y, size * 2, 5));
      // The grounded one starts at the node it holds and reaches out the way it
      // was told to, rather than joining anything.
      assert.ok(isCloseTo(springs.max.x, 8 + size, 5));

      const springLines = renderer.connectors.spring.lines;
      const springRanges = springLines.userData.gravissEntityRanges;
      const springWidth = (index) => {
        const positions = springLines.geometry.getAttribute("position");
        const range = springRanges[index];
        let minimum = Infinity;
        let maximum = -Infinity;
        for (let vertex = range.start; vertex < range.start + range.count; vertex += 1) {
          minimum = Math.min(minimum, positions.getY(vertex));
          maximum = Math.max(maximum, positions.getY(vertex));
        }
        return maximum - minimum;
      };
      assert.ok(isCloseTo(springWidth(1), springWidth(0), 5));
      assert.equal(renderer.isScalingSpringsByStiffness(), false);
      renderer.setScaleSpringsByStiffness(true);
      assert.ok(isCloseTo(springWidth(1), springWidth(0) * 0.25, 5));

      // Both are marks, so the one size covers them with the nodes.
      const before = spread(renderer.meshes.springs).y;
      renderer.setSymbolSize(renderer.getSymbolSize() * 2);
      assert.ok(isCloseTo(spread(renderer.meshes.springs).y, before * 2, 5));
      assert.ok(isCloseTo(springWidth(1), springWidth(0) * 0.25, 5));

      // Clicking anywhere on a spring selects that spring. A helix owns a whole
      // run of vertices rather than the two a straight member does, so which
      // entity a vertex belongs to is a question for the range table and not
      // for arithmetic on the index.
      const lines = renderer.pickables.find((mesh) => mesh.userData.gravissType === "spring");
      const ranges = lines.userData.gravissEntityRanges;
      assert.equal(ranges.length, 2);
      assert.ok(ranges[0].count > 2);
      for (const [index, range] of ranges.entries()) {
        for (const vertex of [range.start, range.start + range.count - 1]) {
          assert.equal(entityIndexAtVertex(ranges, vertex), index);
        }
      }
      // Past the last vertex nothing owns it, and nothing is selected.
      const last = ranges.at(-1);
      assert.equal(entityIndexAtVertex(ranges, last.start + last.count), undefined);
      assert.equal(entityIndexAtVertex(ranges, -1), undefined);

      // And both can be put away on their own.
      renderer.setVisibility("springs", false);
      assert.equal(renderer.meshes.springs.visible, false);
      assert.equal(renderer.meshes.couplings.visible, true);
    } finally {
      viewer.destroy();
    }
  });

  it("draws transverse springs in their plane and rotational springs about their axis", async () => {
    const model = {
      id: "spring-components",
      title: "Spring components",
      format: "Spec fixture",
      createGeometry: () => ({
        nodes: [
          { id: 1, x: 0, y: 0, z: 0 },
          { id: 2, x: 0, y: 0, z: 2 },
          { id: 3, x: 4, y: 0, z: 0 },
          { id: 4, x: 4, y: 0, z: 2 },
        ],
        elements: [
          {
            id: "transverse",
            kind: "spring",
            nodeIds: [1, 2],
            transverseStiffness: 1000,
          },
          {
            id: "rotational",
            kind: "spring",
            nodeIds: [3, 4],
            rotational: true,
            rotationalStiffness: 500,
          },
        ],
        sections: [],
        supports: [],
      }),
    };
    const viewer = mainModule.createViewer(new TestSession(model), { title: model.title });
    globalThis.attachToDOM(viewer.element);
    try {
      await conditionPromise(() => viewer.renderer != null, "the spring components to initialize");
      const renderer = viewer.renderer;
      const lines = renderer.connectors.spring.lines;
      const positions = lines.geometry.getAttribute("position");
      const ranges = lines.userData.gravissEntityRanges;
      const extent = (index) => {
        const box = new renderer.THREE.Box3();
        const point = new renderer.THREE.Vector3();
        const range = ranges[index];
        for (let vertex = range.start; vertex < range.start + range.count; vertex += 1) {
          box.expandByPoint(point.fromBufferAttribute(positions, vertex));
        }
        return box.getSize(new renderer.THREE.Vector3());
      };
      const size = renderer.getSymbolSize();
      const transverse = extent(0);
      const rotational = extent(1);

      // CQ is a plane, not an axial coil: both directions square to Z carry a
      // full helix, while the principal axis still identifies the connection.
      assert.ok(transverse.x > size * 4);
      assert.ok(transverse.y > size * 4);
      assert.ok(isCloseTo(transverse.z, 2, 5));
      // CM is a ring about the same axis, so its transverse diameter is only
      // the requested symbol size twice rather than a pair of long coils.
      assert.ok(isCloseTo(rotational.x, size * 2, 5));
      assert.ok(isCloseTo(rotational.y, size * 2, 5));
      assert.ok(isCloseTo(rotational.z, 2, 5));
    } finally {
      viewer.destroy();
    }
  });

  it("draws trusses and cables as members, section and all", async () => {
    const model = {
      id: "members",
      title: "Members",
      format: "Spec fixture",
      createGeometry: () => ({
        nodes: [
          { id: 1, x: 0, y: 0, z: 0 },
          { id: 2, x: 4, y: 0, z: 0 },
          { id: 3, x: 8, y: 0, z: 0 },
          { id: 4, x: 12, y: 0, z: 0 },
        ],
        // A truss and a cable are structure, so they are drawn as members
        // beside the beams rather than as marks. Neither states local axes —
        // an axial member has no bending for a section orientation to matter
        // to, and a source that has none says none.
        elements: [
          {
            id: "B1",
            kind: "beam",
            nodeIds: [1, 2],
            sectionId: "S1",
            localAxes: { x: [1, 0, 0], y: [0, 1, 0], z: [0, 0, 1] },
          },
          { id: "T1", kind: "truss", nodeIds: [2, 3], sectionId: "S1" },
          { id: "K1", kind: "cable", nodeIds: [3, 4], sectionId: "S1" },
        ],
        sections: [{ id: "S1", shape: { kind: "rectangle", width: 0.2, height: 0.3 } }],
        supports: [],
      }),
    };
    const viewer = mainModule.createViewer(new TestSession(model), { title: model.title });
    globalThis.attachToDOM(viewer.element);
    try {
      const failure = viewer.element.querySelector(".graviss-error");
      await conditionPromise(
        () => viewer.renderer != null || !failure.hidden,
        "the Three.js scene to initialize",
      );
      if (!viewer.renderer) {
        assert.fail(viewer.element.querySelector(".graviss-error-message").textContent);
        return;
      }
      const renderer = viewer.renderer;
      assert.equal(renderer.getSceneSummary().members, 3);
      assert.equal(viewer.getGeometrySummary().members, 3);

      // All three share one section, so they are baked into one fill: three
      // boxes of thirty-six vertices, one entity range each.
      const memberMesh = renderer.pickables.find(
        (mesh) => mesh.userData.gravissColorKey === "element",
      );
      assert.equal(memberMesh.userData.gravissEntityRanges.length, 3);
      // Three members sharing one section is one upload of that section and
      // three placements, not three copies of its triangles.
      assert.equal(memberMesh.count, 3);
      assert.equal(memberMesh.geometry.getAttribute("position").count, 24);
      const box = new renderer.THREE.Box3().setFromObject(renderer.meshes.members);
      assert.ok(isCloseTo(box.min.x, 0, 5));
      assert.ok(isCloseTo(box.max.x, 12, 5));

      // Section rendering off puts every member back on its centreline, and
      // the axial ones go with the beam rather than disappearing.
      renderer.setSectionRendering(false);
      assert.equal(renderer.getSceneSummary().members, 3);
      const lines = renderer.pickables.find((mesh) => mesh.userData.gravissLineSegments);
      assert.equal(lines.userData.gravissEntityRanges.length, 3);
      const detachedPositions = lines.geometry.getAttribute("position");

      // One switch covers the members, whatever they carry.
      renderer.setVisibility("members", false);
      assert.equal(renderer.meshes.members.visible, false);
      renderer.setVisibility("members", true);

      // Rebuilding the members paints what it built. The fill is drawn by
      // vertex colour and a fresh bake carries an attribute of zeros, so a
      // rebuild that left it alone would render every member black.
      renderer.setSectionRendering(true);
      assert.equal(renderer.memberLines, null);
      const detachedVersion = detachedPositions.version;
      renderer.setResult({
        kind: "displacement",
        loadCaseId: 1,
        components: 3,
        nodes: { ids: [renderer.geometry.nodes[0].id], values: [0, 0, 0.1] },
        extent: 0.1,
      });
      // The centreline was detached and disposed when sections returned. An
      // animation frame must not keep rewriting that dead buffer behind the
      // visible section meshes.
      assert.equal(detachedPositions.version, detachedVersion);
      const painted = () => {
        const mesh = renderer.pickables.find((m) => m.userData.gravissColorKey === "element");
        const colors = mesh.instanceColor?.array;
        return Boolean(colors) && [...colors].some((value) => value > 0);
      };
      assert.equal(painted(), true);
      renderer.rebuildMemberMeshes();
      assert.equal(painted(), true);

      // And a selection does not outlive the geometry it was picked from.
      const mesh = renderer.pickables.find((m) => m.userData.gravissColorKey === "element");
      renderer.setSelected({
        type: "element",
        entity: mesh.userData.gravissEntities[0],
        entityIndex: 0,
        instanceId: 0,
        object: mesh,
      });
      assert.notEqual(renderer.selected, null);
      renderer.rebuildMemberMeshes();
      assert.equal(renderer.selected, null);
    } finally {
      viewer.destroy();
    }
  });

  it("turns a slab rather than shearing it when the model moves", async () => {
    // Two quads meeting along an edge, thick enough to have two faces. Rotating
    // them about that edge is the case that decides whether the corner normals
    // are computed again or frozen: frozen, the mid-surface bends while the
    // faces stay parallel to the shape at rest, and a slab swinging about its
    // root renders edge on with no thickness at all.
    const model = {
      id: "turning-slab",
      title: "Turning slab",
      format: "Spec fixture",
      createGeometry: () => ({
        nodes: [
          { id: 1, x: 0, y: 0, z: 0 },
          { id: 2, x: 1, y: 0, z: 0 },
          { id: 3, x: 1, y: 1, z: 0 },
          { id: 4, x: 0, y: 1, z: 0 },
        ],
        elements: [{ id: 1, kind: "shell", nodeIds: [1, 2, 3, 4], thickness: 0.2 }],
        sections: [],
        supports: [],
      }),
    };
    const viewer = mainModule.createViewer(new TestSession(model), { title: model.title });
    globalThis.attachToDOM(viewer.element);
    try {
      const failure = viewer.element.querySelector(".graviss-error");
      await conditionPromise(
        () => viewer.renderer != null || !failure.hidden,
        "the Three.js scene to initialize",
      );
      if (!viewer.renderer) {
        assert.fail(viewer.element.querySelector(".graviss-error-message").textContent);
        return;
      }
      const renderer = viewer.renderer;
      // Measured from the positions themselves rather than through Box3: a
      // mesh's bounding box is cached on its geometry, and nothing invalidates
      // it when the surface is written again.
      const thickness = () => {
        const positions = renderer.meshes.shells.geometry.getAttribute("position");
        const span = { x: [Infinity, -Infinity], z: [Infinity, -Infinity] };
        for (let vertex = 0; vertex < positions.count; vertex += 1) {
          span.x[0] = Math.min(span.x[0], positions.getX(vertex));
          span.x[1] = Math.max(span.x[1], positions.getX(vertex));
          span.z[0] = Math.min(span.z[0], positions.getZ(vertex));
          span.z[1] = Math.max(span.z[1], positions.getZ(vertex));
        }
        return { x: span.x[1] - span.x[0], z: span.z[1] - span.z[0] };
      };
      // At rest: a fifth of a metre thick, lying flat.
      assert.ok(isCloseTo(thickness().z, 0.2, 6));

      // Stand it on the edge through nodes 1 and 4, which is a rigid rotation
      // and not a bend, so it keeps every bit of its thickness - now measured
      // across x rather than up z.
      renderer.setResult({
        kind: "displacement",
        loadCaseId: 1,
        components: 3,
        nodes: { ids: [2, 3], values: [-1, 0, 1, -1, 0, 1] },
        extent: 1,
      });
      renderer.setDeformationScale(1);
      const turned = thickness();
      assert.ok(isCloseTo(turned.x, 0.2, 5));
      assert.ok(turned.z > 0.9);

      // What the model measures is what it measures now. A bounding box is
      // cached on a geometry, and nothing invalidates it when the positions
      // underneath are written again - so a model that has moved would
      // otherwise be framed, printed and picked against where it was at rest.
      const measured = renderer.visibleModelBounds();
      assert.ok(measured.max.z > 0.9);

      // And back exactly, which is what a scale of zero is for.
      renderer.setDeformationScale(0);
      assert.ok(isCloseTo(thickness().z, 0.2, 6));
      assert.ok(renderer.visibleModelBounds().max.z < 0.2);
    } finally {
      viewer.destroy();
    }
  });

  it("interpolates a four-node shell with its bilinear QUAD shape functions", async () => {
    const model = {
      id: "bilinear-quad",
      title: "Bilinear QUAD",
      format: "Spec fixture",
      createGeometry: () => ({
        nodes: [
          { id: 1, x: 0, y: 0, z: 0 },
          { id: 2, x: 1, y: 0, z: 0 },
          { id: 3, x: 1, y: 1, z: 0 },
          { id: 4, x: 0, y: 1, z: 0 },
        ],
        elements: [{ id: 1, kind: "shell", nodeIds: [1, 2, 3, 4] }],
        sections: [],
        supports: [],
      }),
    };
    const viewer = mainModule.createViewer(new TestSession(model), { title: model.title });
    globalThis.attachToDOM(viewer.element);
    try {
      await conditionPromise(() => viewer.renderer != null, "the QUAD scene to initialize");
      const renderer = viewer.renderer;
      renderer.setResult({
        kind: "displacement",
        loadCaseId: 1,
        components: 3,
        nodes: { ids: [3], values: [0, 0, 1] },
        extent: 1,
      });
      renderer.setDeformationScale(1);

      // At the natural centre every corner has weight 1/4, hence z=0.25. A
      // split into the two corner triangles puts this same point on their
      // diagonal at z=0.5 and is the sharp facet this test rules out.
      const positions = renderer.meshes.shells.geometry.getAttribute("position");
      let centre = null;
      for (let vertex = 0; vertex < positions.count; vertex += 1) {
        if (
          Math.abs(positions.getX(vertex) - 0.5) < 1e-6 &&
          Math.abs(positions.getY(vertex) - 0.5) < 1e-6
        ) {
          centre = positions.getZ(vertex);
          break;
        }
      }
      assert.ok(isCloseTo(centre, 0.25, 6));
    } finally {
      viewer.destroy();
    }
  });

  it("keeps adapted-shell rotations out of the Q4 translation field", async (testContext) => {
    const model = {
      id: "adapted-shell-quad",
      title: "Adapted-shell QUAD",
      format: "Spec fixture",
      createGeometry: () => ({
        nodes: [
          { id: 1, x: 0, y: 0, z: 0 },
          { id: 2, x: 1, y: 0, z: 0 },
          { id: 3, x: 1, y: 1, z: 0 },
          { id: 4, x: 0, y: 1, z: 0 },
        ],
        elements: [{ id: 1, kind: "shell", nodeIds: [1, 2, 3, 4] }],
        sections: [],
        supports: [],
      }),
    };
    const viewer = mainModule.createViewer(new TestSession(model), { title: model.title });
    globalThis.attachToDOM(viewer.element);
    try {
      await conditionPromise(() => viewer.renderer != null, "the adapted QUAD scene to initialize");
      const renderer = viewer.renderer;
      renderer.setResult({
        kind: "displacement",
        loadCaseId: 1,
        components: 6,
        nodes: {
          ids: [1, 2, 3, 4],
          // Only node 3 translates. The rotations are independent directors of
          // an adapted shell, not Hermite derivatives of that translation.
          values: [
            0, 0, 0, 0, -0.5, 0, 0, 0, 0, 0, 0.5, 0, 0, 0, 1, 0, 0.5, 0, 0, 0, 0, 0, -0.5, 0,
          ],
        },
        extent: 1,
      });
      renderer.setDeformationScale(1);

      const positions = renderer.meshes.shells.geometry.getAttribute("position");
      assert.equal(positions.count, 25);
      const zoomProxy = renderer.meshes.shells.userData.gravissZoomProxy;
      assert.equal(zoomProxy.geometry.getAttribute("position"), positions);
      assert.equal(zoomProxy.geometry.index.count, 12);
      assert.equal(renderer.meshes.shells.geometry.index.count, 96);
      // Wheel depth uses the four-triangle live proxy, not the 32 triangles
      // that make the displayed sampled patch. Exact selection keeps the full
      // surface; only the depth-only zoom path substitutes it.
      renderer.host.style.width = "800px";
      renderer.host.style.height = "400px";
      renderer.resize();
      const intersections = [];
      const raycast = testContext.mock.method(
        renderer.raycaster,
        "intersectObjects",
        () => intersections,
      );
      const canvasBounds = renderer.canvasRenderer.domElement.getBoundingClientRect();
      renderer.zoomIntersectionAt({
        clientX: canvasBounds.left + canvasBounds.width / 2,
        clientY: canvasBounds.top + canvasBounds.height / 2,
      });
      assert.ok(raycast.mock.callCount() > 0);
      const zoomObjects = raycast.mock.calls.at(-1).arguments[0];
      assert.ok(zoomObjects.includes(zoomProxy));
      assert.ok(!zoomObjects.includes(renderer.meshes.shells));
      // Q4 shape functions put the natural centre at one quarter of the one
      // translated corner. Treating the rotations as slopes changes this value
      // and can turn a true displacement maximum into an inward cusp.
      assert.ok(isCloseTo(positions.getZ(12), 0.25, 6));
      const normals = renderer.meshes.shells.geometry.getAttribute("normal");
      const tangentS = new renderer.THREE.Vector3(
        positions.getX(7) - positions.getX(5),
        positions.getY(7) - positions.getY(5),
        positions.getZ(7) - positions.getZ(5),
      );
      const tangentT = new renderer.THREE.Vector3(
        positions.getX(11) - positions.getX(1),
        positions.getY(11) - positions.getY(1),
        positions.getZ(11) - positions.getZ(1),
      );
      const surfaceNormal = tangentS.cross(tangentT).normalize();
      const lightingNormal = new renderer.THREE.Vector3(
        normals.getX(6),
        normals.getY(6),
        normals.getZ(6),
      );
      assert.ok(lightingNormal.dot(surfaceNormal) > 0.999999);
      // Mesh lines use the same boundary samples as the fill.
      assert.ok(
        Math.max(...renderer.shellState.edgeBuffer.array.filter((unused, at) => at % 3 === 2)) >
          0.1,
      );
      let edge = 0;
      for (const boundary of renderer.shellState.prepared[0].surfaceLayout.boundaries) {
        for (let segment = 0; segment + 1 < boundary.length; segment += 1) {
          const from = boundary[segment];
          const to = boundary[segment + 1];
          assert.deepEqual(
            Array.from(renderer.shellState.edgeBuffer.array.slice(edge * 6, edge * 6 + 6)),
            [
              positions.getX(from),
              positions.getY(from),
              positions.getZ(from),
              positions.getX(to),
              positions.getY(to),
              positions.getZ(to),
            ],
          );
          edge += 1;
        }
      }

      renderer.setDeformationScale(0);
      let returned = 0;
      for (let vertex = 0; vertex < positions.count; vertex += 1) {
        returned = Math.max(returned, Math.abs(positions.getZ(vertex)));
      }
      assert.ok(returned < 1e-7);
    } finally {
      viewer.destroy();
    }
  });

  it("draws a provider-selected linear QUAD as two displaced triangles", async () => {
    const model = {
      id: "linear-shell-quad",
      title: "Linear shell QUAD",
      format: "Spec fixture",
      createGeometry: () => ({
        nodes: [
          { id: 1, x: 0, y: 0, z: 0 },
          { id: 2, x: 1, y: 0, z: 0 },
          { id: 3, x: 1, y: 1, z: 0 },
          { id: 4, x: 0, y: 1, z: 0 },
        ],
        elements: [
          {
            id: 1,
            kind: "shell",
            nodeIds: [1, 2, 3, 4],
            surfaceInterpolation: "linear",
          },
        ],
        sections: [],
        supports: [],
      }),
    };
    const viewer = mainModule.createViewer(new TestSession(model), { title: model.title });
    globalThis.attachToDOM(viewer.element);
    try {
      await conditionPromise(() => viewer.renderer != null, "the linear QUAD scene to initialize");
      const renderer = viewer.renderer;
      renderer.setResult({
        kind: "displacement",
        loadCaseId: 1,
        components: 6,
        nodes: {
          ids: [1, 2, 3, 4],
          values: [
            0, 0, 0, 0, -0.5, 0, 0, 0, 0, 0, 0.5, 0, 0, 0, 1, 0, 0.5, 0, 0, 0, 0, 0, -0.5, 0,
          ],
        },
        extent: 1,
      });
      renderer.setDeformationScale(1);

      const shell = renderer.meshes.shells;
      const positions = shell.geometry.getAttribute("position");
      assert.equal(positions.count, 4);
      assert.equal(shell.geometry.index.count, 6);
      assert.deepEqual(
        Array.from({ length: positions.count }, (unused, at) => positions.getZ(at)),
        [0, 0, 1, 0],
      );
      assert.equal(shell.userData.gravissZoomProxy.geometry.index.count, 6);
    } finally {
      viewer.destroy();
    }
  });

  it("uses nodal slopes only when the provider selects Hermite shell interpolation", async () => {
    const model = {
      id: "hermite-shell-quad",
      title: "Hermite shell QUAD",
      format: "Spec fixture",
      createGeometry: () => ({
        nodes: [
          { id: 1, x: 0, y: 0, z: 0 },
          { id: 2, x: 1, y: 0, z: 0 },
          { id: 3, x: 1, y: 1, z: 0 },
          { id: 4, x: 0, y: 1, z: 0 },
        ],
        elements: [
          {
            id: 1,
            kind: "shell",
            nodeIds: [1, 2, 3, 4],
            surfaceInterpolation: "hermite",
          },
        ],
        sections: [],
        supports: [],
      }),
    };
    const viewer = mainModule.createViewer(new TestSession(model), { title: model.title });
    globalThis.attachToDOM(viewer.element);
    try {
      await conditionPromise(() => viewer.renderer != null, "the Hermite QUAD scene to initialize");
      const renderer = viewer.renderer;
      renderer.setResult({
        kind: "displacement",
        loadCaseId: 1,
        components: 6,
        nodes: {
          ids: [1, 2, 3, 4],
          values: [
            0, 0, 0, 0, -0.5, 0, 0, 0, 0, 0, 0.5, 0, 0, 0, 0, 0, 0.5, 0, 0, 0, 0, 0, -0.5, 0,
          ],
        },
        extent: 0,
      });
      renderer.setDeformationScale(1);

      const positions = renderer.meshes.shells.geometry.getAttribute("position");
      assert.equal(positions.count, 25);
      assert.ok(positions.getZ(12) > 0.1);

      // Both natural directions at a corner are transformed by that corner's
      // one rotation. Their plane therefore agrees with its director and every
      // incident Hermite element meets there without the inward cusp caused by
      // borrowing a different neighbour's rotation for each tangent.
      const tangents = new Float64Array(24);
      const shell = renderer.shellState.prepared[0];
      assert.equal(
        renderer.prepareShellSurfaceTangents(renderer.shellState, shell, tangents),
        true,
      );
      const alongS = new renderer.THREE.Vector3(tangents[0], tangents[1], tangents[2]);
      const alongT = new renderer.THREE.Vector3(tangents[18], tangents[19], tangents[20]);
      const tangentNormal = alongS.cross(alongT).normalize();
      assert.ok(tangentNormal.dot(shell.normals[0]) > 0.999999);
    } finally {
      viewer.destroy();
    }
  });

  it("turns a shell's thickness director with the nodal rotations", async () => {
    const model = {
      id: "rotating-director",
      title: "Rotating director",
      format: "Spec fixture",
      createGeometry: () => ({
        nodes: [
          { id: 1, x: 0, y: 0, z: 0 },
          { id: 2, x: 1, y: 0, z: 0 },
          { id: 3, x: 1, y: 1, z: 0 },
          { id: 4, x: 0, y: 1, z: 0 },
        ],
        elements: [{ id: 1, kind: "shell", nodeIds: [1, 2, 3, 4], thickness: 0.2 }],
        sections: [],
        supports: [],
      }),
    };
    const viewer = mainModule.createViewer(new TestSession(model), { title: model.title });
    globalThis.attachToDOM(viewer.element);
    try {
      await conditionPromise(() => viewer.renderer != null, "the director scene to initialize");
      const renderer = viewer.renderer;
      const values = [];
      for (let node = 0; node < 4; node += 1) {
        values.push(0, 0, 0, 0, Math.PI / 2, 0);
      }
      renderer.setResult({
        kind: "displacement",
        loadCaseId: 1,
        components: 6,
        nodes: { ids: [1, 2, 3, 4], values },
        extent: 0,
      });
      renderer.setDeformationScale(1);

      const positions = renderer.meshes.shells.geometry.getAttribute("position");
      let minimumX = Infinity;
      let maximumX = -Infinity;
      let minimumZ = Infinity;
      let maximumZ = -Infinity;
      for (let vertex = 0; vertex < positions.count; vertex += 1) {
        minimumX = Math.min(minimumX, positions.getX(vertex));
        maximumX = Math.max(maximumX, positions.getX(vertex));
        minimumZ = Math.min(minimumZ, positions.getZ(vertex));
        maximumZ = Math.max(maximumZ, positions.getZ(vertex));
      }
      // +Z rotated 90 degrees about +Y is +X: the thickness follows the
      // solver's rotational DOF even though none of the nodes translated.
      assert.ok(isCloseTo(minimumX, -0.1, 5));
      assert.ok(isCloseTo(maximumX, 1.1, 5));
      assert.ok(maximumZ - minimumZ < 1e-5);
    } finally {
      viewer.destroy();
    }
  });

  it("narrows the area elements as well as the line ones", async () => {
    const viewer = createFixtureViewer(SHELL_EXAMPLE);
    globalThis.attachToDOM(viewer.element);
    try {
      await conditionPromise(() => viewer.renderer != null, "the Three.js scene to initialize");
      const renderer = viewer.renderer;
      const shells = renderer.pickables.find((mesh) => mesh.userData.gravissColorKey === "shell");
      const positions = shells.geometry.getAttribute("position");
      const first = renderer.geometry.elements.find((element) => element.kind === "shell");
      const area = () => {
        const range = shells.userData.gravissEntityRanges[0];
        const box = new Set();
        for (let vertex = range.start; vertex < range.start + range.count; vertex += 1) {
          box.add(`${positions.getX(vertex)}:${positions.getY(vertex)}:${positions.getZ(vertex)}`);
        }
        return box.size;
      };
      assert.ok(area() > 1);
      const firstRange = shells.userData.gravissEntityRanges[0];
      const rest = Array.from(
        positions.array.subarray(firstRange.start * 3, (firstRange.start + firstRange.count) * 3),
      );
      const center = renderer.elementCenter(first);
      const ray = new renderer.THREE.Raycaster(
        center.clone().add(new renderer.THREE.Vector3(0, 0, 10)),
        new renderer.THREE.Vector3(0, 0, -1),
      );
      shells.updateMatrixWorld(true);

      // Filtering removes the drawn indices and edge instances. Hidden
      // surfaces retain their coordinates without costing another write pass.
      renderer.setElementFilter(() => false);
      assert.deepEqual(renderer.shellState.activeElementIndices, []);
      assert.ok(shells.geometry.drawRange.count === 0);
      assert.ok(renderer.shellState.edgeGeometry.instanceCount === 0);
      assert.ok(shells.userData.gravissZoomProxy.geometry.drawRange.count === 0);
      assert.deepEqual(ray.intersectObject(shells, false), []);
      assert.deepEqual(
        Array.from(
          positions.array.subarray(firstRange.start * 3, (firstRange.start + firstRange.count) * 3),
        ),
        rest,
      );
      assert.ok(shells.userData.gravissEntityRanges[0].count > 1);
      assert.ok(renderer.elementCounts().get("shell").shown === 0);

      // And it comes back where it was, not somewhere near it.
      renderer.setElementFilter((element) => element.id === first.id);
      assert.ok(area() > 1);
      assert.deepEqual(renderer.shellState.activeElementIndices, [0]);
      assert.equal(shells.geometry.drawRange.count, renderer.shellState.prepared[0].indexCount);
      assert.equal(
        ray
          .intersectObject(shells, false)
          .some((hit) => shells.userData.gravissFaceToEntityIndex[hit.faceIndex] === 0),
        true,
      );
      assert.deepEqual(renderer.elementCounts().get("shell"), {
        total: renderer.elementCounts().get("shell").total,
        shown: 1,
      });
    } finally {
      viewer.destroy();
    }
  });

  it("gives each member kind its own colour and its own switch", async () => {
    const model = {
      id: "kinds",
      title: "Kinds",
      format: "Spec fixture",
      createGeometry: () => ({
        nodes: [
          { id: 1, x: 0, y: 0, z: 0 },
          { id: 2, x: 6, y: 0, z: 0 },
          { id: 3, x: 12, y: 0, z: 0 },
          { id: 4, x: 18, y: 0, z: 0 },
        ],
        elements: [
          { id: "B1", kind: "beam", number: 1, sectionId: "R", nodeIds: [1, 2] },
          { id: "T1", kind: "truss", number: 2, sectionId: "R", nodeIds: [2, 3] },
          { id: "C1", kind: "cable", number: 3, sectionId: "R", nodeIds: [3, 4] },
        ],
        sections: [{ id: "R", shape: { kind: "rectangle", width: 0.2, height: 0.4 } }],
        supports: [],
      }),
    };
    const viewer = mainModule.createViewer(new TestSession(model), { title: model.title });
    globalThis.attachToDOM(viewer.element);
    try {
      const failure = viewer.element.querySelector(".graviss-error");
      await conditionPromise(
        () => viewer.renderer != null || !failure.hidden,
        "the Three.js scene to initialize",
      );
      if (!viewer.renderer) {
        assert.fail(viewer.element.querySelector(".graviss-error-message").textContent);
        return;
      }
      const renderer = viewer.renderer;
      const fill = renderer.pickables.find((m) => m.userData.gravissColorKey === "element");
      const colorAt = (instance) => {
        const at = instance * 3;
        return [
          fill.instanceColor.array[at],
          fill.instanceColor.array[at + 1],
          fill.instanceColor.array[at + 2],
        ].map((channel) => Math.round(channel * 1000));
      };
      const of = (id) => {
        const index = fill.userData.gravissEntities.findIndex((entity) => entity.id === id);
        return colorAt(fill.userData.gravissEntityRanges[index].start);
      };
      // A beam is the member colour the scheme names; the other two step off it,
      // so all three differ and none of them is black.
      const beam = of("B1");
      assert.deepEqual(
        beam,
        [...renderer.colors.element.toArray()].map((c) => Math.round(c * 1000)),
      );
      assert.notDeepEqual(of("T1"), beam);
      assert.notDeepEqual(of("C1"), beam);
      assert.notDeepEqual(of("C1"), of("T1"));

      // A kind is narrowed away as a rule like any other question, and the
      // members umbrella is still the layer switch above all of them.
      const subjects = subjectsByKey(buildSubjects(renderer.geometry));
      renderer.setElementFilter(
        compileRules([{ sign: "-", type: "@kind", text: "truss" }], subjects),
      );
      assert.equal(fill.count, 2);
      assert.deepEqual(renderer.elementCounts().get("truss"), { total: 1, shown: 0 });
      assert.deepEqual(renderer.elementCounts().get("beam"), { total: 1, shown: 1 });
      assert.equal(renderer.meshes.members.visible, true);
      renderer.setVisibility("members", false);
      assert.equal(renderer.meshes.members.visible, false);
      renderer.setVisibility("members", true);
      renderer.setElementFilter(null);
      assert.equal(fill.count, 3);

      // Two rules narrow the same model together, for all six kinds rather
      // than the three that used to have switches.
      renderer.setElementFilter(
        compileRules(
          [
            { sign: "+", type: "@number", text: "2,3" },
            { sign: "-", type: "@kind", text: "cable" },
          ],
          subjects,
        ),
      );
      assert.equal(fill.count, 1);
      assert.equal(
        fill.userData.gravissEntities[fill.userData.gravissSegmentToEntityIndex[0]].id,
        "T1",
      );

      // Selecting something and then narrowing it away does not leave a
      // selection pointing at an instance another element now occupies.
      renderer.setElementFilter(null);
      renderer.setSelected({
        type: "element",
        entity: fill.userData.gravissEntities.find((entity) => entity.id === "C1"),
        entityIndex: fill.userData.gravissEntities.findIndex((entity) => entity.id === "C1"),
        object: fill,
        instanceId: 2,
      });
      assert.notEqual(renderer.selected, null);
      renderer.setElementFilter(
        compileRules([{ sign: "-", type: "@kind", text: "cable" }], subjects),
      );
      assert.equal(renderer.selected, null);
    } finally {
      viewer.destroy();
    }
  });

  it("draws only the elements a filter keeps, and all of them again when it is dropped", async () => {
    const model = {
      id: "filtered",
      title: "Filtered",
      format: "Spec fixture",
      createGeometry: () => ({
        nodes: [
          { id: 1, x: 0, y: 0, z: 0 },
          { id: 2, x: 6, y: 0, z: 0 },
          { id: 3, x: 12, y: 0, z: 0 },
          { id: 4, x: 18, y: 0, z: 0 },
        ],
        filterTypes: [
          {
            id: "group",
            title: "Group",
            numeric: true,
            values: [{ id: 11, title: "Deck" }, { id: 12 }],
          },
        ],
        elements: [
          {
            id: "B1",
            kind: "beam",
            number: 101,
            sectionId: "R",
            nodeIds: [1, 2],
            filterValues: { group: 11 },
          },
          {
            id: "B2",
            kind: "beam",
            number: 102,
            sectionId: "R",
            nodeIds: [2, 3],
            filterValues: { group: 11 },
          },
          {
            id: "B3",
            kind: "beam",
            number: 201,
            sectionId: "R",
            nodeIds: [3, 4],
            filterValues: { group: 12 },
          },
        ],
        sections: [{ id: "R", shape: { kind: "rectangle", width: 0.2, height: 0.4 } }],
        supports: [],
      }),
    };
    const viewer = mainModule.createViewer(new TestSession(model), { title: model.title });
    globalThis.attachToDOM(viewer.element);
    try {
      const failure = viewer.element.querySelector(".graviss-error");
      await conditionPromise(
        () => viewer.renderer != null || !failure.hidden,
        "the Three.js scene to initialize",
      );
      if (!viewer.renderer) {
        assert.fail(viewer.element.querySelector(".graviss-error-message").textContent);
        return;
      }
      const renderer = viewer.renderer;
      const fill = renderer.pickables.find((m) => m.userData.gravissColorKey === "element");
      const contours = renderer.memberContours[0];
      assert.equal(fill.count, 3);

      // Hiding is drawing fewer instances rather than drawing them invisibly:
      // the ones that survive are moved to the front and the count is cut.
      const subjects = subjectsByKey(buildSubjects(renderer.geometry));
      renderer.setElementFilter(
        compileRules([{ sign: "+", type: "@number", text: "1*" }], subjects),
      );
      assert.equal(fill.count, 2);
      assert.equal(contours.geometry.instanceCount, 2);
      // Both survivors are still findable by what they are, wherever they now
      // sit in the buffer.
      const drawn = new Set();
      for (let instance = 0; instance < fill.count; instance += 1) {
        drawn.add(
          fill.userData.gravissEntities[fill.userData.gravissSegmentToEntityIndex[instance]].id,
        );
      }
      assert.deepEqual([...drawn].sort(), ["B1", "B2"]);
      assert.equal(fill.boundingBox, null);
      fill.computeBoundingBox();
      assert.ok(fill.boundingBox.max.x < 13);

      // A facet narrows it the same way, and the counts a panel shows follow.
      renderer.setElementFilter(compileRules([{ sign: "+", type: "group", text: "12" }], subjects));
      assert.equal(fill.count, 1);
      assert.deepEqual(renderer.elementCounts().get("beam"), { total: 3, shown: 1 });
      // The last member lies beyond the bound just cached for the first two.
      // Changing a filter must invalidate that lazy instance bound or measuring
      // and picking would keep missing the member that has just appeared.
      assert.equal(fill.boundingBox, null);
      fill.computeBoundingBox();
      assert.ok(fill.boundingBox.max.x > 17);

      // Dropping the filter draws everything again, and every element answers
      // for itself once more — a stale mapping here would name the wrong one.
      renderer.setElementFilter(null);
      assert.equal(fill.count, 3);
      const matrix = new renderer.THREE.Matrix4();
      const position = new renderer.THREE.Vector3();
      for (let instance = 0; instance < fill.count; instance += 1) {
        assert.equal(fill.userData.gravissSegmentToEntityIndex[instance], instance);
        fill.getMatrixAt(instance, matrix);
        position.setFromMatrixPosition(matrix);
        assert.ok(isCloseTo(position.x, 3 + instance * 6, 6));
      }
      assert.deepEqual(renderer.elementCounts().get("beam"), { total: 3, shown: 3 });
    } finally {
      viewer.destroy();
    }
  });

  describe("showing an analysis", () => {
    // A little bridge with three cases, one of which is a mode shape. Node 3
    // moves in every case, so a scale and a colour both have something to say.
    function analysedModel() {
      return {
        id: "analysed",
        title: "Analysed",
        format: "Spec fixture",
        loadCases: [
          { id: 101, title: "self-weight", kind: "linear", hasResults: true },
          { id: 192, title: "dead-load", kind: "linear", hasResults: true },
          { id: 901, title: "1st mode", kind: "eigenmode", hasResults: true },
        ],
        createResult: (loadCaseId) => ({
          kind: "displacement",
          loadCaseId,
          components: 3,
          nodes: { ids: [3], values: [0, 0, loadCaseId === 901 ? -0.05 : -0.01] },
          extent: loadCaseId === 901 ? 0.05 : 0.01,
        }),
        createGeometry: () => ({
          nodes: [
            { id: 1, x: 0, y: 0, z: 0 },
            { id: 2, x: 6, y: 0, z: 0 },
            { id: 3, x: 12, y: 0, z: 0 },
          ],
          filterTypes: [{ id: "group", title: "Group", numeric: true }],
          elements: [
            {
              id: "B1",
              kind: "beam",
              number: 1,
              nodeIds: [1, 2],
              sectionId: "R",
              filterValues: { group: 1 },
            },
            {
              id: "B2",
              kind: "beam",
              number: 2,
              nodeIds: [2, 3],
              sectionId: "R",
              filterValues: { group: 2 },
            },
          ],
          sections: [{ id: "R", shape: { kind: "rectangle", width: 0.2, height: 0.4 } }],
          supports: [],
        }),
      };
    }

    async function analysedViewer() {
      const model = analysedModel();
      // With a document, because what is being shown of an analysis is something
      // a graphic holds rather than something a viewer merely remembers.
      const viewDocument = mainModule.createViewDocument({ fallbackData: { graphics: [{}] } });
      const viewer = mainModule.createViewer(new TestSession(model), {
        title: model.title,
        viewDocument,
      });
      globalThis.attachToDOM(viewer.element);
      const failure = viewer.element.querySelector(".graviss-error");
      await conditionPromise(
        () => viewer.renderer != null || !failure.hidden,
        "the Three.js scene to initialize",
      );
      return viewer;
    }

    it("reveals a saved result only after its complete first frame is ready", async (testContext) => {
      const model = analysedModel();
      const session = new TestSession(model);
      let releaseLoadCases;
      let releaseResult;
      session.getLoadCases = testContext.mock.fn(
        () =>
          new Promise((resolve) => {
            releaseLoadCases = resolve;
          }),
      );
      session.getResult = testContext.mock.fn(
        ({ loadCaseId }) =>
          new Promise((resolve) => {
            releaseResult = () => resolve(model.createResult(loadCaseId));
          }),
      );
      const viewDocument = mainModule.createViewDocument({
        fallbackData: { graphics: [{ results: { loadCaseId: 101 } }] },
      });
      const viewer = mainModule.createViewer(session, {
        title: model.title,
        viewDocument,
      });
      viewer.element.style.position = "absolute";
      viewer.element.style.inset = "0";
      globalThis.attachToDOM(viewer.element);
      try {
        await conditionPromise(
          () => viewer.renderer != null && typeof releaseLoadCases === "function",
          "the paused renderer to initialize",
        );
        const renderer = viewer.renderer;
        await conditionPromise(
          () => renderer.isViewportDrawable(),
          "the saved-result viewport to be visibly drawable",
        );
        const rendered = testContext.mock.method(renderer.canvasRenderer, "render");
        assert.equal(viewer.element.classList.contains("is-loading"), true);
        assert.equal(renderer.renderSuspended, true);
        assert.equal(rendered.mock.callCount(), 0);

        releaseLoadCases(model.loadCases);
        await conditionPromise(
          () => typeof releaseResult === "function",
          "the saved result read to begin",
        );
        // Geometry and camera are ready here, but showing them would be the
        // undeformed intermediate step that made opening a .grv file flicker.
        assert.equal(viewer.element.classList.contains("is-loading"), true);
        assert.equal(renderer.renderSuspended, true);
        assert.equal(rendered.mock.callCount(), 0);

        releaseResult();
        await conditionPromise(
          () => !viewer.element.classList.contains("is-loading"),
          "the complete saved graphic to be revealed",
        );
        assert.equal(renderer.renderSuspended, false);
        assert.equal(renderer.getDeformation().result.loadCaseId, 101);
        assert.ok(rendered.mock.callCount() > 0);
      } finally {
        viewer.destroy();
      }
    });

    it("lists what the analysis holds, and shows one case of it", async () => {
      const viewer = await analysedViewer();
      try {
        assert.equal(viewer.hasResults(), true);
        assert.deepEqual(
          viewer.getLoadCases().map(({ title }) => title),
          ["self-weight", "dead-load", "1st mode"],
        );
        // Nothing is being shown until something is asked for: opening a model
        // with results is not the same as reading six thousand records.
        assert.equal(viewer.result, null);
        assert.equal(viewer.renderer.getDeformation(), null);

        await viewer.selectLoadCase(101);
        assert.equal(viewer.result.loadCaseId, 101);
        assert.ok(isCloseTo(viewer.renderer.getDeformation().extent, 0.01, 9));
        // A load case is a real state of the structure, so it runs up from zero;
        // a mode shape has no sign, so it swings about it.
        assert.equal(viewer.getResultsState().cycle, null);
        assert.equal(viewer.renderer.getAnimation().cycle, "thereAndBack");

        await viewer.selectLoadCase(901);
        assert.ok(isCloseTo(viewer.renderer.getDeformation().extent, 0.05, 9));
        // No explicit choice was made, so changing from statics to a mode also
        // changes the inferred cycle.
        assert.equal(viewer.getResultsState().cycle, null);
        assert.equal(viewer.renderer.getAnimation().cycle, "pingPong");

        // A cycle the user actually chose is theirs to keep across cases.
        viewer.setAnimationCycle("thereAndBack");
        await viewer.selectLoadCase(901);
        assert.equal(viewer.getResultsState().cycle, "thereAndBack");
        viewer.setAnimationCycle("default");
        await viewer.selectLoadCase(901);
        assert.equal(viewer.getResultsState().cycle, null);
        assert.equal(viewer.renderer.getAnimation().cycle, "pingPong");

        // And a case nobody has is no case at all rather than an error.
        await viewer.selectLoadCase(404);
        assert.equal(viewer.getResultsState().loadCaseId, null);
      } finally {
        viewer.destroy();
      }
    });

    it("holds an amplification and an animation the graphic remembers", async () => {
      const viewer = await analysedViewer();
      try {
        await viewer.selectLoadCase(101);
        // Automatic until a user chooses one, and kept after.
        assert.equal(viewer.getResultsState().scale, "auto");
        assert.equal(viewer.renderer.getDeformation().automatic, true);
        viewer.setDeformationScale(100);
        assert.equal(viewer.renderer.getDeformation().automatic, false);
        assert.equal(viewer.renderer.getDeformation().scale, 100);

        viewer.toggleAnimation();
        assert.equal(viewer.getResultsState().playing, true);
        assert.equal(viewer.renderer.getAnimation().running, true);
        viewer.toggleAnimation();
        assert.equal(viewer.renderer.getAnimation().running, false);
        // No frame advanced between these clicks, so Pause keeps the full shape
        // which was displayed when Play began.
        assert.equal(viewer.renderer.getDeformation().phase, 1);

        viewer.toggleColorByDisplacement();
        assert.equal(viewer.renderer.colorByDisplacement, true);

        // Only what differs from the default is written down.
        assert.deepEqual(viewer.activeGraphic.results, {
          loadCaseId: 101,
          scale: 100,
          cyclePosition: 0.5,
          colorByDisplacement: true,
        });
      } finally {
        viewer.destroy();
      }
    });

    it("narrows the model and says so in the graphic", async () => {
      const viewer = await analysedViewer();
      try {
        const fill = viewer.renderer.pickables.find(
          (mesh) => mesh.userData.gravissColorKey === "element",
        );
        const id = viewer.addRule({ sign: "+", type: "@number", text: "1" });
        assert.equal(fill.count, 1);
        assert.deepEqual(viewer.activeGraphic.filter, {
          rules: [{ sign: "+", type: "@number", text: "1" }],
        });

        // Half an expression is not an expression yet, so the model stays where
        // it was rather than emptying while a user is still typing.
        viewer.updateRule(id, { text: "1-" });
        assert.equal(fill.count, 1);
        assert.equal(viewer.getFilterState().rules[0].text, "1");

        viewer.updateRule(id, { type: "group", text: "2" });
        assert.equal(fill.count, 1);
        assert.deepEqual(viewer.activeGraphic.filter, {
          rules: [{ sign: "+", type: "group", text: "2" }],
        });
        assert.deepEqual(viewer.elementCounts().get("beam"), { total: 2, shown: 1 });

        viewer.clearFilter();
        assert.equal(fill.count, 2);
        assert.equal("filter" in viewer.activeGraphic, false);
      } finally {
        viewer.destroy();
      }
    });

    it("gives each graphic its own case, its own scale and its own filter", async () => {
      const viewer = await analysedViewer();
      try {
        await viewer.selectLoadCase(101);
        viewer.setDeformationScale(50);
        viewer.addRule({ sign: "+", type: "@number", text: "1" });

        viewer.addGraphic();
        assert.equal(viewer.getResultsState().loadCaseId, null);
        assert.deepEqual(viewer.getFilterState().rules, []);
        assert.equal(viewer.renderer.getDeformation().result, null);
        await viewer.selectLoadCase(192);
        viewer.addRule({ sign: "+", type: "@number", text: "2" });

        viewer.activateGraphic(0);
        await conditionPromise(
          () => viewer.result?.loadCaseId === 101,
          "the first graphic's own case to come back",
        );
        assert.equal(viewer.getResultsState().scale, 50);
        assert.deepEqual(
          viewer.getFilterState().rules.map(({ text }) => text),
          ["1"],
        );
        // Coming back to a graphic is looking at it, not changing it.
        assert.equal(viewer.activeGraphic.results.loadCaseId, 101);
      } finally {
        viewer.destroy();
      }
    });
  });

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
    const viewer = mainModule.createViewer(new TestSession(model), { title: model.title });
    globalThis.attachToDOM(viewer.element);
    try {
      const failure = viewer.element.querySelector(".graviss-error");
      await conditionPromise(
        () => viewer.renderer != null || !failure.hidden,
        "the Three.js scene to initialize",
      );
      if (!viewer.renderer) {
        assert.fail(viewer.element.querySelector(".graviss-error-message").textContent);
        return;
      }
      const renderer = viewer.renderer;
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
      assert.ok(placement.bendLength.array[0] === 0);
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
      assert.ok(renderer.bendFactor.value === 0);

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
    const viewer = mainModule.createViewer(new TestSession(model), { title: model.title });
    globalThis.attachToDOM(viewer.element);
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
    const item = await lumine.workspace.open(MAIN_EXAMPLE_URI, { searchAllPanes: true });
    await conditionPromise(() => item.renderer != null, "the Three.js scene to initialize");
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

  it("reads the model as a field when asked, and as a structure otherwise", async () => {
    const model = {
      id: "coloured",
      title: "Coloured",
      format: "Spec fixture",
      createGeometry: () => ({
        nodes: [
          { id: 1, x: 0, y: 0, z: 0 },
          { id: 2, x: 6, y: 0, z: 0 },
          { id: 3, x: 12, y: 0, z: 0 },
        ],
        elements: [
          { id: "B1", kind: "beam", nodeIds: [1, 2], sectionId: "R" },
          { id: "B2", kind: "beam", nodeIds: [2, 3], sectionId: "R" },
        ],
        sections: [{ id: "R", shape: { kind: "rectangle", width: 0.2, height: 0.4 } }],
        supports: [],
      }),
    };
    const viewer = mainModule.createViewer(new TestSession(model), { title: model.title });
    globalThis.attachToDOM(viewer.element);
    try {
      const failure = viewer.element.querySelector(".graviss-error");
      await conditionPromise(
        () => viewer.renderer != null || !failure.hidden,
        "the Three.js scene to initialize",
      );
      if (!viewer.renderer) {
        assert.fail(viewer.element.querySelector(".graviss-error-message").textContent);
        return;
      }
      const renderer = viewer.renderer;
      const fill = renderer.pickables.find((m) => m.userData.gravissColorKey === "element");
      const of = (id) => {
        const index = fill.userData.gravissEntities.findIndex((entity) => entity.id === id);
        const at = fill.userData.gravissEntityRanges[index].start * 3;
        return Array.from(fill.instanceColor.array.slice(at, at + 3));
      };
      const expectColor = (actual, expected) => {
        expected.forEach((channel, index) => assert.ok(isCloseTo(actual[index], channel, 6)));
      };
      const structure = of("B1");

      // A model with nothing to read is still read as a structure, whatever the
      // switch says.
      assert.equal(renderer.setColorByDisplacement(true), true);
      assert.equal(renderer.colorScaleRange(), null);
      assert.deepEqual(of("B1"), structure);

      // Only the far end moves, so the two elements cannot be the same colour.
      renderer.setResult({
        kind: "displacement",
        loadCaseId: 1,
        components: 3,
        nodes: { ids: [2, 3], values: [0, 0, -0.005, 0, 0, -0.02] },
        extent: 0.02,
      });
      assert.deepEqual(renderer.colorScaleRange(), { min: 0, max: 0.02 });
      assert.deepEqual(of("B1"), [0, 0.25, 2]);
      assert.deepEqual(of("B2"), [0.25, 1, 2]);
      // The existing instance-colour attribute carries the two end values and
      // a field marker. The shader samples the shared ramp between them, which
      // avoids another vertex attribute on already full WebGL layouts.
      assert.equal(fill.material.customProgramCacheKey(), "graviss-bend-displacement-field");

      // The phase moves the whole field at once, so it changes no colour.
      const painted = of("B2");
      renderer.setDeformationPhase(0.25);
      renderer.refreshInstanceColors();
      assert.deepEqual(of("B2"), painted);

      // A selection still says what is selected, and dropping it restores the
      // two-end field rather than its former constant average.
      renderer.setSelected({
        type: "element",
        entity: fill.userData.gravissEntities[1],
        entityIndex: 1,
        instanceId: 1,
        object: fill,
      });
      expectColor(of("B2"), renderer.colors.selected.toArray());
      renderer.setSelected(null);
      assert.deepEqual(of("B2"), painted);

      // Centreline mode interpolates the same field into its vertex colours.
      renderer.setSectionRendering(false);
      const lineColors = renderer.memberLines.geometry.getAttribute("color");
      const firstRange = renderer.memberLines.userData.gravissEntityRanges[0];
      expectColor(
        Array.from(lineColors.array.slice(firstRange.start * 3, firstRange.start * 3 + 3)),
        sampleColorScale(0),
      );
      expectColor(
        Array.from(lineColors.array.slice(firstRange.start * 3 + 3, firstRange.start * 3 + 6)),
        sampleColorScale(0.25),
      );

      renderer.setColorByDisplacement(false);
      renderer.setSectionRendering(true);
      const rebuilt = renderer.pickables.find(
        (mesh) => mesh.userData.gravissColorKey === "element",
      );
      assert.deepEqual(Array.from(rebuilt.instanceColor.array.slice(0, 3)), structure);
    } finally {
      viewer.destroy();
    }
  });

  it("interpolates displacement colours with the shell shape functions", async () => {
    const model = {
      id: "shell-field",
      title: "Shell field",
      format: "Spec fixture",
      createGeometry: () => ({
        nodes: [
          { id: 1, x: 0, y: 0, z: 0 },
          { id: 2, x: 2, y: 0, z: 0 },
          { id: 3, x: 2, y: 2, z: 0 },
          { id: 4, x: 0, y: 2, z: 0 },
        ],
        elements: [{ id: "Q1", kind: "shell", nodeIds: [1, 2, 3, 4] }],
        sections: [],
        supports: [],
      }),
    };
    const viewer = mainModule.createViewer(new TestSession(model), { title: model.title });
    globalThis.attachToDOM(viewer.element);
    try {
      await conditionPromise(() => viewer.renderer != null, "the shell field to initialize");
      const renderer = viewer.renderer;
      renderer.setResult({
        kind: "displacement",
        loadCaseId: 1,
        components: 3,
        nodes: {
          ids: [1, 2, 3, 4],
          values: [0, 0, 0, 0.25, 0, 0, 0.5, 0, 0, 1, 0, 0],
        },
        extent: 1,
      });
      renderer.setColorByDisplacement(true);

      const shell = renderer.meshes.shells;
      const colors = shell.geometry.getAttribute("color");
      const displacement = shell.geometry.getAttribute("gravissDisplacement");
      const colorAt = (vertex) => Array.from(colors.array.slice(vertex * 3, vertex * 3 + 3));
      const expectColor = (actual, expected) => {
        expected.forEach((channel, index) => assert.ok(isCloseTo(actual[index], channel, 6)));
      };
      assert.deepEqual(Array.from(displacement.array.slice(0, 4)), [0, 0.25, 0.5, 1]);
      // The fifth Q4 vertex is the natural centre: four equal shape-function
      // weights, hence one quarter of the four nodal scalar values. The scalar
      // reaches the fragment shader before the ramp is sampled, so a blue-red
      // span still passes through cyan, green and yellow rather than purple.
      assert.ok(isCloseTo(displacement.getX(4), (0 + 0.25 + 0.5 + 1) / 4, 6));
      assert.equal(shell.material.customProgramCacheKey(), "graviss-shell-displacement-field");

      const entity = shell.userData.gravissEntities[0];
      renderer.setSelected({
        type: "element",
        entity,
        entityIndex: 0,
        instanceId: 0,
        object: shell,
      });
      assert.equal(displacement.getX(4), -1);
      expectColor(colorAt(4), renderer.colors.selected.toArray());
      renderer.setSelected(null);
      assert.ok(isCloseTo(displacement.getX(4), (0 + 0.25 + 0.5 + 1) / 4, 6));
    } finally {
      viewer.destroy();
    }
  });

  it("moves the model by a displacement field, and puts it back exactly", async (testContext) => {
    const model = {
      id: "deformed",
      title: "Deformed",
      format: "Spec fixture",
      createGeometry: () => ({
        nodes: [
          { id: 1, x: 0, y: 0, z: 0 },
          { id: 2, x: 6, y: 0, z: 0 },
          { id: 3, x: 12, y: 0, z: 0 },
        ],
        elements: [
          { id: "B1", kind: "beam", nodeIds: [1, 2], sectionId: "R" },
          { id: "B2", kind: "beam", nodeIds: [2, 3], sectionId: "R" },
        ],
        sections: [{ id: "R", shape: { kind: "rectangle", width: 0.2, height: 0.4 } }],
        supports: [],
      }),
    };
    const viewer = mainModule.createViewer(new TestSession(model), { title: model.title });
    globalThis.attachToDOM(viewer.element);
    try {
      const failure = viewer.element.querySelector(".graviss-error");
      await conditionPromise(
        () => viewer.renderer != null || !failure.hidden,
        "the Three.js scene to initialize",
      );
      if (!viewer.renderer) {
        assert.fail(viewer.element.querySelector(".graviss-error-message").textContent);
        return;
      }
      const renderer = viewer.renderer;
      const fill = renderer.pickables.find((m) => m.userData.gravissColorKey === "element");
      const rest = Float32Array.from(fill.instanceMatrix.array);
      const restNodes = Float32Array.from(renderer.nodePositions);

      // The middle node sags a hundredth of a metre.
      const deformation = renderer.setResult({
        kind: "displacement",
        loadCaseId: 1,
        components: 3,
        nodes: { ids: [2], values: [0, 0, -0.01] },
        extent: 0.01,
      });

      // It picks its own scale, aiming the largest displacement at a fraction
      // of the model rather than at its true size.
      assert.equal(deformation.automatic, true);
      assert.ok(deformation.scale > 1);

      // Both members moved, because both meet that node.
      assert.notDeepEqual(Array.from(fill.instanceMatrix.array), Array.from(rest));
      const sagged = renderer.nodePositions[1 * 3 + 2];
      assert.ok(sagged < 0);
      assert.ok(isCloseTo(sagged, -0.01 * deformation.scale, 6));
      // The records the shells and the symbols read say the same thing as the
      // flat array the members read; two shapes of one answer.
      assert.ok(isCloseTo(renderer.drawnNodes[1].z, sagged, 6));
      // And the ends did not move at all.
      assert.equal(renderer.nodePositions[0], restNodes[0]);

      // Hidden marks do not rewrite thousands of instance matrices on every
      // frame. Revealing them catches them up once to the phase that is current
      // then, so the optimisation can never expose stale positions.
      renderer.setVisibility("nodes", false);
      const placeNodeSymbols = testContext.mock.method(renderer, "placeNodeSymbols");
      const nodeIndex = testContext.mock.method(renderer, "nodeIndex");
      renderer.setDeformationPhase(0.5);
      assert.equal(placeNodeSymbols.mock.callCount(), 0);
      assert.equal(nodeIndex.mock.callCount(), 0);
      renderer.setVisibility("nodes", true);
      assert.equal(placeNodeSymbols.mock.callCount(), 1);
      const nodeMatrix = new renderer.THREE.Matrix4();
      const nodePosition = new renderer.THREE.Vector3();
      renderer.nodeMesh.getMatrixAt(1, nodeMatrix);
      nodePosition.setFromMatrixPosition(nodeMatrix);
      assert.ok(isCloseTo(nodePosition.z, renderer.nodePositions[1 * 3 + 2], 6));
      renderer.setVisibility("nodes", false);

      // A scale of zero is the undeformed model, bit for bit — which is how a
      // user checks what moved against what did not.
      renderer.setDeformationScale(0);
      assert.deepEqual(Array.from(renderer.nodePositions), Array.from(restNodes));
      assert.deepEqual(Array.from(fill.instanceMatrix.array), Array.from(rest));

      // A phase runs the same field part of the way, and a negative one runs it
      // the other way — which is what a mode shape needs.
      renderer.setDeformationScale(100);
      renderer.setDeformationPhase(1);
      const up = renderer.nodePositions[1 * 3 + 2];
      renderer.setDeformationPhase(-1);
      assert.ok(isCloseTo(renderer.nodePositions[1 * 3 + 2], -up, 6));

      // Dropping the result puts it back for good.
      renderer.setResult(null);
      assert.deepEqual(Array.from(renderer.nodePositions), Array.from(restNodes));
    } finally {
      viewer.destroy();
    }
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
    const item = mainModule.createViewer(session, { title: "Ineffective" });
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

  it("opens a planar model on its own plane, with its grid behind it", async () => {
    // The shell fixture is a slab in the model's x-y plane, and a model that
    // lies in a plane has nothing to see from anywhere but face on.
    const item = mainModule.createViewer(new TestSession(SHELL_MODEL), {
      title: SHELL_MODEL.title,
    });
    globalThis.attachToDOM(item.element);
    try {
      await conditionPromise(() => item.renderer != null, "the Three.js scene to initialize");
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
    const item = mainModule.createViewer(new TestSession(FRAME_MODEL), {
      title: FRAME_MODEL.title,
    });
    globalThis.attachToDOM(item.element);
    try {
      await conditionPromise(() => item.renderer != null, "the Three.js scene to initialize");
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
    const item = await lumine.workspace.open(MAIN_EXAMPLE_URI, { searchAllPanes: true });
    await conditionPromise(() => item.renderer != null, "the Three.js scene to initialize");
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
    const item = await lumine.workspace.open(MAIN_EXAMPLE_URI, { searchAllPanes: true });
    await conditionPromise(() => item.renderer != null, "the Three.js scene to initialize");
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
    assert.ok(renderer.setSymbolSize(-3) === 0);

    // And a size of nothing puts every mark away, whatever its own switch says.
    assert.ok(renderer.setSymbolSize(0) === 0);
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

  it("tapers an area element that is thicker at one corner than another", async () => {
    // SOFiSTiK stores a thickness per corner, so a slab that tapers across
    // itself is one element rather than a stack of them. Drawn from a single
    // number the whole plate would be parallel plates of the first corner's
    // thickness, which is neither what it is nor where it is.
    const model = {
      id: "tapered",
      title: "Tapered slab",
      format: "Spec fixture",
      createGeometry: () => ({
        nodes: [
          { id: 1, x: 0, y: 0, z: 0 },
          { id: 2, x: 1, y: 0, z: 0 },
          { id: 3, x: 1, y: 1, z: 0 },
          { id: 4, x: 0, y: 1, z: 0 },
        ],
        elements: [
          { id: 1, kind: "shell", nodeIds: [1, 2, 3, 4], thickness: [0.2, 0.2, 0.6, 0.6] },
        ],
        sections: [],
        supports: [],
      }),
    };
    const viewer = mainModule.createViewer(new TestSession(model), { title: model.title });
    globalThis.attachToDOM(viewer.element);
    try {
      const failure = viewer.element.querySelector(".graviss-error");
      await conditionPromise(
        () => viewer.renderer != null || !failure.hidden,
        "the Three.js scene to initialize",
      );
      if (!viewer.renderer) {
        assert.fail(viewer.element.querySelector(".graviss-error-message").textContent);
        return;
      }
      const renderer = viewer.renderer;
      const bounds = new renderer.THREE.Box3().setFromObject(renderer.meshes.shells);
      // Half of the thickest corner either side of the plane the nodes are on.
      assert.ok(isCloseTo(bounds.min.z, -0.3, 5));
      assert.ok(isCloseTo(bounds.max.z, 0.3, 5));

      // The thin end is thin: no vertex out there reaches the thick end's face.
      const position = renderer.meshes.shells.geometry.getAttribute("position");
      let thinnest = 0;
      for (let index = 0; index < position.count; index += 1) {
        if (position.getY(index) < 0.5)
          thinnest = Math.max(thinnest, Math.abs(position.getZ(index)));
      }
      assert.ok(isCloseTo(thinnest, 0.1, 5));
    } finally {
      viewer.destroy();
    }
  });

  it("extrudes every part of a composed section", async () => {
    const item = await lumine.workspace.open(MAIN_EXAMPLE_URI, { searchAllPanes: true });
    await conditionPromise(() => item.renderer != null, "the Three.js scene to initialize");
    const renderer = item.renderer;
    const plate = [
      [-1, -0.12],
      [1, -0.12],
      [1, 0],
      [-1, 0],
    ];
    const web = [
      [-0.13, 0],
      [0.13, 0],
      [0.16, 0.72],
      [-0.16, 0.72],
    ];
    const single = renderer.createSectionGeometry({ kind: "polygon", points: plate });
    const composed = renderer.createSectionGeometry({
      kind: "polygon",
      parts: [{ points: plate }, { points: web }],
    });
    // Both areas are in the one extrusion, so the composed section carries
    // more geometry than either area alone — a section that kept only its
    // last area was the bug this pins.
    assert.ok(single.getAttribute("position").count > 0);
    assert.ok(composed.getAttribute("position").count > single.getAttribute("position").count);
    single.dispose();
    composed.dispose();
  });

  it("keeps neighbouring scalar thicknesses and offsets exact", async () => {
    // Two elements sharing nodes may intentionally have different ranges. A
    // scalar belongs to its own element; only explicit per-node lists describe
    // a taper and authorise interpolation.
    const model = {
      id: "stepped",
      title: "Stepped plates",
      format: "Spec fixture",
      createGeometry: () => ({
        nodes: [
          { id: 1, x: 0, y: 0, z: 0 },
          { id: 2, x: 1, y: 0, z: 0 },
          { id: 3, x: 2, y: 0, z: 0 },
          { id: 4, x: 0, y: 1, z: 0 },
          { id: 5, x: 1, y: 1, z: 0 },
          { id: 6, x: 2, y: 1, z: 0 },
        ],
        elements: [
          { id: "A", kind: "shell", nodeIds: [1, 2, 5, 4], thickness: 0.2, offset: 0.1 },
          { id: "B", kind: "shell", nodeIds: [2, 3, 6, 5], thickness: 0.4, offset: 0.2 },
        ],
        sections: [],
        supports: [],
      }),
    };
    const viewer = mainModule.createViewer(new TestSession(model), { title: model.title });
    globalThis.attachToDOM(viewer.element);
    try {
      const failure = viewer.element.querySelector(".graviss-error");
      await conditionPromise(
        () => viewer.renderer != null || !failure.hidden,
        "the Three.js scene to initialize",
      );
      if (!viewer.renderer) {
        assert.fail(viewer.element.querySelector(".graviss-error-message").textContent);
        return;
      }
      const renderer = viewer.renderer;
      const position = renderer.meshes.shells.geometry.getAttribute("position");
      const seam = [];
      for (let index = 0; index < position.count; index += 1) {
        if (Math.abs(position.getX(index) - 1) < 1e-6) seam.push(position.getZ(index));
      }
      // Both elements sit on their nodes, while their far faces remain at the
      // two values they declared. The shared edge is a real step, not a mean.
      assert.ok(seam.length > 0);
      assert.ok(isCloseTo(Math.min(...seam), 0, 5));
      assert.ok(isCloseTo(Math.max(...seam), 0.4, 5));
      assert.equal(
        seam.some((z) => Math.abs(z - 0.2) < 1e-3),
        true,
      );
      assert.equal(
        seam.some((z) => Math.abs(z - 0.4) < 1e-3),
        true,
      );

      // The corners nothing is shared with keep their own element's numbers.
      const box = new renderer.THREE.Box3().setFromObject(renderer.meshes.shells);
      assert.ok(isCloseTo(box.max.z, 0.4, 5));
      assert.ok(isCloseTo(box.min.z, 0, 5));
    } finally {
      viewer.destroy();
    }
  });

  it("does not average thickness or directors across a folded shell corner", async () => {
    const model = {
      id: "folded-thickness",
      title: "Folded thickness",
      format: "Spec fixture",
      createGeometry: () => ({
        nodes: [
          { id: 1, x: 0, y: 0, z: 0 },
          { id: 2, x: 1, y: 0, z: 0 },
          { id: 3, x: 1, y: 1, z: 0 },
          { id: 4, x: 0, y: 1, z: 0 },
          { id: 5, x: 0, y: 0, z: 1 },
          { id: 6, x: 1, y: 0, z: 1 },
        ],
        elements: [
          { id: "floor", kind: "shell", nodeIds: [1, 2, 3, 4], thickness: 0.2 },
          { id: "wall", kind: "shell", nodeIds: [1, 5, 6, 2], thickness: 0.6 },
        ],
        sections: [],
        supports: [],
      }),
    };
    const viewer = mainModule.createViewer(new TestSession(model), { title: model.title });
    globalThis.attachToDOM(viewer.element);
    try {
      await conditionPromise(() => viewer.renderer != null, "the folded shell to initialize");
      const [floor, wall] = viewer.renderer.shellState.prepared;
      // Sharing nodes does not make perpendicular surfaces one taper. Each
      // keeps its declared range and its own director at the fold.
      assert.ok(isCloseTo(floor.half[0], 0.1, 6));
      assert.ok(isCloseTo(floor.half[1], 0.1, 6));
      assert.ok(isCloseTo(wall.half[0], 0.3, 6));
      assert.ok(isCloseTo(wall.half[3], 0.3, 6));
      assert.ok(isCloseTo(floor.normals[0].x, 0, 6));
      assert.ok(isCloseTo(floor.normals[0].y, 0, 6));
      assert.ok(isCloseTo(floor.normals[0].z, 1, 6));
      assert.ok(isCloseTo(wall.normals[0].x, 0, 6));
      assert.ok(isCloseTo(wall.normals[0].y, 1, 6));
      assert.ok(isCloseTo(wall.normals[0].z, 0, 6));
    } finally {
      viewer.destroy();
    }
  });

  it("extrudes a warped quad along each corner's own normal", async () => {
    // A quad's four base nodes need not lie on one plane. Displacing every
    // corner along one element normal flattens the extrusion onto the plane of
    // the first three corners, which is a different element than the one the
    // mesh describes.
    const model = {
      id: "warped",
      title: "Warped quad",
      format: "Spec fixture",
      createGeometry: () => ({
        nodes: [
          { id: 1, x: 0, y: 0, z: 0 },
          { id: 2, x: 1, y: 0, z: 0 },
          { id: 3, x: 1, y: 1, z: 1 },
          { id: 4, x: 0, y: 1, z: 0 },
        ],
        elements: [{ id: 1, kind: "shell", nodeIds: [1, 2, 3, 4], thickness: 0.2 }],
        sections: [],
        supports: [],
      }),
    };
    const viewer = mainModule.createViewer(new TestSession(model), { title: model.title });
    globalThis.attachToDOM(viewer.element);
    try {
      const failure = viewer.element.querySelector(".graviss-error");
      await conditionPromise(
        () => viewer.renderer != null || !failure.hidden,
        "the Three.js scene to initialize",
      );
      if (!viewer.renderer) {
        assert.fail(viewer.element.querySelector(".graviss-error-message").textContent);
        return;
      }
      const renderer = viewer.renderer;
      // The normal at the lifted corner, from the two edges meeting there.
      const lifted = { x: 1, y: 1, z: 1 };
      const next = { x: 0, y: 1, z: 0 };
      const previous = { x: 1, y: 0, z: 0 };
      const a = [next.x - lifted.x, next.y - lifted.y, next.z - lifted.z];
      const b = [previous.x - lifted.x, previous.y - lifted.y, previous.z - lifted.z];
      const cross = [
        a[1] * b[2] - a[2] * b[1],
        a[2] * b[0] - a[0] * b[2],
        a[0] * b[1] - a[1] * b[0],
      ];
      const length = Math.hypot(...cross);
      const expected = {
        x: lifted.x + (cross[0] / length) * 0.1,
        y: lifted.y + (cross[1] / length) * 0.1,
        z: lifted.z + (cross[2] / length) * 0.1,
      };
      const position = renderer.meshes.shells.geometry.getAttribute("position");
      let found = false;
      for (let index = 0; index < position.count; index += 1) {
        if (
          Math.abs(position.getX(index) - expected.x) < 1e-4 &&
          Math.abs(position.getY(index) - expected.y) < 1e-4 &&
          Math.abs(position.getZ(index) - expected.z) < 1e-4
        ) {
          found = true;
          break;
        }
      }
      assert.equal(found, true);
    } finally {
      viewer.destroy();
    }
  });

  it("draws an area element where it sits, not where its nodes are", async () => {
    // A SOFiSTiK quad can be eccentric: a slab meshed at its top face, a deck
    // sitting on beams. The nodes stay where the analysis put them, so the
    // element has to carry the offset itself — nodes are shared between
    // elements that offset differently and cannot be moved for one of them.
    const square = [
      { id: 1, x: 0, y: 0, z: 0 },
      { id: 2, x: 1, y: 0, z: 0 },
      { id: 3, x: 1, y: 1, z: 0 },
      { id: 4, x: 0, y: 1, z: 0 },
    ];
    const model = {
      id: "offset-quad",
      title: "Offset quad",
      format: "Spec fixture",
      createGeometry: () => ({
        nodes: square,
        // Wound counter-clockwise in the XY plane, so the element normal is +Z
        // and a positive offset lifts it.
        elements: [
          {
            id: 1,
            kind: "shell",
            nodeIds: [1, 2, 3, 4],
            thickness: 0.2,
            offset: 0.5,
            localAxes: { x: [1, 0, 0], y: [0, 1, 0], z: [0, 0, 1] },
          },
        ],
        sections: [],
        supports: [],
      }),
    };
    const viewer = mainModule.createViewer(new TestSession(model), { title: model.title });
    globalThis.attachToDOM(viewer.element);
    try {
      const failure = viewer.element.querySelector(".graviss-error");
      await conditionPromise(
        () => viewer.renderer != null || !failure.hidden,
        "the Three.js scene to initialize",
      );
      if (!viewer.renderer) {
        assert.fail(viewer.element.querySelector(".graviss-error-message").textContent);
        return;
      }
      const renderer = viewer.renderer;
      // The triads are asked for up front, because they are rebuilt lazily: a
      // model that moves every frame must not dispose and rebuild a geometry
      // nobody is looking at, so the rebuild is owed until they are shown.
      renderer.setVisibility("localAxes", true);
      const bounds = new renderer.THREE.Box3().setFromObject(renderer.meshes.shells);
      // Half the thickness either side of a mid-surface half a metre up. Six
      // places, because positions are held in a Float32Array.
      assert.ok(isCloseTo(bounds.min.z, 0.4, 6));
      assert.ok(isCloseTo(bounds.max.z, 0.6, 6));
      // Only along the normal: the element keeps the footprint its nodes gave it.
      assert.ok(isCloseTo(bounds.min.x, 0, 6));
      assert.ok(isCloseTo(bounds.max.x, 1, 6));

      // Without sections the element is not a body but the analysis surface
      // itself, and that surface is where the nodes are: drawn eccentric it
      // would hang half a thickness clear of the supports, springs and
      // couplings that meet it at those nodes — which is how main-2's deck
      // floated over its own bearings.
      renderer.setSectionRendering(false);
      const flat = new renderer.THREE.Box3().setFromObject(renderer.meshes.shells);
      assert.ok(isCloseTo(flat.min.z, 0, 6));
      assert.ok(isCloseTo(flat.max.z, 0, 6));

      // The mesh lines follow whichever surface is drawn.
      assert.equal(renderer.meshes.shells.visible, true);

      // So does the local-axis triad: the node plane here, the body when the
      // sections come back — left behind either way, it marks a plane rather
      // than the element.
      assert.ok(isCloseTo(renderer.elementCenter(renderer.geometry.elements[0]).z, 0, 9));
      assert.ok(isCloseTo(renderer.localAxes.geometry.getAttribute("position").getZ(0), 0, 6));
      renderer.setSectionRendering(true);
      const centre = renderer.elementCenter(renderer.geometry.elements[0]);
      assert.ok(isCloseTo(centre.z, 0.5, 9));
      assert.ok(isCloseTo(centre.x, 0.5, 9));
      assert.ok(isCloseTo(renderer.localAxes.geometry.getAttribute("position").getZ(0), 0.5, 6));
      assert.ok(isCloseTo(renderer.elementNormal(renderer.geometry.elements[0]).z, 1, 9));
    } finally {
      viewer.destroy();
    }
  });

  it("opens a hand-written document that repeats a graphic name", async () => {
    // The reported failure: a file written by hand names two graphics the same
    // and the whole document was refused, with the error thrown out of the
    // opener where nothing caught it, so clicking the file did nothing at all.
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), "graviss-by-hand-"));
    const viewPath = path.join(directory, "model.grv");
    fs.writeFileSync(
      viewPath,
      JSON.stringify({
        graphics: [
          { id: "overview", title: "First" },
          { id: "overview", title: "Second" },
        ],
        activeGraphic: "overview",
      }),
    );
    const providerDisposable = mainModule.consumeGravissSource({
      id: "by-hand",
      createSession: ({ filePath }) =>
        filePath === viewPath ? new TestSession(MAIN_EXAMPLE) : null,
    });
    let item;
    try {
      item = await lumine.workspace.open(viewPath, { searchAllPanes: true });
      assert.equal(item instanceof GravissView, true);
      await conditionPromise(() => item.renderer != null, "the hand-written view to load");
      // A graphic is where it is, so both survive; the repeated alias picks the
      // first one wearing it, which is an answer rather than a refusal.
      assert.deepEqual(
        item.graphics.map(({ title }) => title),
        ["First", "Second"],
      );
      assert.ok(item.activeGraphicIndex === 0);
      // Nothing was posed, so the model is framed rather than restored, and the
      // file is left exactly as it was written.
      assert.equal(item.usesFittedCamera(), true);
      assert.equal(item.getFileState(), "unmodified");
    } finally {
      if (item) {
        const pane = lumine.workspace.paneForItem(item);
        if (pane) await pane.destroyItem(item, true);
        else item.destroy();
      }
      providerDisposable.dispose();
      await lumine.fileWatchClient.settlePendingTeardown();
      await fs.promises.rm(directory, {
        recursive: true,
        force: true,
        maxRetries: 20,
        retryDelay: 50,
      });
    }
  });

  it("loads a pane restored before its source package registered", async () => {
    // What restoring a window does: the panes are rebuilt first and the
    // packages' services are wired afterwards, so the viewer is built while
    // nothing can source it.
    sourceProviderDisposable.dispose();
    const restored = mainModule.deserialize({ uri: MAIN_EXAMPLE_URI });
    assert.notEqual(restored, null);
    const error = restored.element.querySelector(".graviss-error");
    await conditionPromise(() => !error.hidden, "the missing source to be reported");
    assert.match(error.querySelector(".graviss-error-message").textContent, /No source provider/);
    assert.equal(restored.renderer, null);

    // The provider arrives moments later, and the pane that was waiting on it
    // loads without being closed and opened again.
    const unresolved = restored.session;
    sourceProviderDisposable = mainModule.consumeGravissSource({
      id: "spec-models",
      createSession({ filePath }) {
        const model = TEST_MODELS.find(({ viewDocumentPath }) => viewDocumentPath === filePath);
        return model ? new TestSession(model) : null;
      },
    });
    await conditionPromise(() => restored.renderer != null, "the restored pane to load");
    assert.equal(error.hidden, true);
    assert.notEqual(restored.session, unresolved);
    // The placeholder is closed behind it rather than left holding on.
    assert.equal(unresolved.disposed, true);

    // The camera the document held is what it comes back at, which is the
    // reason for reloading the pane rather than replacing it.
    assert.equal(restored.renderer.captureCameraState().projection, "perspective");
    restored.destroy();
  });

  it("opens a model source with a different basename from the error pane", async (testContext) => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), "graviss-open-source-"));
    const viewPath = path.join(directory, "[v] model.grv");
    const sourcePath = path.join(directory, "[c] main.cdb");
    fs.writeFileSync(viewPath, "{}\n");
    fs.writeFileSync(sourcePath, "");
    let createdSession = null;
    const createSession = testContext.mock.fn(({ viewDocument, filePath }) => {
      const source = viewDocument.getData().source;
      if (
        filePath !== viewPath ||
        typeof source !== "string" ||
        path.resolve(path.dirname(filePath), source) !== sourcePath
      ) {
        return null;
      }
      createdSession = new TestSession(MAIN_EXAMPLE);
      return createdSession;
    });
    const registration = mainModule.consumeGravissSource({
      id: "spec-manual-source",
      createSession,
    });
    let viewer = null;

    try {
      viewer = await lumine.workspace.open(viewPath, { searchAllPanes: true });
      await viewer.viewDocument.whenWatcherReady();
      const error = viewer.element.querySelector(".graviss-error");
      await conditionPromise(() => !error.hidden, "the missing source to be reported");
      const unresolved = viewer.session;
      const open = error.querySelector('[data-action="open-model-source"]');
      const dialogResult = {
        canceled: false,
        filePaths: [sourcePath],
      };
      const showOpenDialog = testContext.mock.method(
        lumine.window,
        "showOpenDialog",
        async () => dialogResult,
      );

      assert.equal(open.textContent, "Open");
      assert.equal(open.dataset.command, "graviss:open-model-source");
      assert.deepEqual(await viewer.dispatchCommand(open.dataset.command), [true]);
      await conditionPromise(() => viewer.renderer != null, "the manually chosen source to load");

      assert.ok(
        showOpenDialog.mock.calls.some((call) =>
          isDeepStrictEqual(call.arguments, [
            {
              title: "Open FEM Model Source",
              defaultPath: directory,
              properties: ["openFile"],
            },
          ]),
        ),
      );
      assert.equal(createSession.mock.callCount(), 2);
      assert.equal(viewer.session, createdSession);
      assert.notEqual(viewer.session, unresolved);
      assert.equal(unresolved.disposed, true);
      assert.equal(error.hidden, true);
      assert.deepEqual(viewer.viewDocument.getStoredData(), { source: "[c] main.cdb" });
      assert.deepEqual(JSON.parse(viewer.viewDocument.getSourceBuffer().getText()), {
        source: "[c] main.cdb",
      });
      assert.equal(viewer.getFileState(), "modified");

      const selectedSession = viewer.session;
      assert.equal(viewer.undo(), true);
      const undoneSession = viewer.session;
      assert.notEqual(undoneSession, selectedSession);
      assert.equal(selectedSession.disposed, true);
      assert.equal(viewer.renderer, null);
      assert.deepEqual(viewer.viewDocument.getStoredData(), {});
      assert.equal(viewer.getFileState(), "unmodified");

      assert.equal(viewer.redo(), true);
      assert.notEqual(viewer.session, undoneSession);
      assert.equal(undoneSession.disposed, true);
      assert.deepEqual(viewer.viewDocument.getStoredData(), { source: "[c] main.cdb" });
      assert.equal(viewer.getFileState(), "modified");
    } finally {
      registration.dispose();
      if (viewer) {
        const pane = lumine.workspace.paneForItem(viewer);
        if (pane) await pane.destroyItem(viewer, true);
        else if (!viewer.destroyed) viewer.destroy();
      }
      await lumine.fileWatchClient.settlePendingTeardown();
      await fs.promises.rm(directory, {
        recursive: true,
        force: true,
        maxRetries: 20,
        retryDelay: 50,
      });
    }
  });

  it("leaves an unresolved model alone when opening a source is cancelled", async (testContext) => {
    const directory = fs.mkdtempSync(path.join(os.tmpdir(), "graviss-cancel-source-"));
    const viewPath = path.join(directory, "[v] model.grv");
    fs.writeFileSync(viewPath, "{}\n");
    let viewer = null;

    try {
      viewer = await lumine.workspace.open(viewPath, { searchAllPanes: true });
      await viewer.viewDocument.whenWatcherReady();
      const error = viewer.element.querySelector(".graviss-error");
      await conditionPromise(() => !error.hidden, "the missing source to be reported");
      const unresolved = viewer.session;
      const sourceText = viewer.viewDocument.getSourceBuffer().getText();
      const open = error.querySelector('[data-action="open-model-source"]');
      const dialogResult = {
        canceled: true,
        filePaths: [],
      };
      testContext.mock.method(lumine.window, "showOpenDialog", async () => dialogResult);

      assert.deepEqual(await viewer.dispatchCommand(open.dataset.command), [false]);
      assert.equal(viewer.session, unresolved);
      assert.equal(unresolved.disposed, false);
      assert.equal(viewer.renderer, null);
      assert.equal(error.hidden, false);
      assert.deepEqual(viewer.viewDocument.getStoredData(), {});
      assert.equal(viewer.viewDocument.getSourceBuffer().getText(), sourceText);
      assert.equal(viewer.getFileState(), "unmodified");
    } finally {
      if (viewer) {
        const pane = lumine.workspace.paneForItem(viewer);
        if (pane) await pane.destroyItem(viewer, true);
        else if (!viewer.destroyed) viewer.destroy();
      }
      await lumine.fileWatchClient.settlePendingTeardown();
      await fs.promises.rm(directory, {
        recursive: true,
        force: true,
        maxRetries: 20,
        retryDelay: 50,
      });
    }
  });

  it("leaves a viewer alone when a late provider cannot source it", async () => {
    sourceProviderDisposable.dispose();
    const restored = mainModule.deserialize({ uri: MAIN_EXAMPLE_URI });
    const error = restored.element.querySelector(".graviss-error");
    await conditionPromise(() => !error.hidden, "the missing source to be reported");
    const unresolved = restored.session;

    // A provider that handles nothing here leaves the pane as it was.
    const idle = mainModule.consumeGravissSource({
      id: "spec-handles-nothing",
      createSession: () => null,
    });
    assert.equal(restored.session, unresolved);
    assert.equal(error.hidden, false);
    idle.dispose();

    // One that throws is reported on the pane it was asked about, and not out
    // of the registration that would carry it into another package's activate.
    const angry = mainModule.consumeGravissSource({
      id: "spec-throws",
      createSession() {
        throw new Error("The engineering database is unavailable.");
      },
    });
    assert.match(
      error.querySelector(".graviss-error-message").textContent,
      /database is unavailable/,
    );
    assert.equal(restored.session, unresolved);
    angry.dispose();
    restored.destroy();
  });
});

const { describe, it } = require("node:test");
const { appearanceDefinition } = require("../../lib/appearance");
const { FRAME_MODEL, TestSession } = require("../support/test-model");
const {
  useViewer,
  waitForScene,
  openFrame,
  createFixtureViewer,
} = require("../support/viewer-fixture");
const assert = require("node:assert/strict");
const isCloseTo = require("../support/is-close-to");

describe("Graviss viewer controls", () => {
  const fixture = useViewer({ models: true });

  function normalizedCameraZ(renderer) {
    const position = renderer.camera.position;
    const target = renderer.controls.target;
    const x = position.x - target.x;
    const y = position.y - target.y;
    const z = position.z - target.z;
    return z / Math.hypot(x, y, z);
  }

  function assertScene(item) {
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
  }

  function assertOrientationControls(item) {
    const viewCube = item.element.querySelector(".graviss-view-cube");
    assert.equal(viewCube.dataset.faceTargets, "6");
    assert.equal(viewCube.dataset.edgeTargets, "12");
    assert.equal(viewCube.dataset.cornerTargets, "8");
    assert.equal(viewCube.dataset.selectedView, "");
    const axisGizmo = item.element.querySelector(".graviss-axis-gizmo");
    assert.deepEqual(item.renderer.axes.position.toArray(), [0, 0, 0]);
    assert.equal(axisGizmo.dataset.cameraOrientation, undefined);
    assert.equal(axisGizmo.hidden, true);
    assert.equal(lumine.tooltips.findTooltips(viewCube).length, 1);
  }

  function assertToolbarIcons(toolbar, toolbarButtons) {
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
  }

  function assertToolbar(item) {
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
    assertToolbarIcons(toolbar, toolbarButtons);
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
    assert.equal(
      [...item.element.querySelectorAll("[title]")].every(
        (element) => !element.getAttribute("title"),
      ),
      true,
    );
    return toolbar;
  }

  function assertGraphicButtons(item, toolbar) {
    const previousGraphic = item.element.querySelector('[data-action="previous-graphic"]');
    const nextGraphic = item.element.querySelector('[data-action="next-graphic"]');
    const graphicCounter = item.element.querySelector(".graviss-graphic-counter");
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
    return { previousGraphic, nextGraphic, graphicCounter };
  }

  function assertFrameRateCounter(item) {
    const frameRateCounter = item.element.querySelector(".graviss-fps-counter");
    assert.equal(frameRateCounter.parentElement, item.element.querySelector(".graviss-viewport"));
    assert.equal(frameRateCounter.classList.contains("btn"), false);
    assert.equal(getComputedStyle(frameRateCounter).position, "absolute");
    assert.equal(getComputedStyle(frameRateCounter).top, "12px");
    assert.equal(getComputedStyle(frameRateCounter).left, "12px");
    // The renderer may already have drawn a frame by this point \u2014 whether it
    // has depends on how fast requestAnimationFrame runs in the test window \u2014
    // so the idle reading is asserted from an explicit reset rather than from
    // whatever the meter happens to be showing.
    item.updateFrameRate(null);
    assert.equal(frameRateCounter.textContent, "\u2014 FPS");
    assert.equal(frameRateCounter.dataset.active, "false");
    assert.equal(lumine.tooltips.findTooltips(frameRateCounter).length, 0);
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
  }

  async function selectBackground(item, toolbar) {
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
  }

  it("previews repeated model backgrounds while its picker stays open", async () => {
    const item = createFixtureViewer(fixture.mainModule, FRAME_MODEL);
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
    const item = await lumine.workspace.open(FRAME_MODEL.viewDocumentPath, {
      searchAllPanes: true,
    });
    assert.equal(item instanceof fixture.GravissView, true);
    assert.equal(item.getURI(), FRAME_MODEL.viewDocumentPath);
    assert.equal(item.getTitle(), FRAME_MODEL.title);
    assert.equal(item.getIconName(), "graph");
    assert.partialDeepStrictEqual(item.serialize(), {
      deserializer: "GravissView",
      uri: FRAME_MODEL.viewDocumentPath,
      activeGraphic: 0,
      viewDocument: { filePath: FRAME_MODEL.viewDocumentPath, fileState: "unmodified" },
    });
    assert.equal(item.getPath(), FRAME_MODEL.viewDocumentPath);
    assert.deepEqual(item.getSaveDialogOptions().filters, [
      { name: "Graviss view", extensions: ["grv"] },
    ]);

    await waitForScene(item);
    assertScene(item);
    testContext.mock.method(item.renderer, "pick");
    item.renderer.canvasRenderer.domElement.dispatchEvent(new MouseEvent("pointermove"));
    assert.equal(item.renderer.pick.mock.callCount(), 0);
    assert.equal(item.element.querySelector(".graviss-inspector"), null);
    assert.equal(item.element.querySelector(".graviss-inspector-toggle"), null);
    assert.equal(item.element.querySelector(".graviss-hud"), null);
    assertOrientationControls(item);
    const toolbar = assertToolbar(item);
    const { previousGraphic, nextGraphic, graphicCounter } = assertGraphicButtons(item, toolbar);
    assertFrameRateCounter(item);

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
    await selectBackground(item, toolbar);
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

    const restored = fixture.mainModule.deserialize(item.serialize());
    assert.equal(restored instanceof fixture.GravissView, true);
    assert.equal(restored.getURI(), FRAME_MODEL.viewDocumentPath);
    assert.equal(restored.activeGraphic.title, "Roof plan");
    assert.equal(restored.serialize().activeGraphic, 1);
    assert.equal(restored.getFileState(), "modified");
    restored.destroy();
  });

  it("repaints theme changes immediately and themes the complete view cube", async (testContext) => {
    const item = await openFrame();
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
    const foreground = await lumine.workspace.open(FRAME_MODEL.viewDocumentPath, {
      searchAllPanes: true,
    });
    await conditionPromise(() => foreground.renderer != null, "the foreground model to load");
    const background = fixture.mainModule.createViewer(new TestSession(FRAME_MODEL), {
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
});

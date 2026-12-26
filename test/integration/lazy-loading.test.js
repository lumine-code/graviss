const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const { isDeepStrictEqual } = require("node:util");
const { createRequire } = require("node:module");
const { createRendererLoader } = require("../../lib/renderer-loader");
const { createThreeRuntimeLoader } = require("../../lib/three-runtime");

describe("lazy rendering dependencies", () => {
  it("does not request the renderer module until a model is ready", async (t) => {
    const rendererModule = { GravissRenderer: class {} };
    const importRenderer = t.mock.fn(async () => rendererModule);
    const loadRenderer = createRendererLoader(importRenderer);

    assert.equal(importRenderer.mock.callCount(), 0);

    const firstLoad = loadRenderer();
    const secondLoad = loadRenderer();
    assert.equal(firstLoad, secondLoad);
    assert.equal(importRenderer.mock.callCount(), 0);

    await firstLoad;
    assert.equal(importRenderer.mock.callCount(), 1);
  });

  it("shares a renderer import and retries with its CommonJS default after failure", async (t) => {
    const failure = new Error("Renderer import failed");
    const renderer = { GravissRenderer: class {} };
    const attempts = [Promise.reject(failure), Promise.resolve({ default: renderer })];
    const importRenderer = t.mock.fn(() => attempts.shift());
    const loadRenderer = createRendererLoader(importRenderer);
    const failed = loadRenderer();
    assert.equal(loadRenderer(), failed);
    await assert.rejects(failed, (caught) => isDeepStrictEqual(caught, failure));
    const retry = loadRenderer();

    assert.notEqual(retry, failed);
    assert.equal(loadRenderer(), retry);
    assert.deepEqual(await retry, renderer);
    assert.equal(importRenderer.mock.callCount(), 2);
  });

  it("loads the active renderer constructor through the native async import", async () => {
    const currentRequire = createRequire(__filename);
    const { loadRenderer } = currentRequire("../../lib/renderer-loader");
    const first = loadRenderer();
    assert.equal(loadRenderer(), first);
    const loaded = await first;
    const renderer = currentRequire("../../lib/renderer");

    assert.equal(loaded.GravissRenderer, renderer.GravissRenderer);
    assert.equal(loaded.DEFAULT_VISIBILITY, renderer.DEFAULT_VISIBILITY);
    assert.equal(typeof loaded.GravissRenderer.create, "function");
  });

  it("creates a new renderer load after package unload while sharing installed Three.js", async () => {
    const currentRequire = createRequire(__filename);
    await lumine.packages.activatePackage("graviss");
    const firstLoader = currentRequire("../../lib/renderer-loader");
    const firstPromise = firstLoader.loadRenderer();
    const firstRenderer = await firstPromise;
    const firstRuntime = await currentRequire("../../lib/three-runtime").loadThreeRuntime();
    await lumine.packages.unloadPackage("graviss");
    await lumine.packages.activatePackage("graviss");
    const secondLoader = currentRequire("../../lib/renderer-loader");
    const secondPromise = secondLoader.loadRenderer();
    const secondRenderer = await secondPromise;
    const secondRuntime = await currentRequire("../../lib/three-runtime").loadThreeRuntime();

    assert.notEqual(secondLoader, firstLoader);
    assert.notEqual(secondPromise, firstPromise);
    assert.equal(secondLoader.loadRenderer(), secondPromise);
    assert.notEqual(secondRenderer.GravissRenderer, firstRenderer.GravissRenderer);
    assert.equal(
      secondRenderer.GravissRenderer,
      currentRequire("../../lib/renderer").GravissRenderer,
    );
    assert.equal(firstLoader.loadRenderer(), firstPromise);
    assert.equal(secondRuntime.THREE.Mesh, firstRuntime.THREE.Mesh);
    assert.equal(secondRuntime.OrbitControls, firstRuntime.OrbitControls);
  });

  it("imports Three.js and OrbitControls only on first renderer creation", async (t) => {
    const THREE = { Scene: class {} };
    class OrbitControls {}
    const threeModule = THREE;
    const importThree = t.mock.fn(async () => threeModule);
    const controlsModule = { OrbitControls };
    const importOrbitControls = t.mock.fn(async () => controlsModule);
    const loadThreeRuntime = createThreeRuntimeLoader(importThree, importOrbitControls);

    assert.equal(importThree.mock.callCount(), 0);
    assert.equal(importOrbitControls.mock.callCount(), 0);

    const firstLoad = loadThreeRuntime();
    const secondLoad = loadThreeRuntime();
    assert.equal(firstLoad, secondLoad);
    assert.equal(importThree.mock.callCount(), 0);
    assert.equal(importOrbitControls.mock.callCount(), 0);
    assert.deepEqual(await firstLoad, { THREE, OrbitControls });
    assert.equal(importThree.mock.callCount(), 1);
    assert.equal(importOrbitControls.mock.callCount(), 1);
  });

  it("loads every addon against the same native ESM Three.js constructors", async () => {
    // Earlier lifecycle suites may have unloaded the module generation used
    // while this spec was declared. Resolve the runtime that is active now.
    const { loadThreeRuntime } = createRequire(__filename)("../../lib/three-runtime");
    const [{ THREE, OrbitControls, LineSegments2, LineSegmentsGeometry, LineMaterial }, imported] =
      await Promise.all([loadThreeRuntime(), import("three")]);

    assert.equal(THREE.Object3D, imported.Object3D);
    assert.equal(Object.getPrototypeOf(OrbitControls.prototype), THREE.Controls.prototype);
    assert.equal(Object.getPrototypeOf(LineSegments2.prototype), THREE.Mesh.prototype);
    assert.equal(
      Object.getPrototypeOf(LineSegmentsGeometry.prototype),
      THREE.InstancedBufferGeometry.prototype,
    );
    assert.equal(Object.getPrototypeOf(LineMaterial.prototype), THREE.ShaderMaterial.prototype);
  });
});

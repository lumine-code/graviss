const { describe, beforeEach, afterEach, it } = require("node:test");
const assert = require("node:assert/strict");

const isCloseTo = require("../support/is-close-to");
const { GravissRenderer } = require("../../lib/renderer");

describe("Graviss GPU shell integration", () => {
  let gpu;
  let cpu;
  let roots;

  beforeEach(() => {
    roots = [];
  });

  afterEach(() => {
    gpu?.destroy();
    cpu?.destroy();
    for (const root of roots) root.remove();
    gpu = null;
    cpu = null;
  });

  function host() {
    const root = document.createElement("div");
    root.className = "graviss";
    root.style.cssText = "position:absolute;inset:0;width:640px;height:480px";
    root.innerHTML = `<div class="host" style="width:640px;height:480px"></div>
      <canvas class="graviss-view-cube" style="width:80px;height:80px"></canvas>
      <svg class="graviss-axis-gizmo">${["x", "y", "z"].map((axis) => `<g data-gizmo-axis="${axis}"><line/><circle/><text/></g>`).join("")}</svg>`;
    globalThis.attachToDOM(root);
    roots.push(root);
    return root.querySelector(".host");
  }

  function geometry() {
    return {
      nodes: [
        { id: 1, x: 0, y: 0, z: 0 },
        { id: 2, x: 1, y: 0, z: 0 },
        { id: 3, x: 2, y: 0, z: 0 },
        { id: 4, x: 0, y: 1, z: 0 },
        { id: 5, x: 1, y: 1, z: 0 },
        { id: 6, x: 2, y: 1, z: 0 },
      ],
      elements: [
        {
          id: "A",
          kind: "shell",
          nodeIds: [1, 2, 5, 4],
          thickness: [0.2, 0.3, 0.3, 0.2],
          offset: 0.1,
          surfaceInterpolation: "hermite",
        },
        {
          id: "B",
          kind: "shell",
          nodeIds: [2, 3, 6, 5],
          thickness: [0.3, 0.4, 0.4, 0.3],
          offset: 0.1,
          surfaceInterpolation: "q4",
        },
      ],
      supports: [],
    };
  }

  async function models() {
    const data = geometry();
    gpu = await GravissRenderer.create(
      host(),
      data,
      {},
      { shellDeformationBackend: "gpu", deferInitialRender: true },
    );
    cpu = await GravissRenderer.create(
      host(),
      data,
      {},
      { shellDeformationBackend: "cpu", deferInitialRender: true },
    );
    const field = {
      kind: "displacement",
      loadCaseId: 1,
      components: 7,
      extent: 0.04,
      nodes: {
        ids: data.nodes.map((node) => node.id),
        values: data.nodes.flatMap((node) => [
          0,
          0,
          node.x * node.y * 0.02,
          0.01 * node.y,
          0.01 * node.x,
          0,
          0,
        ]),
      },
    };
    gpu.setResult(field);
    cpu.setResult(field);
    gpu.setDeformationScale(1);
    cpu.setDeformationScale(1);
    gpu.ensureGpuShellFrame();
  }

  function parity() {
    const a = gpu.shellState.positions;
    const b = cpu.shellState.positions;
    assert.equal(a.length, b.length);
    for (const entity of gpu.shellState.activeElementIndices) {
      const item = gpu.shellState.prepared[entity];
      for (let at = item.vertexStart * 3; at < (item.vertexStart + item.vertexCount) * 3; at += 1) {
        assert.ok(isCloseTo(a[at], b[at], 6));
      }
    }
  }

  function trackShaderResources(t, context) {
    const createShader = context.createShader.bind(context);
    const deleteShader = context.deleteShader.bind(context);
    const created = [];
    const deleted = [];
    t.mock.method(context, "createShader", (type) => {
      const shader = createShader(type);
      created.push(shader);
      return shader;
    });
    t.mock.method(context, "deleteShader", (shader) => {
      deleted.push(shader);
      deleteShader(shader);
    });
    return { created, deleted };
  }

  it("keeps normal animation on GPU and materializes proxy and exact CPU geometry independently", async (t) => {
    await models();
    const writer = t.mock.method(gpu, "writeShellSurface");
    const positionVersion = gpu.shellState.geometry.getAttribute("position").version;
    const normalVersion = gpu.shellState.geometry.getAttribute("normal").version;
    const edgeVersion = gpu.shellState.edgeBuffer.version;
    const resultUploads = gpu.shellGpu.stats.resultUploads;
    gpu.setDeformationPhase(-0.5);
    cpu.setDeformationPhase(-0.5);
    gpu.ensureGpuShellFrame();
    assert.equal(writer.mock.callCount(), 0);
    assert.equal(gpu.shellGpu.stats.resultUploads, resultUploads);
    assert.equal(gpu.shellState.geometry.getAttribute("position").version, positionVersion);
    assert.equal(gpu.shellState.geometry.getAttribute("normal").version, normalVersion);
    assert.equal(gpu.shellState.edgeBuffer.version, edgeVersion);
    gpu.ensureCpuShellGeometry("proxy");
    assert.equal(writer.mock.callCount(), 0);
    assert.equal(gpu.shellState.cpuProxyVersion, gpu.shellState.poseVersion);
    assert.notEqual(gpu.shellState.cpuFullVersion, gpu.shellState.poseVersion);
    for (const vertex of gpu.shellState.zoomIndices) {
      for (let axis = 0; axis < 3; axis += 1)
        assert.ok(
          isCloseTo(
            gpu.shellState.positions[vertex * 3 + axis],
            cpu.shellState.positions[vertex * 3 + axis],
            6,
          ),
        );
    }
    gpu.ensureCpuShellGeometry();
    assert.equal(writer.mock.callCount(), 1);
    parity();
    gpu.ensureCpuShellGeometry();
    assert.equal(writer.mock.callCount(), 1);
    assert.equal(gpu.shellState.geometry.getAttribute("position").version, positionVersion);
  });

  it("uses the current field for exact raycasts and the wheel proxy without a GPU readback", async (t) => {
    await models();
    gpu.setDeformationPhase(-0.5);
    cpu.setDeformationPhase(-0.5);
    const readback = t.mock.method(gpu.canvasRenderer, "readRenderTargetPixels");
    const rect = gpu.host.getBoundingClientRect();
    const event = { clientX: rect.left + rect.width / 2, clientY: rect.top + rect.height / 2 };
    const raycast = t.mock.method(gpu.raycaster, "intersectObjects");
    gpu.zoomIntersectionAt(event);
    assert.ok(raycast.mock.callCount() > 0);
    assert.equal(gpu.shellState.cpuProxyVersion, gpu.shellState.poseVersion);
    assert.notEqual(gpu.shellState.cpuFullVersion, gpu.shellState.poseVersion);
    gpu.intersectionAt(event);
    assert.equal(gpu.shellState.cpuFullVersion, gpu.shellState.poseVersion);
    parity();
    assert.equal(readback.mock.callCount(), 0);
  });

  it("rebuilds GPU topology at rest and retains a current CPU reference for filtered bounds", async () => {
    await models();
    gpu.setDeformationPhase(0.5);
    cpu.setDeformationPhase(0.5);
    const original = Array.from(gpu.shellState.restNormals);
    const count = gpu.shellState.positions.length;
    const oldBackend = gpu.shellGpu;
    for (const model of [gpu, cpu]) {
      model.setSectionRendering(false);
      model.setSectionRendering(true);
      model.setElementFilter((element) => element.id === "B");
    }
    assert.equal(oldBackend.disposed, true);
    assert.equal(gpu.shellState.positions.length, count);
    assert.deepEqual(Array.from(gpu.shellState.restNormals), original);
    gpu.ensureCpuShellGeometry();
    parity();
    const a = gpu.visibleModelBounds();
    const b = cpu.visibleModelBounds();
    assert.deepEqual(a.min.toArray(), b.min.toArray());
    assert.deepEqual(a.max.toArray(), b.max.toArray());
    gpu.ensureGpuShellFrame();
  });

  it("creates programs only for rendered passes and releases each rendered generation once", async (t) => {
    await models();
    const context = gpu.canvasRenderer.getContext();
    const createProgram = context.createProgram.bind(context);
    const deleteProgram = context.deleteProgram.bind(context);
    const created = [];
    const deleted = [];
    t.mock.method(context, "createProgram", () => {
      const program = createProgram();
      created.push(program);
      return program;
    });
    t.mock.method(context, "deleteProgram", (program) => {
      deleted.push(program);
      deleteProgram(program);
    });
    assert.equal(context.getError(), context.NO_ERROR);
    gpu.setSectionRendering(false);
    const intermediate = gpu.shellGpu;
    assert.equal(intermediate.stats.frames, 0);
    assert.equal(created.length, 0);
    const released = deleted.length;
    gpu.setSectionRendering(true);
    assert.equal(intermediate.disposed, true);
    assert.equal(created.length, 0);
    assert.equal(deleted.length, released);
    assert.equal(context.getError(), context.NO_ERROR);
    gpu.ensureGpuShellFrame();
    assert.ok(created.length > 0);
    assert.equal(context.getError(), context.NO_ERROR);
    const rendered = gpu.shellGpu;
    rendered.dispose();
    assert.equal(deleted.length, released + created.length);
    assert.equal(new Set(deleted).size, deleted.length);
    assert.equal(context.getError(), context.NO_ERROR);
    rendered.dispose();
    assert.equal(deleted.length, released + created.length);
    gpu.shellGpu = null;
  });

  it("reports first-use shader errors and restores the renderer's diagnostic state", async (t) => {
    await models();
    gpu.setSectionRendering(false);
    const backend = gpu.shellGpu;
    const canvas = gpu.canvasRenderer;
    const shaders = trackShaderResources(t, canvas.getContext());
    const previousTarget = canvas.getRenderTarget();
    const onShaderError = t.mock.fn();
    canvas.debug.onShaderError = onShaderError;
    canvas.debug.checkShaderErrors = false;
    backend.passes[0].material.fragmentShader = "void main() { not_valid_glsl; }";
    backend.passes[0].material.needsUpdate = true;
    assert.throws(
      () => gpu.ensureGpuShellFrame(),
      (error) => error instanceof Error && /Shell GPU shader failed/.test(error.message),
    );
    assert.equal(backend.disposed, true);
    assert.equal(gpu.shellGpu, null);
    assert.match(gpu.shellState.gpuUnavailable, /Shell GPU shader failed/);
    assert.equal(canvas.getRenderTarget(), previousTarget);
    assert.equal(canvas.debug.onShaderError, onShaderError);
    assert.equal(canvas.debug.checkShaderErrors, false);
    assert.equal(onShaderError.mock.callCount(), 0);
    assert.equal(shaders.created.length, 2);
    assert.deepEqual(new Set(shaders.deleted), new Set(shaders.created));
    assert.equal(canvas.getContext().getError(), canvas.getContext().NO_ERROR);
  });

  it("checks a tangent shader first needed after the zero-displacement frame", async (t) => {
    await models();
    gpu.setDeformationPhase(0);
    gpu.setSectionRendering(false);
    const backend = gpu.shellGpu;
    const canvas = gpu.canvasRenderer;
    gpu.ensureGpuShellFrame();
    assert.equal(backend.stats.frames, 1);
    assert.ok(backend.passes[2].count > 0);
    assert.equal(canvas.properties.get(backend.passes[2].material).currentProgram, undefined);
    const shaders = trackShaderResources(t, canvas.getContext());
    backend.passes[2].material.fragmentShader = "void main() { not_valid_glsl; }";
    backend.passes[2].material.needsUpdate = true;
    const previousTarget = canvas.getRenderTarget();
    const target = new gpu.THREE.WebGLRenderTarget(12, 12, { depthBuffer: false });
    const previousXr = canvas.xr.enabled;
    const previousAutoClear = canvas.autoClear;
    const onShaderError = t.mock.fn();
    canvas.debug.onShaderError = onShaderError;
    canvas.debug.checkShaderErrors = false;
    canvas.xr.enabled = true;
    canvas.autoClear = true;
    canvas.setRenderTarget(target);
    try {
      gpu.setDeformationPhase(0.5);
      assert.throws(
        () => gpu.ensureGpuShellFrame(),
        (error) => error instanceof Error && /Shell GPU shader failed/.test(error.message),
      );
      assert.equal(backend.disposed, true);
      assert.equal(gpu.shellGpu, null);
      assert.equal(canvas.getRenderTarget(), target);
      assert.equal(canvas.debug.onShaderError, onShaderError);
      assert.equal(canvas.debug.checkShaderErrors, false);
      assert.equal(canvas.xr.enabled, true);
      assert.equal(canvas.autoClear, true);
      assert.equal(onShaderError.mock.callCount(), 0);
      assert.equal(shaders.created.length, 2);
      assert.deepEqual(new Set(shaders.deleted), new Set(shaders.created));
      assert.equal(canvas.getContext().getError(), canvas.getContext().NO_ERROR);
    } finally {
      canvas.setRenderTarget(previousTarget);
      canvas.xr.enabled = previousXr;
      canvas.autoClear = previousAutoClear;
      target.dispose();
    }
  });

  it("prepares the same GPU phase for crop export and silhouettes without materializing CPU patches", async (t) => {
    await models();
    gpu.setDeformationPhase(-0.5);
    const writer = t.mock.method(gpu, "writeShellSurface");
    const prepare = t.mock.method(gpu.shellGpu, "ensureFrame");
    const crop = gpu.renderRegionCrop(
      { x: 0, y: 0, width: 1, height: 1 },
      { maxEdge: 160, maxPixels: 25600 },
    );
    assert.equal(crop.dataUrl.startsWith("data:image/png"), true);
    assert.ok(prepare.mock.callCount() > 0);
    assert.equal(gpu.deformation.phase, -0.5);
    gpu.rasterizedModelScreenRect({ x: 0, y: 0, width: 1, height: 1 });
    assert.equal(writer.mock.callCount(), 0);
    assert.equal(gpu.shellGpu.factor, gpu.deformation.factor);
  });

  it("restores the drawing buffer after an explicit export of a hidden view", async () => {
    await models();
    const original = gpu.canvasRenderer.getSize(new gpu.THREE.Vector2());
    const root = gpu.host.parentElement;
    root.style.display = "none";
    assert.equal(gpu.isViewportDrawable(), false);
    const crop = gpu.renderRegionCrop(
      { x: 0, y: 0, width: 1, height: 1 },
      { maxEdge: 160, maxPixels: 25600 },
    );
    assert.equal(crop.dataUrl.startsWith("data:image/png"), true);
    assert.deepEqual(gpu.canvasRenderer.getSize(new gpu.THREE.Vector2()), original);
    assert.deepEqual(gpu.viewportPixels(), { width: 640, height: 480 });
  });

  it("falls back to the CPU reference when an automatic GPU frame fails", async (t) => {
    await models();
    const backend = gpu.shellGpu;
    gpu.shellDeformationBackend = "auto";
    t.mock.method(backend, "ensureFrame", () => {
      throw new Error("GPU frame failed");
    });
    gpu.setDeformationPhase(-0.5);
    cpu.setDeformationPhase(-0.5);
    assert.doesNotThrow(() => gpu.ensureGpuShellFrame());
    assert.equal(backend.disposed, true);
    assert.equal(gpu.shellGpu, null);
    assert.equal(gpu.shellState.gpuUnavailable, "GPU frame failed");
    parity();
    gpu.setDeformationPhase(0.5);
    cpu.setDeformationPhase(0.5);
    parity();
  });

  it("releases GPU state during context loss and rebuilds it when the context is restored", async () => {
    await models();
    const oldBackend = gpu.shellGpu;
    gpu.onContextLost();
    assert.equal(gpu.webglContextLost, true);
    assert.equal(gpu.isViewportDrawable(), false);
    assert.equal(oldBackend.disposed, true);
    assert.equal(gpu.shellGpu, null);
    gpu.onContextRestored();
    assert.equal(gpu.webglContextLost, false);
    assert.equal(gpu.shellGpu === oldBackend, false);
    assert.equal(gpu.shellGpu.disposed, false);
    gpu.ensureGpuShellFrame();
    gpu.ensureCpuShellGeometry();
    parity();
  });
});

const { describe, it } = require("node:test");
const assert = require("node:assert/strict");
const THREE = require("three");
const { APPEARANCE_IDS, appearanceDefinition } = require("../../lib/appearance");
const {
  CAMERA_VIEW_IDS,
  CAMERA_VIEWS,
  cameraViewDefinition,
  cameraViewIdForDirection,
  orthographicFitHeight,
  perspectiveDistanceForHeight,
  perspectiveVisibleHeight,
  sphereFitDistance,
} = require("../../lib/camera-navigation");
const {
  UP_AXES,
  canonicalDirectionToModel,
  coordinateSystemDefinition,
  modelDirectionToCanonical,
} = require("../../lib/coordinate-system");
const { projectGlobalAxes } = require("../../lib/orientation-gizmo");
const { isWorldPointVisible } = require("../../lib/renderer");
const {
  createLabelTexture,
  cubeFaceQuaternion,
  cubeFaceRegions,
  cubeTargetDefinitions,
  viewCubePixelRatio,
  viewCubeRotation,
} = require("../../lib/view-cube");

describe("Graviss engineering navigation", () => {
  it("defines all Z-up cube faces, edges, and corners", () => {
    assert.deepEqual(CAMERA_VIEWS.top.direction, [0, 0, 1]);
    assert.deepEqual(CAMERA_VIEWS["top-front"].direction, [0, -1, 1]);
    assert.deepEqual(CAMERA_VIEWS["top-front-right"].direction, [1, -1, 1]);
    assert.equal(CAMERA_VIEW_IDS.length, 26);
    assert.equal(cameraViewIdForDirection([-4, 0, -3]), "bottom-left");
    assert.equal(cameraViewDefinition("unsupported"), CAMERA_VIEWS["top-front-right"]);
  });

  it("orients navigation to signed model up axes without changing model coordinates", () => {
    const coordinateSystem = { upAxis: "-z", handedness: "right" };
    const top = cameraViewDefinition("top", coordinateSystem);
    const front = cameraViewDefinition("front", coordinateSystem);

    assert.deepEqual(top.direction, [0, 0, -1]);
    assert.deepEqual(top.up, [0, -1, 0]);
    assert.deepEqual(front.direction, [0, 1, 0]);
    assert.deepEqual(front.up, [0, 0, -1]);
    assert.equal(cameraViewIdForDirection([0, 4, -3], coordinateSystem), "top-front");
    assert.deepEqual(canonicalDirectionToModel([2, -4, 6], coordinateSystem), [2, 4, -6]);
    assert.deepEqual(modelDirectionToCanonical([2, 4, -6], coordinateSystem), [2, -4, 6]);
    assert.deepEqual(
      cubeTargetDefinitions(coordinateSystem).find(({ viewId }) => viewId === "top").direction,
      [0, 0, -1],
    );
  });

  it("builds a right-handed navigation frame for every supported model up axis", () => {
    const expectedUp = {
      x: [1, 0, 0],
      "-x": [-1, 0, 0],
      y: [0, 1, 0],
      "-y": [0, -1, 0],
      z: [0, 0, 1],
      "-z": [0, 0, -1],
    };

    for (const upAxis of UP_AXES) {
      const definition = coordinateSystemDefinition({ upAxis });
      assert.deepEqual(definition.up, expectedUp[upAxis]);
      assert.equal(determinant(definition.modelFromCanonical), 1);
    }
  });

  it("exposes every cube target through its adjacent face regions", () => {
    const targets = cubeTargetDefinitions();
    const regions = cubeFaceRegions(THREE);

    assert.equal(targets.filter(({ part }) => part === "face").length, 6);
    assert.equal(targets.filter(({ part }) => part === "edge").length, 12);
    assert.equal(targets.filter(({ part }) => part === "corner").length, 8);
    assert.equal(regions.length, 54);
    assert.equal(regions.filter(({ viewId }) => viewId === "top-front").length, 2);
    assert.equal(regions.filter(({ viewId }) => viewId === "top-front-right").length, 3);
  });

  it("keeps side-face labels aligned with positive global Z", () => {
    const localUp = new THREE.Vector3(0, 1, 0);
    const localNormal = new THREE.Vector3(0, 0, 1);
    const frontRotation = cubeFaceQuaternion(THREE, [0, -1, 0]);
    const topRotation = cubeFaceQuaternion(THREE, [0, 0, 1]);

    assert.deepEqual(
      localUp.clone().applyQuaternion(frontRotation).toArray().map(round),
      [0, 0, 1],
    );
    assert.deepEqual(localUp.clone().applyQuaternion(topRotation).toArray().map(round), [0, 1, 0]);
    assert.deepEqual(
      localNormal.clone().applyQuaternion(frontRotation).toArray().map(round),
      [0, -1, 0],
    );
    assert.throws(
      () => cubeFaceQuaternion(THREE, [0, 0, 0]),
      (error) => error instanceof Error && /nonzero direction/.test(error.message),
    );
  });

  it("supersamples the cube and minifies labels with mipmaps and anisotropy", () => {
    assert.equal(viewCubePixelRatio(1), 2);
    assert.equal(viewCubePixelRatio(2.5), 2.5);
    assert.equal(viewCubePixelRatio(4), 3);

    const texture = createLabelTexture(THREE, "Front", 8);
    assert.equal(texture.generateMipmaps, true);
    assert.equal(texture.minFilter, THREE.LinearMipmapLinearFilter);
    assert.equal(texture.magFilter, THREE.LinearFilter);
    assert.equal(texture.anisotropy, 8);
    texture.dispose();
  });

  it("rotates the cube and axis gizmo with the main camera", () => {
    const camera = new THREE.PerspectiveCamera();
    camera.up.set(0, 0, 1);
    camera.position.set(10, -8, 6);
    camera.lookAt(0, 0, 0);
    camera.updateMatrixWorld(true);
    const projected = projectGlobalAxes(THREE, camera.quaternion);
    const cubeRotation = viewCubeRotation(THREE, camera.quaternion);

    assert.ok(
      cubeRotation.clone().multiply(camera.quaternion).angleTo(new THREE.Quaternion()) < 1e-7,
    );
    assert.ok(Math.abs(projected.z.y) > 0.1);
    assert.throws(
      () => viewCubeRotation(THREE, {}),
      (error) => error instanceof Error && /Three.js camera quaternion/.test(error.message),
    );
  });

  it("shows the fallback axes only when the world origin is outside the camera", () => {
    const camera = new THREE.PerspectiveCamera(45, 1, 0.1, 100);
    camera.position.set(0, -10, 5);
    camera.up.set(0, 0, 1);
    camera.lookAt(0, 0, 0);
    camera.updateProjectionMatrix();
    camera.updateMatrixWorld(true);

    assert.equal(isWorldPointVisible(new THREE.Vector3(0, 0, 0), camera), true);
    assert.equal(isWorldPointVisible(new THREE.Vector3(100, 0, 0), camera), false);
    assert.equal(isWorldPointVisible(new THREE.Vector3(0, -20, 10), camera), false);
  });

  it("fits portrait views and preserves scale across projections", () => {
    assert.ok(sphereFitDistance(10, 42, 9 / 16) > sphereFitDistance(10, 42, 16 / 9));
    const visibleHeight = perspectiveVisibleHeight(24, 42);
    assert.ok(Math.abs(perspectiveDistanceForHeight(visibleHeight, 42) - 24) < 1e-12);
    assert.ok(orthographicFitHeight(10, 9 / 16) > orthographicFitHeight(10, 16 / 9));
  });

  it("provides the four established engineering appearances", () => {
    assert.deepEqual(APPEARANCE_IDS, ["cloud", "midnight", "paper", "white"]);
    assert.equal(appearanceDefinition("midnight").background, 0x101b24);
    assert.equal(appearanceDefinition("unsupported"), appearanceDefinition("cloud"));
  });
});

function round(value) {
  const result = Number(value.toFixed(6));
  return Object.is(result, -0) ? 0 : result;
}

function determinant(matrix) {
  return (
    matrix[0][0] * (matrix[1][1] * matrix[2][2] - matrix[1][2] * matrix[2][1]) -
    matrix[0][1] * (matrix[1][0] * matrix[2][2] - matrix[1][2] * matrix[2][0]) +
    matrix[0][2] * (matrix[1][0] * matrix[2][1] - matrix[1][1] * matrix[2][0])
  );
}

const { describe, it } = require("node:test");
const assert = require("node:assert/strict");

const isCloseTo = require("../support/is-close-to");
const {
  AUTOMATIC_TARGET,
  Deformation,
  SCALE_PRESETS,
  alignRotationsToNodes,
  alignToNodes,
  automaticScale,
  extentOf,
  memberBow,
} = require("../../lib/deformation");
const {
  ANIMATION_MODE_IDS,
  Animation,
  CYCLE_IDS,
  defaultCycle,
  phaseOf,
  positionForPhase,
} = require("../../lib/animation");
const { STOPS, colorScaleStops, sampleColorScale } = require("../../lib/color-scale");

const NODES = [
  { id: 1, x: 0, y: 0, z: 0 },
  { id: 2, x: 4, y: 0, z: 0 },
  { id: 3, x: 8, y: 0, z: 0 },
];
const indexOfId = (id) => NODES.findIndex((node) => node.id === id);

function fieldOf(values, ids) {
  return { kind: "displacement", loadCaseId: 1, components: 3, nodes: { ids, values } };
}

describe("automaticScale", () => {
  it("draws the largest displacement as a readable fraction of the model", () => {
    // A millimetre on a thirty-metre bridge is invisible at true size, which is
    // the whole reason a viewer amplifies at all.
    assert.ok(isCloseTo(automaticScale(0.001, 30), (30 * AUTOMATIC_TARGET) / 0.001, 6));
    assert.ok(isCloseTo(automaticScale(0.001, 30) * 0.001, 30 * AUTOMATIC_TARGET, 9));
  });

  it("has no answer for a model that did not move", () => {
    assert.equal(automaticScale(0, 30), null);
    assert.equal(automaticScale(0.01, 0), null);
    assert.equal(automaticScale(Number.NaN, 30), null);
  });

  it("offers zero among its presets, because that is how you see what moved", () => {
    assert.ok(SCALE_PRESETS.includes(0));
    assert.deepEqual(SCALE_PRESETS, [0, 0.5, 1, 2, 10, 100, 1000]);
  });
});

describe("alignToNodes", () => {
  it("puts a field that names its nodes into the geometry's own order", () => {
    // The result lists node 3 first; the renderer wants node order.
    const rows = alignToNodes(fieldOf([9, 0, 0, 1, 0, 0], [3, 1]), NODES, indexOfId);
    assert.deepEqual(Array.from(rows), [1, 0, 0, 0, 0, 0, 9, 0, 0]);
  });

  it("takes a field that names no nodes as already in that order", () => {
    const rows = alignToNodes(fieldOf([1, 2, 3, 4, 5, 6, 7, 8, 9]), NODES, indexOfId);
    assert.deepEqual(Array.from(rows), [1, 2, 3, 4, 5, 6, 7, 8, 9]);
  });

  it("leaves a node the field says nothing about where it is", () => {
    const rows = alignToNodes(fieldOf([1, 1, 1], [2]), NODES, indexOfId);
    assert.deepEqual(Array.from(rows), [0, 0, 0, 1, 1, 1, 0, 0, 0]);
    // A node the result names and the model does not is simply dropped.
    assert.deepEqual(
      Array.from(alignToNodes(fieldOf([1, 1, 1], [99]), NODES, indexOfId)),
      new Array(9).fill(0),
    );
  });

  it("reads six components a node as three translations and three rotations", () => {
    const result = {
      components: 6,
      nodes: { ids: [1], values: [1, 2, 3, 0.1, 0.2, 0.3] },
    };
    assert.deepEqual(Array.from(alignToNodes(result, NODES, indexOfId)).slice(0, 3), [1, 2, 3]);
  });

  it("reads seven components without mistaking beam warping for a translation", () => {
    const result = {
      components: 7,
      nodes: {
        ids: [1, 2],
        values: [1, 2, 3, 0.1, 0.2, 0.3, 99, 4, 5, 6, 0.4, 0.5, 0.6, 88],
      },
    };
    assert.deepEqual(
      Array.from(alignToNodes(result, NODES, indexOfId)).slice(0, 6),
      [1, 2, 3, 4, 5, 6],
    );
    const rotations = Array.from(alignRotationsToNodes(result, NODES, indexOfId)).slice(0, 6);
    [0.1, 0.2, 0.3, 0.4, 0.5, 0.6].forEach((value, index) =>
      assert.ok(isCloseTo(rotations[index], value, 6)),
    );
    assert.equal(alignRotationsToNodes(fieldOf([1, 2, 3], [1]), NODES, indexOfId), null);
  });
});

describe("Deformation", () => {
  function deformation() {
    return new Deformation({ nodes: NODES, indexOfId, radius: 10 });
  }

  it("moves a model by the scale and the phase together", () => {
    const rest = Float32Array.from([0, 0, 0, 4, 0, 0, 8, 0, 0]);
    const into = new Float32Array(rest.length);
    const moved = deformation().setResult(fieldOf([0, 0, 0, 0, 0, 1, 0, 0, 0]));
    moved.setScale(2);
    moved.setPhase(0.5);
    moved.apply(rest, into);
    assert.deepEqual(Array.from(into), [0, 0, 0, 4, 0, 1, 8, 0, 0]);
  });

  it("puts the model back exactly where it was at a scale of zero", () => {
    // Not approximately: a preset of zero is how a user checks what moved, so
    // the rest state has to come back bit for bit.
    const rest = Float32Array.from([0.1, 0.2, 0.3, 4, 0, 0, 8, 0, 0]);
    const into = new Float32Array(rest.length);
    const moved = deformation().setResult(fieldOf([1, 1, 1, 1, 1, 1, 1, 1, 1]));
    moved.setScale(0);
    moved.apply(rest, into);
    assert.deepEqual(Array.from(into), Array.from(rest));
    assert.equal(moved.active, false);
  });

  it("chooses its own scale until a user chooses one", () => {
    const moved = deformation();
    moved.setResult({ ...fieldOf([0, 0, 0.001], [1]), extent: 0.001 });
    assert.equal(moved.automatic, true);
    assert.ok(isCloseTo(moved.scale, (10 * AUTOMATIC_TARGET) / 0.001, 6));

    moved.setScale(100);
    assert.equal(moved.automatic, false);
    assert.equal(moved.scale, 100);
    // Another case does not take the scale back off the user.
    moved.setResult({ ...fieldOf([0, 0, 0.01], [1]), extent: 0.01 });
    assert.equal(moved.scale, 100);
    // Until they ask for it back.
    moved.setAutomatic(true);
    assert.ok(isCloseTo(moved.scale, (10 * AUTOMATIC_TARGET) / 0.01, 6));
  });

  it("is the undeformed model with no result at all", () => {
    const rest = Float32Array.from([1, 2, 3]);
    const into = new Float32Array(3);
    const moved = deformation().setResult(null);
    assert.equal(moved.active, false);
    assert.equal(moved.factor, 0);
    assert.deepEqual(Array.from(moved.apply(rest, into)), [1, 2, 3]);
  });

  it("measures a field that did not say how far it went", () => {
    assert.ok(isCloseTo(extentOf(fieldOf([3, 4, 0, 0, 0, 0, 0, 0, 0])), 5, 6));
    assert.equal(extentOf({ ...fieldOf([1, 1, 1]), extent: 0.5 }), 0.5);
    assert.equal(extentOf(null), 0);
  });
});

describe("animation cycles", () => {
  it("swings a mode about zero and runs a load case up from it", () => {
    // A mode shape is defined up to a factor, so it has no sign; a load case is
    // a real state of the structure and does.
    assert.equal(defaultCycle({ kind: "eigenmode" }), "pingPong");
    assert.equal(defaultCycle({ kind: "buckling" }), "pingPong");
    assert.equal(defaultCycle({ kind: "linear" }), "thereAndBack");
    assert.equal(defaultCycle(undefined), "thereAndBack");
  });

  it("puts each cycle where it belongs at every quarter of its period", () => {
    assert.ok(isCloseTo(phaseOf("pingPong", 0), 0, 9));
    assert.ok(isCloseTo(phaseOf("pingPong", 0.25), 1, 9));
    assert.ok(isCloseTo(phaseOf("pingPong", 0.5), 0, 9));
    assert.ok(isCloseTo(phaseOf("pingPong", 0.75), -1, 9));

    assert.ok(isCloseTo(phaseOf("thereAndBack", 0), 0, 9));
    assert.ok(isCloseTo(phaseOf("thereAndBack", 0.125), (1 - Math.SQRT1_2) / 2, 9));
    assert.ok(isCloseTo(phaseOf("thereAndBack", 0.5), 1, 9));
    assert.ok(isCloseTo(phaseOf("thereAndBack", 1), 0, 9));

    // It arrives at both ends and at the turn with zero velocity. A triangle
    // wave has a first-order change here and visibly snaps; this half swing has
    // only the tiny second-order displacement left.
    const epsilon = 1e-4;
    assert.ok(phaseOf("thereAndBack", epsilon) < epsilon * 0.001);
    assert.ok(1 - phaseOf("thereAndBack", 0.5 - epsilon) < epsilon * 0.001);
    assert.ok(phaseOf("thereAndBack", 1 - epsilon) < epsilon * 0.001);

    // Whole periods away is the same place in the swing.
    assert.ok(isCloseTo(phaseOf("pingPong", 3.25), 1, 9));
    assert.deepEqual(CYCLE_IDS, ["pingPong", "thereAndBack"]);
    assert.deepEqual(ANIMATION_MODE_IDS, ["default", "pingPong", "thereAndBack"]);
  });
});

describe("scrubbing the deformation", () => {
  it("keeps the direction and reproduces the requested deflection in both cycles", () => {
    for (const cycle of CYCLE_IDS) {
      for (const from of [0.1, 0.3, 0.6, 0.9]) {
        for (const phase of cycle === "pingPong" ? [-1, -0.4, 0, 0.4, 1] : [0, 0.2, 0.8, 1]) {
          const position = positionForPhase(cycle, phase, from);
          assert.ok(isCloseTo(phaseOf(cycle, position), phase, 8));
          if (Math.abs(phase) === 1 || (cycle !== "pingPong" && phase === 0)) continue;
          const speedBefore = phaseOf(cycle, from + 0.00001) - phaseOf(cycle, from - 0.00001);
          const speedAfter =
            phaseOf(cycle, position + 0.00001) - phaseOf(cycle, position - 0.00001);
          assert.equal(Math.sign(speedAfter), Math.sign(speedBefore));
        }
      }
    }
  });

  it("retains the return-to-zero endpoint and bounds values outside the slider", () => {
    assert.equal(positionForPhase("thereAndBack", 0, 0.9), 1);
    assert.equal(positionForPhase("pingPong", 0, 0.9), 1);
    assert.equal(positionForPhase("thereAndBack", -100, 0.1), 0);
    assert.equal(positionForPhase("pingPong", -100, 0.1), 0.75);
    assert.equal(positionForPhase("thereAndBack", 100, 0.9), 0.5);
    assert.equal(positionForPhase("pingPong", 100, 0.9), 0.25);
    assert.equal(positionForPhase("pingPong", Number.NaN, 0.3), 0.3);
  });
});

describe("Animation", () => {
  function driver() {
    const frames = [];
    let time = 0;
    let scheduled = 0;
    const animation = new Animation({
      onFrame: (phase) => frames.push(Math.round(phase * 1000) / 1000),
      requestFrame: () => (scheduled += 1),
      now: () => time,
    });
    return {
      animation,
      frames,
      scheduled: () => scheduled,
      at: (next) => {
        time = next;
        return next;
      },
    };
  }

  it("asks for a frame rather than drawing one", () => {
    // Rendering is on demand, so an animation that drew would be drawing behind
    // the renderer's back.
    const { animation, scheduled, at, frames } = driver();
    animation.setPeriod(1000);
    animation.start();
    assert.equal(scheduled(), 1);
    // A quarter of the way through, `thereAndBack` is halfway up: it reaches
    // the full shape at the middle of its period and returns by the end.
    animation.advance(at(250));
    assert.deepEqual(frames, [0.5]);
    assert.equal(scheduled(), 2);
    animation.advance(at(500));
    assert.equal(frames.at(-1), 1);
  });

  it("stops asking when it is stopped, and resumes where it was", () => {
    const { animation, at, frames } = driver();
    animation.setPeriod(1000);
    animation.start();
    animation.advance(at(250));
    animation.stop();
    // A stopped animation advances nothing and schedules nothing.
    assert.equal(animation.advance(at(500)), false);
    assert.equal(frames.length, 1);
    // Restarting picks the swing up where it was rather than snapping back to
    // the start, so pausing to look at something does not lose it.
    animation.start();
    animation.advance(at(500));
    assert.equal(frames.at(-1), 0.5);
    animation.advance(at(750));
    assert.equal(frames.at(-1), 1);
  });

  it("changes tempo without moving the running cycle", () => {
    const { animation, at, frames } = driver();
    animation.setPeriod(1000);
    animation.start();
    animation.advance(at(250));
    assert.equal(frames.at(-1), 0.5);

    // Still one quarter through immediately after slowing down. The next half
    // second is one quarter of the new two-second period, so it reaches the
    // full shape rather than restarting from the undeformed one.
    animation.setPeriod(2000);
    assert.ok(isCloseTo(animation.fractionAt(at(250)), 0.25, 9));
    animation.advance(at(250));
    assert.equal(frames.at(-1), 0.5);
    animation.advance(at(750));
    assert.equal(frames.at(-1), 1);
  });

  it("keeps a period that would otherwise divide by zero above a floor", () => {
    const { animation } = driver();
    assert.equal(animation.setPeriod(0), 2000);
    assert.equal(animation.setPeriod(-5), 2000);
    assert.equal(animation.setPeriod(10), 50);
  });

  it("reports the last presented position while the frame clock moves on", () => {
    const { animation, at } = driver();
    animation.setPeriod(1000);
    animation.start();
    at(200);
    // Before the first frame there is no presented fraction to report yet.
    assert.ok(isCloseTo(animation.position, 0.2, 9));
    animation.advance(at(250));
    at(800);
    assert.ok(isCloseTo(animation.fractionAt(800), 0.8, 9));
    assert.ok(isCloseTo(animation.position, 0.25, 9));
    animation.reset();
    assert.ok(isCloseTo(animation.position, 0.25, 9));
    animation.advance(at(800));
    assert.equal(animation.position, 0);
  });

  it("freezes the presented frame on stop and resumes from it without an immediate frame", () => {
    const { animation, at, frames, scheduled } = driver();
    animation.setPeriod(1000);
    animation.start();
    animation.advance(at(250));
    at(800);
    animation.stop();
    assert.ok(isCloseTo(animation.position, 0.25, 9));
    at(1500);
    animation.start();
    assert.deepEqual(frames, [0.5]);
    assert.equal(scheduled(), 3);
    animation.advance(at(1500));
    assert.equal(frames.at(-1), 0.5);
    animation.advance(at(1750));
    assert.equal(frames.at(-1), 1);
  });

  it("seeks synchronously to a paused pose in either cycle", () => {
    const { animation, frames, scheduled } = driver();
    animation.start();
    assert.equal(animation.seek(0.5), animation);
    assert.equal(animation.running, false);
    assert.equal(animation.position, 0.5);
    assert.deepEqual(frames, [1]);
    assert.equal(scheduled(), 1);
    animation.setCycle("pingPong");
    animation.seek(0.25);
    assert.equal(frames.at(-1), 1);
    animation.seek(0.75);
    assert.equal(frames.at(-1), -1);
    assert.equal(animation.position, 0.75);
  });

  it("clamps seek endpoints while ignoring invalid positions", () => {
    const { animation, frames } = driver();
    animation.seek(-2);
    assert.equal(animation.position, 0);
    assert.equal(frames.at(-1), 0);
    animation.seek(4);
    assert.equal(animation.position, 1);
    assert.equal(frames.at(-1), 0);
    for (const invalid of [Number.NaN, Infinity, -Infinity, "0.5", null]) {
      animation.seek(invalid);
      assert.equal(animation.position, 1);
    }
    assert.deepEqual(frames, [0, 0]);
  });

  it("keeps the 100 percent endpoint until the first resumed frame wraps the cycle", () => {
    const { animation, at, frames } = driver();
    animation.setPeriod(1000);
    animation.setCycle("pingPong");
    animation.seek(1);
    at(250);
    animation.start();
    assert.equal(animation.position, 1);
    assert.deepEqual(frames, [0]);
    animation.advance(at(250));
    assert.equal(animation.position, 0);
    assert.equal(frames.at(-1), 0);
    animation.advance(at(500));
    assert.ok(isCloseTo(animation.position, 0.25, 9));
    assert.equal(frames.at(-1), 1);
  });

  it("preserves a sought position across paused and running tempo changes", () => {
    const { animation, at, frames } = driver();
    animation.seek(0.25);
    animation.setPeriod(4000);
    assert.equal(animation.position, 0.25);
    assert.deepEqual(frames, [0.5]);
    at(500);
    animation.start();
    animation.advance(at(1500));
    assert.ok(isCloseTo(animation.position, 0.5, 9));
    assert.equal(frames.at(-1), 1);
    at(1900);
    animation.setPeriod(2000);
    assert.ok(isCloseTo(animation.position, 0.5, 9));
    assert.ok(isCloseTo(animation.fractionAt(1900), 0.6, 9));
    animation.advance(at(2200));
    assert.ok(isCloseTo(animation.position, 0.75, 9));
    assert.equal(frames.at(-1), 0.5);
  });
});

describe("the colour scale", () => {
  it("runs from one end of the ramp to the other and stops there", () => {
    assert.deepEqual(sampleColorScale(0), [...STOPS[0]]);
    assert.deepEqual(sampleColorScale(1), [...STOPS.at(-1)]);
    // A value off either end is drawn as that end rather than as nothing.
    assert.deepEqual(sampleColorScale(-2), [...STOPS[0]]);
    assert.deepEqual(sampleColorScale(4), [...STOPS.at(-1)]);
    assert.deepEqual(sampleColorScale(Number.NaN), [...STOPS[0]]);
  });

  it("lands on each stop and interpolates between them", () => {
    STOPS.forEach((stop, index) => {
      const sampled = sampleColorScale(index / (STOPS.length - 1));
      sampled.forEach((channel, part) => assert.ok(isCloseTo(channel, stop[part], 6)));
    });
    const middle = sampleColorScale(0.125);
    middle.forEach((channel, part) =>
      assert.ok(isCloseTo(channel, (STOPS[0][part] + STOPS[1][part]) / 2, 6)),
    );
  });

  it("states its stops as colours a legend can be painted with", () => {
    assert.equal(colorScaleStops().length, STOPS.length);
    assert.match(colorScaleStops()[0], /^rgb\(\d+, \d+, \d+\)$/);
  });
});

describe("displacement magnitudes", () => {
  it("measures how far each node went, once, whatever the phase is", () => {
    const moved = new Deformation({ nodes: NODES, indexOfId, radius: 10 });
    moved.setResult(fieldOf([3, 4, 0, 0, 0, 0, 0, 0, 1]));
    assert.deepEqual(Array.from(moved.magnitudes), [5, 0, 1]);
    // The phase scales every node by the same factor, so it moves the field up
    // and down without changing which parts of it are the larger ones.
    moved.setPhase(0.5);
    assert.deepEqual(Array.from(moved.magnitudes), [5, 0, 1]);
    moved.setResult(null);
    assert.equal(moved.magnitudes, null);
  });
});

describe("memberBow", () => {
  // A ten-metre cantilever whose tip drops half a metre. Its tip slope is one
  // and a half times the deflection over the length, which is what a cantilever
  // under a point load at its end does.
  const TIP = -0.5;
  const SLOPE = (1.5 * 0.5) / 10;
  const CANTILEVER = [
    { x: 0, u: [0, 0, 0], phi: [0, 0, 0] },
    { x: 10, u: [0, 0, TIP], phi: [0, SLOPE, 0] },
  ];

  it("is nothing at either end, because the ends are already where they went", () => {
    assert.deepEqual(memberBow(CANTILEVER, 10, 0), { y: 0, z: 0 });
    assert.ok(isCloseTo(memberBow(CANTILEVER, 10, 1).y, 0, 12));
    assert.ok(isCloseTo(memberBow(CANTILEVER, 10, 1).z, 0, 12));
  });

  it("stands the cantilever off its own chord by what the cubic says", () => {
    // At mid-span the four basis values are 1/2, 1/8, 1/2 and -1/8, so the
    // curve sits at -0.15625 where the straight line sits at -0.25.
    assert.ok(isCloseTo(memberBow(CANTILEVER, 10, 0.5).z, 0.09375, 12));
    // Bending about the local y axis moves a member along local z and not
    // along local y - a bow that leaked across would be a sign error.
    assert.ok(isCloseTo(memberBow(CANTILEVER, 10, 0.5).y, 0, 12));
  });

  it("bows a member whose ends did not move at all but turned", () => {
    // Both ends held, the far one turned about local z: the member has to leave
    // the line between them, and it leaves it on the side the rotation implies.
    const turned = [
      { x: 0, u: [0, 0, 0], phi: [0, 0, 0] },
      { x: 4, u: [0, 0, 0], phi: [0, 0, 0.01] },
    ];
    assert.ok(isCloseTo(memberBow(turned, 4, 0.5).y, -0.125 * 4 * 0.01, 12));
    assert.ok(isCloseTo(memberBow(turned, 4, 0.5).z, 0, 12));
  });

  it("has no bow to give without two stations, a length, or a member at all", () => {
    assert.deepEqual(memberBow(null, 10, 0.5), { y: 0, z: 0 });
    assert.deepEqual(memberBow([CANTILEVER[0]], 10, 0.5), { y: 0, z: 0 });
    assert.deepEqual(memberBow(CANTILEVER, 0, 0.5), { y: 0, z: 0 });
    // A station that states no rotation is a station with none, not an error.
    const flat = [
      { x: 0, u: [0, 0, 0] },
      { x: 10, u: [0, 0, TIP] },
    ];
    assert.ok(isCloseTo(memberBow(flat, 10, 0.5).z, 0, 12));
  });
});

const fs = require("node:fs/promises");
const path = require("node:path");
const { CompositeDisposable, Disposable, Emitter } = require("lumine");
const { APPEARANCES, APPEARANCE_IDS } = require("./appearance");
const { CAMERA_VIEW_IDS } = require("./camera-navigation");
const { DEFAULT_CYCLE_ID, DEFAULT_PERIOD, defaultCycle } = require("./animation");
const { compileRules, countRules, isReadableExpression, subjectKey } = require("./filter-rules");
const { buildSubjects, subjectsByKey } = require("./filter-types");
const { buildQuickFilterAliases } = require("./quick-filter-codes");
const { compileQuickFilter } = require("./quick-filter");
const { QuickFilterControl } = require("./quick-filter-control");
const { panelIsFocused, panelIsShowing } = require("./graviss-panel");
const { loadRenderer } = require("./renderer-loader");
const { toolbarIcon } = require("./toolbar-icons");
const { RESULT_KINDS } = require("./result-quantities");
const {
  LINE_ELEMENT_KINDS,
  validateChangeEvent,
  validateLoadCases,
  validateResult,
  validateDescription,
  validateGeometry,
  validateSession,
} = require("./validation");
const { PRINT_MARGIN_FRACTION, resizePrintRegion } = require("./print-region");
const {
  GravissViewDocument,
  graphicAt,
  insertGraphicAt,
  removeGraphicAt,
} = require("./view-document");

let nextSessionId = 1;

function coalesce(callback) {
  let pending = false;
  return () => {
    if (pending) return;
    pending = true;
    queueMicrotask(() => {
      pending = false;
      callback();
    });
  };
}

// How near an edge counts as grabbing it rather than the frame's middle.
// What is being shown of the analysis when a graphic says nothing about it. A
// scale of "auto" is the viewer choosing one from the field it was actually
// handed, rather than a number that suited whatever was open last.
const DEFAULT_RESULTS_STATE = Object.freeze({
  loadCaseId: null,
  kind: "displacement",
  component: "N",
  diagramScale: "auto",
  diagramPlane: "auto",
  diagramFlip: false,
  diagramFilled: true,
  diagramLabels: true,
  scale: "auto",
  cycle: null,
  period: null,
  cyclePosition: null,
  playing: false,
  colorByDisplacement: false,
});

// Nothing narrowed, which is the whole model. An empty list is not a filter
// that admits nothing; it is the absence of a question.
const DEFAULT_FILTER_STATE = Object.freeze({ rules: [] });

// The two dock surfaces the toolbar can bring up. Named here rather than taken
// from the panel modules, because the toolbar addresses a surface by its URI and
// has no business holding either panel - and a viewer is built long before
// anybody opens one.
const FILTER_PANEL_URI = "graviss://filter";
const RESULTS_PANEL_URI = "graviss://results";

function isObjectLike(value) {
  return Boolean(value) && typeof value === "object";
}

const REGION_GRAB_PIXELS = 7;
const REGION_CURSORS = Object.freeze({
  create: "crosshair",
  move: "move",
  n: "ns-resize",
  s: "ns-resize",
  e: "ew-resize",
  w: "ew-resize",
  nw: "nwse-resize",
  se: "nwse-resize",
  ne: "nesw-resize",
  sw: "nesw-resize",
});

// Every frame gesture is held behind one modifier, so the model keeps every
// unmodified pointer. It is Command on macOS and Control elsewhere, matching
// the cmdorctrl the keymaps use. Selection mode latches the same thing on for
// anyone who would rather not hold a key down.
function hasRegionModifier(event) {
  return process.platform === "darwin" ? Boolean(event.metaKey) : Boolean(event.ctrlKey);
}
const IDLE_FRAME_RATE_LABEL = "\u2014 FPS";
// Millimetres per wheel notch over the symbol-size field. Not the input's step
// attribute: a step constrains what counts as a valid value, and a size is any
// length at all.
const SYMBOL_WHEEL_STEP_MM = 5;

const BACKGROUND_OPTIONS = Object.freeze([
  Object.freeze({
    id: "auto",
    label: "Automatic",
    description: "Follow the active Lumine theme",
  }),
  ...APPEARANCE_IDS.map((id) =>
    Object.freeze({
      id,
      label: APPEARANCES[id].label,
      description: `Use the ${APPEARANCES[id].label.toLowerCase()} engineering palette`,
    }),
  ),
]);

const VIEW_COMMANDS = Object.freeze({
  "graviss:view-isometric": "iso",
  ...Object.fromEntries(CAMERA_VIEW_IDS.map((viewId) => [`graviss:view-${viewId}`, viewId])),
});

const PROJECTION_COMMANDS = Object.freeze({
  "graviss:perspective-projection": "perspective",
  "graviss:orthographic-projection": "orthographic",
});

const VISIBILITY_COMMANDS = Object.freeze({
  "graviss:toggle-members": "members",
  "graviss:toggle-shells": "shells",
  "graviss:toggle-nodes": "nodes",
  "graviss:toggle-supports": "supports",
  "graviss:toggle-springs": "springs",
  "graviss:toggle-couplings": "couplings",
  "graviss:toggle-mesh": "mesh",
  "graviss:toggle-grid": "grid",
  "graviss:toggle-axes": "axes",
  "graviss:toggle-local-axes": "localAxes",
});

const BACKGROUND_COMMANDS = Object.freeze(
  Object.fromEntries(APPEARANCE_IDS.concat("auto").map((id) => [`graviss:background-${id}`, id])),
);

const CAMERA_STEP_COMMANDS = Object.freeze({
  "graviss:move-left": { method: "moveCamera", argument: "left" },
  "graviss:move-right": { method: "moveCamera", argument: "right" },
  "graviss:move-up": { method: "moveCamera", argument: "up" },
  "graviss:move-down": { method: "moveCamera", argument: "down" },
  "graviss:rotate-left": { method: "rotateCamera", argument: "left" },
  "graviss:rotate-right": { method: "rotateCamera", argument: "right" },
  "graviss:rotate-up": { method: "rotateCamera", argument: "up" },
  "graviss:rotate-down": { method: "rotateCamera", argument: "down" },
  "graviss:zoom-in": { method: "zoomCamera", argument: "in" },
  "graviss:zoom-out": { method: "zoomCamera", argument: "out" },
});

// The tables above say what a command does; this says what to tell the reader
// about it. Keyed by the full command name and holding a `description` key, so
// that the name and its sentence sit together and `check-commands` in the
// editor can read both — the tables generate several of these names from an id
// list, and a generated name is one no static check can find.
//
// A command missing from here is one whose derived label is the whole story:
// Zoom In needs no second line, and the background variants name their own
// appearance.
const COMMAND_DESCRIPTIONS = Object.freeze({
  "graviss:fit-view": { description: "Zoom and centre until the whole model is in view." },
  "graviss:previous-graphic": { description: "Show the previous graphic of this model." },
  "graviss:next-graphic": { description: "Show the next graphic of this model." },
  "graviss:add-graphic": { description: "Add a blank graphic after this one and show it." },
  "graviss:delete-graphic": { description: "Delete this graphic; its neighbour takes its place." },
  "graviss:open-model-source": { description: "Choose the file that contains this model." },
  "graviss:retry-loading-model": { description: "Try loading the model again after a failure." },
  "graviss:choose-background": { description: "Pick what the model is drawn against." },
  "graviss:toggle-projection": {
    description: "Switch between the perspective and orthographic views.",
  },
  "graviss:view-isometric": { description: "Look at the model from an isometric angle." },
  "graviss:view-top": { description: "Look at the model from directly above." },
  "graviss:view-front": { description: "Look at the model from the front." },
  "graviss:view-right": { description: "Look at the model from the right." },
  "graviss:perspective-projection": {
    description: "Draw the model with distance making things smaller.",
  },
  "graviss:orthographic-projection": {
    description: "Draw the model flat, so lengths can be compared.",
  },
  "graviss:toggle-members": { description: "Show or hide the beam, truss and cable members." },
  "graviss:toggle-shells": { description: "Show or hide the shell and plate elements." },
  "graviss:toggle-nodes": { description: "Show or hide the structural nodes." },
  "graviss:toggle-supports": { description: "Show or hide the supports and their symbols." },
  "graviss:toggle-springs": { description: "Show or hide the spring elements." },
  "graviss:toggle-spring-stiffness-scaling": {
    description: "Scale spring symbols relative to the stiffest spring.",
  },
  "graviss:toggle-couplings": { description: "Show or hide the couplings between nodes." },
  "graviss:toggle-mesh": { description: "Show or hide the element mesh lines." },
  "graviss:toggle-grid": { description: "Show or hide the reference grid under the model." },
  "graviss:toggle-axes": { description: "Show or hide the global coordinate triad." },
  "graviss:toggle-local-axes": { description: "Show or hide each element's own axis triad." },
  "graviss:toggle-section-rendering": {
    description: "Draw the members at their real cross-section.",
  },
  "graviss:toggle-background-gradient": {
    description: "Grade the background lighter towards the top, or leave it flat.",
  },
  "graviss:move-left": { description: "Pan the view to the left." },
  "graviss:move-right": { description: "Pan the view to the right." },
  "graviss:move-up": { description: "Pan the view upwards." },
  "graviss:move-down": { description: "Pan the view downwards." },
  "graviss:rotate-left": { description: "Turn the model to the left." },
  "graviss:rotate-right": { description: "Turn the model to the right." },
  "graviss:rotate-up": { description: "Tip the model away from you." },
  "graviss:rotate-down": { description: "Tip the model towards you." },
  "graviss:save-as-image": { description: "Write the print region to an image file." },
  "graviss:copy-to-clipboard": { description: "Copy the print region to the clipboard." },
  "graviss:select-print-region": { description: "Drag out the region that save and copy use." },
  "graviss:set-print-region-from-view": {
    description: "Use whatever is now on screen as the print region.",
  },
  "graviss:enter-selection-mode": { description: "Start picking a print region with the pointer." },
  "graviss:exit-selection-mode": { description: "Stop picking a print region." },
  "graviss:auto-select": { description: "Fit the print region to the model, trimming the empty." },
  "graviss:auto-select-with-border": {
    description: "Fit the print region to the model and keep a margin.",
  },
  "graviss:clear-print-region": {
    description: "Forget the print region, so the whole view is used.",
  },
});

// The metadata a command carries: its description, plus whatever the call site
// adds of its own.
function metadataFor(commandName, extra = {}) {
  return { ...COMMAND_DESCRIPTIONS[commandName], ...extra };
}

class GravissView {
  constructor(session, options = {}) {
    validateSession(session);
    this.session = session;
    this.sessionOwnership = require("./session-ownership").retainSession(session);
    this.options = options;
    this.emitter = new Emitter();
    this.subscriptions = new CompositeDisposable();
    this.viewDocument = createViewDocument(options);
    this.viewDocument?.retain();
    this.cameraStates = new Map(options.cameraStates || []);
    this.copyPresentation = options.copyPresentation || null;
    this.uri =
      (options.uriTracksPath && this.getPath()) ||
      options.uri ||
      `graviss://session/${nextSessionId++}`;
    this.deserializer = options.deserializer || "GravissView";
    this.title = this.resolveTitle();
    this.restorable = Boolean(options.restorable);
    this.graphics = normalizeGraphics(this.viewDocument?.getData().graphics || options.graphics);
    this.activeGraphicIndex = clampGraphicIndex(
      options.activeGraphic ?? this.viewDocument?.getData().activeGraphic,
      this.graphics.length,
    );
    this.appearance = options.appearance || this.activeGraphic?.appearance || "auto";
    this.destroyed = false;
    this.hasTerminatedPendingState = false;
    this.renderer = null;
    this.description = null;
    this.geometry = null;
    this.sessionSubscription = null;
    this.sessionObservation = null;
    this.modelLoad = null;
    // What the analysis offers and what is being shown of it. Read once a model
    // has loaded, because a model with no results at all is the ordinary case
    // and must never be asked for any.
    this.loadCases = [];
    this.resultsError = null;
    this.resultsIndexError = null;
    this.failedLoadCaseId = null;
    this.failedResultKind = null;
    this.result = null;
    this.resultRequest = 0;
    this.resultRead = null;
    this.resultSelection = null;
    this.resultsState = { ...DEFAULT_RESULTS_STATE };
    this.filterState = { ...DEFAULT_FILTER_STATE, rules: [] };
    this.filterSubjects = [];
    this.subjectsByKey = new Map();
    this.panelFilterPredicate = null;
    this.quickFilterText = "";
    this.quickFilterPredicate = null;
    this.quickFilterIssue = null;
    this.quickFilterAppliedIssue = null;
    this.quickFilterAliases = new Map();
    // Rows are identified by a counter rather than by their position, so that
    // dragging one does not move another row's focus and caret onto it.
    this.nextRuleId = 0;
    this.reloadRequested = false;
    this.backgroundList = null;
    this.backgroundListHost = null;
    this.selectionMode = false;
    this.modifierHeld = false;
    this.element = this.createElement();
    this.bindInterface();
    this.load();
  }

  createElement() {
    const element = document.createElement("div");
    // Never native-key-bindings on the root: core resolves every arrow under
    // that class to native! at higher specificity than the package keymap, so
    // the camera keys would go dead. The symbol field carries it alone.
    element.className = "graviss pane-item is-loading";
    element.tabIndex = -1;
    element.innerHTML = `
      <header class="graviss-toolbar" role="toolbar" aria-label="Graviss controls">
        <div class="btn-group btn-group-sm graviss-graphic-actions" role="group" aria-label="Graphics">
          <button type="button" class="btn graviss-toolbar-button" data-action="previous-graphic" data-command="graviss:previous-graphic" aria-label="Previous graphic">${toolbarIcon("previous-graphic")}</button>
          <span class="btn graviss-graphic-counter" role="status" aria-live="polite" aria-atomic="true">0/0</span>
          <button type="button" class="btn graviss-toolbar-button" data-action="next-graphic" data-command="graviss:next-graphic" aria-label="Next graphic">${toolbarIcon("next-graphic")}</button>
        </div>
        <div class="btn-group btn-group-sm graviss-graphic-edit" role="group" aria-label="Edit the graphics">
          <button type="button" class="btn graviss-toolbar-button" data-action="add-graphic" data-command="graviss:add-graphic" aria-label="Add graphic">${toolbarIcon("add-graphic")}</button>
          <button type="button" class="btn graviss-toolbar-button" data-action="delete-graphic" data-command="graviss:delete-graphic" aria-label="Delete graphic">${toolbarIcon("delete-graphic")}</button>
        </div>
        <div class="btn-group btn-group-sm graviss-view-actions" role="group" aria-label="Camera views">
          <button type="button" class="btn graviss-toolbar-button" data-action="fit" data-command="graviss:fit-view" aria-label="Fit model">${toolbarIcon("fit")}</button>
          <button type="button" class="btn graviss-toolbar-button" data-view="iso" data-command="graviss:view-isometric" aria-label="Isometric view">${toolbarIcon("isometric")}</button>
          <button type="button" class="btn graviss-toolbar-button" data-view="top" data-command="graviss:view-top" aria-label="Top view">${toolbarIcon("top")}</button>
          <button type="button" class="btn graviss-toolbar-button" data-view="front" data-command="graviss:view-front" aria-label="Front view">${toolbarIcon("front")}</button>
          <button type="button" class="btn graviss-toolbar-button" data-view="right" data-command="graviss:view-right" aria-label="Right view">${toolbarIcon("right")}</button>
        </div>
        <div class="btn-group btn-group-sm graviss-projection-actions" role="group" aria-label="Camera projection">
          <button type="button" class="btn graviss-toolbar-button selected" data-projection="perspective" data-command="graviss:perspective-projection" aria-label="Perspective projection" aria-pressed="true">${toolbarIcon("perspective")}</button>
          <button type="button" class="btn graviss-toolbar-button" data-projection="orthographic" data-command="graviss:orthographic-projection" aria-label="Orthographic projection" aria-pressed="false">${toolbarIcon("orthographic")}</button>
        </div>
        <div class="btn-group btn-group-sm graviss-background-control" role="group" aria-label="Model appearance">
          <button type="button" class="btn graviss-toolbar-button selected" data-action="toggle-gradient" data-command="graviss:toggle-background-gradient" aria-label="Use a flat background" aria-pressed="true">${toolbarIcon("gradient")}</button>
          <button type="button" class="btn graviss-toolbar-button graviss-background-button" data-action="background" data-command="graviss:choose-background" aria-label="Choose model background" aria-haspopup="dialog" aria-expanded="false">${toolbarIcon("background")}</button>
        </div>
        <div class="btn-group btn-group-sm graviss-section-rendering" role="group" aria-label="Section rendering">
          <button type="button" class="btn graviss-toolbar-button selected" data-action="toggle-sections" data-command="graviss:toggle-section-rendering" aria-label="Draw elements without their sections" aria-pressed="true">${toolbarIcon("sections")}</button>
        </div>
        <div class="btn-group btn-group-sm graviss-visibility" role="group" aria-label="Visible entities">
          <button type="button" class="btn graviss-toolbar-button selected" data-visible="members" data-command="graviss:toggle-members" aria-label="Show members" aria-pressed="true">${toolbarIcon("members")}</button>
          <button type="button" class="btn graviss-toolbar-button selected" data-visible="shells" data-command="graviss:toggle-shells" aria-label="Show shells" aria-pressed="true">${toolbarIcon("shells")}</button>
          <button type="button" class="btn graviss-toolbar-button" data-visible="nodes" data-command="graviss:toggle-nodes" aria-label="Show nodes" aria-pressed="false">${toolbarIcon("nodes")}</button>
          <button type="button" class="btn graviss-toolbar-button selected" data-visible="supports" data-command="graviss:toggle-supports" aria-label="Show supports" aria-pressed="true">${toolbarIcon("supports")}</button>
          <button type="button" class="btn graviss-toolbar-button selected" data-visible="springs" data-command="graviss:toggle-springs" aria-label="Show springs" aria-pressed="true">${toolbarIcon("springs")}</button>
          <button type="button" class="btn graviss-toolbar-button" data-action="toggle-spring-stiffness-scaling" data-command="graviss:toggle-spring-stiffness-scaling" aria-label="Scale springs by stiffness" aria-pressed="false">${toolbarIcon("spring-scale")}</button>
          <button type="button" class="btn graviss-toolbar-button selected" data-visible="couplings" data-command="graviss:toggle-couplings" aria-label="Show couplings" aria-pressed="true">${toolbarIcon("couplings")}</button>
          <button type="button" class="btn graviss-toolbar-button selected" data-visible="mesh" data-command="graviss:toggle-mesh" aria-label="Show mesh" aria-pressed="true">${toolbarIcon("mesh")}</button>
          <button type="button" class="btn graviss-toolbar-button" data-visible="grid" data-command="graviss:toggle-grid" aria-label="Show grid" aria-pressed="false">${toolbarIcon("grid")}</button>
          <button type="button" class="btn graviss-toolbar-button selected" data-visible="axes" data-command="graviss:toggle-axes" aria-label="Show axes" aria-pressed="true">${toolbarIcon("axes")}</button>
          <button type="button" class="btn graviss-toolbar-button" data-visible="localAxes" data-command="graviss:toggle-local-axes" aria-label="Show local axes" aria-pressed="false">${toolbarIcon("local-axes")}</button>
        </div>
        <input type="number" class="input-text graviss-symbol-input graviss-symbol-size native-key-bindings" min="0" max="1000" step="any" aria-label="Symbol size in millimetres">
        <span class="graviss-quick-filter-host"></span>
        <div class="btn-group btn-group-sm graviss-panel-actions" role="group" aria-label="Model panels">
          <button type="button" class="btn graviss-toolbar-button" data-panel="${FILTER_PANEL_URI}" data-action="filter-panel" data-command="graviss:toggle-focus-filter-panel" aria-label="Focus Filter" aria-pressed="false">${toolbarIcon("filter-panel")}</button>
          <button type="button" class="btn graviss-toolbar-button" data-panel="${RESULTS_PANEL_URI}" data-action="results-panel" data-command="graviss:toggle-focus-results-panel" aria-label="Focus Results" aria-pressed="false">${toolbarIcon("results-panel")}</button>
        </div>
        <div class="btn-group btn-group-sm graviss-image-actions" role="group" aria-label="Picture output">
          <button type="button" class="btn graviss-toolbar-button" data-action="save-as-image" data-command="graviss:save-as-image" aria-label="Save as image">${toolbarIcon("save-image")}</button>
          <button type="button" class="btn graviss-toolbar-button" data-action="copy-image" data-command="graviss:copy-to-clipboard" aria-label="Copy image to clipboard">${toolbarIcon("copy-image")}</button>
        </div>
        <div class="btn-group btn-group-sm graviss-source-control" role="group" aria-label="Source">
        </div>
      </header>
      <main class="graviss-workspace">
        <section class="graviss-viewport" aria-label="FEM model viewport">
          <div class="graviss-canvas-host"></div>
          <span class="graviss-fps-counter" role="status" aria-live="off" aria-label="Render frame rate idle">${IDLE_FRAME_RATE_LABEL}</span>
          <div class="graviss-status graviss-loading">
            <span class="loading loading-spinner-tiny inline-block"></span>
            <span>Loading model geometry…</span>
          </div>
          <div class="graviss-status graviss-error" hidden>
            <strong>Could not open this FEM model</strong>
            <span class="graviss-error-message"></span>
            <div class="graviss-error-actions">
              ${typeof this.options.openModelSource === "function" ? '<button type="button" class="btn" data-action="open-model-source" data-command="graviss:open-model-source">Open</button>' : ""}
              <button type="button" class="btn btn-primary" data-action="retry" data-command="graviss:retry-loading-model">Retry</button>
            </div>
          </div>
          <div class="graviss-print-region" aria-hidden="true" hidden></div>
          <div class="graviss-region-marquee" aria-hidden="true" hidden></div>
          <div class="graviss-orbit-pivot" aria-hidden="true" hidden></div>
          <div class="graviss-camera-navigator" role="group" aria-label="Camera navigation">
            <canvas class="graviss-view-cube" tabindex="0" aria-label="Interactive 3D view cube. Click a face, edge, or corner to orient the model."></canvas>
          </div>
          <div class="graviss-axis-gizmo" aria-label="Global axes" hidden>
            <svg viewBox="0 0 84 84" aria-hidden="true">
              <g class="graviss-gizmo-axis is-x" data-gizmo-axis="x">
                <line x1="42" y1="42" x2="69" y2="42"></line>
                <circle cx="69" cy="42" r="2"></circle>
                <text x="75" y="42">X</text>
              </g>
              <g class="graviss-gizmo-axis is-y" data-gizmo-axis="y">
                <line x1="42" y1="42" x2="42" y2="15"></line>
                <circle cx="42" cy="15" r="2"></circle>
                <text x="42" y="9">Y</text>
              </g>
              <g class="graviss-gizmo-axis is-z" data-gizmo-axis="z">
                <line x1="42" y1="42" x2="42" y2="69"></line>
                <circle cx="42" cy="69" r="2"></circle>
                <text x="42" y="77">Z</text>
              </g>
              <circle class="graviss-gizmo-origin" cx="42" cy="42" r="3"></circle>
            </svg>
          </div>
        </section>
      </main>
    `;
    this.updateAppearanceControls(element);
    this.updateGraphicControls(element);
    return element;
  }

  get activeGraphic() {
    return this.graphics[this.activeGraphicIndex] || null;
  }

  didAttachToWindow({ document }) {
    this.bindPrintRegionInteraction();
    this.renderer?.bindDocument?.(document);
  }

  bindInterface() {
    this.quickFilterControl = new QuickFilterControl(this);
    this.quickFilterEditor = this.quickFilterControl.editor;
    this.quickFilterError = this.quickFilterControl.error;
    this.element
      .querySelector(".graviss-quick-filter-host")
      .replaceWith(this.quickFilterControl.element);
    this.subscriptions.add(new Disposable(() => this.quickFilterControl.destroy()));
    this.onClick = (event) => {
      const button = event.target.closest("button[data-command]");
      if (!button || !this.element.contains(button)) return;
      this.dispatchCommand(button.dataset.command);
    };
    this.onContextMenu = (event) => {
      if (!event.target.closest(".graviss-viewport")) return;
      event.preventDefault();
      event.stopPropagation();
    };
    const sizeInput = this.element.querySelector(".graviss-symbol-input");
    // The field is in millimetres, which is what anyone says a mark's size in;
    // everything behind it is metres, like every other length here.
    this.onSymbolInput = (event) => this.setSymbolSize(Number(event.target.value) / 1000);
    // A size is a length, and a length is easier turned than typed: the wheel
    // over the field steps it five millimetres a notch, and ten times that
    // with shift held for crossing the range. The field itself steps "any" —
    // a step attribute constrains what counts as a valid value, and a mark
    // sized from the model is any length at all, which the browser would
    // otherwise flag red in its own field.
    this.onSymbolWheel = (event) => {
      event.preventDefault();
      const step = (SYMBOL_WHEEL_STEP_MM / 1000) * (event.shiftKey ? 10 : 1);
      const next = this.renderer ? this.renderer.getSymbolSize() : 0;
      this.setSymbolSize(next - Math.sign(event.deltaY) * step);
    };
    sizeInput.addEventListener("input", this.onSymbolInput);
    sizeInput.addEventListener("wheel", this.onSymbolWheel, { passive: false });
    // A focused panel must keep focus until the click command can decide to
    // hand it back. Otherwise the ordinary button focus is important: in a
    // split centre it activates the model whose toolbar was clicked, and that
    // is what makes every shared panel follow the addressed model.
    this.onPanelMouseDown = (event) => {
      const button = event.target.closest("button[data-panel]");
      if (button && panelIsFocused(button.dataset.panel)) event.preventDefault();
    };
    this.element.addEventListener("mousedown", this.onPanelMouseDown);
    this.element.addEventListener("click", this.onClick);
    this.element.addEventListener("contextmenu", this.onContextMenu);
    const refreshTheme = () => {
      if (!this.renderer) return;
      const changed = this.renderer.applyTheme();
      // Theme stylesheets are attached from inside a View Transition callback.
      // Paint the WebGL buffer before that callback settles so its new-state
      // snapshot contains the new palette rather than the previous frame.
      if (changed) this.renderer.flushRender();
    };
    const updateActivatedTheme = coalesce(refreshTheme);
    this.subscriptions.add(
      lumine.commands.add(this.element, this.createViewerCommands()),
      lumine.themes.onDidChangeVariables(refreshTheme),
      lumine.workspace.getCenter().onDidChangeActivePaneItem((item) => {
        // A restored background tab can finish loading while its element is
        // detached from the pane. Computed CSS then yields fallback colours,
        // and no theme event follows merely because the tab became visible.
        // Pane activation is the exact event that makes those styles real.
        if (item === this) updateActivatedTheme();
      }),
      lumine.config.observe("graviss.orbitAroundPointer", () => this.applyPointerSettings()),
      lumine.config.observe("graviss.zoomTowardPointer", () => this.applyPointerSettings()),
      lumine.config.observe("graviss.smoothZoom", () => this.applyPointerSettings()),
      lumine.config.observe("graviss.showOrbitPivot", () => this.applyPointerSettings()),
      // A panel can come and go without this viewer doing anything - another
      // viewer's button, the dock's own tabs, a pane closing - so the buttons
      // are told by the workspace rather than only by their own clicks.
      ...[
        lumine.workspace.getLeftDock(),
        lumine.workspace.getRightDock(),
        lumine.workspace.getBottomDock(),
      ].flatMap((dock) => [
        dock.onDidChangeVisible(() => this.updatePanelControls()),
        dock.onDidChangeActivePaneItem(() => this.updatePanelControls()),
      ]),
    );
    this.updatePanelControls();
    this.bindTooltips();
    this.bindPrintRegionInteraction();
    this.subscriptions.add(new Disposable(() => this.printRegionInteraction?.dispose()));
    this.bindViewDocument();
  }

  bindTooltips() {
    for (const button of this.element.querySelectorAll(".graviss-toolbar button[data-command]")) {
      this.subscriptions.add(
        lumine.tooltips.add(button, {
          title: tooltipLabel,
          keyBindingCommand: button.dataset.command,
          keyBindingTarget: button,
        }),
      );
    }
    for (const element of this.element.querySelectorAll(".graviss-graphic-counter")) {
      this.subscriptions.add(lumine.tooltips.add(element, { title: tooltipLabel }));
    }
    this.bindCubeTooltip(this.element.querySelector(".graviss-view-cube"));
    this.subscriptions.add(
      new Disposable(() => {
        const owner = this.cubeTooltipOwner;
        this.cubeTooltipOwner = null;
        owner?.resource?.dispose();
      }),
    );
  }

  bindCubeTooltip(canvas) {
    if (this.destroyed) return;
    const previous = this.cubeTooltipOwner;
    const owner = { canvas, resource: null };
    this.cubeTooltipOwner = owner;
    previous?.resource?.dispose();
    if (this.destroyed || this.cubeTooltipOwner !== owner) return;
    const resource = lumine.tooltips.add(canvas, { title: tooltipLabel });
    if (
      this.destroyed ||
      this.cubeTooltipOwner !== owner ||
      this.element.querySelector(".graviss-view-cube") !== canvas
    )
      resource.dispose();
    else owner.resource = resource;
  }

  createViewerCommands() {
    const commands = {
      "core:undo": exclusiveCommand(() => this.undo()),
      "core:redo": exclusiveCommand(() => this.redo()),
      "graviss:fit-view": viewerCommand(
        () => this.performViewerAction(() => this.renderer?.fitView()),
        metadataFor("graviss:fit-view"),
      ),
      "graviss:previous-graphic": viewerCommand(
        () => this.performViewerAction(() => this.switchGraphic(-1)),
        metadataFor("graviss:previous-graphic"),
      ),
      "graviss:next-graphic": viewerCommand(
        () => this.performViewerAction(() => this.switchGraphic(1)),
        metadataFor("graviss:next-graphic"),
      ),
      "graviss:add-graphic": viewerCommand(
        () => this.performViewerAction(() => this.addGraphic()),
        metadataFor("graviss:add-graphic"),
      ),
      "graviss:delete-graphic": viewerCommand(
        () => this.performViewerAction(() => this.deleteGraphic()),
        metadataFor("graviss:delete-graphic"),
      ),
      "graviss:activate-graphic": viewerCommand(
        (event) => {
          const activated = this.performViewerAction(() =>
            this.activateGraphic(event.detail?.graphicIndex),
          );
          if (event.detail && typeof event.detail === "object") {
            event.detail.activated = activated;
          }
          return activated;
        },
        { hiddenInCommandPalette: true },
      ),
      "graviss:choose-background": viewerCommand(
        () => this.performViewerAction(() => this.showBackgroundList()),
        metadataFor("graviss:choose-background", { modal: "Model background" }),
      ),
      "graviss:toggle-projection": viewerCommand(
        () => this.performViewerAction(() => this.renderer?.toggleProjection()),
        metadataFor("graviss:toggle-projection"),
      ),
      "graviss:retry-loading-model": viewerCommand(
        () => this.performViewerAction(() => this.retryLoadingModel()),
        metadataFor("graviss:retry-loading-model"),
      ),
    };
    if (typeof this.options.openModelSource === "function") {
      commands["graviss:open-model-source"] = viewerCommand(
        () => this.performViewerAction(() => this.openModelSource()),
        metadataFor("graviss:open-model-source", { hiddenInCommandPalette: true }),
      );
    }
    for (const [commandName, viewId] of Object.entries(VIEW_COMMANDS)) {
      commands[commandName] = viewerCommand(
        (event) =>
          this.performViewerAction(() =>
            this.renderer?.setStandardView(viewId, {
              animate: event.detail?.animate === true,
            }),
          ),
        metadataFor(commandName),
      );
    }
    for (const [commandName, projection] of Object.entries(PROJECTION_COMMANDS)) {
      commands[commandName] = viewerCommand(
        () => this.performViewerAction(() => this.renderer?.setProjection(projection)),
        metadataFor(commandName),
      );
    }
    for (const [commandName, name] of Object.entries(VISIBILITY_COMMANDS)) {
      commands[commandName] = viewerCommand(
        () => this.performViewerAction(() => this.toggleVisibility(name)),
        metadataFor(commandName),
      );
    }
    commands["graviss:toggle-section-rendering"] = viewerCommand(
      () => this.performViewerAction(() => this.toggleSectionRendering()),
      metadataFor("graviss:toggle-section-rendering"),
    );
    commands["graviss:toggle-spring-stiffness-scaling"] = viewerCommand(
      () => this.performViewerAction(() => this.toggleSpringStiffnessScaling()),
      metadataFor("graviss:toggle-spring-stiffness-scaling"),
    );
    commands["graviss:toggle-background-gradient"] = viewerCommand(
      () => this.performViewerAction(() => this.toggleBackgroundGradient()),
      metadataFor("graviss:toggle-background-gradient"),
    );
    commands["graviss:save-as-image"] = viewerCommand(
      () => this.performViewerAction(() => this.saveAsImage()),
      metadataFor("graviss:save-as-image"),
    );
    commands["graviss:copy-to-clipboard"] = viewerCommand(
      () => this.performViewerAction(() => this.copyImage()),
      metadataFor("graviss:copy-to-clipboard"),
    );
    commands["graviss:select-print-region"] = viewerCommand(
      () => this.performViewerAction(() => this.selectPrintRegion()),
      metadataFor("graviss:select-print-region"),
    );
    commands["graviss:set-print-region-from-view"] = viewerCommand(
      () => this.performViewerAction(() => this.setPrintRegionFromView()),
      metadataFor("graviss:set-print-region-from-view"),
    );
    commands["graviss:enter-selection-mode"] = viewerCommand(
      () => this.performViewerAction(() => this.setSelectionMode(true)),
      metadataFor("graviss:enter-selection-mode"),
    );
    commands["graviss:exit-selection-mode"] = viewerCommand(
      () => this.performViewerAction(() => this.setSelectionMode(false)),
      metadataFor("graviss:exit-selection-mode"),
    );
    commands["graviss:auto-select"] = viewerCommand(
      () => this.performViewerAction(() => this.autoSelectPrintRegion()),
      metadataFor("graviss:auto-select"),
    );
    commands["graviss:auto-select-with-border"] = viewerCommand(
      () => this.performViewerAction(() => this.autoSelectPrintRegion(PRINT_MARGIN_FRACTION)),
      metadataFor("graviss:auto-select-with-border"),
    );
    commands["graviss:clear-print-region"] = viewerCommand(
      () => this.performViewerAction(() => this.clearPrintRegion()),
      metadataFor("graviss:clear-print-region"),
    );
    for (const [commandName, appearance] of Object.entries(BACKGROUND_COMMANDS)) {
      commands[commandName] = viewerCommand(
        () => this.performViewerAction(() => this.setAppearance(appearance)),
        metadataFor(commandName),
      );
    }
    for (const [commandName, { method, argument }] of Object.entries(CAMERA_STEP_COMMANDS)) {
      commands[commandName] = viewerCommand(
        () => this.performViewerAction(() => this.renderer?.[method](argument)),
        metadataFor(commandName),
      );
    }
    return commands;
  }

  dispatchCommand(commandName, detail) {
    return lumine.commands.dispatch(this.element, commandName, detail);
  }

  performViewerAction(action) {
    this.flushPendingCameraHistory();
    return action();
  }

  openModelSource() {
    if (typeof this.options.openModelSource !== "function") return false;
    return this.options.openModelSource(this);
  }

  retryLoadingModel() {
    if (typeof this.options.retryLoadingModel !== "function") return this.load();
    return this.options.retryLoadingModel(this);
  }

  // Not every switch is on the toolbar - the member kinds are the filter
  // panel's - so the button is where the state is shown rather than where it is
  // kept. A name the renderer does not know is refused, which is what stops a
  // typo being written into the document as a switch nothing will ever read.
  toggleVisibility(name) {
    if (this.renderer && !(name in this.renderer.visibility)) return false;
    const visible = !this.isVisible(name);
    const button = this.element.querySelector(`button[data-visible="${name}"]`);
    if (!button && !this.renderer) return false;
    if (button) this.updateVisibilityControl(button, visible);
    this.renderer?.setVisibility(name, visible);
    this.updateActiveGraphic((graphic) => {
      graphic.visibility ||= {};
      graphic.visibility[name] = visible;
    }, "visibility");
    // What is drawn has changed, and the counts a panel puts beside each kind
    // are counts of exactly that - so this is the same event a filter fires
    // rather than a second one meaning the same thing.
    this.emitter.emit("did-change-filter");
    return visible;
  }

  isVisible(name) {
    const button = this.element.querySelector(`button[data-visible="${name}"]`);
    if (button) return button.getAttribute("aria-pressed") === "true";
    return this.renderer ? this.renderer.visibility[name] !== false : false;
  }

  setVisibility(name, visible) {
    const next = Boolean(visible);
    if (this.isVisible(name) === next) return next;
    return this.toggleVisibility(name);
  }

  bindViewDocument() {
    if (!this.viewDocument) return;
    this.subscriptions.add(
      this.viewDocument.onDidChange(({ data, reason }) => {
        // Reload and history restoration have dedicated callbacks that apply
        // the complete document, including its active graphic, exactly once.
        if (reason !== "reload" && reason !== "undo" && reason !== "redo") {
          this.syncGraphicsFromDocument(data);
        }
      }),
      this.viewDocument.onDidReload((data) => this.reloadViewDocument(data)),
      this.viewDocument.onDidRestoreHistory(({ data }) => this.reloadViewDocument(data)),
      this.viewDocument.onDidChangeFileState((fileState) => {
        if (fileState !== "unmodified") this.terminatePendingState();
        this.emitter.emit("did-change-file-state", fileState);
      }),
      this.viewDocument.onDidChangePath((filePath) => this.didChangePath(filePath)),
      this.viewDocument.onDidSave((event) => this.emitter.emit("did-save", event)),
    );
  }

  didChangePath(filePath) {
    // A listener on another split may already have moved the document again.
    if (this.destroyed || this.getPath() !== filePath) return;
    const oldURI = this.uri;
    if (this.options.uriTracksPath) this.uri = filePath;
    this.title = this.resolveTitle();
    if (this.uri !== oldURI) this.emitter.emit("did-change-uri", { oldURI, newURI: this.uri });
    if (this.destroyed || this.getPath() !== filePath) return;
    this.emitter.emit("did-change-path", filePath);
    this.emitter.emit("did-change-title");
  }

  async load() {
    if (this.destroyed || this.loading) return;
    this.cancelResultSelection();
    const session = this.session;
    const request = { session };
    this.modelLoad = request;
    const current = () => !this.destroyed && this.session === session && this.modelLoad === request;
    this.loading = true;
    this.showLoading();
    this.updateFrameRate(null);
    const previousRenderer = this.renderer;
    this.renderer = null;
    try {
      previousRenderer?.destroy();
      if (!current()) return;
      const described = await session.describe();
      if (!current()) return;
      const description = validateDescription(described);
      if (!current()) return;
      this.description = description;
      this.observeSessionChanges(session);
      if (!current()) return;
      const sourceGeometry = await session.getGeometry();
      if (!current()) return;
      const geometry = validateGeometry(sourceGeometry);
      if (!current()) return;
      this.geometry = geometry;
      // Which dimensions this model can be narrowed by, worked out once: the
      // kind-narrowed variants depend on what the model actually holds, and
      // that does not change until another one is loaded.
      this.filterSubjects = buildSubjects(geometry);
      this.subjectsByKey = subjectsByKey(this.filterSubjects);
      this.quickFilterAliases = buildQuickFilterAliases(geometry, this.filterSubjects);
      if (!current()) return;
      const { DEFAULT_VISIBILITY, GravissRenderer } = await loadRenderer();
      if (!current()) return;
      this.defaultVisibility = DEFAULT_VISIBILITY;
      let renderer;
      const rendererCurrent = () =>
        current() || (!this.destroyed && this.session === session && this.renderer === renderer);
      const ownedCallback =
        (callback) =>
        (...args) => {
          if (rendererCurrent()) return callback(...args);
        };
      renderer = await GravissRenderer.create(
        this.element.querySelector(".graviss-canvas-host"),
        geometry,
        {
          onProjectionChange: ownedCallback((projection) => this.updateProjection(projection)),
          onCameraChange: ownedCallback((camera) => this.updateCamera(camera)),
          onFrameRate: ownedCallback((fps) => this.updateFrameRate(fps)),
          onAnimationPositionChange: ownedCallback((position) =>
            this.emitter.emit("did-change-animation-position", position),
          ),
          onViewSelect: ownedCallback((viewId) =>
            this.dispatchCommand(`graviss:view-${viewId}`, { animate: true }),
          ),
          onSelectionChange: ownedCallback((selection) =>
            this.emitter.emit("did-change-selection", selection),
          ),
          coordinateSystem: description.model.coordinateSystem,
        },
        {
          deferInitialRender: true,
          shellDeformationBackend: this.options.shellDeformationBackend,
        },
      );
      if (!current()) {
        renderer.destroy();
        return;
      }
      this.renderer = renderer;
      this.bindCubeTooltip(renderer.viewCube.canvas);
      if (!current() || this.renderer !== renderer) return;
      this.applyPointerSettings();
      if (!current() || this.renderer !== renderer) return;
      // Before the graphic is applied, because a graphic may name a case to
      // show and nothing can be shown until the list of them is known.
      const loadCases = await this.readLoadCases();
      if (!loadCases || !current() || this.renderer !== renderer) return;
      // A saved graphic can include a result which arrives asynchronously.
      // Keep the new scene paused and covered until that final piece has been
      // applied, then paint and reveal one complete frame.
      await this.applyActiveGraphic();
      if (!current() || this.renderer !== renderer) return;
      if (this.copyPresentation) {
        const state = this.copyPresentation;
        this.copyPresentation = null;
        this.appearance = state.appearance;
        renderer.setAppearance(state.appearance);
        this.applyFilterState(state.filter, { record: false, defer: true });
        this.applyQuickFilter(state.quickFilter, { record: false, restore: true });
        await this.applyGraphicResults(state.results);
        if (!current() || this.renderer !== renderer) return;
        if (state.camera) renderer.applyCameraState(state.camera);
        renderer.restoreSelection(state.selection);
      }
      renderer.resumeRendering();
      if (!current() || this.renderer !== renderer) return;
      this.title = this.resolveTitle(description.model.title);
      this.hideStatus();
      this.emitter.emit("did-change-title");
      if (!current() || this.renderer !== renderer) return;
      this.emitter.emit("did-load-model", {
        description: this.description,
        geometry: this.geometry,
      });
    } catch (error) {
      if (current()) this.showError(error);
    } finally {
      if (this.modelLoad === request) {
        this.modelLoad = null;
        this.loading = false;
        // A source change or adopted session can arrive while this load is in
        // flight. Run the held request after this read instead of dropping it.
        if (this.reloadRequested && !this.destroyed) {
          this.reloadRequested = false;
          void this.load();
        }
      }
    }
  }

  // Take a session in place of the one held, and load from it. A viewer opened
  // before its source package registered has nothing to read from and says so;
  // this is how it is handed the real thing once there is one, without closing
  // and reopening the pane and losing the camera the document holds.
  adoptSession(session) {
    if (this.destroyed || !session || session === this.session) return false;
    validateSession(session);
    this.cancelResultSelection();
    const previousOwnership = this.sessionOwnership;
    const subscription = this.sessionSubscription;
    this.sessionSubscription = null;
    this.sessionObservation = null;
    this.session = session;
    this.sessionOwnership = require("./session-ownership").retainSession(session);
    subscription?.dispose();
    previousOwnership.dispose();
    if (this.destroyed || this.session !== session) return true;
    if (this.loading) this.reloadRequested = true;
    else void this.load();
    return true;
  }

  // A source that can tell Graviss it changed gets one subscription per load.
  // Reloading re-subscribes, so a session swapped in by a retry is watched too.
  observeSessionChanges(session = this.session) {
    const previous = this.sessionSubscription;
    this.sessionSubscription = null;
    const observation = { session };
    this.sessionObservation = observation;
    previous?.dispose();
    const current = () =>
      !this.destroyed && this.session === session && this.sessionObservation === observation;
    if (!current() || typeof session.onDidChange !== "function") return;
    const subscription = session.onDidChange((event) => {
      if (current()) this.didChangeSource(validateChangeEvent(event));
    });
    if (current()) this.sessionSubscription = subscription;
    else subscription.dispose();
  }

  // Every scope Graviss understands today is a geometry change, so a report
  // rebuilds the scene. The camera survives it; it belongs to the view document.
  didChangeSource({ scope }) {
    if (this.destroyed) return scope;
    if (this.loading) this.reloadRequested = true;
    else void this.load();
    return scope;
  }

  showLoading() {
    this.element.classList.add("is-loading");
    this.element.querySelector(".graviss-loading").hidden = false;
    this.element.querySelector(".graviss-error").hidden = true;
    this.setModelPresentation("loading");
  }

  updateFrameRate(fps) {
    const counter = this.element.querySelector(".graviss-fps-counter");
    if (!counter) return;
    const active = Number.isFinite(fps) && fps > 0;
    const value = active ? Math.round(fps) : null;
    counter.textContent = active ? `${value} FPS` : IDLE_FRAME_RATE_LABEL;
    counter.dataset.active = String(active);
    counter.setAttribute(
      "aria-label",
      active ? `Render frame rate ${value} frames per second` : "Render frame rate idle",
    );
  }

  hideStatus() {
    this.element.classList.remove("is-loading");
    this.element.querySelector(".graviss-loading").hidden = true;
    this.element.querySelector(".graviss-error").hidden = true;
    this.setModelPresentation("ready");
  }

  showError(error) {
    this.element.querySelector(".graviss-loading").hidden = true;
    const errorElement = this.element.querySelector(".graviss-error");
    errorElement.hidden = false;
    const needsSource = error?.code === "GRAVISS_SOURCE_REQUIRED";
    errorElement.querySelector("strong").textContent = needsSource
      ? "New Graviss View"
      : "Could not open this FEM model";
    const openSource = errorElement.querySelector('[data-action="open-model-source"]');
    if (openSource) openSource.textContent = needsSource ? "Open Model Source…" : "Open";
    const message = error?.message || String(error);
    errorElement.querySelector(".graviss-error-message").textContent = message;
    this.setModelPresentation("error", message);
  }

  setModelPresentation(state, message = null) {
    this.modelPresentation = { state, message };
    this.emitter.emit("did-change-model-presentation");
  }

  onDidChangeModelPresentation(callback) {
    return this.emitter.on("did-change-model-presentation", callback);
  }

  updateProjection(projection) {
    for (const button of this.element.querySelectorAll("[data-projection]")) {
      const selected = button.dataset.projection === projection;
      button.classList.toggle("selected", selected);
      button.setAttribute("aria-pressed", String(selected));
    }
  }

  setAppearance(appearance) {
    if (appearance !== "auto" && !APPEARANCE_IDS.includes(appearance)) return false;
    this.appearance = appearance;
    this.updateAppearanceControls();
    this.renderer?.setAppearance(appearance);
    this.updateActiveGraphic((graphic) => {
      graphic.appearance = appearance;
    }, "appearance");
    return true;
  }

  updateAppearanceControls(root = this.element) {
    const button = root.querySelector('[data-action="background"]');
    if (!button) return;
    const label =
      this.appearance === "auto" ? "Automatic" : APPEARANCES[this.appearance]?.label || "Unknown";
    button.dataset.appearance = this.appearance;
    button.setAttribute("aria-label", `Model background: ${label}. Choose background`);
  }

  showBackgroundList() {
    if (this.destroyed || this.backgroundListHost?.isVisible()) return;
    if (!this.backgroundList) {
      const backgroundListOptions = {
        emptyMessage: "No model backgrounds found",
        items: BACKGROUND_OPTIONS,
        getItemId: (option) => option.id,
        search: {
          getFilterText: ({ label, description }) => `${label} ${description}`,
        },
        renderItem: (option, { highlight }) => ({
          primary: highlight(option.label),
          secondary: option.description,
          icon: [option.id === this.appearance ? "icon-check" : "icon-color-mode"],
        }),
        commands: {
          "graviss:use-selected-background": {
            description: "Use the selected background for this model view.",
            didDispatch: (event) =>
              this.dispatchCommand(`graviss:background-${event.detail.item.id}`),
          },
        },
        actions: [
          {
            command: "graviss:use-selected-background",
            context: "item",
            primary: true,
            disposition: "close",
          },
        ],
      };
      this.backgroundListHost = lumine.workspace.addSelectList(backgroundListOptions, {
        className: "graviss-background-list",
        crumb: "Model background",
      });
      this.backgroundList = this.backgroundListHost.getModel();
      this.subscriptions.add(this.backgroundListHost.onDidHide(() => this.didHideBackgroundList()));
    }
    this.backgroundList.update({
      items: BACKGROUND_OPTIONS,
      selection: { initial: { id: this.appearance } },
    });
    this.element.querySelector('[data-action="background"]')?.setAttribute("aria-expanded", "true");
    this.backgroundListHost.show();
  }

  didHideBackgroundList() {
    this.selectionMode = false;
    this.modifierHeld = false;
    this.element
      .querySelector('[data-action="background"]')
      ?.setAttribute("aria-expanded", "false");
  }

  closeBackgroundList() {
    if (!this.backgroundList) return;
    const host = this.backgroundListHost;
    this.backgroundList = null;
    this.backgroundListHost = null;
    this.didHideBackgroundList();
    host.destroy();
  }

  updateVisibilityControl(button, visible) {
    button.classList.toggle("selected", visible);
    button.setAttribute("aria-pressed", String(visible));
  }

  switchGraphic(direction) {
    if (this.graphics.length < 2 || !Number.isInteger(direction) || direction === 0) return null;
    const nextIndex =
      (this.activeGraphicIndex + Math.sign(direction) + this.graphics.length) %
      this.graphics.length;
    this.activateGraphic(nextIndex);
    return this.activeGraphic;
  }

  // A new graphic goes after the one being looked at, which is where a drawing
  // added to a set belongs, and it is shown at once. It states nothing, exactly
  // like a graphic a hand-written file left blank: the defaults apply, the
  // camera stays where it is, and the first change writes itself down.
  addGraphic() {
    if (!this.viewDocument) return false;
    this.flushPendingCameraHistory();
    const index = this.graphics.length ? this.activeGraphicIndex + 1 : 0;
    const changed = this.viewDocument.update((document) => {
      insertGraphicAt(document, index);
      document.activeGraphic = index;
    }, "add-graphic");
    if (!changed) return false;
    this.activateGraphic(clampGraphicIndex(index, this.graphics.length));
    return true;
  }

  // Deletes the active graphic; whatever now holds its position is shown, or
  // the new last one when it was the last. The final graphic stays: a viewer
  // showing nothing is not what anyone deleting a graphic asked for, so the
  // button is disabled at one graphic — the warning is for the palette, which
  // has no disabled state to show.
  deleteGraphic() {
    if (!this.viewDocument) return false;
    if (this.graphics.length < 2) {
      lumine.notifications.addWarning("Graviss cannot delete the only graphic", {
        detail: "A view keeps at least one graphic. Add another before deleting this one.",
      });
      return false;
    }
    this.flushPendingCameraHistory();
    const index = this.activeGraphicIndex;
    const changed = this.viewDocument.update((document) => {
      removeGraphicAt(document, index);
      document.activeGraphic = Math.min(index, document.graphics.length - 1);
    }, "delete-graphic");
    if (!changed) return false;
    this.activateGraphic(clampGraphicIndex(index, this.graphics.length));
    return true;
  }

  activateGraphic(index) {
    const nextIndex = Number.isInteger(index) ? index : -1;
    if (nextIndex < 0 || nextIndex >= this.graphics.length) return false;
    this.flushPendingCameraHistory();
    const changed = nextIndex !== this.activeGraphicIndex;
    this.activeGraphicIndex = nextIndex;
    this.viewDocument?.update((document) => {
      document.activeGraphic = nextIndex;
    }, "active-graphic");
    this.applyActiveGraphic();
    if (changed) this.emitter.emit("did-change-navigation");
    return true;
  }

  // Addressed by position, not by name. A graphic that never named itself is
  // named after where it sits, so where it sits is the only thing the stored
  // document and the read one are certain to agree on — and a graphic nobody
  // has changed yet may not be written down at all.
  //
  // ---------------------------------------------------------------------------
  // Results
  //
  // A viewer holds what is being shown of the analysis; the panels are what show
  // it. Everything here writes into the active graphic, so a document remembers
  // its own case, its own scale and its own filter - three graphics of one model
  // can be looking at three different things at once, which is most of the point
  // of a document holding several.

  hasResults() {
    return Boolean(this.description?.capabilities?.results?.loadCases) && this.loadCases.length > 0;
  }

  getLoadCases() {
    return this.loadCases;
  }

  getResultsState() {
    return { ...this.resultsState };
  }

  getResultLoadState() {
    return {
      pendingLoadCaseId: this.resultSelection?.settled
        ? null
        : (this.resultSelection?.loadCase.id ?? null),
      displayedLoadCaseId: this.result?.loadCaseId ?? null,
      failedLoadCaseId: this.failedLoadCaseId ?? null,
      pendingKind: this.resultSelection?.kind ?? null,
      displayedKind: this.result?.kind ?? null,
      failedKind: this.failedResultKind ?? null,
      error: this.resultsError,
    };
  }

  async retryLoadCase() {
    if (this.destroyed || !this.renderer) return null;
    if (this.failedLoadCaseId != null)
      return this.selectLoadCase(this.failedLoadCaseId, {
        kind: this.failedResultKind ?? this.resultsState.kind,
      });
    const session = this.session;
    const renderer = this.renderer;
    const loadCases = await this.readLoadCases();
    if (
      !loadCases ||
      this.destroyed ||
      this.resultsError ||
      this.session !== session ||
      this.renderer !== renderer
    )
      return null;
    return this.applyGraphicResults(this.activeGraphic?.results ?? this.resultsState);
  }

  getAnimationPosition() {
    if (this.result?.kind !== "displacement" || !this.renderer) return null;
    const position = this.renderer.getAnimation().position;
    return Number.isFinite(position) ? position : this.resultsState.cyclePosition;
  }

  setAnimationPosition(position) {
    if (!Number.isFinite(position) || this.result?.kind !== "displacement")
      return this.getResultsState();
    return this.applyResultsState({
      ...this.resultsState,
      playing: false,
      cyclePosition: Math.min(1, Math.max(0, position)),
    });
  }

  // Cloned a level deeper than it used to be: a list of rules is an array of
  // objects, so a shallow copy would hand a caller the live rows to write
  // through.
  getFilterState() {
    return {
      rules: this.filterState.rules.map((rule) => ({
        ...rule,
        ...(rule.kinds ? { kinds: [...rule.kinds] } : {}),
      })),
    };
  }

  // What the panel's dropdown offers: the two dimensions Graviss owns and
  // whatever the source declared, each with the kind-narrowed variants this
  // model can actually distinguish.
  getFilterSubjects() {
    return this.filterSubjects;
  }

  subjectForRule(rule) {
    return this.subjectsByKey.get(subjectKey(rule)) ?? null;
  }

  // How many elements each rule names, and how many survive the whole list.
  getRuleCounts() {
    const { geometry, filterState, subjectsByKey } = this;
    const cached = this.ruleCountsCache;
    if (
      cached?.geometry === geometry &&
      cached.rules === filterState.rules &&
      cached.subjects === subjectsByKey &&
      cached.quickPredicate === this.quickFilterPredicate
    )
      return cached.counts;
    const counts = countRules(
      geometry?.elements ?? [],
      filterState.rules,
      subjectsByKey,
      this.quickFilterPredicate,
    );
    Object.freeze(counts.named);
    Object.freeze(counts.steps);
    Object.freeze(counts);
    this.ruleCountsCache = {
      geometry,
      rules: filterState.rules,
      subjects: subjectsByKey,
      quickPredicate: this.quickFilterPredicate,
      counts,
    };
    return counts;
  }

  // A list that cannot be read leaves the model open and says so. The geometry
  // is what a viewer is for, and refusing to draw it because the analysis index
  // is broken would be answering a question nobody asked.
  async readLoadCases() {
    const request = (this.loadCasesRequest ?? 0) + 1;
    this.loadCasesRequest = request;
    const session = this.session;
    const renderer = this.renderer;
    const current = () =>
      !this.destroyed &&
      this.loadCasesRequest === request &&
      this.session === session &&
      this.renderer === renderer;
    this.loadCases = [];
    this.resultsError = null;
    this.resultsIndexError = null;
    this.failedLoadCaseId = null;
    this.failedResultKind = null;
    this.result = null;
    if (!this.description?.capabilities?.results?.loadCases) return this.loadCases;
    if (typeof this.session.getLoadCases !== "function") return this.loadCases;
    try {
      const answer = await session.getLoadCases();
      if (!current()) return null;
      this.loadCases = validateLoadCases(answer);
    } catch (error) {
      if (!current()) return null;
      this.resultsError = error;
      this.resultsIndexError = error;
    }
    this.emitter.emit("did-change-results");
    return this.loadCases;
  }

  loadCaseFor(loadCaseId) {
    if (loadCaseId == null) return null;
    return this.loadCases.find((loadCase) => loadCase.id === loadCaseId) ?? null;
  }

  // One source read at a time, with only the latest choice held behind it.
  // Stepping past several cases therefore reads the one already underway and
  // the one the user stopped on, without queuing every intermediate field.
  async selectLoadCase(
    loadCaseId,
    {
      record = true,
      restorePosition = false,
      kind = this.resultSelection?.kind ??
        this.failedResultKind ??
        this.resultsState.kind ??
        "displacement",
    } = {},
  ) {
    if (this.destroyed || !this.renderer) return null;
    const loadCase = this.loadCaseFor(loadCaseId);
    if (!loadCase) {
      this.cancelResultSelection();
      this.resultsError = this.resultsIndexError ?? null;
      this.failedLoadCaseId = null;
      this.failedResultKind = null;
      this.result = null;
      this.renderer.setResult(null);
      this.applyResultsState(
        { ...this.resultsState, loadCaseId: null, playing: false, cyclePosition: null },
        { record },
      );
      return null;
    }
    const current = this.resultSelection;
    if (
      current?.loadCase.id === loadCase.id &&
      current.kind === kind &&
      this.isResultSelectionCurrent(current)
    ) {
      current.record = record;
      current.restorePosition ||= restorePosition;
      return current.promise;
    }
    this.cancelResultSelection();
    const selection = {
      request: this.resultRequest,
      loadCase,
      kind,
      record,
      restorePosition,
      session: this.session,
      renderer: this.renderer,
      geometry: this.geometry,
    };
    selection.promise = new Promise((resolve) => {
      selection.resolve = resolve;
    });
    this.resultSelection = selection;
    this.resultsError = null;
    this.failedLoadCaseId = null;
    this.failedResultKind = null;
    this.emitter.emit("did-change-results");
    if (!this.resultRead) void this.readResultSelection(selection);
    return selection.promise;
  }

  cancelResultSelection() {
    this.resultRequest += 1;
    this.resultSelection?.resolve(null);
    this.resultSelection = null;
  }

  isResultSelectionCurrent(selection) {
    return (
      Boolean(selection) &&
      this.resultSelection === selection &&
      selection.request === this.resultRequest &&
      !this.destroyed &&
      this.session === selection.session &&
      this.renderer === selection.renderer &&
      this.geometry === selection.geometry
    );
  }

  async readResultSelection(read) {
    this.resultRead = read;
    const wanted = () => {
      const selection = this.resultSelection;
      return this.isResultSelectionCurrent(selection) &&
        selection.loadCase.id === read.loadCase.id &&
        selection.kind === read.kind &&
        selection.session === read.session &&
        selection.renderer === read.renderer &&
        selection.geometry === read.geometry
        ? selection
        : null;
    };
    try {
      if (!RESULT_KINDS.includes(read.kind))
        throw new RangeError(`Unknown result kind: ${read.kind}`);
      const capabilities = this.description?.capabilities?.results;
      if (capabilities && capabilities[read.kind] !== true)
        throw new Error(
          `This source does not provide ${read.kind === "memberDiagram" ? "member results" : "displacements"}.`,
        );
      const answer = await read.session.getResult({
        loadCaseId: read.loadCase.id,
        kind: read.kind,
      });
      const selection = wanted();
      // Discard before validation: scanning a superseded field can itself be
      // a large synchronous job, and an invalid old answer is not a new error.
      if (!selection) return;
      const result = validateResult(answer, selection.geometry);
      if (result.kind !== selection.kind || result.loadCaseId !== selection.loadCase.id)
        throw new Error("The source returned results for a different quantity or load case.");
      const restorePosition = selection.restorePosition || !this.result;
      this.resultsError = null;
      this.failedLoadCaseId = null;
      this.failedResultKind = null;
      const nextState = {
        ...this.resultsState,
        kind: selection.kind,
        loadCaseId: selection.loadCase.id,
        ...(result.kind === "memberDiagram"
          ? {
              playing: false,
              component: result.components.some(({ id }) => id === this.resultsState.component)
                ? this.resultsState.component
                : (result.components.find((_, index) =>
                    result.elements.some(({ stations }) =>
                      stations.some(({ values }) => values[index] != null),
                    ),
                  )?.id ?? result.components[0].id),
            }
          : {}),
      };
      if (result.kind === "memberDiagram")
        this.renderer.setResult(result, this.memberDiagramOptions(nextState));
      else this.renderer.setResult(result);
      this.result = result;
      selection.settled = true;
      this.applyResultsState(nextState, { record: selection.record, restorePosition });
      if (this.resultSelection === selection) {
        this.resultSelection = null;
        selection.resolve(result);
      }
    } catch (error) {
      const selection = wanted();
      if (!selection) return;
      this.resultsError = error;
      this.failedLoadCaseId = selection.loadCase.id;
      this.failedResultKind = selection.kind;
      this.resultSelection = null;
      this.emitter.emit("did-change-results");
      selection.resolve(null);
    } finally {
      this.resultRead = null;
      const pending = this.resultSelection;
      if (this.isResultSelectionCurrent(pending)) void this.readResultSelection(pending);
      else if (pending) this.cancelResultSelection();
    }
  }

  // One place the whole of what is shown is settled from, so that restoring a
  // graphic and moving one control take exactly the same path - a control that
  // set the renderer directly would be a control a document could not restore.
  memberDiagramOptions(state = this.resultsState) {
    state = { ...DEFAULT_RESULTS_STATE, ...state };
    return {
      component: state.component,
      scale: state.diagramScale,
      plane: state.diagramPlane,
      flip: state.diagramFlip,
      filled: state.diagramFilled,
      labels: state.diagramLabels,
    };
  }

  applyResultsState(state, { record = true, restorePosition = false, deferDiagram = false } = {}) {
    const renderer = this.renderer;
    const previous = this.resultsState;
    const next = { ...DEFAULT_RESULTS_STATE, ...state };
    if (renderer && !deferDiagram) {
      renderer.setMemberDiagramOptions?.(this.memberDiagramOptions(next));
    }
    this.resultsState = next;
    if (renderer) {
      const scale = this.resultsState.scale;
      if (scale === "auto") renderer.setAutomaticScale(true);
      else renderer.setDeformationScale(scale);
      renderer.setColorByDisplacement(
        this.result?.kind === "displacement" && this.resultsState.colorByDisplacement,
      );
      // Only once there is a field to swing. The cycle and the period are held
      // here either way, so a case arriving later brings them with it - asking
      // for a clock before then would give every model one it never runs.
      if (this.result?.kind === "displacement" || renderer.getDeformation()) {
        const animation = renderer.getAnimation();
        const loadCase = this.loadCaseFor(this.resultsState.loadCaseId);
        animation.setCycle(this.resultsState.cycle ?? defaultCycle(loadCase));
        animation.setPeriod(this.resultsState.period ?? DEFAULT_PERIOD);
        // Nothing to swing means nothing to run, whatever the graphic said.
        if (this.resultsState.playing && this.result?.kind === "displacement") {
          if (restorePosition || previous.cyclePosition !== this.resultsState.cyclePosition) {
            animation.seek(this.resultsState.cyclePosition ?? 0);
          }
          animation.start();
        } else {
          animation.stop();
          const fullPosition = animation.cycle === "pingPong" ? 0.25 : 0.5;
          animation.seek(
            this.result?.kind === "displacement"
              ? (this.resultsState.cyclePosition ?? fullPosition)
              : 0,
          );
        }
      }
    }
    if (record) this.recordResultsState();
    this.emitter.emit("did-change-results");
    return this.resultsState;
  }

  // Only what differs from the default reaches the file, which is what keeps a
  // document written by hand from growing a block of every setting the moment a
  // viewer touches it.
  recordResultsState() {
    const stated = {};
    for (const [key, value] of Object.entries(this.resultsState)) {
      if (value != null && value !== DEFAULT_RESULTS_STATE[key]) stated[key] = value;
    }
    this.updateActiveGraphic((graphic) => {
      if (Object.keys(stated).length) graphic.results = stated;
      else delete graphic.results;
    }, "results");
  }

  setDeformationScale(scale) {
    return this.applyResultsState({ ...this.resultsState, scale });
  }

  setResultKind(kind) {
    if (!RESULT_KINDS.includes(kind)) throw new RangeError(`Unknown result kind: ${kind}`);
    const loadCaseId =
      this.resultSelection?.loadCase.id ?? this.failedLoadCaseId ?? this.resultsState.loadCaseId;
    if (loadCaseId == null) {
      this.applyResultsState({ ...this.resultsState, kind, playing: false });
      return Promise.resolve(null);
    }
    return this.selectLoadCase(loadCaseId, { kind });
  }

  setMemberDiagramOptions(options) {
    if (
      options.component != null &&
      this.result?.kind === "memberDiagram" &&
      !this.result.components.some(({ id }) => id === options.component)
    )
      throw new RangeError(`This result does not contain ${options.component}.`);
    const next = {};
    if (typeof options.component === "string" && options.component.trim())
      next.component = options.component;
    if (
      options.diagramScale === "auto" ||
      (Number.isFinite(options.diagramScale) && options.diagramScale > 0)
    )
      next.diagramScale = options.diagramScale;
    if (["auto", "y", "z"].includes(options.diagramPlane)) next.diagramPlane = options.diagramPlane;
    for (const key of ["diagramFlip", "diagramFilled", "diagramLabels"]) {
      if (typeof options[key] === "boolean") next[key] = options[key];
    }
    return this.applyResultsState({ ...this.resultsState, ...next });
  }

  setAnimationCycle(cycle) {
    return this.applyResultsState({
      ...this.resultsState,
      cycle: cycle === DEFAULT_CYCLE_ID ? null : cycle,
    });
  }

  setAnimationPeriod(period) {
    return this.applyResultsState({ ...this.resultsState, period });
  }

  toggleAnimation() {
    if (this.result?.kind === "memberDiagram" || this.resultSelection?.kind === "memberDiagram")
      return this.getResultsState();
    const playing = !this.resultsState.playing;
    let cyclePosition = this.resultsState.cyclePosition;
    if (!playing && this.result) {
      const animation = this.renderer.getAnimation();
      animation.stop();
      cyclePosition = animation.position;
    }
    return this.applyResultsState({ ...this.resultsState, playing, cyclePosition });
  }

  toggleColorByDisplacement() {
    return this.applyResultsState({
      ...this.resultsState,
      colorByDisplacement: !this.resultsState.colorByDisplacement,
    });
  }

  // ---------------------------------------------------------------------------
  // Filtering

  getQuickFilterState() {
    return { text: this.quickFilterText, error: this.quickFilterIssue };
  }

  applyQuickFilter(text, { record = true, restore = false } = {}) {
    let compiled;
    try {
      compiled = compileQuickFilter(text, this.quickFilterAliases);
    } catch (error) {
      this.quickFilterIssue = error;
      // A stored expression can name a code absent from a changed source. It
      // must remain visible and show no elements, rather than widen the view.
      if (restore) {
        this.quickFilterAppliedIssue = error;
        this.quickFilterText =
          typeof text === "string" ? (text.length > 65536 ? text : text.replace(/\s+/g, "")) : "";
        this.quickFilterPredicate = () => false;
        this.applyCombinedFilter();
        this.emitter.emit("did-change-filter");
      }
      this.quickFilterControl?.sync({ resetText: restore });
      return false;
    }
    this.quickFilterText = compiled.text;
    this.quickFilterPredicate = compiled.predicate;
    this.quickFilterIssue = null;
    this.quickFilterAppliedIssue = null;
    this.applyCombinedFilter();
    if (record) {
      this.updateActiveGraphic((graphic) => {
        if (compiled.text) graphic.quickFilter = compiled.text;
        else delete graphic.quickFilter;
      }, "quick-filter");
    }
    this.quickFilterControl?.sync({ resetText: true });
    this.emitter.emit("did-change-filter");
    return true;
  }

  applyCombinedFilter() {
    const panel = this.panelFilterPredicate;
    const quick = this.quickFilterPredicate;
    this.renderer?.setElementFilter(
      panel && quick ? (element) => panel(element) && quick(element) : panel || quick || null,
    );
  }

  applyFilterState(state, { record = true, defer = false } = {}) {
    const rules = Array.isArray(state?.rules) ? state.rules : [];
    this.filterState = {
      rules: rules.filter(isObjectLike).map((rule) => ({
        id: rule.id ?? `r${(this.nextRuleId += 1)}`,
        sign: rule.sign === "-" ? "-" : "+",
        type: typeof rule.type === "string" ? rule.type : "",
        ...(Array.isArray(rule.kinds) && rule.kinds.length ? { kinds: [...rule.kinds] } : {}),
        text: typeof rule.text === "string" ? rule.text : "",
      })),
    };
    this.panelFilterPredicate = compileRules(this.filterState.rules, this.subjectsByKey);
    if (!defer) this.applyCombinedFilter();
    if (record) this.recordFilterState();
    if (!defer) this.emitter.emit("did-change-filter");
    return this.getFilterState();
  }

  // Only the rules that name a dimension reach the file, and only the fields
  // they actually state - a row somebody has added and not yet filled in is not
  // a question, and writing it down would make opening the panel modify the
  // document.
  recordFilterState() {
    const rules = this.filterState.rules
      .filter((rule) => rule.type)
      .map((rule) => ({
        sign: rule.sign,
        type: rule.type,
        ...(rule.kinds?.length ? { kinds: [...rule.kinds] } : {}),
        ...(rule.text ? { text: rule.text } : {}),
      }));
    this.updateActiveGraphic((graphic) => {
      if (rules.length) graphic.filter = { rules };
      else delete graphic.filter;
    }, "filter");
  }

  addRule(rule = {}) {
    const id = `r${(this.nextRuleId += 1)}`;
    this.applyFilterState({ rules: [...this.filterState.rules, { ...rule, id }] });
    return id;
  }

  removeRule(id) {
    return this.applyFilterState({
      rules: this.filterState.rules.filter((rule) => rule.id !== id),
    });
  }

  // A change to one row. An expression the row's own dimension cannot read is
  // refused here as well as flagged there, so a typo in one rule never moves
  // the model out from under the rules above it.
  updateRule(id, changes) {
    const rules = this.filterState.rules.map((rule) => {
      if (rule.id !== id) return rule;
      const next = { ...rule, ...changes };
      // Choosing a different dimension drops a kind narrowing that belonged to
      // the old one.
      if (changes.type != null && changes.kinds === undefined) delete next.kinds;
      if (next.kinds && !next.kinds.length) delete next.kinds;
      return next;
    });
    const changed = rules.find((rule) => rule.id === id);
    if (changed && !isReadableExpression(changed.text, this.subjectForRule(changed))) {
      return this.getFilterState();
    }
    return this.applyFilterState({ rules });
  }

  moveRule(id, toIndex) {
    const rules = [...this.filterState.rules];
    const from = rules.findIndex((rule) => rule.id === id);
    if (from < 0) return this.getFilterState();
    const to = Math.max(0, Math.min(rules.length - 1, toIndex));
    if (to === from) return this.getFilterState();
    rules.splice(to, 0, ...rules.splice(from, 1));
    return this.applyFilterState({ rules });
  }

  clearFilter() {
    return this.applyFilterState(DEFAULT_FILTER_STATE);
  }

  elementCounts() {
    return this.renderer?.elementCounts() ?? new Map();
  }

  onDidChangeResults(callback) {
    return this.emitter.on("did-change-results", callback);
  }

  onDidChangeAnimationPosition(callback) {
    return this.emitter.on("did-change-animation-position", callback);
  }

  onDidChangeFilter(callback) {
    return this.emitter.on("did-change-filter", callback);
  }

  // No camera is recorded here either. One used to be, so that materializing a
  // made-up document kept the view on screen; a document with no camera now
  // means "fit", and reopening it fits to the same place, so writing one down
  // would only be putting a decision in the file that nobody made.
  updateActiveGraphic(mutator, reason) {
    if (!this.viewDocument || !this.activeGraphic) return false;
    const index = this.activeGraphicIndex;
    return this.viewDocument.update((document) => mutator(graphicAt(document, index)), reason);
  }

  updateCamera(camera) {
    this.cameraStates.set(this.activeGraphicIndex, structuredClone(camera));
    this.updateActiveGraphic((graphic) => {
      graphic.camera = camera;
    }, "camera");
    if (this.result?.kind === "memberDiagram") {
      this.renderer?.updateMemberDiagramLabels?.();
      this.emitter.emit("did-change-results");
    }
  }

  // The document is the authority on the graphics. Every committed change — a
  // camera write, a toolbar toggle, an edit of the JSON source — refreshes the
  // snapshot that graphic switching reads, so returning to a graphic restores
  // the camera it holds now rather than the one it held when the file opened.
  syncGraphicsFromDocument(data) {
    const before = this.navigationSignature();
    this.graphics = normalizeGraphics(data.graphics);
    // A graphic is where it is, so the one being shown keeps its place unless
    // the list grew shorter than it.
    this.activeGraphicIndex = clampGraphicIndex(this.activeGraphicIndex, this.graphics.length);
    this.updateGraphicControls();
    if (this.navigationSignature() !== before) this.emitter.emit("did-change-navigation");
  }

  navigationSignature() {
    return JSON.stringify([this.activeGraphicIndex, this.graphics.map(({ title }) => title)]);
  }

  reloadViewDocument(data) {
    this.cameraStates.clear();
    this.graphics = normalizeGraphics(data.graphics);
    this.activeGraphicIndex = clampGraphicIndex(data.activeGraphic, this.graphics.length);
    this.title = this.resolveTitle(this.title);
    this.applyActiveGraphic();
    this.emitter.emit("did-change-title");
    this.emitter.emit("did-change-navigation");
  }

  getNavigationHeaders() {
    return this.graphics.map((graphic, index) => {
      const current = index === this.activeGraphicIndex ? 1 : 0;
      const point = { row: index, column: 0 };
      return {
        text: graphic.title,
        level: 1,
        classList: [],
        children: [],
        graphicIndex: index,
        currentCount: current,
        stackCount: current,
        startPoint: point,
        endPoint: point,
      };
    });
  }

  observeNavigationHeaders(callback) {
    if (typeof callback !== "function") {
      throw new TypeError("A navigation-header observer must be a function");
    }
    const refresh = () => callback(this.getNavigationHeaders(), { instant: true });
    refresh();
    return this.emitter.on("did-change-navigation", refresh);
  }

  // What the pointer does to the model is a preference, not something a graphic
  // holds, so it is pushed when it changes and again on load — the observers
  // fire the moment they are added, long before there is a renderer to tell.
  applyPointerSettings() {
    if (!this.renderer) return false;
    this.renderer.setOrbitPivot(lumine.config.get("graviss.orbitAroundPointer"));
    this.renderer.setZoomTowardPointer(lumine.config.get("graviss.zoomTowardPointer"));
    this.renderer.setSmoothZoom(lumine.config.get("graviss.smoothZoom"));
    this.renderer.setOrbitPivotMarker(lumine.config.get("graviss.showOrbitPivot"));
    return true;
  }

  applyActiveGraphic() {
    const graphic = this.activeGraphic;
    this.updateGraphicControls();
    if (!this.renderer) return;
    if (!graphic) {
      this.renderer.setAppearance(this.appearance);
      return null;
    }

    this.appearance = graphic.appearance || "auto";
    this.updateAppearanceControls();
    this.renderer.setAppearance(this.appearance);
    const visibility = { ...this.defaultVisibility, ...graphic.visibility };
    for (const [name, visible] of Object.entries(visibility)) {
      if (typeof visible !== "boolean") continue;
      // The renderer is told first and unconditionally: not every switch has a
      // button on the toolbar - the member kinds are the panel's - and a switch
      // applied only where it is drawn is one that a graphic cannot restore.
      this.renderer.setVisibility(name, visible);
      const button = this.element.querySelector(`button[data-visible="${name}"]`);
      if (button) this.updateVisibilityControl(button, visible);
    }
    // Restored through the renderer directly: going through setSectionRendering
    // here would write the value straight back into the document it just came
    // from and stamp a modification on merely activating a graphic.
    this.applySpringStiffnessScaling(graphic.scaleSpringsByStiffness);
    this.applySymbolSize(graphic.symbolSize);
    this.applyBackgroundGradient(graphic.backgroundGradient);
    const sectionRendering = graphic.sectionRendering !== false;
    this.renderer.setSectionRendering(sectionRendering);
    this.updateSectionRenderingControl(sectionRendering);
    this.updatePrintRegionOverlay();
    // Restored without being recorded, for the same reason the section-rendering
    // switch is: writing a graphic's own state back into it would stamp a
    // modification on merely looking at it.
    this.applyFilterState(graphic.filter, { record: false, defer: true });
    this.applyQuickFilter(graphic.quickFilter ?? "", { record: false, restore: true });
    const result = this.applyGraphicResults(graphic.results);
    const camera = this.cameraStates.has(this.activeGraphicIndex)
      ? this.cameraStates.get(this.activeGraphicIndex)
      : graphic.camera;
    if (camera) this.renderer.applyCameraState(camera);
    return result;
  }

  // A graphic's results block, put back. Switching graphics remains immediate
  // because its caller does not await this promise; initial loading does await
  // it so the first visible frame is already the saved one.
  applyGraphicResults(results) {
    const capabilities = this.description?.capabilities?.results;
    const state = {
      ...DEFAULT_RESULTS_STATE,
      ...(capabilities?.memberDiagram && !capabilities.displacement
        ? { kind: "memberDiagram" }
        : {}),
      ...results,
    };
    const wanted = this.loadCaseFor(state.loadCaseId);
    if (!wanted) {
      this.cancelResultSelection();
      this.resultsError = this.resultsIndexError ?? null;
      this.failedLoadCaseId = null;
      this.failedResultKind = null;
      this.result = null;
      this.renderer?.setResult(null);
      this.applyResultsState(
        { ...state, loadCaseId: null, playing: false, cyclePosition: null },
        { record: false, restorePosition: true },
      );
      return null;
    }
    this.applyResultsState(state, { record: false, restorePosition: true, deferDiagram: true });
    return this.selectLoadCase(wanted.id, {
      record: false,
      restorePosition: true,
      kind: state.kind,
    });
  }

  // Which panels are on screen. Pressed means the panel is showing, not that it
  // has focus: focus is where the cursor happens to be this instant, and a
  // toolbar that flickered with it would be reporting the wrong thing about a
  // surface that is plainly still there.
  updatePanelControls() {
    for (const button of this.element.querySelectorAll("button[data-panel]")) {
      const showing = panelIsShowing(button.dataset.panel);
      button.classList.toggle("selected", showing);
      button.setAttribute("aria-pressed", String(showing));
    }
    return true;
  }

  // Whether the view is showing a camera or a fit. A document nobody has
  // written yet, and a graphic that was never posed, mean the same thing: there
  // is no camera to restore, so the model is framed instead — and the framing
  // is written down the first time anything about the graphic changes, which is
  // how a hand-written file gains the camera it never had to state.
  usesFittedCamera() {
    return Boolean(this.viewDocument?.isImplicit()) || !this.activeGraphic?.camera;
  }

  // The graphic controls are always on screen, so the bar reads the same over
  // every document; what cannot be done right now is disabled rather than gone.
  updateGraphicControls(root = this.element) {
    const actions = root.querySelector(".graviss-graphic-actions");
    if (!actions) return;
    const graphic = this.activeGraphic;
    const summary = graphic
      ? `${graphic.title}, graphic ${this.activeGraphicIndex + 1} of ${this.graphics.length}`
      : "Graphics";
    actions.setAttribute("aria-label", summary);
    const counter = actions.querySelector(".graviss-graphic-counter");
    counter.textContent = graphic
      ? `${this.activeGraphicIndex + 1}/${this.graphics.length}`
      : "0/0";
    counter.dataset.tooltip = graphic?.title || "No active graphic";
    counter.setAttribute("aria-label", summary);
    const previous = actions.querySelector('[data-action="previous-graphic"]');
    const next = actions.querySelector('[data-action="next-graphic"]');
    const previousTitle = `Previous graphic from ${summary}`;
    const nextTitle = `Next graphic from ${summary}`;
    previous.setAttribute("aria-label", previousTitle);
    next.setAttribute("aria-label", nextTitle);
    const single = this.graphics.length < 2;
    previous.disabled = single;
    next.disabled = single;
    // Adding and deleting are document edits, so both need a document to write
    // into — and the last graphic stays, which the delete button says by being
    // off rather than by warning after the fact.
    root.querySelector('[data-action="add-graphic"]').disabled = !this.viewDocument;
    root.querySelector('[data-action="delete-graphic"]').disabled = !this.viewDocument || single;
  }

  getElement() {
    return this.element;
  }

  getModelDescription() {
    return this.description;
  }

  getGeometrySummary() {
    if (!this.geometry) return null;
    return {
      nodes: this.geometry.nodes.length,
      members: this.geometry.elements.filter(({ kind }) => LINE_ELEMENT_KINDS.has(kind)).length,
      shells: this.geometry.elements.filter(({ kind }) => kind === "shell").length,
      supports: (this.geometry.supports || []).length,
      sections: (this.geometry.sections || []).length,
    };
  }

  getMetadata({ signal } = {}) {
    signal?.throwIfAborted();
    if (this.destroyed) return [];
    const rows = [
      { id: "title", label: "Title", value: this.getTitle() },
      { id: "state", label: "File state", value: this.getFileState() },
      { id: "graphics", label: "Graphics", value: this.graphics.length },
    ];
    if (this.activeGraphic) {
      rows.push({ id: "active-graphic", label: "Active graphic", value: this.activeGraphic.title });
    }
    const sections = [{ id: "graviss-view", title: "Graviss view", rows }];
    const model = this.description?.model;
    if (model) {
      const modelRows = [
        { id: "title", label: "Title", value: model.title },
        { id: "id", label: "Model ID", value: model.id },
        { id: "source", label: "Source format", value: model.source },
        { id: "up-axis", label: "Up axis", value: model.coordinateSystem.upAxis.toUpperCase() },
        {
          id: "handedness",
          label: "Handedness",
          value: model.coordinateSystem.handedness || "right",
        },
      ];
      if (this.description.capabilities.results?.loadCases && !this.resultsIndexError) {
        modelRows.push({
          id: "load-cases",
          label: "Loaded load cases",
          value: this.loadCases.length,
        });
      }
      sections.push({ id: "graviss-model", title: "Model", rows: modelRows });
    }
    const geometry = this.getGeometrySummary();
    if (geometry) {
      sections.push({
        id: "graviss-geometry",
        title: "Geometry",
        rows: [
          { id: "nodes", label: "Nodes", value: geometry.nodes },
          { id: "elements", label: "Elements", value: this.geometry.elements.length },
          { id: "members", label: "Members", value: geometry.members },
          { id: "shells", label: "Shells", value: geometry.shells },
          { id: "supports", label: "Supports", value: geometry.supports },
          { id: "sections", label: "Sections", value: geometry.sections },
        ],
      });
    }
    return sections;
  }

  onDidChangeMetadata(callback) {
    if (this.destroyed) return new Disposable();
    const invalidate = () => callback();
    let loadCases = this.loadCases;
    let loadCaseCount = loadCases.length;
    let indexError = this.resultsIndexError;
    const subscriptions = new CompositeDisposable(
      this.onDidLoadModel(invalidate),
      this.emitter.on("did-change-navigation", invalidate),
      this.onDidChangeTitle(invalidate),
      this.onDidChangeFileState(invalidate),
      this.onDidChangePath(invalidate),
      this.onDidSave(invalidate),
      this.onDidChangeResults(() => {
        if (
          loadCases === this.loadCases &&
          loadCaseCount === this.loadCases.length &&
          indexError === this.resultsIndexError
        )
          return;
        loadCases = this.loadCases;
        loadCaseCount = loadCases.length;
        indexError = this.resultsIndexError;
        invalidate();
      }),
    );
    subscriptions.add(this.onDidDestroy(() => subscriptions.dispose()));
    return subscriptions;
  }

  // A print covers the graphic's region when it has one, and the whole model
  // with a margin when it does not. The region is metres on the plane through
  // the camera target, never fractions of a pane: a plot area has to name the
  // same piece of the structure in any window and from a batch render. Moving
  // the camera changes what stands inside it, which is how a picture is
  // composed through it.
  getPrintRegion() {
    return this.activeGraphic?.printRegion || null;
  }

  // The stored region as fractions of the current viewport, which is the space
  // every gesture works in. Recomputed from the camera on demand, so it is
  // wherever the frame currently shows.
  printRegionFractions() {
    const region = this.getPrintRegion();
    if (!region || !this.renderer) return null;
    return this.renderer.printRegionToViewportFractions(region);
  }

  writePrintRegionFractions(fractions) {
    const region = fractions && this.renderer?.printRegionFromViewportFractions(fractions);
    if (!region) return null;
    this.updateActiveGraphic((graphic) => {
      graphic.printRegion = region;
    }, "print-region");
    this.updatePrintRegionOverlay();
    return region;
  }

  // Drag a rectangle over the canvas; the rectangle becomes the region, in
  // metres on the target plane. Escape or a click without a drag leaves
  // whatever region the graphic already had.
  selectPrintRegion() {
    if (!this.renderer) return false;
    return this.renderer.beginRegionSelection((fractions) => {
      this.updatePrintRegionOverlay();
      if (fractions) this.writePrintRegionFractions(fractions);
    });
  }

  // Frames the structure itself rather than the window: the rectangle it
  // occupies on screen, optionally grown by a margin of its longer side — and
  // the whole of it, past the edges of the pane wherever it reaches past them,
  // so the framing does not depend on the window it was asked from.
  autoSelectPrintRegion(marginFraction = 0) {
    const rect = this.renderer?.modelScreenRect();
    const region =
      rect &&
      this.writePrintRegionFractions(this.renderer.marginedScreenRect(rect, marginFraction));
    if (!region) {
      lumine.notifications.addWarning("Graviss cannot frame the structure from here", {
        detail: "Fit or orbit the view so more of it is on screen.",
      });
      return null;
    }
    return region;
  }

  setPrintRegionFromView() {
    return this.writePrintRegionFractions({ x: 0, y: 0, width: 1, height: 1 });
  }

  clearPrintRegion() {
    if (!this.getPrintRegion()) return false;
    this.updateActiveGraphic((graphic) => {
      delete graphic.printRegion;
    }, "print-region");
    this.updatePrintRegionOverlay();
    return true;
  }

  // The overlay is the renderer's to paint — where a world rectangle falls on
  // the screen is the camera's business — so this only hands it the region the
  // active graphic holds.
  updatePrintRegionOverlay() {
    this.renderer?.setPrintRegion(this.getPrintRegion());
  }

  isRegionGesture(event) {
    return this.selectionMode || hasRegionModifier(event);
  }

  // Selection mode latches the modifier on, so the frame can be worked without
  // holding a key. Holding the key is the same mode for as long as it is down,
  // so the frame shows its grips either way and one state describes both.
  setSelectionMode(enabled) {
    const next = Boolean(enabled);
    if (next === this.selectionMode) return next;
    this.selectionMode = next;
    this.applySelectionModeState();
    return next;
  }

  setModifierHeld(held) {
    const next = Boolean(held);
    if (next === this.modifierHeld) return next;
    this.modifierHeld = next;
    this.applySelectionModeState();
    return next;
  }

  applySelectionModeState() {
    if (this.selectionMode || this.modifierHeld) this.element.dataset.selectionMode = "true";
    else delete this.element.dataset.selectionMode;
    this.refreshRegionCursor?.();
  }

  isInSelectionMode() {
    return this.selectionMode;
  }

  // Which gesture a modifier press at this point means. Edges and corners are hit
  // geometrically rather than with handle elements, so the frame owns no DOM
  // that could stand between the pointer and the model.
  printRegionGestureAt(event) {
    const viewport = this.element.querySelector(".graviss-viewport");
    const region = this.printRegionFractions();
    const bounds = viewport?.getBoundingClientRect();
    if (!bounds?.width || !bounds.height) return null;
    if (!region) return { mode: "create" };
    const x = (event.clientX - bounds.left) / bounds.width;
    const y = (event.clientY - bounds.top) / bounds.height;
    const grabX = REGION_GRAB_PIXELS / bounds.width;
    const grabY = REGION_GRAB_PIXELS / bounds.height;
    const right = region.x + region.width;
    const bottom = region.y + region.height;
    if (x < region.x - grabX || x > right + grabX || y < region.y - grabY || y > bottom + grabY) {
      return { mode: "create" };
    }
    const vertical =
      Math.abs(y - region.y) <= grabY ? "n" : Math.abs(y - bottom) <= grabY ? "s" : "";
    const horizontal =
      Math.abs(x - region.x) <= grabX ? "w" : Math.abs(x - right) <= grabX ? "e" : "";
    const handle = `${vertical}${horizontal}`;
    if (handle) return { mode: "resize", handle };
    return x >= region.x && x <= right && y >= region.y && y <= bottom
      ? { mode: "move" }
      : { mode: "create" };
  }

  // Every gesture on the frame is held behind ctrl, and the frame itself takes
  // no pointer events, so orbiting, panning, picking and the wheel reach the
  // model through it untouched. The gestures that are the frame's are claimed
  // on the way down, from the viewport's capture phase, which runs before the
  // canvas and its orbit controls see the event at all.
  bindPrintRegionInteraction() {
    this.printRegionInteraction?.dispose();
    this.printRegionInteraction = new CompositeDisposable();
    const window = this.element.ownerDocument.defaultView;
    const overlay = this.element.querySelector(".graviss-print-region");
    const viewport = this.element.querySelector(".graviss-viewport");
    if (!overlay || !viewport) return;
    let drag = null;

    const claim = (event) => {
      event.preventDefault();
      event.stopPropagation();
      event.stopImmediatePropagation();
    };

    const paint = (fractions) => {
      this.renderer?.setPrintRegionPreview(fractions);
    };

    const onPointerDown = (event) => {
      if (this.destroyed || event.button !== 0 || drag || !this.isRegionGesture(event)) return;
      const gesture = this.printRegionGestureAt(event);
      if (!gesture) return;
      claim(event);
      const bounds = viewport.getBoundingClientRect();
      const fractions = this.printRegionFractions();
      drag = {
        ...gesture,
        pointerId: event.pointerId,
        start: fractions,
        region: gesture.mode === "create" ? null : fractions,
        originX: event.clientX,
        originY: event.clientY,
        bounds,
      };
      overlay.classList.add("is-dragging");
      showCursor();
      window.addEventListener("pointermove", onPointerMove, true);
      window.addEventListener("pointerup", onPointerUp, true);
      window.addEventListener("pointercancel", onPointerUp, true);
    };

    const onPointerMove = (event) => {
      if (this.destroyed || !drag || event.pointerId !== drag.pointerId) return;
      if (drag.mode === "create") {
        drag.region = this.renderer?.regionForScreenRect(
          { x: drag.originX - drag.bounds.left, y: drag.originY - drag.bounds.top },
          { x: event.clientX - drag.bounds.left, y: event.clientY - drag.bounds.top },
        );
      } else {
        drag.region = resizePrintRegion(drag.start, drag.mode === "resize" ? drag.handle : null, {
          x: (event.clientX - drag.originX) / Math.max(1, drag.bounds.width),
          y: (event.clientY - drag.originY) / Math.max(1, drag.bounds.height),
        });
      }
      if (drag.region) paint(drag.region);
    };

    const onPointerUp = (event) => {
      if (this.destroyed || !drag) return;
      if (event.type !== "blur" && event.pointerId !== drag.pointerId) return;
      const fractions = drag.region;
      const mode = drag.mode;
      drag = null;
      window.removeEventListener("pointermove", onPointerMove, true);
      window.removeEventListener("pointerup", onPointerUp, true);
      window.removeEventListener("pointercancel", onPointerUp, true);
      overlay.classList.remove("is-dragging");
      this.renderer?.setPrintRegionPreview(null);
      if (event.type !== "pointerup") {
        this.updatePrintRegionOverlay();
        return;
      }
      // Written once, on release — in metres, from the fractions the gesture
      // worked in — so one gesture is one undo step. A press outside the frame
      // that never became a rectangle is a click, and a click outside drops
      // the frame rather than leaving it half-selected.
      if (fractions) {
        this.writePrintRegionFractions(fractions);
      } else if (mode === "create") {
        this.clearPrintRegion();
      }
      this.updatePrintRegionOverlay();
    };

    const onContextMenu = (event) => {
      if (!this.isRegionGesture(event)) return;
      if (this.printRegionGestureAt(event)?.mode === "create") return;
      claim(event);
      this.clearPrintRegion();
    };

    // The cursor says which gesture the modifier would start here. It is
    // recomputed from the last pointer position rather than only on movement,
    // because pressing or releasing the modifier changes the answer without the
    // pointer having moved at all.
    let lastPointer = null;

    const showCursor = () => {
      const gesture =
        lastPointer && hasRegionModifier(lastPointer)
          ? this.printRegionGestureAt(lastPointer)
          : null;
      const cursor = gesture && REGION_CURSORS[gesture.handle || gesture.mode];
      if (cursor) {
        viewport.dataset.regionCursor = gesture.handle || gesture.mode;
        viewport.style.setProperty("--graviss-region-cursor", cursor);
      } else {
        delete viewport.dataset.regionCursor;
        viewport.style.removeProperty("--graviss-region-cursor");
      }
    };

    const onPointerHover = (event) => {
      lastPointer = {
        clientX: event.clientX,
        clientY: event.clientY,
        ctrlKey: event.ctrlKey,
        metaKey: event.metaKey,
      };
      if (!drag) showCursor();
    };

    const onModifierChange = (event) => {
      if (event.key !== "Control" && event.key !== "Meta") return;
      if (lastPointer) {
        lastPointer = { ...lastPointer, ctrlKey: event.ctrlKey, metaKey: event.metaKey };
      }
      this.setModifierHeld(hasRegionModifier(event));
      if (!drag) showCursor();
    };

    // A keyup that lands in another window never arrives, so blur has to stand
    // in for it or the mode would stay on with nothing holding it.
    const forgetPointer = (event) => {
      if (event.type === "blur" && drag) onPointerUp(event);
      lastPointer = null;
      this.setModifierHeld(false);
      if (!drag) showCursor();
    };

    this.refreshRegionCursor = showCursor;
    // In selection mode the wheel belongs to the frame's context, not to the
    // camera: zooming there would move the model out from under a frame the
    // user is in the middle of placing.
    // Read off the event, like every other gesture here, and not off the key
    // state: a trackpad pinch arrives as a wheel carrying the modifier with no
    // key ever pressed, so the tracked state says no and the wheel reaches the
    // camera.
    const onWheel = (event) => {
      if (!this.isRegionGesture(event)) return;
      claim(event);
    };

    viewport.addEventListener("pointerdown", onPointerDown, true);
    viewport.addEventListener("wheel", onWheel, { capture: true, passive: false });
    viewport.addEventListener("contextmenu", onContextMenu, true);
    viewport.addEventListener("pointermove", onPointerHover, true);
    viewport.addEventListener("pointerleave", forgetPointer);
    window.addEventListener("keydown", onModifierChange, true);
    window.addEventListener("keyup", onModifierChange, true);
    window.addEventListener("blur", forgetPointer);
    this.printRegionInteraction.add(
      new Disposable(() => {
        drag = null;
        lastPointer = null;
        window.removeEventListener("pointermove", onPointerMove, true);
        window.removeEventListener("pointerup", onPointerUp, true);
        window.removeEventListener("pointercancel", onPointerUp, true);
        viewport.removeEventListener("pointerdown", onPointerDown, true);
        viewport.removeEventListener("wheel", onWheel, true);
        viewport.removeEventListener("contextmenu", onContextMenu, true);
        viewport.removeEventListener("pointermove", onPointerHover, true);
        viewport.removeEventListener("pointerleave", forgetPointer);
        overlay.classList.remove("is-dragging");
        this.refreshRegionCursor = null;
        window.removeEventListener("keydown", onModifierChange, true);
        window.removeEventListener("keyup", onModifierChange, true);
        window.removeEventListener("blur", forgetPointer);
      }),
    );
  }

  // Both exports render the same region; only where the PNG lands differs.
  renderRegionImage() {
    if (!this.renderer) {
      lumine.notifications.addWarning("Graviss has no model to render yet");
      return null;
    }
    const image = this.renderer.renderPrintImage(this.getPrintRegion());
    if (!image) {
      lumine.notifications.addWarning("Graviss could not work out what to render", {
        detail: "The camera does not cover any part of the model.",
      });
      return null;
    }
    return image;
  }

  async saveAsImage() {
    const image = this.renderRegionImage();
    if (!image) return false;
    // The tab carries the file name with its extension now, and `main.grv.png`
    // is not what anyone means by that.
    const documentPath = this.getPath();
    const base = documentPath
      ? path.basename(documentPath, path.extname(documentPath))
      : this.getTitle();
    const suggested = `${base || "graviss"}.png`;
    const directory = documentPath ? path.dirname(documentPath) : undefined;
    const chosen = await lumine.applicationDelegate.showSaveDialog({
      title: "Save Graviss image",
      defaultPath: directory ? path.join(directory, suggested) : suggested,
      filters: [{ name: "PNG image", extensions: ["png"] }],
    });
    const filePath = typeof chosen === "string" ? chosen : chosen?.filePath;
    if (!filePath) return false;
    try {
      await fs.writeFile(filePath, pngBufferFor(image));
    } catch (error) {
      lumine.notifications.addError("Graviss could not save the image", {
        detail: error.message,
        dismissable: true,
      });
      return false;
    }
    lumine.notifications.addSuccess("Image saved", { detail: `Path: ${filePath}` });
    return filePath;
  }

  copyImage() {
    const image = this.renderRegionImage();
    if (!image) return false;
    lumine.clipboard.writeImage(pngBufferFor(image));
    lumine.notifications.addSuccess("Copied the image to the clipboard");
    return true;
  }

  // The model has two display modes: with section rendering a line element
  // carries its extruded cross-section and a thick area element is a closed
  // solid; without it a line element is a line and an area element its
  // reference surface.
  setSectionRendering(enabled) {
    const applied = this.renderer?.setSectionRendering(enabled) ?? Boolean(enabled);
    this.updateSectionRenderingControl(applied);
    this.updateActiveGraphic((graphic) => {
      graphic.sectionRendering = applied;
    }, "section-rendering");
    return applied;
  }

  setSpringStiffnessScaling(enabled) {
    const applied = this.renderer?.setScaleSpringsByStiffness(enabled) ?? Boolean(enabled);
    this.updateSpringStiffnessScalingControl(applied);
    this.updateActiveGraphic((graphic) => {
      graphic.scaleSpringsByStiffness = applied;
    }, "spring-stiffness-scaling");
    return applied;
  }

  toggleSpringStiffnessScaling() {
    return this.setSpringStiffnessScaling(!this.renderer?.isScalingSpringsByStiffness());
  }

  // Restored without recording, like the symbol size beside it: switching
  // graphics applies what the destination already states and is not an edit.
  applySpringStiffnessScaling(enabled) {
    const applied = this.renderer?.setScaleSpringsByStiffness(enabled === true) ?? false;
    this.updateSpringStiffnessScalingControl(applied);
    return applied;
  }

  updateSpringStiffnessScalingControl(enabled, root = this.element) {
    const button = root.querySelector('[data-action="toggle-spring-stiffness-scaling"]');
    if (!button) return enabled;
    button.classList.toggle("selected", enabled);
    button.setAttribute("aria-pressed", String(enabled));
    button.setAttribute(
      "aria-label",
      enabled ? "Use equal spring sizes" : "Scale springs by stiffness",
    );
    return enabled;
  }

  // The background is flat, or the same colour with the top lifted towards
  // white — the light a room has when it comes from above.
  setBackgroundGradient(enabled) {
    const applied = this.renderer?.setBackgroundGradient(enabled) ?? Boolean(enabled);
    this.updateBackgroundGradientControl(applied);
    this.updateActiveGraphic((graphic) => {
      graphic.backgroundGradient = applied;
    }, "background-gradient");
    return applied;
  }

  toggleBackgroundGradient() {
    return this.setBackgroundGradient(!this.renderer?.isBackgroundGradient());
  }

  // Restored through the renderer directly, like the other graphic settings, so
  // that merely activating a graphic stamps no modification on it.
  applyBackgroundGradient(enabled) {
    const applied = this.renderer?.setBackgroundGradient(enabled !== false) ?? true;
    this.updateBackgroundGradientControl(applied);
    return applied;
  }

  updateBackgroundGradientControl(enabled) {
    const button = this.element.querySelector('[data-action="toggle-gradient"]');
    if (!button) return enabled;
    button.classList.toggle("selected", enabled);
    button.setAttribute("aria-pressed", String(enabled));
    button.setAttribute(
      "aria-label",
      enabled ? "Use a flat background" : "Grade the background lighter towards the top",
    );
    return enabled;
  }

  // One base size for everything drawn as a symbol rather than as structure.
  // Relative spring scaling changes only the fraction each spring takes from
  // that base; the largest still follows this same field with every other mark.
  setSymbolSize(size) {
    const applied = this.renderer?.setSymbolSize(size) ?? size;
    this.updateSymbolSizeControl(applied);
    this.updateActiveGraphic((graphic) => {
      graphic.symbolSize = applied;
    }, "symbol-size");
    return applied;
  }

  // Restored through the renderer directly, like the other graphic settings:
  // going through setSymbolScale would write the value straight back into the
  // document it came from and stamp a modification on activating a graphic.
  applySymbolSize(size) {
    const applied = this.renderer?.setSymbolSize(size ?? null) ?? 0;
    this.updateSymbolSizeControl(applied);
    return applied;
  }

  // Shown in millimetres, to a tenth of one: finer than that is not a size
  // anybody chooses for a mark on a structure.
  updateSymbolSizeControl(size) {
    const input = this.element.querySelector(".graviss-symbol-input");
    if (!input) return size;
    const shown = String(Number((size * 1000).toFixed(1)));
    if (input.value !== shown) input.value = shown;
    return size;
  }

  isSectionRenderingEnabled() {
    return this.renderer?.isSectionRendering() ?? true;
  }

  toggleSectionRendering() {
    return this.setSectionRendering(!this.isSectionRenderingEnabled());
  }

  updateSectionRenderingControl(enabled = this.isSectionRenderingEnabled(), root = this.element) {
    const button = root.querySelector('[data-action="toggle-sections"]');
    if (!button) return;
    button.classList.toggle("selected", enabled);
    button.setAttribute("aria-pressed", String(enabled));
    button.setAttribute(
      "aria-label",
      enabled ? "Draw elements without their sections" : "Draw elements with their sections",
    );
  }

  getTitle() {
    return this.title;
  }

  // What the tab says: the document's own title when it names one, and
  // otherwise the file name exactly as the editor writes it for anything else,
  // extension included. A model's render and its source then read the same,
  // and the icon is what tells them apart — two different words for one file
  // would be the confusing thing, not one word twice.
  resolveTitle(fallback = null) {
    const named = this.viewDocument?.getData().title;
    if (named) return named;
    const filePath = this.getPath();
    if (filePath) return path.basename(filePath);
    return this.options.title || fallback || "FEM Model";
  }

  // Only ever against another render. The tab bar asks for this whenever any
  // neighbour shows the same text, which includes the source of this very
  // file — and lengthening the render's tab there would undo the point of
  // giving them the same name. Two renders of same-named files in different
  // folders is the case that genuinely needs telling apart.
  getLongTitle() {
    const filePath = this.getPath();
    if (!filePath) return this.getTitle();
    const shared = lumine.workspace
      .getPaneItems()
      .some(
        (item) => item !== this && item instanceof GravissView && item.getTitle() === this.title,
      );
    if (!shared) return this.getTitle();
    return `${path.basename(filePath)} — ${path.basename(path.dirname(filePath))}`;
  }

  getURI() {
    // A sibling may publish the shared path before our own listener runs.
    return this.options.uriTracksPath ? (this.getPath() ?? this.uri) : this.uri;
  }

  getPaneItemDocument() {
    return this.viewDocument;
  }

  getPaneItemRevision() {
    const buffer = this.viewDocument?.getSourceBuffer();
    // Both counters grow independently throughout this document's lifetime.
    if (buffer) return buffer.getTextRevision() + buffer.getPathRevision();
  }

  getPath() {
    return this.viewDocument?.getPath() || null;
  }

  getFileState() {
    return this.viewDocument?.getFileState() || "unmodified";
  }

  shouldPromptToSave({ windowCloseRequested, projectHasPaths, lastView } = {}) {
    this.flushPendingCameraHistory();
    if (lastView === false) return false;
    // A close batch only asks one view for approval, but each split can
    // still have a delayed camera change for the same document.
    if (lastView && this.viewDocument?.references > 1) this.options.flushOtherViews?.(this);
    const fileState = this.getFileState();
    if (fileState === "unmodified") return false;
    if (!lumine.config.get("core.promptOnCloseDirtyBuffer")) return false;
    if (windowCloseRequested && projectHasPaths && lumine.stateStore.isConnected()) {
      return fileState === "conflicted" || fileState === "removed";
    }
    return true;
  }

  canUndo() {
    return this.viewDocument?.canUndo() || false;
  }

  canRedo() {
    return this.viewDocument?.canRedo() || false;
  }

  undo() {
    this.flushPendingCameraHistory();
    return this.viewDocument?.undo() || false;
  }

  redo() {
    this.flushPendingCameraHistory();
    return this.viewDocument?.redo() || false;
  }

  flushPendingCameraHistory() {
    this.renderer?.flushScheduledCameraChange();
  }

  async save() {
    this.flushPendingCameraHistory();
    if (!this.viewDocument) return false;
    if (!this.getPath()) {
      const pane = lumine.workspace.paneForItem(this);
      return pane ? pane.saveItemAs(this) : false;
    }
    return this.viewDocument.save();
  }

  saveAs(filePath) {
    this.flushPendingCameraHistory();
    return this.viewDocument?.saveAs(filePath) || false;
  }

  getSaveDialogOptions() {
    let defaultPath = this.getPath();
    if (!defaultPath) {
      const projectPath = lumine.project.getPaths()[0];
      defaultPath = projectPath
        ? path.join(projectPath, `${safeFileName(this.title)}.grv`)
        : `${safeFileName(this.title)}.grv`;
    }
    return {
      defaultPath,
      filters: [{ name: "Graviss view", extensions: ["grv"] }],
    };
  }

  getIconName() {
    return "graph";
  }

  getDefaultLocation() {
    return "center";
  }

  getAllowedLocations() {
    return ["center"];
  }

  focus() {
    (this.renderer?.canvasRenderer?.domElement || this.element).focus();
  }

  onDidChangeTitle(callback) {
    return this.emitter.on("did-change-title", callback);
  }

  onDidLoadModel(callback) {
    return this.emitter.on("did-load-model", callback);
  }

  onDidChangeSelection(callback) {
    return this.emitter.on("did-change-selection", callback);
  }

  onDidChangeFileState(callback) {
    return this.emitter.on("did-change-file-state", callback);
  }

  terminatePendingState() {
    if (this.hasTerminatedPendingState) return;
    this.hasTerminatedPendingState = true;
    this.emitter.emit("did-terminate-pending-state");
  }

  onDidTerminatePendingState(callback) {
    return this.emitter.on("did-terminate-pending-state", callback);
  }

  onDidChangePath(callback) {
    return this.emitter.on("did-change-path", callback);
  }

  onDidChangeURI(callback) {
    return this.emitter.on("did-change-uri", callback);
  }

  onDidSave(callback) {
    return this.emitter.on("did-save", callback);
  }

  onDidDestroy(callback) {
    return this.emitter.on("did-destroy", callback);
  }

  serialize() {
    if (!this.restorable) return null;
    this.flushPendingCameraHistory();
    const state = { deserializer: this.deserializer, uri: this.getURI() };
    if (this.activeGraphic) state.activeGraphic = this.activeGraphicIndex;
    if (this.viewDocument) state.viewDocument = this.viewDocument.serialize();
    state.viewState = this.capturePaneViewState();
    return state;
  }

  capturePaneViewState() {
    const camera = this.renderer?.captureCameraState?.() || this.activeGraphic?.camera;
    const cameraStates = this.graphics.map((graphic, index) => [
      index,
      structuredClone(this.cameraStates.get(index) || graphic.camera || null),
    ]);
    if (camera)
      cameraStates[this.activeGraphicIndex] = [this.activeGraphicIndex, structuredClone(camera)];
    return {
      cameraStates,
      presentation: {
        camera,
        appearance: this.appearance,
        filter: this.renderer ? this.getFilterState() : this.activeGraphic?.filter,
        quickFilter: this.renderer ? this.quickFilterText : this.activeGraphic?.quickFilter,
        selection: this.renderer?.captureSelection(),
        results: {
          ...(this.renderer ? this.getResultsState() : this.activeGraphic?.results),
          ...(this.renderer?.animation ? { cyclePosition: this.renderer.animation.position } : {}),
        },
      },
    };
  }

  copy({ signal } = {}) {
    signal?.throwIfAborted();
    if (this.destroyed) throw new Error("Cannot copy a destroyed Graviss view");
    const state = this.capturePaneViewState();
    this.cameraStates = new Map(state.cameraStates);
    const options = {
      ...this.options,
      viewDocument: this.viewDocument,
      activeGraphic: this.activeGraphicIndex,
      cameraStates: state.cameraStates,
      copyPresentation: state.presentation,
    };
    return this.options.createCopy
      ? this.options.createCopy(this, options)
      : new GravissView(this.session, options);
  }

  destroy() {
    if (this.destroyed) return;
    this.destroyed = true;
    this.cancelResultSelection();
    this.renderer?.destroy();
    this.renderer = null;
    this.closeBackgroundList();
    this.sessionObservation = null;
    this.sessionSubscription?.dispose();
    this.sessionSubscription = null;
    this.subscriptions.dispose();
    const sizeInput = this.element.querySelector(".graviss-symbol-input");
    sizeInput?.removeEventListener("input", this.onSymbolInput);
    sizeInput?.removeEventListener("wheel", this.onSymbolWheel);
    this.element.removeEventListener("mousedown", this.onPanelMouseDown);
    this.element.removeEventListener("click", this.onClick);
    this.element.removeEventListener("contextmenu", this.onContextMenu);
    try {
      this.sessionOwnership.dispose();
    } finally {
      this.viewDocument?.release();
      this.viewDocument = null;
      this.emitter.emit("did-destroy");
      this.emitter.dispose();
      this.element.remove();
    }
  }
}

function exclusiveCommand(action) {
  return (event) => {
    event.stopPropagation();
    return action(event);
  };
}

function tooltipLabel() {
  const label = this.dataset.tooltip || this.getAttribute("aria-label") || "";
  return String(label).replace(
    /[&<>"']/g,
    (character) =>
      ({
        "&": "&amp;",
        "<": "&lt;",
        ">": "&gt;",
        '"': "&quot;",
        "'": "&#39;",
      })[character],
  );
}

function viewerCommand(action, metadata = {}) {
  return {
    ...metadata,
    didDispatch: exclusiveCommand(action),
  };
}

function pngBufferFor(image) {
  return Buffer.from(image.dataUrl.slice(image.dataUrl.indexOf(",") + 1), "base64");
}

function normalizeGraphics(graphics) {
  if (graphics == null) return [];
  if (!Array.isArray(graphics)) return [];
  // A graphic is where it is in this list, so there is nothing here to check
  // and nothing that can collide. What it says about itself the document has
  // already made sense of; a viewer built from options rather than a document
  // gets the same treatment here.
  return graphics
    .filter((graphic) => graphic && typeof graphic === "object" && !Array.isArray(graphic))
    .map((graphic, index) => ({
      ...graphic,
      title:
        typeof graphic.title === "string" && graphic.title.trim()
          ? graphic.title
          : `Graphic ${index + 1}`,
    }));
}

// A position held to the list it points into; anything else means the first.
function clampGraphicIndex(value, length) {
  if (!Number.isInteger(value) || !(length > 0)) return 0;
  return Math.min(Math.max(value, 0), length - 1);
}

function createViewDocument(options) {
  if (options.viewDocument instanceof GravissViewDocument) return options.viewDocument;
  if (!options.viewDocument) return null;
  return new GravissViewDocument({ data: options.viewDocument, filePath: options.filePath });
}

function safeFileName(title) {
  const name = [...String(title || "Untitled")]
    .map((character) =>
      character.charCodeAt(0) < 32 || '<>:"/\\|?*'.includes(character) ? "-" : character,
    )
    .join("")
    .replace(/[. ]+$/g, "")
    .trim();
  return name || "Untitled";
}

module.exports = GravissView;

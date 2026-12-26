const { describe, beforeEach, afterEach, it } = require("node:test");
const assert = require("node:assert/strict");
const { isDeepStrictEqual } = require("node:util");
const { TextBuffer } = require("lumine");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { GravissViewDocument } = require("../../lib/view-document");

function giantSource() {
  let source = TextBuffer.createTextSnapshot("x".repeat(32768));
  while (source.canMaterialize()) source = source.replace(source.length, source.length, source);
  return source.replace(source.length, source.length, "\r\n😀e\u0301");
}

describe("large Graviss raw-source recovery", () => {
  let documents, directory;
  beforeEach(() => {
    documents = [];
  });
  afterEach(async () => {
    for (const document of documents) document.destroy();
    await lumine.fileWatchClient.settlePendingTeardown();
    if (directory) {
      const root = fs.realpathSync(os.tmpdir()),
        target = fs.realpathSync(directory),
        relative = path.relative(root, target);
      if (!relative || relative.startsWith("..") || path.isAbsolute(relative))
        throw new Error("Unsafe fixture path");
      fs.rmSync(target, { recursive: true, force: true });
      directory = null;
    }
  });
  function create(data = { title: "last valid" }) {
    const document = new GravissViewDocument({ data });
    documents.push(document);
    return document;
  }

  it("checks raw length before parsing and preserves oversized source plus undo without base-text getters", (t) => {
    const document = create(),
      buffer = document.getSourceBuffer(),
      source = giantSource();
    const read = t.mock.method(buffer, "getText", () => {
      throw new Error("Whole raw source");
    });
    const history = buffer.getHistory.bind(buffer);
    t.mock.method(buffer, "getHistory", (...args) => {
      const result = history(...args);
      Object.defineProperty(result, "baseText", {
        get() {
          throw new Error("Lazy base text");
        },
      });
      return result;
    });
    buffer.setTextInRange(buffer.getRange(), source, { normalizeLineEndings: false });
    assert.equal(document.sourceError.code, "ERR_GRAVISS_SOURCE_LIMIT");
    const state = document.serialize();
    assert.equal(state.sourceHistory.textSnapshot, buffer.getTextSnapshot());
    assert.equal(read.mock.callCount(), 0);
    const restored = GravissViewDocument.restore(state);
    documents.push(restored);
    assert.equal(restored.getSourceBuffer().getTextSnapshot().equals(source), true);
    assert.equal(restored.getData().title, "last valid");
    const mutator = t.mock.fn();
    t.mock.method(lumine.notifications, "addWarning", () => {});
    assert.equal(restored.update(mutator), false);
    assert.equal(mutator.mock.callCount(), 0);
    assert.equal(restored.undo(), true);
    assert.equal(restored.sourceError, null);
    assert.equal(restored.getData().title, "last valid");
    assert.equal(restored.redo(), true);
    assert.equal(restored.getSourceBuffer().getTextSnapshot().equals(source), true);
  });

  it("keeps invalid small JSON in a portable legacy state and blocks view edits", () => {
    const document = create();
    document.getSourceBuffer().setText("{ invalid 😀\r\n");
    const state = JSON.parse(JSON.stringify(document.serialize()));
    const restored = GravissViewDocument.restore(state);
    documents.push(restored);
    assert.equal(restored.getSourceBuffer().getText(), "{ invalid 😀\r\n");
    assert.ok(restored.sourceError);
    assert.equal(
      restored.update((data) => {
        data.title = "overwrite";
      }),
      false,
    );
    assert.equal(restored.getStoredData().title, "last valid");
    assert.equal(restored.undo(), true);
    assert.equal(restored.getStoredData().title, "last valid");
  });

  it("retains dirty raw history when the disk file changes independently", () => {
    directory = fs.mkdtempSync(path.join(os.tmpdir(), "graviss-source-recovery-"));
    const filePath = path.join(directory, "view.grv");
    fs.writeFileSync(filePath, '{"title":"saved"}\n');
    const document = GravissViewDocument.load(filePath);
    documents.push(document);
    document.getSourceBuffer().setText("{ invalid local edit\r\n");
    const state = JSON.parse(JSON.stringify(document.serialize()));
    document.destroy();
    fs.writeFileSync(filePath, '{"title":"external"}\n');
    const restored = GravissViewDocument.restore(state);
    documents.push(restored);
    assert.equal(restored.getFileState(), "conflicted");
    assert.equal(restored.getSourceBuffer().getText(), "{ invalid local edit\r\n");
    assert.equal(restored.undo(), true);
    assert.equal(restored.getData().title, "saved");
    assert.equal(fs.readFileSync(filePath, "utf8"), '{"title":"external"}\n');
  });

  it("restores saved invalid source history through the main document factory", async () => {
    directory = fs.mkdtempSync(path.join(os.tmpdir(), "graviss-invalid-saved-"));
    const filePath = path.join(directory, "view.grv");
    fs.writeFileSync(filePath, '{"title":"saved"}\n');
    const document = GravissViewDocument.load(filePath);
    documents.push(document);
    document.getSourceBuffer().setText("{ invalid saved source\n");
    await document.save();
    const state = JSON.parse(JSON.stringify(document.serialize()));
    assert.equal(state.fileState, "unmodified");
    document.destroy();
    const restored = require("../../lib/main").createViewDocument({ filePath, state });
    documents.push(restored);
    assert.equal(restored.getSourceBuffer().getText(), "{ invalid saved source\n");
    assert.equal(restored.undo(), true);
    assert.equal(restored.getData().title, "saved");
  });

  it("keeps newer invalid disk source while retaining the clean session's undo baseline", () => {
    directory = fs.mkdtempSync(path.join(os.tmpdir(), "graviss-new-disk-source-"));
    const filePath = path.join(directory, "view.grv");
    fs.writeFileSync(filePath, '{"title":"saved"}\n');
    const document = GravissViewDocument.load(filePath);
    documents.push(document);
    const state = JSON.parse(JSON.stringify(document.serialize()));
    delete state.sourceError;
    document.destroy();
    fs.writeFileSync(filePath, "{ newer external source\n");
    const restored = require("../../lib/main").createViewDocument({ filePath, state });
    documents.push(restored);
    assert.equal(restored.getSourceBuffer().getText(), "{ newer external source\n");
    assert.equal(restored.getFileState(), "unmodified");
    assert.equal(restored.undo(), true);
    assert.equal(restored.getData().title, "saved");
    assert.equal(fs.readFileSync(filePath, "utf8"), "{ newer external source\n");
  });

  it("rejects an oversized configuration before its buffer string getter", (t) => {
    const buffer = new TextBuffer({ text: giantSource() });
    t.mock.method(TextBuffer, "loadSync", () => buffer);
    const read = t.mock.method(buffer, "getText", () => {
      throw new Error("Whole file text");
    });
    assert.throws(
      () => GravissViewDocument.load(path.join(os.tmpdir(), "oversized.grv")),
      (error) => error instanceof Error && /source budget/.test(error.message),
    );
    assert.equal(read.mock.callCount(), 0);
    assert.equal(buffer.isDestroyed(), true);
  });

  it("keeps the previous model when raw normalization exceeds its structural budget", () => {
    const document = create(),
      buffer = document.getSourceBuffer();
    const text = JSON.stringify({ graphics: Array(60000).fill({}) });
    buffer.setText(text);
    assert.equal(document.sourceError.code, "ERR_GRAVISS_SOURCE_LIMIT");
    assert.equal(document.getStoredData().title, "last valid");
    assert.equal(document.getData().title, "last valid");
    assert.equal(buffer.getText(), text);
  });

  it("opens an oversized view configuration through the explicit text opener", async (t) => {
    const main = require("../../lib/main");
    const filePath = path.join(os.tmpdir(), "configuration.grv"),
      raw = {};
    t.mock.method(main, "createFileViewer", () => {
      throw require("../../lib/view-source-budget").sourceLimitError();
    });
    const rawStub = raw;
    t.mock.method(lumine.workspace, "open", async () => rawStub);
    t.mock.method(lumine.notifications, "addWarning", () => {});
    assert.equal(await main.openFileViewer(filePath), raw);
    assert.ok(
      lumine.workspace.open.mock.calls.some((call) =>
        isDeepStrictEqual(call.arguments, [filePath, { opener: "text-editor" }]),
      ),
    );
  });

  it("checks boxed metadata strings before enumerating their character properties", (t) => {
    // Exercise native JSON boxed-string behavior.
    const value = new String("x".repeat(12 * 1024 * 1024));
    const keys = Object.keys;
    t.mock.method(Object, "keys", (item) => {
      if (item === value) throw new Error("Boxed source properties must not be enumerated");
      return keys(item);
    });
    assert.throws(
      () => require("../../lib/view-source-budget").stringify({ value }),
      (error) => error instanceof Error && /source budget/.test(error.message),
    );
  });

  it("compares an oversized quick-filter draft without materializing it", (t) => {
    const { QuickFilterControl } = require("../../lib/quick-filter-control");
    const viewer = {
      element: document.createElement("div"),
      quickFilterText: "",
      quickFilterAliases: new Map(),
      applyQuickFilter: t.mock.fn(),
    };
    const control = new QuickFilterControl(viewer);
    const read = t.mock.method(control.editor, "getText", () => {
      throw new Error("Whole draft");
    });
    try {
      control.editor
        .getBuffer()
        .setTextInRange(control.editor.getBuffer().getRange(), giantSource());
      control.updateDraft();
      lumine.commands.dispatch(control.editor.element, "core:confirm");
      assert.equal(read.mock.callCount(), 0);
      assert.equal(viewer.applyQuickFilter.mock.callCount(), 0);
      assert.ok(control.error.textContent.includes("64 Ki"));
    } finally {
      control.destroy();
    }
  });
});

import { InputRenderable, type InputRenderableOptions, type KeyEvent, type RenderContext } from "@opentui/core";
import { extend } from "@opentui/react";

/**
 * What the delete keys saved, for Ctrl+Y: one per renderer, so all buffers of a honk share
 * it, and a hosted honk keeps each user's own. It can't live in the chat input, which is
 * made again when a Context view closes.
 */
interface Killed {
  /** The text saved last, or "" before the first delete. */
  text: string;
  /** Key presses so far, counted also when a handler before the input takes the key. */
  keys: number;
  /** The last delete: the key it came on, and the text and cursor (a UTF-16 index) it left. */
  last?: { key: number; text: string; cursor: number };
}

const killed = new WeakMap<RenderContext, Killed>();

function killedFor(ctx: RenderContext): Killed {
  let k = killed.get(ctx);
  if (!k) {
    const fresh: Killed = { text: "", keys: 0 };
    ctx.keyInput.on("keypress", () => fresh.keys++);
    killed.set(ctx, (k = fresh));
  }
  return k;
}

/**
 * The props of <chatInput>. The element's props come from these options, so the two
 * events of <input> and its `focused` are here too; opentui's React handles them as for
 * <input>.
 */
export interface ChatInputOptions extends InputRenderableOptions {
  /** The most rows it grows to. A longer text scrolls in it. */
  maxRows?: number;
  /** The text after each change. */
  onInput?: (value: string) => void;
  /** The text, on Enter. */
  onSubmit?: (value: string) => void;
  /** Whether it has the keys. */
  focused?: boolean;
  /** Whether a text holds a password: the delete keys don't save from such a text. */
  holdsSecret?: (text: string) => boolean;
}

/**
 * The chat input: one line of text, as IRC sends it, that wraps at the width of the
 * input and grows a row at a time, up to `maxRows`. Past that it scrolls to keep the
 * cursor in view. Everything else is opentui's <input>: Enter sends, a line break is
 * never typed, `maxLength` holds, and onInput and onSubmit fire as for <input>.
 *
 *   <chatInput flexGrow={1} maxRows={5} onSubmit={send} />
 */
export class ChatInputRenderable extends InputRenderable {
  private _maxRows = 1;

  constructor(ctx: RenderContext, options: ChatInputOptions) {
    // InputRenderable fixes the height at 1 and turns wrapping off; both are put back.
    super(ctx, options);
    this.wrapMode = "word";
    this.height = "auto";
    this.minHeight = 1;
    // It starts from no width and grows into the room it is given, so it wraps there.
    // Sized by its text, it would take the width of all of it and spill past the end of
    // the bar, or squeeze what is beside it.
    this.flexBasis = options.flexBasis ?? 0;
    this.flexShrink = options.flexShrink ?? 1;
    this.maxRows = options.maxRows ?? 1;
    this.holdsSecret = options.holdsSecret;
    // Counts keys from now on, before this input listens for any.
    killedFor(ctx);
    this.on("line-info-change", () => this.fitText());
  }

  /** See ChatInputOptions.holdsSecret. */
  holdsSecret: ((text: string) => boolean) | undefined;

  /**
   * Saves `text` for Ctrl+Y, as a delete does: a paste you cancelled. A text with a
   * password in any line saves "" instead. A delete in such a line keeps the older text,
   * which is still in the input; a cancelled paste is gone, so Ctrl+Y must not bring back
   * something else in its place.
   *
   *   input.save("line 1\nline 2"); Ctrl+Y -> a paste of the two lines
   */
  save(text: string): void {
    const k = killedFor(this.ctx);
    k.text = text.split("\n").some((line) => this.holdsSecret?.(line)) ? "" : text;
    // A delete after this starts its own text.
    k.last = undefined;
  }

  /**
   * Ctrl+Y pastes the text saved last, as in a shell. Text with line breaks, such as a
   * paste you cancelled, comes again as a paste: the input is one line.
   */
  override handleKeyPress(key: KeyEvent): boolean {
    if (key.ctrl && key.name === "y" && !key.meta && !key.shift && !key.super && !key.hyper) {
      const text = killedFor(this.ctx).text;
      if (text.includes("\n")) this.ctx.keyInput.processPaste(new TextEncoder().encode(text));
      else this.insertText(text);
      return true;
    }
    return super.handleKeyPress(key);
  }

  // The deletes that save their text, as in Emacs and in a shell's readline. A delete of one
  // character saves nothing.
  override deleteWordBackward(): boolean {
    return this.kill("backward", () => super.deleteWordBackward());
  }
  override deleteToLineStart(): boolean {
    return this.kill("backward", () => super.deleteToLineStart());
  }
  override deleteWordForward(): boolean {
    return this.kill("forward", () => super.deleteWordForward());
  }
  override deleteToLineEnd(): boolean {
    return this.kill("forward", () => super.deleteToLineEnd());
  }
  override deleteLine(): boolean {
    return this.kill("forward", () => super.deleteLine());
  }

  /**
   * Runs `remove`, a delete, and saves what it took. Deletes in a row join, as in Emacs:
   * in "one two three|", Ctrl+W Ctrl+W saves "two three". A backward delete goes in front
   * of the saved text, a forward one after it. A row ends at any other key, also one honk
   * takes before the input, such as PageUp, and when the text or the cursor changed since
   * the last delete. A delete that takes nothing keeps the row going.
   */
  private kill(direction: "backward" | "forward", remove: () => boolean): boolean {
    const k = killedFor(this.ctx);
    const before = this.plainText;
    const cursorBefore = this.cursorIndex;
    if (this.holdsSecret?.(before)) {
      k.last = undefined;
      return remove();
    }
    const joins = k.last !== undefined && k.last.key === k.keys - 1 && k.last.text === before && k.last.cursor === cursorBefore;
    const result = remove();
    const after = this.plainText;
    const taken = before.length - after.length;
    if (taken <= 0) {
      if (joins) k.last = { ...k.last!, key: k.keys };
      return result;
    }
    // Each delete leaves the cursor where the deleted text started.
    const cursor = this.cursorIndex;
    const text = before.slice(cursor, cursor + taken);
    if (!joins) k.text = text;
    else k.text = direction === "backward" ? text + k.text : k.text + text;
    k.last = { key: k.keys, text: after, cursor };
    return result;
  }

  /** The cursor as a UTF-16 index in the text. */
  get cursorIndex(): number {
    return this.editBuffer.cellOffsetToStringIndex(this.cursorOffset);
  }

  /**
   * After each change of the text: an empty input stays one row, and a text that fits
   * again shows from its first row.
   *
   * A long placeholder would grow an empty input in a narrow pane, so only its first row
   * shows. opentui's editor keeps its scroll when the text gets shorter, so a text that
   * needed 6 rows and now fits in 5 would show its last 4 and a blank row. This can go
   * when opentui takes the scroll back itself.
   */
  private fitText(): void {
    this.maxHeight = this.plainText === "" ? 1 : this._maxRows;
    if (this.scrollY > 0 && this.textRows <= this._maxRows) {
      const { offsetX, width, height } = this.editorView.getViewport();
      // Without false, it would move the cursor into the old viewport.
      this.editorView.setViewport(offsetX, 0, width, height, false);
    }
  }

  protected override defaultDimension(kind: "width" | "height") {
    return kind === "height" ? "auto" : super.defaultDimension(kind);
  }

  get maxRows(): number {
    return this._maxRows;
  }

  set maxRows(rows: number) {
    this._maxRows = rows;
    this.fitText();
  }

  /** The wrapped rows of the text. An empty input has one, whatever its placeholder. */
  private get textRows(): number {
    return this.plainText === "" ? 1 : Math.max(1, this.editorView.getTotalVirtualLineCount());
  }

  /**
   * The rows it takes. Like the other rows here, it is counted from how the text wraps,
   * not from the input's scroll and height. Those change only at the next layout, so
   * right after a change of the text they are still the old ones.
   */
  get rows(): number {
    return Math.min(this.textRows, this._maxRows);
  }

  /** The row of the input the cursor is on, from the top, once the text scrolls to it. */
  get cursorRow(): number {
    return Math.min(this.cursorTextRow, this._maxRows - 1);
  }

  /** Whether the cursor is on the first wrapped row of the text. */
  get onFirstRow(): boolean {
    return this.cursorTextRow === 0;
  }

  /** Whether the cursor is on the last wrapped row of the text. */
  get onLastRow(): boolean {
    return this.cursorTextRow >= this.textRows - 1;
  }

  /** The column of its row that `index`, a UTF-16 index in the text, is drawn at. */
  columnOf(index: number): number {
    const cell = this.editBuffer.stringIndexToCellOffset(index);
    return cell - this.wrapStarts[this.rowOfCell(cell)]!;
  }

  /** The wrapped row of the text the cursor is on. */
  private get cursorTextRow(): number {
    return this.rowOfCell(this.cursorOffset);
  }

  /** Where each wrapped row of the text starts, in cells. */
  private get wrapStarts(): number[] {
    const starts = this.lineInfo.lineStartCols;
    return starts.length > 0 ? starts : [0];
  }

  /** The wrapped row of the text that `cell`, a cell offset in it, is on. */
  private rowOfCell(cell: number): number {
    const starts = this.wrapStarts;
    let row = 0;
    while (row + 1 < starts.length && starts[row + 1]! <= cell) row++;
    return row;
  }
}

extend({ chatInput: ChatInputRenderable });

declare module "@opentui/react" {
  interface OpenTUIComponents {
    chatInput: typeof ChatInputRenderable;
  }
}

import { InputRenderable, type InputRenderableOptions, type RenderContext, type TextareaOptions } from "@opentui/core";
import { extend } from "@opentui/react";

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
    this.on("line-info-change", () => this.fitText());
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

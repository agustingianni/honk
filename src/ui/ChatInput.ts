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
 *   <chatInput flexGrow={1} flexBasis={0} maxRows={5} onSubmit={send} />
 *
 * Give it `flexBasis={0}`: otherwise it asks for the width of all its text and spills
 * past the end of the bar instead of wrapping.
 */
export class ChatInputRenderable extends InputRenderable {
  private _maxRows = 1;

  constructor(ctx: RenderContext, options: ChatInputOptions) {
    // InputRenderable fixes the height at 1 and turns wrapping off; both are put back.
    super(ctx, options);
    this.wrapMode = "word";
    this.height = "auto";
    this.minHeight = 1;
    this.maxRows = options.maxRows ?? 1;
    this.on("line-info-change", () => this.fitText());
  }

  /**
   * After each change of the text: an empty input stays one row, and a text that fits
   * again shows from its first row.
   *
   * A long placeholder would grow an empty input in a narrow pane, so only its first row
   * shows. The editor keeps its scroll when the text gets shorter, so a text that needed
   * 6 rows and now fits in 5 would show its last 4 and a blank row.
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
   * The rows it takes. It is counted from the text, so it is right as soon as the text
   * changes, before the next layout gives the input its new height.
   */
  get rows(): number {
    return Math.min(this.textRows, this._maxRows);
  }

  /**
   * The row of the input the cursor is on, from the top. Like `rows`, right before the
   * next layout: until then an input that has to grow is still scrolled, and the
   * cursor's row in it is off by the rows it scrolled.
   */
  get cursorRow(): number {
    const { visualRow } = this.visualCursor;
    return this.textRows <= this._maxRows ? this.scrollY + visualRow : Math.min(visualRow, this._maxRows - 1);
  }

  /** Whether the cursor is on the first wrapped row of the text. */
  get onFirstRow(): boolean {
    return this.scrollY + this.visualCursor.visualRow === 0;
  }

  /** Whether the cursor is on the last wrapped row of the text. */
  get onLastRow(): boolean {
    return this.scrollY + this.visualCursor.visualRow >= this.textRows - 1;
  }

  /** The column of its row that `index`, a UTF-16 index in the text, is drawn at. */
  columnOf(index: number): number {
    const cell = this.editBuffer.stringIndexToCellOffset(index);
    const starts = this.lineInfo.lineStartCols;
    let row = 0;
    while (row + 1 < starts.length && starts[row + 1]! <= cell) row++;
    return cell - (starts[row] ?? 0);
  }
}

extend({ chatInput: ChatInputRenderable });

declare module "@opentui/react" {
  interface OpenTUIComponents {
    chatInput: typeof ChatInputRenderable;
  }
}

import type { Note } from '@/domain/model';
import { wrapMeasuredWords } from '@/lib/canvasImage';

/**
 * Reads the metrics used by note cards.
 * @param style - Computed styles of the application theme root.
 * @returns The note card typography and dimensions.
 */
export function readGraphNoteAppearance(style: CSSStyleDeclaration) {
   return {
      fontFamily: style.getPropertyValue('--font-sans').trim(),
      fontSize: Number.parseFloat(style.getPropertyValue('--font-size-md')),
      minWidth: Number.parseFloat(style.getPropertyValue('--graph-note-min-width')),
      minHeight: Number.parseFloat(style.getPropertyValue('--space-16')),
      maxWidth: Number.parseFloat(style.getPropertyValue('--graph-note-max-width')),
      padding: Number.parseFloat(style.getPropertyValue('--graph-note-padding')),
      lineHeight: Number.parseFloat(style.getPropertyValue('--graph-note-line-height')),
      foldSize: Number.parseFloat(style.getPropertyValue('--space-3')),
   };
}

/**
 * Measures note text and its card in diagram coordinates.
 * @param notes - Notes to display in their stored order.
 * @param appearance - Metrics for the card and its text.
 * @returns The bounds, paper paths, and display lines of each note.
 */
export function layoutGraphNotes(
   notes: readonly Note[],
   appearance: ReturnType<typeof readGraphNoteAppearance>
) {
   if (!notes.length) return [];
   const { fontFamily, fontSize, minWidth, minHeight, maxWidth, padding, lineHeight, foldSize } =
      appearance;
   const context = document.createElement('canvas').getContext('2d');
   if (context) context.font = `${fontSize}px ${fontFamily}`;
   /**
    * Measures text using the note font.
    * @param line - Text to measure.
    * @returns The line width in diagram units.
    */
   const measure = (line: string) =>
      context?.measureText(line).width ?? Array.from(line).length * fontSize;

   return notes.map((note) => {
      const text = note.text.trim() ? note.text.replaceAll('\t', '    ') : 'Nota';
      const lines = wrapMeasuredWords(text, maxWidth - padding * 2, measure);
      const textWidth = lines.reduce((width, line) => Math.max(width, measure(line)), 0);
      const width = Math.min(maxWidth, Math.max(minWidth, Math.ceil(textWidth) + padding * 2));
      const height = Math.max(minHeight, lineHeight * lines.length + padding * 2);
      const left = note.x - padding;
      const top = note.y - fontSize - padding;
      const right = left + width;
      const bottom = top + height;
      const foldLeft = right - foldSize;
      const foldTop = bottom - foldSize;
      return {
         note,
         lines,
         x: left,
         y: top,
         width,
         height,
         paperPath: `M ${left} ${top} H ${right} V ${foldTop} L ${foldLeft} ${bottom} H ${left} Z`,
         foldPath: `M ${foldLeft} ${bottom} V ${foldTop} H ${right} Z`,
         firstLineY: top + padding + lineHeight / 2,
      };
   });
}

/**
 * Wraps canvas text while preserving characters and explicit line breaks.
 * @param context - Canvas used to measure text.
 * @param value - Text to wrap.
 * @param width - Available line width.
 * @returns Lines that fit within the requested width.
 */
export function wrapCanvasText(
   context: CanvasRenderingContext2D,
   value: string,
   width: number
): string[] {
   return value
      .split(/\r?\n/)
      .flatMap((paragraph) =>
         wrapTextLine(paragraph, width, (text) => context.measureText(text).width)
      );
}

/**
 * Wraps a line by adding each text segment until it no longer fits.
 * @param segments - Characters or graphemes of a single line.
 * @param width - Available line width.
 * @param measure - Returns the visual width of the supplied text.
 * @returns Display lines in reading order.
 */
function wrapTextLine(
   segments: Iterable<string>,
   width: number,
   measure: (text: string) => number
): string[] {
   const lines: string[] = [];
   let line = '';
   for (const segment of segments) {
      if (line && measure(line + segment) > width) {
         lines.push(line);
         line = '';
      }
      line += segment;
   }
   return [...lines, line];
}

/**
 * Wraps text at word boundaries, breaking long words when needed.
 * @param value - Text to wrap.
 * @param width - Available line width.
 * @param measure - Returns the visual width of the supplied text.
 * @returns Display lines in reading order.
 */
export function wrapMeasuredWords(
   value: string,
   width: number,
   measure: (text: string) => number
): string[] {
   return value.split(/\r\n?|\n/).flatMap((paragraph) => {
      const lines: string[] = [];
      let line = '';
      for (const token of paragraph.match(/\s*\S+|\s+/gu) ?? []) {
         if (line && measure(line + token) > width) {
            lines.push(line);
            line = '';
         }
         const word = !line && lines.length ? token.trimStart() : token;
         if (!line && measure(word) > width) {
            const graphemes = new Intl.Segmenter().segment(word);
            const pieces = wrapTextLine(
               Array.from(graphemes, ({ segment }) => segment),
               width,
               measure
            );
            lines.push(...pieces.slice(0, -1));
            line = pieces[pieces.length - 1];
         } else {
            line += word;
         }
      }
      if (line || !lines.length) lines.push(line);
      return lines;
   });
}

/**
 * Encodes the rendered canvas as a PNG image.
 * @param canvas - Canvas with completed image content.
 * @returns The PNG blob, or a rejected promise when encoding fails.
 */
export function canvasPngBlob(canvas: HTMLCanvasElement): Promise<Blob> {
   return new Promise<Blob>((resolve, reject) => {
      canvas.toBlob(
         (value) =>
            value
               ? resolve(value)
               : reject(new Error('No se pudo generar la imagen. Inténtalo de nuevo.')),
         'image/png'
      );
   });
}

/**
 * Rasterizes a static HTML element with its resolved styles and current dimensions.
 * @param element - Rendered HTML subtree to capture.
 * @param scale - Image resolution multiplier.
 * @returns A canvas containing the captured element.
 */
export async function rasterizeHtmlElement(
   element: HTMLElement,
   scale: number
): Promise<HTMLCanvasElement> {
   const bounds = element.getBoundingClientRect();
   const clone = element.cloneNode(true);
   if (!(clone instanceof HTMLElement)) throw new Error('HTML capture unavailable.');
   const sourceNodes = [element, ...element.querySelectorAll<HTMLElement>('*')];
   const clonedNodes = [clone, ...clone.querySelectorAll<HTMLElement>('*')];
   sourceNodes.forEach((source, index) => {
      const target = clonedNodes[index];
      const computed = getComputedStyle(source);
      for (const property of computed) {
         target.style.setProperty(property, computed.getPropertyValue(property));
      }
      target.style.animation = 'none';
      target.style.transition = 'none';
   });
   const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
   svg.setAttribute('width', String(bounds.width));
   svg.setAttribute('height', String(bounds.height));
   const content = document.createElementNS('http://www.w3.org/2000/svg', 'foreignObject');
   content.setAttribute('width', '100%');
   content.setAttribute('height', '100%');
   content.append(clone);
   svg.append(content);
   const source = new XMLSerializer().serializeToString(svg);
   const image = new Image();
   image.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(source)}`;
   await image.decode();
   const canvas = document.createElement('canvas');
   canvas.width = Math.ceil(bounds.width * scale);
   canvas.height = Math.ceil(bounds.height * scale);
   const context = canvas.getContext('2d');
   if (!context) throw new Error('Image canvas unavailable.');
   context.drawImage(image, 0, 0, canvas.width, canvas.height);
   return canvas;
}

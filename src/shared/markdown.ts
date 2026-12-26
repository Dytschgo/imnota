/** Source screenshot pixels already stored on the record; not a schema field. */
export function pictureSourceSizeLine(width: number, height: number): string {
  return `Source size: ${width}×${height}`;
}

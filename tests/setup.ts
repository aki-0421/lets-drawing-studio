// Node has no canvas types. The renderer only needs a container for pixels.
if (!("ImageData" in globalThis)) {
  class PixelBuffer {
    constructor(
      readonly data: Uint8ClampedArray,
      readonly width: number,
      readonly height: number,
    ) {}
  }
  Object.assign(globalThis, { ImageData: PixelBuffer })
}

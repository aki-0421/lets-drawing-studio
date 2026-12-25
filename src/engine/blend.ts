import type { Blender, CanvasKit, Paint } from "canvaskit-wasm"

/** PSD modes missing from Skia. b is the backdrop and s the source, in straight color. */
const FORMULAS: Record<string, string> = {
  linear_burn: "b + s - 1.0",
  linear_dodge: "b + s",
  darker_color: "luma(s) < luma(b) ? s : b",
  lighter_color: "luma(s) > luma(b) ? s : b",
  vivid_light: "float3(vivid(b.r,s.r), vivid(b.g,s.g), vivid(b.b,s.b))",
  linear_light: "b + 2.0 * s - 1.0",
  pin_light: "max(2.0 * s - 1.0, min(b, 2.0 * s))",
  hard_mix: "float3(hardMix(b.r,s.r), hardMix(b.g,s.g), hardMix(b.b,s.b))",
  subtract: "b - s",
  divide: "b / max(s, float3(0.000001))",
}

const NATIVE: Record<string, keyof CanvasKit["BlendMode"]> = {
  normal: "SrcOver",
  multiply: "Multiply",
  screen: "Screen",
  overlay: "Overlay",
  soft_light: "SoftLight",
  hard_light: "HardLight",
  darken: "Darken",
  lighten: "Lighten",
  color_dodge: "ColorDodge",
  color_burn: "ColorBurn",
  difference: "Difference",
  exclusion: "Exclusion",
  hue: "Hue",
  saturation: "Saturation",
  color: "Color",
  luminosity: "Luminosity",
}

const source = (formula: string) => `
float luma(float3 c) { return dot(c, float3(0.30, 0.59, 0.11)); }
float vivid(float b, float s) {
  if (s <= 0.0) return 0.0;
  if (s >= 1.0) return 1.0;
  return s < 0.5 ? 1.0 - (1.0-b)/(2.0*s) : b/(2.0*(1.0-s));
}
float hardMix(float b, float s) {
  float total = floor(255.0*b + 0.5) + floor(255.0*s + 0.5);
  return (total > 255.0 || (total == 255.0 && b > 0.5)) ? 1.0 : 0.0;
}
half4 main(half4 src, half4 dst) {
  float3 s = src.rgb / max(src.a, 0.000001);
  float3 b = dst.rgb / max(dst.a, 0.000001);
  float3 blended = clamp(${formula}, 0.0, 1.0);
  float overlap = src.a * dst.a;
  float3 rgb = blended * overlap + src.rgb * (1.0 - dst.a) + dst.rgb * (1.0 - src.a);
  return half4(half3(rgb), src.a + dst.a - overlap);
}`

export class Blends {
  private made = new Map<string, Blender>()

  constructor(private ck: CanvasKit) {}

  apply(paint: Paint, mode: string) {
    const native = NATIVE[mode]
    if (native) {
      paint.setBlendMode(this.ck.BlendMode[native] as never)
      return
    }
    let blender = this.made.get(mode)
    if (!blender) {
      const formula = FORMULAS[mode]
      if (!formula) throw new Error(`Unknown blend mode ${mode}`)
      const effect = this.ck.RuntimeEffect.MakeForBlender(source(formula))
      if (!effect) throw new Error(`Could not compile ${mode}`)
      blender = effect.makeBlender([])
      effect.delete()
      this.made.set(mode, blender)
    }
    paint.setBlender(blender)
  }

  dispose() {
    for (const b of this.made.values()) b.delete()
    this.made.clear()
  }
}

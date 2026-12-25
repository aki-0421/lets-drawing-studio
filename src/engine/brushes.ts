import catalog from "./assets/catalog.json"

export interface Tip {
  family: string
  label: string
  use: string
  profile: number[] | null
  flow: number
  softness: number
  grain: number
  tooth: number
  ratio: number
  angle: number
  tracks: number[][]
  pattern: string
  cap: string
  tile?: string
}

export const BRUSHES = catalog.brushes as unknown as Record<string, Tip>
export const DEFAULT_INK = catalog.defaultInk
export const BLEND_MODES = catalog.modes
export const INK_STYLES = catalog.inkStyles as Record<string, number[]>

export const BRUSH_GROUPS: { label: string; names: string[] }[] = [
  {
    label: "ペン",
    names: ["real_g_pen", "g_pen", "maru_pen", "kabura_pen", "fineliner", "round", "ballpoint", "brush_pen"],
  },
  {
    label: "鉛筆",
    names: [
      "pencil", "soft_pencil", "hard_pencil", "mechanical_pencil",
      "sketch_pencil", "side_pencil", "colored_pencil", "charcoal",
    ],
  },
  {
    label: "塗り",
    names: ["flat_brush", "gouache", "soft_round", "watercolor", "wash", "oil", "bristle", "sumi", "airbrush"],
  },
  {
    label: "マーカー",
    names: ["marker", "chisel_marker", "highlighter", "felt_tip", "gel_pen", "fountain_pen", "calligraphy", "pixel"],
  },
  {
    label: "乾いた画材",
    names: ["dry_brush", "dry_ink", "chalk", "pastel", "oil_pastel", "crayon", "conte", "charcoal_block"],
  },
  {
    label: "模様",
    names: ["halftone", "hatching", "crosshatch", "stipple", "spray", "rake", "double_line"],
  },
]

export function tip(name = "round"): Tip {
  const found = BRUSHES[name]
  if (!found) throw new Error(`Unknown brush ${name}`)
  return found
}

/** The taper recorded with a stroke when no pen pressure is available. */
export function defaultPressure(name: string, width: number): number[] | null {
  const { profile, ratio } = tip(name)
  if (!profile) return null
  const minimum = Math.min(Math.max(...profile), 0.7 / (width * ratio))
  const knots = profile.map((v) => Math.max(v, minimum))
  const slopes = knots.slice(1).map((v, i) => v - knots[i])
  const tangent = [slopes[0]]
  for (let i = 1; i < slopes.length; i++) {
    const [a, b] = [slopes[i - 1], slopes[i]]
    tangent.push(a * b > 0 ? (2 * a * b) / (a + b) : 0)
  }
  tangent.push(slopes[slopes.length - 1])
  const values: number[] = []
  slopes.forEach((delta, i) => {
    for (let j = 0; j < 6; j++) {
      const t = j / 6
      const v =
        knots[i] +
        t * t * (3 - 2 * t) * delta +
        t * (1 - t) * ((1 - t) * tangent[i] - t * tangent[i + 1])
      values.push(Math.round(v * 1e6) / 1e6)
    }
  })
  return [...values, knots[knots.length - 1]]
}

const MODE_LABELS: Record<string, string> = {
  normal: "通常",
  darken: "比較（暗）",
  multiply: "乗算",
  color_burn: "焼き込みカラー",
  linear_burn: "焼き込み（リニア）",
  darker_color: "カラー比較（暗）",
  lighten: "比較（明）",
  screen: "スクリーン",
  color_dodge: "覆い焼きカラー",
  linear_dodge: "加算（発光）",
  lighter_color: "カラー比較（明）",
  overlay: "オーバーレイ",
  soft_light: "ソフトライト",
  hard_light: "ハードライト",
  vivid_light: "ビビッドライト",
  linear_light: "リニアライト",
  pin_light: "ピンライト",
  hard_mix: "ハードミックス",
  difference: "差の絶対値",
  exclusion: "除外",
  subtract: "減算",
  divide: "除算",
  hue: "色相",
  saturation: "彩度",
  color: "カラー",
  luminosity: "輝度",
}

/** Menu order used by illustration apps, separated by purpose. */
export const MODE_GROUPS = [
  ["normal"],
  ["darken", "multiply", "color_burn", "linear_burn", "darker_color"],
  ["lighten", "screen", "color_dodge", "linear_dodge", "lighter_color"],
  ["overlay", "soft_light", "hard_light", "vivid_light", "linear_light", "pin_light", "hard_mix"],
  ["difference", "exclusion", "subtract", "divide"],
  ["hue", "saturation", "color", "luminosity"],
]

export const modeLabel = (mode: string) => MODE_LABELS[mode] ?? mode

// ─────────────────────────────────────────────
// 文字の形 → 物理用の凸多角形の集まり
//
//  1. オフスクリーン canvas に文字を描く（縁取り stroke 付き＝「ステッカー」形状）
//  2. 2値化 → 4近傍で連結成分に分ける（川 なら3本、が の濁点なども別成分）
//  3. 各成分の穴を埋める（あ の輪の内側など。穴まで再現すると分割が破綻しやすい）
//  4. 斜めだけで接する画素を補修して、輪郭が自己接触しないようにする
//  5. 画素の境界をたどって輪郭多角形を得る → Douglas-Peucker で頂点を間引く
//  6. poly-decomp で凸多角形に分割（matter-js の衝突判定は凸形状のみ対応）
//
// 描画も同じ「縁取り付きの文字」を描くので、見た目と当たり判定が一致する。
// ─────────────────────────────────────────────
import decomp from 'poly-decomp'

const ALPHA_THRESHOLD = 110
const MIN_COMPONENT_AREA = 14 // これ未満の小さな点は物理形状から除外（px²）
const MIN_PIECE_AREA = 1.5

/**
 * @param {string} char
 * @param {{font:string, size:number, dilate:number}} style
 * @returns {{pieces:{x:number,y:number}[][], minX:number, maxX:number, minY:number, maxY:number}}
 *   座標は「文字の描画原点（textAlign:center / textBaseline:middle）」からの相対位置
 */
export function buildGlyphShape(char, style) {
  const N = Math.ceil(style.size * 1.8)
  const half = N / 2
  const cv = document.createElement('canvas')
  cv.width = cv.height = N
  const ctx = cv.getContext('2d', {willReadFrequently: true})
  drawSticker(ctx, char, style, half, half, '#000', '#000')
  const rgba = ctx.getImageData(0, 0, N, N).data

  const grid = new Uint8Array(N * N)
  for (let i = 0; i < N * N; i++) grid[i] = rgba[i * 4 + 3] >= ALPHA_THRESHOLD ? 1 : 0

  const pieces = []
  for (const comp of components(grid, N)) {
    if (comp.area < MIN_COMPONENT_AREA) continue
    fillHoles(comp)
    fixDiagonals(comp)
    const loop = traceBoundary(comp)
    if (!loop || loop.length < 3) continue
    for (const poly of decompose(loop)) {
      pieces.push(poly.map(([x, y]) => ({x: x - half, y: y - half})))
    }
  }

  let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity
  for (const p of pieces) for (const v of p) {
    minX = Math.min(minX, v.x); maxX = Math.max(maxX, v.x)
    minY = Math.min(minY, v.y); maxY = Math.max(maxY, v.y)
  }
  return {pieces, minX, maxX, minY, maxY}
}

/** 縁取り付きの文字を描く（物理形状の生成と画面描画の両方で使う） */
export function drawSticker(ctx, char, style, x, y, edge, ink) {
  ctx.font = style.font
  ctx.textAlign = 'center'
  ctx.textBaseline = 'middle'
  ctx.lineJoin = 'round'
  ctx.lineCap = 'round'
  ctx.lineWidth = style.dilate * 2
  ctx.strokeStyle = edge
  ctx.strokeText(char, x, y)
  ctx.fillStyle = ink
  ctx.fillText(char, x, y)
}

// ── 連結成分（4近傍）──
function components(grid, N) {
  const label = new Int32Array(N * N).fill(-1)
  const out = []
  const stack = []
  for (let start = 0; start < N * N; start++) {
    if (!grid[start] || label[start] >= 0) continue
    const id = out.length
    let x0 = N, y0 = N, x1 = 0, y1 = 0, area = 0
    const cells = []
    stack.push(start)
    label[start] = id
    while (stack.length) {
      const i = stack.pop()
      cells.push(i)
      area++
      const x = i % N, y = (i / N) | 0
      if (x < x0) x0 = x; if (x > x1) x1 = x
      if (y < y0) y0 = y; if (y > y1) y1 = y
      const nb = [x > 0 ? i - 1 : -1, x < N - 1 ? i + 1 : -1, y > 0 ? i - N : -1, y < N - 1 ? i + N : -1]
      for (const j of nb) {
        if (j >= 0 && grid[j] && label[j] < 0) { label[j] = id; stack.push(j) }
      }
    }
    // 成分ごとのローカルマスク（周囲1画素の余白付き）
    const w = x1 - x0 + 3, h = y1 - y0 + 3
    const mask = new Uint8Array(w * h)
    for (const i of cells) mask[((i / N | 0) - y0 + 1) * w + (i % N) - x0 + 1] = 1
    out.push({mask, w, h, ox: x0 - 1, oy: y0 - 1, area})
  }
  return out
}

// ── 穴埋め：外周から背景を塗り、届かなかった背景＝穴を埋める ──
function fillHoles(c) {
  const {mask, w, h} = c
  const seen = new Uint8Array(w * h)
  const stack = []
  for (let x = 0; x < w; x++) { stack.push(x, (h - 1) * w + x) }
  for (let y = 0; y < h; y++) { stack.push(y * w, y * w + w - 1) }
  while (stack.length) {
    const i = stack.pop()
    if (seen[i] || mask[i]) continue
    seen[i] = 1
    const x = i % w, y = (i / w) | 0
    if (x > 0) stack.push(i - 1)
    if (x < w - 1) stack.push(i + 1)
    if (y > 0) stack.push(i - w)
    if (y < h - 1) stack.push(i + w)
  }
  for (let i = 0; i < w * h; i++) if (!mask[i] && !seen[i]) mask[i] = 1
}

// ── 斜めだけで接する 2x2 パターンを埋めて、輪郭の自己接触をなくす ──
function fixDiagonals(c) {
  const {mask, w, h} = c
  let changed = true
  while (changed) {
    changed = false
    for (let y = 0; y < h - 1; y++) for (let x = 0; x < w - 1; x++) {
      const a = mask[y * w + x], b = mask[y * w + x + 1], d = mask[(y + 1) * w + x], e = mask[(y + 1) * w + x + 1]
      if (a && e && !b && !d) { mask[y * w + x + 1] = 1; changed = true }
      else if (b && d && !a && !e) { mask[y * w + x] = 1; changed = true }
    }
  }
}

// ── 画素境界をたどって外周の多角形を得る（画面座標で時計回り）──
function traceBoundary(c) {
  const {mask, w, h, ox, oy} = c
  const at = (x, y) => (x >= 0 && y >= 0 && x < w && y < h ? mask[y * w + x] : 0)
  const next = new Map()
  const key = (x, y) => y * (w + 1) + x
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    if (!mask[y * w + x]) continue
    if (!at(x, y - 1)) next.set(key(x, y), [x + 1, y])
    if (!at(x + 1, y)) next.set(key(x + 1, y), [x + 1, y + 1])
    if (!at(x, y + 1)) next.set(key(x + 1, y + 1), [x, y + 1])
    if (!at(x - 1, y)) next.set(key(x, y + 1), [x, y])
  }
  if (!next.size) return null
  const firstKey = next.keys().next().value
  let cx = firstKey % (w + 1), cy = (firstKey / (w + 1)) | 0
  const loop = []
  for (let guard = 0; guard < next.size + 2; guard++) {
    loop.push([cx + ox, cy + oy])
    const n = next.get(key(cx, cy))
    if (!n) return null
    ;[cx, cy] = n
    if (key(cx, cy) === firstKey) break
  }
  return loop
}

// ── Douglas-Peucker（閉じた多角形）──
function simplifyClosed(pts, eps) {
  if (pts.length < 8) return pts
  // 0番と最も遠い点で2つの開いた折れ線に分ける
  let far = 0, best = -1
  for (let i = 1; i < pts.length; i++) {
    const d = (pts[i][0] - pts[0][0]) ** 2 + (pts[i][1] - pts[0][1]) ** 2
    if (d > best) { best = d; far = i }
  }
  const a = dp(pts.slice(0, far + 1), eps)
  const b = dp(pts.slice(far).concat([pts[0]]), eps)
  return a.slice(0, -1).concat(b.slice(0, -1))
}

function dp(pts, eps) {
  if (pts.length < 3) return pts
  const [x1, y1] = pts[0], [x2, y2] = pts[pts.length - 1]
  const dx = x2 - x1, dy = y2 - y1, len = Math.hypot(dx, dy) || 1
  let idx = 0, max = 0
  for (let i = 1; i < pts.length - 1; i++) {
    const d = Math.abs(dy * pts[i][0] - dx * pts[i][1] + x2 * y1 - y2 * x1) / len
    if (d > max) { max = d; idx = i }
  }
  if (max <= eps) return [pts[0], pts[pts.length - 1]]
  return dp(pts.slice(0, idx + 1), eps).slice(0, -1).concat(dp(pts.slice(idx), eps))
}

const polyArea = (p) => {
  let s = 0
  for (let i = 0; i < p.length; i++) {
    const [x1, y1] = p[i], [x2, y2] = p[(i + 1) % p.length]
    s += x1 * y2 - x2 * y1
  }
  return Math.abs(s) / 2
}

// ── 凸分割：間引きを強い順に試し、単純多角形にならなければ弱める ──
function decompose(loop) {
  for (const eps of [1.1, 0.7, 0.4, 0]) {
    let poly = eps ? simplifyClosed(loop, eps) : loop.slice()
    poly = poly.map((p) => [p[0], p[1]])
    decomp.removeDuplicatePoints(poly, 0.01)
    decomp.removeCollinearPoints(poly, 0.01)
    if (poly.length < 3 || !decomp.isSimple(poly)) continue
    decomp.makeCCW(poly)
    let parts
    try { parts = decomp.quickDecomp(poly) } catch { continue }
    parts = parts.filter((p) => p.length >= 3 && polyArea(p) >= MIN_PIECE_AREA)
    if (parts.length) return parts
  }
  // 最終手段：凸包1つ
  return [convexHull(loop)]
}

function convexHull(points) {
  const p = [...points].sort((a, b) => a[0] - b[0] || a[1] - b[1])
  const cross = (o, a, b) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0])
  const lower = [], upper = []
  for (const q of p) { while (lower.length >= 2 && cross(lower.at(-2), lower.at(-1), q) <= 0) lower.pop(); lower.push(q) }
  for (const q of p.reverse()) { while (upper.length >= 2 && cross(upper.at(-2), upper.at(-1), q) <= 0) upper.pop(); upper.push(q) }
  return lower.slice(0, -1).concat(upper.slice(0, -1))
}

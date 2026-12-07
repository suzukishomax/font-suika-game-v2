// ─────────────────────────────────────────────
// 物理演算とゲーム進行（matter-js）
//
// ■ 当たり判定
//   文字ごとに「円」の剛体を使う。描画する円とまったく同じ半径の円で衝突するので、
//   見た目と当たりがずれない。文字は剛体の回転に合わせて回るので、転がり方も自然。
//   ひらがな r=23 → 漢字 r=33（ひとまわり大きい）。
//
// ■ 単語成立の判定
//   matter-js の collisionStart / collisionActive で「いま接触している2体」を集め、
//   物理ステップの後でまとめて処理する（ステップ途中で剛体を消すと解決計算が壊れるため）。
//   ・同じ種類（ひらがな同士 / 漢字同士）の接触ペアだけを見る
//   ・2体の位置関係から読む順を決める：横に並んでいれば左→右、縦なら上→下
//     （その順で不成立なら逆順も試す）
//   ・1体が同時に複数と接していても、先に成立したペアで消費し二重合体を防ぐ
//   ・生成直後に膨らんでいる最中の漢字は判定しない（膨らみ終わってから連鎖可能）
// ─────────────────────────────────────────────
import Matter from 'matter-js'
import {matchKana, matchWord, WORDS} from './dict.js'
import {KanaGenerator} from './generator.js'

const {Engine, Bodies, Body, Composite, Events} = Matter

export const W = 360
export const H = 600
const SIDE = 10 // 内壁の太さ（描画上）
export const LINE_Y = 118 // これより上に溜まるとゲームオーバー
const DROP_Y = 58
const R_KANA = 23
const R_KANJI = 33
const STEP_MS = 1000 / 60
const GROW_MS = 220
const DANGER_MS = 2600 // 線を越えた状態がこれだけ続くと終了
const GRACE_MS = 1400 // 落としたばかりの文字は線判定から除外
const DROP_COOLDOWN = 480
const COMBO_WINDOW = 1600

const BODY_OPTS = {
  restitution: 0.12,
  friction: 0.25,
  frictionStatic: 0.8,
  frictionAir: 0.008,
  density: 0.002,
  slop: 0.03,
}

const FONT_KANA = '"Zen Maru Gothic", "Hiragino Maru Gothic ProN", sans-serif'
const FONT_KANJI = '"Shippori Mincho B1", "Hiragino Mincho ProN", serif'

const hueOf = (ch) => (ch.codePointAt(0) * 137) % 360
const easeOutCubic = (t) => 1 - Math.pow(1 - t, 3)

export class Game {
  constructor(canvas, callbacks) {
    this.canvas = canvas
    this.ctx = canvas.getContext('2d')
    this.cb = callbacks
    this.gen = new KanaGenerator()
    this.sound = new Sound()
    this.glyphCache = new Map()

    this.engine = Engine.create({positionIterations: 12, velocityIterations: 10})
    this.world = this.engine.world
    this.contacts = []
    const collect = (e) => {
      for (const p of e.pairs) this.contacts.push([p.bodyA, p.bodyB])
    }
    Events.on(this.engine, 'collisionStart', collect)
    Events.on(this.engine, 'collisionActive', collect)

    this.state = 'idle'
    this.pointerX = W / 2
    this.time = 0
    this.reset()
    this.bindInput()
    this.bindResize()

    this.last = performance.now()
    this.acc = 0
    requestAnimationFrame((t) => this.frame(t))
  }

  // ───────── 初期化 ─────────
  reset() {
    Composite.clear(this.world, false)
    const opt = {isStatic: true, friction: 0.4, restitution: 0.05}
    const T = 200
    Composite.add(this.world, [
      Bodies.rectangle(SIDE - T / 2, H / 2 - H, T, H * 4, opt), // 左
      Bodies.rectangle(W - SIDE + T / 2, H / 2 - H, T, H * 4, opt), // 右
      Bodies.rectangle(W / 2, H - SIDE + T / 2, W + T * 2, T, opt), // 床
    ])
    this.pieces = []
    this.ghosts = []
    this.particles = []
    this.floaters = []
    this.banner = null
    this.score = 0
    this.combo = 0
    this.lastMergeAt = -1e9
    this.danger = 0
    this.nextDropAt = 0
    this.time = 0
    this.madeWords = []
    this.madeKanji = []
    this.gen.reset()
    this.current = this.gen.take(this.board())
    this.cb.onScore?.(0)
    this.cb.onNext?.(this.gen.peek(this.board()))
  }

  start() {
    this.reset()
    this.state = 'playing'
  }

  board() {
    const live = (this.pieces || []).filter((b) => !b.ga.dead)
    return {
      kana: live.filter((b) => b.ga.type === 'kana').sort((a, b) => a.ga.born - b.ga.born).map((b) => b.ga.char),
      kanji: live.filter((b) => b.ga.type === 'kanji').map((b) => b.ga.char),
    }
  }

  // ───────── 剛体の生成・削除 ─────────
  spawn(type, char, x, y, {radius, growTo} = {}) {
    const r = radius ?? (type === 'kana' ? R_KANA : R_KANJI)
    const body = Bodies.circle(x, y, r, BODY_OPTS)
    body.ga = {type, char, born: this.time, dead: false}
    if (growTo && growTo !== r) {
      body.ga.growing = true
      body.ga.growFrom = r
      body.ga.growTo = growTo
      body.ga.growStart = this.time
    }
    Composite.add(this.world, body)
    this.pieces.push(body)
    return body
  }

  kill(body, ghostStyle = 'fade') {
    body.ga.dead = true
    Composite.remove(this.world, body)
    this.pieces = this.pieces.filter((b) => b !== body)
    this.ghosts.push({
      x: body.position.x, y: body.position.y, angle: body.angle,
      r: body.circleRadius, type: body.ga.type, char: body.ga.char,
      t: 0, style: ghostStyle,
    })
  }

  // ───────── 落下操作 ─────────
  clampX(x) {
    const r = R_KANA
    return Math.max(SIDE + r + 1, Math.min(W - SIDE - r - 1, x))
  }

  drop() {
    if (this.state !== 'playing' || this.time < this.nextDropAt) return
    const x = this.clampX(this.pointerX)
    const b = this.spawn('kana', this.current, x, DROP_Y)
    // ほんの少しだけ回転を与えて、真上に積み上がり続ける不自然さを避ける
    Body.setAngularVelocity(b, (Math.random() - 0.5) * 0.02)
    this.sound.drop()
    this.nextDropAt = this.time + DROP_COOLDOWN
    this.current = this.gen.take(this.board())
    this.cb.onNext?.(this.gen.peek(this.board()))
  }

  // ───────── メインループ（固定タイムステップ） ─────────
  frame(now) {
    const dt = Math.min(100, now - this.last)
    this.last = now
    if (this.state === 'playing') {
      this.acc += dt
      while (this.acc >= STEP_MS) {
        this.step()
        this.acc -= STEP_MS
        if (this.state !== 'playing') break
      }
    } else {
      this.acc = 0
    }
    this.updateEffects(dt)
    this.render()
    requestAnimationFrame((t) => this.frame(t))
  }

  step() {
    this.time += STEP_MS
    this.updateGrowth()
    this.contacts.length = 0
    Engine.update(this.engine, STEP_MS)
    this.resolveContacts()
    this.checkDanger()
  }

  updateGrowth() {
    for (const b of this.pieces) {
      const g = b.ga
      if (!g.growing) continue
      const t = Math.min(1, (this.time - g.growStart) / GROW_MS)
      const r = g.growFrom + (g.growTo - g.growFrom) * easeOutCubic(t)
      Body.scale(b, r / b.circleRadius, r / b.circleRadius)
      if (t >= 1) g.growing = false
    }
  }

  // ───────── 単語成立の判定 ─────────
  resolveContacts() {
    if (!this.contacts.length) return
    const seen = new Set()
    for (const [a, b] of this.contacts) {
      const ga = a.ga, gb = b.ga
      if (!ga || !gb || ga.dead || gb.dead) continue // 壁 or 既に消費済み
      if (ga.type !== gb.type || ga.growing || gb.growing) continue
      const key = a.id < b.id ? `${a.id}-${b.id}` : `${b.id}-${a.id}`
      if (seen.has(key)) continue
      seen.add(key)

      const [first, second] = readingOrder(a, b)
      if (ga.type === 'kana') {
        const m = matchKana(first.ga.char, second.ga.char)
        if (m) this.mergeKana(first, second, m)
      } else {
        const m = matchWord(first.ga.char, second.ga.char)
        if (m) this.completeWord(first, second, m)
      }
    }
  }

  bumpCombo() {
    this.combo = this.time - this.lastMergeAt < COMBO_WINDOW ? this.combo + 1 : 1
    this.lastMergeAt = this.time
    return this.combo
  }

  mergeKana(a, b, m) {
    // 読みが同じ漢字が複数ある（かみ→紙/神）場合は、盤上の漢字と熟語を作れる方を優先
    const onBoard = this.board().kanji
    const useful = m.candidates.filter((c) => onBoard.some((k) => WORDS[c + k] || WORDS[k + c]))
    const pool = useful.length ? useful : m.candidates
    const kanji = pool[Math.floor(Math.random() * pool.length)]

    // 2体の重心位置・運動量を引き継いで漢字を生む
    const ma = a.mass, mb = b.mass, mt = ma + mb
    const x = (a.position.x * ma + b.position.x * mb) / mt
    const y = (a.position.y * ma + b.position.y * mb) / mt
    const vx = (a.velocity.x * ma + b.velocity.x * mb) / mt
    const vy = (a.velocity.y * ma + b.velocity.y * mb) / mt
    this.kill(a, 'merge')
    this.kill(b, 'merge')
    const k = this.spawn('kanji', kanji, x, y, {radius: R_KANA, growTo: R_KANJI})
    Body.setVelocity(k, {x: vx, y: vy})
    k.ga.born = this.time - GRACE_MS // 合体で生まれた漢字は即座に線判定の対象

    const combo = this.bumpCombo()
    const pts = 10 * combo
    this.score += pts
    this.madeKanji.push(kanji)
    this.cb.onScore?.(this.score)
    this.cb.onKanji?.(kanji, m.reading)
    this.burst(x, y, `hsl(${hueOf(kanji)} 60% 60%)`, 10)
    this.floaters.push({x, y: y - 30, text: `${m.reading}→${kanji} +${pts}`, t: 0, color: '#2f6f62'})
    this.sound.merge(combo)
  }

  completeWord(a, b, m) {
    const x = (a.position.x + b.position.x) / 2
    const y = (a.position.y + b.position.y) / 2
    this.kill(a, 'pop')
    this.kill(b, 'pop')
    const combo = this.bumpCombo()
    const isNew = this.cb.onWord?.(m.word, m.reading)
    const pts = 100 * combo + (isNew ? 50 : 0)
    this.score += pts
    this.madeWords.push(m.word)
    this.cb.onScore?.(this.score)
    this.burst(a.position.x, a.position.y, `hsl(${hueOf(m.word[0])} 70% 60%)`, 22)
    this.burst(b.position.x, b.position.y, `hsl(${hueOf(m.word[1])} 70% 60%)`, 22)
    this.floaters.push({x, y: y - 20, text: `+${pts}`, t: 0, color: '#c8553d', big: true})
    this.banner = {word: m.word, reading: m.reading, combo, isNew, t: 0}
    this.sound.word(combo)
  }

  // ───────── ゲームオーバー判定 ─────────
  checkDanger() {
    const over = this.pieces.some(
      (b) => !b.ga.dead && this.time - b.ga.born > GRACE_MS && b.position.y - b.circleRadius < LINE_Y,
    )
    this.danger = over ? this.danger + STEP_MS : Math.max(0, this.danger - STEP_MS * 2)
    if (this.danger >= DANGER_MS) this.gameOver()
  }

  gameOver() {
    this.state = 'over'
    this.sound.over()
    this.cb.onGameOver?.({score: this.score, words: this.madeWords, kanji: this.madeKanji})
  }

  // ───────── 演出 ─────────
  burst(x, y, color, n) {
    for (let i = 0; i < n; i++) {
      const a = Math.random() * Math.PI * 2
      const s = 1 + Math.random() * 3.5
      this.particles.push({x, y, vx: Math.cos(a) * s, vy: Math.sin(a) * s - 1, t: 0, life: 500 + Math.random() * 400, color, size: 2 + Math.random() * 3})
    }
  }

  updateEffects(dt) {
    const k = dt / 16.67
    for (const p of this.particles) {
      p.t += dt
      p.x += p.vx * k
      p.y += p.vy * k
      p.vy += 0.12 * k
    }
    this.particles = this.particles.filter((p) => p.t < p.life)
    for (const g of this.ghosts) g.t += dt
    this.ghosts = this.ghosts.filter((g) => g.t < 260)
    for (const f of this.floaters) f.t += dt
    this.floaters = this.floaters.filter((f) => f.t < 1000)
    if (this.banner) {
      this.banner.t += dt
      if (this.banner.t > 1500) this.banner = null
    }
  }

  // ───────── 描画 ─────────
  bindResize() {
    const fit = () => {
      const dpr = Math.min(window.devicePixelRatio || 1, 3)
      const w = this.canvas.clientWidth || W
      this.canvas.width = Math.round(w * dpr)
      this.canvas.height = Math.round(w * dpr * (H / W))
    }
    new ResizeObserver(fit).observe(this.canvas)
    fit()
  }

  glyph(ch, font, size) {
    // 字形の実際の上下端から中心を出す（textBaseline:middle だと和文は少しずれる）
    const key = `${font}|${size}|${ch}`
    let g = this.glyphCache.get(key)
    if (!g) {
      const ctx = this.ctx
      ctx.font = font
      const m = ctx.measureText(ch)
      g = {dx: (m.actualBoundingBoxLeft - m.actualBoundingBoxRight) / 2, dy: (m.actualBoundingBoxAscent - m.actualBoundingBoxDescent) / 2}
      if (m.actualBoundingBoxAscent > 0) this.glyphCache.set(key, g)
    }
    return g
  }

  drawPiece(type, char, x, y, r, angle, alpha = 1, scale = 1) {
    const ctx = this.ctx
    ctx.save()
    ctx.globalAlpha = alpha
    ctx.translate(x, y)
    ctx.rotate(angle)
    ctx.scale(scale, scale)
    let fill, stroke, ink, font, size
    if (type === 'kana') {
      fill = '#fff3d6'; stroke = '#d9b77a'; ink = '#4a3320'
      size = Math.round(r * 1.25)
      font = `900 ${size}px ${FONT_KANA}`
    } else {
      const h = hueOf(char)
      fill = `hsl(${h} 60% 86%)`; stroke = `hsl(${h} 40% 50%)`; ink = `hsl(${h} 55% 20%)`
      size = Math.round(r * 1.3)
      font = `800 ${size}px ${FONT_KANJI}`
    }
    // 本体（当たり判定の円と同じ半径）
    ctx.beginPath()
    ctx.arc(0, 0, r - 1, 0, Math.PI * 2)
    ctx.fillStyle = fill
    ctx.fill()
    ctx.lineWidth = 2
    ctx.strokeStyle = stroke
    ctx.stroke()
    // ハイライト
    ctx.beginPath()
    ctx.arc(-r * 0.32, -r * 0.36, r * 0.22, 0, Math.PI * 2)
    ctx.fillStyle = 'rgba(255,255,255,.55)'
    ctx.fill()
    // 文字
    ctx.font = font
    ctx.fillStyle = ink
    ctx.textAlign = 'left'
    ctx.textBaseline = 'alphabetic'
    const g = this.glyph(char, font, size)
    ctx.fillText(char, g.dx, g.dy)
    ctx.restore()
  }

  render() {
    const ctx = this.ctx
    const s = this.canvas.width / W
    ctx.setTransform(s, 0, 0, s, 0, 0)

    // 背景（原稿用紙風のマス目）
    ctx.fillStyle = '#fffaf0'
    ctx.fillRect(0, 0, W, H)
    ctx.strokeStyle = 'rgba(200,85,61,.08)'
    ctx.lineWidth = 1
    for (let x = SIDE; x <= W - SIDE; x += 34) {
      ctx.beginPath(); ctx.moveTo(x, 0); ctx.lineTo(x, H); ctx.stroke()
    }
    for (let y = H - SIDE; y >= 0; y -= 34) {
      ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(W, y); ctx.stroke()
    }

    // 危険ライン
    const dangerRatio = Math.min(1, this.danger / DANGER_MS)
    const blink = dangerRatio > 0 ? 0.5 + 0.5 * Math.sin(this.time / 70) : 0
    ctx.save()
    ctx.setLineDash([8, 6])
    ctx.lineWidth = 2
    ctx.strokeStyle = dangerRatio > 0 ? `rgba(220,40,30,${0.5 + 0.5 * blink})` : 'rgba(200,85,61,.45)'
    ctx.beginPath(); ctx.moveTo(SIDE, LINE_Y); ctx.lineTo(W - SIDE, LINE_Y); ctx.stroke()
    ctx.restore()
    if (dangerRatio > 0) {
      ctx.fillStyle = `rgba(220,40,30,${0.08 + 0.12 * dangerRatio})`
      ctx.fillRect(SIDE, 0, W - SIDE * 2, LINE_Y)
    }

    // 落とす位置のガイド
    if (this.state === 'playing') {
      const x = this.clampX(this.pointerX)
      const ready = this.time >= this.nextDropAt
      ctx.save()
      ctx.strokeStyle = 'rgba(74,51,32,.18)'
      ctx.setLineDash([3, 6])
      ctx.lineWidth = 2
      ctx.beginPath(); ctx.moveTo(x, DROP_Y + R_KANA); ctx.lineTo(x, H - SIDE); ctx.stroke()
      ctx.restore()
      this.drawPiece('kana', this.current, x, DROP_Y, R_KANA, 0, ready ? 1 : 0.35)
    }

    // 文字
    for (const b of this.pieces) {
      this.drawPiece(b.ga.type, b.ga.char, b.position.x, b.position.y, b.circleRadius, b.angle)
    }
    // 消えた文字の残像
    for (const g of this.ghosts) {
      const t = g.t / 260
      const sc = g.style === 'pop' ? 1 + t * 0.6 : 1 - t * 0.5
      this.drawPiece(g.type, g.char, g.x, g.y, g.r, g.angle, 1 - t, sc)
    }

    // 壁
    ctx.fillStyle = '#b98a5a'
    ctx.fillRect(0, 0, SIDE, H)
    ctx.fillRect(W - SIDE, 0, SIDE, H)
    ctx.fillRect(0, H - SIDE, W, SIDE)

    // パーティクル
    for (const p of this.particles) {
      ctx.globalAlpha = 1 - p.t / p.life
      ctx.fillStyle = p.color
      ctx.beginPath(); ctx.arc(p.x, p.y, p.size, 0, Math.PI * 2); ctx.fill()
    }
    ctx.globalAlpha = 1

    // 得点のポップアップ
    ctx.textAlign = 'center'
    ctx.textBaseline = 'middle'
    for (const f of this.floaters) {
      const t = f.t / 1000
      ctx.globalAlpha = 1 - t
      ctx.font = `900 ${f.big ? 26 : 15}px ${FONT_KANA}`
      ctx.lineWidth = 4
      ctx.strokeStyle = '#fffaf0'
      ctx.strokeText(f.text, f.x, f.y - t * 30)
      ctx.fillStyle = f.color
      ctx.fillText(f.text, f.x, f.y - t * 30)
    }
    ctx.globalAlpha = 1

    // 熟語完成のバナー
    if (this.banner) {
      const b = this.banner
      const t = b.t / 1500
      const pop = Math.min(1, b.t / 180)
      const sc = 0.6 + 0.4 * easeOutCubic(pop)
      ctx.save()
      ctx.globalAlpha = t < 0.75 ? 1 : 1 - (t - 0.75) / 0.25
      ctx.translate(W / 2, H * 0.42)
      ctx.scale(sc, sc)
      ctx.fillStyle = 'rgba(255,250,240,.85)'
      roundRect(ctx, -130, -70, 260, 140, 18)
      ctx.fill()
      ctx.font = `800 76px ${FONT_KANJI}`
      ctx.fillStyle = '#3b2a1a'
      ctx.fillText(b.word, 0, -10)
      ctx.font = `700 18px ${FONT_KANA}`
      ctx.fillStyle = '#7a6450'
      ctx.fillText(b.reading, 0, 44)
      if (b.isNew || b.combo > 1) {
        ctx.font = `900 16px ${FONT_KANA}`
        ctx.fillStyle = '#c8553d'
        ctx.fillText([b.isNew ? 'NEW!' : '', b.combo > 1 ? `${b.combo}れんさ` : ''].filter(Boolean).join('  '), 0, -58)
      }
      ctx.restore()
    }
  }

  // ───────── 入力 ─────────
  bindInput() {
    const c = this.canvas
    const toX = (e) => {
      const rect = c.getBoundingClientRect()
      return ((e.clientX - rect.left) / rect.width) * W
    }
    let pressed = false
    c.addEventListener('pointerdown', (e) => {
      pressed = true
      this.pointerX = toX(e)
      c.setPointerCapture?.(e.pointerId)
    })
    c.addEventListener('pointermove', (e) => {
      if (pressed || e.pointerType === 'mouse') this.pointerX = toX(e)
    })
    c.addEventListener('pointerup', (e) => {
      if (!pressed) return
      pressed = false
      this.pointerX = toX(e)
      this.drop()
    })
    c.addEventListener('pointercancel', () => { pressed = false })

    window.addEventListener('keydown', (e) => {
      if (this.state !== 'playing') return
      if (e.key === 'ArrowLeft') this.pointerX = this.clampX(this.pointerX) - 14
      else if (e.key === 'ArrowRight') this.pointerX = this.clampX(this.pointerX) + 14
      else if (e.key === ' ' || e.key === 'ArrowDown' || e.key === 'Enter') { e.preventDefault(); this.drop() }
      else return
      this.pointerX = this.clampX(this.pointerX)
    })
  }
}

/** 2体の位置関係から「読む順」を決める。横並び→左から右、縦並び→上から下 */
function readingOrder(a, b) {
  const dx = b.position.x - a.position.x
  const dy = b.position.y - a.position.y
  if (Math.abs(dx) >= Math.abs(dy)) return dx >= 0 ? [a, b] : [b, a]
  return dy >= 0 ? [a, b] : [b, a]
}

function roundRect(ctx, x, y, w, h, r) {
  ctx.beginPath()
  ctx.moveTo(x + r, y)
  ctx.arcTo(x + w, y, x + w, y + h, r)
  ctx.arcTo(x + w, y + h, x, y + h, r)
  ctx.arcTo(x, y + h, x, y, r)
  ctx.arcTo(x, y, x + w, y, r)
  ctx.closePath()
}

// ───────── 効果音（WebAudio の簡易シンセ） ─────────
class Sound {
  constructor() {
    this.enabled = true
    this.ctx = null
  }
  ensure() {
    if (!this.enabled) return null
    if (!this.ctx) {
      try { this.ctx = new (window.AudioContext || window.webkitAudioContext)() } catch { return null }
    }
    if (this.ctx.state === 'suspended') this.ctx.resume()
    return this.ctx
  }
  tone(freq, dur, type = 'sine', vol = 0.15, delay = 0) {
    const ctx = this.ensure()
    if (!ctx) return
    const t = ctx.currentTime + delay
    const o = ctx.createOscillator()
    const g = ctx.createGain()
    o.type = type
    o.frequency.setValueAtTime(freq, t)
    g.gain.setValueAtTime(0.0001, t)
    g.gain.exponentialRampToValueAtTime(vol, t + 0.01)
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur)
    o.connect(g).connect(ctx.destination)
    o.start(t)
    o.stop(t + dur + 0.02)
  }
  drop() { this.tone(320, 0.08, 'triangle', 0.08) }
  merge(combo) {
    const base = 520 * Math.pow(1.122, Math.min(combo - 1, 8))
    this.tone(base, 0.12, 'triangle', 0.14)
    this.tone(base * 1.5, 0.16, 'sine', 0.1, 0.06)
  }
  word(combo) {
    const base = 660 * Math.pow(1.122, Math.min(combo - 1, 8))
    ;[1, 1.25, 1.5, 2].forEach((m, i) => this.tone(base * m, 0.22, 'triangle', 0.12, i * 0.07))
  }
  over() { [440, 370, 311, 262].forEach((f, i) => this.tone(f, 0.3, 'sine', 0.12, i * 0.15)) }
}

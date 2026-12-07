import {Game, STYLES} from './game.js'
import {store} from './storage.js'
import {KANJI, WORDS} from './dict.js'

const $ = (s) => document.querySelector(s)
const show = (el, on = true) => el.classList.toggle('show', on)

const elScore = $('#score')
const elBest = $('#best')
const elNext = $('#next')
const elList = $('#word-list')
const scrTitle = $('#screen-title')
const scrOver = $('#screen-over')
const scrCol = $('#screen-collection')

elBest.textContent = store.best

const game = new Game($('#stage'), {
  onScore: (s) => { elScore.textContent = s },
  onNext: (c) => { elNext.textContent = c ?? '' },
  onKanji: (k) => { store.addKanji(k) },
  onWord: (word, reading) => {
    const isNew = store.addWord(word)
    const li = document.createElement('li')
    if (isNew) li.className = 'new'
    li.innerHTML = `<span class="w">${word}</span><span class="r">${reading}</span>`
    elList.prepend(li) // 新しいものを上に
    return isNew
  },
  onGameOver: (result) => setTimeout(() => showGameOver(result), 900),
})

// フォントを読み込んでから文字の物理形状を作る（形状はフォントの字形から生成するため）
const kanaChars = [...new Set(Object.values(KANJI).join(''))]
const kanjiChars = Object.keys(KANJI)
const btnStart = $('#btn-start')
btnStart.disabled = true
btnStart.textContent = 'よみこみ中…'
Promise.all([
  document.fonts.load(STYLES.kana.font, kanaChars.join('')),
  document.fonts.load(STYLES.kanji.font, kanjiChars.join('')),
]).catch(() => {}).finally(() => {
  game.clearShapes()
  // 全文字の形状を先に作っておく（合体時のカクつき防止。全141文字で 0.1〜0.2 秒程度）
  for (const c of kanaChars) game.shapeOf('kana', c)
  for (const c of kanjiChars) game.shapeOf('kanji', c)
  btnStart.disabled = false
  btnStart.textContent = 'はじめる'
})

function startGame() {
  elList.innerHTML = ''
  show(scrTitle, false)
  show(scrOver, false)
  game.start()
  game.sound.ensure() // ユーザー操作の中で AudioContext を起こす
}

$('#btn-start').addEventListener('click', startGame)
$('#btn-retry').addEventListener('click', startGame)

// 当たり判定の表示切り替え（文字の形がそのまま物理形状になっていることを確認できる）
const btnHit = $('#btn-hitbox')
btnHit.addEventListener('click', () => {
  game.debug = !game.debug
  btnHit.classList.toggle('off', !game.debug)
})

const btnSound = $('#btn-sound')
btnSound.addEventListener('click', () => {
  game.sound.enabled = !game.sound.enabled
  btnSound.classList.toggle('off', !game.sound.enabled)
})

// ───────── ゲームオーバー ─────────
function tile(w, reading, extra = '') {
  return `<div class="tile"><span class="w">${w}</span>${reading ? `<span class="r">${reading}</span>` : ''}${extra}</div>`
}

function showGameOver({score, words, kanji}) {
  const rank = store.addScore(score, words)
  elBest.textContent = store.best
  $('#final-score').textContent = score
  $('#final-rank').textContent = rank === 1 ? '★ さいこう記録！' : rank > 0 ? `${rank}位にランクイン` : ''
  $('#final-words').innerHTML = words.length
    ? words.map((w) => tile(w, WORDS[w])).join('')
    : '<p class="empty">まだありません</p>'
  // 生まれた漢字は重複をまとめて回数表示
  const counts = {}
  for (const k of kanji) counts[k] = (counts[k] || 0) + 1
  $('#final-kanji').innerHTML = Object.keys(counts).length
    ? Object.entries(counts).map(([k, n]) => tile(k, '', n > 1 ? `<span class="c">×${n}</span>` : '')).join('')
    : '<p class="empty">まだありません</p>'
  show(scrOver)
}

// ───────── コレクション ─────────
let colTab = 'words'
let colReturn = null

function renderCollection() {
  const d = store.data
  const wordKeys = Object.keys(WORDS)
  const kanjiKeys = Object.keys(KANJI)
  const foundW = wordKeys.filter((w) => d.words[w]).length
  const foundK = kanjiKeys.filter((k) => d.kanji[k]).length
  $('#col-words-count').textContent = `${foundW}/${wordKeys.length}`
  $('#col-kanji-count').textContent = `${foundK}/${kanjiKeys.length}`
  document.querySelectorAll('.tab').forEach((t) => t.classList.toggle('active', t.dataset.tab === colTab))

  const body = $('#col-body')
  if (colTab === 'words') {
    // 見つけたものを先に
    const sorted = [...wordKeys].sort((a, b) => (d.words[b] ? 1 : 0) - (d.words[a] ? 1 : 0))
    body.innerHTML = `<p class="progress">見つけた熟語 ${foundW} / ${wordKeys.length}</p><div class="tile-grid">${sorted
      .map((w) => d.words[w]
        ? tile(w, WORDS[w], `<span class="c">×${d.words[w]}</span>`)
        : `<div class="tile locked"><span class="w">？？</span><span class="r">${'・'.repeat(WORDS[w].length)}</span></div>`)
      .join('')}</div>`
  } else if (colTab === 'kanji') {
    body.innerHTML = `<p class="progress">生み出した漢字 ${foundK} / ${kanjiKeys.length}</p><div class="tile-grid small">${kanjiKeys
      .map((k) => d.kanji[k]
        ? tile(k, KANJI[k])
        : `<div class="tile locked"><span class="w">？</span><span class="r">${KANJI[k]}</span></div>`)
      .join('')}</div>`
  } else {
    body.innerHTML = d.scores.length
      ? `<table class="score-table"><tr><th>#</th><th>得点</th><th>熟語</th><th>日付</th></tr>${d.scores
        .map((s, i) => `<tr><td>${i + 1}</td><td><b>${s.score}</b></td><td class="words">${(s.words || []).join(' ') || '―'}</td><td>${new Date(s.date).toLocaleDateString('ja-JP')}</td></tr>`)
        .join('')}</table>`
      : '<p class="empty">まだ記録がありません</p>'
  }
}

document.querySelectorAll('.btn-collection').forEach((b) =>
  b.addEventListener('click', () => {
    colReturn = scrTitle.classList.contains('show') ? scrTitle : scrOver
    show(colReturn, false)
    renderCollection()
    show(scrCol)
  }),
)
document.querySelectorAll('.tab').forEach((t) =>
  t.addEventListener('click', () => { colTab = t.dataset.tab; renderCollection() }),
)
$('#btn-col-close').addEventListener('click', () => {
  show(scrCol, false)
  if (colReturn) show(colReturn)
})

// デバッグ用（コンソールから window.__game で参照可能）
window.__game = game

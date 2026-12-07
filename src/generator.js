// 次に落とすひらがなを決める。
// 完全ランダムだと単語がほぼ成立しないので、盤面を見て「つながりやすい」文字を混ぜる。
import {KANJI, KANJI_PARTNERS, KANA_PARTNERS} from './dict.js'

const pick = (arr) => arr[Math.floor(Math.random() * arr.length)]
const ALL_KANJI = Object.keys(KANJI)

export class KanaGenerator {
  constructor() {
    this.queue = []
  }

  reset() {
    this.queue = []
  }

  /** 先頭を取り出す。board: {kana: string[], kanji: string[]} */
  take(board) {
    this.fill(board)
    const c = this.queue.shift()
    this.fill(board)
    return c
  }

  peek(board) {
    this.fill(board)
    return this.queue[0]
  }

  fill(board) {
    while (this.queue.length < 2) this.plan(board)
  }

  plan(board) {
    const r = Math.random()

    // 1) 盤上の漢字と熟語になる漢字を狙う（読み2文字をまとめて投入）
    if (board.kanji.length && r < 0.4) {
      const k = pick(board.kanji)
      const partners = KANJI_PARTNERS[k]
      if (partners?.length) {
        const target = pick(partners).other
        const chars = [...KANJI[target]]
        if (Math.random() < 0.5) chars.reverse()
        this.queue.push(...chars)
        return
      }
    }

    // 2) 盤上のひらがなの相方を投入
    if (board.kana.length && r < 0.8) {
      // 新しく置かれたものほど狙われやすく（末尾が新しい）
      const recent = board.kana.slice(-6)
      const c = pick(recent)
      const partners = KANA_PARTNERS[c]
      if (partners?.length) {
        this.queue.push(pick(partners).other)
        return
      }
    }

    // 3) ランダムな漢字の読みを投入
    const chars = [...KANJI[pick(ALL_KANJI)]]
    if (Math.random() < 0.5) chars.reverse()
    this.queue.push(...chars)
  }
}

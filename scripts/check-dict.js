// 辞書の整合性チェック: 熟語の漢字が全て KANJI にあるか / 熟語に使われない漢字 / 読みの形式
import {KANJI, WORDS, KANJI_PARTNERS} from '../src/dict.js'
let ok = true
for (const w of Object.keys(WORDS)) {
  if ([...w].length !== 2) { console.log('熟語が2文字でない:', w); ok = false }
  for (const c of w) if (!KANJI[c]) { console.log('未登録の漢字:', c, 'in', w); ok = false }
}
for (const [k, r] of Object.entries(KANJI)) {
  if ([...r].length !== 2) { console.log('読みが2文字でない:', k, r); ok = false }
  if (/[ぁぃぅぇぉゃゅょっ]/.test(r)) { console.log('小書き文字:', k, r); ok = false }
  if (!KANJI_PARTNERS[k]) { console.log('熟語に使われない漢字:', k); ok = false }
}
console.log(`漢字 ${Object.keys(KANJI).length} / 熟語 ${Object.keys(WORDS).length}`)
process.exit(ok ? 0 : 1)

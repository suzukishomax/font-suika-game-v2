// コレクションとスコア記録（localStorage）
const KEY = 'mojiotoshi.v1'

function load() {
  try {
    const d = JSON.parse(localStorage.getItem(KEY))
    if (d && typeof d === 'object') return {kanji: {}, words: {}, scores: [], ...d}
  } catch {}
  return {kanji: {}, words: {}, scores: []}
}

let data = load()
const save = () => {
  try { localStorage.setItem(KEY, JSON.stringify(data)) } catch {}
}

export const store = {
  get data() { return data },
  /** @returns {boolean} 初めて見つけたら true */
  addKanji(k) {
    const isNew = !data.kanji[k]
    data.kanji[k] = (data.kanji[k] || 0) + 1
    save()
    return isNew
  },
  addWord(w) {
    const isNew = !data.words[w]
    data.words[w] = (data.words[w] || 0) + 1
    save()
    return isNew
  },
  /** @returns {number} 順位（1始まり、圏外は 0） */
  addScore(score, words) {
    const entry = {score, words, date: new Date().toISOString()}
    data.scores.push(entry)
    data.scores.sort((a, b) => b.score - a.score)
    data.scores = data.scores.slice(0, 10)
    save()
    const rank = data.scores.indexOf(entry)
    return rank + 1
  },
  get best() { return data.scores[0]?.score || 0 },
}

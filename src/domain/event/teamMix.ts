import { seededRandom, shuffle } from './random'

/**
 * Gemischte Teamrennen: Passen nicht alle Teams auf die Bahn, fährt in jedem Lauf je ein Fahrer
 * aus so vielen verschiedenen Teams, wie Spuren da sind. Jeder fährt gleich oft, die Läufe sind
 * möglichst voll, und die Begegnungen verteilen sich möglichst gleichmäßig – auch über mehrere
 * Durchgänge (schon gefahrene Paarungen kommen erst wieder dran, wenn alle anderen durch sind).
 */
export interface MixSchedule {
  /** Einsätze je Fahrer und Durchgang */
  runs: number
  /** Je Durchgang die Läufe (Fahrernamen) */
  rounds: string[][][]
  /** Im ersten Durchgang trifft jeder auf jeden Fahrer der anderen Teams */
  everyone: boolean
}

/** Höchstens so viele Einsätze je Fahrer und Durchgang */
const MAX_RUNS = 3

/** Laufgrößen: so gleich wie möglich, höchstens `per` */
function heatSizes(slots: number, per: number): number[] {
  const count = Math.ceil(slots / per)
  const base = Math.floor(slots / count)
  return Array.from({ length: count }, (_, k) => base + (k < slots % count ? 1 : 0))
}

/**
 * Einsätze je Fahrer: die kleinste Zahl, mit der alle Läufe voll werden – aber nicht mehr, als
 * nötig ist, damit jeder einmal auf jeden trifft. Geht das nicht, ein Einsatz (Läufe fast voll).
 * null, wenn kein Plan ohne Teamkollegen im selben Lauf möglich ist.
 */
export function mixRuns(sizes: number[], per: number): { runs: number; heats: number[] } | null {
  const total = sizes.reduce((a, b) => a + b, 0)
  if (sizes.length <= per || per < 2 || total < 2) return null
  const others = total - Math.min(...sizes)
  const most = Math.max(1, Math.min(MAX_RUNS, Math.ceil(others / (per - 1))))
  const biggest = Math.max(...sizes)
  let fallback: { runs: number; heats: number[] } | null = null
  for (let runs = 1; runs <= most; runs++) {
    const heats = heatSizes(total * runs, per)
    // Kein Lauf mit nur einem Fahrer, und das größte Team muss sich auf verschiedene Läufe verteilen
    if (Math.min(...heats) < 2 || biggest * runs > heats.length) continue
    if (heats.every((n) => n === per)) return { runs, heats }
    fallback ??= { runs, heats }
  }
  return fallback
}

const key = (a: string, b: string) => (a < b ? `${a}|${b}` : `${b}|${a}`)

/** Fertige Pläne – der Plan hängt nur von Teams, Spuren, Durchgängen und Startwert ab, wird aber pro Lauf neu berechnet */
const cache = new Map<string, MixSchedule | null>()

/** Plan für alle Durchgänge; `teams` = Fahrer je Team. null = geht nicht (siehe `mixRuns`). */
export function mixSchedule(teams: string[][], per: number, rounds: number, seed: string): MixSchedule | null {
  const id = JSON.stringify([teams, per, rounds, seed])
  if (!cache.has(id)) {
    if (cache.size >= 50) cache.delete(cache.keys().next().value!)
    cache.set(id, buildSchedule(teams, per, rounds, seed))
  }
  const hit = cache.get(id)!
  // Kopie, damit niemand den gespeicherten Plan verändert
  return hit && { ...hit, rounds: hit.rounds.map((r) => r.map((h) => [...h])) }
}

function buildSchedule(teams: string[][], per: number, rounds: number, seed: string): MixSchedule | null {
  const shape = mixRuns(teams.map((t) => t.length), per)
  if (!shape) return null
  const teamOf = new Map<string, number>()
  teams.forEach((t, i) => t.forEach((d) => teamOf.set(d, i)))
  const drivers = teams.flat()
  // Begegnungen bisher (über alle Durchgänge)
  const met = new Map<string, number>()
  const out: string[][][] = []
  let last: string[][] = []
  let everyone = false
  for (let r = 0; r < rounds; r++) {
    const heats = searchRound(drivers, teamOf, shape.runs, shape.heats, met, `${seed}|${r}`)
    for (const h of heats) for (let i = 0; i < h.length; i++) for (let j = i + 1; j < h.length; j++) met.set(key(h[i], h[j]), (met.get(key(h[i], h[j])) ?? 0) + 1)
    const ordered = orderHeats(heats, last)
    // Innerhalb des Laufs in Teamreihenfolge
    for (const h of ordered) h.sort((a, b) => teamOf.get(a)! - teamOf.get(b)!)
    out.push(ordered)
    last = ordered
    // Nach dem ersten Durchgang: Hat jeder jeden Fahrer der anderen Teams getroffen?
    if (r === 0) everyone = drivers.every((a) => drivers.every((b) => a === b || teamOf.get(a) === teamOf.get(b) || met.has(key(a, b))))
  }
  return { runs: shape.runs, rounds: out, everyone }
}

/**
 * Einen Durchgang suchen: jeder Fahrer `runs`-mal, Läufe mit den vorgegebenen Größen. Kosten je
 * Paarung = (Begegnungen bisher + in diesem Durchgang)², Teamkollegen im selben Lauf sehr teuer.
 * Lokale Suche (Annealing) mit Startwert – auf jedem Gerät dasselbe Ergebnis.
 */
function searchRound(drivers: string[], teamOf: Map<string, number>, runs: number, sizes: number[], met: Map<string, number>, seed: string): string[][] {
  const cost = (a: string, b: string, c: number) => (teamOf.get(a) === teamOf.get(b) ? 1000 * c : c * c)
  let best: string[][] = []
  let bestCost = Infinity
  for (let attempt = 0; attempt < 6; attempt++) {
    const rnd = seededRandom(`${seed}|${attempt}`)
    const heats = initial(drivers, teamOf, runs, sizes, `${seed}|${attempt}`)
    const count = new Map(met)
    let total = 0
    const touch = (a: string, b: string, d: number) => {
      const k = key(a, b)
      const c = count.get(k) ?? 0
      total += cost(a, b, c + d) - cost(a, b, c)
      count.set(k, c + d)
    }
    for (const h of heats) for (let i = 0; i < h.length; i++) for (let j = i + 1; j < h.length; j++) touch(h[i], h[j], 1)
    // `total` zählt nur den Zuwachs gegenüber den Begegnungen bisher – das reicht zum Vergleichen
    let bestRun = total
    let bestHeats = heats.map((h) => [...h])
    const steps = 3000
    // Tausch zweier Einsätze aus verschiedenen Läufen
    const swap = (g: string[], i: number, h: string[], j: number) => {
      const x = g[i]
      const y = h[j]
      for (let k = 0; k < g.length; k++) {
        if (k === i) continue
        touch(x, g[k], -1)
        touch(y, g[k], 1)
      }
      for (let k = 0; k < h.length; k++) {
        if (k === j) continue
        touch(y, h[k], -1)
        touch(x, h[k], 1)
      }
      g[i] = y
      h[j] = x
    }
    for (let step = 0; step < steps && heats.length > 1; step++) {
      const temp = 2 * (1 - step / steps) + 0.02
      const a = Math.floor(rnd() * heats.length)
      let b = Math.floor(rnd() * (heats.length - 1))
      if (b >= a) b++
      const g = heats[a]
      const h = heats[b]
      const i = Math.floor(rnd() * g.length)
      const j = Math.floor(rnd() * h.length)
      const x = g[i]
      const y = h[j]
      if (x === y || g.includes(y) || h.includes(x)) continue
      const before = total
      swap(g, i, h, j)
      const delta = total - before
      // Schlechtere Züge mal annehmen – ohne Math.exp, das nicht auf jedem Gerät bitgleich rechnet
      if (delta <= 0 || rnd() * (1 + delta / temp) < 1) {
        if (total < bestRun) {
          bestRun = total
          bestHeats = heats.map((hh) => [...hh])
        }
      } else {
        swap(g, i, h, j) // zurücktauschen
      }
    }
    if (bestRun < bestCost) {
      bestCost = bestRun
      best = bestHeats
    }
  }
  return best
}

/** Startaufteilung: Einsätze gemischt, jeder Lauf nimmt den nächsten Fahrer, der noch nicht drin ist (möglichst ohne Teamkollegen) */
function initial(drivers: string[], teamOf: Map<string, number>, runs: number, sizes: number[], seed: string): string[][] {
  const pool = shuffle(Array.from({ length: runs }, () => drivers).flat(), seed)
  const heats: string[][] = sizes.map(() => [])
  sizes.forEach((size, k) => {
    const h = heats[k]
    while (h.length < size) {
      let at = pool.findIndex((d) => !h.includes(d) && !h.some((o) => teamOf.get(o) === teamOf.get(d)))
      if (at < 0) at = pool.findIndex((d) => !h.includes(d))
      if (at < 0) at = 0
      h.push(pool.splice(at, 1)[0])
    }
  })
  return heats
}

/** Reihenfolge der Läufe: möglichst niemand zweimal direkt hintereinander (auch über Durchgänge hinweg) */
function orderHeats(heats: string[][], before: string[][]): string[][] {
  const rest = heats.map((h) => [...h])
  const done: string[][] = [...before]
  const out: string[][] = []
  const overlap = (a: string[], b: string[] | undefined) => (b ? a.filter((d) => b.includes(d)).length : 0)
  while (rest.length) {
    let pick = 0
    let pickScore = Infinity
    rest.forEach((h, i) => {
      const score = overlap(h, done.at(-1)) * 10 + overlap(h, done.at(-2))
      if (score < pickScore) {
        pick = i
        pickScore = score
      }
    })
    const [h] = rest.splice(pick, 1)
    out.push(h)
    done.push(h)
  }
  return out
}

// Pitch-preserving playback rate for audio that is still arriving (WSOLA).
// Each 20 ms hop crossfades from the natural continuation into the best matching
// segment near the ideal position. Original speed is an exact copy.
const HOP = 480
const SEARCH = 240
const FADE = Float32Array.from({ length: HOP }, (_, i) => 0.5 - 0.5 * Math.cos(Math.PI * (i + 0.5) / HOP))

export class Stretch {
  constructor() {
    this.data = new Float32Array(24000 * 8)
    this.length = 0
    this.position = 0
    this.ideal = 0
  }

  push(samples) {
    const total = this.length + samples.length
    if (total > this.data.length) {
      const larger = new Float32Array(Math.max(total, this.data.length * 2))
      larger.set(this.data.subarray(0, this.length))
      this.data = larger
    }
    this.data.set(samples, this.length)
    this.length = total
  }

  // Returns one hop, or null until enough input has arrived.
  next(rate) {
    const { data, position } = this
    if (position + HOP > this.length) return null
    if (rate === 1) {
      this.position = this.ideal = position + HOP
      return data.slice(position, position + HOP)
    }
    const target = Math.max(0, Math.round(this.ideal + HOP * (rate - 1)))
    if (target + SEARCH + HOP > this.length) return null
    const start = this.match(position, target)
    const out = new Float32Array(HOP)
    for (let i = 0; i < HOP; i++) {
      out[i] = data[position + i] * (1 - FADE[i]) + data[start + i] * FADE[i]
    }
    this.position = start + HOP
    this.ideal += HOP * rate
    return out
  }

  match(from, target) {
    const { data } = this
    const score = (start, step) => {
      let dot = 0
      let energy = 1e-6
      for (let i = 0; i < HOP; i += step) {
        dot += data[from + i] * data[start + i]
        energy += data[start + i] ** 2
      }
      return dot / Math.sqrt(energy)
    }
    const search = (low, high, stride, step) => {
      let best = target
      let peak = -Infinity
      for (let start = Math.max(0, low); start <= high; start += stride) {
        const value = score(start, step)
        if (value > peak) {
          peak = value
          best = start
        }
      }
      return best
    }
    const near = search(target - SEARCH, target + SEARCH, 4, 2)
    return search(Math.max(near - 3, target - SEARCH), Math.min(near + 3, target + SEARCH), 1, 1)
  }
}

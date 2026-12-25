import { Stretch } from './stretch.js'

const RATE = 24000
const BLOCK = 10
// Silence kept after each sentence, enough lookahead to finish it at any playback rate.
const TAIL = 1440
const SECONDS_PER_CHARACTER = 0.22

// Plays sentences while they are generated. Fast playback can overtake synthesis, so any
// waiting happens before a sentence. Once started, it should be heard to its end.
// Schedules a short way ahead, so a new playback rate is heard almost immediately.
export class LiveAudio {
  constructor(context, { rate, ended }) {
    this.context = context
    this.rate = rate
    this.ended = ended
    this.stretch = new Stretch()
    this.sources = new Set()
    this.sentences = []
    this.index = 0
    this.next = 0
    this.held = true
    this.speed = 1.9 // Seconds of speech generated per second. Measured after each sentence.
    this.timer = setInterval(() => this.pump(), 60)
    this.wake = () => this.pump()
    document.addEventListener('visibilitychange', this.wake)
  }

  begin(text) {
    this.sentences.push({ start: this.stretch.length, expected: text.length * SECONDS_PER_CHARACTER })
  }

  push(samples) {
    if (this.done) return
    const sentence = this.sentences.at(-1)
    this.stretch.push(samples)
    if (sentence.since === undefined) {
      sentence.since = performance.now()
      sentence.first = samples.length
    }
    this.pump()
  }

  // The current sentence is complete. Add the pause before the next one.
  finish(gap = 0) {
    if (this.done) return
    const sentence = this.sentences.at(-1)
    const elapsed = (performance.now() - sentence.since) / 1000
    const received = (this.stretch.length - sentence.start - sentence.first) / RATE
    if (elapsed > 0.3 && received > 0.5) this.speed = (this.speed + received / elapsed) / 2
    this.stretch.push(new Float32Array(Math.max(TAIL, Math.round(gap * RATE / 1000))))
    sentence.complete = true
    this.pump()
  }

  end() {
    this.closed = true
    this.pump()
  }

  // Seconds of the original recording already heard.
  get position() {
    const ahead = Math.max(0, this.next - this.context.currentTime)
    return Math.max(0, this.stretch.position / RATE - ahead * this.rate())
  }

  // Can the rest of this sentence play without overtaking synthesis?
  enough(rate) {
    const sentence = this.sentences[this.index]
    if (!sentence) return false
    if (sentence.complete) return true
    const { length } = this.stretch
    const position = Math.max(this.stretch.position, sentence.start)
    const remaining = Math.max(0, sentence.expected - (position - sentence.start) / RATE)
    // Audio arrives in steps of up to 1.3 seconds.
    const reserve = 0.6 * rate + Math.max(0, remaining * 1.15 * (1 - this.speed / rate))
    return (length - position) / RATE >= reserve
  }

  hop(rate) {
    const following = this.sentences[this.index + 1]
    if (following && this.stretch.position >= following.start - TAIL) {
      this.index++
      this.held = true
    }
    if (this.held && !this.enough(rate)) return null
    this.held = false
    return this.stretch.next(rate)
  }

  pump() {
    if (this.done) return
    const rate = this.rate()
    const now = this.context.currentTime
    if (this.next < now) this.held = true
    // Hidden tabs may run timers only once per second.
    const horizon = now + (document.hidden ? 2.5 : 0.4)
    while (this.next < horizon) {
      const hops = []
      while (hops.length < BLOCK) {
        const hop = this.hop(rate)
        if (!hop) break
        hops.push(hop)
      }
      if (!hops.length) {
        this.drained = this.closed
        break
      }
      if (this.next < now) this.next = now + 0.03
      this.schedule(hops)
    }
    this.check()
  }

  schedule(hops) {
    const size = hops[0].length
    const buffer = this.context.createBuffer(1, hops.length * size, RATE)
    hops.forEach((hop, index) => buffer.copyToChannel(hop, 0, index * size))
    const source = this.context.createBufferSource()
    source.buffer = buffer
    source.connect(this.context.destination)
    source.onended = () => {
      this.sources.delete(source)
      this.check()
    }
    this.sources.add(source)
    source.start(this.next)
    this.next += buffer.duration
  }

  check() {
    if (this.drained && !this.sources.size) this.stop()
  }

  stop() {
    if (this.done) return
    this.done = true
    clearInterval(this.timer)
    document.removeEventListener('visibilitychange', this.wake)
    for (const source of this.sources) source.stop()
    this.sources.clear()
    this.ended?.()
  }
}

import { api, notify } from './ui.js'
import { unlock } from './audio.js'

// Reads generated PCM as it arrives. Resolves with the final job summary.
export async function receive(id, signal, push) {
  const reply = await fetch('/api/stream/' + id, { headers: { 'X-Voice-Studio': '1' }, signal })
  if (!reply.ok) throw new Error('语音播放暂时不可用。')
  const reader = reply.body.pipeThrough(new TextDecoderStream()).getReader()
  let pending = ''
  let result
  while (true) {
    const { value, done } = await reader.read()
    if (done) return result
    pending += value
    const messages = pending.split('\n')
    pending = messages.pop()
    for (const line of messages) {
      const message = JSON.parse(line)
      if (message.pcm) push(samples(message.pcm))
      else result = message
    }
  }
}

function samples(base64) {
  const data = Uint8Array.from(atob(base64), c => c.charCodeAt(0))
  return Float32Array.from(new Int16Array(data.buffer), value => value / 32768)
}

// A turn owns its scheduled sources. Stop them before asking the server to cancel.
export class SpeechStream {
  constructor(change) {
    this.change = change
    this.sources = new Set()
    this.controller = new AbortController()
    this.started = 0
    this.next = 0
  }

  async speak(text, voice, { preview = false, seed } = {}) {
    this.context = unlock()
    this.change('loading', 0)
    try {
      this.job = await api('render', { voice, text, temporary: true, seed, stream_preview: preview })
      if (this.done) return this.cancelJob()
      const result = await receive(this.job.id, this.controller.signal, pcm => this.schedule(pcm))
      if (this.done) return
      if (result?.state !== 'done') throw new Error(result?.error || '语音中断，请点击重播。')
      if (preview && result.result?.delivery !== 'stream') notify('本次按段播放，流式试听需要兼容的显卡和足够的参考音。')
      this.complete = true
      this.checkEnd()
    } catch (error) {
      if (this.done) return
      this.stop('failed')
      notify(error.message)
    }
  }

  schedule(pcm) {
    if (this.done) return
    if (this.context.state !== 'running') throw new Error('浏览器暂停了声音，点击重播即可。')
    const buffer = this.context.createBuffer(1, pcm.length, 24000)
    buffer.copyToChannel(pcm, 0)
    const source = this.context.createBufferSource()
    source.buffer = buffer
    source.connect(this.context.destination)
    source.onended = () => {
      this.sources.delete(source)
      this.checkEnd()
    }
    this.sources.add(source)
    this.next = Math.max(this.next, this.context.currentTime + 0.03)
    if (!this.started) {
      this.started = this.next
      this.change('playing', 0)
    }
    source.start(this.next)
    this.next += buffer.duration
  }

  elapsed() {
    if (!this.started) return 0
    const time = Math.min(this.next, this.context.currentTime) - this.started
    return Math.max(0, Math.round(time * 1000))
  }

  checkEnd() {
    if (this.complete && !this.sources.size && !this.done) {
      this.done = true
      this.change('finished', this.elapsed())
    }
  }

  async cancelJob() {
    try {
      await api('cancel', { id: this.job.id })
    } catch (error) {
      notify(error.message)
    }
  }

  stop(state = 'stopped') {
    if (this.done) return
    this.done = true
    for (const source of this.sources) source.stop()
    this.sources.clear()
    this.controller.abort()
    this.change(state, this.elapsed())
    if (this.job && !this.complete) this.cancelJob()
  }
}

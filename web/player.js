import { $, tool, formatTime, download, requestSound, icon, notify } from './ui.js'
import { decode } from './audio.js'

// Applies to playback and this player's download. The saved WAV and synthesis tempo stay unchanged.
const RATES = [0.5, 0.75, 1, 1.25, 1.5, 2]
const rateKey = 'playbackRate'

function timecode(seconds) {
  const tenths = Math.round(seconds * 10)
  return formatTime(tenths / 10) + '.' + tenths % 10
}

export class Player {
  constructor(root) {
    this.root = root
    root.innerHTML = `
      <button class="transport" aria-label="播放" disabled>${icon('player-play', 21)}</button>
      <div class="player-body">
        <div class="player-top"><div class="clip-name">等待生成配音</div>
          <div class="clock"><span id="elapsed">00:00</span><span class="slash">/</span><span id="duration">00:00</span></div>
        </div>
        <div class="track" role="slider" tabindex="0" aria-label="播放进度" aria-valuemin="0" aria-valuemax="100" aria-valuenow="0">
          <canvas></canvas>
        </div>
      </div>
      <div class="player-actions">
        <select id="playback-rate" aria-label="播放速度" title="播放速度，下载也使用这个速度">
          ${RATES.map(rate => `<option value="${rate}">${rate}×</option>`).join('')}
        </select>
        ${tool('replay', 'rotate-2', '从头播放')}
        <button id="download" class="save" aria-label="下载 WAV" disabled>${icon('download', 19)}<span>下载 WAV</span></button>
      </div>`
    this.audio = new Audio()
    this.play = $('.transport', root)
    this.bars = []
    this.canvas = $('canvas', root)
    this.track = $('.track', root)
    this.save = $('#download', root)
    this.rate = $('#playback-rate', root)
    const saved = +localStorage.getItem(rateKey)
    this.rate.value = RATES.includes(saved) ? saved : 1
    this.rate.onchange = () => {
      localStorage.setItem(rateKey, this.rate.value)
      this.setRate()
    }
    this.audio.preservesPitch = true
    this.setRate()
    this.audio.onplay = this.audio.onpause = () => this.sync()
    this.play.onclick = () => this.toggle()
    $('#replay', root).onclick = () => {
      if (!this.data) return
      this.audio.currentTime = 0
      this.start()
    }
    this.save.onclick = () => this.export()
    const seek = event => {
      if (this.live || !this.samples || !this.audio.duration) return
      const bounds = this.track.getBoundingClientRect()
      const fraction = (event.clientX - bounds.left) / bounds.width
      this.audio.currentTime = this.audio.duration * Math.min(1, Math.max(0, fraction))
      this.draw()
    }
    this.track.onpointerdown = event => {
      this.track.setPointerCapture(event.pointerId)
      seek(event)
    }
    this.track.onpointermove = event => {
      if (this.track.hasPointerCapture(event.pointerId)) seek(event)
    }
    this.track.onkeydown = event => {
      if (['ArrowLeft', 'ArrowRight'].includes(event.key) && this.samples && !this.live) {
        event.preventDefault()
        this.audio.currentTime += event.key === 'ArrowLeft' ? -1 : 1
        this.draw()
      }
    }
    this.resize = new ResizeObserver(() => this.measure())
    this.resize.observe(this.track)
    this.clear()
  }

  setRate() {
    // Loading another clip resets playbackRate to defaultPlaybackRate.
    const rate = +this.rate.value
    this.audio.defaultPlaybackRate = this.audio.playbackRate = rate
    const label = rate === 1 ? '下载 WAV' : `下载 ${rate}× WAV`
    $('span', this.save).textContent = label
    this.save.title = label
    this.save.setAttribute('aria-label', label)
  }

  async export() {
    const rate = +this.rate.value
    if (rate === 1) return download(this.data, this.filename)
    const { ticket, filename, stretch } = this
    this.save.disabled = true
    try {
      download(await stretch(rate), filename.replace('.wav', `-${rate}x.wav`))
    } catch (error) {
      notify(error.message)
    } finally {
      if (ticket === this.ticket) this.save.disabled = false
    }
  }

  // Show speech that is still being generated. The finished clip is loaded into the same player.
  follow(live, text) {
    this.clear()
    this.live = live
    this.root.hidden = this.play.disabled = false
    this.describe(text)
    this.measure()
    this.sync()
  }

  unfollow() {
    if (!this.live) return
    this.live = null
    this.play.disabled = !this.data
    if (!this.data) this.root.hidden = true
    this.sync()
  }

  sync() {
    const [glyph, label] = this.live ? ['player-stop', '停止播放']
      : this.audio.paused ? ['player-play', '播放'] : ['player-pause', '暂停']
    this.play.innerHTML = icon(glyph, 21)
    this.play.setAttribute('aria-label', label)
    cancelAnimationFrame(this.animation)
    this.tick()
  }

  describe(text) {
    $('.clip-name', this.root).textContent = text
    $('.clip-name', this.root).title = text
  }

  tick() {
    this.draw()
    if (this.live || !this.audio.paused) this.animation = requestAnimationFrame(() => this.tick())
  }

  measure() {
    const width = this.track.clientWidth
    const height = this.track.clientHeight
    const scale = window.devicePixelRatio || 1
    this.canvas.width = Math.round(width * scale)
    this.canvas.height = Math.round(height * scale)
    this.canvas.getContext('2d').scale(scale, scale)
    this.bars = []
    if (this.samples) {
      const count = Math.max(1, Math.floor(width / 4))
      const span = this.samples.length / count
      for (let i = 0; i < count; i++) {
        let peak = 0
        for (let k = Math.floor(i * span); k < (i + 1) * span; k++) {
          peak = Math.max(peak, Math.abs(this.samples[k] || 0))
        }
        this.bars.push(peak ** 0.61)
      }
    }
    this.draw()
  }

  draw() {
    const width = this.track.clientWidth
    const height = this.track.clientHeight
    const ctx = this.canvas.getContext('2d')
    const time = this.live ? Math.min(this.live.position, this.audio.duration || Infinity) : this.audio.currentTime
    const percent = time / this.audio.duration || 0
    $('#elapsed', this.root).textContent = timecode(time)
    this.track.setAttribute('aria-valuenow', Math.round(percent * 100))
    ctx.clearRect(0, 0, width, height)
    ctx.lineCap = 'round'
    ctx.lineWidth = 2.35
    if (!this.bars.length) {
      ctx.strokeStyle = '#d9d9e8'
      ctx.beginPath()
      ctx.moveTo(0, height / 2)
      ctx.lineTo(width, height / 2)
      ctx.stroke()
    }
    this.bars.forEach((level, index) => {
      const x = (index + 0.5) * width / this.bars.length
      const dy = Math.max(0.35, level * (height - 4) / 2)
      ctx.strokeStyle = x <= width * percent ? '#6455ef' : '#b4b3d7'
      ctx.beginPath()
      ctx.moveTo(x, height / 2 - dy)
      ctx.lineTo(x, height / 2 + dy)
      ctx.stroke()
    })
  }

  async start() {
    this.onplay?.()
    try {
      await this.audio.play()
    } catch (error) {
      if (error.name !== 'AbortError') notify('请点击播放按钮试听。')
    }
  }

  toggle() {
    if (this.live) return this.live.stop()
    if (!this.data) return
    if (this.audio.paused) return this.start()
    this.audio.pause()
  }

  clear() {
    this.root.hidden = !this.live
    this.audio.pause()
    this.audio.removeAttribute('src')
    this.audio.load()
    if (this.url) URL.revokeObjectURL(this.url)
    this.ticket = Symbol()
    this.samples = null
    this.data = null
    this.id = null
    this.save.disabled = $('#replay', this.root).disabled = true
    this.play.disabled = !this.live
    if (!this.live) this.describe('等待生成配音')
    $('#duration', this.root).textContent = '00:00'
    this.measure()
  }

  async load(record, autoplay = false, bundle, stretch = rate => requestSound(record.id, rate)) {
    this.clear()
    const ticket = this.ticket
    let data, buffer
    try {
      data = bundle || await requestSound(record.id)
      buffer = await decode(data)
    } catch (error) {
      if (ticket === this.ticket) {
        this.onmissing?.(record.id)
        notify(error.message)
      }
      return
    }
    if (ticket !== this.ticket) return
    this.id = record.id
    this.data = data
    this.stretch = stretch
    this.root.hidden = false
    this.filename = 'HachiMic-' + (record.id || 'mix').slice(0, 8) + '.wav'
    this.url = URL.createObjectURL(data)
    this.audio.src = this.url
    this.samples = buffer.getChannelData(0)
    this.play.disabled = this.save.disabled = $('#replay', this.root).disabled = false
    $('#duration', this.root).textContent = timecode(buffer.duration)
    this.describe(record.text)
    this.measure()
    if (autoplay) {
      if (bundle || !this.root.closest('.multi')) this.root.scrollIntoView({ block: 'nearest' })
      this.start()
    }
  }
}

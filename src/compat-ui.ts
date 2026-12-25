// Small opt-in interface; the conversion library is lazy-loaded only when a
// host selects a file in the compatibility panel. Normal movie selection stays
// independent and never starts preparation implicitly.
import type { CompatibilityAudio } from './compatibility'
type Library = typeof import('./compatibility')

interface Prepared { name: string; room: string; expires: number }
const STORAGE = 'moontogether.compatibility.v1'
const NAME = /^mtc-\d{13}-[0-9a-f-]{36}\.mp4$/
const DAY = 24 * 60 * 60 * 1000

export function bindCompatibility(options: {
  host: () => boolean
  room: () => string | undefined
  canPrepare: () => boolean
  canResume: () => boolean
  select: (file: File) => Promise<boolean>
}) {
  const panel = document.querySelector<HTMLDetailsElement>('#compatPanel')!
  const fileInput = document.querySelector<HTMLInputElement>('#compatFile')!
  const audio = document.querySelector<HTMLSelectElement>('#compatAudio')!
  const prepare = document.querySelector<HTMLButtonElement>('#compatPrepare')!
  const cancel = document.querySelector<HTMLButtonElement>('#compatCancel')!
  const resume = document.querySelector<HTMLButtonElement>('#compatResume')!
  const status = document.querySelector<HTMLElement>('#compatStatus')!
  let library: Library | undefined
  let source: File | undefined
  let tracks: CompatibilityAudio[] = []
  let working: AbortController | undefined
  let memory: Prepared | undefined
  let epoch = 0
  const message = (value: string) => { status.textContent = value }
  const load = async () => library ??= await import('./compatibility')

  function remembered(): Prepared | undefined {
    let marker = memory
    try {
      if (!marker) {
        const raw = sessionStorage.getItem(STORAGE)
        if (raw) marker = JSON.parse(raw) as Prepared
      }
    } catch {}
    if (!marker || !NAME.test(marker.name) || typeof marker.room !== 'string' ||
        !Number.isFinite(marker.expires) || marker.expires <= Date.now()) return undefined
    return marker
  }
  function remember(marker?: Prepared) {
    memory = marker
    try {
      if (marker) sessionStorage.setItem(STORAGE, JSON.stringify(marker))
      else sessionStorage.removeItem(STORAGE)
    } catch {}
  }
  function update() {
    panel.hidden = !options.host()
    const can = options.canPrepare()
    const usable = can && !working
    fileInput.disabled = !usable
    audio.disabled = !usable || !tracks.some(t => t.supported)
    prepare.disabled = !usable || !source || !tracks.some(t=>t.supported && String(t.index)===audio.value)
    cancel.hidden = !working
    const marker = remembered()
    resume.hidden = !marker || marker.room !== options.room() || !options.canResume()
    resume.disabled = !!working
  }
  function clearChoices() {
    source = undefined
    tracks = []
    fileInput.value = ''
    audio.replaceChildren(new Option('Select a movie first', ''))
  }
  function begin() {
    const controller = new AbortController()
    working = controller
    const request = ++epoch
    update()
    return { controller, request }
  }
  function finish(request: number) { if (request === epoch) { working = undefined; update() } }
  const failure = (e: unknown, controller: AbortController) =>
    controller.signal.aborted ? 'Preparation cancelled; the original movie is unchanged.' :
      e instanceof Error ? e.message : 'Stereo preparation failed.'
  fileInput.onchange = async () => {
    const file = fileInput.files?.[0]
    if (!file || !options.canPrepare() || working) return
    source = file
    tracks = []
    audio.replaceChildren(new Option('Checking audio tracks…', ''))
    const { controller, request } = begin()
    message('Reading local movie and audio tracks…')
    try {
      const all = await (await load()).inspectCompatibility(file, controller.signal)
      if (request !== epoch || controller.signal.aborted) return
      tracks = all
      audio.replaceChildren(...tracks.map(track => {
        const option = new Option(track.label + ' · ' + track.codec.toUpperCase() + ' · ' +
          track.channels + ' channel(s)' + (track.supported ? '' : ' · unsupported'), String(track.index))
        option.disabled = !track.supported
        return option
      }))
      const first = tracks.find(track=>track.supported)
      if (first) audio.value = String(first.index)
      message(first ? 'Choose one available language. Stereo AAC audio will be prepared on this device; video is copied unchanged.' :
        'No supported AAC audio track found. Try a compatible MP4 directly.')
    } catch (e) {
      if (request === epoch) {
        clearChoices()
        message(failure(e, controller))
      }
    } finally { finish(request) }
  }
  audio.onchange = update
  prepare.onclick = async () => {
    const file = source, room = options.room()
    const track = tracks.find(t=>t.supported && String(t.index)===audio.value)
    if (!file || !room || !track || !options.canPrepare() || working) return
    const { controller, request } = begin()
    message('Starting local stereo preparation…')
    let prepared: File | undefined
    try {
      const module = await load()
      prepared = await module.prepareCompatibility(file, track.index, controller.signal, value => {
        if (request===epoch) message(value)
      })
      if (request !== epoch || controller.signal.aborted || room !== options.room() || !options.canPrepare()) return
      const previous = remembered()
      if (!await options.select(prepared)) return
      if (request !== epoch || controller.signal.aborted || room !== options.room()) return
      remember({ name: prepared.name, room, expires: Date.now() + DAY })
      if (previous && previous.name !== prepared.name) void module.removePreparedMovie(previous.name)
      prepared = undefined // now owned by the active room
      clearChoices()
      message('Stereo copy prepared. Use the existing private cloud upload button if needed. Original movie untouched.')
    } catch (e) {
      if (request===epoch) message(failure(e, controller))
    } finally {
      if (prepared) void library?.removePreparedMovie(prepared.name)
      finish(request)
    }
  }
  cancel.onclick = () => { working?.abort(); message('Cancelling preparation…') }
  resume.onclick = async () => {
    const marker = remembered()
    if (!marker || marker.room !== options.room() || !options.canResume() || working) return
    const { controller, request } = begin()
    try {
      const file = await (await load()).resumePreparedMovie(marker.name)
      if (request !== epoch || controller.signal.aborted || marker.room !== options.room() || !options.canResume()) return
      if (await options.select(file)) {
        remember({ ...marker, expires: Date.now() + DAY })
        message('Temporary stereo movie restored. Resume private cloud upload if necessary.')
      }
    } catch (e) {
      if (request===epoch) {
        remember()
        message(failure(e,controller))
      }
    } finally { finish(request) }
  }
  function reset() {
    epoch++
    working?.abort()
    working = undefined
    clearChoices()
    message('')
    update()
  }
  function discard() {
    const marker = remembered()
    if (marker && marker.room === options.room()) {
      remember()
      void load().then(m=>m.removePreparedMovie(marker.name)).catch(()=>{})
    }
    reset()
  }
  update()
  return { update, reset, discard }
}

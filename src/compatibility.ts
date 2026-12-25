// Optional local audio-compatibility preparation. No network upload here.
// The existing player/upload receives only a File backed by OPFS on completion.
import { ALL_FORMATS, BlobSource, Input, Conversion, Output, Mp4OutputFormat, AppendOnlyStreamTarget, canEncodeAudio } from 'mediabunny'

const MAX_BYTES = 4 * 1024 ** 3 // match the existing private-cloud limit
const SAFETY_SPACE = 128 * 1024 ** 2
const MAX_WRITE = 16 * 1024 ** 2
const CACHE = 4 * 1024 ** 2
const DAY = 24 * 60 * 60 * 1000
const DIRECTORY = 'moontogether-stereo-compat-v1'
const validName = /^mtc-(\d{13})-[0-9a-f-]{36}\.mp4$/

export interface CompatibilityAudio {
  index: number
  label: string
  codec: string
  channels: number
  supported: boolean
}

function validateFile(file: File) {
  if (!/\.(mkv|mp4)$/i.test(file.name) || !file.size || file.size > MAX_BYTES)
    throw Error('Stereo compatibility accepts MKV or MP4 up to 4 GiB.')
}

function checkAbort(signal: AbortSignal) {
  if (signal.aborted) throw new DOMException('Preparation cancelled.', 'AbortError')
}

function createInput(file: File) {
  return new Input({
    formats: ALL_FORMATS,
    source: new BlobSource(file, { maxCacheSize: CACHE }),
  })
}

async function getDirectory() {
  if (!navigator.storage?.getDirectory)
    throw Error('Local disk preparation is unavailable in this browser. Use a compatible MP4 or a browser with private file storage.')
  return (await navigator.storage.getDirectory()).getDirectoryHandle(DIRECTORY, { create: true })
}

async function cleanupOld(dir: FileSystemDirectoryHandle) {
  // Clean only our own stale temporary files; never touch the original movie
  // or other application files. Recent files can be resumed from their tab.
  const entries = dir as FileSystemDirectoryHandle & { keys?: () => AsyncIterableIterator<string> }
  if (!entries.keys) return
  for await (const name of entries.keys()) {
    const m = validName.exec(name)
    if (m && Date.now() - Number(m[1]) > DAY) await dir.removeEntry(name).catch(() => {})
  }
}

export async function removePreparedMovie(name: string) {
  if (!validName.test(name)) return
  try { await (await getDirectory()).removeEntry(name) } catch {}
}

export async function resumePreparedMovie(name: string): Promise<File> {
  if (!validName.test(name)) throw Error('Invalid temporary copy.')
  const f = await (await (await getDirectory()).getFileHandle(name)).getFile()
  if (!f.size || f.size > MAX_BYTES) throw Error('The temporary copy is unavailable. Prepare again.')
  return f
}

export async function inspectCompatibility(file: File, signal: AbortSignal): Promise<CompatibilityAudio[]> {
  validateFile(file)
  checkAbort(signal)
  const dir = await getDirectory()
  await cleanupOld(dir)
  const input = createInput(file)
  const onAbort = () => input.dispose()
  signal.addEventListener('abort', onAbort, { once: true })
  try {
    checkAbort(signal)
    const videos = await input.getVideoTracks()
    if (videos.length !== 1)
      throw Error('Stereo compatibility needs exactly one video track; the original file is unchanged.')
    const codec = await videos[0].getCodec()
    if (codec !== 'avc')
      throw Error('This video uses ' + (codec || 'an unknown codec') + '. Only H.264 can be copied by this compatibility mode; video will not be re-encoded.')
    const result = await Promise.all((await input.getAudioTracks()).map(async (track, index) => {
      const language = await track.getLanguageCode()
      const channels = await track.getNumberOfChannels()
      const codec = await track.getCodec()
      const languageLabel = language === 'eng' ? 'English' : language === 'hin' ? 'Hindi' : language
      const name = await track.getName()
      const languageName = languageLabel === 'und' ? 'Audio ' + (index + 1) : languageLabel
      const label = name ? name + (languageLabel === 'und' ? '' : ' (' + languageName + ')') : languageName
      return { index, label, codec: codec || 'unknown', channels,
        supported: codec === 'aac' && await track.canDecode() }
    }))
    checkAbort(signal)
    if (!result.length) throw Error('No audio tracks found.')
    return result
  } finally {
    signal.removeEventListener('abort', onAbort)
    input.dispose()
  }
}

export async function prepareCompatibility(
  file: File, audioIndex: number, signal: AbortSignal,
  report: (message: string) => void,
): Promise<File> {
  validateFile(file)
  checkAbort(signal)
  const dir = await getDirectory()
  await cleanupOld(dir)
  const estimate = await navigator.storage.estimate()
  if (!Number.isFinite(estimate.quota) || !Number.isFinite(estimate.usage))
    throw Error('Cannot verify enough temporary local disk space. Try a compatible MP4 directly.')
  const free = estimate.quota! - estimate.usage!
  if (free < file.size + SAFETY_SPACE)
    throw Error('Not enough temporary browser disk space. Free at least ' + Math.ceil((file.size + SAFETY_SPACE) / 1024 ** 2) + ' MiB for preparation.')
  const limit = Math.min(MAX_BYTES, free - SAFETY_SPACE)
  const name = 'mtc-' + Date.now() + '-' + crypto.randomUUID() + '.mp4'
  const handle = await dir.getFileHandle(name, { create: true })
  let disk: FileSystemWritableFileStream | undefined
  let closed = false
  let succeeded = false
  const input = createInput(file)
  let videoConversion: Conversion | undefined, audioConversion: Conversion | undefined
  let output: Output | undefined
  function cancelConversions() {
    return Promise.allSettled([videoConversion?.cancel(), audioConversion?.cancel()])
  }
  const onAbort = () => { void cancelConversions() }
  signal.addEventListener('abort', onAbort, { once: true })
  try {
    checkAbort(signal)
    report('Checking tracks and local disk…')
    const videos = await input.getVideoTracks()
    const audios = await input.getAudioTracks()
    const video = videos[0], audio = audios[audioIndex]
    if (videos.length !== 1 || await video.getCodec() !== 'avc')
      throw Error('Only one H.264 video track can be copied. No video transcoding will be attempted.')
    if (!audio || await audio.getCodec() !== 'aac' || !(await audio.canDecode()))
      throw Error('The selected audio codec cannot be decoded by this mode. AAC is required; the original file is unchanged.')
    checkAbort(signal)
    if (!(await canEncodeAudio('aac', { numberOfChannels: 2, sampleRate: 48000, bitrate: 192000 }))) {
      // A pinned, locally bundled fallback, never a browser-side CDN download.
      // Isolate the only WebAssembly permission to the self-hosted worker's
      // response CSP. The main page retains its existing script policy.
      Reflect.set(globalThis, Symbol.for('@mediabunny/aac-encoder:workerUrl'),
        new URL('./compat-aac-worker.js', location.href).href)
      const { registerAacEncoder } = await import('@mediabunny/aac-encoder')
      registerAacEncoder()
      if (!(await canEncodeAudio('aac', { numberOfChannels: 2, sampleRate: 48000, bitrate: 192000 })))
        throw Error('Stereo AAC encoding is unavailable on this device.')
    }
    checkAbort(signal)
    disk = await handle.createWritable()
    let written = 0
    const writer = disk
    const close = async () => { if (!closed) { closed = true; await writer.close() } }
    output = new Output({
      format: new Mp4OutputFormat({ fastStart: 'fragmented', minimumFragmentDuration: 1 }),
      target: new AppendOnlyStreamTarget(new WritableStream<Uint8Array>({
        async write(bytes) {
          checkAbort(signal)
          if (bytes.byteLength > MAX_WRITE)
            throw Error('A video fragment exceeded the safe preparation size. Try a compatible MP4 directly.')
          if (written + bytes.byteLength > limit)
            throw Error('Prepared movie exceeds the free 4 GiB/private disk limit.')
          // OPFS writes are bounded, append-only, and backpressured. No
          // BufferTarget or whole-file ArrayBuffer is used.
          for (let at=0; at<bytes.length; at+=1024**2) {
            checkAbort(signal)
            await writer.write(new Uint8Array(bytes.subarray(at, at+1024**2)))
          }
          written += bytes.byteLength
          report('Preparing stereo copy… ' + Math.floor(written / 1024**2) + ' MiB written')
        },
        close,
        async abort() { if (!closed) { closed=true; await writer.abort() } },
      })),
    })
    // Two synchronized composable conversions. Force COPY for video (a video
    // requiring any transcode is discarded and rejected). Only the selected
    // AAC audio is decoded/downmixed/re-encoded to stereo. Both start at the
    // same timeline boundary; no resizing or video bitrate changes.
    videoConversion = await Conversion.init({
      input, output, composable: true, audio: { discard: true },
      video: { codec: 'avc' }, trim: { start: 0 }, copy: { mode: 'forced' },
      showWarnings: false,
    })
    audioConversion = await Conversion.init({
      input, output, composable: true, video: { discard: true },
      audio: (track) => track.number === audio.number ? {
        codec: 'aac', numberOfChannels: 2, sampleRate: 48000,
        bitrate: 192000, forceTranscode: true,
      } : { discard: true },
      trim: { start: 0 }, showWarnings: false,
    })
    if (videoConversion.utilizedTracks.length !== 1 ||
        videoConversion.utilizedTracks[0].type !== 'video')
      throw Error('This H.264 video cannot be copied without transcoding. Preparation stopped.')
    if (audioConversion.utilizedTracks.length !== 1 ||
        audioConversion.utilizedTracks[0].type !== 'audio')
      throw Error('The selected audio track cannot be converted to stereo AAC.')
    checkAbort(signal)
    await output.start()
    // Keep the video/audio conversion within one second of each other instead
    // of queuing the whole video while audio encoder catches up.
    for (let until=1; ; until++) {
      checkAbort(signal)
      await Promise.all([videoConversion.execute({ until }), audioConversion.execute({ until })])
      if (videoConversion.state === 'done' && audioConversion.state === 'done') break
      if (until > 24 * 60 * 60) throw Error('Preparation exceeds the 24-hour safety limit.')
    }
    checkAbort(signal)
    await output.finalize()
    await close()
    checkAbort(signal)
    const prepared = await handle.getFile()
    if (!prepared.size || prepared.size !== written || prepared.size > MAX_BYTES)
      throw Error('Temporary movie validation failed.')
    succeeded = true
    return prepared
  } finally {
    signal.removeEventListener('abort', onAbort)
    if (!succeeded) {
      await cancelConversions()
      if (output) await output.cancel().catch(() => {})
      if (disk && !closed) await disk.abort().catch(() => {})
      await dir.removeEntry(name).catch(() => {})
    }
    input.dispose()
  }
}

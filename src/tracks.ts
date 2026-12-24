interface AudioOption {
  enabled: boolean
  label: string
  language: string
}
export function bindTracks(
  movie: HTMLVideoElement,
  notice: (text: string) => void,
) {
  const audio = document.querySelector<HTMLSelectElement>('#audioTrack')!
  const captions = document.querySelector<HTMLSelectElement>('#captions')!
  const sidecar = document.querySelector<HTMLInputElement>('#sidecar')!
  const tracks = () =>
    Array.from(
      (movie as HTMLVideoElement & { audioTracks?: ArrayLike<AudioOption> })
        .audioTracks ?? [],
    )
  function update() {
    const all = tracks()
    audio.parentElement!.hidden = all.length < 2
    audio.replaceChildren(
      ...all.map(
        (t, i) =>
          new Option(
            t.label || t.language || 'Audio ' + (i + 1),
            String(i),
            false,
            t.enabled,
          ),
      ),
    )
    captions.replaceChildren(
      new Option('Off', '-1'),
      ...Array.from(
        movie.textTracks,
        (t, i) =>
          new Option(
            t.label || t.language || 'Track ' + (i + 1),
            String(i),
            false,
            t.mode === 'showing',
          ),
      ),
    )
  }
  movie.addEventListener('loadedmetadata', update)
  movie.textTracks.onaddtrack = movie.textTracks.onremovetrack = update
  audio.onchange = () =>
    tracks().forEach((t, i) => (t.enabled = i === +audio.value))
  captions.onchange = () =>
    Array.from(movie.textTracks).forEach(
      (t, i) => (t.mode = i === +captions.value ? 'showing' : 'disabled'),
    )
  let url = ''
  sidecar.onchange = async () => {
    const file = sidecar.files?.[0]
    if (
      !file ||
      file.size > 2000000 ||
      !(await file.slice(0, 12).text()).startsWith('WEBVTT')
    )
      return notice('Choose a WebVTT file under 2 MB.')
    movie.querySelector('track')?.remove()
    URL.revokeObjectURL(url)
    const track = document.createElement('track')
    track.label = 'Local subtitles'
    track.kind = 'subtitles'
    track.src = url = URL.createObjectURL(file.slice(0, file.size, 'text/vtt'))
    track.onerror = () => notice('Cannot load subtitles.')
    movie.append(track)
    Array.from(movie.textTracks).forEach(
      (t) => (t.mode = t === track.track ? 'showing' : 'disabled'),
    )
    update()
  }
  window.addEventListener('pagehide', () => URL.revokeObjectURL(url))
}

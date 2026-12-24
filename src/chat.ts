import { acceptImage } from './images'
import { el, input, notice } from './main'
export function chat(
  send: (data: Record<string, unknown>) => boolean,
  peer: () => string,
) {
  const list = el('messages'),
    field = input('message'),
    panel = el('chat')
  let reply = '',
    typing = 0,
    pending = '',
    last = 0
  const unseen = new Set<string>()
  function receipt() {
    if (!panel.hidden && !document.hidden) {
      for (const id of unseen) send({ type: 'read', id })
      unseen.clear()
    }
  }
  document.addEventListener('visibilitychange', receipt)
  el('closeChat').onclick = () => {
    panel.hidden = true
    el('chatToggle').focus()
  }
  el('chatToggle').onclick = () => {
    panel.hidden = !panel.hidden
    receipt()
  }
  field.oninput = () => {
    if (Date.now() - last > 1000) {
      send({ type: 'typing' })
      last = Date.now()
    }
  }
  function float(text: string) {
    if (el('effects').childElementCount >= 10) return
    const item = document.createElement('span')
    item.textContent = text
    el('effects').append(item)
    setTimeout(() => item.remove(), 2600)
  }
  document.querySelectorAll<HTMLButtonElement>('[data-emoji]').forEach(
    (b) =>
      (b.onclick = () => {
        const text = b.dataset.emoji!
        float(text)
        send({ type: 'emoji', text })
      }),
  )
  function add(id: string, text: string, own: boolean, image = '') {
    const row = document.createElement('p'),
      label = document.createElement('small')
    row.id = 'msg-' + id
    label.textContent = own ? 'You' : peer()
    row.append(label, document.createElement('br'), text)
    if (image) {
      const img = new Image()
      img.loading = 'lazy'
      img.decoding = 'async'
      img.src = image
      img.alt = 'Shared image'
      img.style.maxWidth = '100%'
      row.append(img)
    }
    const respond = document.createElement('button'),
      heart = document.createElement('button')
    respond.textContent = '↩'
    respond.ariaLabel = 'Reply'
    respond.onclick = () => {
      reply = '↪ ' + (text || 'Image').slice(-50) + '\n'
      field.placeholder = reply
      field.focus()
    }
    heart.textContent = '♡'
    heart.ariaLabel = 'Love message'
    heart.onclick = () => {
      if (send({ type: 'love', id })) heart.textContent = '♥'
    }
    row.append(respond, heart)
    list.append(row)
    const images = list.querySelectorAll('img')
    if (images.length > 8) images[0].closest('p')?.remove()
    if (list.childElementCount > 80) list.firstElementChild?.remove()
    list.scrollTop = list.scrollHeight
    if (!own) {
      unseen.add(id)
      if (unseen.size > 80) unseen.delete([...unseen][0])
      receipt()
    }
  }
  el('compose').onsubmit = (e) => {
    e.preventDefault()
    const text = reply + field.value.trim().slice(0, 1500),
      id = crypto.randomUUID()
    if (!text.trim()) return
    if (!send({ type: 'message', text, id }))
      return notice('Wait for connection.')
    add(id, text, true)
    field.value = ''
    field.placeholder = 'Message'
    reply = ''
  }
  input('image').onchange = () => {
    const f = input('image').files?.[0]
    if (!f) return
    if (f.size > 300000 || !/^image\/(gif|jpeg|webp|png)$/.test(f.type))
      return notice('Choose an image or GIF under 300 KB.')
    const r = new FileReader()
    r.onload = () => {
      const image = String(r.result),
        id = crypto.randomUUID()
      if (!acceptImage(image))
        return notice('Choose a valid image up to 4 megapixels.')
      for (let i = 0; i < image.length; i += 16000)
        if (
          !send({
            type: 'part',
            text: image.slice(i, i + 16000),
            first: i === 0,
          })
        )
          return notice('Connection busy. Try again.')
      if (send({ type: 'image', id })) add(id, '', true, image)
    }
    r.readAsDataURL(f)
    input('image').value = ''
  }
  let received = 0,
    windowStart = 0
  return {
    receive(m: { id: string; type: string; text: string; first: boolean }) {
      if (performance.now() - windowStart > 1000) {
        received = 0
        windowStart = performance.now()
      }
      if (++received > 60) return
      const { type, id, text } = m
      if (type === 'typing') {
        el('typing').textContent = 'Typing…'
        clearTimeout(typing)
        typing = window.setTimeout(() => (el('typing').textContent = ''), 2200)
        return
      }
      if (type === 'emoji' && typeof text === 'string' && text.length <= 12) {
        float(text)
        return
      }
      if (type === 'part' && typeof text === 'string') {
        if (m.first) pending = ''
        pending = pending.length + text.length <= 401000 ? pending + text : ''
        return
      }
      if (typeof id !== 'string' || !/^[-a-f0-9]{36}$/.test(id)) return
      const row = document.getElementById('msg-' + id)
      if (type === 'message' && !row && typeof text === 'string')
        add(id, text.slice(0, 1600), false)
      if (type === 'image' && !row) {
        if (acceptImage(pending)) add(id, '', false, pending)
        pending = ''
      }
      if (type === 'love' && row) row.lastElementChild!.textContent = '♥'
      if (
        type === 'read' &&
        row &&
        row.firstElementChild?.textContent === 'You'
      )
        row.firstElementChild.textContent = 'You · Read'
    },
  }
}

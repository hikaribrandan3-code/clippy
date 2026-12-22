// Visitors get the sample on this page. A device that knows your Mac gets the real Clippy.
// The address is saved on the device by scanning the code from `npm run online`,
// or set MAC below if your Mac has a permanent address.
const MAC = ''

const secureOrigin = value => { try { const url = new URL(value); return url.protocol === 'https:' ? url.origin : '' } catch { return '' } }
const useMac = () => {
  const mac = secureOrigin(MAC || localStorage.getItem('clippy-mac'))
  if (!mac) return
  for (const button of document.querySelectorAll('.try')) {
    button.textContent = 'Open Clippy'
    button.onclick = () => location.assign(mac)
  }
}
const scanned = () => {
  const link = new URLSearchParams(location.hash.slice(1))
  const mac = secureOrigin(link.get('mac'))
  if (!mac) return
  history.replaceState(null, '', location.pathname)
  if (!confirm(`Use ${new URL(mac).host} as your Clippy? Only continue if you just scanned this from your own Mac.`)) return
  localStorage.setItem('clippy-mac', mac)
  location.assign(`${mac}/#pair=${encodeURIComponent(link.get('pair') || '')}`)
}
useMac()
scanned()
addEventListener('hashchange', scanned)

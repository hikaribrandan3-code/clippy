// Visitors get the sample on this page. A device that knows your Mac gets the real Clippy.
// Set MAC to your Mac's permanent address. Without one, a device uses the address it saved
// by scanning the code from `npm run online`. The pairing code never goes in this file.
const MAC = 'https://daiskes-macbook-air-2.tail6ec921.ts.net'
const PATIENCE = 8000

const connect = document.querySelector('#connect')
const secureOrigin = value => { try { const url = new URL(value); return url.protocol === 'https:' ? url.origin : '' } catch { return '' } }
let turn = 0
let again

// Another site cannot read Clippy's answers, but it can show its icon. An icon that loads means Clippy itself
// answered: a sleeping Mac, or an address with nothing behind it, has none.
const reach = mac => new Promise((yes, no) => {
  const icon = new Image()
  const late = setTimeout(() => { icon.onload = icon.onerror = null; icon.src = ''; no() }, PATIENCE)
  icon.onload = () => { clearTimeout(late); yes() }
  icon.onerror = () => { clearTimeout(late); no() }
  icon.src = `${mac}/icon.svg?${Date.now()}`
})
// Checked here first, because once the browser leaves for a Mac that is off, only its own error page is left.
const openClippy = async (mac, pair = '') => {
  const mine = ++turn
  again = () => openClippy(mac, pair)
  connect.className = ''
  if (!connect.open) connect.showModal()
  connect.getBoundingClientRect()
  connect.className = 'going'
  try { await reach(mac) } catch { if (mine === turn) connect.className = 'away'; return }
  if (mine !== turn) return
  connect.className = 'going ready'
  location.assign(`${mac}/#open${pair && `&pair=${encodeURIComponent(pair)}`}`)
}
connect.querySelector('.primary').onclick = () => again()
connect.querySelector('.leave').onclick = () => connect.close()
connect.onclose = () => { turn++ }
// Coming back with a swipe shows this page as it was left.
addEventListener('pageshow', event => { if (event.persisted) connect.close() })

const useMac = () => {
  const mac = secureOrigin(MAC || localStorage.getItem('clippy-mac'))
  if (!mac) return
  for (const button of document.querySelectorAll('.try')) {
    button.textContent = 'Open Clippy'
    button.onclick = () => openClippy(mac)
  }
}
const scanned = () => {
  const link = new URLSearchParams(location.hash.slice(1))
  const mac = secureOrigin(link.get('mac'))
  if (!mac) return
  history.replaceState(null, '', location.pathname)
  if (!confirm(`Use ${new URL(mac).host} as your Clippy? Only continue if you just scanned this from your own Mac.`)) return
  localStorage.setItem('clippy-mac', mac)
  useMac()
  openClippy(mac, link.get('pair') || '')
}
useMac()
scanned()
addEventListener('hashchange', scanned)

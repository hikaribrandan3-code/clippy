const $ = selector => document.querySelector(selector)
const all = selector => [...document.querySelectorAll(selector)]
const reduced = matchMedia('(prefers-reduced-motion: reduce)')
const desktop = matchMedia('(min-width:1024px) and (min-height:760px)')
const dialog = $('dialog')
const phone = $('.phone .screen')
const steps = all('[data-screen]')
const preview = $('.preview video')
const media = $('.media video')
const voice = $('#voice')
const trim = $('#trim')
const caption = $('#caption')
const sample = 'flower.mp4'
let upload, active, mode, phase, timer, remaining, deadline, paused
let cut = 'revision'

gsap.registerPlugin(ScrollTrigger)
if (!reduced.matches && performance.getEntriesByType('navigation')[0]?.type !== 'back_forward') {
  all('.brand g').forEach((blade,index) => {
    gsap.to(blade,{rotation:index ? 31 : -31,duration:.16,yoyo:true,repeat:1})
  })
  gsap.from('h1 span',{y:10,opacity:.4,duration:.42})
  gsap.from('.phone',{y:'+=22',scale:.98,opacity:.25,duration:.65,ease:'power3.out'})
  gsap.from('footer h2',{scrollTrigger:{trigger:'footer',start:'top 92%',once:true},y:18,opacity:0,duration:.5})
}
function showStep(step) {
  steps.forEach(item => item.setAttribute('aria-pressed',String(item===step)))
  phone.className='screen '+(step?.dataset.screen || '')
  if(!reduced.matches) gsap.fromTo(phone,{opacity:.67},{opacity:1,duration:.22,overwrite:true})
}
steps.forEach(step => {
  step.onclick=()=>{
    if(desktop.matches) return showStep(step)
    const wasOpen = step.nextElementSibling?.classList.contains('detail')
    $('.detail')?.remove()
    steps.forEach(item=>item.setAttribute('aria-expanded','false'))
    if(wasOpen) return
    step.setAttribute('aria-expanded','true')
    const detail=document.createElement('div')
    detail.className='detail'
    detail.innerHTML='<span class="screen '+step.dataset.screen+'"></span>'
    step.after(detail)
    if(!reduced.matches) gsap.from(detail,{height:0,duration:.32,ease:'power2.out'})
  }
})
gsap.matchMedia().add(desktop.media,()=>{
  $('.detail')?.remove()
  steps.forEach((step,index)=>{
    step.removeAttribute('aria-expanded')
    ScrollTrigger.create({trigger:step,start:'top 62%',onEnter:()=>showStep(step),onLeaveBack:()=>showStep(steps[index-1])})
  })
  return ()=>{phone.className='screen';steps.forEach(step=>step.removeAttribute('aria-pressed'))}
})
function dock(){
  $('.dock').inert = $('.actions').getBoundingClientRect().bottom>0 || dialog.open
}
window.addEventListener('scroll',dock,{passive:true})
window.addEventListener('resize',dock)
dock()
new IntersectionObserver(([entry])=>{
  if(entry.isIntersecting) preview.preload='auto'
  else if(active===preview) stop()
}).observe(preview)

const pauseStart=1.27, pauseEnd=2.10, narrationEnd=3.64
const phrases=['I wanted a better camera.','I shot this on my phone.']
function showCaption(video,version,time){
  const label=video.nextElementSibling
  label.textContent=version==='raw' ? '' : phrases[time>=pauseEnd?1:0]
  label.style.fontSize=version==='first'?'clamp(17px,2vw,28px)':'15px'
}
function stop(){
  cancelAnimationFrame(frame)
  clearTimeout(timer)
  active?.pause()
  active=null
  voice.pause()
  $('.play').textContent='▶'
  $('#playTrial').textContent='Play preview'
}
function playClip(video,version,start=0){
  stop()
  active=video
  video.currentTime=start
  video.muted=true
  voice.currentTime=start
  showCaption(video,version,start)
  if(video===preview) $('.play').textContent='Ⅱ'
  video.play().catch(()=>{if(active===video) stop()})
  voice.play().catch(()=>{})
  track()
}
function sync(){
  if(!active || paused || (mode==='trial' && active===media)) return
  const version=active===preview ? cut : phase
  const time=voice.paused ? active.currentTime : voice.currentTime
  if(version!=='raw' && time>=pauseStart && time<pauseEnd){
    active.currentTime=pauseEnd
    voice.currentTime=pauseEnd
  }
  showCaption(active,version,time)
  if(time>=narrationEnd){
    if(active===preview) stop()
    else if(phase==='raw') editing()
    else if(phase==='first') revision()
    else finished()
  }
}
function updatePlayback(){
  sync()
  if(active && !paused) frame=requestAnimationFrame(updatePlayback)
}
let frame
function track(){
  cancelAnimationFrame(frame)
  frame=requestAnimationFrame(updatePlayback)
}
function comparePlay(){
  if(active===preview) return stop()
  paused=false
  voice.muted=false
  playClip(preview,cut,cut==='first'?pauseEnd:0)
}
$('.preview').onclick=comparePlay
all('[data-cut]').forEach(button=>button.onclick=()=>{
  cut=button.dataset.cut
  all('[data-cut]').forEach(item=>item.setAttribute('aria-pressed',String(item===button)))
  $('.preview').setAttribute('aria-label','Play '+button.textContent+' sample')
  const time=active===preview ? preview.currentTime : 0
  playClip(preview,cut,cut==='first' ? Math.max(time,pauseEnd) : 0)
})
showCaption(preview,cut,0)

function schedule(next,delay){
  remaining=next
  deadline=performance.now()+delay
  timer=setTimeout(next,delay)
}
function editing(){
  stop()
  phase='edit'
  $('#status').textContent='“Cut the pauses and add captions.”'
  schedule(()=>{
    $('.wave').classList.add('cut')
    $('#status').textContent='Removing the pause…'
    schedule(()=>{
      phase='first'
      $('#status').textContent='First cut · Captions added'
      playClip(media,phase,pauseEnd)
    },1200)
  },1600)
}
function revision(){
  stop()
  phase='request'
  $('#status').textContent='“Keep the intro. Make the captions smaller.”'
  schedule(result,2400)
}
function result(){
  paused=false
  $('#pause').textContent='Pause'
  $('.wave').classList.add('cut')
  phase='revision'
  $('#status').textContent='Revised · Intro restored, pause removed'
  playClip(media,phase)
}
function finished(){
  stop()
  phase='end'
  $('#status').textContent='Your cut is ready.'
  $('#pause').textContent='Replay'
  $('#skip').textContent='Try Clippy'
}
function runDemo(){
  phase='raw'
  paused=false
  $('#status').textContent='Original · Listen for the pause'
  $('#pause').textContent='Pause'
  $('#skip').textContent='See result'
  $('.wave').classList.remove('cut')
  playClip(media,phase)
}
for(let i=0;i<76;i++){
  const bar=document.createElement('i')
  const gap=i>=26 && i<45
  if(gap) bar.className='gap'
  bar.style.height=(gap?4:10+34*Math.abs(Math.sin(i*7)*Math.cos(i*.24)))+'px'
  $('.wave').append(bar)
}
function openSheet(type){
  stop()
  mode=type
  paused=false
  if(!dialog.open) dialog.showModal()
  dock()
  $('#demo').hidden=mode!=='demo'
  $('#trial').hidden=mode!=='trial'
  $('#title').textContent=mode==='demo'?'Clippy demo':'Try Clippy'
  media.src=sample
  media.preload='auto'
  media.muted=true
  voice.muted=false
  $('#mute').textContent='Mute'
  if(mode==='demo') return runDemo()
  caption.value='Start with what you have.'
  $('.media .subtitle').textContent=caption.value
  trim.value=0
  $('output').textContent='0.0s'
}
all('.try').forEach(button=>button.onclick=()=>openSheet('trial'))
all('.watch,.phone').forEach(button=>button.onclick=()=>openSheet('demo'))
$('#skip').onclick=()=>phase==='end'?openSheet('trial'):result()
$('#pause').onclick=()=>{
  if(phase==='end') return runDemo()
  paused=!paused
  $('#pause').textContent=paused?'Resume':'Pause'
  if(paused){
    if(active){media.pause();voice.pause()}
    else {clearTimeout(timer);deadline=Math.max(0,deadline-performance.now())}
  }else if(active){media.play();voice.play();track()}
  else schedule(remaining,deadline)
}
$('#mute').onclick=()=>{
  voice.muted=!voice.muted
  $('#mute').textContent=voice.muted?'Unmute':'Mute'
}
$('.close').onclick=()=>dialog.close()
dialog.onclose=()=>{
  stop()
  paused=false
  if(upload) URL.revokeObjectURL(upload)
  upload=null
  $('.file input').value=''
  mode=''
  dock()
}
$('.file input').onchange=event=>{
  const file=event.target.files[0]
  if(!file) return
  stop()
  if(upload) URL.revokeObjectURL(upload)
  upload=URL.createObjectURL(file)
  media.src=upload
  media.muted=false
  trim.value=0
  $('output').textContent='0.0s'
}
media.onloadedmetadata=()=>{
  trim.max=Math.max(0,media.duration-.1)
  if(mode==='trial') $('#hint').textContent=upload?'Local preview · '+$('.file input').files[0].name:'Try a caption and trim the start, or choose your own video.'
}
media.onerror=()=>{$('#hint').textContent='Couldn’t play this clip. Choose another video.'}
caption.oninput=()=>$('.media .subtitle').textContent=caption.value
trim.oninput=()=>{
  media.currentTime=Number(trim.value)
  $('output').textContent=Number(trim.value).toFixed(1)+'s'
}
$('#playTrial').onclick=()=>{
  if(!media.paused) return stop()
  active=media
  media.currentTime=Number(trim.value)
  media.play().catch(stop)
  $('#playTrial').textContent='Stop preview'
}
media.onended=()=>{if(mode==='trial')stop()}
document.addEventListener('visibilitychange',()=>{
  if(!document.hidden)return
  if(mode==='demo'&&!paused&&phase!=='end') $('#pause').click()
  else if(active) stop()
})

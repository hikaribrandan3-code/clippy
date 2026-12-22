// Runs before first paint. The intro is only a layer over a finished app: it never delays loading or takes taps.
// Arriving from the Open Clippy button, the snip has already played there: hold its last picture until the chat is ready, then fade.
if (/[#&]open\b/.test(location.hash)) document.documentElement.classList.add('arriving');
else if (!sessionStorage.getItem('clippy-opened') && !matchMedia('(prefers-reduced-motion: reduce)').matches) document.documentElement.classList.add('opening');
sessionStorage.setItem('clippy-opened', '1');

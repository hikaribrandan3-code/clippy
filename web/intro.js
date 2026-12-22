// Runs before first paint. The intro is only a layer over a finished app: it never delays loading or takes taps.
if (!sessionStorage.getItem('clippy-opened') && !matchMedia('(prefers-reduced-motion: reduce)').matches) document.documentElement.classList.add('opening');
sessionStorage.setItem('clippy-opened', '1');

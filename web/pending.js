// A message on its way, written down so a reload, a crash or another edit cannot lose it. The words, the style and what
// each upload is called on the Mac are kept. The files themselves cannot be, so an unfinished one is asked for again.
const slot = (project) => `clippy-pending-${project || 'new'}`;
export const pack = (s) => ({ key: s.key, text: s.text, mode: s.mode, project: s.project || null, ...(s.style !== undefined ? { style: s.style } : {}), ...(s.task ? { task: s.task } : {}),
  items: s.items.map((a) => ({ key: a.key, name: a.name, kind: a.kind, role: a.role, duration: a.duration || 0, size: a.file?.size ?? a.size ?? 0, ...(a.upload ? { upload: { id: a.upload.id, chunk: a.upload.chunk } } : {}), ...(a.mediaId ? { mediaId: a.mediaId } : {}) })) });

export function remember(s, box = localStorage) { try { box.setItem(slot(s.project), JSON.stringify(pack(s))); if (s.project && read(null, box)?.key === s.key) box.removeItem(slot(null)); } catch { /* a full or private store: sending still works, it just cannot survive a reload */ } }
export function read(project, box = localStorage) { try { const s = JSON.parse(box.getItem(slot(project))); return s && typeof s.text === 'string' && s.key && Array.isArray(s.items) ? { ...s, error: null } : null; } catch { return null; } }
export function forget(s, box = localStorage) { for (const p of [s.project, null]) if (read(p, box)?.key === s.key) box.removeItem(slot(p)); }

/** Items that can only finish once their file is chosen again. */
export const lost = (s) => s.items.filter((a) => !a.mediaId && !a.file);
/** Which chosen file is which missing item: the same size first, then the name, then the only one it could be. */
export function match(files, items) {
  const left = [...items]; const pairs = []; const rest = [];
  const take = (f, test) => { const i = left.findIndex(test); if (i < 0) return false; pairs.push([f, left.splice(i, 1)[0]]); return true; };
  for (const f of files) if (!take(f, (a) => a.size === f.size && a.name === f.name) && !take(f, (a) => a.size === f.size)) rest.push(f);
  const again = rest.filter((f) => !take(f, (a) => a.name === f.name)); if (again.length === 1 && left.length === 1) take(again[0], () => true);
  return pairs;
}
export function ask(items) { const one = items.length === 1; return `${one ? `“${items[0].name}”` : `${items.length} files`} had not finished uploading when Clippy closed. Your request is safe. Choose ${one ? 'it' : 'them'} again to carry on.`; }

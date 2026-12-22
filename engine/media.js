// Source media: probing, import, and the one normalized working copy every render reads.
import fs from 'node:fs';
import path from 'node:path';
import { ClippyError, ffmpeg, findBin, newId, now, round3, run } from './util.js';
import * as store from './store.js';

const HDR = new Set(['arib-std-b67', 'smpte2084']); // HLG (iPhone default) and PQ. Approach from video-use, MIT.
const MAX_SHORT_SIDE = 1080;
const even = (n) => Math.max(2, Math.round(n / 2) * 2);

export async function probe(file) {
  let info;
  try {
    const { stdout } = await run(findBin('ffprobe', 'CLIPPY_FFPROBE'), ['-v', 'error', '-show_format', '-show_streams', '-of', 'json', file]);
    info = JSON.parse(stdout);
  } catch (e) {
    if (e.code === 'missing_tool') throw e;
    throw new ClippyError('unreadable', 'That file could not be read as a photo or video.', e.detail);
  }
  const v = (info.streams || []).find((s) => s.codec_type === 'video' && !s.disposition?.attached_pic);
  const a = (info.streams || []).find((s) => s.codec_type === 'audio' && s.codec_name && s.codec_name !== 'unknown');
  const duration = Number(info.format?.duration) || Number(v?.duration) || 0;
  if (!v && a && duration > 0) return { kind: 'audio', duration: round3(duration), hasAudio: true };
  if (!v) throw new ClippyError('no_video', 'That file has no picture or sound in it.');
  const still = /image2|_pipe|webp|png|jpeg/.test(info.format?.format_name || '') || duration < 0.1;
  const rotation = Number(v.side_data_list?.find((s) => s.rotation !== undefined)?.rotation || 0);
  let [w, h] = [v.width, v.height];
  if (Math.abs(rotation) % 180 === 90) [w, h] = [h, w];
  const [n, d] = String(v.avg_frame_rate || '30/1').split('/').map(Number);
  const rate = d ? n / d : 30;
  const tags = { ...info.format?.tags }; const recordedAt = new Date(tags['com.apple.quicktime.creationdate'] || tags.creation_time || NaN);
  const scale = Math.min(1, MAX_SHORT_SIDE / Math.min(w, h));
  return {
    kind: still ? 'photo' : 'video', duration: still ? 0 : round3(duration),
    width: even(w * scale), height: even(h * scale), sourceWidth: w, sourceHeight: h,
    // 60 fps phone footage is edited at 30; whole rates keep a frame an exact number of audio samples.
    fps: rate > 23 && rate < 24.5 ? 24 : rate >= 24.5 && rate < 26 ? 25 : 30,
    rotation: ((Math.round(rotation) % 360) + 360) % 360, hdr: HDR.has(v.color_transfer), tenBit: /10/.test(v.pix_fmt || ''), hasAudio: !still && !!a,
    ...(!still && Number.isFinite(+recordedAt) ? { recordedAt: recordedAt.toISOString() } : {}),
  };
}

export async function importFile(projectId, source, { name = path.basename(source), move = false, role = 'footage' } = {}) {
  const id = newId('m');
  let ext = (path.extname(name).toLowerCase().match(/^\.[a-z0-9]{1,5}$/) || [''])[0];
  let target = store.dir(projectId, 'media', `${id}${ext}`);
  if (move) fs.renameSync(source, target); else fs.copyFileSync(source, target, fs.constants.COPYFILE_FICLONE);
  try {
    if (ext === '.heic' || ext === '.heif') {
      const jpg = store.dir(projectId, 'media', `${id}.jpg`);
      await run('/usr/bin/sips', ['-s', 'format', 'jpeg', target, '--out', jpg]);
      target = jpg; // the untouched HEIC stays beside it
    }
    const info = await probe(target);
    const item = { id, name, role, file: path.basename(target), size: fs.statSync(target).size, addedAt: now(), ...info };
    if (info.kind !== 'audio') await thumbnail(target, store.dir(projectId, 'media', `${id}.thumb.jpg`), info);
    store.update(projectId, (p) => {
      // Every video in a project shares the first one's frame rate, so clips can be joined frame for frame.
      if (item.kind !== 'audio') item.fps = p.media.find((x) => x.kind === 'video')?.fps ?? item.fps;
      p.media.push(item);
    });
    return item;
  } catch (e) {
    for (const f of fs.readdirSync(store.dir(projectId, 'media'))) if (f.startsWith(id)) fs.rmSync(store.dir(projectId, 'media', f));
    throw e;
  }
}

const color = (hdr) => (hdr ? ':out_primaries=bt709:out_transfer=bt709' : '') + ':out_color_matrix=bt709:out_range=tv';

export async function thumbnail(file, out, { duration = 0, hdr = false } = {}) {
  await ffmpeg([...(duration > 1 ? ['-ss', String(Math.min(1, duration / 3))] : []), '-i', file, '-frames:v', '1',
    '-vf', `scale=480:-2${hdr ? color(true) : ''},format=yuvj420p`, '-update', '1', out]);
}

export const workVideo = (pid, m) => store.dir(pid, 'work', `${m.id}.mp4`);
export const workAudio = (pid, m) => store.dir(pid, 'work', `${m.id}.wav`);

/** One constant-rate, upright, standard-colour copy plus 48 kHz audio, both starting at 0. Originals are never changed. */
export async function prepare(pid, m, onProgress) {
  if (m.kind === 'photo') return;
  const src = store.dir(pid, 'media', m.file);
  if (!fs.existsSync(src)) throw new ClippyError('source_missing', `The original file for ${m.name} is missing from the project folder.`);
  const [video, audio] = [workVideo(pid, m), workAudio(pid, m)];
  if (!fs.existsSync(audio)) {
    const tmp = `${audio}.part.wav`;
    const input = m.hasAudio ? ['-i', src, '-map', '0:a:0', '-af', 'aresample=48000:async=1:first_pts=0,apad'] : ['-f', 'lavfi', '-i', 'anullsrc=r=48000:cl=stereo'];
    await ffmpeg([...input, '-t', String(m.duration), '-ac', '2', '-ar', '48000', '-c:a', 'pcm_s16le', '-bitexact', tmp]);
    fs.renameSync(tmp, audio);
  }
  if (m.kind === 'video' && !fs.existsSync(video)) {
    const tmp = `${video}.part.mp4`;
    const encode = ['-c:v', 'h264_videotoolbox', '-b:v', '20M', '-g', String(m.fps), '-bf', '0', '-video_track_timescale', String(m.fps * 512), tmp];
    const watch = { duration: m.duration, onProgress };
    try {
      // The Mac's media engine scales and converts HDR about four times faster than the processor can.
      const side = m.rotation % 180 === 90;
      const turn = { 0: '', 90: 'transpose=cclock,', 180: 'hflip,vflip,', 270: 'transpose=clock,' }[m.rotation];
      if (turn === undefined) throw new Error('unusual rotation');
      await ffmpeg(['-hwaccel', 'videotoolbox', '-hwaccel_output_format', 'videotoolbox_vld', '-display_rotation:v:0', '0', '-i', src, '-map', '0:v:0', '-an',
        '-vf', `scale_vt=w=${side ? m.height : m.width}:h=${side ? m.width : m.height}:color_matrix=bt709:color_primaries=bt709:color_transfer=bt709,hwdownload,format=${m.tenBit ? 'p010le' : 'nv12'},${turn}fps=${m.fps}:start_time=0,setsar=1,format=yuv420p,setparams=colorspace=bt709:color_primaries=bt709:color_trc=bt709`, ...encode], watch);
    } catch {
      await ffmpeg(['-i', src, '-map', '0:v:0', '-an', '-vf', `fps=${m.fps}:start_time=0,scale=${m.width}:${m.height}${color(m.hdr)},setsar=1,format=yuv420p,setparams=colorspace=bt709:color_primaries=bt709:color_trc=bt709`, ...encode], watch);
    }
    fs.renameSync(tmp, video);
  }
}

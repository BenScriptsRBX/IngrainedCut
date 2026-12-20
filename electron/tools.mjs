// The IngrainedCut tool registry. Shared by the in-app Claude chat (Agent SDK in-process MCP server)
// and the standalone stdio MCP server (mcp/server.mjs) used by external Claude Code sessions.
// `where` says who executes the tool: the renderer (owns the timeline state) or the main process.
import { z } from 'zod';
import { docTools, DOC_INSTRUCTIONS } from './docToolDefs.mjs';

const n = () => z.number();
const track = () => z.string().describe('Track name such as "V1", "V2", "A1", or a track id');
const time = (what = 'Timeline time') => z.number().describe(`${what} in seconds`);

const transform = z
  .object({
    x: n().describe('Horizontal offset from frame center, in sequence pixels'),
    y: n().describe('Vertical offset from frame center, in sequence pixels (positive = down)'),
    scale: n().describe('Scale percent, 100 = fit to frame'),
    rotation: n().describe('Degrees clockwise'),
    opacity: n().describe('0-100'),
  })
  .partial();

const effects = z
  .object({
    brightness: n().describe('-100..100, 0 = none'),
    contrast: n().describe('-100..100, 0 = none'),
    saturation: n().describe('0..300 percent, 100 = none, 0 = black & white'),
    hue: n().describe('Hue rotation in degrees'),
    temperature: n().describe('-100 (cool/blue) .. 100 (warm/orange)'),
    tint: n().describe('-100 (green) .. 100 (magenta)'),
    blur: n().describe('Gaussian blur radius in pixels'),
    grayscale: n().describe('0-100'),
    sepia: n().describe('0-100'),
    invert: n().describe('0-100'),
    vignette: n().describe('0-100'),
  })
  .partial();

const LOOK_IDS = ['look-teal-orange', 'look-warm-film', 'look-cool-night', 'look-bleach-bypass', 'look-vintage-fade', 'look-mono-contrast', 'look-vivid'];
const wheel = z
  .object({ x: n().describe('-1..1 push toward red(+x)…cyan(-x)'), y: n().describe('-1..1 push toward green/yellow(+y)…blue/magenta(-y)'), luma: n().describe('-100..100 brightness of this range') })
  .partial();
const curve = z.array(z.tuple([n(), n()])).describe('Control points [input, output] in 0..1, e.g. [[0,0],[0.25,0.2],[0.75,0.8],[1,1]] for an S-curve');
const colorGrade = z
  .object({
    enabled: z.boolean(),
    exposure: n().describe('Stops, -5..5 (0.5 = half a stop brighter)'),
    highlights: n().describe('-100..100'),
    shadows: n().describe('-100..100 (positive lifts detail out of the shadows)'),
    whites: n().describe('-100..100'),
    blacks: n().describe('-100..100'),
    vibrance: n().describe('-100..100, boosts muted colours more than saturated ones'),
    wheels: z.object({ shadows: wheel, midtones: wheel, highlights: wheel }).partial().describe('Lift / gamma / gain colour wheels'),
    curves: z.object({ master: curve, r: curve, g: curve, b: curve }).partial(),
  })
  .partial()
  .describe('Colour grade (GPU). Merged into the existing grade; white balance is effects.temperature / effects.tint, contrast and saturation are in effects too.');

const textStyle = z
  .object({
    content: z.string().describe('Text; use \\n for new lines'),
    font: z.string().describe('CSS font family, e.g. "Inter", "Arial", "Georgia", "Impact"'),
    size: n().describe('Font size in sequence pixels'),
    color: z.string().describe('CSS color'),
    bold: z.boolean(),
    italic: z.boolean(),
    align: z.enum(['left', 'center', 'right']),
    stroke_color: z.string(),
    stroke_width: n(),
    background_color: z.string(),
    background_opacity: n().describe('0-100'),
    shadow: z.boolean(),
  })
  .partial();

const TRANSITIONS = ['cross-dissolve', 'dip-to-black', 'dip-to-white', 'wipe-left', 'wipe-right', 'slide-left', 'slide-right', 'push-left', 'zoom-in', 'blur-dissolve'];

const clipProperties = z
  .object({
    name: z.string(),
    enabled: z.boolean(),
    speed: n().describe('Playback speed multiplier, 1 = normal, 2 = double speed, 0.5 = slow motion. Changes clip duration.'),
    speed_ripple: z
      .boolean()
      .describe('With speed: true (default) shifts every later clip on the track(s) by the change in length, even across gaps. false keeps later clips in place: slowing down only fills empty space up to the next clip (the end of the source is cut off), speeding up leaves a gap. Use false for speed ramps built from several pieces.'),
    volume_db: n().describe('Clip gain in dB, 0 = unchanged, -60 = silent'),
    pan: n().describe('-100 (left) .. 100 (right)'),
    fade_in: n().describe('Fade-in seconds (opacity for visuals, volume for audio)'),
    fade_out: n().describe('Fade-out seconds'),
    source_in: n().describe('Slip: source media time (s) shown at the clip start'),
    transform,
    effects,
    crop: z.object({ left: n(), right: n(), top: n(), bottom: n() }).partial().describe('Crop percents 0-100'),
    blend_mode: z.enum(['normal', 'multiply', 'screen', 'overlay', 'darken', 'lighten', 'add', 'difference']),
    text: textStyle,
    color: z.string().describe('Fill color for color mattes'),
    label: z.string().describe('Timeline label color (CSS color)'),
    chroma_key: z.object({ enabled: z.boolean(), color: z.string(), tolerance: n(), softness: n() }).partial(),
    color_grade: colorGrade,
    look: z.enum(['none', ...LOOK_IDS]).describe('Creative look (3D LUT): none, ' + LOOK_IDS.join(', ')),
    look_intensity: n().describe('0..100, default 100'),
  })
  .partial();

const DOC_TOOLS = docTools({ z, n, track, time, TRANSITIONS });

export const TOOL_DEFS = [
  {
    name: 'get_project_state',
    where: 'renderer',
    description:
      'Return the full current editor state: sequence settings, media bin, tracks, every clip with timing/properties, markers, playhead, selection. The user may edit manually between your messages, so call this whenever you need exact, fresh values.',
    shape: { detail: z.enum(['summary', 'full']).optional().describe('summary = compact text; full = JSON with all clip properties (default full)') },
  },
  {
    name: 'import_media',
    where: 'renderer',
    description: 'Import media files (video, audio, images) from disk into the project bin. Returns the new media ids.',
    shape: { paths: z.array(z.string()).describe('Absolute file paths') },
  },
  {
    name: 'add_clip',
    where: 'renderer',
    description:
      'Place a media item from the bin onto the timeline. Video with audio also places a linked audio clip on the matching audio track. Overwrites whatever is underneath unless mode="insert" (which ripples later clips right).',
    shape: {
      media_id: z.string().optional().describe('Bin media id (or pass path)'),
      path: z.string().optional().describe('A file to place: imported into the bin first if it is not there (place_clip)'),
      volume_db: z.number().optional().describe('Gain of the placed audio in dB'),
      credit: z.string().optional().describe('Source / music credit, listed by export_credits'),
      start: time('Timeline position').optional().describe('Timeline start in seconds; default = end of the target track'),
      track: track().optional().describe('Video track for visuals (default V1), audio track for audio-only media (default A1), or "auto" for the lowest video track that is free over the clip\'s time range'),
      audio_track: track().optional().describe('Audio track for the linked audio (default: same number as the video track)'),
      source_in: z.number().optional().describe('Source in point (s), default 0'),
      source_out: z.number().optional().describe('Source out point (s), default end of media'),
      duration: z.number().optional().describe('Duration on timeline (s); for images default 5s'),
      include_audio: z.boolean().optional().describe('Place linked audio (default true)'),
      include_video: z.boolean().optional().describe('Place video (default true)'),
      mode: z.enum(['overwrite', 'insert']).optional(),
    },
  },
  {
    name: 'add_text',
    where: 'renderer',
    description: 'Add a text / title clip on a video track (default: the top-most empty-at-that-time video track, creating one if needed).',
    shape: {
      text: z.string(),
      start: time(),
      duration: z.number().describe('Seconds'),
      track: track().optional(),
      style: textStyle.optional(),
      transform: transform.optional(),
      fade_in: z.number().optional(),
      fade_out: z.number().optional(),
    },
  },
  {
    name: 'add_color_matte',
    where: 'renderer',
    description: 'Add a solid color clip (backgrounds, flashes, letterbox bars combined with crop/transform).',
    shape: { color: z.string(), start: time(), duration: z.number(), track: track().optional() },
  },
  {
    name: 'add_adjustment_layer',
    where: 'renderer',
    description: 'Add an adjustment layer: its effects apply to everything on the tracks below it for its duration (great for global color grading).',
    shape: { start: time(), duration: z.number(), track: track().optional(), effects: effects.optional() },
  },
  {
    name: 'move_clip',
    where: 'renderer',
    description: 'Move a clip to a new start time and/or track. Linked clips move with it. Overwrites clips at the destination.',
    shape: {
      clip_id: z.string(),
      start: time('New timeline start').optional(),
      track: track().optional(),
      move_linked: z.boolean().optional().describe('default true'),
    },
  },
  {
    name: 'trim_clip',
    where: 'renderer',
    description:
      'Trim a clip by setting its new timeline start and/or end (content stays anchored, like dragging the clip edges). Linked clips are trimmed too. ripple=true shifts later clips on the affected tracks to keep them adjacent.',
    shape: {
      clip_id: z.string(),
      new_start: time('New in edge').optional(),
      new_end: time('New out edge').optional(),
      ripple: z.boolean().optional(),
    },
  },
  {
    name: 'sync_clips',
    where: 'renderer',
    description:
      'Synchronize clips with a reference clip: by audio (matches the sound, e.g. camera audio with an external mic or several cameras; needs audio on both), or by clip start / end. Linked clips move together. The reference stays put: reference_clip_id, else the selected group on the lowest track that starts first. link=true links all synced clips into one group.',
    shape: {
      clip_ids: z.array(z.string()).describe('At least two clips (or linked groups)'),
      method: z.enum(['audio', 'start', 'end']).optional().describe('default audio'),
      reference_clip_id: z.string().optional(),
      link: z.boolean().optional(),
    },
  },
  {
    name: 'remove_silence',
    where: 'renderer',
    description:
      'Cut out silent stretches: finds where the audio is quieter than threshold_db for at least min_duration and ripple-deletes those ranges on every track (picture and sound stay in sync). Uses the waveform data, so it is fast. clip_ids limits which audio is listened to (default: all audio on the timeline). Returns the removed timeline ranges.',
    shape: {
      threshold_db: n().optional().describe('default -40'),
      min_duration: n().optional().describe('Seconds, default 0.6'),
      padding: n().optional().describe('Seconds kept around speech, default 0.12'),
      clip_ids: z.array(z.string()).optional(),
      dry_run: z.boolean().optional().describe('Only report the ranges'),
    },
  },
  {
    name: 'auto_color',
    where: 'renderer',
    description: 'Automatic basic correction of a clip from the frame under the playhead (or its middle): sets exposure, whites, blacks and white balance.',
    shape: { clip_id: z.string() },
  },
  {
    name: 'split_clip',
    where: 'renderer',
    description: 'Razor cut at a timeline time. With clip_id splits that clip (and its linked partners); with track splits that track; with neither splits every unlocked track.',
    shape: { time: time(), clip_id: z.string().optional(), track: track().optional() },
  },
  {
    name: 'delete_clips',
    where: 'renderer',
    description: 'Delete clips. ripple=true closes the resulting gaps by shifting later clips left on those tracks.',
    shape: { clip_ids: z.array(z.string()), ripple: z.boolean().optional(), include_linked: z.boolean().optional().describe('default true') },
  },
  {
    name: 'ripple_delete_range',
    where: 'renderer',
    description:
      'Cut a time range out of the sequence: removes everything between start and end on the given tracks (default all unlocked tracks) and pulls later material left. Ideal for removing silences, mistakes, or tightening.',
    shape: { start: time(), end: time(), tracks: z.array(track()).optional() },
  },
  {
    name: 'ripple_delete_ranges',
    where: 'renderer',
    description: 'Same as ripple_delete_range for many ranges at once (given in ORIGINAL timeline times; handled back-to-front so the times stay valid). One undo step.',
    shape: { ranges: z.array(z.object({ start: z.number(), end: z.number() })), tracks: z.array(track()).optional() },
  },
  {
    name: 'close_gaps',
    where: 'renderer',
    description: 'Remove empty space between clips on the given tracks (default all) by shifting clips left.',
    shape: { tracks: z.array(track()).optional() },
  },
  {
    name: 'set_clip_properties',
    where: 'renderer',
    description:
      'Change properties of one or more clips: name, speed, volume, pan, fades, slip, transform (position/scale/rotation/opacity), basic color effects, a full color grade (exposure, highlights/shadows/whites/blacks, vibrance, colour wheels, RGB curves), a creative look, crop, blend mode, text content/style, matte color, chroma key. Only the given fields change. Check colour work with capture_frame.',
    shape: { clip_ids: z.array(z.string()), properties: clipProperties },
  },
  {
    name: 'add_transition',
    where: 'renderer',
    description:
      'Add a transition at a clip edge. edge="in" transitions from the previous adjacent clip on the same track (or from nothing); "out" transitions to nothing (e.g. fade to black at the end). Types: ' + TRANSITIONS.join(', '),
    shape: {
      clip_ids: z.array(z.string()).optional(),
      from_clip_id: z.string().optional().describe('With to_clip_id: the transition at the cut from this clip into the next one on its track'),
      to_clip_id: z.string().optional(),
      edge: z.enum(['in', 'out', 'both']).optional().describe('default in'),
      type: z.string().optional().describe('default cross-dissolve. Also: cut (removes it), dissolve, dip_to_black (fade through black)'),
      duration: z.number().optional().describe('Seconds, default 1'),
    },
  },
  {
    name: 'remove_transition',
    where: 'renderer',
    description: 'Remove transitions from clip edges.',
    shape: { clip_ids: z.array(z.string()), edge: z.enum(['in', 'out', 'both']).optional() },
  },
  {
    name: 'set_keyframes',
    where: 'renderer',
    description:
      'Animate a clip property with keyframes (linear/eased interpolation). Times are TIMELINE seconds. Properties: x, y, scale, rotation, opacity, volume (dB). Pass an empty list to remove animation.',
    shape: {
      clip_id: z.string(),
      property: z.enum(['x', 'y', 'scale', 'rotation', 'opacity', 'volume']),
      keyframes: z.array(z.object({ time: z.number(), value: z.number(), ease: z.enum(['linear', 'ease', 'hold']).optional() })),
    },
  },
  {
    name: 'manage_tracks',
    where: 'renderer',
    description: 'Add or remove tracks, or set track flags (mute, solo, lock, hide, volume).',
    shape: {
      action: z.enum(['add', 'remove', 'set']),
      kind: z.enum(['video', 'audio']).optional().describe('For add'),
      track: track().optional().describe('For remove / set'),
      muted: z.boolean().optional(),
      solo: z.boolean().optional(),
      locked: z.boolean().optional(),
      hidden: z.boolean().optional(),
      volume_db: z.number().optional(),
    },
  },
  {
    name: 'markers',
    where: 'renderer',
    description:
      'Add or remove timeline markers (add_marker). kind "chapter" markers become YouTube chapters (export_chapters); "hold" marks a long hold the edit means to have, so qa_report does not flag it; name a marker "Hook" / "Climax" (or use those kinds) for the qa_report structure checks.',
    shape: {
      action: z.enum(['add', 'remove', 'clear']),
      time: z.number().optional(),
      name: z.string().optional().describe('Label'),
      kind: z.enum(['chapter', 'hold', 'note', 'hook', 'climax', 'beat']).optional().describe('default note'),
      duration: z.number().optional().describe('Seconds the marker spans (e.g. a hold)'),
      color: z.string().optional(),
      note: z.string().optional(),
      marker_id: z.string().optional(),
    },
  },
  {
    name: 'set_playhead',
    where: 'renderer',
    description: 'Move the playhead (the user sees the program monitor jump there). Optionally set the sequence in/out points used for export ranges.',
    shape: { time: z.number().optional(), in_point: z.number().nullable().optional(), out_point: z.number().nullable().optional() },
  },
  {
    name: 'select_clips',
    where: 'renderer',
    description: 'Select/highlight clips in the timeline so the user can see what you are referring to.',
    shape: { clip_ids: z.array(z.string()) },
  },
  {
    name: 'set_sequence_settings',
    where: 'renderer',
    description: 'Change sequence resolution, frame rate, background color or name (e.g. 1080x1920 for vertical/shorts).',
    shape: { width: z.number().optional(), height: z.number().optional(), fps: z.number().optional(), background: z.string().optional(), name: z.string().optional() },
  },
  {
    name: 'capture_frame',
    where: 'renderer',
    description: 'Render the program output (the composited timeline) at a time and return it as an image so you can SEE the edit. Use it to verify visual changes.',
    shape: { time: z.number().optional().describe('Default: playhead'), width: z.number().optional().describe('Image width px, default 960') },
  },
  {
    name: 'capture_contact_sheet',
    where: 'renderer',
    description: 'Render a grid of evenly spaced frames of the program output (or of a single source media item) as one image, with timestamps. Lets you skim footage/the edit visually.',
    shape: {
      start: z.number().optional(),
      end: z.number().optional(),
      count: z.number().optional().describe('Number of frames, default 12, max 30'),
      every_s: z.number().optional().describe('One frame every N seconds between start and end instead of count (up to 60 frames)'),
      times: z.array(z.number()).optional().describe('Exactly these times (up to 60)'),
      cols: z.number().optional().describe('Columns (default by count)'),
      width: z.number().optional().describe('Width of each frame in px, default 300'),
      save_path: z.string().optional().describe('Also save the sheet as a PNG here'),
      media_id: z.string().optional().describe('Skim a bin media item instead of the sequence (times are then source times)'),
    },
  },
  {
    name: 'screenshot_editor',
    where: 'main',
    description: 'Screenshot the whole IngrainedCut window (timeline, monitors, panels) exactly as the user sees it.',
    shape: {},
  },
  {
    name: 'detect_silence',
    where: 'main',
    description:
      'Find silent parts. With media_id or clip_id: in that media (ranges in source time and, for clips, timeline time, ready for ripple_delete_ranges). With sequence: true (or neither id): in the program mix as it will be exported (detect_silences), optionally over start/end, in timeline time, each with the chapter card / raw clip / hold it falls under.',
    shape: {
      sequence: z.boolean().optional().describe('true: the program mix of the whole sequence (or start/end), timeline times'),
      media_id: z.string().optional(),
      clip_id: z.string().optional(),
      threshold_db: z.number().optional().describe('Noise floor, default -35 (-45 for the timeline mix)'),
      min_duration: z.number().optional().describe('Minimum silence length (s), default 0.5 (0.4 for the timeline mix)'),
      start: z.number().optional().describe('Timeline mix: from (s)'),
      end: z.number().optional().describe('Timeline mix: to (s)'),
    },
  },
  {
    name: 'detect_scenes',
    where: 'main',
    description:
      'Detect shot changes / scene cuts in a video media item or clip (cut times in source, and timeline for clips). With sequence: true: in the program output over start/end — the edit points of the picture on screen plus the cuts inside its footage, in timeline time, with every shot length, the average and median shot length and the longest holds.',
    shape: {
      sequence: z.boolean().optional().describe('true: the program output of the sequence (or start/end), timeline times, shot lengths and holds'),
      media_id: z.string().optional(),
      clip_id: z.string().optional(),
      threshold: z.number().optional().describe('0-1, default 0.3'),
      start: z.number().optional().describe('sequence: from (s)'),
      end: z.number().optional().describe('sequence: to (s)'),
      hold_s: z.number().optional().describe('sequence: shots longer than this are listed as holds, default 20'),
    },
  },
  {
    name: 'transcribe',
    where: 'main',
    description:
      'Speech-to-text with timestamps (Whisper via ffmpeg) for a media item, a clip, or a whole track (track "Narration" transcribes every clip on it in timeline time and adds words per minute, the pauses, and with script_path the differences from the script). Use it for cutting by what is said, finding quotes, captions, and checking narration against 03_script.md.',
    shape: {
      media_id: z.string().optional(),
      clip_id: z.string().optional(),
      track: track().optional().describe('Transcribe every clip on this track, in timeline time'),
      script_path: z.string().optional().describe('With track: compare with this script (Markdown) and list missing / extra words'),
      words: z.boolean().optional().describe('With track: also list every word with its (approximate) time'),
      pause_s: z.number().optional().describe('With track: pauses at least this long are listed, default 0.6'),
      language: z.string().optional().describe('e.g. "en", default auto'),
    },
  },
  {
    name: 'analyze_loudness',
    where: 'main',
    description:
      'Measure loudness (EBU R128): with media_id that file (FFmpeg); with sequence: true (or without media_id) the timeline mix rendered as it will be exported, optionally over start/end: integrated LUFS, true peak, loudness range (LRA), and short-term LUFS for every second.',
    shape: {
      sequence: z.boolean().optional().describe('true: render and measure the timeline mix (start/end), even when media_id is given'),
      media_id: z.string().optional(),
      start: z.number().optional(),
      end: z.number().optional(),
      per_second: z.boolean().optional().describe('Timeline: include short-term LUFS per second (default true)'),
    },
  },
  {
    name: 'listen_to_audio',
    where: 'main',
    description:
      'Hear the audio: an OpenAI model that understands sound listens to a stretch and answers your question about it — delivery and tone of voice, mispronunciations, music and its mood, sound effects, noise, clicks, whether the music buries the voice. By default the timeline mix (over start/end); with media_id or clip_id that source audio. Use it whenever the answer depends on how something sounds; for words use transcribe, for levels analyze_loudness, for gaps detect_silence (free and exact). It needs an OpenAI API key in Settings, sends that audio to OpenAI and costs the user about a cent per minute of audio, so listen to the part that matters, not the whole video by default. Times in the answer are approximate and count from the start of the stretch. Up to 15 minutes per call, in mono.',
    shape: {
      question: z.string().describe('What to listen for, specifically, e.g. "Is the narrator audible over the music? Where not?"'),
      sequence: z.boolean().optional().describe('true (or no media_id / clip_id): the timeline mix before export loudness normalisation'),
      media_id: z.string().optional().describe('Listen to this bin item (its source audio)'),
      clip_id: z.string().optional().describe('Listen to the part of the source this clip uses'),
      start: z.number().optional().describe('From (s): timeline time for the mix, source time with media_id / clip_id'),
      end: z.number().optional().describe('To (s), same clock as start'),
    },
  },
  {
    name: 'download_media',
    where: 'main',
    description:
      'Download a video (or just its audio) from a link with yt-dlp, on the user’s computer, and import it into the bin: YouTube, Twitch clips and VODs, X/Twitter, TikTok, Reddit, Instagram, Vimeo and most other video sites. Use it when the user gives a link to edit. start/end download only part of a long video (source seconds). Returns the new media id; set place to also put it on the timeline. Only download what the user asked for; they are responsible for having the right to use it.',
    shape: {
      url: z.string().describe('The video page link, e.g. https://www.youtube.com/watch?v=…'),
      start: z.number().optional().describe('Download from this point of the video (seconds); default the beginning'),
      end: z.number().optional().describe('Download up to this point (seconds); default the end'),
      max_height: z.number().optional().describe('Highest video resolution to fetch, e.g. 720, 1080 (default), 2160'),
      audio_only: z.boolean().optional().describe('Only the audio (m4a)'),
      name: z.string().optional().describe('Name for the media in the bin (default: the video title)'),
      place: z.boolean().optional().describe('Also place it on the timeline (default false)'),
      timeline_start: z.number().optional().describe('With place: timeline start in seconds (default playhead)'),
      track: track().optional().describe('With place: video track, or "auto" (default) for the lowest free one'),
    },
  },
  {
    name: 'add_captions',
    where: 'renderer',
    description: 'Create caption text clips from timed segments (e.g. from transcribe) on a dedicated top video track. Times are TIMELINE seconds.',
    shape: {
      segments: z.array(z.object({ start: z.number(), end: z.number(), text: z.string() })),
      style: textStyle.optional(),
      y: z.number().optional().describe('Vertical offset from center, default 35% of height (lower third)'),
    },
  },
  {
    name: 'render_composition',
    where: 'main',
    description:
      'Render a HyperFrames composition project (a folder with index.html, built with the hyperframes skills) and put the result in the editor. format "webm" renders with transparency for overlays (titles, lower thirds, captions over footage); "mp4" for full-frame pieces. By default the render is imported and placed on the timeline at `start` (default: playhead) on a free video track. To revise a composition already in the edit, pass replace_media_id: every clip using that media updates in place.',
    shape: {
      project_dir: z.string().describe('Composition folder (absolute, or relative to your working directory, e.g. "compositions/intro-title")'),
      format: z.enum(['mp4', 'webm', 'mov']).optional().describe('Default mp4; webm/mov carry alpha'),
      quality: z.enum(['draft', 'looks', 'delivery']).optional().describe('Default looks'),
      name: z.string().optional().describe('Name for the media in the bin'),
      place: z.boolean().optional().describe('Place on the timeline (default true unless replace_media_id)'),
      start: z.number().optional().describe('Timeline start in seconds (default playhead)'),
      track: track().optional().describe('Video track, or "auto" (default) for the lowest free track over that time'),
      include_audio: z.boolean().optional().describe('Place the composition audio too (default true)'),
      replace_media_id: z.string().optional().describe('Re-render: swap this media item to the new render, updating its clips in place'),
    },
  },
  {
    name: 'relink_media',
    where: 'renderer',
    description: 'Point a media item at a different file (e.g. a re-rendered version or a moved/missing file). All clips using it update.',
    shape: { media_id: z.string(), path: z.string().describe('Absolute file path') },
  },
  {
    name: 'undo',
    where: 'renderer',
    description: 'Undo the last edit(s), exactly like Ctrl+Z.',
    shape: { steps: z.number().optional() },
  },
  {
    name: 'redo',
    where: 'renderer',
    description: 'Redo edits.',
    shape: { steps: z.number().optional() },
  },
  {
    name: 'batch',
    where: 'renderer',
    description:
      'Run several editing tools in order as ONE undo step, e.g. [{"tool":"split_clip","args":{...}}, ...]. Use for multi-step edits. Results of each step are returned.',
    shape: { operations: z.array(z.object({ tool: z.string(), args: z.record(z.string(), z.any()) })) },
  },
  {
    name: 'export_video',
    where: 'renderer',
    description:
      'Render the sequence to a file (render). Shows progress to the user and returns when finished, with the measured loudness of the exported mix. The mix is normalised when the sequence has a loudness target (normalize) or target_lufs is given. Presets: final_1080p, final_4k, proxy_720p, short_9x16 (a vertical sequence; build one with make_short). Sizes up to 8K, frame rates up to 240.',
    shape: {
      path: z.string().optional().describe('Absolute output path (with a preset, default: exports/<project> (<preset>).mp4 next to the project)'),
      preset: z.enum(['final_1080p', 'final_4k', 'proxy_720p', 'short_9x16']).optional(),
      loudness_target: z.number().optional().describe('Normalise the final mix to this integrated loudness in LUFS, e.g. -14 (two passes: measure, then gain and true-peak limit)'),
      target_lufs: z.number().optional().describe('Same as loudness_target'),
      true_peak: z.number().optional().describe('With loudness_target: true-peak ceiling in dBTP, e.g. -1 (default -1)'),
      normalize: z.boolean().optional().describe('false: skip the sequence loudness target for this export'),
      format: z.enum(['mp4-h264', 'mp4-h265', 'mp4-av1', 'webm-vp9', 'mov-prores', 'mov-dnxhr', 'gif', 'mp3', 'm4a-aac', 'wav', 'flac']).optional(),
      quality: z.number().optional().describe('CRF-like, lower = better, default 18 (ignored with bitrate_mbps)'),
      bitrate_mbps: z.number().optional().describe('Target video bitrate in Mbps instead of quality'),
      range: z.enum(['all', 'in-out']).optional(),
      scale: z.number().optional().describe('Resolution multiplier, e.g. 0.5, or 4 for a 1080p sequence to 8K'),
      height: z.number().optional().describe('Output height in px (e.g. 2160 for 4K, 4320 for 8K); the width follows the sequence shape. Overrides scale'),
      fps: z.number().optional().describe('Output frame rate, e.g. 60, 120, 29.97 (default: the sequence frame rate)'),
      encoder: z.enum(['auto', 'cpu']).optional().describe('auto: GPU when available; cpu: software x264/x265/AV1'),
      prores_profile: z.number().optional().describe('ProRes: 0 Proxy, 1 LT, 2 422, 3 422 HQ (default), 4 4444'),
      dnxhr_profile: z.enum(['dnxhr_lb', 'dnxhr_sq', 'dnxhr_hq', 'dnxhr_hqx', 'dnxhr_444']).optional(),
      audio_kbps: z.number().optional().describe('Audio bitrate for AAC/MP3/Opus'),
      sample_rate: z.number().optional().describe('44100, 48000 (default) or 96000'),
      bit_depth: z.union([z.literal(16), z.literal(24)]).optional().describe('WAV/FLAC/ProRes/DNxHR audio bit depth'),
    },
  },
  {
    name: 'save_project',
    where: 'renderer',
    description: 'Save the project (.icut). Without a path saves to the current file (or asks the user).',
    shape: { path: z.string().optional() },
  },
  {
    name: 'list_skills',
    where: 'main',
    description: 'The skills that ship with IngrainedCut (workflows to load before a kind of job, e.g. fraggedin-documentary-editor for documentaries): name and description of each.',
    shape: {},
  },
  {
    name: 'get_skill',
    where: 'main',
    description: 'The full SKILL.md of a bundled skill. Read it and follow it as your instructions for that kind of job.',
    shape: { name: z.string().describe('Skill name from list_skills, e.g. "fraggedin-documentary-editor"') },
  },
  ...DOC_TOOLS,
];

// tools that change the project take dry_run: they then only report what they would do
const WRITES = new Set([
  'add_clip', 'add_text', 'add_captions', 'add_color_matte', 'add_adjustment_layer', 'move_clip', 'trim_clip', 'split_clip', 'delete_clips', 'ripple_delete_range',
  'ripple_delete_ranges', 'close_gaps', 'set_clip_properties', 'add_transition', 'remove_transition', 'set_keyframes', 'manage_tracks', 'markers', 'set_sequence_settings',
  'batch', 'import_edl', 'import_cues', 'project_template', 'set_motion', 'j_cut', 'l_cut', 'add_text_card', 'add_panel', 'duck', 'breath', 'mute_music_under', 'fade',
  'snap_to_beat', 'ambience_fill', 'normalize', 'restore', 'duck_audio', 'jl_cut', 'link_clips', 'unlink_clips', 'add_card',
]);
for (const d of TOOL_DEFS) if (WRITES.has(d.name) && !d.shape.dry_run) d.shape.dry_run = z.boolean().optional().describe('Only report what would change; change nothing');

export const TOOL_NAMES = TOOL_DEFS.map((t) => t.name);

export const SERVER_INSTRUCTIONS = `IngrainedCut is a non-linear video editor (Premiere Pro style) running on the user's computer. These tools read and edit its open project live; the user watches the timeline and program monitor update as you work.
Conventions: all times are seconds (floats); tracks are named V1, V2… (V1 is the bottom video layer, higher numbers draw on top) and A1, A2…; clip ids look like "c12", media ids like "m3". A video clip and its audio are "linked" (same link id) and move/trim/split together.
Workflow: read state (get_project_state), make edits (prefer batch / ripple_delete_ranges for many changes), then verify visually with capture_frame or capture_contact_sheet. Every tool call is one undo step for the user.
Sound: you can't hear the project yourself. When something depends on how it sounds (delivery, music, mix balance, noise), use listen_to_audio instead of guessing, and say what it heard.
Common jobs: cut out dead air with remove_silence (dry_run first to see the ranges); line up multicam / external-mic recordings with sync_clips (method "audio"); split at shot changes with detect_scenes + split_clip; grade with set_clip_properties → color_grade (exposure, highlights/shadows/whites/blacks, vibrance, wheels, curves), effects.temperature/tint/contrast/saturation and look (built-in LUTs), or auto_color as a starting point — grade one clip, then apply the same properties to matching clips, and check with capture_frame.
${DOC_INSTRUCTIONS}
Skills: for documentaries and gaming video essays, load the fraggedin-documentary-editor skill first (get_skill, or your own Skill tool if it is installed) and follow it.`;

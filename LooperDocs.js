class LooperDocs {
  static getMeta() {
    return {
      kicker: 'Luno Living Documentation • Scriptable Video Engine',
      title: '🔁 Looper — Studio, Script Engine & LunoExtension Integration',
      subtitle: 'Single-source-of-truth video looper powering the standalone Looper Studio app, other Luno apps via Library lazy-load, and on-page video looping inside LunoExtension.'
    };
  }

  static manifest() {
    return [
      {
        section: 'overview',
        partLabel: 'Section 1 • Architecture',
        title: 'One Engine, Three Modes (Studio App, Embeddable Library, Chrome Extension)',
        blocks: [
          { id: 'p_arch', type: 'p' },
          { id: 'sidebar_files', type: 'sidebar', kicker: 'Module Map', title: 'Looper/js/* → LunoExtension/vendor/looper/*' }
        ]
      },
      {
        section: 'scripting',
        partLabel: 'Section 2 • Named Loops, Sequencing & HTML Cues',
        title: 'LoopScriptEngine & Compact Text DSL',
        blocks: [
          { id: 'p_scripting', type: 'p' },
          { id: 'sidebar_dsl', type: 'sidebar', kicker: 'Script DSL Cheatsheet', title: 'Author Custom Sequences Quickly' }
        ]
      },
      {
        section: 'interapp',
        partLabel: 'Section 3 • Using Looper From Other Apps',
        title: 'Embed Directly or Launch Looper With a Payload',
        blocks: [
          { id: 'p_interapp', type: 'p' }
        ]
      }
    ];
  }

  static p_arch() {
    return [
      '**Single Source of Truth:** All core playback, segment, timeline, and scripting modules live in `Looper/js/`. `LunoExtension/luno.json` stages those exact files into `LunoExtension/vendor/looper/` so improvements to precision looping, draggable timeline handles, or keyboard safety automatically ship to both the standalone app and Chrome extension.',
      '**Keyboard Shortcuts:** When not typing in an input field: `Space` (play/pause), `L` (add loop), `P` (pause/resume loop), `T` (trim nearest edge), `W`/`N` (wider/narrower), `←`/`→` (frame step), `1–9`/`0` (repeat count), `J` (next loop), `C` (clear loop).'
    ];
  }

  static sidebar_files() {
    return [
      'Shared Engine (Looper/js/):\n' +
      '• VideoSegment.js — Named loop model (id, name, times, repeatCount, playbackRate, color, html)\n' +
      '• SegmentManager.js — Named lookup, CRUD, reordering, JSON serialize/load, change events\n' +
      '• LoopScriptEngine.js — Arbitrary-order sequence runner, gap delay countdowns, HTML cues, Text DSL\n' +
      '• VideoController.js — Native <video> / YouTube / custom adapter with ~16ms RAF precision loop checks\n' +
      '• TimelineUI.js — Dual-mode SVG timeline (embedded container OR floating website overlay) + trim handles\n' +
      '• LooperKeystrokeHandler.js — Input-safe keyboard shortcut engine\n' +
      '• VideoLooper.js — Unified controller with static VideoLooper.mount(videoEl, opts)'
    ];
  }

  static p_scripting() {
    return [
      '**Out-of-Order Sequencing & Delays:** Standard timeline looping plays segments left-to-right. `LoopScriptEngine` lets you build a step list that jumps to any named loop in any order (for example: `Loop 7` ×2 at `0.75×`, wait `1.5s`, then jump to `Intro`), displaying either the loop’s own HTML or a per-step HTML override right beneath the video.',
      '**Live HTML Cues:** Each loop and each script step can hold rich HTML (headings, chord charts, lyrics, lesson callouts, lists, or tables). `<script>` tags and inline event handlers are stripped automatically before rendering.'
    ];
  }

  static sidebar_dsl() {
      return [
        'Script DSL & Choreography Commands (one per line):\n' +
        '• Segment:    <Name> [xN] [@speed] [| HTML cue]\n' +
        '• Break/Wait: wait <seconds>s [hide] [| HTML cue]  (negative = overlap)\n' +
        '• Visibility: hide|show|toggle [fadeMs] [mute]\n' +
        '• Zoom & Pan: zoom <scale>x @<x>,<y> [durationMs] [wait]  OR  zoom reset [ms]\n' +
        '• Speed:      speed <rate>x\n' +
        '• HTML Cue:   cue [holdSec] | <HTML>\n\n' +
        'Example:\n' +
        'Intro\n' +
        'zoom 2.2x @0.35,0.65 650ms\n' +
        'Verse x2\n' +
        'hide 350ms\n' +
        'Bridge\n' +
        'show 350ms\n' +
        'zoom reset 500ms\n' +
        'wait 2s hide | <h3>Your Turn!</h3>'
      ];
    }
  static p_interapp() {
    return [
      '**Option A — Embed Directly:** Lazy-load `Looper/js/*` via `LunoLoader.lazyLoad(...)` and call `VideoLooper.mount(videoEl, { embedded: true, timelineContainer, onCueChange })`.',
      '**Option B — Launch Looper App:** Open `Looper/index.html?video=<url>&project=<jsonUrl>` or send `window.postMessage({ type: "LUNO_LOOPER_LOAD", videoUrl, project, autoPlay: true }, "*")` to an open Looper tab/iframe.'
    ];
  }
}

globalThis.LooperDocs = LooperDocs;
if (typeof module !== 'undefined' && module.exports) module.exports = LooperDocs;
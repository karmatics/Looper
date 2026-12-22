class Looper {
  static formatTime(sec) {
    const s = Math.max(0, Number(sec) || 0);
    const mins = Math.floor(s / 60);
    const rem = s - mins * 60;
    const whole = Math.floor(rem);
    const hund = Math.floor((rem - whole) * 100);
    return `${String(mins).padStart(2, '0')}:${String(whole).padStart(2, '0')}.${String(hund).padStart(2, '0')}`;
  }

  static sanitizeHtml(rawHtml) {
    const str = String(rawHtml || '');
    const scriptRe = new RegExp('<script\\b[\\s\\S]*?</' + 'script>', 'gi');
    return str
      .replace(scriptRe, '')
      .replace(/\son[a-z]+\s*=\s*["'][^"']*["']/gi, '')
      .replace(/\son[a-z]+\s*=\s*[^\s>]+/gi, '')
      .replace(/javascript:/gi, '');
  }

  constructor() {
      this.env = null;
      this.meta = null;
      this.rootElement = null;
      this.activeView = 'stage';
      this.activeTab = 'script';
      this.scriptEditorMode = 'visual';

      this.videoEl = null;
      this.looper = null;
      this.videoMeta = { name: '', size: 0, url: '', isObjectUrl: false };
      this._currentVideoBlob = null;
      this.selectedLoopId = null;
      this.selectedStepId = null;

      this._previewVisualState = null;
      this._zoomPickerStepId = null;

      // Full-resolution ScreenFlow capture mode state
      this.captureMode = false;
      this.captureSizeMode = 'auto'; // 'fit' | 'native' | 'retina'
      this.captureCleanHud = true;
      this.captureShowGuide = true;
      this.captureShowCues = false;
      this._captureBarRevealed = true;
      this._captureCountdownTimer = 0;
      this._captureCountdownLeft = 0;
      this._captureHideBarTimer = 0;
      this._savedKeystrokeShowCommand = null;

      this._saveTimer = 0;
      this._timeInterval = null;
      this._cleanupFns = [];
      this._reader = null;
    }
  async run(env) {
    if (this.rootElement) this.destroy();
    if (!env || !env.container) {
      throw new Error('[Looper] run() requires an env object with a valid container.');
    }

    if (typeof DomBasics !== 'undefined' && typeof DomBasics.run === 'function') {
      DomBasics.run();
    }

    this.env = env;
    this.meta = env.meta || { name: 'Looper' };
    globalThis._starterTemplateMeta = this.meta;
    if (typeof document !== 'undefined') {
      document.title = this.meta.title || this.meta.name || 'Looper';
    }

    this._buildUI(env.container);
    this._initEngine();
    this._bindInterAppBridge();
    const loadedFromUrl = await this._checkInitialParams();
    if (!loadedFromUrl) {
      await this._restoreFromIndexedDB();
    }

    globalThis._activeLooperApp = this;
    return this;
  }

  _buildUI(parent) {
      parent.innerHTML = '';

      this._fileInput = makeElement('input', {
        type: 'file',
        accept: 'video/*,.mp4,.webm,.mov,.m4v,.ogg',
        style: { display: 'none' },
        onchange: (e) => {
          const f = e.target.files?.[0];
          if (f) this.loadVideoFile(f);
          e.target.value = '';
        }
      });

      this._projectFileInput = makeElement('input', {
        type: 'file',
        accept: '.json,application/json',
        style: { display: 'none' },
        onchange: (e) => {
          const f = e.target.files?.[0];
          if (!f) return;
          const reader = new FileReader();
          reader.onload = () => {
            try {
              this.importProject(JSON.parse(String(reader.result || '{}')));
              this._setStatus(`Loaded project "${f.name}"`);
            } catch (err) {
              this._setStatus('Invalid project JSON: ' + err.message);
            }
          };
          reader.readAsText(f);
          e.target.value = '';
        }
      });

      this._captureNavBtn = makeElement('button', {
        className: 'lp-btn purple',
        title: 'Full-resolution clean capture stage for ScreenFlow / screen recording',
        onclick: () => this.enterCaptureMode()
      }, '🎥 Capture');
      this._stageNavBtn = makeElement('button', { className: 'lp-btn active', onclick: () => this.switchView('stage') }, '🎛️ Studio');
      this._docsNavBtn = makeElement('button', { className: 'lp-btn', onclick: () => this.switchView('docs') }, '📖 Docs');

      const topBar = makeElement('div', { className: 'lp-topbar' }, [
        makeElement('div', { className: 'lp-brand' }, [
          makeElement('span', {}, '🔁 Looper'),
          makeElement('span', { className: 'lp-badge' }, 'Scriptable Studio')
        ]),
        makeElement('div', { className: 'lp-nav' }, [
          makeElement('button', { className: 'lp-btn pri', onclick: () => this._fileInput.click() }, '📂 Open MP4'),
          makeElement('button', { className: 'lp-btn go', onclick: () => this.loadDemoClip() }, '🎬 Demo Clip'),
          this._captureNavBtn,
          makeElement('button', { className: 'lp-btn', onclick: () => this._openProjectDialog() }, '💾 Project'),
          makeElement('button', { className: 'lp-btn', title: 'Keyboard & mouse-wheel shortcuts', onclick: () => this._openShortcutsDialog() }, '⌨️ Keys'),
          this._stageNavBtn,
          this._docsNavBtn
        ])
      ]);

      this.videoEl = makeElement('video', { className: 'lp-video-el', playsinline: true, controls: false });
      this.videoEl.addEventListener('loadedmetadata', () => this._onVideoLoaded());
      this.videoEl.addEventListener('play', () => {
        this._syncTransportUI();
        if (this.captureMode) this._syncCaptureControlsUI();
      });
      this.videoEl.addEventListener('pause', () => {
        this._syncTransportUI();
        if (this.captureMode) {
          this._pokeCaptureBar(false);
          this._syncCaptureControlsUI();
        }
      });
      this.videoEl.addEventListener('click', () => this.togglePlayPause());

      this._videoTransformEl = makeElement('div', { className: 'lp-video-transform' }, [this.videoEl]);

      this._hiddenStageCenterEl = makeElement('div', { className: 'lp-hidden-stage-center' }, [
        makeElement('div', { className: 'lp-hidden-icon' }, '🙈'),
        makeElement('div', { className: 'lp-hidden-label' }, 'Video hidden by script event')
      ]);

      this._zoomPillTextEl = makeElement('span', {}, '🔍 1.0×');
      this._zoomStagePillEl = makeElement('div', { className: 'lp-stage-pill' }, [
        this._zoomPillTextEl,
        makeElement('button', {
          type: 'button',
          title: 'Reset stage zoom to 1×',
          onclick: () => this.resetStageVisualPreview({ resetZoomOnly: true })
        }, 'Reset')
      ]);

      this._hiddenPillTextEl = makeElement('span', {}, '🙈 Hidden');
      this._hiddenStagePillEl = makeElement('div', { className: 'lp-stage-pill hidden-pill' }, [
        this._hiddenPillTextEl,
        makeElement('button', {
          type: 'button',
          title: 'Reveal video',
          onclick: () => this.resetStageVisualPreview({ resetVisibilityOnly: true })
        }, 'Show')
      ]);

      this._gapPillTextEl = makeElement('span', {}, '⏳ 0.0s');
      this._gapStagePillEl = makeElement('div', { className: 'lp-stage-pill gap-pill' }, [
        this._gapPillTextEl,
        makeElement('button', {
          type: 'button',
          title: 'Skip gap and continue',
          onclick: () => this.looper?.script?.nextStep()
        }, 'Skip')
      ]);

      const stageHud = makeElement('div', { className: 'lp-stage-hud' }, [
        this._gapStagePillEl,
        this._zoomStagePillEl,
        this._hiddenStagePillEl
      ]);

      this._zoomReticleEl = makeElement('div', { className: 'lp-zoom-reticle' });
      this._zoomPickerEl = makeElement('div', { className: 'lp-zoom-picker' }, [
        makeElement('div', { className: 'lp-zoom-picker-banner' }, [
          makeElement('span', {}, '🎯 Click video to pick Zoom target (Esc to cancel)'),
          makeElement('button', {
            type: 'button',
            className: 'lp-btn xs danger',
            onclick: (e) => { e.stopPropagation(); this.stopZoomTargetPicker(); }
          }, 'Cancel')
        ]),
        this._zoomReticleEl
      ]);
      this._zoomPickerEl.addEventListener('click', (e) => {
        if (!this._zoomPickerStepId) return;
        const rect = this._zoomPickerEl.getBoundingClientRect();
        if (!rect.width || !rect.height) return;
        const nx = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
        const ny = Math.max(0, Math.min(1, (e.clientY - rect.top) / rect.height));
        const stepId = this._zoomPickerStepId;
        const step = this.looper?.script?.updateStep(stepId, { x: nx, y: ny });
        this.stopZoomTargetPicker();
        if (step) {
          this.previewStep(step);
          this._renderSidebar();
          this._setStatus(`🎯 Zoom target set to (${Math.round(nx * 100)}%, ${Math.round(ny * 100)}%)`);
        }
      });

      this._curtainTimerEl = makeElement('div', { className: 'lp-curtain-timer' }, '⏳ 0.0s');
      this._curtainSubEl = makeElement('div', { className: 'lp-curtain-sub' }, 'Empty gap — video paused & blank');
      this._videoCurtainEl = makeElement('div', { className: 'lp-video-curtain' }, [
        this._curtainTimerEl,
        this._curtainSubEl,
        makeElement('button', { className: 'lp-btn pri sm lp-curtain-skip', onclick: () => this.looper?.script?.nextStep() }, '⏭ Skip Gap')
      ]);

      this._captureCueOverlayEl = makeElement('div', { className: 'lp-capture-cue-overlay' });

      const urlInput = makeElement('input', { type: 'text', className: 'lp-input', placeholder: 'Or paste a direct .mp4 / .webm URL…' });
      const loadUrlBtn = makeElement('button', {
        className: 'lp-btn',
        onclick: () => {
          const u = urlInput.value.trim();
          if (u) this.loadVideoUrl(u, u.split('/').pop() || 'Remote Video');
        }
      }, 'Load');

      this._dropEmptyEl = makeElement('div', { className: 'lp-drop-empty' }, [
        makeElement('div', { className: 'lp-drop-icon' }, '🎬'),
        makeElement('div', { className: 'lp-drop-title' }, 'Drop an MP4 / WebM video here'),
        makeElement('div', { className: 'lp-drop-sub' },
          'Press L to mark segments, drag segments + gaps + zoom/hide events into your Script lane, and everything auto-saves in IndexedDB.'
        ),
        makeElement('div', { className: 'lp-drop-actions' }, [
          makeElement('button', { className: 'lp-btn pri', onclick: () => this._fileInput.click() }, '📂 Choose Video File'),
          makeElement('button', { className: 'lp-btn go', onclick: () => this.loadDemoClip() }, '✨ Generate Demo Video')
        ]),
        makeElement('div', { className: 'lp-url-row' }, [urlInput, loadUrlBtn])
      ]);

      this._videoStageEl = makeElement('div', { className: 'lp-video-stage' }, [
        this._videoTransformEl,
        this._hiddenStageCenterEl,
        stageHud,
        this._zoomPickerEl,
        this._videoCurtainEl,
        this._captureCueOverlayEl,
        this._dropEmptyEl
      ]);

      this._videoStageEl.addEventListener('dragover', (e) => { e.preventDefault(); this._videoStageEl.classList.add('dragover'); });
      this._videoStageEl.addEventListener('dragleave', () => this._videoStageEl.classList.remove('dragover'));
      this._videoStageEl.addEventListener('drop', (e) => {
        e.preventDefault();
        this._videoStageEl.classList.remove('dragover');
        const file = e.dataTransfer?.files?.[0];
        if (!file) return;
        if (file.name.toLowerCase().endsWith('.json')) {
          const reader = new FileReader();
          reader.onload = () => {
            try {
              this.importProject(JSON.parse(String(reader.result || '{}')));
              this._setStatus(`Imported project from ${file.name}`);
            } catch (err) {
              this._setStatus('JSON import error: ' + err.message);
            }
          };
          reader.readAsText(file);
          return;
        }
        this.loadVideoFile(file);
      });

      this._timelineHostEl = makeElement('div', { className: 'lp-timeline-host' });
      this._playBtn = makeElement('button', { className: 'lp-btn pri', onclick: () => this.togglePlayPause() }, '▶ Play');
      this._timecodeEl = makeElement('span', { className: 'lp-timecode' }, '00:00.00 / 00:00.00');
      this._loopToggleBtn = makeElement('button', {
        className: 'lp-btn',
        title: 'Toggle active segment looping (P)',
        onclick: () => {
          if (this.looper?.script?.isRunning) this.looper.script.stop();
          this.looper?.video?.toggleLoopPause();
          this._syncTransportUI();
        }
      }, '🔁 Loop: OFF');

      this._rateSelect = makeElement('select', {
        className: 'lp-select',
        style: { width: '74px' },
        title: 'Playback speed',
        onchange: (e) => {
          const r = parseFloat(e.target.value) || 1;
          if (this.looper?.video?.currentVideo) this.looper.video.currentVideo.playbackRate = r;
        }
      }, [0.5, 0.75, 1, 1.25, 1.5, 2].map(v => {
        const opt = makeElement('option', { value: String(v) }, `${v}×`);
        if (v === 1) opt.selected = true;
        return opt;
      }));

      const transport = makeElement('div', { className: 'lp-transport' }, [
        this._playBtn,
        makeElement('button', { className: 'lp-btn sm', title: 'Back 1 frame (←)', onclick: () => this.looper?.stepFrame(-1) }, '«'),
        makeElement('button', { className: 'lp-btn sm', title: 'Forward 1 frame (→)', onclick: () => this.looper?.stepFrame(1) }, '»'),
        this._timecodeEl,
        this._loopToggleBtn,
        this._rateSelect,
        makeElement('div', { className: 'lp-spacer' }),
        makeElement('button', { className: 'lp-btn go sm', title: 'Add / extend segment around playhead (L)', onclick: () => this._createLoopAtPlayhead() }, '+ Segment (L)'),
        makeElement('button', { className: 'lp-btn sm', title: 'Trim nearest edge to playhead (T)', onclick: () => this.looper?.trimSegment() }, '✂ Trim (T)')
      ]);

      const timelineCard = makeElement('div', { className: 'lp-timeline-card' }, [this._timelineHostEl, transport]);

      this._cueTitleEl = makeElement('span', { className: 'lp-cue-title' }, '📄 Accompanying HTML / Cue Stage');
      this._cueBadgeEl = makeElement('span', { className: 'lp-cue-pill' }, 'Idle');
      this._cueBodyEl = makeElement('div', { className: 'lp-cue-body' }, [
        makeElement('div', { className: 'lp-cue-empty' },
          'Hover or click any segment on the timeline to edit its name or HTML, or drag segments & events directly into the Script lane.'
        )
      ]);

      this._cuePanelEl = makeElement('div', { className: 'lp-cue-panel' }, [
        makeElement('div', { className: 'lp-cue-header' }, [this._cueTitleEl, this._cueBadgeEl]),
        this._cueBodyEl
      ]);

      const mainCol = makeElement('div', { className: 'lp-main-col' }, [
        this._videoStageEl,
        timelineCard,
        this._cuePanelEl
      ]);

      this._tabScriptBtn = makeElement('button', { className: 'lp-tab active', onclick: () => this._switchTab('script') }, '📜 Script (0)');
      this._tabLoopsBtn = makeElement('button', { className: 'lp-tab', onclick: () => this._switchTab('loops') }, 'Segments (0)');
      this._sidebarBodyEl = makeElement('div', { className: 'lp-panel-body' });

      const sidebar = makeElement('div', { className: 'lp-sidebar' }, [
        makeElement('div', { className: 'lp-tabs' }, [this._tabScriptBtn, this._tabLoopsBtn]),
        this._sidebarBodyEl
      ]);

      this._workspaceEl = makeElement('div', { className: 'lp-workspace' }, [mainCol, sidebar]);
      this._docsStageEl = makeElement('div', { className: 'lp-docs-stage' });

      this._statusTextEl = makeElement('span', {}, 'Ready — drop an MP4 or click 🎬 Demo Clip. Auto-saves in IndexedDB.');
      this._fileBadgeEl = makeElement('span', { style: { color: '#94a3b8' } }, 'No video loaded');
      const statusBar = makeElement('div', { className: 'lp-status-bar' }, [this._statusTextEl, this._fileBadgeEl]);

      // Floating Capture Mode dock + countdown overlay (hidden outside Capture Mode)
      this._capResBadgeEl = makeElement('span', { className: 'lp-cap-res' }, 'No video');
      this._capFitBtn = makeElement('button', {
        type: 'button', className: 'lp-btn xs',
        title: 'Scale video to fit viewport with exact aspect ratio',
        onclick: () => this.setCaptureSizeMode('fit')
      }, 'Fit');
      this._capRetinaBtn = makeElement('button', {
        type: 'button', className: 'lp-btn xs',
        title: '1:1 physical screen pixels (videoWidth/dpr × videoHeight/dpr) — ideal for ScreenFlow on Retina displays',
        onclick: () => this.setCaptureSizeMode('retina')
      }, '1:1 Retina');
      this._capNativeBtn = makeElement('button', {
        type: 'button', className: 'lp-btn xs',
        title: '1:1 CSS pixels (exact videoWidth × videoHeight)',
        onclick: () => this.setCaptureSizeMode('native')
      }, '1:1 CSS');
      this._capFullscreenBtn = makeElement('button', {
        type: 'button', className: 'lp-btn xs pri',
        title: 'Toggle OS / Browser Fullscreen',
        onclick: () => this.toggleCaptureFullscreen()
      }, '⛶ Fullscreen');
      this._capGuideBtn = makeElement('button', {
        type: 'button', className: 'lp-btn xs',
        title: 'Show 1px crop outline outside exact video bounds for aligning ScreenFlow (auto-hides on Play)',
        onclick: () => {
          this.captureShowGuide = !this.captureShowGuide;
          this._syncCaptureControlsUI();
        }
      }, '📐 Guide');
      this._capCleanBtn = makeElement('button', {
        type: 'button', className: 'lp-btn xs',
        title: 'Hide HUD pills, skip buttons, keystroke popups & cursor while playing',
        onclick: () => {
          this.captureCleanHud = !this.captureCleanHud;
          if (typeof LooperKeystrokeHandler !== 'undefined' && this.captureMode) {
            LooperKeystrokeHandler.showCommand = !this.captureCleanHud;
          }
          this._syncCaptureControlsUI();
        }
      }, '✨ Clean');
      this._capCuesBtn = makeElement('button', {
        type: 'button', className: 'lp-btn xs',
        title: 'Overlay accompanying HTML cues at the bottom of the captured video',
        onclick: () => {
          this.captureShowCues = !this.captureShowCues;
          this._syncCaptureControlsUI();
        }
      }, '💬 Cues');
      this._capRun3sBtn = makeElement('button', {
        type: 'button', className: 'lp-btn xs go',
        title: 'Hide controls, count down 3 seconds, then run Script from step 1',
        onclick: () => this.startCaptureScriptCountdown(3)
      }, '▶ Run (3s)');
      this._capPlayNowBtn = makeElement('button', {
        type: 'button', className: 'lp-btn xs pri',
        title: 'Play / Pause Script or Video immediately',
        onclick: () => {
          const eng = this.looper?.script;
          if (eng && eng.steps.length && !eng.isRunning) {
            this._cancelCaptureCountdown();
            this._captureBarRevealed = false;
            eng.play(0);
            this._syncCaptureControlsUI();
          } else {
            this.togglePlayPause();
          }
        }
      }, '▶ Play');
      this._capStopBtn = makeElement('button', {
        type: 'button', className: 'lp-btn xs danger',
        title: 'Stop script & reset view',
        onclick: () => {
          this._cancelCaptureCountdown();
          if (this.looper?.script?.isRunning) this.looper.script.stop({ pauseVideo: true });
          else if (this.videoEl && !this.videoEl.paused) this.videoEl.pause();
          this._pokeCaptureBar(false);
          this._syncCaptureControlsUI();
        }
      }, '⏹');
      this._capExitBtn = makeElement('button', {
        type: 'button', className: 'lp-btn xs danger',
        title: 'Exit Capture Mode (Esc)',
        onclick: () => this.exitCaptureMode()
      }, '✕ Exit');

      this._captureBarEl = makeElement('div', { className: 'lp-capture-bar' }, [
        this._capResBadgeEl,
        makeElement('div', { className: 'lp-cap-sep' }),
        this._capFitBtn,
        this._capRetinaBtn,
        this._capNativeBtn,
        makeElement('div', { className: 'lp-cap-sep' }),
        this._capFullscreenBtn,
        this._capGuideBtn,
        this._capCleanBtn,
        this._capCuesBtn,
        makeElement('div', { className: 'lp-cap-sep' }),
        this._capRun3sBtn,
        this._capPlayNowBtn,
        this._capStopBtn,
        this._capExitBtn
      ]);
      this._captureBarEl.addEventListener('pointerenter', () => {
        if (this._captureHideBarTimer) {
          clearTimeout(this._captureHideBarTimer);
          this._captureHideBarTimer = 0;
        }
      });
      this._captureBarEl.addEventListener('pointerleave', () => {
        if (this.captureMode) this._pokeCaptureBar(true);
      });

      this._captureCountdownEl = makeElement('div', { className: 'lp-capture-countdown' });

      this.rootElement = makeElement('div', { className: 'lp-shell' }, [
        this._fileInput,
        this._projectFileInput,
        topBar,
        this._workspaceEl,
        this._docsStageEl,
        statusBar,
        this._captureCountdownEl,
        this._captureBarEl
      ]);

      this.rootElement.addEventListener('mousemove', (e) => {
        if (!this.captureMode) return;
        const nearBottom = e.clientY >= window.innerHeight - 92;
        const isPlaying = this._isCapturePlaying();
        if (!isPlaying || nearBottom) {
          this._pokeCaptureBar(isPlaying);
        }
      });

      parent.appendChild(this.rootElement);
    }

  _initEngine() {
      this._scriptCardRefs = new Map();
      this._loopCardRefs = new Map();
      this._scriptControls = null;
      this._draggingStepIndex = null;
      this._activePlayheadSegId = null;

      this._syncScriptPlaybackUI = (evType = '') => {
        this._syncPlaybackIndicators(evType);
      };

      this.looper = VideoLooper.mount(this.videoEl, {
        embedded: true,
        timelineContainer: this._timelineHostEl,
        mergeOverlapping: true,
        enableKeystrokes: true,
        onCueChange: (cue) => this._renderCueStage(cue),
        onPopoverSyncClick: (seg) => {
          if (!seg) return;
          const engine = this.looper?.script;
          const match = engine?.steps?.find(s => s.type === 'segment' && engine.resolveStepSegment(s)?.id === seg.id);
          if (match) {
            this.selectedStepId = match.id;
            this.selectedLoopId = seg.id;
            if (this.activeTab !== 'script') this._switchTab('script');
            else this._renderSidebar();
            const ref = this._scriptCardRefs?.get(match.id);
            if (ref?.card) {
              try { ref.card.scrollIntoView({ block: 'nearest', behavior: 'smooth' }); } catch (_) {}
            }
          } else {
            this.selectedLoopId = seg.id;
            if (this.activeTab !== 'loops') this._switchTab('loops');
            else this._renderSidebar();
          }
        },
        onStateChange: (ev) => {
          this._syncTabCounts();
          this._syncTransportUI();

          if (ev.type === 'playheadSegment' || ev.type === 'activeChange' || ev.type === 'loopRepeat') {
            this._activePlayheadSegId = ev.detail?.segment?.id || null;
            if (ev.detail?.segment?.id) this.selectedLoopId = ev.detail.segment.id;
            this._syncPlaybackIndicators(ev.type);
            return;
          }

          if (ev.detail?.segment?.id) {
            this.selectedLoopId = ev.detail.segment.id;
          }

          if (ev.type === 'select' && ev.detail?.segment) {
            const seg = ev.detail.segment;
            this._activePlayheadSegId = seg.id;
            const engine = this.looper?.script;
            if (engine && !engine.isRunning) {
              const curSel = engine.steps.find(s => s.id === this.selectedStepId);
              const curResolved = curSel?.type === 'segment' ? engine.resolveStepSegment(curSel) : null;
              if (!curResolved || curResolved.id !== seg.id) {
                const firstMatch = engine.steps.find(s => s.type === 'segment' && engine.resolveStepSegment(s)?.id === seg.id);
                if (firstMatch) this.selectedStepId = firstMatch.id;
              }
            }
          }

          if (ev.type === 'script:visualState' || ev.type === 'script:stop' || ev.type === 'script:complete') {
            this._previewVisualState = null;
            this._applyStageVisualState(ev.detail?.visualState || this.looper?.script?.visualState);
          }
          if (['add', 'update', 'remove', 'reorder', 'clear', 'load', 'import', 'script:stepsChanged'].includes(ev.type)) {
            this._scheduleAutoSave();
            if (this.looper?.timeline) this.looper.timeline.update();
          }

          if (ev.type.startsWith('script:') && ev.type !== 'script:stepsChanged') {
            this._syncPlaybackIndicators(ev.type);
            return;
          }

          const activeEl = document.activeElement;
          const typingInTextField = Boolean(
            activeEl && this._sidebarBodyEl && this._sidebarBodyEl.contains(activeEl) &&
            (activeEl.tagName === 'TEXTAREA' || (activeEl.tagName === 'INPUT' && !['checkbox', 'radio', 'button', 'range'].includes(activeEl.type)))
          );
          if (typingInTextField && ev.type === 'script:stepsChanged' && ev.detail?.action === 'update') {
            this._syncPlaybackIndicators(ev.type);
            return;
          }

          this._renderSidebar();

          if (ev.type === 'select' && ev.detail?.segment) {
            this._scrollActiveCardIntoView();
          }
        }
      });

      const onKeyDown = (e) => {
        if (e.key === 'Escape') {
          if (this._zoomPickerStepId) {
            this.stopZoomTargetPicker();
            return;
          }
          if (this._captureCountdownTimer) {
            this._cancelCaptureCountdown();
            this._pokeCaptureBar(false);
            this._syncCaptureControlsUI();
            return;
          }
          if (this.captureMode && !document.fullscreenElement) {
            this.exitCaptureMode();
            return;
          }
        }
        if (this.captureMode && (e.key === 'h' || e.key === 'H') && !e.ctrlKey && !e.metaKey && !e.altKey) {
          const tag = (e.target?.tagName || '').toUpperCase();
          if (tag !== 'INPUT' && tag !== 'TEXTAREA' && tag !== 'SELECT') {
            e.preventDefault();
            this._captureBarRevealed = !this._captureBarRevealed;
            this._syncCaptureControlsUI();
          }
        }
      };
      window.addEventListener('keydown', onKeyDown);
      this._cleanupFns.push(() => window.removeEventListener('keydown', onKeyDown));

      const onResize = () => {
        if (this.captureMode) {
          this._updateCaptureStageGeometry();
          this._syncCaptureControlsUI();
        }
      };
      window.addEventListener('resize', onResize);
      this._cleanupFns.push(() => window.removeEventListener('resize', onResize));

      const onFsChange = () => {
        if (this.captureMode) {
          this._updateCaptureStageGeometry();
          this._syncCaptureControlsUI();
        }
      };
      document.addEventListener('fullscreenchange', onFsChange);
      this._cleanupFns.push(() => document.removeEventListener('fullscreenchange', onFsChange));

      this._timeInterval = setInterval(() => this._syncTimecode(), 50);
      this._renderSidebar();
    }
  _scheduleAutoSave() {
    if (typeof LooperStore === 'undefined') return;
    if (this._saveTimer) clearTimeout(this._saveTimer);
    this._saveTimer = setTimeout(() => {
      this._saveTimer = 0;
      LooperStore.saveLastSession({
        project: this.exportProject(),
        videoMeta: this.videoMeta
      }).catch(() => {});
    }, 350);
  }

  async _restoreFromIndexedDB() {
    if (typeof LooperStore === 'undefined') return;
    try {
      const saved = await LooperStore.loadLastSession();
      if (!saved) return;
      let restored = false;

      if (saved.videoBlob) {
        const f = saved.videoBlob;
        const url = URL.createObjectURL(f);
        this._currentVideoBlob = f;
        this.videoMeta = { name: saved.videoName || 'Saved Video', size: f.size || 0, url, isObjectUrl: true };
        this._attachVideoSource(url, this.videoMeta.name);
        restored = true;
      } else if (saved.videoUrl) {
        this.loadVideoUrl(saved.videoUrl, saved.videoName || 'Saved Video', { skipSave: true });
        restored = true;
      }

      if (saved.project && ((saved.project.loops?.length || 0) > 0 || (saved.project.script?.steps?.length || 0) > 0)) {
        this.importProject(saved.project, { skipSave: true });
        restored = true;
      }

      if (restored) {
        const lc = this.looper?.segments?.segments?.length || 0;
        const sc = this.looper?.script?.steps?.length || 0;
        this._setStatus(`💾 Restored from IndexedDB (${this.videoMeta.name || 'project'} · ${lc} segments · ${sc} script items)`);
      }
    } catch (_) {}
  }

  _bindInterAppBridge() {
    const onMsg = (ev) => {
      const msg = ev.data;
      if (!msg || typeof msg !== 'object') return;
      if (msg.type === 'LUNO_LOOPER_LOAD') {
        if (msg.videoUrl) this.loadVideoUrl(msg.videoUrl, msg.videoName || 'External Video');
        if (msg.project) this.importProject(msg.project);
        if (msg.autoPlay && this.looper?.script?.steps?.length) {
          setTimeout(() => this.looper.script.play(0), 300);
        }
      }
    };
    window.addEventListener('message', onMsg);
    this._cleanupFns.push(() => window.removeEventListener('message', onMsg));
  }

  async _checkInitialParams() {
    try {
      const params = new URLSearchParams(window.location.search);
      const videoUrl = params.get('video');
      const projectUrl = params.get('project');
      if (videoUrl) this.loadVideoUrl(videoUrl, params.get('title') || 'Linked Video');
      if (projectUrl) {
        const res = await fetch(projectUrl);
        if (res.ok) this.importProject(await res.json());
      }
      return Boolean(videoUrl || projectUrl);
    } catch (_) {
      return false;
    }
  }

  _setStatus(msg) {
    if (this._statusTextEl) this._statusTextEl.textContent = String(msg || '');
  }

  async loadVideoFile(file, opts = {}) {
    if (!file) return;
    if (this.videoMeta.isObjectUrl && this.videoMeta.url) {
      try { URL.revokeObjectURL(this.videoMeta.url); } catch (_) {}
    }
    const url = URL.createObjectURL(file);
    this._currentVideoBlob = file;
    this.videoMeta = { name: file.name, size: file.size || 0, url, isObjectUrl: true };
    this._attachVideoSource(url, file.name);

    if (typeof LooperStore !== 'undefined' && !opts.skipSave) {
      const existingProj = await LooperStore.loadProjectForVideo(this.videoMeta);
      if (existingProj && !opts.keepCurrentProject) {
        this.importProject(existingProj, { skipSave: true });
        this._setStatus(`💾 Loaded "${file.name}" + restored saved segments & script!`);
      }
      LooperStore.saveLastSession({ project: this.exportProject(), videoMeta: this.videoMeta, videoBlob: file }).catch(() => {});
    }
  }

  loadVideoUrl(url, label = 'Video', opts = {}) {
    if (!url) return;
    if (this.videoMeta.isObjectUrl && this.videoMeta.url) {
      try { URL.revokeObjectURL(this.videoMeta.url); } catch (_) {}
    }
    this._currentVideoBlob = null;
    this.videoMeta = { name: label, size: 0, url, isObjectUrl: false };
    this._attachVideoSource(url, label);
    if (typeof LooperStore !== 'undefined' && !opts.skipSave) {
      LooperStore.saveLastSession({ project: this.exportProject(), videoMeta: this.videoMeta }).catch(() => {});
    }
  }

  _attachVideoSource(url, label) {
    this.videoEl.src = url;
    this.videoEl.classList.add('ready');
    this._dropEmptyEl.style.display = 'none';
    this._fileBadgeEl.textContent = `🎞️ ${label}`;
    this._setStatus(`Loaded "${label}" — press L to mark segments, hover a segment to rename or drag to Script.`);
  }

  _onVideoLoaded() {
      if (this.videoEl && this._fileBadgeEl) {
        const vw = this.videoEl.videoWidth || 0;
        const vh = this.videoEl.videoHeight || 0;
        const label = this.videoMeta.name || 'Video';
        this._fileBadgeEl.textContent = vw && vh
          ? `🎞️ ${label} · ${vw}×${vh}`
          : `🎞️ ${label}`;
      }
      if (this.looper?.timeline) {
        this.looper.timeline.show(true);
        this.looper.timeline.reposition();
      }
      if (this.captureMode) {
        this._updateCaptureStageGeometry();
        this._syncCaptureControlsUI();
      }
      this._syncTimecode();
      this._syncTransportUI();
    }
  async loadDemoClip() {
      if (typeof MediaRecorder === 'undefined' || !HTMLCanvasElement.prototype.captureStream) {
        this._setStatus('Canvas MediaRecorder not supported — please drop an .mp4 file.');
        return;
      }

      this._setStatus('⏳ Generating interactive demo video (~4s)...');
      const canvas = document.createElement('canvas');
      canvas.width = 640;
      canvas.height = 360;
      const ctx = canvas.getContext('2d');
      const stream = canvas.captureStream(30);
      const mime = MediaRecorder.isTypeSupported('video/webm;codecs=vp9')
        ? 'video/webm;codecs=vp9'
        : (MediaRecorder.isTypeSupported('video/webm') ? 'video/webm' : '');

      const chunks = [];
      const rec = mime ? new MediaRecorder(stream, { mimeType: mime }) : new MediaRecorder(stream);
      rec.ondataavailable = (e) => { if (e.data && e.data.size > 0) chunks.push(e.data); };

      const sections = [
        { name: 'Intro', color: '#00f2fe', sub: 'Measure 1–4 · Groove Setup' },
        { name: 'Verse', color: '#3fb950', sub: 'Measure 5–8 · Main Pattern' },
        { name: 'Bridge', color: '#facc15', sub: 'Measure 9–12 · Syncopated Fill' },
        { name: 'Loop 7', color: '#ff5e7e', sub: 'Measure 13–16 · Solo Finale' }
      ];

      const donePromise = new Promise((resolve) => {
        rec.onstop = () => resolve(new Blob(chunks, { type: mime || 'video/webm' }));
      });

      rec.start();
      const recordMs = 4000;
      const t0 = performance.now();

      const drawFrame = (now) => {
        const elapsedMs = now - t0;
        const tSec = Math.min(4.0, elapsedMs / 1000);
        const sec = sections[Math.min(3, Math.floor(tSec))];

        ctx.fillStyle = '#090d16';
        ctx.fillRect(0, 0, 640, 360);
        ctx.strokeStyle = 'rgba(255,255,255,0.06)';
        ctx.lineWidth = 1;
        for (let x = 0; x < 640; x += 40) { ctx.beginPath(); ctx.moveTo(x, 0); ctx.lineTo(x, 360); ctx.stroke(); }
        for (let y = 0; y < 360; y += 40) { ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(640, y); ctx.stroke(); }

        const beatPhase = (tSec * 2) % 1;
        const r = 46 + Math.sin(beatPhase * Math.PI) * 24;
        ctx.beginPath();
        ctx.arc(320, 165, r, 0, Math.PI * 2);
        ctx.fillStyle = sec.color + '33';
        ctx.fill();
        ctx.lineWidth = 4;
        ctx.strokeStyle = sec.color;
        ctx.stroke();

        ctx.fillStyle = sec.color;
        ctx.font = 'bold 34px system-ui, sans-serif';
        ctx.textAlign = 'center';
        ctx.fillText(sec.name, 320, 175);
        ctx.fillStyle = '#cbd5e1';
        ctx.font = '16px system-ui, sans-serif';
        ctx.fillText(sec.sub, 320, 232);
        ctx.fillStyle = '#94a3b8';
        ctx.font = 'bold 20px ui-monospace, monospace';
        ctx.fillText(`t = ${tSec.toFixed(2)}s / 4.00s`, 320, 305);
        ctx.fillStyle = '#1e293b';
        ctx.fillRect(48, 328, 544, 10);
        ctx.fillStyle = sec.color;
        ctx.fillRect(48, 328, (tSec / 4.0) * 544, 10);

        if (elapsedMs < recordMs) requestAnimationFrame(drawFrame);
        else rec.stop();
      };
      requestAnimationFrame(drawFrame);

      const blob = await donePromise;
      const file = new File([blob], 'looper-demo-4s.webm', { type: blob.type || 'video/webm' });
      await this.loadVideoFile(file, { keepCurrentProject: true, skipSave: true });

      this.looper.segments.clearAll();
      const segIntro = this.looper.segments.createSegment({
        name: 'Intro', start: 0.05, end: 0.92, repeatCount: 1, color: '#00f2fe',
        html: '<h3>🎵 Intro Groove</h3><p>Drag any event block from the palette above the Script list and drop it between steps!</p>'
      });
      const segVerse = this.looper.segments.createSegment({
        name: 'Verse', start: 1.05, end: 1.92, repeatCount: 2, color: '#3fb950',
        html: '<h3>🔍 Zoomed In on Verse!</h3><p>Animated zoom centered cleanly on the target coordinate.</p>'
      });
      const segBridge = this.looper.segments.createSegment({
        name: 'Bridge', start: 2.05, end: 2.92, repeatCount: 1, color: '#facc15',
        html: '<h3>🙈 Video Hidden During Bridge</h3><p>The video faded out while playback &amp; cues keep running — great for ear training or memory practice!</p>'
      });
      const segLoop7 = this.looper.segments.createSegment({
        name: 'Loop 7', start: 3.05, end: 3.92, repeatCount: 2, playbackRate: 0.75, color: '#ff5e7e',
        html: '<h3>🔥 Loop 7 — Solo Practice</h3><p>Back to full view at <code>0.75×</code> speed!</p>'
      });

      this.selectedLoopId = segLoop7.id;
      this.looper.script.clearSteps();
      this.looper.script.addStep({ type: 'segment', loopId: segIntro.id, loopName: segIntro.name, repeats: 1 });
      this.looper.script.addStep({ type: 'zoom', scale: 2.1, x: 0.5, y: 0.45, durationMs: 700 });
      this.looper.script.addStep({ type: 'segment', loopId: segVerse.id, loopName: segVerse.name, repeats: 2 });
      this.looper.script.addStep({ type: 'visibility', mode: 'hide', fadeMs: 350 });
      this.looper.script.addStep({ type: 'segment', loopId: segBridge.id, loopName: segBridge.name, repeats: 1 });
      this.looper.script.addStep({ type: 'visibility', mode: 'show', fadeMs: 350 });
      this.looper.script.addStep({ type: 'zoom', scale: 1, x: 0.5, y: 0.5, durationMs: 500 });
      this.looper.script.addWaitStep(2.0, {
        hideVideo: true,
        html: '<h3>⏸️ 2.0s Break</h3><p>Your turn before Loop 7 kicks in!</p>'
      });
      const lastStep = this.looper.script.addStep({ type: 'segment', loopId: segLoop7.id, loopName: segLoop7.name, repeats: 2, playbackRate: 0.75 });
      this.selectedStepId = lastStep.id;

      if (typeof LooperStore !== 'undefined') {
        LooperStore.saveLastSession({ project: this.exportProject(), videoMeta: this.videoMeta, videoBlob: file }).catch(() => {});
      }

      this._switchTab('script');
      this._setStatus('✨ Demo ready! Click ▶ Run Script to see Zoom, Hide/Show, Breaks & Loops in action.');
    }
  togglePlayPause() {
    const vid = this.looper?.video?.currentVideo;
    if (!vid) return;
    if (this.looper.script?.isRunning) {
      if (this.looper.script.isPaused) this.looper.script.resume();
      else this.looper.script.pause();
      this._syncTransportUI();
      return;
    }
    if (vid.paused) vid.play();
    else vid.pause();
    this._syncTransportUI();
  }

  _syncTimecode() {
      const vid = this.looper?.video?.currentVideo;
      if (vid && this._timecodeEl) {
        this._timecodeEl.textContent = `${Looper.formatTime(vid.currentTime)} / ${Looper.formatTime(vid.duration)}`;
      }
      this._syncLiveProgress();
    }

  _syncTransportUI() {
      const vid = this.looper?.video?.currentVideo;
      const isPlaying = Boolean(vid && !vid.paused);
      if (this._playBtn) this._playBtn.textContent = isPlaying ? '⏸ Pause' : '▶ Play';
      if (this._loopToggleBtn && this.looper?.video) {
        const looping = !this.looper.video.isLoopPaused;
        this._loopToggleBtn.textContent = looping ? '🔁 Loop: ON' : '🔁 Loop: OFF';
        this._loopToggleBtn.classList.toggle('go', looping);
      }
      if (this._rateSelect && vid) {
        const r = String(vid.playbackRate || 1);
        if ([...this._rateSelect.options].some(o => o.value === r)) this._rateSelect.value = r;
      }
      this._syncPlaybackIndicators('transport');
    }
  _createLoopAtPlayhead() {
    if (!this.looper?.segments) return;
    this.looper.segments.addSegment(1);
    const active = this.looper.segments.segments[this.looper.segments.currentIndex];
    if (active) {
      this.selectedLoopId = active.id;
      this._setStatus(`Segment "${active.name}" (${Looper.formatTime(active.start)} – ${Looper.formatTime(active.end)}) — hover it on the timeline for options.`);
    }
  }

  _renderCueStage(cue) {
      if (!this._cuePanelEl || !this._cueBodyEl) return;

      if (cue?.visualState) {
        this._applyStageVisualState(cue.visualState);
      }

      const showCurtain = Boolean(cue && cue.mode === 'script' && cue.isWaitingGap && cue.hideVideo);
      if (this._videoCurtainEl) {
        this._videoCurtainEl.classList.toggle('visible', showCurtain);
        if (showCurtain) {
          const pausedTag = cue.isPaused ? ' (Paused)' : '';
          this._curtainTimerEl.textContent = `⏳ ${Number(cue.gapRemainingSec || 0).toFixed(1)}s`;
          this._curtainSubEl.textContent = `Step ${(cue.stepIndex || 0) + 1}/${cue.totalSteps || 1} · Empty gap — screen blank${pausedTag}`;
        }
      }

      if (this._gapStagePillEl && this._gapPillTextEl) {
        const showHoldGapPill = Boolean(cue && cue.mode === 'script' && cue.isWaitingGap && !cue.hideVideo);
        this._gapStagePillEl.classList.toggle('visible', showHoldGapPill);
        if (showHoldGapPill) {
          this._gapPillTextEl.textContent = cue.isPaused
            ? `⏸ Gap ${Number(cue.gapRemainingSec || 0).toFixed(1)}s`
            : `⏳ Gap ${Number(cue.gapRemainingSec || 0).toFixed(1)}s`;
        }
      }

      if (this._captureCueOverlayEl) {
        const hasHtml = Boolean(cue && cue.html && cue.html.trim() && cue.eventType !== 'stop' && cue.eventType !== 'complete');
        if (hasHtml) {
          this._captureCueOverlayEl.innerHTML = Looper.sanitizeHtml(cue.html);
          this._captureCueOverlayEl.classList.add('has-content');
        } else {
          this._captureCueOverlayEl.innerHTML = '';
          this._captureCueOverlayEl.classList.remove('has-content');
        }
      }

      if (!cue || (!cue.segment && !cue.html && !cue.isWaitingGap && cue.eventType === 'stop')) {
        this._cuePanelEl.classList.remove('active');
        this._cueTitleEl.textContent = '📄 Accompanying HTML / Cue Stage';
        this._cueBadgeEl.textContent = 'Idle';
        this._cueBadgeEl.className = 'lp-cue-pill';
        return;
      }

      if (cue.eventType === 'complete') {
        this._cuePanelEl.classList.remove('active');
        this._cueTitleEl.textContent = '📄 Accompanying HTML / Cue Stage';
        this._cueBadgeEl.textContent = '✓ Script Done';
        this._cueBadgeEl.className = 'lp-cue-pill';
        return;
      }

      const active = Boolean(cue.segment || cue.html || cue.isWaitingGap);
      this._cuePanelEl.classList.toggle('active', active);

      const title = cue.title || cue.segment?.name || 'Cue';
      if (cue.mode === 'script') {
        this._cueTitleEl.textContent = cue.isWaitingGap ? `⏳ ${title}` : `📜 ${title}`;
        if (cue.isWaitingGap) {
          this._cueBadgeEl.textContent = `${cue.hideVideo ? '🙈 ' : '⏸ '}${cue.isPaused ? 'Paused · ' : ''}${Number(cue.gapRemainingSec || 0).toFixed(1)}s`;
          this._cueBadgeEl.className = 'lp-cue-pill wait';
        } else {
          this._cueBadgeEl.textContent = `Step ${(cue.stepIndex || 0) + 1}/${cue.totalSteps || 1} · Rep ${(cue.repeatIndex || 0) + 1}/${cue.totalRepeats || 1}`;
          this._cueBadgeEl.className = 'lp-cue-pill';
        }
      } else {
        this._cueTitleEl.textContent = cue.segment ? `🔁 ${title}` : '📄 Accompanying HTML / Cue Stage';
        this._cueBadgeEl.textContent = cue.segment ? `${Looper.formatTime(cue.segment.start)} – ${Looper.formatTime(cue.segment.end)}` : 'Idle';
        this._cueBadgeEl.className = 'lp-cue-pill';
      }

      if (cue.html && cue.html.trim()) {
        this._cueBodyEl.innerHTML = Looper.sanitizeHtml(cue.html);
      } else if (cue.segment || cue.isWaitingGap) {
        this._cueBodyEl.innerHTML = '';
        this._cueBodyEl.appendChild(makeElement('div', { className: 'lp-cue-empty' },
          cue.isWaitingGap
            ? (cue.hideVideo ? 'Empty gap — resting before next step…' : 'Holding frame during gap…')
            : `Playing "${title}" — hover this segment on the timeline and click 📄 to attach HTML notes.`
        ));
      }
    }
  _syncTabCounts() {
    const lc = this.looper?.segments?.segments?.length || 0;
    const sc = this.looper?.script?.steps?.length || 0;
    if (this._tabScriptBtn) this._tabScriptBtn.textContent = `📜 Script (${sc})`;
    if (this._tabLoopsBtn) this._tabLoopsBtn.textContent = `Segments (${lc})`;
  }

  _switchTab(tab) {
    this.activeTab = tab;
    this._tabScriptBtn?.classList.toggle('active', tab === 'script');
    this._tabLoopsBtn?.classList.toggle('active', tab === 'loops');
    this._renderSidebar();
  }

  _renderSidebar() {
      if (!this._sidebarBodyEl || !this.looper) return;
      const prevScroll = this._sidebarBodyEl.scrollTop;
      this._syncTabCounts();
      this._sidebarBodyEl.innerHTML = '';
      if (this.activeTab === 'script') {
        this._renderScriptTab();
        this._syncPlaybackIndicators('render-script');
        this._syncLiveProgress();
      } else {
        this._renderLoopsTab();
      }
      this._sidebarBodyEl.scrollTop = prevScroll;
    }
  _handleDropIntoScript(ev, insertAt = null) {
      ev.preventDefault();
      ev.stopPropagation();
      const engine = this.looper.script;

      if (document.activeElement && this._sidebarBodyEl?.contains(document.activeElement)) {
        try { document.activeElement.blur(); } catch (_) {}
      }

      let fromIdxStr = ev.dataTransfer?.getData('application/x-luno-looper-step-index') || '';
      if (fromIdxStr === '' && this._draggingStepIndex != null) {
        fromIdxStr = String(this._draggingStepIndex);
      }
      this._draggingStepIndex = null;

      if (fromIdxStr !== '') {
        const fromIdx = parseInt(fromIdxStr, 10);
        if (Number.isInteger(fromIdx) && fromIdx >= 0 && fromIdx < engine.steps.length) {
          const target = insertAt !== null
            ? (insertAt > fromIdx ? insertAt - 1 : insertAt)
            : engine.steps.length - 1;
          const clamped = Math.max(0, Math.min(engine.steps.length - 1, target));
          if (clamped !== fromIdx) {
            engine.moveStep(fromIdx, clamped);
          }
        }
        return;
      }

      const eventType = ev.dataTransfer?.getData('application/x-luno-looper-event-type') || '';
      if (eventType) {
        const def = this._createDefaultStepForType(eventType);
        if (!def) {
          this._setStatus('Press L on the video to mark a segment first.');
          return;
        }
        const added = engine.addStep(def, insertAt);
        this.selectedStepId = added.id;
        this._setStatus(`Added ${LoopScriptEngine.STEP_TYPES[eventType]?.label || eventType} to Script!`);
        return;
      }

      const segId = ev.dataTransfer?.getData('application/x-luno-looper-segment') || '';
      if (segId) {
        const seg = this.looper.segments.getById(segId);
        if (seg) {
          const added = engine.addStep({
            type: 'segment',
            loopId: seg.id,
            loopName: seg.name,
            repeats: seg.repeatCount,
            playbackRate: seg.playbackRate !== 1 ? seg.playbackRate : null
          }, insertAt);
          this.selectedStepId = added.id;
          this._setStatus(`Dropped "${seg.name}" into Script!`);
        }
      }
    }

  _renderScriptTab() {
      const engine = this.looper.script;
      const segs = this.looper.segments.segments;
      const totalSec = this.computeScriptDurationSec();
      this._scriptCardRefs = new Map();

      const runBtn = makeElement('button', {
        className: 'lp-btn go',
        style: { flex: '1' },
        onclick: () => {
          if (engine.isRunning && engine.isPaused) engine.resume();
          else if (!engine.play(0)) this._setStatus('Add a segment or gap into the Script lane first!');
        }
      }, engine.isRunning && !engine.isPaused ? '● Running…' : (engine.isPaused ? '▶ Resume' : '▶ Run Script'));

      const pauseBtn = makeElement('button', {
        className: 'lp-btn sm',
        title: 'Pause / Resume Script',
        style: { display: engine.isRunning ? '' : 'none' },
        onclick: () => { if (engine.isPaused) engine.resume(); else engine.pause(); }
      }, engine.isPaused ? '▶' : '⏸');

      const stopBtn = makeElement('button', {
        className: 'lp-btn sm danger',
        title: 'Stop & Reset View',
        style: { display: engine.isRunning ? '' : 'none' },
        onclick: () => engine.stop({ pauseVideo: true })
      }, '⏹');

      const runControls = makeElement('div', { className: 'lp-row', style: { flexWrap: 'wrap' } }, [
        runBtn,
        pauseBtn,
        stopBtn,
        makeElement('button', { className: 'lp-btn sm', title: 'Previous step', onclick: () => engine.prevStep() }, '⏮'),
        makeElement('button', { className: 'lp-btn sm', title: 'Next step', onclick: () => engine.nextStep() }, '⏭')
      ]);

      const loopChk = makeElement('input', {
        type: 'checkbox',
        checked: engine.loopScript,
        onchange: (e) => { engine.loopScript = e.target.checked; this._scheduleAutoSave(); }
      });

      const totalSecEl = makeElement('span', { className: 'lp-card-meta', style: { marginLeft: '4px', color: '#7dd3fc' } },
        totalSec > 0 ? `· ⏱ ${totalSec.toFixed(1)}s` : ''
      );

      const statusLineEl = makeElement('div', { className: 'lp-script-now-text' }, 'Idle — click a card or ▶ Run Script');
      const overallProgFillEl = makeElement('div', { className: 'lp-script-prog-fill playhead' });
      const nowStrip = makeElement('div', { className: 'lp-script-now' }, [
        statusLineEl,
        makeElement('div', { className: 'lp-script-prog' }, [overallProgFillEl])
      ]);

      this._scriptControls = { runBtn, pauseBtn, stopBtn, totalSecEl, statusLineEl, overallProgFillEl };

      const modeRow = makeElement('div', { className: 'lp-row' }, [
        makeElement('label', { style: { display: 'inline-flex', alignItems: 'center', gap: '5px', fontSize: '11.5px', color: '#cbd5e1', cursor: 'pointer', flex: '1' } }, [
          loopChk, 'Loop', totalSecEl
        ]),
        makeElement('button', {
          className: 'lp-btn sm' + (this.scriptEditorMode === 'visual' ? ' active' : ''),
          onclick: () => { this.scriptEditorMode = 'visual'; this._renderSidebar(); }
        }, 'Queue'),
        makeElement('button', {
          className: 'lp-btn sm' + (this.scriptEditorMode === 'dsl' ? ' active' : ''),
          onclick: () => { this.scriptEditorMode = 'dsl'; this._renderSidebar(); }
        }, 'Text')
      ]);

      this._sidebarBodyEl.append(runControls, modeRow, nowStrip);

      if (this.scriptEditorMode === 'dsl') {
        const dslArea = makeElement('textarea', {
          className: 'lp-textarea',
          style: { minHeight: '230px' },
          placeholder: 'Intro\nzoom 2.2x @0.50,0.45 650ms\nVerse x2\nwait 2s hide\nBridge\nwait 2s | <h3>Your turn!</h3>'
        });
        dslArea.value = engine.toScriptText();

        const applyBtn = makeElement('button', {
          className: 'lp-btn pri',
          onclick: () => {
            engine.loadFromScriptText(dslArea.value);
            this._setStatus(`Applied ${engine.steps.length} script item(s).`);
            this.scriptEditorMode = 'visual';
            this._renderSidebar();
          }
        }, '✓ Apply Script Text');

        const dslHelp = makeElement('div', { className: 'lp-card-meta', style: { lineHeight: '1.45' } },
          'Commands: <Segment> [xN] [@speed] | wait <N>s [hide] | hide/show/toggle [ms] [mute] | zoom <S>x @<x>,<y> [ms] | zoom reset | speed <R>x | cue [Ns] | <HTML>'
        );
        this._sidebarBodyEl.append(dslHelp, dslArea, applyBtn);
        return;
      }

      const insertSmart = (def) => {
        const selIdx = this.selectedStepId ? engine.steps.findIndex(s => s.id === this.selectedStepId) : -1;
        const insertAt = selIdx >= 0 ? selIdx + 1 : null;
        const added = engine.addStep(def, insertAt);
        this.selectedStepId = added.id;
        return added;
      };

      const paletteChips = [
        { type: 'wait', icon: '⏸', label: 'Gap', bg: 'rgba(245, 158, 11, 0.16)', border: 'rgba(245, 158, 11, 0.55)', fg: '#fde68a' },
        { type: 'visibility', icon: '👁', label: 'Show/Hide', bg: 'rgba(168, 85, 247, 0.15)', border: 'rgba(168, 85, 247, 0.55)', fg: '#d8b4fe' },
        { type: 'zoom', icon: '🔍', label: 'Zoom', bg: 'rgba(16, 185, 129, 0.15)', border: 'rgba(16, 185, 129, 0.55)', fg: '#6ee7b7' },
        { type: 'speed', icon: '⚡', label: 'Speed', bg: 'rgba(56, 189, 248, 0.14)', border: 'rgba(56, 189, 248, 0.5)', fg: '#bae6fd' },
        { type: 'cue', icon: '💬', label: 'HTML Cue', bg: 'rgba(236, 72, 153, 0.14)', border: 'rgba(236, 72, 153, 0.5)', fg: '#f9a8d4' },
        { type: 'segment', icon: '🎬', label: 'Segment', bg: 'rgba(0, 242, 254, 0.13)', border: 'rgba(0, 242, 254, 0.5)', fg: '#7dd3fc' }
      ];

      const segQuickStrip = segs.length
        ? makeElement('div', { className: 'lp-seg-palette' }, segs.map((seg, i) => {
            const chip = makeElement('div', {
              draggable: 'true',
              className: 'lp-seg-chip',
              title: `Click to insert "${seg.name}" or drag into queue`,
              style: { '--seg-col': seg.color || '#00f2fe' },
              onclick: () => {
                this.selectedLoopId = seg.id;
                insertSmart({
                  type: 'segment',
                  loopId: seg.id,
                  loopName: seg.name,
                  repeats: seg.repeatCount,
                  playbackRate: seg.playbackRate !== 1 ? seg.playbackRate : null
                });
                this._setStatus(`Added "${seg.name}" to Script`);
              }
            }, [
              makeElement('span', { className: 'lp-swatch', style: { background: seg.color || '#00f2fe', width: '7px', height: '7px' } }),
              makeElement('span', {}, seg.name || `Loop ${i + 1}`)
            ]);
            chip.addEventListener('dragstart', (e) => {
              e.dataTransfer.setData('application/x-luno-looper-segment', seg.id);
              e.dataTransfer.setData('text/plain', seg.name || seg.id);
              e.dataTransfer.effectAllowed = 'copy';
            });
            return chip;
          }))
        : null;

      const paletteBox = makeElement('div', { className: 'lp-palette' }, [
        makeElement('div', { className: 'lp-palette-hdr' }, [
          makeElement('span', {}, '✨ Click or Drag to Add'),
          makeElement('div', { className: 'lp-row', style: { gap: '4px' } }, [
            segs.length ? makeElement('button', {
              className: 'lp-btn go xs',
              title: 'Append all timeline segments to script',
              onclick: () => {
                segs.forEach(s => engine.addStep({ type: 'segment', loopId: s.id, loopName: s.name, repeats: s.repeatCount }));
                this._setStatus(`Added ${segs.length} segments to Script!`);
              }
            }, '+ All') : null,
            engine.steps.length ? makeElement('button', {
              className: 'lp-btn xs danger',
              title: 'Clear all script steps',
              onclick: () => { engine.clearSteps(); this.selectedStepId = null; }
            }, 'Clear') : null
          ].filter(Boolean))
        ]),
        segQuickStrip,
        makeElement('div', { className: 'lp-palette-grid' }, paletteChips.map(chip => {
          const el = makeElement('div', {
            draggable: 'true',
            className: 'lp-pal-chip',
            title: `Click to insert or drag "${chip.label}" anywhere into the Script list`,
            style: { '--chip-bg': chip.bg, '--chip-border': chip.border, '--chip-fg': chip.fg },
            onclick: () => {
              const def = this._createDefaultStepForType(chip.type);
              if (!def) {
                this._setStatus('Press L on the video to create a segment first.');
                return;
              }
              const added = insertSmart(def);
              if (chip.type === 'zoom' || chip.type === 'visibility') this.previewStep(added);
            }
          }, [makeElement('span', {}, chip.icon), makeElement('span', {}, chip.label)]);

          el.addEventListener('dragstart', (e) => {
            e.dataTransfer.setData('application/x-luno-looper-event-type', chip.type);
            e.dataTransfer.setData('text/plain', chip.label);
            e.dataTransfer.effectAllowed = 'copy';
          });
          return el;
        }))
      ].filter(Boolean));

      const dropZone = makeElement('div', { className: 'lp-script-dropzone' });
      const clearDropHints = () => {
        dropZone.querySelectorAll('.drop-before, .drop-after').forEach(el => el.classList.remove('drop-before', 'drop-after'));
      };

      dropZone.addEventListener('dragover', (e) => {
        e.preventDefault();
        if (e.dataTransfer) {
          e.dataTransfer.dropEffect = this._draggingStepIndex != null ? 'move' : 'copy';
        }
        clearDropHints();
        dropZone.classList.add('drag-over');
      });
      dropZone.addEventListener('dragleave', (e) => {
        if (e.relatedTarget && dropZone.contains(e.relatedTarget)) return;
        dropZone.classList.remove('drag-over');
      });
      dropZone.addEventListener('drop', (e) => {
        clearDropHints();
        dropZone.classList.remove('drag-over');
        this._handleDropIntoScript(e, null);
      });

      if (!engine.steps.length) {
        dropZone.appendChild(makeElement('div', { className: 'lp-cue-empty', style: { padding: '22px 10px', textAlign: 'center' } },
          'Click any segment or event block above (or drag it here) to build your script!'
        ));
      } else {
        engine.steps.forEach((step, idx) => {
          dropZone.appendChild(this._renderScriptCard(step, idx, engine, dropZone));
        });
      }

      this._sidebarBodyEl.append(paletteBox, dropZone);

      const selStep = engine.steps.find(s => s.id === this.selectedStepId) || null;
      if (selStep) {
        this._sidebarBodyEl.appendChild(this._renderStepInspector(selStep, engine, segs));
      }
    }

  _renderLoopsTab() {
      const segs = this.looper.segments.segments;
      const engine = this.looper.script;
      this._loopCardRefs = new Map();

      const note = makeElement('div', { className: 'lp-card-meta', style: { lineHeight: '1.4' } },
        'Click any segment to jump the video & highlight its timeline popover, or drag it into Script.'
      );
      const listEl = makeElement('div', { className: 'lp-list' });

      if (!segs.length) {
        listEl.appendChild(makeElement('div', { className: 'lp-cue-empty' }, 'No segments yet. Press L while watching to grab one.'));
      } else {
        segs.forEach((seg, idx) => {
          const livePill = makeElement('span', { className: 'lp-live-pill', style: { display: 'none' } }, '');
          const progFill = makeElement('div', { className: 'lp-card-prog-fill' });
          const progTrack = makeElement('div', { className: 'lp-card-prog' }, [progFill]);

          const stepNums = [];
          engine?.steps?.forEach((st, si) => {
            if (st.type === 'segment' && engine.resolveStepSegment(st)?.id === seg.id) stepNums.push(si + 1);
          });

          const card = makeElement('div', {
            draggable: 'true',
            className: 'lp-card' + (seg.id === this.selectedLoopId ? ' selected' : ''),
            style: { '--card-accent': seg.color || '#00f2fe' },
            onclick: () => {
              this.syncSelectionToSegment(seg.id, {
                seek: true,
                play: false,
                openPopover: true,
                highlightPopover: true
              });
            }
          }, [
            makeElement('div', { className: 'lp-row' }, [
              makeElement('span', { className: 'lp-grip', title: 'Drag to Script' }, '⋮⋮'),
              makeElement('span', { className: 'lp-swatch', style: { background: seg.color } }),
              makeElement('span', { className: 'lp-card-name' }, seg.name || `Loop ${idx + 1}`),
              stepNums.length ? makeElement('span', {
                className: 'lp-type-pill',
                title: `Used in Script step(s) ${stepNums.map(n => '#' + n).join(', ')}`
              }, stepNums.map(n => `#${n}`).join(',')) : null,
              makeElement('span', {
                className: 'lp-card-meta',
                title: `${Looper.formatTime(seg.start)}–${Looper.formatTime(seg.end)} (${seg.duration.toFixed(2)}s)`,
                style: { color: '#7dd3fc', whiteSpace: 'nowrap' }
              }, `${seg.duration.toFixed(1)}s${seg.repeatCount > 1 ? ` ×${seg.repeatCount}` : ''}`),
              livePill,
              makeElement('button', {
                className: 'lp-btn sm go', title: 'Add to Script',
                onclick: (e) => {
                  e.stopPropagation();
                  this.looper.script.addStep({ type: 'segment', loopId: seg.id, loopName: seg.name, repeats: seg.repeatCount });
                  this._switchTab('script');
                }
              }, '+Script')
            ].filter(Boolean)),
            progTrack
          ]);
          card.addEventListener('dragstart', (ev) => {
            ev.dataTransfer.setData('application/x-luno-looper-segment', seg.id);
            ev.dataTransfer.setData('text/plain', seg.name || seg.id);
            ev.dataTransfer.effectAllowed = 'copy';
          });
          this._loopCardRefs.set(seg.id, { card, livePill, progFill });
          listEl.appendChild(card);
        });
      }

      this._sidebarBodyEl.append(note, listEl);
      this._syncPlaybackIndicators('render-loops');
      this._syncLiveProgress();
    }
  exportProject() {
    return this.looper.exportProject({ videoName: this.videoMeta.name || '' });
  }

  importProject(data, opts = {}) {
    const ok = this.looper.importProject(data);
    this.selectedLoopId = this.looper.segments.segments[0]?.id || null;
    this.selectedStepId = this.looper.script.steps[0]?.id || null;
    this._renderSidebar();
    if (!opts.skipSave) this._scheduleAutoSave();
    return ok;
  }

  _openProjectDialog() {
    const jsonStr = JSON.stringify(this.exportProject(), null, 2);
    const jsonArea = makeElement('textarea', { className: 'lp-textarea', style: { minHeight: '190px', fontSize: '11px' } });
    jsonArea.value = jsonStr;

    const embedSnippet = [
      'await LunoLoader.lazyLoad([',
      '  "Looper/js/VideoSegment.js", "Looper/js/SegmentManager.js",',
      '  "Looper/js/LoopScriptEngine.js", "Looper/js/VideoController.js",',
      '  "Looper/js/TimelineUI.js", "Looper/js/LooperKeystrokeHandler.js",',
      '  "Looper/js/VideoLooper.js"',
      ']);',
      'const looper = VideoLooper.mount(myVideoEl, {',
      '  embedded: true, timelineContainer: myTimelineDiv,',
      '  onCueChange: (cue) => { myCueDiv.innerHTML = cue.html; }',
      '});',
      'looper.importProject(projectJson);',
      'looper.script.play(0);'
    ].join('\n');

    const status = makeElement('div', { className: 'lp-card-meta', style: { color: '#7ee787' } }, 'Auto-saved in IndexedDB');

    const body = makeElement('div', { style: { display: 'flex', flexDirection: 'column', gap: '8px' } }, [
      makeElement('div', { className: 'lp-row', style: { flexWrap: 'wrap' } }, [
        makeElement('button', {
          className: 'lp-btn pri sm',
          onclick: () => {
            const blob = new Blob([jsonArea.value], { type: 'application/json' });
            const a = document.createElement('a');
            a.href = URL.createObjectURL(blob);
            a.download = (this.videoMeta.name ? this.videoMeta.name.replace(/\.[^.]+$/, '') : 'looper-project') + '.looper.json';
            a.click();
            setTimeout(() => URL.revokeObjectURL(a.href), 1500);
            status.textContent = '✓ Downloaded project JSON';
          }
        }, '⬇️ Download'),
        makeElement('button', { className: 'lp-btn sm', onclick: () => this._projectFileInput.click() }, '📂 Load File'),
        makeElement('button', {
          className: 'lp-btn go sm',
          onclick: () => {
            try { this.importProject(JSON.parse(jsonArea.value)); status.textContent = '✓ Applied JSON'; }
            catch (err) { status.textContent = '❌ Invalid JSON: ' + err.message; }
          }
        }, '✓ Apply'),
        makeElement('button', {
          className: 'lp-btn sm',
          onclick: () => { navigator.clipboard?.writeText?.(embedSnippet).catch(() => {}); status.textContent = '📋 Copied embed snippet!'; }
        }, '📋 Embed Code'),
        makeElement('button', {
          className: 'lp-btn sm danger',
          onclick: async () => {
            if (typeof LooperStore !== 'undefined') await LooperStore.clearSession();
            status.textContent = '🗑️ Cleared saved IndexedDB session';
          }
        }, '🗑️ Clear DB')
      ]),
      jsonArea,
      status
    ]);

    UITools.makeDialog({ env: this.env, title: 'Project JSON, IndexedDB & Embed API', contentElement: body, size: [520, 350] });
  }

  async switchView(viewName) {
    this.activeView = viewName;
    const isDocs = viewName === 'docs';
    this._stageNavBtn.classList.toggle('active', !isDocs);
    this._docsNavBtn.classList.toggle('active', isDocs);
    this._workspaceEl.style.display = isDocs ? 'none' : 'grid';
    this._docsStageEl.style.display = isDocs ? 'block' : 'none';
    if (isDocs) await this._ensureLivingDocsMounted();
  }

  async _ensureLivingDocsMounted() {
    if (this._reader) return;
    this._docsStageEl.innerHTML = '<div style="padding:2rem;text-align:center;color:#00f2fe;font-family:monospace;">⚡ Loading Living Documentation...</div>';
    if (typeof LunoLoader !== 'undefined' && typeof LunoLoader.ensureDocsLoaded === 'function') {
      await LunoLoader.ensureDocsLoaded();
    }
    this._docsStageEl.innerHTML = '';
    if (typeof DocumentReader === 'undefined' || typeof LooperDocs === 'undefined') {
      this._docsStageEl.innerHTML = '<div style="padding:1.5rem;color:#ff7b72;font-family:monospace;">DocumentReader unavailable.</div>';
      return;
    }
    this._reader = new DocumentReader({
      container: this._docsStageEl,
      embedded: true,
      brandTitle: 'Looper Docs',
      brandIcon: '🔁',
      dossierId: 'Looper',
      pages: [{ id: 'overview', title: '📖 Looper Studio & Engine', docClass: () => globalThis.LooperDocs }],
      itemNotes: globalThis.CadPlanItemNotes || null,
      itemNotesClass: globalThis.CadPlanItemNotes || null,
      editorClass: globalThis.CadPlanDocumentEditor || null
    });
    await this._reader.init();
  }

  getLunoAppInfo() {
    return {
      name: 'Looper',
      activeView: this.activeView,
      activeTab: this.activeTab,
      videoName: this.videoMeta.name || null,
      loopCount: this.looper?.segments?.segments?.length || 0,
      stepCount: this.looper?.script?.steps?.length || 0,
      hasIndexedDbStore: typeof LooperStore !== 'undefined' && LooperStore.isSupported()
    };
  }

  destroy() {
      if (this.captureMode) {
        try { this.exitCaptureMode(); } catch (_) {}
      }
      this._cancelCaptureCountdown();
      if (this._captureHideBarTimer) { clearTimeout(this._captureHideBarTimer); this._captureHideBarTimer = 0; }
      if (this._saveTimer) { clearTimeout(this._saveTimer); this._saveTimer = 0; }
      if (this._timeInterval) { clearInterval(this._timeInterval); this._timeInterval = null; }
      for (const fn of this._cleanupFns.splice(0)) { try { fn(); } catch (_) {} }
      if (this.looper) { try { this.looper.destroy(); } catch (_) {} this.looper = null; }
      if (this.videoMeta.isObjectUrl && this.videoMeta.url) { try { URL.revokeObjectURL(this.videoMeta.url); } catch (_) {} }
      if (this._reader) { try { this._reader.destroy?.(); } catch (_) {} this._reader = null; }
      if (this.rootElement?.parentElement) this.rootElement.parentElement.removeChild(this.rootElement);
      this.rootElement = null;
    }
  computeScriptDurationSec() {
      const engine = this.looper?.script;
      if (!engine || !engine.steps.length) return 0;
      let total = 0;
      let pendingNeg = 0;
      let activeRate = 1;
      for (const step of engine.steps) {
        if (step.type === 'wait') {
          const s = Number(step.seconds) || 0;
          if (s < 0) pendingNeg += Math.abs(s);
          else total += s;
        } else if (step.type === 'speed') {
          activeRate = Math.max(0.25, Number(step.rate) || 1);
        } else if (step.type === 'zoom') {
          if (step.waitForAnim && step.durationMs > 0) total += step.durationMs / 1000;
        } else if (step.type === 'cue') {
          if (step.holdSec > 0) total += step.holdSec;
        } else if (step.type === 'segment') {
          const seg = engine.resolveStepSegment(step);
          if (!seg) continue;
          const rate = step.playbackRate
            || (seg.playbackRate && seg.playbackRate !== 1 ? seg.playbackRate : null)
            || activeRate
            || 1;
          const reps = step.repeats || seg.repeatCount || 1;
          const firstLen = Math.max(0.1, seg.duration - pendingNeg);
          pendingNeg = 0;
          const totalSegSec = firstLen + Math.max(0, reps - 1) * seg.duration;
          total += totalSegSec / Math.max(0.25, rate);
          if (step.delayAfter > 0) total += step.delayAfter;
        }
      }
      return Number(total.toFixed(2));
    }
  _openShortcutsDialog() {
      const rows = [
        ['L', 'Add / extend segment at playhead (±2s, auto-merges)'],
        ['W / N', 'Wider (1.5×) / Narrower current segment'],
        ['T', 'Trim nearest segment edge to playhead'],
        ['P', 'Pause / resume active segment looping'],
        ['Space', 'Play / Pause video (or active script)'],
        ['J', 'Jump to next segment'],
        ['C', 'Clear current segment'],
        ['1 – 9, 0', 'Set repeat count (0 = 10×)'],
        ['← / →', 'Step 1 frame backward / forward'],
        ['Q / R', 'Scrub backward / forward'],
        ['↑ / ↓ / V', 'Volume nudge / Volume mode (0–9)'],
        ['Hover + Wheel', 'Fine-tune hovered edge (±0.25s)'],
        ['Shift + Wheel', 'Ultra-fine frame-by-frame edge trim (±1/30s)'],
        ['Ctrl + Wheel', 'Fast edge trim (±1.0s)']
      ];
      const grid = makeElement('div', {
        style: { display: 'grid', gridTemplateColumns: '112px 1fr', gap: '6px 10px', fontSize: '12px', alignItems: 'center' }
      }, rows.flatMap(([k, d]) => [
        makeElement('span', {
          style: {
            fontFamily: 'ui-monospace, monospace', fontWeight: '800', fontSize: '11px',
            color: '#00f2fe', background: '#070b12', border: '1px solid #30363d',
            borderRadius: '5px', padding: '2px 7px', textAlign: 'center'
          }
        }, k),
        makeElement('span', { style: { color: '#cbd5e1' } }, d)
      ]));

      UITools.makeDialog({
        env: this.env,
        title: '⌨️ Looper Keyboard & Wheel Shortcuts',
        contentElement: grid,
        size: [430, 390]
      });
    }

  _applyStageVisualState(vs) {
      if (!this._videoTransformEl) return;
      const state = vs || this._previewVisualState || this.looper?.script?.visualState || {
        videoVisible: true,
        visibilityFadeMs: 300,
        zoom: { scale: 1, x: 0.5, y: 0.5, durationMs: 450, easing: 'cubic-bezier(0.22, 1, 0.36, 1)' }
      };

      const isPicking = Boolean(this._zoomPickerStepId);
      const z = state.zoom || { scale: 1, x: 0.5, y: 0.5, durationMs: 450, easing: 'cubic-bezier(0.22, 1, 0.36, 1)' };
      const scale = isPicking ? 1 : Math.max(1, Math.min(6, Number(z.scale) || 1));
      const x = Math.max(0, Math.min(1, Number(z.x ?? 0.5)));
      const y = Math.max(0, Math.min(1, Number(z.y ?? 0.5)));
      const dur = isPicking ? 220 : Math.max(0, Number(z.durationMs) || 0);
      const easing = z.easing || 'cubic-bezier(0.22, 1, 0.36, 1)';
      const fadeMs = Math.max(0, Number(state.visibilityFadeMs ?? 300));

      const maxShift = 50 * (scale - 1);
      const txPct = Math.max(-maxShift, Math.min(maxShift, -100 * scale * (x - 0.5)));
      const tyPct = Math.max(-maxShift, Math.min(maxShift, -100 * scale * (y - 0.5)));

      this._videoTransformEl.style.transition = `transform ${dur}ms ${easing}, opacity ${fadeMs}ms ease`;
      this._videoTransformEl.style.transform = scale <= 1.001
        ? 'translate(0%, 0%) scale(1)'
        : `translate(${txPct.toFixed(2)}%, ${tyPct.toFixed(2)}%) scale(${scale})`;

      const visible = isPicking ? true : (state.videoVisible !== false);
      this._videoTransformEl.style.opacity = visible ? '1' : '0';
      this._videoTransformEl.style.pointerEvents = visible ? 'auto' : 'none';

      const inWaitCurtain = Boolean(this.looper?.script?.isRunning && this.looper.script.isWaitingGap && this.looper.script.hideVideoActive);
      this._hiddenStageCenterEl?.classList.toggle('visible', !visible && !inWaitCurtain);
      this._hiddenStagePillEl?.classList.toggle('visible', !visible && !inWaitCurtain);
      if (this._zoomStagePillEl && this._zoomPillTextEl) {
        const zoomed = scale > 1.01;
        this._zoomStagePillEl.classList.toggle('visible', zoomed);
        if (zoomed) {
          this._zoomPillTextEl.textContent = `🔍 ${scale.toFixed(1)}× (${Math.round(x * 100)}%,${Math.round(y * 100)}%)`;
        }
      }
    }

  resetStageVisualPreview({ resetZoomOnly = false, resetVisibilityOnly = false } = {}) {
      const base = this._previewVisualState
        ? { ...this._previewVisualState, zoom: { ...this._previewVisualState.zoom } }
        : { ...(this.looper?.script?.visualState || LoopScriptEngine.getDefaultVisualState()), zoom: { ...(this.looper?.script?.visualState?.zoom || { scale: 1, x: 0.5, y: 0.5, durationMs: 400, easing: 'ease-out' }) } };

      if (!resetVisibilityOnly) {
        base.zoom = { scale: 1, x: 0.5, y: 0.5, durationMs: 400, easing: 'cubic-bezier(0.22, 1, 0.36, 1)' };
        if (this.looper?.script?.visualState) this.looper.script.visualState.zoom = { ...base.zoom };
      }
      if (!resetZoomOnly) {
        base.videoVisible = true;
        base.visibilityFadeMs = 250;
        if (this.looper?.script?.visualState) this.looper.script.visualState.videoVisible = true;
      }

      this._previewVisualState = base;
      this._applyStageVisualState(base);
    }

  previewStep(stepOrId) {
      const engine = this.looper?.script;
      if (!engine) return;
      const step = typeof stepOrId === 'string'
        ? engine.steps.find(s => s.id === stepOrId)
        : stepOrId;
      if (!step) return;

      if (step.type === 'segment') {
        const idx = engine.steps.indexOf(step);
        if (idx >= 0) engine.play(idx);
        return;
      }

      const base = this._previewVisualState
        ? { ...this._previewVisualState, zoom: { ...this._previewVisualState.zoom } }
        : LoopScriptEngine.getDefaultVisualState();

      if (step.type === 'zoom') {
        base.zoom = {
          scale: step.scale ?? 1,
          x: step.x ?? 0.5,
          y: step.y ?? 0.5,
          durationMs: step.durationMs ?? 550,
          easing: step.easing || 'cubic-bezier(0.22, 1, 0.36, 1)'
        };
        this._previewVisualState = base;
        this._applyStageVisualState(base);
        this._setStatus(step.scale <= 1.01
          ? `🔍 Previewed Zoom Reset (${step.durationMs}ms)`
          : `🔍 Previewed ${step.scale}× zoom at (${Math.round(step.x * 100)}%, ${Math.round(step.y * 100)}%)`);
      } else if (step.type === 'visibility') {
        base.videoVisible = step.mode === 'toggle' ? !base.videoVisible : (step.mode === 'show');
        base.visibilityFadeMs = step.fadeMs ?? 300;
        this._previewVisualState = base;
        this._applyStageVisualState(base);
        this._setStatus(`👁 Previewed video ${base.videoVisible ? 'SHOW' : 'HIDE'} (${base.visibilityFadeMs}ms)`);
      } else if (step.type === 'speed') {
        if (this.looper?.video?.currentVideo) {
          this.looper.video.currentVideo.playbackRate = step.rate || 1;
          this._syncTransportUI();
        }
        this._setStatus(`⚡ Previewed playback speed ${step.rate}×`);
      } else if (step.type === 'cue') {
        this._renderCueStage({ mode: 'script', step, html: step.html, title: 'Cue Preview' });
        this._setStatus('💬 Previewed HTML cue below video');
      }
    }

  startZoomTargetPicker(stepId) {
      const step = this.looper?.script?.steps?.find(s => s.id === stepId && s.type === 'zoom');
      if (!step || !this._zoomPickerEl) return;
      this._zoomPickerStepId = stepId;
      if (this._zoomReticleEl) {
        this._zoomReticleEl.style.left = `${(step.x ?? 0.5) * 100}%`;
        this._zoomReticleEl.style.top = `${(step.y ?? 0.5) * 100}%`;
      }
      this._zoomPickerEl.classList.add('active');
      this._applyStageVisualState(this._previewVisualState || this.looper?.script?.visualState);
      this._setStatus('🎯 Click anywhere on the video frame to pick the zoom coordinate (Esc to cancel)');
    }

  stopZoomTargetPicker() {
      this._zoomPickerStepId = null;
      this._zoomPickerEl?.classList.remove('active');
      this._applyStageVisualState(this._previewVisualState || this.looper?.script?.visualState);
    }

  _createDefaultStepForType(eventType) {
        const segs = this.looper?.segments?.segments || [];
        if (eventType === 'wait') {
          return { type: 'wait', seconds: 2, hideVideo: true };
        }
        if (eventType === 'visibility') {
          const steps = this.looper?.script?.steps || [];
          let lastVis = null;
          for (let i = steps.length - 1; i >= 0; i--) {
            if (steps[i].type === 'visibility') { lastVis = steps[i]; break; }
          }
          const mode = lastVis && lastVis.mode === 'hide' ? 'show' : 'hide';
          return { type: 'visibility', mode, fadeMs: 350, muteAudio: false };
        }
        if (eventType === 'zoom') {
          const steps = this.looper?.script?.steps || [];
          let lastZoom = null;
          for (let i = steps.length - 1; i >= 0; i--) {
            if (steps[i].type === 'zoom') { lastZoom = steps[i]; break; }
          }
          if (lastZoom && lastZoom.scale > 1.05) {
            return { type: 'zoom', scale: 1, x: 0.5, y: 0.5, durationMs: 550 };
          }
          return { type: 'zoom', scale: 2.0, x: 0.5, y: 0.5, durationMs: 650 };
        }
        if (eventType === 'speed') {
          return { type: 'speed', rate: 0.75 };
        }
        if (eventType === 'cue') {
          return { type: 'cue', holdSec: 0, html: '<h3>📌 Focus Cue</h3><p>Watch closely here!</p>' };
        }
        const defSeg = (this.selectedLoopId && this.looper.segments.getById(this.selectedLoopId)) || segs[0] || null;
        if (!defSeg) return null;
        return {
          type: 'segment',
          loopId: defSeg.id,
          loopName: defSeg.name,
          repeats: defSeg.repeatCount,
          playbackRate: defSeg.playbackRate !== 1 ? defSeg.playbackRate : null
        };
      }

  _renderScriptCard(step, idx, engine, dropZone) {
      const isRunningThis = engine.isRunning && engine.currentStepIndex === idx;
      const isSel = step.id === this.selectedStepId;
      const seg = step.type === 'segment' ? engine.resolveStepSegment(step) : null;
      const isPlayheadThis = Boolean(!engine.isRunning && seg && this._activePlayheadSegId === seg.id);
      const isLinkedSelected = Boolean(this.selectedLoopId && seg && seg.id === this.selectedLoopId && !isSel && !isRunningThis);

      const typeClsMap = {
        segment: '',
        wait: ' wait-card',
        visibility: ' vis-card',
        zoom: ' zoom-card',
        speed: ' speed-card',
        cue: ' cue-card'
      };

      const card = makeElement('div', {
        draggable: 'true',
        className: 'lp-card'
          + (typeClsMap[step.type] || '')
          + (isRunningThis ? ' running' : (isSel ? ' selected' : ''))
          + (isPlayheadThis ? ' playhead-active' : '')
          + (isLinkedSelected ? ' linked-segment' : ''),
        onclick: () => {
          this.selectedStepId = step.id;
          if (step.type === 'segment') {
            const targetSeg = engine.resolveStepSegment(step);
            if (targetSeg) {
              if (engine.isRunning && !engine.isPaused) {
                this.selectedLoopId = targetSeg.id;
                engine.jumpToStep(idx);
                if (!this.captureMode) {
                  this.looper.timeline?.syncPopoverToSegment?.(targetSeg, { openIfHidden: true, pin: true, highlight: true });
                }
                this._renderSidebar();
                return;
              }
              if (engine.isRunning && engine.isPaused) {
                engine.currentStepIndex = idx;
                engine.currentRepeatIndex = 0;
              }
              this.syncSelectionToSegment(targetSeg.id, {
                stepId: step.id,
                seek: true,
                play: false,
                openPopover: true,
                highlightPopover: true
              });
              return;
            }
          }
          this._renderSidebar();
        }
      });

      card.addEventListener('mousedown', (e) => {
        if (e.target.closest('input, select, textarea, button')) {
          card.setAttribute('draggable', 'false');
          const restore = () => {
            if (card.isConnected) card.setAttribute('draggable', 'true');
            window.removeEventListener('mouseup', restore);
          };
          window.addEventListener('mouseup', restore);
        } else {
          card.setAttribute('draggable', 'true');
        }
      });

      card.addEventListener('dragstart', (e) => {
        if (e.target && e.target !== card && e.target.closest('input, select, textarea, button')) {
          e.preventDefault();
          return;
        }
        this._draggingStepIndex = idx;
        e.dataTransfer.setData('application/x-luno-looper-step-index', String(idx));
        e.dataTransfer.setData('text/plain', String(idx));
        e.dataTransfer.effectAllowed = 'move';
        requestAnimationFrame(() => { if (card.isConnected) card.classList.add('dragging'); });
      });

      card.addEventListener('dragend', () => {
        this._draggingStepIndex = null;
        dropZone.classList.remove('drag-over');
        dropZone.querySelectorAll('.dragging, .drop-before, .drop-after').forEach(el => {
          el.classList.remove('dragging', 'drop-before', 'drop-after');
        });
      });

      card.addEventListener('dragover', (e) => {
        e.preventDefault();
        e.stopPropagation();
        if (e.dataTransfer) {
          e.dataTransfer.dropEffect = this._draggingStepIndex != null ? 'move' : 'copy';
        }
        dropZone.classList.remove('drag-over');
        dropZone.querySelectorAll('.drop-before, .drop-after').forEach(el => {
          if (el !== card) el.classList.remove('drop-before', 'drop-after');
        });
        if (this._draggingStepIndex === idx) {
          card.classList.remove('drop-before', 'drop-after');
          return;
        }
        const rect = card.getBoundingClientRect();
        const isAfter = e.clientY > rect.top + rect.height * 0.5;
        card.classList.toggle('drop-after', isAfter);
        card.classList.toggle('drop-before', !isAfter);
      });

      card.addEventListener('dragleave', (e) => {
        if (e.relatedTarget && card.contains(e.relatedTarget)) return;
        card.classList.remove('drop-before', 'drop-after');
      });

      card.addEventListener('drop', (e) => {
        e.preventDefault();
        e.stopPropagation();
        const rect = card.getBoundingClientRect();
        const isAfter = e.clientY > rect.top + rect.height * 0.5;
        dropZone.classList.remove('drag-over');
        dropZone.querySelectorAll('.dragging, .drop-before, .drop-after').forEach(el => {
          el.classList.remove('dragging', 'drop-before', 'drop-after');
        });
        this._handleDropIntoScript(e, isAfter ? idx + 1 : idx);
      });

      const livePill = makeElement('span', {
        className: 'lp-live-pill' + (isPlayheadThis && !isRunningThis ? ' playhead' : ''),
        style: { display: (isRunningThis || isPlayheadThis) ? 'inline-flex' : 'none' }
      }, isRunningThis ? '▶' : (isPlayheadThis ? '● Here' : ''));

      const progFill = makeElement('div', { className: 'lp-card-prog-fill' });
      const progTrack = makeElement('div', { className: 'lp-card-prog' }, [progFill]);

      this._scriptCardRefs.set(step.id, { card, livePill, progFill });

      const playFromBtn = makeElement('button', {
        className: 'lp-btn xs go',
        title: 'Play script from here',
        onclick: (e) => {
          e.stopPropagation();
          this.selectedStepId = step.id;
          engine.play(idx);
        }
      }, '▶');

      const dupBtn = makeElement('button', {
        className: 'lp-btn xs',
        title: 'Duplicate step',
        onclick: (e) => {
          e.stopPropagation();
          const added = engine.addStep({ ...step, id: undefined }, idx + 1);
          this.selectedStepId = added.id;
        }
      }, '⧉');

      const delBtn = makeElement('button', {
        className: 'lp-btn xs danger',
        title: 'Remove step',
        onclick: (e) => {
          e.stopPropagation();
          if (this.selectedStepId === step.id) this.selectedStepId = null;
          engine.removeStep(step.id);
        }
      }, '✕');

      const grip = makeElement('span', { className: 'lp-grip', title: 'Drag up/down to reorder' }, '⋮⋮');
      const stepNum = makeElement('span', {
        style: {
          fontFamily: 'ui-monospace, monospace',
          fontSize: '10px',
          fontWeight: '700',
          color: '#64748b',
          minWidth: '14px',
          textAlign: 'right',
          flexShrink: '0'
        }
      }, `${idx + 1}.`);

      if (step.type === 'wait') {
        const secIn = makeElement('input', {
          type: 'number', step: '0.5', min: '0', max: '300', className: 'lp-inline-num',
          value: String(step.seconds),
          onclick: (e) => e.stopPropagation(),
          oninput: (e) => {
            const v = parseFloat(e.target.value);
            if (Number.isFinite(v)) {
              step.seconds = Math.max(-30, Math.min(300, v));
              if (this._scriptControls?.totalSecEl) {
                const t = this.computeScriptDurationSec();
                this._scriptControls.totalSecEl.textContent = t > 0 ? `· ⏱ ${t.toFixed(1)}s` : '';
              }
            }
          },
          onchange: (e) => engine.updateStep(step.id, { seconds: parseFloat(e.target.value) })
        });
        const hideBtn = makeElement('button', {
          className: 'lp-btn xs' + (step.hideVideo ? ' warn' : ''),
          title: 'Toggle Blank screen vs Hold current frame during gap',
          onclick: (e) => { e.stopPropagation(); engine.updateStep(step.id, { hideVideo: !step.hideVideo }); }
        }, step.hideVideo ? '🙈 Blank' : '⏸ Hold');

        card.append(
          makeElement('div', { className: 'lp-row' }, [
            grip,
            stepNum,
            makeElement('span', { className: 'lp-type-pill' }, step.seconds < 0 ? '⏩ Overlap' : '⏸ Gap'),
            secIn,
            makeElement('span', { className: 'lp-card-meta' }, 's'),
            livePill,
            makeElement('div', { className: 'lp-spacer' }),
            hideBtn,
            playFromBtn,
            dupBtn,
            delBtn
          ]),
          progTrack
        );
        return card;
      }

      if (step.type === 'visibility') {
        const modeLabel = step.mode === 'hide' ? '🙈 Hide' : (step.mode === 'show' ? '👁 Show' : '⇄ Toggle');
        const cycleBtn = makeElement('button', {
          className: 'lp-btn xs purple',
          title: 'Click to cycle Hide / Show / Toggle',
          onclick: (e) => {
            e.stopPropagation();
            const order = ['hide', 'show', 'toggle'];
            const next = order[(order.indexOf(step.mode) + 1) % order.length];
            engine.updateStep(step.id, { mode: next });
          }
        }, modeLabel);

        const prevBtn = makeElement('button', {
          className: 'lp-btn xs',
          title: 'Preview visibility effect on stage',
          onclick: (e) => { e.stopPropagation(); this.previewStep(step); }
        }, '👁');

        card.append(
          makeElement('div', { className: 'lp-row' }, [
            grip,
            stepNum,
            makeElement('span', { className: 'lp-type-pill' }, 'Visibility'),
            cycleBtn,
            makeElement('span', { className: 'lp-card-meta' }, `${step.fadeMs}ms`),
            livePill,
            makeElement('div', { className: 'lp-spacer' }),
            prevBtn,
            playFromBtn,
            dupBtn,
            delBtn
          ]),
          progTrack
        );
        return card;
      }

      if (step.type === 'zoom') {
        const isReset = step.scale <= 1.01;
        const pickBtn = makeElement('button', {
          className: 'lp-btn xs emerald',
          title: 'Pick target coordinate directly on video',
          onclick: (e) => { e.stopPropagation(); this.selectedStepId = step.id; this.startZoomTargetPicker(step.id); }
        }, '🎯');
        const prevBtn = makeElement('button', {
          className: 'lp-btn xs',
          title: 'Preview zoom animation on stage',
          onclick: (e) => { e.stopPropagation(); this.previewStep(step); }
        }, '👁');

        card.append(
          makeElement('div', { className: 'lp-row' }, [
            grip,
            stepNum,
            makeElement('span', { className: 'lp-type-pill' }, isReset ? '🔍 Reset' : `🔍 ${step.scale}×`),
            makeElement('span', { className: 'lp-card-name', style: { fontSize: '11.5px', color: '#a7f3d0' } },
              isReset ? 'Full View (1×)' : `@(${Math.round(step.x * 100)}%, ${Math.round(step.y * 100)}%)`
            ),
            livePill,
            pickBtn,
            prevBtn,
            playFromBtn,
            dupBtn,
            delBtn
          ]),
          progTrack
        );
        return card;
      }

      if (step.type === 'speed') {
        const rateSel = makeElement('select', {
          className: 'lp-select',
          style: { width: '68px', padding: '2px 4px', fontSize: '11px' },
          onclick: (e) => e.stopPropagation(),
          onchange: (e) => engine.updateStep(step.id, { rate: parseFloat(e.target.value) })
        }, [0.5, 0.75, 1, 1.25, 1.5, 2].map(v => {
          const opt = makeElement('option', { value: String(v) }, `${v}×`);
          if (Math.abs(step.rate - v) < 0.01) opt.selected = true;
          return opt;
        }));
        if (![0.5, 0.75, 1, 1.25, 1.5, 2].some(v => Math.abs(step.rate - v) < 0.01)) {
          const customOpt = makeElement('option', { value: String(step.rate), selected: true }, `${step.rate}×`);
          rateSel.appendChild(customOpt);
        }

        card.append(
          makeElement('div', { className: 'lp-row' }, [
            grip,
            stepNum,
            makeElement('span', { className: 'lp-type-pill' }, '⚡ Speed'),
            rateSel,
            livePill,
            makeElement('div', { className: 'lp-spacer' }),
            playFromBtn,
            dupBtn,
            delBtn
          ]),
          progTrack
        );
        return card;
      }

      if (step.type === 'cue') {
        const plain = String(step.html || '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim() || 'HTML Cue';
        card.append(
          makeElement('div', { className: 'lp-row' }, [
            grip,
            stepNum,
            makeElement('span', { className: 'lp-type-pill' }, '💬 Cue'),
            makeElement('span', { className: 'lp-card-name', style: { fontSize: '11.5px', color: '#fbcfe8' } }, plain),
            step.holdSec > 0 ? makeElement('span', { className: 'lp-card-meta' }, `${step.holdSec}s`) : null,
            livePill,
            makeElement('button', {
              className: 'lp-btn xs',
              title: 'Preview HTML cue',
              onclick: (e) => { e.stopPropagation(); this.previewStep(step); }
            }, '👁'),
            playFromBtn,
            dupBtn,
            delBtn
          ].filter(Boolean)),
          progTrack
        );
        return card;
      }

      const label = seg?.name || step.loopName || 'Missing Segment';
      const reps = step.repeats || seg?.repeatCount || 1;
      const rate = step.playbackRate || seg?.playbackRate || 1;
      const durSec = seg ? seg.duration : 0;
      const effSec = seg ? (durSec * reps) / Math.max(0.25, rate) : 0;
      const metaText = seg
        ? `${durSec.toFixed(1)}s${reps > 1 ? ` ×${reps}` : ''}${rate !== 1 ? ` @${rate}×` : ''}`
        : 'missing';
      const metaTitle = seg
        ? `${Looper.formatTime(seg.start)}–${Looper.formatTime(seg.end)} · ${durSec.toFixed(2)}s each (${effSec.toFixed(1)}s total)`
        : 'Segment not found on timeline';

      card.style.setProperty('--card-accent', seg?.color || '#00f2fe');
      card.append(
        makeElement('div', { className: 'lp-row' }, [
          grip,
          stepNum,
          makeElement('span', { className: 'lp-swatch', style: { background: seg?.color || '#64748b' } }),
          makeElement('span', { className: 'lp-card-name', title: label }, label),
          makeElement('span', { className: 'lp-card-meta', title: metaTitle, style: { color: seg ? '#7dd3fc' : '#fca5a5', whiteSpace: 'nowrap' } }, metaText),
          livePill,
          makeElement('div', { className: 'lp-card-actions' }, [
            makeElement('button', {
              className: 'lp-btn xs warn',
              title: 'Insert a 2s blank gap right after this segment',
              onclick: (e) => {
                e.stopPropagation();
                const added = engine.addWaitStep(2, { hideVideo: true }, idx + 1);
                this.selectedStepId = added.id;
              }
            }, '+Gap'),
            playFromBtn,
            dupBtn,
            delBtn
          ])
        ]),
        progTrack
      );
      return card;
    }
  _renderStepInspector(selStep, engine, segs) {
        const meta = LoopScriptEngine.STEP_TYPES[selStep.type] || LoopScriptEngine.STEP_TYPES.segment;
        const box = makeElement('div', {
          className: 'lp-editor-box',
          style: { borderColor: meta.color + '55' }
        });

        const curIdx = engine.steps.indexOf(selStep);
        const header = makeElement('div', { className: 'lp-editor-hdr' }, [
          makeElement('div', { className: 'lp-editor-title', style: { color: meta.color } }, `${meta.icon} Edit ${meta.label}`),
          makeElement('div', { className: 'lp-row', style: { gap: '4px' } }, [
            curIdx > 0 ? makeElement('button', {
              className: 'lp-btn xs',
              title: 'Move step up',
              onclick: () => engine.moveStep(curIdx, curIdx - 1)
            }, '▲') : null,
            curIdx >= 0 && curIdx < engine.steps.length - 1 ? makeElement('button', {
              className: 'lp-btn xs',
              title: 'Move step down',
              onclick: () => engine.moveStep(curIdx, curIdx + 1)
            }, '▼') : null,
            selStep.type !== 'wait' ? makeElement('button', {
              className: 'lp-btn xs go',
              onclick: () => this.previewStep(selStep)
            }, '👁 Preview') : null,
            makeElement('button', {
              className: 'lp-btn xs',
              onclick: () => { this.selectedStepId = null; this._renderSidebar(); }
            }, '✕')
          ].filter(Boolean))
        ]);
        box.appendChild(header);

        if (selStep.type === 'wait') {
          const modeRow = makeElement('div', { className: 'lp-grid-2' }, [
            makeElement('button', {
              className: 'lp-btn sm' + (selStep.hideVideo ? ' warn' : ''),
              onclick: () => engine.updateStep(selStep.id, { hideVideo: true })
            }, '🙈 Blank Screen Gap'),
            makeElement('button', {
              className: 'lp-btn sm' + (!selStep.hideVideo ? ' pri' : ''),
              onclick: () => engine.updateStep(selStep.id, { hideVideo: false })
            }, '⏸ Hold Current Frame')
          ]);

          const presets = makeElement('div', { className: 'lp-row', style: { flexWrap: 'wrap' } }, [0.5, 1, 2, 3, 5, 10, -0.5].map(v =>
            makeElement('button', {
              className: 'lp-btn xs' + (Math.abs(selStep.seconds - v) < 0.01 ? ' warn' : ''),
              onclick: () => engine.updateStep(selStep.id, { seconds: v })
            }, v < 0 ? `${v}s overlap` : `${v}s`)
          ));
          const htmlIn = makeElement('textarea', {
            className: 'lp-textarea',
            placeholder: 'Optional HTML prompt shown below video during this gap…',
            onchange: (e) => engine.updateStep(selStep.id, { html: e.target.value })
          });
          htmlIn.value = selStep.html || '';
          box.append(
            modeRow,
            presets,
            makeElement('div', { className: 'lp-card-meta' }, 'Positive = empty gap · Negative = skip into next segment start'),
            makeElement('div', { className: 'lp-field' }, [makeElement('label', {}, 'Accompanying HTML during gap'), htmlIn])
          );
          return box;
        }

        if (selStep.type === 'visibility') {
          const modeRow = makeElement('div', { className: 'lp-grid-3' }, [
            ['hide', '🙈 Hide'],
            ['show', '👁 Show'],
            ['toggle', '⇄ Toggle']
          ].map(([m, lbl]) => makeElement('button', {
            className: 'lp-btn sm' + (selStep.mode === m ? ' purple' : ''),
            onclick: () => { engine.updateStep(selStep.id, { mode: m }); this.previewStep({ ...selStep, mode: m }); }
          }, lbl)));

          const fadeIn = makeElement('input', {
            type: 'number', min: '0', max: '3000', step: '50', className: 'lp-input',
            value: String(selStep.fadeMs ?? 300),
            onchange: (e) => engine.updateStep(selStep.id, { fadeMs: parseInt(e.target.value, 10) || 0 })
          });

          const muteChk = makeElement('input', {
            type: 'checkbox',
            checked: Boolean(selStep.muteAudio),
            onchange: (e) => engine.updateStep(selStep.id, { muteAudio: e.target.checked })
          });

          const htmlIn = makeElement('textarea', {
            className: 'lp-textarea',
            style: { minHeight: '52px' },
            placeholder: 'Optional sticky HTML cue…',
            onchange: (e) => engine.updateStep(selStep.id, { html: e.target.value })
          });
          htmlIn.value = selStep.html || '';

          box.append(
            modeRow,
            makeElement('div', { className: 'lp-grid-2', style: { alignItems: 'center' } }, [
              makeElement('div', { className: 'lp-field' }, [makeElement('label', {}, 'Fade (ms)'), fadeIn]),
              makeElement('label', { style: { display: 'flex', alignItems: 'center', gap: '6px', fontSize: '11px', color: '#cbd5e1', marginTop: '14px', cursor: 'pointer' } }, [
                muteChk, 'Mute when hidden'
              ])
            ]),
            makeElement('div', { className: 'lp-field' }, [makeElement('label', {}, 'Optional HTML Cue'), htmlIn])
          );
          return box;
        }

        if (selStep.type === 'zoom') {
          const pickRow = makeElement('div', { className: 'lp-row' }, [
            makeElement('button', {
              className: 'lp-btn sm emerald',
              style: { flex: '1' },
              onclick: () => this.startZoomTargetPicker(selStep.id)
            }, '🎯 Pick Coordinate on Video'),
            makeElement('button', {
              className: 'lp-btn sm',
              title: 'Reset zoom back to 1× full video',
              onclick: () => {
                const updated = engine.updateStep(selStep.id, { scale: 1, x: 0.5, y: 0.5 });
                if (updated) this.previewStep(updated);
              }
            }, '🔄 Reset 1×')
          ]);

          const scaleLabel = makeElement('label', {}, `Zoom Scale: ${selStep.scale}×`);
          const scaleRange = makeElement('input', {
            type: 'range', min: '1', max: '4.5', step: '0.1', className: 'lp-range',
            value: String(selStep.scale ?? 2),
            oninput: (e) => {
              const val = parseFloat(e.target.value);
              scaleLabel.textContent = `Zoom Scale: ${val.toFixed(1)}×`;
              selStep.scale = val;
              this.previewStep(selStep);
            },
            onchange: (e) => engine.updateStep(selStep.id, { scale: parseFloat(e.target.value) })
          });

          const xIn = makeElement('input', {
            type: 'number', min: '0', max: '100', step: '1', className: 'lp-input',
            value: String(Math.round((selStep.x ?? 0.5) * 100)),
            onchange: (e) => {
              const v = Math.max(0, Math.min(100, parseFloat(e.target.value) || 0)) / 100;
              const up = engine.updateStep(selStep.id, { x: v });
              if (up) this.previewStep(up);
            }
          });
          const yIn = makeElement('input', {
            type: 'number', min: '0', max: '100', step: '1', className: 'lp-input',
            value: String(Math.round((selStep.y ?? 0.5) * 100)),
            onchange: (e) => {
              const v = Math.max(0, Math.min(100, parseFloat(e.target.value) || 0)) / 100;
              const up = engine.updateStep(selStep.id, { y: v });
              if (up) this.previewStep(up);
            }
          });
          const durIn = makeElement('input', {
            type: 'number', min: '0', max: '5000', step: '50', className: 'lp-input',
            value: String(selStep.durationMs ?? 650),
            onchange: (e) => engine.updateStep(selStep.id, { durationMs: parseInt(e.target.value, 10) || 0 })
          });

          const easings = [
            ['cubic-bezier(0.22, 1, 0.36, 1)', 'Smooth Out'],
            ['ease-in-out', 'Ease In-Out'],
            ['cubic-bezier(0.34, 1.56, 0.64, 1)', 'Spring Bounce'],
            ['linear', 'Linear']
          ];
          const easeSel = makeElement('select', {
            className: 'lp-select',
            onchange: (e) => engine.updateStep(selStep.id, { easing: e.target.value })
          }, easings.map(([val, lbl]) => {
            const opt = makeElement('option', { value: val }, lbl);
            if (selStep.easing === val) opt.selected = true;
            return opt;
          }));

          const waitChk = makeElement('input', {
            type: 'checkbox',
            checked: Boolean(selStep.waitForAnim),
            onchange: (e) => engine.updateStep(selStep.id, { waitForAnim: e.target.checked })
          });

          box.append(
            pickRow,
            makeElement('div', { className: 'lp-field' }, [scaleLabel, scaleRange]),
            makeElement('div', { className: 'lp-grid-3' }, [
              makeElement('div', { className: 'lp-field' }, [makeElement('label', {}, 'Target X (%)'), xIn]),
              makeElement('div', { className: 'lp-field' }, [makeElement('label', {}, 'Target Y (%)'), yIn]),
              makeElement('div', { className: 'lp-field' }, [makeElement('label', {}, 'Anim (ms)'), durIn])
            ]),
            makeElement('div', { className: 'lp-grid-2', style: { alignItems: 'center' } }, [
              makeElement('div', { className: 'lp-field' }, [makeElement('label', {}, 'Easing Curve'), easeSel]),
              makeElement('label', { style: { display: 'flex', alignItems: 'center', gap: '5px', fontSize: '11px', color: '#cbd5e1', marginTop: '14px', cursor: 'pointer' } }, [
                waitChk, 'Wait for anim'
              ])
            ])
          );
          return box;
        }

        if (selStep.type === 'speed') {
          const presets = makeElement('div', { className: 'lp-row', style: { flexWrap: 'wrap' } }, [0.5, 0.75, 1, 1.25, 1.5, 2].map(v =>
            makeElement('button', {
              className: 'lp-btn xs' + (Math.abs(selStep.rate - v) < 0.01 ? ' pri' : ''),
              onclick: () => { const up = engine.updateStep(selStep.id, { rate: v }); if (up) this.previewStep(up); }
            }, `${v}×`)
          ));
          const rateIn = makeElement('input', {
            type: 'number', min: '0.25', max: '2.5', step: '0.05', className: 'lp-input',
            value: String(selStep.rate ?? 0.75),
            onchange: (e) => { const up = engine.updateStep(selStep.id, { rate: parseFloat(e.target.value) }); if (up) this.previewStep(up); }
          });
          box.append(
            presets,
            makeElement('div', { className: 'lp-field' }, [makeElement('label', {}, 'Custom Playback Speed (0.25× – 2.5×)'), rateIn])
          );
          return box;
        }

        if (selStep.type === 'cue') {
          const holdIn = makeElement('input', {
            type: 'number', min: '0', max: '120', step: '0.5', className: 'lp-input',
            value: String(selStep.holdSec ?? 0),
            onchange: (e) => engine.updateStep(selStep.id, { holdSec: parseFloat(e.target.value) || 0 })
          });
          const htmlIn = makeElement('textarea', {
            className: 'lp-textarea',
            placeholder: '<h3>Focus Cue</h3><p>Rich HTML shown beneath the video…</p>',
            onchange: (e) => engine.updateStep(selStep.id, { html: e.target.value })
          });
          htmlIn.value = selStep.html || '';
          box.append(
            makeElement('div', { className: 'lp-field' }, [makeElement('label', {}, 'Hold Pause (0s = show immediately & keep playing)'), holdIn]),
            makeElement('div', { className: 'lp-field' }, [makeElement('label', {}, 'HTML Cue Content'), htmlIn])
          );
          return box;
        }

        // Default: SEGMENT inspector
        const loopSelect = makeElement('select', {
          className: 'lp-select',
          onchange: (e) => {
            const picked = this.looper.segments.getById(e.target.value);
            engine.updateStep(selStep.id, { loopId: picked?.id || null, loopName: picked?.name || e.target.value });
          }
        }, segs.length
          ? segs.map(s => {
              const opt = makeElement('option', { value: s.id }, `${s.name} (${Looper.formatTime(s.start)}–${Looper.formatTime(s.end)})`);
              if (s.id === selStep.loopId || (!selStep.loopId && s.name === selStep.loopName)) opt.selected = true;
              return opt;
            })
          : [makeElement('option', { value: '' }, '(No segments yet)')]
        );

        const repIn = makeElement('input', {
          type: 'number', min: '1', max: '99', className: 'lp-input', placeholder: 'default',
          value: selStep.repeats != null ? String(selStep.repeats) : '',
          onchange: (e) => engine.updateStep(selStep.id, { repeats: e.target.value === '' ? null : parseInt(e.target.value, 10) })
        });

        const speedIn = makeElement('input', {
          type: 'number', min: '0.25', max: '2.5', step: '0.05', className: 'lp-input', placeholder: 'default',
          value: selStep.playbackRate != null ? String(selStep.playbackRate) : '',
          onchange: (e) => engine.updateStep(selStep.id, { playbackRate: e.target.value === '' ? null : parseFloat(e.target.value) })
        });

        const htmlOverride = makeElement('textarea', {
          className: 'lp-textarea',
          placeholder: 'Optional per-step HTML override (blank = uses segment HTML)…',
          onchange: (e) => engine.updateStep(selStep.id, { html: e.target.value })
        });
        htmlOverride.value = selStep.html || '';

        box.append(
          makeElement('div', { className: 'lp-field' }, [makeElement('label', {}, 'Segment'), loopSelect]),
          makeElement('div', { className: 'lp-grid-2' }, [
            makeElement('div', { className: 'lp-field' }, [makeElement('label', {}, 'Repeats'), repIn]),
            makeElement('div', { className: 'lp-field' }, [makeElement('label', {}, 'Speed (×)'), speedIn])
          ]),
          makeElement('div', { className: 'lp-field' }, [makeElement('label', {}, 'Step HTML Override'), htmlOverride])
        );
        return box;
      }

  _isCapturePlaying() {
      const eng = this.looper?.script;
      if (eng?.isRunning && !eng.isPaused) return true;
      const vid = this.looper?.video?.currentVideo;
      return Boolean(vid && !vid.paused);
    }

  _pickDefaultCaptureSizeMode() {
      const vw = this.videoEl?.videoWidth || 0;
      const vh = this.videoEl?.videoHeight || 0;
      const dpr = Math.max(1, window.devicePixelRatio || 1);
      const winW = window.innerWidth;
      const winH = window.innerHeight;
      if (!vw || !vh) return 'fit';
      if (dpr > 1.05 && (vw / dpr) <= winW && (vh / dpr) <= winH) {
        return 'retina';
      }
      if (vw <= winW && vh <= winH) {
        return 'native';
      }
      return 'fit';
    }

  enterCaptureMode({ fullscreen = false } = {}) {
      if (this.activeView !== 'stage') this.switchView('stage');
      if (this._zoomPickerStepId) this.stopZoomTargetPicker();
      this.looper?.timeline?._hidePopover?.(true);

      this.captureMode = true;
      if (this.captureSizeMode === 'auto') {
        this.captureSizeMode = this._pickDefaultCaptureSizeMode();
      }
      this._captureBarRevealed = true;

      if (typeof LooperKeystrokeHandler !== 'undefined') {
        if (this._savedKeystrokeShowCommand === null) {
          this._savedKeystrokeShowCommand = LooperKeystrokeHandler.showCommand;
        }
        LooperKeystrokeHandler.showCommand = !this.captureCleanHud;
      }

      this.rootElement?.classList.add('capture-mode');
      this._updateCaptureStageGeometry();
      this._syncCaptureControlsUI();

      if (fullscreen) {
        this.toggleCaptureFullscreen(true);
      }
    }

  exitCaptureMode() {
      this._cancelCaptureCountdown();
      if (this._captureHideBarTimer) {
        clearTimeout(this._captureHideBarTimer);
        this._captureHideBarTimer = 0;
      }
      this.captureMode = false;
      this.rootElement?.classList.remove(
        'capture-mode', 'capture-clean', 'capture-guide', 'capture-playing',
        'capture-show-cues', 'capture-bar-hidden', 'capture-hide-cursor'
      );

      if (this._videoStageEl) {
        this._videoStageEl.style.width = '';
        this._videoStageEl.style.height = '';
      }

      if (typeof LooperKeystrokeHandler !== 'undefined' && this._savedKeystrokeShowCommand !== null) {
        LooperKeystrokeHandler.showCommand = this._savedKeystrokeShowCommand;
        this._savedKeystrokeShowCommand = null;
      }

      if (document.fullscreenElement) {
        try { document.exitFullscreen?.().catch?.(() => {}); } catch (_) {}
      }

      if (this.looper?.timeline) {
        setTimeout(() => this.looper?.timeline?.reposition?.(), 60);
      }
    }

  toggleCaptureMode() {
      if (this.captureMode) this.exitCaptureMode();
      else this.enterCaptureMode();
    }

  setCaptureSizeMode(mode) {
      if (!['fit', 'native', 'retina'].includes(mode)) return;
      this.captureSizeMode = mode;
      this._updateCaptureStageGeometry();
      this._syncCaptureControlsUI();
    }

  toggleCaptureFullscreen(forceEnter = null) {
      const isFs = Boolean(document.fullscreenElement);
      const wantFs = forceEnter !== null ? Boolean(forceEnter) : !isFs;
      if (wantFs && !isFs) {
        const target = this.rootElement || document.documentElement;
        try {
          const p = target.requestFullscreen?.();
          if (p && typeof p.catch === 'function') p.catch(() => {});
        } catch (_) {}
      } else if (!wantFs && isFs) {
        try {
          const p = document.exitFullscreen?.();
          if (p && typeof p.catch === 'function') p.catch(() => {});
        } catch (_) {}
      }
    }

  _updateCaptureStageGeometry() {
      if (!this.captureMode || !this._videoStageEl) return;
      const vw = this.videoEl?.videoWidth || 0;
      const vh = this.videoEl?.videoHeight || 0;
      const dpr = Math.max(1, window.devicePixelRatio || 1);
      const winW = window.innerWidth;
      const winH = window.innerHeight;

      if (!vw || !vh) {
        this._videoStageEl.style.width = `${Math.min(winW, Math.round(winH * 16 / 9))}px`;
        this._videoStageEl.style.height = `${Math.min(winH, Math.round(winW * 9 / 16))}px`;
        this._lastCaptureGeom = null;
        return;
      }

      const mode = this.captureSizeMode === 'auto' ? this._pickDefaultCaptureSizeMode() : this.captureSizeMode;
      let targetW;
      let targetH;

      if (mode === 'retina') {
        targetW = Math.max(1, Math.round(vw / dpr));
        targetH = Math.max(1, Math.round(vh / dpr));
      } else if (mode === 'native') {
        targetW = vw;
        targetH = vh;
      } else {
        const scale = Math.min(winW / vw, winH / vh);
        targetW = Math.max(1, Math.round(vw * scale));
        targetH = Math.max(1, Math.round(vh * scale));
      }

      this._videoStageEl.style.width = `${targetW}px`;
      this._videoStageEl.style.height = `${targetH}px`;

      const physW = Math.round(targetW * dpr);
      const physH = Math.round(targetH * dpr);
      const fitsScreen = targetW <= winW && targetH <= winH;
      this._lastCaptureGeom = { vw, vh, dpr, mode, targetW, targetH, physW, physH, fitsScreen };
    }

  _syncCaptureControlsUI() {
      if (!this.captureMode || !this.rootElement) return;
      const isPlaying = this._isCapturePlaying();
      const isCountingDown = Boolean(this._captureCountdownTimer);
      const hideBar = !this._captureBarRevealed || isCountingDown;
      const showGuideNow = this.captureShowGuide && !isPlaying && !isCountingDown;

      this.rootElement.classList.toggle('capture-clean', this.captureCleanHud);
      this.rootElement.classList.toggle('capture-guide', showGuideNow);
      this.rootElement.classList.toggle('capture-playing', isPlaying);
      this.rootElement.classList.toggle('capture-show-cues', this.captureShowCues);
      this.rootElement.classList.toggle('capture-bar-hidden', hideBar);
      this.rootElement.classList.toggle('capture-hide-cursor', this.captureCleanHud && isPlaying && hideBar);

      const g = this._lastCaptureGeom;
      if (this._capResBadgeEl) {
        if (!g) {
          this._capResBadgeEl.textContent = 'No video loaded';
        } else {
          const lossless = g.physW >= g.vw && g.physH >= g.vh;
          const fitTag = g.fitsScreen ? '' : ' · ⚠ Scroll/Fit';
          const dprNote = g.dpr > 1.05
            ? `→ ${g.targetW}×${g.targetH} CSS (${g.physW}×${g.physH}px @${g.dpr.toFixed(1).replace(/\.0$/, '')}×)`
            : `→ ${g.targetW}×${g.targetH}px`;
          this._capResBadgeEl.textContent = `${lossless ? '✓ ' : ''}${g.vw}×${g.vh} ${dprNote}${fitTag}`;
          this._capResBadgeEl.style.color = !g.fitsScreen ? '#fde68a' : (lossless ? '#7ee787' : '#7dd3fc');
        }
      }

      const mode = this.captureSizeMode;
      this._capFitBtn?.classList.toggle('active', mode === 'fit');
      this._capRetinaBtn?.classList.toggle('active', mode === 'retina');
      this._capNativeBtn?.classList.toggle('active', mode === 'native');
      if (this._capRetinaBtn) {
        const dpr = window.devicePixelRatio || 1;
        this._capRetinaBtn.style.display = dpr > 1.05 ? '' : 'none';
      }

      if (this._capFullscreenBtn) {
        const isFs = Boolean(document.fullscreenElement);
        this._capFullscreenBtn.textContent = isFs ? '⛶ Exit FS' : '⛶ Fullscreen';
        this._capFullscreenBtn.classList.toggle('active', isFs);
      }

      this._capGuideBtn?.classList.toggle('active', this.captureShowGuide);
      this._capCleanBtn?.classList.toggle('active', this.captureCleanHud);
      this._capCuesBtn?.classList.toggle('active', this.captureShowCues);

      if (this._capPlayNowBtn) {
        this._capPlayNowBtn.textContent = isPlaying ? '⏸ Pause' : '▶ Play';
      }
      if (this._capRun3sBtn) {
        const hasSteps = Boolean(this.looper?.script?.steps?.length);
        this._capRun3sBtn.style.display = hasSteps ? '' : 'none';
        this._capRun3sBtn.textContent = isCountingDown ? `⏳ ${this._captureCountdownLeft}s…` : '▶ Run (3s)';
      }
    }

  _pokeCaptureBar(autoHide = true) {
      if (!this.captureMode) return;
      this._captureBarRevealed = true;
      this._syncCaptureControlsUI();
      if (this._captureHideBarTimer) {
        clearTimeout(this._captureHideBarTimer);
        this._captureHideBarTimer = 0;
      }
      if (autoHide && this._isCapturePlaying()) {
        this._captureHideBarTimer = setTimeout(() => {
          this._captureHideBarTimer = 0;
          if (this.captureMode && this._isCapturePlaying()) {
            this._captureBarRevealed = false;
            this._syncCaptureControlsUI();
          }
        }, 1800);
      }
    }

  _cancelCaptureCountdown() {
      if (this._captureCountdownTimer) {
        clearInterval(this._captureCountdownTimer);
        this._captureCountdownTimer = 0;
      }
      this._captureCountdownLeft = 0;
      if (this._captureCountdownEl) {
        this._captureCountdownEl.classList.remove('visible');
        this._captureCountdownEl.textContent = '';
      }
    }

  startCaptureScriptCountdown(seconds = 3) {
      const eng = this.looper?.script;
      if (!eng || !eng.steps.length) {
        this._setStatus('Add at least one step to Script first.');
        return;
      }
      this._cancelCaptureCountdown();
      if (eng.isRunning) eng.stop({ pauseVideo: true });

      let left = Math.max(1, Math.round(seconds));
      this._captureCountdownLeft = left;
      this._captureBarRevealed = false;
      if (this._captureCountdownEl) {
        this._captureCountdownEl.textContent = String(left);
        this._captureCountdownEl.classList.add('visible');
      }
      this._syncCaptureControlsUI();

      this._captureCountdownTimer = setInterval(() => {
        left -= 1;
        this._captureCountdownLeft = left;
        if (left <= 0) {
          this._cancelCaptureCountdown();
          this._captureBarRevealed = false;
          eng.play(0);
          this._syncCaptureControlsUI();
        } else if (this._captureCountdownEl) {
          this._captureCountdownEl.textContent = String(left);
          this._syncCaptureControlsUI();
        }
      }, 1000);
    }

  _scrollActiveCardIntoView() {
      if (this.activeTab === 'script' && this.selectedStepId) {
        const ref = this._scriptCardRefs?.get(this.selectedStepId);
        if (ref?.card) {
          try { ref.card.scrollIntoView({ block: 'nearest', behavior: 'smooth' }); } catch (_) {}
        }
      } else if (this.activeTab === 'loops' && this.selectedLoopId) {
        const ref = this._loopCardRefs?.get(this.selectedLoopId);
        if (ref?.card) {
          try { ref.card.scrollIntoView({ block: 'nearest', behavior: 'smooth' }); } catch (_) {}
        }
      }
    }

  syncSelectionToSegment(segId, {
      stepId = null,
      seek = true,
      play = false,
      openPopover = true,
      highlightPopover = true
    } = {}) {
      const seg = this.looper?.segments?.getById(segId);
      if (!seg) return null;
      const engine = this.looper?.script;

      if (stepId) {
        this.selectedStepId = stepId;
      } else if (engine && !engine.isRunning) {
        const curSel = engine.steps.find(s => s.id === this.selectedStepId);
        const curResolved = curSel?.type === 'segment' ? engine.resolveStepSegment(curSel) : null;
        if (!curResolved || curResolved.id !== seg.id) {
          const match = engine.steps.find(s => s.type === 'segment' && engine.resolveStepSegment(s)?.id === seg.id);
          if (match) this.selectedStepId = match.id;
        }
      }

      this.selectedLoopId = seg.id;
      this._activePlayheadSegId = seg.id;

      if (engine?.isRunning && !engine.isPaused) {
        engine.pause();
      }

      this.looper.segments.selectSegment(seg.id, { seek, play });
      this.looper.timeline?.updateIndicatorPosition?.();
      if (openPopover && !this.captureMode) {
        this.looper.timeline?.syncPopoverToSegment?.(seg, {
          openIfHidden: true,
          pin: true,
          highlight: highlightPopover
        });
      }
      this._syncPlaybackIndicators('manual-select');
      return seg;
    }

  _syncPlaybackIndicators(evType = '') {
      const engine = this.looper?.script;
      const video = this.looper?.video?.currentVideo;
      const segments = this.looper?.segments?.segments || [];
      if (!engine) return;

      if (this._scriptControls) {
        const { runBtn, pauseBtn, stopBtn, totalSecEl } = this._scriptControls;
        if (runBtn) {
          runBtn.textContent = engine.isRunning && !engine.isPaused
            ? '● Running…'
            : (engine.isPaused ? '▶ Resume' : '▶ Run Script');
        }
        if (pauseBtn) {
          pauseBtn.style.display = engine.isRunning ? '' : 'none';
          pauseBtn.textContent = engine.isPaused ? '▶' : '⏸';
        }
        if (stopBtn) {
          stopBtn.style.display = engine.isRunning ? '' : 'none';
        }
        if (totalSecEl) {
          const totalSec = this.computeScriptDurationSec();
          totalSecEl.textContent = totalSec > 0 ? `· ⏱ ${totalSec.toFixed(1)}s` : '';
        }
      }

      if (this.captureMode) {
        if (evType === 'script:stop' || evType === 'script:complete' || evType === 'script:pause') {
          this._pokeCaptureBar(false);
        } else if (evType === 'script:stepChange' || evType === 'script:resume') {
          if (this.captureCleanHud && engine.isRunning && !engine.isPaused) {
            this._captureBarRevealed = false;
          }
        }
        this._syncCaptureControlsUI();
      }

      const activeStepIdx = engine.isRunning ? engine.currentStepIndex : -1;
      const activeInfo = engine.isRunning ? engine.getActiveStepInfo?.() : null;
      const scriptSegId = activeInfo?.segment?.id || null;

      const curTime = video ? (video.currentTime || 0) : -1;
      const playheadSeg = !engine.isRunning && curTime >= 0
        ? (segments.find(s => s.contains(curTime)) || null)
        : null;
      const playheadSegId = playheadSeg?.id || null;
      const isVideoPlaying = Boolean(video && !video.paused);
      const isLoopActive = Boolean(this.looper?.video && !this.looper.video.isLoopPaused);

      // 1. Update Script cards
      engine.steps.forEach((step, idx) => {
        const ref = this._scriptCardRefs?.get(step.id);
        if (!ref) return;
        const resolvedSeg = step.type === 'segment' ? engine.resolveStepSegment(step) : null;
        const isRunningThis = idx === activeStepIdx;
        const isPlayheadThis = !engine.isRunning && Boolean(playheadSegId && resolvedSeg && resolvedSeg.id === playheadSegId);
        const isLinkedSelected = Boolean(
          this.selectedLoopId &&
          resolvedSeg &&
          resolvedSeg.id === this.selectedLoopId &&
          step.id !== this.selectedStepId &&
          !isRunningThis
        );

        ref.card.classList.toggle('running', isRunningThis);
        ref.card.classList.toggle('playhead-active', isPlayheadThis);
        ref.card.classList.toggle('linked-segment', isLinkedSelected);

        if (ref.livePill) {
          ref.livePill.classList.remove('playhead');
          if (isRunningThis) {
            ref.livePill.style.display = 'inline-flex';
            if (engine.isWaitingGap) {
              ref.livePill.textContent = engine.isPaused
                ? `⏸ ${Number(engine.gapRemainingSec || 0).toFixed(1)}s`
                : `⏳ ${Number(engine.gapRemainingSec || 0).toFixed(1)}s`;
            } else if (step.type === 'segment') {
              const totalReps = step.repeats || resolvedSeg?.repeatCount || 1;
              ref.livePill.textContent = engine.isPaused
                ? `⏸ ${engine.currentRepeatIndex + 1}/${totalReps}`
                : `▶ ${engine.currentRepeatIndex + 1}/${totalReps}`;
            } else {
              ref.livePill.textContent = engine.isPaused ? '⏸' : '▶';
            }
          } else if (isPlayheadThis) {
            ref.livePill.style.display = 'inline-flex';
            ref.livePill.classList.add('playhead');
            if (isLoopActive && resolvedSeg) {
              const rep = (this.looper.video.currentPlayCount || 0) + 1;
              ref.livePill.textContent = isVideoPlaying
                ? `🔁 ${rep}/${resolvedSeg.repeatCount}`
                : `⏸ ${rep}/${resolvedSeg.repeatCount}`;
            } else {
              ref.livePill.textContent = isVideoPlaying ? '● Playing' : '● Here';
            }
          } else {
            ref.livePill.style.display = 'none';
            ref.livePill.textContent = '';
          }
        }

        if ((isRunningThis && evType === 'script:stepChange') || (isPlayheadThis && (evType === 'playheadSegment' || evType === 'activeChange'))) {
          try { ref.card.scrollIntoView({ block: 'nearest', behavior: 'smooth' }); } catch (_) {}
        }
      });

      // 2. Update Segments tab cards
      segments.forEach((seg) => {
        const ref = this._loopCardRefs?.get(seg.id);
        if (!ref) return;
        const isScriptThis = Boolean(scriptSegId && scriptSegId === seg.id);
        const isPlayheadThis = Boolean(!engine.isRunning && playheadSegId && playheadSegId === seg.id);
        const isSel = seg.id === this.selectedLoopId;

        ref.card.classList.toggle('running', isScriptThis);
        ref.card.classList.toggle('playhead-active', isPlayheadThis);
        ref.card.classList.toggle('selected', isSel && !isScriptThis);

        if (ref.livePill) {
          ref.livePill.classList.remove('playhead');
          if (isScriptThis) {
            ref.livePill.style.display = 'inline-flex';
            ref.livePill.textContent = engine.isPaused
              ? `⏸ #${activeStepIdx + 1} · ${engine.currentRepeatIndex + 1}/${activeInfo.totalRepeats}`
              : `▶ #${activeStepIdx + 1} · ${engine.currentRepeatIndex + 1}/${activeInfo.totalRepeats}`;
          } else if (isPlayheadThis) {
            ref.livePill.style.display = 'inline-flex';
            ref.livePill.classList.add('playhead');
            if (isLoopActive) {
              const rep = (this.looper.video.currentPlayCount || 0) + 1;
              ref.livePill.textContent = isVideoPlaying
                ? `🔁 ${rep}/${seg.repeatCount}`
                : `⏸ ${rep}/${seg.repeatCount}`;
            } else {
              ref.livePill.textContent = isVideoPlaying ? '● Playing' : '● Here';
            }
          } else {
            ref.livePill.style.display = 'none';
            ref.livePill.textContent = '';
          }
        }

        if ((isScriptThis && evType === 'script:stepChange') || (isPlayheadThis && (evType === 'playheadSegment' || evType === 'activeChange'))) {
          try { ref.card.scrollIntoView({ block: 'nearest', behavior: 'smooth' }); } catch (_) {}
        }
      });

      // 3. Keep open Segment Popover synced to whichever segment is currently active
      if (!this.captureMode && this.looper?.timeline) {
        const liveSeg = activeInfo?.segment || playheadSeg || null;
        if (liveSeg && ['script:stepChange', 'script:repeat', 'playheadSegment', 'activeChange', 'loopRepeat'].includes(evType)) {
          this.looper.timeline.syncPopoverToSegment(liveSeg, {
            openIfHidden: false,
            highlight: evType === 'script:stepChange' || evType === 'activeChange'
          });
        } else if (this.looper.timeline._popoverSegId) {
          const popSeg = this.looper.segments.getById(this.looper.timeline._popoverSegId);
          if (popSeg) this.looper.timeline._refreshPopoverLiveFields(popSeg);
        }
      }
    }

  _syncLiveProgress() {
      const engine = this.looper?.script;
      const vid = this.looper?.video?.currentVideo;
      const segments = this.looper?.segments?.segments || [];
      if (!engine) return;

      const curTime = vid ? (vid.currentTime || 0) : 0;
      const vidDur = vid && Number.isFinite(vid.duration) && vid.duration > 0 ? vid.duration : 0;

      // 1. Script playback mode
      if (engine.isRunning) {
        const info = engine.getActiveStepInfo?.();
        const activeStep = info?.step || null;
        const activeSeg = info?.segment || null;

        let stepFrac = 0;
        let fillKind = 'script';
        if (activeStep?.type === 'wait' && engine.isWaitingGap) {
          const totalGap = Math.max(0.05, Number(activeStep.seconds) || 0.05);
          stepFrac = Math.max(0, Math.min(1, 1 - (Number(engine.gapRemainingSec) || 0) / totalGap));
          fillKind = 'wait';
        } else if (activeSeg) {
          stepFrac = Math.max(0, Math.min(1, (curTime - activeSeg.start) / Math.max(0.05, activeSeg.duration)));
          fillKind = 'script';
        }

        // Sweep active Script card progress bar
        this._scriptCardRefs?.forEach((ref, stepId) => {
          if (!ref?.progFill) return;
          if (activeStep && stepId === activeStep.id) {
            ref.progFill.style.width = `${(stepFrac * 100).toFixed(1)}%`;
            ref.progFill.className = 'lp-card-prog-fill ' + fillKind;
          } else if (ref.progFill.style.width !== '0%') {
            ref.progFill.style.width = '0%';
          }
        });

        // Sweep matching Segment card progress bar
        this._loopCardRefs?.forEach((ref, segId) => {
          if (!ref?.progFill) return;
          if (activeSeg && segId === activeSeg.id) {
            ref.progFill.style.width = `${(stepFrac * 100).toFixed(1)}%`;
            ref.progFill.className = 'lp-card-prog-fill script';
          } else if (ref.progFill.style.width !== '0%') {
            ref.progFill.style.width = '0%';
          }
        });

        // Sweep anchored popover progress bar
        this.looper?.timeline?.updatePopoverProgress?.(activeSeg?.id || null, stepFrac, 'script');

        // Update overall Script timeline status + progress bar
        if (this._scriptControls?.statusLineEl && this._scriptControls?.overallProgFillEl) {
          const totalDur = this.computeScriptDurationSec();
          let elapsed = 0;
          let activeRate = 1;
          for (let i = 0; i < engine.currentStepIndex; i++) {
            const st = engine.steps[i];
            if (st.type === 'wait' && st.seconds > 0) elapsed += st.seconds;
            else if (st.type === 'speed') activeRate = Math.max(0.25, Number(st.rate) || 1);
            else if (st.type === 'zoom' && st.waitForAnim && st.durationMs > 0) elapsed += st.durationMs / 1000;
            else if (st.type === 'cue' && st.holdSec > 0) elapsed += st.holdSec;
            else if (st.type === 'segment') {
              const s = engine.resolveStepSegment(st);
              if (s) {
                const r = st.playbackRate || (s.playbackRate !== 1 ? s.playbackRate : null) || activeRate || 1;
                const reps = st.repeats || s.repeatCount || 1;
                elapsed += (s.duration * reps) / Math.max(0.25, r);
                if (st.delayAfter > 0) elapsed += st.delayAfter;
              }
            }
          }
          if (activeStep?.type === 'wait' && activeStep.seconds > 0) {
            elapsed += Math.max(0, activeStep.seconds - (engine.gapRemainingSec || 0));
          } else if (activeSeg) {
            const r = activeStep.playbackRate || (activeSeg.playbackRate !== 1 ? activeSeg.playbackRate : null) || activeRate || 1;
            elapsed += ((engine.currentRepeatIndex + stepFrac) * activeSeg.duration) / Math.max(0.25, r);
          }

          const overallPct = totalDur > 0 ? Math.max(0, Math.min(100, (elapsed / totalDur) * 100)) : 0;
          this._scriptControls.overallProgFillEl.style.width = `${overallPct.toFixed(1)}%`;
          this._scriptControls.overallProgFillEl.className = 'lp-script-prog-fill ' + fillKind;

          const stateTag = engine.isPaused ? '⏸' : '▶';
          if (activeStep?.type === 'wait') {
            this._scriptControls.statusLineEl.textContent = `${stateTag} Step ${engine.currentStepIndex + 1}/${engine.steps.length} · Gap (${Number(engine.gapRemainingSec || 0).toFixed(1)}s left)`;
          } else if (activeSeg) {
            this._scriptControls.statusLineEl.textContent = `${stateTag} Step ${engine.currentStepIndex + 1}/${engine.steps.length} · ${activeSeg.name} (${engine.currentRepeatIndex + 1}/${info.totalRepeats}) · ${Math.round(stepFrac * 100)}%`;
          } else {
            this._scriptControls.statusLineEl.textContent = `${stateTag} Step ${engine.currentStepIndex + 1}/${engine.steps.length}`;
          }
        }
        return;
      }

      // 2. Normal video timeline / segment-loop mode
      const playheadSeg = vid ? (segments.find(s => s.contains(curTime)) || null) : null;
      const segFrac = playheadSeg
        ? Math.max(0, Math.min(1, (curTime - playheadSeg.start) / Math.max(0.05, playheadSeg.duration)))
        : 0;

      this._scriptCardRefs?.forEach((ref, stepId) => {
        if (!ref?.progFill) return;
        const st = engine.steps.find(s => s.id === stepId);
        const seg = st?.type === 'segment' ? engine.resolveStepSegment(st) : null;
        if (playheadSeg && seg && seg.id === playheadSeg.id) {
          ref.progFill.style.width = `${(segFrac * 100).toFixed(1)}%`;
          ref.progFill.className = 'lp-card-prog-fill playhead';
        } else if (ref.progFill.style.width !== '0%') {
          ref.progFill.style.width = '0%';
        }
      });

      this._loopCardRefs?.forEach((ref, segId) => {
        if (!ref?.progFill) return;
        if (playheadSeg && segId === playheadSeg.id) {
          ref.progFill.style.width = `${(segFrac * 100).toFixed(1)}%`;
          ref.progFill.className = 'lp-card-prog-fill playhead';
        } else if (ref.progFill.style.width !== '0%') {
          ref.progFill.style.width = '0%';
        }
      });

      this.looper?.timeline?.updatePopoverProgress?.(playheadSeg?.id || null, segFrac, 'video');

      if (this._scriptControls?.statusLineEl && this._scriptControls?.overallProgFillEl) {
        const vidPct = vidDur > 0 ? Math.max(0, Math.min(100, (curTime / vidDur) * 100)) : 0;
        this._scriptControls.overallProgFillEl.style.width = `${vidPct.toFixed(1)}%`;
        this._scriptControls.overallProgFillEl.className = 'lp-script-prog-fill playhead';

        if (playheadSeg) {
          const icon = vid && !vid.paused ? '●' : '⏸';
          this._scriptControls.statusLineEl.textContent = `${icon} Video: ${playheadSeg.name} (${Math.round(segFrac * 100)}%)`;
        } else if (vidDur > 0) {
          this._scriptControls.statusLineEl.textContent = `🎞️ Video Playhead · ${Looper.formatTime(curTime)} / ${Looper.formatTime(vidDur)}`;
        } else {
          this._scriptControls.statusLineEl.textContent = 'Idle — click a card or ▶ Run Script';
        }
      }
    }
}

globalThis.Looper = Looper;
if (typeof module !== 'undefined' && module.exports) module.exports = Looper;
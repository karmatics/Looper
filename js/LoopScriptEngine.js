/**
 * LoopScriptEngine — Multi-event scriptable playback & stage choreography engine for VideoLooper.
 * Supported step types:
 *   1. 'segment'    — Play a named VideoSegment ×N (optional @speed, HTML cue)
 *   2. 'wait'       — Pause for N seconds (or negative -Ns overlap into next segment), optional hideVideo
 *   3. 'visibility' — Show, Hide, or Toggle video visibility with optional fadeMs & muteAudio
 *   4. 'zoom'       — Smoothly animate zoom & pan to normalized coordinate (x, y) at scale× over durationMs
 *   5. 'speed'      — Set persistent playback rate until changed
 *   6. 'cue'        — Display rich HTML cue/callout (instant sticky or timed holdSec)
 */
class LoopScriptEngine {
  static _stepUid = 1;

  static STEP_TYPES = {
    segment: { label: 'Segment', icon: '🎬', color: '#00f2fe' },
    wait: { label: 'Break / Wait', icon: '⏸️', color: '#f59e0b' },
    visibility: { label: 'Show / Hide', icon: '👁️', color: '#a855f7' },
    zoom: { label: 'Zoom & Pan', icon: '🔍', color: '#10b981' },
    speed: { label: 'Speed', icon: '⚡', color: '#38bdf8' },
    cue: { label: 'HTML Cue', icon: '💬', color: '#ec4899' }
  };

  static createStepId() {
    return 'step_' + (this._stepUid++) + '_' + Math.random().toString(36).slice(2, 6);
  }

  static getDefaultVisualState() {
    return {
      videoVisible: true,
      visibilityFadeMs: 300,
      zoom: {
        scale: 1,
        x: 0.5,
        y: 0.5,
        durationMs: 550,
        easing: 'cubic-bezier(0.22, 1, 0.36, 1)'
      },
      playbackRate: null,
      stickyCueHtml: ''
    };
  }

  constructor(app, opts = {}) {
      this.app = app || null;
      this.steps = [];
      this.loopScript = Boolean(opts.loopScript);
      this.isRunning = false;
      this.isPaused = false;
      this.isWaitingGap = false;
      this.hideVideoActive = false;
      this.currentStepIndex = -1;
      this.currentRepeatIndex = 0;
      this.gapRemainingSec = 0;
      this._pendingStartOffset = 0;
      this._instantChainCount = 0;

      this._seekInFlight = false;
      this._seekTargetTime = null;
      this._seekGuardUntil = 0;
      this._seekRetries = 0;
      this._seekedCleanup = null;

      this.visualState = LoopScriptEngine.getDefaultVisualState();
      this._mutedByVisibility = false;

      this._gapTimer = null;
      this._gapTickInterval = null;
      this._gapStartedAt = 0;
      this._gapTotalMs = 0;
      this._chainTimeout = null;
      this._listeners = new Set();
    }
  onEvent(fn) {
    if (typeof fn === 'function') this._listeners.add(fn);
    return () => this._listeners.delete(fn);
  }

  _emit(type, payload = {}) {
    const ev = {
      type,
      isRunning: this.isRunning,
      isPaused: this.isPaused,
      isWaitingGap: this.isWaitingGap,
      hideVideo: this.hideVideoActive,
      visualState: {
        ...this.visualState,
        zoom: { ...this.visualState.zoom }
      },
      stepIndex: this.currentStepIndex,
      repeatIndex: this.currentRepeatIndex,
      gapRemainingSec: this.gapRemainingSec,
      ...payload
    };
    this._listeners.forEach((fn) => {
      try { fn(ev); } catch (_) {}
    });
    if (this.app && typeof this.app._handleScriptEvent === 'function') {
      this.app._handleScriptEvent(ev);
    }
  }

  _clampNum(val, min, max, fallback) {
    const n = Number(val);
    if (!Number.isFinite(n)) return fallback;
    return Math.max(min, Math.min(max, n));
  }

  _normalizeStep(stepOpts = {}) {
    const rawType = String(stepOpts.type || 'segment').toLowerCase();
    const type = LoopScriptEngine.STEP_TYPES[rawType] ? rawType : 'segment';
    const id = stepOpts.id || LoopScriptEngine.createStepId();
    const html = typeof stepOpts.html === 'string' ? stepOpts.html : '';

    if (type === 'wait') {
      return {
        id,
        type: 'wait',
        seconds: this._clampNum(stepOpts.seconds, -30, 300, 2),
        hideVideo: Boolean(stepOpts.hideVideo),
        html
      };
    }

    if (type === 'visibility') {
      const mode = ['hide', 'show', 'toggle'].includes(stepOpts.mode) ? stepOpts.mode : 'hide';
      return {
        id,
        type: 'visibility',
        mode,
        fadeMs: Math.round(this._clampNum(stepOpts.fadeMs, 0, 3000, 300)),
        muteAudio: Boolean(stepOpts.muteAudio),
        html
      };
    }

    if (type === 'zoom') {
      const easing = typeof stepOpts.easing === 'string' && stepOpts.easing.trim()
        ? stepOpts.easing.trim()
        : 'cubic-bezier(0.22, 1, 0.36, 1)';
      return {
        id,
        type: 'zoom',
        scale: Number(this._clampNum(stepOpts.scale, 1, 6, 2.0).toFixed(2)),
        x: Number(this._clampNum(stepOpts.x, 0, 1, 0.5).toFixed(4)),
        y: Number(this._clampNum(stepOpts.y, 0, 1, 0.5).toFixed(4)),
        durationMs: Math.round(this._clampNum(stepOpts.durationMs, 0, 5000, 650)),
        easing,
        waitForAnim: Boolean(stepOpts.waitForAnim),
        html
      };
    }

    if (type === 'speed') {
      return {
        id,
        type: 'speed',
        rate: Number(this._clampNum(stepOpts.rate, 0.25, 2.5, 0.75).toFixed(2)),
        html
      };
    }

    if (type === 'cue') {
      return {
        id,
        type: 'cue',
        holdSec: Number(this._clampNum(stepOpts.holdSec, 0, 120, 0).toFixed(2)),
        html: html || '<h3>📌 Cue Note</h3><p>Focus on this detail!</p>'
      };
    }

    return {
      id,
      type: 'segment',
      loopId: stepOpts.loopId || null,
      loopName: typeof stepOpts.loopName === 'string' ? stepOpts.loopName.trim() : '',
      repeats: stepOpts.repeats != null && stepOpts.repeats !== ''
        ? Math.max(1, Math.min(99, parseInt(stepOpts.repeats, 10) || 1))
        : null,
      delayAfter: Math.max(0, Number(stepOpts.delayAfter) || 0),
      playbackRate: stepOpts.playbackRate != null && stepOpts.playbackRate !== ''
        ? this._clampNum(stepOpts.playbackRate, 0.25, 2.5, 1)
        : null,
      html
    };
  }

  addStep(stepOpts = {}, insertAt = null) {
      const activeStep = (this.currentStepIndex >= 0 && this.currentStepIndex < this.steps.length)
        ? this.steps[this.currentStepIndex]
        : null;
      const step = this._normalizeStep(stepOpts);
      if (typeof insertAt === 'number' && insertAt >= 0 && insertAt <= this.steps.length) {
        this.steps.splice(insertAt, 0, step);
      } else {
        this.steps.push(step);
      }
      if (activeStep) {
        this.currentStepIndex = this.steps.indexOf(activeStep);
      }
      this._emit('stepsChanged', { action: 'add', steps: this.steps, step });
      return step;
    }
  addWaitStep(seconds = 3, opts = {}, insertAt = null) {
    return this.addStep({
      type: 'wait',
      seconds,
      hideVideo: Boolean(opts.hideVideo),
      html: opts.html || ''
    }, insertAt);
  }

  updateStep(id, patch = {}) {
      const step = this.steps.find(s => s.id === id);
      if (!step) return null;

      if (step.type === 'wait') {
        if (patch.seconds !== undefined) step.seconds = this._clampNum(patch.seconds, -30, 300, step.seconds);
        if (patch.hideVideo !== undefined) step.hideVideo = Boolean(patch.hideVideo);
        if (patch.html !== undefined) step.html = String(patch.html || '');
      } else if (step.type === 'visibility') {
        if (['hide', 'show', 'toggle'].includes(patch.mode)) step.mode = patch.mode;
        if (patch.fadeMs !== undefined) step.fadeMs = Math.round(this._clampNum(patch.fadeMs, 0, 3000, step.fadeMs));
        if (patch.muteAudio !== undefined) step.muteAudio = Boolean(patch.muteAudio);
        if (patch.html !== undefined) step.html = String(patch.html || '');
      } else if (step.type === 'zoom') {
        if (patch.scale !== undefined) step.scale = Number(this._clampNum(patch.scale, 1, 6, step.scale).toFixed(2));
        if (patch.x !== undefined) step.x = Number(this._clampNum(patch.x, 0, 1, step.x).toFixed(4));
        if (patch.y !== undefined) step.y = Number(this._clampNum(patch.y, 0, 1, step.y).toFixed(4));
        if (patch.durationMs !== undefined) step.durationMs = Math.round(this._clampNum(patch.durationMs, 0, 5000, step.durationMs));
        if (typeof patch.easing === 'string' && patch.easing.trim()) step.easing = patch.easing.trim();
        if (patch.waitForAnim !== undefined) step.waitForAnim = Boolean(patch.waitForAnim);
        if (patch.html !== undefined) step.html = String(patch.html || '');
      } else if (step.type === 'speed') {
        if (patch.rate !== undefined) step.rate = Number(this._clampNum(patch.rate, 0.25, 2.5, step.rate).toFixed(2));
        if (patch.html !== undefined) step.html = String(patch.html || '');
      } else if (step.type === 'cue') {
        if (patch.holdSec !== undefined) step.holdSec = Number(this._clampNum(patch.holdSec, 0, 120, step.holdSec).toFixed(2));
        if (patch.html !== undefined) step.html = String(patch.html || '');
      } else {
        if (patch.loopId !== undefined) step.loopId = patch.loopId || null;
        if (patch.loopName !== undefined) step.loopName = String(patch.loopName || '').trim();
        if (patch.repeats !== undefined) {
          step.repeats = (patch.repeats === null || patch.repeats === '')
            ? null
            : Math.max(1, Math.min(99, parseInt(patch.repeats, 10) || 1));
        }
        if (patch.delayAfter !== undefined) step.delayAfter = Math.max(0, Number(patch.delayAfter) || 0);
        if (patch.playbackRate !== undefined) {
          step.playbackRate = (patch.playbackRate === null || patch.playbackRate === '')
            ? null
            : this._clampNum(patch.playbackRate, 0.25, 2.5, 1);
        }
        if (patch.html !== undefined) step.html = String(patch.html || '');
      }

      this._emit('stepsChanged', { action: 'update', steps: this.steps, step });
      return step;
    }

  removeStep(id) {
      const idx = this.steps.findIndex(s => s.id === id);
      if (idx === -1) return false;
      const activeStep = (this.currentStepIndex >= 0 && this.currentStepIndex < this.steps.length)
        ? this.steps[this.currentStepIndex]
        : null;
      const removedActive = Boolean(activeStep && activeStep.id === id);
      this.steps.splice(idx, 1);
      if (removedActive) {
        this.currentStepIndex = Math.min(idx, this.steps.length - 1);
      } else if (activeStep) {
        this.currentStepIndex = this.steps.indexOf(activeStep);
      } else if (this.currentStepIndex >= this.steps.length) {
        this.currentStepIndex = this.steps.length - 1;
      }
      this._emit('stepsChanged', { action: 'remove', steps: this.steps });
      return true;
    }

  moveStep(fromIdx, toIdx) {
      if (fromIdx < 0 || fromIdx >= this.steps.length) return false;
      if (toIdx < 0 || toIdx >= this.steps.length || fromIdx === toIdx) return false;
      const activeStep = (this.currentStepIndex >= 0 && this.currentStepIndex < this.steps.length)
        ? this.steps[this.currentStepIndex]
        : null;
      const [item] = this.steps.splice(fromIdx, 1);
      this.steps.splice(toIdx, 0, item);
      if (activeStep) {
        this.currentStepIndex = this.steps.indexOf(activeStep);
      }
      this._emit('stepsChanged', { action: 'move', steps: this.steps, fromIdx, toIdx });
      return true;
    }

  clearSteps() {
      this.stop();
      this.steps = [];
      this._emit('stepsChanged', { action: 'clear', steps: this.steps });
    }
  resolveStepSegment(step) {
    if (!step || step.type !== 'segment' || !this.app?.segments) return null;
    if (step.loopId) {
      const byId = this.app.segments.getById(step.loopId);
      if (byId) return byId;
    }
    if (step.loopName) {
      return this.app.segments.getByName(step.loopName);
    }
    return null;
  }

  resolveStepHtml(step, segment) {
    if (step && step.html && step.html.trim()) return step.html;
    if (segment && segment.html && segment.html.trim()) return segment.html;
    if (this.visualState.stickyCueHtml) return this.visualState.stickyCueHtml;
    return '';
  }

  getActiveStepInfo() {
    if (this.currentStepIndex < 0 || this.currentStepIndex >= this.steps.length) return null;
    const step = this.steps[this.currentStepIndex];

    if (step.type !== 'segment') {
      return {
        stepIndex: this.currentStepIndex,
        totalSteps: this.steps.length,
        step,
        segment: null,
        repeatIndex: 0,
        totalRepeats: 1,
        playbackRate: this.visualState.playbackRate || 1,
        html: step.html || this.visualState.stickyCueHtml || '',
        isWaitingGap: this.isWaitingGap,
        hideVideo: this.hideVideoActive,
        gapRemainingSec: this.gapRemainingSec
      };
    }

    const segment = this.resolveStepSegment(step);
    const totalRepeats = step.repeats || segment?.repeatCount || 1;
    const playbackRate = step.playbackRate
      || (segment?.playbackRate && segment.playbackRate !== 1 ? segment.playbackRate : null)
      || this.visualState.playbackRate
      || segment?.playbackRate
      || 1;
    const html = this.resolveStepHtml(step, segment);
    return {
      stepIndex: this.currentStepIndex,
      totalSteps: this.steps.length,
      step,
      segment,
      repeatIndex: this.currentRepeatIndex,
      totalRepeats,
      playbackRate,
      html,
      isWaitingGap: this.isWaitingGap,
      hideVideo: this.hideVideoActive,
      gapRemainingSec: this.gapRemainingSec
    };
  }

  resetVisualState() {
    this.visualState = LoopScriptEngine.getDefaultVisualState();
    if (this._mutedByVisibility && this.app?.video?.currentVideo) {
      try {
        const vid = this.app.video.currentVideo._realElement || this.app.video.currentVideo;
        if (vid) vid.muted = false;
      } catch (_) {}
      this._mutedByVisibility = false;
    }
    this._emit('visualState', { info: this.getActiveStepInfo() });
  }

  applyStepVisualEffect(step) {
    if (!step) return;
    if (step.type === 'visibility') {
      const nextVis = step.mode === 'toggle'
        ? !this.visualState.videoVisible
        : (step.mode === 'show');
      this.visualState.videoVisible = nextVis;
      this.visualState.visibilityFadeMs = step.fadeMs ?? 300;
      if (step.muteAudio && this.app?.video?.currentVideo) {
        try {
          const vid = this.app.video.currentVideo._realElement || this.app.video.currentVideo;
          if (vid) {
            vid.muted = !nextVis;
            this._mutedByVisibility = !nextVis;
          }
        } catch (_) {}
      }
      if (step.html) this.visualState.stickyCueHtml = step.html;
      this._emit('visualState', { step, info: this.getActiveStepInfo() });
    } else if (step.type === 'zoom') {
      this.visualState.zoom = {
        scale: step.scale ?? 1,
        x: step.x ?? 0.5,
        y: step.y ?? 0.5,
        durationMs: step.durationMs ?? 550,
        easing: step.easing || 'cubic-bezier(0.22, 1, 0.36, 1)'
      };
      if (step.html) this.visualState.stickyCueHtml = step.html;
      this._emit('visualState', { step, info: this.getActiveStepInfo() });
    } else if (step.type === 'speed') {
      this.visualState.playbackRate = step.rate || 1;
      if (this.app?.video?.currentVideo) {
        try { this.app.video.currentVideo.playbackRate = this.visualState.playbackRate; } catch (_) {}
      }
      if (step.html) this.visualState.stickyCueHtml = step.html;
      this._emit('visualState', { step, info: this.getActiveStepInfo() });
    } else if (step.type === 'cue') {
      this.visualState.stickyCueHtml = step.html || '';
      this._emit('visualState', { step, info: this.getActiveStepInfo() });
    }
  }

  play(startIndex = 0) {
      if (!this.steps.length) return false;
      this._clearGapTimers();
      if (this.app?.video) {
        this.app.video.clearSoloSegment({ silent: true });
        this.app.video.isLoopPaused = false;
      }
      this.isRunning = true;
      this.isPaused = false;
      this.isWaitingGap = false;
      this.hideVideoActive = false;
      this._pendingStartOffset = 0;
      this._instantChainCount = 0;
      this.visualState = LoopScriptEngine.getDefaultVisualState();
      this._emit('visualState', { info: null });
      return this.jumpToStep(Math.max(0, Math.min(this.steps.length - 1, startIndex)));
    }
  pause() {
    if (!this.isRunning) return;
    this.isPaused = true;
    if (this.isWaitingGap) {
      this._clearGapTimers();
    }
    const video = this.app?.video?.currentVideo;
    if (video && !video.paused) {
      try { video.pause(); } catch (_) {}
    }
    this._emit('pause', { info: this.getActiveStepInfo() });
  }

  resume() {
    if (!this.isRunning || !this.isPaused) return;
    this.isPaused = false;
    if (this.isWaitingGap && this.gapRemainingSec > 0.05) {
      this._startGapDelay(this.gapRemainingSec, this.hideVideoActive, () => this._advanceAfterStep());
      this._emit('resume', { info: this.getActiveStepInfo() });
      return;
    }
    const video = this.app?.video?.currentVideo;
    if (video && video.paused) {
      try { video.play(); } catch (_) {}
    }
    this._emit('resume', { info: this.getActiveStepInfo() });
  }

  stop(opts = {}) {
      const wasRunning = this.isRunning;
      this._clearGapTimers();
      this._clearSeekGuard();
      this.isRunning = false;
      this.isPaused = false;
      this.isWaitingGap = false;
      this.hideVideoActive = false;
      this.gapRemainingSec = 0;
      this._pendingStartOffset = 0;
      this._instantChainCount = 0;
      this.currentStepIndex = -1;
      this.currentRepeatIndex = 0;

      if (!opts.keepVisualState) {
        this.resetVisualState();
      }

      if (opts.pauseVideo && this.app?.video?.currentVideo) {
        try { this.app.video.currentVideo.pause(); } catch (_) {}
      }
      if (!opts.silentStop && (wasRunning || opts.forceEmit)) {
        this._emit('stop', { info: null });
      }
    }

  jumpToStep(index) {
      this._clearGapTimers();
      this._clearSeekGuard();
      this.isWaitingGap = false;
      this.hideVideoActive = false;
      this.gapRemainingSec = 0;

      if (index < 0 || index >= this.steps.length) {
        this.stop({ pauseVideo: true, silentStop: true });
        this._emit('complete', {});
        return false;
      }

      const step = this.steps[index];
      this.currentStepIndex = index;
      this.currentRepeatIndex = 0;

      // 1. Standalone WAIT / GAP item
      if (step.type === 'wait') {
        const sec = Number(step.seconds) || 0;
        if (sec < 0) {
          this._pendingStartOffset = Math.abs(sec);
          return this._advanceInstantStep();
        }
        if (sec === 0) {
          return this._advanceInstantStep();
        }
        this._instantChainCount = 0;
        const video = this.app?.video?.currentVideo;
        if (video && !video.paused) {
          try { video.pause(); } catch (_) {}
        }
        this.hideVideoActive = Boolean(step.hideVideo);
        this._emit('stepChange', { info: this.getActiveStepInfo() });
        this._startGapDelay(sec, this.hideVideoActive, () => this._advanceAfterStep());
        return true;
      }

      // 2. VISIBILITY / ZOOM / SPEED / CUE stage choreography events
      if (step.type === 'visibility' || step.type === 'speed') {
        this.applyStepVisualEffect(step);
        this._emit('stepChange', { info: this.getActiveStepInfo() });
        return this._advanceInstantStep();
      }

      if (step.type === 'zoom') {
        this.applyStepVisualEffect(step);
        this._emit('stepChange', { info: this.getActiveStepInfo() });
        if (step.waitForAnim && step.durationMs > 50) {
          this._instantChainCount = 0;
          this._startGapDelay(step.durationMs / 1000, false, () => this._advanceAfterStep());
          return true;
        }
        return this._advanceInstantStep();
      }

      if (step.type === 'cue') {
        this.applyStepVisualEffect(step);
        this._emit('stepChange', { info: this.getActiveStepInfo() });
        if (step.holdSec > 0) {
          this._instantChainCount = 0;
          const video = this.app?.video?.currentVideo;
          if (video && !video.paused) {
            try { video.pause(); } catch (_) {}
          }
          this._startGapDelay(step.holdSec, false, () => this._advanceAfterStep());
          return true;
        }
        return this._advanceInstantStep();
      }

      // 3. SEGMENT item
      let targetIdx = index;
      let curStep = step;
      let segment = this.resolveStepSegment(curStep);
      while (curStep && curStep.type === 'segment' && !segment && targetIdx + 1 < this.steps.length) {
        targetIdx++;
        curStep = this.steps[targetIdx];
        if (curStep.type !== 'segment') return this.jumpToStep(targetIdx);
        segment = this.resolveStepSegment(curStep);
      }

      if (!segment) {
        this.stop({ pauseVideo: true });
        this._emit('error', { message: `Segment not found for step #${index + 1}` });
        return false;
      }

      this._instantChainCount = 0;
      this.currentStepIndex = targetIdx;
      this.currentRepeatIndex = 0;
      this.hideVideoActive = false;

      const segIdx = this.app?.segments?.segments?.indexOf(segment);
      if (segIdx !== undefined && segIdx >= 0) {
        this.app.segments.currentIndex = segIdx;
      }

      const offset = this._pendingStartOffset || 0;
      this._pendingStartOffset = 0;
      const startAt = Math.min(Math.max(segment.times[0], segment.times[0] + offset), Math.max(segment.times[0], segment.times[1] - 0.1));

      const rate = curStep.playbackRate
        || (segment.playbackRate && segment.playbackRate !== 1 ? segment.playbackRate : null)
        || this.visualState.playbackRate
        || segment.playbackRate
        || 1;
      const video = this.app?.video?.currentVideo;
      if (video) {
        try { video.playbackRate = rate; } catch (_) {}
        this._seekVideo(video, startAt);
        if (!this.isPaused) {
          try { video.play(); } catch (_) {}
        }
      }

      if (this.app?.timeline) this.app.timeline.update();
      this._emit('stepChange', { info: this.getActiveStepInfo() });
      return true;
    }
  _advanceInstantStep() {
    if (!this.isRunning) return false;
    this._instantChainCount++;
    if (this._instantChainCount >= Math.max(2, this.steps.length)) {
      // Prevent tight synchronous recursion when script has only instant events + loopScript
      this._instantChainCount = 0;
      this._chainTimeout = setTimeout(() => {
        this._chainTimeout = null;
        if (this.isRunning && !this.isPaused) this._advanceAfterStep();
      }, 250);
      return true;
    }
    return this._advanceAfterStep();
  }

  nextStep() {
      if (!this.steps.length) return false;
      const next = this.currentStepIndex + 1;
      if (next >= this.steps.length) {
        if (this.loopScript) return this.jumpToStep(0);
        this.stop({ pauseVideo: true, silentStop: true });
        this._emit('complete', {});
        return false;
      }
      return this.jumpToStep(next);
    }
  prevStep() {
    if (!this.steps.length) return false;
    const prev = Math.max(0, this.currentStepIndex - 1);
    return this.jumpToStep(prev);
  }

  tick(currentTime) {
      if (!this.isRunning || this.isPaused || this.isWaitingGap) return false;
      const info = this.getActiveStepInfo();
      if (!info || !info.segment) return false;

      const video = this.app?.video?.currentVideo;
      if (video?.seeking) return false;

      const isEnded = Boolean(video?.ended);
      const { step, segment, totalRepeats } = info;
      const target = this._seekTargetTime;

      if (this._seekInFlight) {
        const landedAtTarget = target != null && Math.abs(currentTime - target) < 0.08;
        if (landedAtTarget) {
          this._clearSeekGuard();
        } else if (Date.now() < this._seekGuardUntil) {
          return false;
        } else if (video && target != null && this._seekRetries < 1) {
          this._seekRetries++;
          this._seekGuardUntil = Date.now() + 1500;
          video.currentTime = target;
          return false;
        } else {
          this._clearSeekGuard();
        }
      }

      if (currentTime >= segment.times[1] - 0.015 || isEnded) {
        if (this.currentRepeatIndex + 1 < totalRepeats) {
          this.currentRepeatIndex++;
          if (video) {
            this._seekVideo(video, segment.times[0]);
            if (!this.isPaused && (video.paused || isEnded)) {
              try { video.play(); } catch (_) {}
            }
          }
          this._emit('repeat', { info: this.getActiveStepInfo() });
          return true;
        }

        if (step.delayAfter > 0) {
          if (video && !video.paused) {
            try { video.pause(); } catch (_) {}
          }
          this._startGapDelay(step.delayAfter, false, () => this._advanceAfterStep());
          return true;
        }

        this._advanceAfterStep();
        return true;
      }
      return false;
    }
  _advanceAfterStep() {
      if (!this.isRunning) return false;
      const nextIdx = this.currentStepIndex + 1;
      if (nextIdx < this.steps.length) {
        return this.jumpToStep(nextIdx);
      } else if (this.loopScript) {
        return this.jumpToStep(0);
      } else {
        this.stop({ pauseVideo: true, silentStop: true });
        this._emit('complete', {});
        return false;
      }
    }
  _startGapDelay(seconds, hideVideo, onDone) {
    this._clearGapTimers();
    this.isWaitingGap = true;
    this.hideVideoActive = Boolean(hideVideo);
    this._gapTotalMs = Math.max(50, Math.round(seconds * 1000));
    this._gapStartedAt = Date.now();
    this.gapRemainingSec = this._gapTotalMs / 1000;
    this._emit('gapStart', { info: this.getActiveStepInfo() });

    this._gapTickInterval = setInterval(() => {
      const elapsed = Date.now() - this._gapStartedAt;
      this.gapRemainingSec = Math.max(0, (this._gapTotalMs - elapsed) / 1000);
      this._emit('gapTick', { info: this.getActiveStepInfo() });
    }, 100);

    this._gapTimer = setTimeout(() => {
      this._clearGapTimers();
      this.isWaitingGap = false;
      this.hideVideoActive = false;
      this.gapRemainingSec = 0;
      if (typeof onDone === 'function') onDone();
    }, this._gapTotalMs);
  }

  _clearGapTimers() {
    if (this._gapTimer) {
      clearTimeout(this._gapTimer);
      this._gapTimer = null;
    }
    if (this._gapTickInterval) {
      clearInterval(this._gapTickInterval);
      this._gapTickInterval = null;
    }
    if (this._chainTimeout) {
      clearTimeout(this._chainTimeout);
      this._chainTimeout = null;
    }
  }

  /**
   * Compact Script DSL (one command per line):
   *   Loop 7 x2 @0.75x | <h3>Slow Solo</h3>
   *   wait 5s hide | <p>Your turn — practice without video!</p>
   *   wait -0.5s
   *   hide 350ms
   *   show 350ms
   *   toggle
   *   zoom 2.2x @0.35,0.65 650ms
   *   zoom reset 500ms
   *   speed 0.75x
   *   cue 2s | <h3>Watch the thumb!</h3>
   */
  parseScriptText(text) {
    const lines = String(text || '').split(/\r?\n/);
    const parsed = [];
    for (const rawLine of lines) {
      const line = rawLine.trim();
      if (!line || line.startsWith('#') || line.startsWith('//')) continue;

      const pipeIdx = line.indexOf('|');
      const cmdPart = (pipeIdx >= 0 ? line.slice(0, pipeIdx) : line).trim();
      const htmlPart = pipeIdx >= 0 ? line.slice(pipeIdx + 1).trim() : '';

      // Wait / pause / overlap
      const waitMatch = cmdPart.match(/^(?:wait|pause|skip|gap|blank)\s+(-?\d+(?:\.\d+)?)s?(?:\s+(hide|blank|black))?$/i);
      if (waitMatch) {
        parsed.push({
          type: 'wait',
          seconds: parseFloat(waitMatch[1]),
          hideVideo: Boolean(waitMatch[2] || /^blank\b/i.test(cmdPart)),
          html: htmlPart
        });
        continue;
      }

      // Visibility: hide / show / toggle [fadeMs] [mute]
      const visMatch = cmdPart.match(/^(?:video\s+)?(hide|show|toggle)(?:\s+(\d+)ms)?(?:\s+(mute))?$/i);
      if (visMatch) {
        parsed.push({
          type: 'visibility',
          mode: visMatch[1].toLowerCase(),
          fadeMs: visMatch[2] ? parseInt(visMatch[2], 10) : 300,
          muteAudio: Boolean(visMatch[3]),
          html: htmlPart
        });
        continue;
      }

      // Zoom: zoom reset [500ms] OR zoom 2.2x [@0.35,0.65] [650ms] [wait]
      const zoomResetMatch = cmdPart.match(/^zoom\s+reset(?:\s+(\d+)ms)?(?:\s+(wait))?$/i);
      if (zoomResetMatch) {
        parsed.push({
          type: 'zoom',
          scale: 1,
          x: 0.5,
          y: 0.5,
          durationMs: zoomResetMatch[1] ? parseInt(zoomResetMatch[1], 10) : 500,
          waitForAnim: Boolean(zoomResetMatch[2]),
          html: htmlPart
        });
        continue;
      }
      const zoomMatch = cmdPart.match(/^zoom\s+(\d+(?:\.\d+)?)x?(?:\s+@?(\d+(?:\.\d+)?)\s*,\s*(\d+(?:\.\d+)?))?(?:\s+(\d+)ms)?(?:\s+(wait))?$/i);
      if (zoomMatch) {
        parsed.push({
          type: 'zoom',
          scale: parseFloat(zoomMatch[1]),
          x: zoomMatch[2] !== undefined ? parseFloat(zoomMatch[2]) : 0.5,
          y: zoomMatch[3] !== undefined ? parseFloat(zoomMatch[3]) : 0.5,
          durationMs: zoomMatch[4] ? parseInt(zoomMatch[4], 10) : 650,
          waitForAnim: Boolean(zoomMatch[5]),
          html: htmlPart
        });
        continue;
      }

      // Speed: speed 0.75x
      const speedMatch = cmdPart.match(/^(?:speed|rate)\s+@?(\d+(?:\.\d+)?)x?$/i);
      if (speedMatch) {
        parsed.push({
          type: 'speed',
          rate: parseFloat(speedMatch[1]),
          html: htmlPart
        });
        continue;
      }

      // Cue: cue [2s] | <html>
      const cueMatch = cmdPart.match(/^cue(?:\s+(\d+(?:\.\d+)?)s?)?$/i);
      if (cueMatch) {
        parsed.push({
          type: 'cue',
          holdSec: cueMatch[1] ? parseFloat(cueMatch[1]) : 0,
          html: htmlPart
        });
        continue;
      }

      // Segment
      let rest = cmdPart.replace(/^(?:play|jump(?:\s+to)?|goto)\s+/i, '').trim();
      let repeats = null;
      let delayAfter = 0;
      let playbackRate = null;

      rest = rest.replace(/(?:^|\s)(?:x|×)(\d+)(?=\s|$)/i, (_, n) => {
        repeats = parseInt(n, 10);
        return ' ';
      });
      rest = rest.replace(/(?:^|\s)(?:wait|pause|delay)\s+(\d+(?:\.\d+)?)s?(?=\s|$)/i, (_, s) => {
        delayAfter = parseFloat(s);
        return ' ';
      });
      rest = rest.replace(/(?:^|\s)@(\d+(?:\.\d+)?)x?(?=\s|$)/i, (_, r) => {
        playbackRate = parseFloat(r);
        return ' ';
      });

      const loopName = rest.trim().replace(/^["']|["']$/g, '');
      if (!loopName) continue;

      const matchedSeg = this.app?.segments?.getByName?.(loopName) || null;
      parsed.push({
        type: 'segment',
        loopId: matchedSeg ? matchedSeg.id : null,
        loopName: matchedSeg ? matchedSeg.name : loopName,
        repeats,
        delayAfter,
        playbackRate,
        html: htmlPart
      });
    }
    return parsed;
  }

  loadFromScriptText(text) {
    const items = this.parseScriptText(text);
    this.stop();
    this.steps = [];
    items.forEach(item => this.addStep(item));
    return this.steps;
  }

  toScriptText() {
    return this.steps.map((step) => {
      const suffix = step.html && step.html.trim()
        ? ' | ' + step.html.replace(/\r?\n/g, ' ').trim()
        : '';

      if (step.type === 'wait') {
        return `wait ${step.seconds}s` + (step.hideVideo ? ' hide' : '') + suffix;
      }
      if (step.type === 'visibility') {
        return `${step.mode} ${step.fadeMs}ms` + (step.muteAudio ? ' mute' : '') + suffix;
      }
      if (step.type === 'zoom') {
        if (step.scale <= 1.01) {
          return `zoom reset ${step.durationMs}ms` + (step.waitForAnim ? ' wait' : '') + suffix;
        }
        return `zoom ${step.scale}x @${Number(step.x).toFixed(2)},${Number(step.y).toFixed(2)} ${step.durationMs}ms`
          + (step.waitForAnim ? ' wait' : '')
          + suffix;
      }
      if (step.type === 'speed') {
        return `speed ${step.rate}x` + suffix;
      }
      if (step.type === 'cue') {
        return (step.holdSec > 0 ? `cue ${step.holdSec}s` : 'cue') + suffix;
      }

      const seg = this.resolveStepSegment(step);
      const name = seg?.name || step.loopName || step.loopId || 'Loop';
      const parts = [name];
      if (step.repeats) parts.push(`x${step.repeats}`);
      if (step.playbackRate && step.playbackRate !== 1) parts.push(`@${step.playbackRate}x`);
      if (step.delayAfter > 0) parts.push(`wait ${step.delayAfter}s`);
      return parts.join(' ') + suffix;
    }).join('\n');
  }

  toJSON() {
    return {
      loopScript: this.loopScript,
      steps: this.steps.map(s => ({ ...s }))
    };
  }

  loadJSON(data) {
      this.stop();
      this.steps = [];
      if (!data) {
        this._emit('stepsChanged', { action: 'load', steps: this.steps });
        return this.steps;
      }
      const list = Array.isArray(data) ? data : (Array.isArray(data.steps) ? data.steps : []);
      if (!Array.isArray(data) && typeof data.loopScript === 'boolean') {
        this.loopScript = data.loopScript;
      }
      list.forEach(item => this.addStep(item));
      return this.steps;
    }
  destroy() {
    this.stop();
    this._listeners.clear();
  }

  _clearSeekGuard() {
      this._seekInFlight = false;
      this._seekTargetTime = null;
      this._seekGuardUntil = 0;
      this._seekRetries = 0;
      if (this._seekedCleanup) {
        try { this._seekedCleanup(); } catch (_) {}
        this._seekedCleanup = null;
      }
    }

  _seekVideo(video, startAt) {
      this._clearSeekGuard();
      if (!video) return;

      const alreadyAtTarget = Math.abs((video.currentTime || 0) - startAt) < 0.04;
      this._seekTargetTime = startAt;
      this._seekRetries = 0;

      if (!alreadyAtTarget) {
        this._seekInFlight = true;
        this._seekGuardUntil = Date.now() + 2000;
        const realEl = video._realElement || null;
        if (realEl && typeof realEl.addEventListener === 'function' && video.isNative) {
          const onSeeked = () => {
            this._seekInFlight = false;
            this._seekGuardUntil = 0;
            if (this._seekedCleanup) {
              const fn = this._seekedCleanup;
              this._seekedCleanup = null;
              fn();
            }
          };
          realEl.addEventListener('seeked', onSeeked, { once: true });
          this._seekedCleanup = () => {
            try { realEl.removeEventListener('seeked', onSeeked); } catch (_) {}
          };
        }
      }

      video.currentTime = startAt;
    }
}

globalThis.LoopScriptEngine = LoopScriptEngine;
if (typeof module !== 'undefined' && module.exports) module.exports = LoopScriptEngine;
class VideoAdapter {

  constructor(source, onTimeUpdate) {
      this.source = source;
      this.isIframe = source && source.tagName === 'IFRAME';
      this.isCustom = source && typeof source.getCurrentRawTime === 'function';
      this.isNative = !this.isIframe && !this.isCustom;

      this.ytPlayer = null;
      this.ytReady = false;
      this.ytPaused = true;
      this.ytDuration = 0;

      this._timeupdateCb = onTimeUpdate;
      this._timer = null;
      this._rafId = 0;
      this._nativeHandler = null;
      this._endedHandler = null;
      this._destroyed = false;

      if (this.isIframe) {
        this._initYT();
      } else if (this.isNative) {
        this._nativeHandler = () => {
          if (this._timeupdateCb) this._timeupdateCb();
        };
        this._endedHandler = () => {
          if (this._timeupdateCb) this._timeupdateCb();
        };
        this.source.addEventListener('timeupdate', this._nativeHandler);
        this.source.addEventListener('ended', this._endedHandler);
        this._startPrecisionLoop();
      } else if (this.isCustom) {
        this._timer = setInterval(() => {
          if (!this.paused && this._timeupdateCb) this._timeupdateCb();
        }, 33);
      }
    }
  _startPrecisionLoop() {
    if (typeof requestAnimationFrame === 'undefined') return;
    const step = () => {
      if (this._destroyed) return;
      if (this.isNative && !this.source.paused && !this.source.ended && this._timeupdateCb) {
        this._timeupdateCb();
      }
      this._rafId = requestAnimationFrame(step);
    };
    this._rafId = requestAnimationFrame(step);
  }

  set ontimeupdate(cb) {
    this._timeupdateCb = cb;
  }

  _initYT() {
    if (!this.source.src.includes('enablejsapi=1')) {
      this.source.src +=
        (this.source.src.includes('?') ? '&' : '?') + 'enablejsapi=1';
    }
    const init = () => {
      this.ytPlayer = new window.YT.Player(this.source, {
        events: {
          onReady: () => {
            this.ytReady = true;
            this.ytDuration = this.ytPlayer.getDuration();
            this._timer = setInterval(() => {
              if (!this.paused && this._timeupdateCb) this._timeupdateCb();
            }, 33);
          },
          onStateChange: (e) => {
            this.ytPaused = e.data !== window.YT.PlayerState.PLAYING;
          },
        },
      });
    };
    if (window.YT && window.YT.Player) init();
    else {
      const s = document.createElement('script');
      s.src = 'https://www.youtube.com/iframe_api';
      document.body.appendChild(s);
      const old = window.onYouTubeIframeAPIReady;
      window.onYouTubeIframeAPIReady = () => {
        if (old) old();
        init();
      };
    }
  }

  get currentTime() {
    if (this.isNative) return this.source.currentTime || 0;
    if (this.isIframe) return this.ytReady ? this.ytPlayer.getCurrentTime() || 0 : 0;
    if (this.isCustom) {
      return this.source.getAccurateTime
        ? this.source.getAccurateTime().time
        : this.source.getCurrentRawTime();
    }
    return 0;
  }

  set currentTime(val) {
    const t = Math.max(0, Number(val) || 0);
    if (this.isNative) this.source.currentTime = t;
    else if (this.isIframe) {
      if (this.ytReady) this.ytPlayer.seekTo(t, true);
    } else if (this.isCustom) this.source.seekTo(t);
  }

  get duration() {
    if (this.isNative) return Number.isFinite(this.source.duration) ? this.source.duration : 0;
    if (this.isIframe) return this.ytReady ? this.ytPlayer.getDuration() || 0 : 0;
    if (this.isCustom) return this.source.getDuration();
    return 0;
  }

  get paused() {
    if (this.isNative) return this.source.paused;
    if (this.isIframe) return this.ytPaused;
    if (this.isCustom) return !this.source.isPlaying();
    return true;
  }

  get playbackRate() {
    if (this.isNative) return this.source.playbackRate || 1;
    if (this.isIframe && this.ytReady && this.ytPlayer.getPlaybackRate) {
      return this.ytPlayer.getPlaybackRate() || 1;
    }
    return 1;
  }

  set playbackRate(val) {
    const r = Math.max(0.25, Math.min(2.5, Number(val) || 1));
    if (this.isNative) this.source.playbackRate = r;
    else if (this.isIframe && this.ytReady && this.ytPlayer.setPlaybackRate) {
      this.ytPlayer.setPlaybackRate(r);
    }
  }

  play() {
    if (this.isNative) {
      const p = this.source.play();
      if (p && typeof p.catch === 'function') p.catch(() => {});
    } else if (this.isIframe) {
      if (this.ytReady) this.ytPlayer.playVideo();
    } else if (this.isCustom) this.source.play();
  }

  pause() {
    if (this.isNative) this.source.pause();
    else if (this.isIframe) {
      if (this.ytReady) this.ytPlayer.pauseVideo();
    } else if (this.isCustom) this.source.pause();
  }

  get volume() {
    if (this.isCustom) return this.source.getVolume() / 100;
    if (this.isIframe && this.ytReady) return this.ytPlayer.getVolume() / 100;
    return this.source.volume;
  }

  set volume(val) {
    const v = Math.max(0, Math.min(1, Number(val) || 0));
    if (this.isCustom) this.source.setVolume(v * 100);
    else if (this.isIframe && this.ytReady) this.ytPlayer.setVolume(v * 100);
    else if (this.isNative) this.source.volume = v;
  }

  get controls() {
    if (this.isCustom) return !!this.source.options?.controls;
    return this.source.controls;
  }

  set controls(val) {
    if (this.isNative) this.source.controls = val;
  }

  getBoundingClientRect() {
    return this.isCustom && this.source.container
      ? this.source.container.getBoundingClientRect()
      : this.source.getBoundingClientRect();
  }

  get style() {
    return this.isCustom && this.source.container
      ? this.source.container.style
      : this.source.style;
  }

  get _realElement() {
    return this.isCustom && this.source.container
      ? this.source.container
      : this.source;
  }

  addEventListener(e, cb, opts) {
    this._realElement.addEventListener(e, cb, opts);
  }

  removeEventListener(e, cb, opts) {
    this._realElement.removeEventListener(e, cb, opts);
  }

  setAttribute(k, v) {
    this._realElement.setAttribute(k, v);
  }

  removeAttribute(k) {
    this._realElement.removeAttribute(k);
  }

  destroy() {
      this._destroyed = true;
      if (this._timer) {
        clearInterval(this._timer);
        this._timer = null;
      }
      if (this._rafId && typeof cancelAnimationFrame !== 'undefined') {
        cancelAnimationFrame(this._rafId);
        this._rafId = 0;
      }
      if (this.isNative && this.source) {
        if (this._nativeHandler) {
          this.source.removeEventListener('timeupdate', this._nativeHandler);
          this._nativeHandler = null;
        }
        if (this._endedHandler) {
          this.source.removeEventListener('ended', this._endedHandler);
          this._endedHandler = null;
        }
      }
    }
  get seeking() {
      if (this.isNative) return Boolean(this.source.seeking);
      return false;
    }

  get ended() {
      if (this.isNative) return Boolean(this.source.ended);
      return false;
    }
}

class VideoController {

  constructor(app) {
      this.app = app;
      this.currentVideo = null;
      this.currentAdapter = null;
      this.isLoopPaused = true;
      this.currentPlayCount = 0;
      this.soloSegmentId = null;
      this._lastCueSegmentId = null;
      this._seekInFlight = false;
      this._seekTarget = null;
      this._seekGuardUntil = 0;
      this._seekedCleanup = null;
    }
  init(videoElement = null) {
    if (videoElement) {
      this.setCurrentVideo(videoElement);
    } else {
      this.getVideo((video) => {
        if (video) {
          this.setCurrentVideo(video);
        }
      });
    }
  }

  setCurrentVideo(videoElement) {
    if (this.currentAdapter) {
      this.currentAdapter.destroy();
    }

    const source = videoElement._realElement
      ? videoElement.source
      : videoElement;

    this.currentAdapter = new VideoAdapter(source);
    this.currentVideo = this.currentAdapter;
    this._lastCueSegmentId = null;

    if (this.app?.timeline) {
      this.app.timeline.show(true);
    }
    this.currentVideo.ontimeupdate = this.handleLoop.bind(this);

    if (this.app && typeof this.app.onVideoReady === 'function') {
      try {
        this.app.onVideoReady(this.currentVideo);
      } catch (e) {
        console.warn('VideoController: onVideoReady callback failed', e);
      }
    }
  }

  scrub(amount, callback) {
    if (this.currentVideo) {
      const dur = this.currentVideo.duration || Infinity;
      this.currentVideo.currentTime = Math.max(0, Math.min(dur, this.currentVideo.currentTime + amount));
      this.handleLoop(callback);
    }
  }

  handleLoop(callback) {
      if (!this.currentVideo) {
        if (typeof callback === 'function') callback();
        return;
      }

      if (this.currentVideo.seeking) {
        if (typeof callback === 'function') callback();
        return;
      }

      const currentTime = this.currentVideo.currentTime;
      const isEnded = Boolean(this.currentVideo.ended);

      // 1. If a custom LoopScriptEngine sequence is running, let it drive playback
      if (this.app?.script && this.app.script.isRunning) {
        this.app.script.tick(currentTime);
        if (typeof callback === 'function') callback();
        return;
      }

      const segments = this.app?.segments?.segments || [];

      // Respect in-flight seeks so stale currentTime frames never skip or scramble order
      if (this._seekInFlight) {
        const landed = this._seekTarget != null && Math.abs(currentTime - this._seekTarget) < 0.08;
        if (landed) {
          this._clearSeekGuard();
        } else if (Date.now() < this._seekGuardUntil) {
          if (typeof callback === 'function') callback();
          return;
        } else {
          this._clearSeekGuard();
        }
      }

      // 2. Solo-loop mode: stay strictly locked onto this single clip
      if (!this.isLoopPaused && this.soloSegmentId) {
        const soloIdx = segments.findIndex(s => s.id === this.soloSegmentId);
        if (soloIdx === -1) {
          this.clearSoloSegment();
        } else {
          const soloSeg = segments[soloIdx];
          if (this.app.segments.currentIndex !== soloIdx) {
            this.app.segments.currentIndex = soloIdx;
            if (this.app?.timeline) this.app.timeline.update();
          }
          if (this._lastCueSegmentId !== soloSeg.id) {
            this._lastCueSegmentId = soloSeg.id;
            if (this.app && typeof this.app._emitCueForSegment === 'function') {
              this.app._emitCueForSegment(soloSeg, { source: 'solo' });
            }
            if (this.app && typeof this.app._notifyStateChange === 'function') {
              this.app._notifyStateChange('playheadSegment', { segment: soloSeg, index: soloIdx, mode: 'solo' });
            }
          }
          if (currentTime >= soloSeg.times[1] - 0.015 || isEnded || currentTime < soloSeg.times[0] - 0.05) {
            this.seekTo(soloSeg.times[0]);
            if (this.currentVideo.paused && isEnded) {
              try { this.currentVideo.play(); } catch (_) {}
            }
          }
          if (typeof callback === 'function') callback();
          return;
        }
      }

      // 3. Playhead segment & accompanying HTML cue tracking (even when loop-pause is ON)
      const activeIndex = segments.findIndex((s) => s.contains(currentTime));
      const activeSeg = activeIndex !== -1 ? segments[activeIndex] : null;
      if (activeSeg && activeSeg.id !== this._lastCueSegmentId) {
        this._lastCueSegmentId = activeSeg.id;
        if (this.isLoopPaused && this.app.segments.currentIndex !== activeIndex) {
          this.app.segments.currentIndex = activeIndex;
          if (this.app?.timeline) this.app.timeline.update();
        }
        if (this.app && typeof this.app._emitCueForSegment === 'function') {
          this.app._emitCueForSegment(activeSeg, { source: 'playhead' });
        }
        if (this.app && typeof this.app._notifyStateChange === 'function') {
          this.app._notifyStateChange('playheadSegment', { segment: activeSeg, index: activeIndex, mode: this.isLoopPaused ? 'video' : 'loop' });
        }
      } else if (!activeSeg && this._lastCueSegmentId && this.isLoopPaused) {
        this._lastCueSegmentId = null;
        if (this.app && typeof this.app._emitCueForSegment === 'function') {
          this.app._emitCueForSegment(null, { source: 'playhead' });
        }
        if (this.app && typeof this.app._notifyStateChange === 'function') {
          this.app._notifyStateChange('playheadSegment', { segment: null, index: -1, mode: 'video' });
        }
      }

      if (this.isLoopPaused || segments.length === 0) {
        if (typeof callback === 'function') callback();
        return;
      }

      // 4. Multi-segment ordered loop playback
      let currentIndex = this.app.segments.currentIndex;
      if (currentIndex < 0 || currentIndex >= segments.length) {
        currentIndex = activeIndex !== -1 ? activeIndex : 0;
        this.app.segments.currentIndex = currentIndex;
      }

      if (activeIndex !== -1 && activeIndex !== currentIndex) {
        this.app.segments.currentIndex = activeIndex;
        this.currentPlayCount = 0;
        if (activeSeg?.playbackRate) {
          try { this.currentVideo.playbackRate = activeSeg.playbackRate; } catch (_) {}
        }
        if (this.app?.timeline) this.app.timeline.update();
        if (this.app && typeof this.app._notifyStateChange === 'function') {
          this.app._notifyStateChange('activeChange', {
            segment: activeSeg,
            index: activeIndex,
            repeatIndex: 0,
            totalRepeats: activeSeg?.repeatCount || 1
          });
        }
        if (typeof callback === 'function') callback();
        return;
      }

      const currentSegment = segments[currentIndex];
      if (!currentSegment) {
        if (typeof callback === 'function') callback();
        return;
      }

      if (currentTime >= currentSegment.times[1] - 0.015 || isEnded) {
        if (this.currentPlayCount < currentSegment.repeatCount - 1) {
          this.currentPlayCount++;
          this.seekTo(currentSegment.times[0]);
          if (this.currentVideo.paused && isEnded) {
            try { this.currentVideo.play(); } catch (_) {}
          }
          if (this.app && typeof this.app._notifyStateChange === 'function') {
            this.app._notifyStateChange('loopRepeat', {
              segment: currentSegment,
              index: currentIndex,
              repeatIndex: this.currentPlayCount,
              totalRepeats: currentSegment.repeatCount
            });
          }
        } else {
          this.currentPlayCount = 0;
          const nextIndex = (currentIndex + 1) % segments.length;
          this.app.segments.currentIndex = nextIndex;
          const nextSeg = segments[nextIndex];
          this.seekTo(nextSeg.times[0]);
          if (this.currentVideo.paused && isEnded) {
            try { this.currentVideo.play(); } catch (_) {}
          }
          if (nextSeg?.playbackRate) {
            try { this.currentVideo.playbackRate = nextSeg.playbackRate; } catch (_) {}
          }
          this._lastCueSegmentId = nextSeg.id;
          if (this.app && typeof this.app._emitCueForSegment === 'function') {
            this.app._emitCueForSegment(nextSeg, { source: 'loop-advance' });
          }
          if (this.app?.timeline) this.app.timeline.update();
          if (this.app && typeof this.app._notifyStateChange === 'function') {
            this.app._notifyStateChange('activeChange', {
              segment: nextSeg,
              index: nextIndex,
              repeatIndex: 0,
              totalRepeats: nextSeg?.repeatCount || 1
            });
          }
        }
      } else if (currentTime < currentSegment.times[0] - 0.05 && activeIndex === -1) {
        const nextSegmentIndex = segments.findIndex((s) => s.times[0] > currentTime);
        const targetIndex = nextSegmentIndex !== -1 ? nextSegmentIndex : 0;
        const targetSeg = segments[targetIndex];
        this.app.segments.currentIndex = targetIndex;
        this.currentPlayCount = 0;
        this.seekTo(targetSeg.times[0]);
        if (targetSeg?.playbackRate) {
          try { this.currentVideo.playbackRate = targetSeg.playbackRate; } catch (_) {}
        }
        this._lastCueSegmentId = targetSeg.id;
        if (this.app && typeof this.app._emitCueForSegment === 'function') {
          this.app._emitCueForSegment(targetSeg, { source: 'loop-advance' });
        }
        if (this.app?.timeline) this.app.timeline.update();
        if (this.app && typeof this.app._notifyStateChange === 'function') {
          this.app._notifyStateChange('activeChange', {
            segment: targetSeg,
            index: targetIndex,
            repeatIndex: 0,
            totalRepeats: targetSeg?.repeatCount || 1
          });
        }
      }

      if (typeof callback === 'function') callback();
    }
  toggleLoopPause() {
      this.isLoopPaused = !this.isLoopPaused;
      if (this.isLoopPaused) {
        this.soloSegmentId = null;
      }
      this.getVideo((videoAdapter) => {
        if (!this.isLoopPaused && videoAdapter && videoAdapter.paused) {
          videoAdapter.play();
        }
      });
      if (this.app?.timeline) this.app.timeline.update();
      if (this.app && typeof this.app._notifyStateChange === 'function') {
        this.app._notifyStateChange('loopToggle', {
          isLoopPaused: this.isLoopPaused,
          soloSegmentId: this.soloSegmentId
        });
      }
      if (this.app?.dumpState) this.app.dumpState('Toggle Loop Pause');
    }
  getVideo(callback) {
    const isVisible = (v) => {
      if (!v) return false;
      const el = v._realElement || v;
      if (!el.getBoundingClientRect) return true;
      const r = el.getBoundingClientRect();
      return (
        r.width > 0 &&
        r.height > 0 &&
        window.getComputedStyle(el).display !== 'none' &&
        window.getComputedStyle(el).visibility !== 'hidden'
      );
    };

    if (!this.currentVideo || !isVisible(this.currentVideo)) {
      let bestSource = null;

      if (this.app && typeof this.app.findBestVideoElement === 'function') {
        bestSource = this.app.findBestVideoElement();
      }

      if (!bestSource) {
        if (window.projectApp?.gt?.videoPlayer) {
          bestSource = window.projectApp.gt.videoPlayer;
        } else if (window.VideoPlayer?.allPlayers?.length > 0) {
          bestSource = window.VideoPlayer.allPlayers[0];
        }
      }

      if (!bestSource) {
        const all = Array.from(document.querySelectorAll('video'));
        bestSource =
          all.find((v) => isVisible(v) && !v.paused) ||
          all.find((v) => isVisible(v));
      }

      if (bestSource) {
        if (!this.currentAdapter || this.currentAdapter.source !== bestSource) {
          this.setCurrentVideo(bestSource);
        }
      }
    }

    callback(this.currentVideo);
  }

  destroy() {
      this._clearSeekGuard();
      this.soloSegmentId = null;
      if (this.currentAdapter) {
        this.currentAdapter.destroy();
        this.currentAdapter = null;
      }
      this.currentVideo = null;
    }
  _clearSeekGuard() {
      this._seekInFlight = false;
      this._seekTarget = null;
      this._seekGuardUntil = 0;
      if (this._seekedCleanup) {
        try { this._seekedCleanup(); } catch (_) {}
        this._seekedCleanup = null;
      }
    }

  seekTo(time, opts = {}) {
      if (!this.currentVideo) return;
      const dur = Number.isFinite(this.currentVideo.duration) && this.currentVideo.duration > 0
        ? this.currentVideo.duration
        : Infinity;
      const target = Math.max(0, Math.min(dur, Number(time) || 0));
      this._clearSeekGuard();

      const alreadyThere = Math.abs((this.currentVideo.currentTime || 0) - target) < 0.04;
      this._seekTarget = target;

      if (!alreadyThere) {
        this._seekInFlight = true;
        this._seekGuardUntil = Date.now() + (opts.guardMs || 1500);
        const realEl = this.currentVideo._realElement || null;
        if (realEl && typeof realEl.addEventListener === 'function' && this.currentVideo.isNative) {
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

      this.currentVideo.currentTime = target;
    }

  setSoloSegment(segId, opts = {}) {
      const seg = segId ? this.app?.segments?.getById(segId) : null;
      if (!seg) {
        return this.clearSoloSegment(opts);
      }
      if (this.app?.script?.isRunning) {
        this.app.script.stop({ pauseVideo: false });
      }
      this.soloSegmentId = seg.id;
      this.isLoopPaused = false;
      this.currentPlayCount = 0;

      const idx = this.app.segments.segments.indexOf(seg);
      if (idx >= 0) this.app.segments.currentIndex = idx;

      if (this.currentVideo && opts.seek !== false) {
        const curT = this.currentVideo.currentTime || 0;
        const alreadyInside = seg.contains(curT) && curT < seg.times[1] - 0.15;
        if (!alreadyInside || opts.forceSeek) {
          this.seekTo(seg.times[0]);
        }
        if (seg.playbackRate) {
          try { this.currentVideo.playbackRate = seg.playbackRate; } catch (_) {}
        }
        if (opts.play !== false && this.currentVideo.paused) {
          try { this.currentVideo.play(); } catch (_) {}
        }
      }

      this._lastCueSegmentId = seg.id;
      if (this.app?.timeline) this.app.timeline.update();
      if (this.app && typeof this.app._emitCueForSegment === 'function') {
        this.app._emitCueForSegment(seg, { source: 'solo' });
      }
      if (this.app && typeof this.app._notifyStateChange === 'function') {
        this.app._notifyStateChange('soloChange', { soloSegmentId: this.soloSegmentId, segment: seg });
      }
      return seg;
    }

  clearSoloSegment(opts = {}) {
      if (!this.soloSegmentId && !opts.forceEmit) return false;
      const prevId = this.soloSegmentId;
      this.soloSegmentId = null;
      if (opts.pauseLoop) {
        this.isLoopPaused = true;
      }
      if (this.app?.timeline) this.app.timeline.update();
      if (!opts.silent && this.app && typeof this.app._notifyStateChange === 'function') {
        this.app._notifyStateChange('soloChange', { soloSegmentId: null, previousSoloId: prevId });
      }
      return true;
    }

  toggleSoloSegment(segId, opts = {}) {
      if (!segId) return this.clearSoloSegment(opts);
      if (this.soloSegmentId === segId) {
        this.clearSoloSegment(opts);
        return null;
      }
      return this.setSoloSegment(segId, opts);
    }
}

globalThis.VideoAdapter = VideoAdapter;
globalThis.VideoController = VideoController;
if (typeof module !== 'undefined' && module.exports) module.exports = { VideoAdapter, VideoController };
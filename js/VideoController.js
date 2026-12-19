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
}

class VideoController {
  constructor(app) {
    this.app = app;
    this.currentVideo = null;
    this.currentAdapter = null;
    this.isLoopPaused = true;
    this.currentPlayCount = 0;
    this._lastCueSegmentId = null;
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

      // 1. If a custom LoopScriptEngine sequence is running, let it drive playback
      if (this.app?.script && this.app.script.isRunning) {
        this.app.script.tick(currentTime);
        if (typeof callback === 'function') callback();
        return;
      }

      const segments = this.app?.segments?.segments || [];

      // Notify accompanying HTML cue when playhead enters a named loop (even if loop-pause is ON)
      const activeIndex = segments.findIndex((s) => s.contains(currentTime));
      const activeSeg = activeIndex !== -1 ? segments[activeIndex] : null;
      if (activeSeg && activeSeg.id !== this._lastCueSegmentId) {
        this._lastCueSegmentId = activeSeg.id;
        if (this.app && typeof this.app._emitCueForSegment === 'function') {
          this.app._emitCueForSegment(activeSeg, { source: 'playhead' });
        }
      } else if (!activeSeg && this._lastCueSegmentId && this.isLoopPaused) {
        this._lastCueSegmentId = null;
        if (this.app && typeof this.app._emitCueForSegment === 'function') {
          this.app._emitCueForSegment(null, { source: 'playhead' });
        }
      }

      if (this.isLoopPaused || segments.length === 0) {
        if (typeof callback === 'function') callback();
        return;
      }

      if (this._loopSeekGuardUntil && Date.now() < this._loopSeekGuardUntil) {
        if (this._loopSeekTarget != null && Math.abs(currentTime - this._loopSeekTarget) > 0.3) {
          if (typeof callback === 'function') callback();
          return;
        }
        this._loopSeekGuardUntil = 0;
      }

      if (activeIndex !== -1 && activeIndex !== this.app.segments.currentIndex) {
        this.app.segments.currentIndex = activeIndex;
        this.currentPlayCount = 0;
        if (activeSeg?.playbackRate) {
          try { this.currentVideo.playbackRate = activeSeg.playbackRate; } catch (_) {}
        }
        if (this.app?.timeline) this.app.timeline.update();
        if (typeof callback === 'function') callback();
        return;
      }

      let currentIndex = this.app.segments.currentIndex;
      if (currentIndex < 0 || currentIndex >= segments.length) {
        currentIndex = 0;
        this.app.segments.currentIndex = 0;
      }

      const currentSegment = segments[currentIndex];
      if (!currentSegment) {
        if (typeof callback === 'function') callback();
        return;
      }

      if (currentTime >= currentSegment.times[1]) {
        if (this.currentPlayCount < currentSegment.repeatCount - 1) {
          this.currentPlayCount++;
          this._loopSeekTarget = currentSegment.times[0];
          this._loopSeekGuardUntil = Date.now() + 200;
          this.currentVideo.currentTime = currentSegment.times[0];
        } else {
          this.currentPlayCount = 0;
          const nextIndex = (currentIndex + 1) % segments.length;
          this.app.segments.currentIndex = nextIndex;
          const nextSeg = segments[nextIndex];
          this._loopSeekTarget = nextSeg.times[0];
          this._loopSeekGuardUntil = Date.now() + 200;
          this.currentVideo.currentTime = nextSeg.times[0];
          if (nextSeg?.playbackRate) {
            try { this.currentVideo.playbackRate = nextSeg.playbackRate; } catch (_) {}
          }
          this._lastCueSegmentId = nextSeg.id;
          if (this.app && typeof this.app._emitCueForSegment === 'function') {
            this.app._emitCueForSegment(nextSeg, { source: 'loop-advance' });
          }
          if (this.app?.timeline) this.app.timeline.update();
        }
      } else if (currentTime < currentSegment.times[0] && activeIndex === -1) {
        const nextSegmentIndex = segments.findIndex((s) => s.times[0] > currentTime);

        if (nextSegmentIndex !== -1) {
          this.app.segments.currentIndex = nextSegmentIndex;
          this._loopSeekTarget = segments[nextSegmentIndex].times[0];
          this._loopSeekGuardUntil = Date.now() + 200;
          this.currentVideo.currentTime = segments[nextSegmentIndex].times[0];
        } else if (segments.length > 0) {
          this.app.segments.currentIndex = 0;
          this._loopSeekTarget = segments[0].times[0];
          this._loopSeekGuardUntil = Date.now() + 200;
          this.currentVideo.currentTime = segments[0].times[0];
        }
      }

      if (typeof callback === 'function') callback();
    }
  toggleLoopPause() {
    this.isLoopPaused = !this.isLoopPaused;
    this.getVideo((videoAdapter) => {
      if (!this.isLoopPaused && videoAdapter && videoAdapter.paused) {
        videoAdapter.play();
      }
    });
    if (this.app?.timeline) this.app.timeline.update();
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
    if (this.currentAdapter) {
      this.currentAdapter.destroy();
      this.currentAdapter = null;
    }
    this.currentVideo = null;
  }
}

globalThis.VideoAdapter = VideoAdapter;
globalThis.VideoController = VideoController;
if (typeof module !== 'undefined' && module.exports) module.exports = { VideoAdapter, VideoController };
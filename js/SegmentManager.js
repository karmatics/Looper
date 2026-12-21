class SegmentManager {
  constructor(app, opts = {}) {
    this.app = app;
    this.segments = [];
    this.currentIndex = -1;
    // Classic non-overlapping merge behavior is ON by default everywhere
    this.mergeOverlapping = opts.mergeOverlapping !== undefined
      ? Boolean(opts.mergeOverlapping)
      : true;
    this._listeners = new Set();
    this._autoNameCounter = 1;
  }

  onChange(fn) {
    if (typeof fn === 'function') this._listeners.add(fn);
    return () => this._listeners.delete(fn);
  }

  _emit(type = 'change', detail = {}) {
    this._listeners.forEach((fn) => {
      try { fn({ type, segments: this.segments, currentIndex: this.currentIndex, ...detail }); } catch (_) {}
    });
    if (this.app && typeof this.app._notifyStateChange === 'function') {
      this.app._notifyStateChange(type, detail);
    }
  }

  _nextDefaultName() {
    const existing = new Set(this.segments.map(s => (s.name || '').toLowerCase()));
    while (existing.has(`loop ${this._autoNameCounter}`)) {
      this._autoNameCounter++;
    }
    return `Loop ${this._autoNameCounter++}`;
  }

  _findSegmentIndexForTime(t, fallbackStart = null, fallbackEnd = null) {
    if (!this.segments.length) return -1;
    let idx = this.segments.findIndex(s => s.contains(t));
    if (idx !== -1) return idx;
    if (fallbackStart !== null && fallbackEnd !== null) {
      idx = this.segments.findIndex(s => s.times[0] <= fallbackEnd && s.times[1] >= fallbackStart);
      if (idx !== -1) return idx;
    }
    return Math.max(0, Math.min(this.segments.length - 1, this.currentIndex));
  }

  addSegment(repeatCount = 1, opts = {}) {
    if (this.app && this.app.video && typeof this.app.video.getVideo === 'function') {
      this.app.video.getVideo((video) => {
        if (!video) return;
        const duration = Number.isFinite(video.duration) && video.duration > 0 ? video.duration : 60;
        const currentTime = Number(video.currentTime) || 0;
        const half = Number(opts.halfWindow) || 2;
        const start = opts.start !== undefined ? Number(opts.start) : Math.max(0, currentTime - half);
        const end = opts.end !== undefined ? Number(opts.end) : Math.min(duration, Math.max(start + 0.5, currentTime + half));

        const seg = this.createSegment({
          ...opts,
          start,
          end,
          repeatCount,
          focusTime: currentTime
        });

        this.currentIndex = this._findSegmentIndexForTime(currentTime, start, end);
        this.app.video.isLoopPaused = false;
        this.app.video.currentPlayCount = 0;

        if (opts.autoPlay !== false && video.paused) {
          try { video.play(); } catch (_) {}
        }

        if (this.app.timeline) {
          this.app.timeline.update();
          this.app.timeline.show(Boolean(this.app.options?.embedded));
        }
        return seg;
      });
      return;
    }

    return this.createSegment({ ...opts, repeatCount });
  }

  createSegment(opts = {}) {
    const start = Math.max(0, Number(opts.start) || 0);
    const end = Math.max(start + 0.2, Number(opts.end) || start + 4);
    const seg = new VideoSegment(start, end, opts.repeatCount || 1, {
      id: opts.id,
      name: opts.name || this._nextDefaultName(),
      color: opts.color || VideoSegment.pickColor(this.segments.length),
      playbackRate: opts.playbackRate || 1,
      html: opts.html || '',
      notes: opts.notes || ''
    });

    this.segments.push(seg);
    this.cleanupSegments();

    const focusT = opts.focusTime !== undefined
      ? opts.focusTime
      : (this.app?.video?.currentVideo?.currentTime ?? ((start + end) * 0.5));
    const idx = this.segments.findIndex(s => s.id === seg.id);
    this.currentIndex = idx !== -1
      ? idx
      : this._findSegmentIndexForTime(focusT, start, end);

    const active = this.segments[this.currentIndex] || seg;
    this._emit('add', { segment: active });
    return active;
  }

  getById(id) {
    if (!id) return null;
    return this.segments.find(s => s.id === id) || null;
  }

  getByName(ref) {
    if (ref == null) return null;
    if (typeof ref === 'number' && Number.isInteger(ref)) {
      return this.segments[ref] || this.segments[ref - 1] || null;
    }
    const raw = String(ref).trim();
    if (!raw) return null;
    const byId = this.segments.find(s => s.id === raw);
    if (byId) return byId;
    const low = raw.toLowerCase();
    const byName = this.segments.find(s => (s.name || '').trim().toLowerCase() === low);
    if (byName) return byName;
    const m = low.match(/^(?:loop\s*#?\s*)?(\d+)$/);
    if (m) {
      const n = parseInt(m[1], 10);
      if (n >= 1 && n <= this.segments.length) return this.segments[n - 1];
    }
    return null;
  }

  updateSegment(id, patch = {}) {
      const seg = this.getById(id);
      if (!seg) return null;
      const videoDur = this.app?.video?.currentVideo?.duration;
      const maxDur = Number.isFinite(videoDur) && videoDur > 0 ? videoDur : Infinity;

      if (typeof patch.name === 'string') seg.name = patch.name.trim() || seg.name;
      if (patch.start !== undefined) {
        seg.times[0] = Math.max(0, Math.min(maxDur - 0.1, Number(patch.start) || 0));
        if (seg.times[1] <= seg.times[0] + 0.1) {
          seg.times[1] = Math.min(maxDur, seg.times[0] + 0.15);
        }
      }
      if (patch.end !== undefined) {
        seg.times[1] = Math.min(maxDur, Math.max(seg.times[0] + 0.1, Number(patch.end) || seg.times[0] + 0.2));
      }
      if (patch.repeatCount !== undefined) {
        seg.repeatCount = Math.max(1, Math.min(99, parseInt(patch.repeatCount, 10) || 1));
      }
      if (patch.playbackRate !== undefined) {
        seg.playbackRate = Math.max(0.25, Math.min(2.5, Number(patch.playbackRate) || 1));
      }
      if (typeof patch.color === 'string' && patch.color) seg.color = patch.color;
      if (typeof patch.html === 'string') seg.html = patch.html;
      if (typeof patch.notes === 'string') seg.notes = patch.notes;

      const trackedStart = seg.times[0];
      const trackedEnd = seg.times[1];
      this.cleanupSegments();

      const activeIdx = this.segments.findIndex(s => s.id === seg.id);
      if (activeIdx !== -1) {
        this.currentIndex = activeIdx;
      } else {
        this.currentIndex = this._findSegmentIndexForTime((trackedStart + trackedEnd) * 0.5, trackedStart, trackedEnd);
      }

      const active = this.segments[this.currentIndex] || seg;
      if (this.app?.timeline) this.app.timeline.update();
      this._emit('update', { segment: active });
      return active;
    }
  /**
   * Nudge a segment's start or end edge by deltaSec (used by mouse-wheel fine-tuning).
   */
  nudgeEdge(id, edge, deltaSec, opts = {}) {
    const seg = this.getById(id);
    if (!seg) return null;
    const video = this.app?.video?.currentVideo || null;
    const maxDur = video && Number.isFinite(video.duration) && video.duration > 0 ? video.duration : Infinity;
    const minLen = 0.1;

    let nextTime;
    if (edge === 'start') {
      nextTime = Math.max(0, Math.min(seg.times[1] - minLen, seg.times[0] + deltaSec));
      seg.times[0] = nextTime;
    } else {
      nextTime = Math.min(maxDur, Math.max(seg.times[0] + minLen, seg.times[1] + deltaSec));
      seg.times[1] = nextTime;
    }

    const updated = this.updateSegment(seg.id, edge === 'start' ? { start: nextTime } : { end: nextTime });
    if (video && opts.seek !== false) {
      video.currentTime = nextTime;
    }
    return { segment: updated, edge, time: nextTime };
  }

  removeSegment(id) {
      const idx = this.segments.findIndex(s => s.id === id);
      if (idx === -1) return false;
      const [removed] = this.segments.splice(idx, 1);
      if (this.app?.video?.soloSegmentId === id) {
        this.app.video.clearSoloSegment({ silent: true });
      }
      if (this.currentIndex >= this.segments.length) {
        this.currentIndex = this.segments.length - 1;
      }
      if (this.segments.length === 0 && this.app?.video) {
        this.app.video.isLoopPaused = true;
      }
      if (this.app?.timeline) this.app.timeline.update();
      this._emit('remove', { segment: removed });
      return true;
    }
  reorderSegment(fromIdx, toIdx) {
    if (fromIdx < 0 || fromIdx >= this.segments.length) return false;
    if (toIdx < 0 || toIdx >= this.segments.length || fromIdx === toIdx) return false;
    const activeId = this.segments[this.currentIndex]?.id || null;
    const [item] = this.segments.splice(fromIdx, 1);
    this.segments.splice(toIdx, 0, item);
    if (activeId) this.currentIndex = this.segments.findIndex(s => s.id === activeId);
    if (this.app?.timeline) this.app.timeline.update();
    this._emit('reorder', { fromIdx, toIdx });
    return true;
  }

  selectSegment(idOrIndex, opts = {}) {
      const idx = typeof idOrIndex === 'number'
        ? idOrIndex
        : this.segments.findIndex(s => s.id === idOrIndex);
      if (idx < 0 || idx >= this.segments.length) return null;
      const seg = this.segments[idx];
      this.currentIndex = idx;

      if (this.app?.video) {
        this.app.video.currentPlayCount = 0;
        if (this.app.video.soloSegmentId && this.app.video.soloSegmentId !== seg.id && !opts.keepSolo) {
          this.app.video.clearSoloSegment({ silent: true });
        }
      }

      const video = this.app?.video?.currentVideo;
      if (video && opts.seek !== false) {
        const targetTime = opts.seekTime !== undefined ? opts.seekTime : seg.times[0];
        if (typeof this.app.video.seekTo === 'function') {
          this.app.video.seekTo(targetTime);
        } else {
          video.currentTime = targetTime;
        }
        if (opts.applyRate !== false && seg.playbackRate) {
          try { video.playbackRate = seg.playbackRate; } catch (_) {}
        }
        if (opts.play) {
          this.app.video.isLoopPaused = false;
          try { video.play(); } catch (_) {}
        }
      }
      if (this.app?.timeline) this.app.timeline.update();
      this._emit('select', { segment: seg, index: idx });
      if (this.app && typeof this.app._emitCueForSegment === 'function') {
        this.app._emitCueForSegment(seg, { source: 'manual-select' });
      }
      return seg;
    }
  setRepeatCount(count) {
    const n = Math.max(1, parseInt(count, 10) || 1);
    if (!this.app?.video?.getVideo) {
      if (this.currentIndex >= 0 && this.segments[this.currentIndex]) {
        this.segments[this.currentIndex].repeatCount = n;
        this._emit('update', { segment: this.segments[this.currentIndex] });
      }
      return;
    }
    this.app.video.getVideo((video) => {
      if (!video) return;
      const currentTime = video.currentTime;
      const idx = this.segments.findIndex((s) => s.contains(currentTime));

      if (idx !== -1) {
        this.segments[idx].repeatCount = n;
        this.currentIndex = idx;
      } else {
        this.addSegment(n);
        return;
      }
      this.app.video.currentPlayCount = 0;
      if (this.app.timeline) {
        this.app.timeline.update();
        this.app.timeline.show(Boolean(this.app.options?.embedded));
      }
      this._emit('update', { segment: this.segments[this.currentIndex] });
    });
  }

  cleanupSegments(callback) {
      if (this.segments.length < 2) {
        if (callback) callback();
        return;
      }

      const prevActiveId = this.segments[this.currentIndex]?.id || null;
      this.segments.sort((a, b) => a.times[0] - b.times[0] || a.times[1] - b.times[1]);

      const mergedMap = new Map();
      if (this.mergeOverlapping) {
        const cleaned = [this.segments[0]];
        for (let i = 1; i < this.segments.length; i++) {
          const last = cleaned[cleaned.length - 1];
          const curr = this.segments[i];
          if (curr.times[0] <= last.times[1]) {
            last.times[1] = Math.max(last.times[1], curr.times[1]);
            last.repeatCount = Math.max(last.repeatCount, curr.repeatCount);
            if (!last.html && curr.html) last.html = curr.html;
            if ((!last.name || /^Loop \d+$/i.test(last.name)) && curr.name && !/^Loop \d+$/i.test(curr.name)) {
              last.name = curr.name;
            }
            mergedMap.set(curr.id, last);
          } else {
            cleaned.push(curr);
          }
        }
        this.segments = cleaned;

        if (mergedMap.size > 0) {
          if (this.app?.script?.steps?.length) {
            this.app.script.steps.forEach((step) => {
              if (step.type === 'segment' && step.loopId && mergedMap.has(step.loopId)) {
                const target = mergedMap.get(step.loopId);
                step.loopId = target.id;
                step.loopName = target.name;
              }
            });
          }
          if (this.app?.video?.soloSegmentId && mergedMap.has(this.app.video.soloSegmentId)) {
            this.app.video.soloSegmentId = mergedMap.get(this.app.video.soloSegmentId).id;
          }
        }
      }

      const currentTime = this.app?.video?.currentVideo
        ? this.app.video.currentVideo.currentTime
        : 0;
      const trackedId = prevActiveId && mergedMap.has(prevActiveId)
        ? mergedMap.get(prevActiveId).id
        : prevActiveId;

      const byTracked = trackedId ? this.segments.findIndex((s) => s.id === trackedId) : -1;
      const byTime = this.segments.findIndex((s) => s.contains(currentTime));
      if (byTracked !== -1) {
        this.currentIndex = byTracked;
      } else if (byTime !== -1) {
        this.currentIndex = byTime;
        if (this.app?.video) this.app.video.currentPlayCount = 0;
      } else if (this.currentIndex >= this.segments.length) {
        this.currentIndex = this.segments.length - 1;
      }
      if (callback) callback();
    }
  modifyCurrentDuration(factor) {
    const video = this.app?.video?.currentVideo;
    if (!video || this.segments.length === 0) return;

    // Prefer the segment currently containing playhead, falling back to currentIndex
    let idx = this.segments.findIndex(s => s.contains(video.currentTime));
    if (idx === -1) idx = this.currentIndex;
    if (idx < 0 || idx >= this.segments.length) idx = 0;
    this.currentIndex = idx;

    const seg = this.segments[idx];
    if (!seg) return;

    seg.adjustDuration(factor, video.duration);

    if (!seg.contains(video.currentTime) || this.app.video.isLoopPaused) {
      video.currentTime = seg.times[0];
    }

    const mid = (seg.times[0] + seg.times[1]) * 0.5;
    this.cleanupSegments();
    this.currentIndex = this._findSegmentIndexForTime(video.currentTime, seg.times[0], seg.times[1]);
    if (this.currentIndex === -1) this.currentIndex = this._findSegmentIndexForTime(mid);

    if (this.app.timeline) {
      this.app.timeline.update();
      this.app.timeline.show(Boolean(this.app.options?.embedded));
    }
    this._emit('update', { segment: this.segments[this.currentIndex] || seg });
  }

  clearCurrent() {
    const video = this.app?.video?.currentVideo;
    if (this.segments.length === 0) return;
    let idx = video ? this.segments.findIndex(s => s.contains(video.currentTime)) : -1;
    if (idx === -1) idx = this.currentIndex;
    if (idx < 0 || idx >= this.segments.length) return;

    const removed = this.segments.splice(idx, 1)[0];
    this.currentIndex = Math.min(idx, this.segments.length - 1);

    if (this.segments.length === 0 && this.app?.video?.currentVideo) {
      this.app.video.isLoopPaused = true;
    }

    this.cleanupSegments();
    if (this.app?.timeline) {
      this.app.timeline.update();
      this.app.timeline.show(Boolean(this.app.options?.embedded));
    }
    this._emit('remove', { segment: removed });
  }

  clearAll() {
      this.segments = [];
      this.currentIndex = -1;
      this._autoNameCounter = 1;
      if (this.app?.video) {
        this.app.video.clearSoloSegment({ silent: true });
        this.app.video.isLoopPaused = true;
      }
      if (this.app?.timeline) this.app.timeline.update();
      this._emit('clear', {});
    }

  jumpToNext() {
      if (this.segments.length > 0) {
        const nextIdx = (this.currentIndex + 1) % this.segments.length;
        const seg = this.selectSegment(nextIdx, { seek: true, play: false });
        if (this.app?.timeline) {
          this.app.timeline.show(Boolean(this.app.options?.embedded));
        }
        return seg;
      }
      return null;
    }
  toJSON() {
    return this.segments.map(s => s.toJSON());
  }

  loadJSON(arr = []) {
      this.segments = [];
      this._autoNameCounter = 1;
      if (this.app?.video) {
        this.app.video.clearSoloSegment({ silent: true });
      }
      if (Array.isArray(arr)) {
        arr.forEach((item, idx) => {
          const seg = VideoSegment.fromJSON(item, idx);
          if (seg) this.segments.push(seg);
        });
      }
      this.cleanupSegments();
      this._autoNameCounter = this.segments.length + 1;
      this.currentIndex = this.segments.length > 0 ? 0 : -1;
      if (this.app?.timeline) this.app.timeline.update();
      this._emit('load', {});
      return this.segments;
    }
}

globalThis.SegmentManager = SegmentManager;
if (typeof module !== 'undefined' && module.exports) module.exports = SegmentManager;
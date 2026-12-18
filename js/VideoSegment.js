class VideoSegment {
  static PALETTE = [
    '#00f2fe',
    '#3fb950',
    '#facc15',
    '#ff5e7e',
    '#a855f7',
    '#fb923c',
    '#38bdf8',
    '#2dd4bf'
  ];

  static _nextUid = 1;

  static createId() {
    return 'loop_' + (this._nextUid++) + '_' + Math.random().toString(36).slice(2, 6);
  }

  static pickColor(index = 0) {
    return this.PALETTE[Math.abs(Number(index) || 0) % this.PALETTE.length];
  }

  constructor(start, end, repeatCount = 1, opts = {}) {
    const s = Math.max(0, Number(start) || 0);
    const e = Math.max(s + 0.1, Number(end) || s + 1);
    this.times = [s, e];
    this.repeatCount = Math.max(1, Number(repeatCount) || 1);
    this.id = opts.id || VideoSegment.createId();
    this.name = typeof opts.name === 'string' && opts.name.trim()
      ? opts.name.trim()
      : '';
    this.color = opts.color || VideoSegment.pickColor(opts.colorIndex || 0);
    this.playbackRate = Math.max(0.25, Math.min(2.5, Number(opts.playbackRate) || 1));
    this.html = typeof opts.html === 'string' ? opts.html : '';
    this.notes = typeof opts.notes === 'string' ? opts.notes : '';
  }

  get start() {
    return this.times[0];
  }

  set start(val) {
    const v = Math.max(0, Number(val) || 0);
    this.times[0] = Math.min(v, Math.max(0, this.times[1] - 0.1));
  }

  get end() {
    return this.times[1];
  }

  set end(val) {
    const v = Math.max(this.times[0] + 0.1, Number(val) || this.times[0] + 0.1);
    this.times[1] = v;
  }

  get duration() {
    return Math.max(0, this.times[1] - this.times[0]);
  }

  contains(time) {
    return time >= this.times[0] && time < this.times[1];
  }

  adjustDuration(factor, videoDuration) {
    const mid = (this.times[0] + this.times[1]) / 2;
    const newHalf = Math.max(0.5, (this.times[1] - this.times[0]) * factor) / 2;
    const maxDur = Number.isFinite(videoDuration) && videoDuration > 0 ? videoDuration : mid + newHalf;
    this.times[0] = Math.max(0, mid - newHalf);
    this.times[1] = Math.min(maxDur, mid + newHalf);
  }

  toJSON() {
    return {
      id: this.id,
      name: this.name,
      start: Number(this.times[0].toFixed(3)),
      end: Number(this.times[1].toFixed(3)),
      repeatCount: this.repeatCount,
      playbackRate: this.playbackRate,
      color: this.color,
      html: this.html,
      notes: this.notes
    };
  }

  static fromJSON(obj, index = 0) {
    if (!obj || typeof obj !== 'object') return null;
    const start = Array.isArray(obj.times) ? obj.times[0] : obj.start;
    const end = Array.isArray(obj.times) ? obj.times[1] : obj.end;
    return new VideoSegment(start, end, obj.repeatCount || 1, {
      id: obj.id,
      name: obj.name || `Loop ${index + 1}`,
      color: obj.color || VideoSegment.pickColor(index),
      playbackRate: obj.playbackRate || 1,
      html: obj.html || '',
      notes: obj.notes || ''
    });
  }
}

globalThis.VideoSegment = VideoSegment;
if (typeof module !== 'undefined' && module.exports) module.exports = VideoSegment;
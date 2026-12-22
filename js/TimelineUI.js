class TimelineUI {
  constructor(app) {
    this.app = app;
    this.element = null;
    this.currentTimeIndicator = null;
    this.isShown = false;
    this.isPermanent = false;
    this.isDragging = false;
    this._edgeDrag = null;
    this._hoverTarget = null;
    this._hoverIndicator = null;

    // Anchored segment popover state
    this._popoverEl = null;
    this._popoverSegId = null;
    this._popoverPinned = false;
    this._popoverShowHtml = false;
    this._popoverHideTimer = 0;
    this._onDocClickForPopover = null;
    this._onDocKeyForPopover = null;

    this.timeout = null;
    this.wereControlsVisible = false;
    this.initialWidth = 0;
    this.timelineWidth = 0;
    this.padding = 12;
    this.barHeight = 46;
    this.lastDragTime = 0;
    this.updateInterval = null;
    this.layoutInterval = null;
    this._resizeObs = null;
    this.boundMouseMove = null;
    this.boundMouseUp = null;
  }

  get embeddedContainer() {
    return this.app?.options?.timelineContainer || null;
  }

  _fmt(sec) {
    const s = Math.max(0, Number(sec) || 0);
    const m = Math.floor(s / 60);
    const r = s - m * 60;
    return `${m}:${r < 10 ? '0' : ''}${r.toFixed(1)}`;
  }

  show(permanent, callback) {
    this.app.video.getVideo((video) => {
      if (!video) return;
      if (!this.boundMouseMove) {
        this.setupEventListeners();
      }

      const embedded = Boolean(this.embeddedContainer);
      if (!embedded) {
        this.wereControlsVisible = video.controls;
        if (this.wereControlsVisible) video.controls = false;
      }

      if (permanent || embedded) {
        this.isPermanent = true;
      } else {
        if (this.isPermanent) return;
        if (this.timeout) clearTimeout(this.timeout);
        this.timeout = setTimeout(this.hide.bind(this), 3000);
      }

      if (this.element) this.element.remove();
      this.createTimelineDOM(video);

      this.isShown = true;

      if (this.updateInterval) clearInterval(this.updateInterval);
      this.updateInterval = setInterval(() => this.updateIndicatorPosition(), 33);

      if (!embedded) {
        if (this.layoutInterval) clearInterval(this.layoutInterval);
        this.layoutInterval = setInterval(() => {
          if (this.isShown && this.app.video.currentVideo) {
            this.checkLayoutShift(this.app.video.currentVideo);
          }
        }, 500);
      } else if (typeof ResizeObserver !== 'undefined' && !this._resizeObs) {
        this._resizeObs = new ResizeObserver(() => {
          if (this.isShown && this.app.video.currentVideo) {
            this.reposition();
          }
        });
        this._resizeObs.observe(this.embeddedContainer);
      }

      if (callback) callback();
    });
  }

  hide() {
    this._hidePopover(true);
    this.hideElement();
    this.isShown = false;
    this.isPermanent = false;

    if (this.updateInterval) {
      clearInterval(this.updateInterval);
      this.updateInterval = null;
    }
    if (this.layoutInterval) {
      clearInterval(this.layoutInterval);
      this.layoutInterval = null;
    }
    if (this.timeout) {
      clearTimeout(this.timeout);
      this.timeout = null;
    }
    if (!this.embeddedContainer && this.wereControlsVisible && this.app.video.currentVideo) {
      this.app.video.currentVideo.controls = true;
    }
  }

  update(callback) {
      if (this.isShown && this.element) {
        const video = this.app.video.currentVideo;
        if (!video) return;

        while (this.element.firstChild) {
          this.element.removeChild(this.element.firstChild);
        }

        this.createSvgContents(
          video,
          this.app.segments.segments,
          [this.padding, this.barHeight, 5],
          [
            this.app.video.isLoopPaused
              ? 'rgba(100, 116, 139, 0.55)'
              : 'rgba(0, 242, 254, 0.45)',
            'rgba(255, 255, 255, 0.2)',
          ],
          this.element
        );

        if (this._popoverEl && this._popoverSegId) {
          const seg = this.app?.segments?.getById(this._popoverSegId);
          if (!seg) this._hidePopover(true);
          else {
            this._refreshPopoverLiveFields(seg);
            this._positionPopoverForSegment(seg);
          }
        }
      }

      if (callback) callback();
    }
  createTimeline(video, segments, dims, colors) {
    const barHeight = dims[1];
    this.padding = dims[0];
    const embedded = this.embeddedContainer;

    if (embedded) {
      const rect = embedded.getBoundingClientRect();
      this.initialWidth = Math.max(240, Math.round(rect.width || embedded.clientWidth || 640));
      this.timelineWidth = Math.max(100, this.initialWidth - this.padding * 2);

      const container = makeElement('div', {
        className: 'recursi-ui timeline-container timeline-embedded',
        style: {
          position: 'relative',
          width: '100%',
          height: barHeight + 'px',
          background: 'transparent',
          userSelect: 'none'
        },
      });
      this.createSvgContents(video, segments, dims, colors, container);
      return container;
    }

    const domVideo = video._realElement || video;
    const videoRect = domVideo.getBoundingClientRect();
    const availableWidth = window.innerWidth;
    const leftPosition = Math.max(0, videoRect.left);

    this.initialWidth = Math.max(200, Math.min(videoRect.width, availableWidth - leftPosition));
    this.timelineWidth = Math.max(100, this.initialWidth - this.padding * 2);

    const bottomMargin = 15;
    let topPos;
    const roomBelow = window.innerHeight - videoRect.bottom;

    if (roomBelow >= barHeight + bottomMargin) {
      topPos = videoRect.bottom + 5;
    } else {
      const contentBottom = Math.min(videoRect.bottom, window.innerHeight);
      topPos = contentBottom - barHeight - bottomMargin;
    }

    const container = makeElement('div', {
      className: 'recursi-ui timeline-container',
      style: {
        position: 'fixed',
        width: this.initialWidth + 'px',
        height: barHeight + 'px',
        left: leftPosition + 'px',
        top: topPos + 'px',
        background: 'transparent',
        zIndex: '2147483647',
        pointerEvents: 'auto',
        userSelect: 'none'
      },
    });

    this.createSvgContents(video, segments, dims, colors, container);
    return container;
  }

  _hexToRgba(hex, alpha = 0.42) {
    if (!hex || typeof hex !== 'string' || !hex.startsWith('#')) return `rgba(0, 242, 254, ${alpha})`;
    const clean = hex.slice(1);
    const full = clean.length === 3 ? clean.split('').map(c => c + c).join('') : clean;
    const num = parseInt(full, 16);
    if (Number.isNaN(num)) return `rgba(0, 242, 254, ${alpha})`;
    const r = (num >> 16) & 255;
    const g = (num >> 8) & 255;
    const b = num & 255;
    return `rgba(${r}, ${g}, ${b}, ${alpha})`;
  }

  _xForTime(t, dur) {
    return this.padding + (Math.min(dur, Math.max(0, t)) / Math.max(0.001, dur)) * this.timelineWidth;
  }

  _detectHoverEdge(clientX) {
      if (!this.element || !this.app?.video?.currentVideo) return null;
      const video = this.app.video.currentVideo;
      const dur = Number.isFinite(video.duration) && video.duration > 0 ? video.duration : 1;
      const rect = this.element.getBoundingClientRect();
      const x = clientX - rect.left;
      const segments = this.app?.segments?.segments || [];

      let best = null;
      let bestDist = Infinity;

      for (const seg of segments) {
        const sx = this._xForTime(seg.times[0], dur);
        const ex = this._xForTime(seg.times[1], dur);
        const visEnd = sx + Math.max(8, ex - sx);
        if (x >= sx - 12 && x <= visEnd + 12) {
          const dStart = Math.abs(x - sx);
          const dEnd = Math.abs(x - visEnd);
          const edge = dStart <= dEnd ? 'start' : 'end';
          const dist = Math.min(dStart, dEnd);
          if (dist < bestDist) {
            bestDist = dist;
            best = { segId: seg.id, edge, edgeX: edge === 'start' ? sx : ex };
          }
        }
      }
      return best;
    }
  _syncHoverIndicator(hover) {
    if (!this._hoverIndicator) return;
    if (!hover) {
      this._hoverIndicator.setAttribute('opacity', '0');
      return;
    }
    this._hoverIndicator.setAttribute('x', (hover.edgeX - 2.5).toFixed(1));
    this._hoverIndicator.setAttribute('opacity', '1');
  }

  // =========================================================================
  // ANCHORED SEGMENT POPOVER (Stationary, Centered Below Segment, Interactive)
  // =========================================================================
  _cancelPopoverHide() {
    if (this._popoverHideTimer) {
      clearTimeout(this._popoverHideTimer);
      this._popoverHideTimer = 0;
    }
  }

  _schedulePopoverHide(delayMs = 400) {
    if (this._popoverPinned) return;
    this._cancelPopoverHide();
    this._popoverHideTimer = setTimeout(() => {
      this._popoverHideTimer = 0;
      if (!this._popoverPinned) this._hidePopover(true);
    }, delayMs);
  }

  _hidePopover(force = false) {
    if (!force && this._popoverPinned) return;
    this._cancelPopoverHide();
    if (this._popoverEl && this._popoverEl.parentNode) {
      this._popoverEl.remove();
    }
    this._popoverEl = null;
    this._popoverSegId = null;
    this._popoverPinned = false;
    this._popoverShowHtml = false;
  }

  _showSegmentPopover(seg, { pin = false, highlight = false } = {}) {
      if (!seg || !this.element) return;
      this._cancelPopoverHide();

      if (this._popoverEl && this._popoverSegId === seg.id) {
        if (pin) this._popoverPinned = true;
        this._refreshPopoverLiveFields(seg);
        this._positionPopoverForSegment(seg);
        if (highlight) this._pulsePopover();
        return;
      }

      this._hidePopover(true);
      this._popoverSegId = seg.id;
      this._popoverPinned = Boolean(pin);
      this._popoverShowHtml = false;

      const segCol = seg.color || '#00f2fe';
      const pop = makeElement('div', {
        className: 'recursi-ui lp-seg-popover',
        'data-aardvark-ignore': 'true',
        style: {
          position: 'fixed',
          zIndex: '2147483647',
          width: '292px',
          '--pop-col': segCol,
          background: 'rgba(11, 16, 28, 0.97)',
          border: `1.5px solid ${segCol}`,
          borderRadius: '10px',
          padding: '9px 10px',
          boxShadow: '0 14px 36px rgba(0,0,0,0.78), 0 0 18px rgba(0,242,254,0.16)',
          backdropFilter: 'blur(12px)',
          color: '#f0f6fc',
          fontFamily: 'system-ui, -apple-system, sans-serif',
          fontSize: '12px',
          display: 'flex',
          flexDirection: 'column',
          gap: '7px'
        }
      });

      const caret = makeElement('div', {
        className: 'lp-seg-popover-caret',
        style: {
          position: 'absolute',
          top: '-6px',
          left: '50%',
          transform: 'translateX(-50%) rotate(45deg)',
          width: '10px',
          height: '10px',
          background: 'rgba(11, 16, 28, 0.97)',
          borderLeft: `1.5px solid ${segCol}`,
          borderTop: `1.5px solid ${segCol}`
        }
      });
      pop.appendChild(caret);

      pop.addEventListener('pointerenter', () => this._cancelPopoverHide());
      pop.addEventListener('pointerleave', () => this._schedulePopoverHide(380));
      pop.addEventListener('mousedown', (e) => {
        this._popoverPinned = true;
        e.stopPropagation();
      });

      const nameInput = makeElement('input', {
        type: 'text',
        className: 'lp-seg-popover-name',
        value: seg.name || 'Loop',
        placeholder: 'Segment name…',
        style: {
          flex: '1',
          minWidth: '0',
          background: '#070b12',
          border: '1px solid #30363d',
          borderRadius: '6px',
          color: '#f8fafc',
          padding: '4px 7px',
          fontSize: '12.5px',
          fontWeight: '700',
          outline: 'none'
        },
        onfocus: () => { this._popoverPinned = true; },
        onchange: (e) => {
          this.app?.segments?.updateSegment(seg.id, { name: e.target.value });
        },
        onkeydown: (e) => {
          if (e.key === 'Enter') {
            this.app?.segments?.updateSegment(seg.id, { name: e.target.value });
            e.target.blur();
          } else if (e.key === 'Escape') {
            this._hidePopover(true);
          }
        }
      });

      const closeBtn = makeElement('button', {
        type: 'button',
        title: 'Close',
        style: {
          background: 'transparent',
          border: 'none',
          color: '#94a3b8',
          cursor: 'pointer',
          fontSize: '13px',
          padding: '0 4px'
        },
        onclick: () => this._hidePopover(true)
      }, '✕');

      const topRow = makeElement('div', { style: { display: 'flex', alignItems: 'center', gap: '6px' } }, [
        makeElement('span', { style: { width: '10px', height: '10px', borderRadius: '999px', background: segCol, flexShrink: '0' } }),
        nameInput,
        closeBtn
      ]);

      const syncRow = makeElement('div', {
        className: 'lp-seg-popover-sync',
        title: 'Click to highlight this segment in the Script queue',
        onclick: () => {
          const cur = this.app?.segments?.getById(seg.id) || seg;
          if (typeof this.app?.options?.onPopoverSyncClick === 'function') {
            this.app.options.onPopoverSyncClick(cur);
          }
        }
      }, '');

      const progBar = makeElement('div', { className: 'lp-seg-popover-prog' }, [
        makeElement('div', { className: 'lp-seg-popover-prog-fill' })
      ]);

      const timeLabel = makeElement('span', {
        className: 'lp-seg-popover-time',
        style: { fontFamily: 'ui-monospace, monospace', fontSize: '11px', color: '#94a3b8', flex: '1' }
      }, `${this._fmt(seg.start)}–${this._fmt(seg.end)} (${seg.duration.toFixed(2)}s)`);

      const repVal = makeElement('span', {
        className: 'lp-seg-popover-rep',
        style: { fontFamily: 'ui-monospace, monospace', fontSize: '11.5px', fontWeight: '800', color: '#00f2fe', minWidth: '24px', textAlign: 'center' }
      }, `${seg.repeatCount}×`);

      const miniBtnStyle = {
        background: '#161b22',
        border: '1px solid #30363d',
        borderRadius: '5px',
        color: '#e2e8f0',
        padding: '2px 7px',
        fontSize: '11px',
        fontWeight: '700',
        cursor: 'pointer'
      };

      const repMinus = makeElement('button', {
        type: 'button', style: miniBtnStyle, title: 'Fewer repeats',
        onclick: () => {
          const cur = this.app?.segments?.getById(seg.id) || seg;
          const next = Math.max(1, cur.repeatCount - 1);
          this.app?.segments?.updateSegment(cur.id, { repeatCount: next });
          repVal.textContent = `${next}×`;
        }
      }, '−');

      const repPlus = makeElement('button', {
        type: 'button', style: miniBtnStyle, title: 'More repeats',
        onclick: () => {
          const cur = this.app?.segments?.getById(seg.id) || seg;
          const next = Math.min(99, cur.repeatCount + 1);
          this.app?.segments?.updateSegment(cur.id, { repeatCount: next });
          repVal.textContent = `${next}×`;
        }
      }, '+');

      const metaRow = makeElement('div', { style: { display: 'flex', alignItems: 'center', gap: '4px' } }, [
        timeLabel, repMinus, repVal, repPlus
      ]);

      const playBtn = makeElement('button', {
        type: 'button',
        style: { ...miniBtnStyle, background: 'rgba(0,242,254,0.16)', borderColor: 'rgba(0,242,254,0.6)', color: '#7dd3fc' },
        onclick: () => {
          if (this.app?.script?.isRunning) this.app.script.stop();
          this.app?.segments?.selectSegment(seg.id, { seek: true, play: true });
        }
      }, '▶ Play');

      const dragChip = makeElement('div', {
        draggable: 'true',
        title: 'Drag this segment directly into your Script lane',
        style: {
          ...miniBtnStyle,
          display: 'inline-flex',
          alignItems: 'center',
          gap: '4px',
          background: '#0d2818',
          borderColor: '#3fb950',
          color: '#7ee787',
          cursor: 'grab',
          userSelect: 'none'
        }
      }, '⋮⋮ Drag');
      dragChip.addEventListener('dragstart', (ev) => {
        ev.dataTransfer.setData('application/x-luno-looper-segment', seg.id);
        ev.dataTransfer.setData('text/plain', seg.name || seg.id);
        ev.dataTransfer.effectAllowed = 'copy';
        dragChip.style.opacity = '0.6';
      });
      dragChip.addEventListener('dragend', () => { dragChip.style.opacity = '1'; });

      const addScriptBtn = this.app?.script
        ? makeElement('button', {
            type: 'button',
            style: { ...miniBtnStyle, background: '#17253a', borderColor: '#38bdf8', color: '#bae6fd' },
            title: 'Append this segment to Script',
            onclick: () => {
              const cur = this.app?.segments?.getById(seg.id) || seg;
              this.app.script.addStep({ type: 'segment', loopId: cur.id, loopName: cur.name, repeats: cur.repeatCount });
              this.app?.showInfo?.(`Added "${cur.name}" to Script`, 1200);
            }
          }, '+Script')
        : null;

      const htmlWrap = makeElement('div', { style: { display: 'none', flexDirection: 'column', gap: '4px' } });
      const htmlArea = makeElement('textarea', {
        placeholder: '<h3>Cue HTML</h3><p>Shown below video when playing…</p>',
        style: {
          width: '100%',
          minHeight: '62px',
          background: '#070b12',
          border: '1px solid #30363d',
          borderRadius: '6px',
          color: '#e2e8f0',
          padding: '5px 7px',
          fontFamily: 'ui-monospace, monospace',
          fontSize: '11px',
          resize: 'vertical',
          outline: 'none'
        },
        oninput: (e) => {
          seg.html = e.target.value;
          this.app?._emitCueForSegment?.(seg, { source: 'popover-edit' });
        },
        onchange: (e) => {
          this.app?.segments?.updateSegment(seg.id, { html: e.target.value });
        }
      });
      htmlArea.value = seg.html || '';
      htmlWrap.appendChild(htmlArea);

      const htmlBtn = makeElement('button', {
        type: 'button',
        style: { ...miniBtnStyle, color: seg.html ? '#7ee787' : '#cbd5e1' },
        title: 'Edit accompanying HTML for this segment',
        onclick: () => {
          this._popoverPinned = true;
          this._popoverShowHtml = !this._popoverShowHtml;
          htmlWrap.style.display = this._popoverShowHtml ? 'flex' : 'none';
          if (this._popoverShowHtml) htmlArea.focus();
          this._positionPopoverForSegment(seg);
        }
      }, '📄');

      const delBtn = makeElement('button', {
        type: 'button',
        style: { ...miniBtnStyle, color: '#fca5a5', borderColor: 'rgba(239,68,68,0.45)' },
        title: 'Delete segment',
        onclick: () => {
          this._hidePopover(true);
          this.app?.segments?.removeSegment(seg.id);
        }
      }, '🗑️');

      const actRow = makeElement('div', { style: { display: 'flex', alignItems: 'center', gap: '4px', flexWrap: 'wrap' } }, [
        playBtn,
        this.app?.options?.embedded ? dragChip : null,
        addScriptBtn,
        htmlBtn,
        delBtn
      ].filter(Boolean));

      const hint = makeElement('div', {
        style: { fontSize: '10px', color: '#64748b', lineHeight: '1.2' }
      }, 'Tip: Hover edge + wheel (Shift=1f, Ctrl=1s)');

      pop.append(topRow, syncRow, progBar, metaRow, actRow, htmlWrap, hint);
      document.body.appendChild(pop);
      this._popoverEl = pop;
      this._refreshPopoverLiveFields(seg);
      this._positionPopoverForSegment(seg);
      if (highlight) this._pulsePopover();
    }
  _positionPopoverForSegment(seg) {
    if (!this._popoverEl || !this.element || !this.app?.video?.currentVideo || !seg) return;
    const video = this.app.video.currentVideo;
    const dur = Number.isFinite(video.duration) && video.duration > 0 ? video.duration : 1;
    const tlRect = this.element.getBoundingClientRect();

    const sx = this._xForTime(seg.times[0], dur);
    const ex = this._xForTime(seg.times[1], dur);
    const segCenterViewportX = tlRect.left + (sx + ex) * 0.5;

    const popW = this._popoverEl.offsetWidth || 276;
    const popH = this._popoverEl.offsetHeight || 130;
    const pad = 8;

    const left = Math.max(pad, Math.min(window.innerWidth - popW - pad, Math.round(segCenterViewportX - popW * 0.5)));
    const spaceBelow = window.innerHeight - tlRect.bottom;
    const flipAbove = spaceBelow < popH + 16 && tlRect.top > popH + 16;
    const top = flipAbove
      ? Math.max(pad, Math.round(tlRect.top - popH - 10))
      : Math.min(window.innerHeight - popH - pad, Math.round(tlRect.bottom + 8));

    this._popoverEl.style.left = `${left}px`;
    this._popoverEl.style.top = `${top}px`;

    const caret = this._popoverEl.querySelector('.lp-seg-popover-caret');
    if (caret) {
      const caretX = Math.max(14, Math.min(popW - 14, Math.round(segCenterViewportX - left)));
      caret.style.left = `${caretX}px`;
      if (flipAbove) {
        caret.style.top = 'auto';
        caret.style.bottom = '-6px';
        caret.style.transform = 'translateX(-50%) rotate(225deg)';
      } else {
        caret.style.bottom = 'auto';
        caret.style.top = '-6px';
        caret.style.transform = 'translateX(-50%) rotate(45deg)';
      }
    }
  }

  createSvgContents(video, segments, dims, colors, container) {
      const width = this.initialWidth;
      const barHeight = dims[1];
      const timelineStart = this.padding;
      const timelineWidth = this.timelineWidth;
      const dur = Number.isFinite(video.duration) && video.duration > 0 ? video.duration : 1;

      const svg = makeElement('svg:svg', {
        width,
        height: barHeight,
        viewBox: `0 0 ${width} ${barHeight}`,
        style: {
          width: '100%',
          height: barHeight + 'px',
          display: 'block',
          pointerEvents: 'auto',
        },
      });
      container.appendChild(svg);

      const defs = makeElement('svg:defs');
      const gradient = makeElement('svg:linearGradient', {
        id: 'progGradient',
        x1: '0%',
        y1: '0%',
        x2: '0%',
        y2: '100%',
      });
      gradient.appendChild(makeElement('svg:stop', { offset: '0%', 'stop-color': '#2b3340' }));
      gradient.appendChild(makeElement('svg:stop', { offset: '100%', 'stop-color': '#141922' }));
      defs.appendChild(gradient);
      svg.appendChild(defs);

      const progressBar = makeElement('svg:rect', {
        x: timelineStart,
        y: Math.round(barHeight * 0.24),
        width: timelineWidth,
        height: Math.round(barHeight * 0.52),
        rx: 8,
        fill: 'url(#progGradient)',
        stroke: '#3b4656',
        'stroke-width': 1,
        style: {
          pointerEvents: 'auto',
          cursor: 'pointer',
        },
      });
      svg.appendChild(progressBar);

      const scriptActiveInfo = this.app?.script?.isRunning
        ? this.app.script.getActiveStepInfo?.()
        : null;
      const scriptActiveSeg = scriptActiveInfo?.segment || null;

      segments.forEach((seg, i) => {
        const startPos = this._xForTime(seg.times[0], dur);
        const endPos = this._xForTime(seg.times[1], dur);
        const segWidth = Math.max(8, endPos - startPos);
        const isScriptActive = Boolean(scriptActiveSeg && scriptActiveSeg.id === seg.id);
        const isCurrent = scriptActiveSeg
          ? isScriptActive
          : i === this.app.segments.currentIndex;

        const baseColor = seg.color || '#00f2fe';
        const fillCol = this.app.video.isLoopPaused && !this.app?.script?.isRunning
          ? this._hexToRgba(baseColor, isCurrent ? 0.42 : 0.24)
          : this._hexToRgba(baseColor, isCurrent ? 0.58 : 0.32);

        const rect = makeElement('svg:rect', {
          x: startPos,
          y: 3,
          width: segWidth,
          height: barHeight - 6,
          rx: 6,
          fill: fillCol,
          stroke: isScriptActive ? '#3fb950' : (isCurrent ? '#ffffff' : this._hexToRgba(baseColor, 0.72)),
          'stroke-width': isCurrent ? 2.4 : 1.2,
          style: {
            pointerEvents: 'none',
          },
        });
        svg.appendChild(rect);

        if (isCurrent) {
          const topAccent = makeElement('svg:rect', {
            x: startPos + 2,
            y: 2,
            width: Math.max(4, segWidth - 4),
            height: 3.5,
            rx: 2,
            fill: isScriptActive ? '#7ee787' : baseColor,
            style: { pointerEvents: 'none' }
          });
          svg.appendChild(topAccent);
        }

        const handleW = Math.min(7, Math.max(4, Math.floor(segWidth * 0.3)));
        const makeHandle = (edge, hx) => {
          const h = makeElement('svg:rect', {
            x: hx,
            y: 3,
            width: handleW,
            height: barHeight - 6,
            rx: 3,
            fill: baseColor,
            opacity: isCurrent ? '0.95' : '0.55',
            style: {
              pointerEvents: 'auto',
              cursor: 'ew-resize'
            }
          });
          h.addEventListener('mousedown', (ev) => {
            ev.preventDefault();
            ev.stopPropagation();
            this._edgeDrag = { segId: seg.id, edge, startX: ev.clientX, moved: false };
          });
          return h;
        };

        svg.appendChild(makeHandle('start', startPos - 2));
        svg.appendChild(makeHandle('end', startPos + segWidth - handleW + 2));

        const shortName = seg.name || `L${i + 1}`;
        const stepIndices = this._getScriptStepIndicesForSegment(seg);
        const stepPrefix = isScriptActive
          ? `#${scriptActiveInfo.stepIndex + 1} `
          : (stepIndices.length === 1 ? `#${stepIndices[0] + 1} ` : '');
        const labelTxt = `${stepPrefix}${shortName}${seg.repeatCount > 1 ? ` ×${seg.repeatCount}` : ''}`;

        if (segWidth >= 22) {
          const embedded = Boolean(this.app?.options?.embedded);
          const lbl = makeElement('div', {
            draggable: embedded ? 'true' : 'false',
            title: embedded ? `${labelTxt} (${seg.duration.toFixed(1)}s) — Click to jump & edit, or drag to Script` : labelTxt,
            style: {
              position: 'absolute',
              left: `${startPos + 6}px`,
              top: '6px',
              maxWidth: `${Math.max(16, segWidth - 12)}px`,
              overflow: 'hidden',
              textOverflow: 'ellipsis',
              whiteSpace: 'nowrap',
              color: isCurrent ? '#ffffff' : '#f1f5f9',
              fontSize: '10.5px',
              fontWeight: isCurrent ? '800' : '700',
              fontFamily: 'system-ui, -apple-system, sans-serif',
              textShadow: '0 1px 3px rgba(0,0,0,0.95)',
              pointerEvents: embedded ? 'auto' : 'none',
              cursor: embedded ? 'pointer' : 'default',
              lineHeight: '1.2',
              padding: '1px 2px',
              borderRadius: '3px'
            }
          }, labelTxt);

          if (embedded) {
            lbl.addEventListener('mousedown', (ev) => {
              ev.stopPropagation();
            });
            lbl.addEventListener('click', (ev) => {
              ev.stopPropagation();
              if (this.app?.script?.isRunning && !this.app.script.isPaused) {
                this.app.script.pause();
              }
              this.app.segments.selectSegment(seg.id, { seek: true, play: false });
              this.updateIndicatorPosition();
              this._showSegmentPopover(seg, { pin: true, highlight: true });
            });
            lbl.addEventListener('dragstart', (ev) => {
              ev.dataTransfer.setData('application/x-luno-looper-segment', seg.id);
              ev.dataTransfer.setData('text/plain', seg.name || seg.id);
              ev.dataTransfer.effectAllowed = 'copy';
            });
          }
          container.appendChild(lbl);
        }
      });

      this._hoverIndicator = makeElement('svg:rect', {
        x: 0,
        y: 1,
        width: 5,
        height: barHeight - 2,
        rx: 2,
        fill: '#ffffff',
        stroke: '#00f2fe',
        'stroke-width': 1.5,
        opacity: '0',
        style: { pointerEvents: 'none' }
      });
      svg.appendChild(this._hoverIndicator);
      if (this._hoverTarget) {
        const hSeg = this.app?.segments?.getById(this._hoverTarget.segId);
        if (hSeg) {
          const ex = this._xForTime(this._hoverTarget.edge === 'start' ? hSeg.times[0] : hSeg.times[1], dur);
          this._syncHoverIndicator({ ...this._hoverTarget, edgeX: ex });
        }
      }

      const playheadX = this._xForTime(video.currentTime, dur);
      this.currentTimeIndicator = makeElement('svg:rect', {
        x: playheadX - 2.5,
        y: 0,
        width: 5,
        height: barHeight,
        rx: 2.5,
        fill: '#ff4d4f',
        stroke: 'rgba(255, 255, 255, 0.85)',
        'stroke-width': 1,
        style: {
          pointerEvents: 'none',
        },
      });
      svg.appendChild(this.currentTimeIndicator);

      container.onmousedown = (event) => {
        if (this._edgeDrag) return;
        this.isDragging = true;
        this._dragStartX = event.clientX;
        this._dragMoved = false;
        this.handleInteraction(event, { isDrag: false });
        event.preventDefault();
      };

      container.onmousemove = (event) => {
        if (this._edgeDrag || this.isDragging) return;
        const hover = this._detectHoverEdge(event.clientX);
        this._hoverTarget = hover;
        this._syncHoverIndicator(hover);

        if (hover) {
          const seg = this.app?.segments?.getById(hover.segId);
          if (seg && (!this._popoverPinned || this._popoverSegId === seg.id)) {
            this._showSegmentPopover(seg, { pin: this._popoverPinned });
          }
        } else if (!this._popoverPinned) {
          this._schedulePopoverHide(380);
        }
      };

      container.onmouseleave = () => {
        if (!this._edgeDrag) {
          this._hoverTarget = null;
          this._syncHoverIndicator(null);
        }
        this._schedulePopoverHide(400);
      };

      if (container._lunoWheelHandler) {
        container.removeEventListener('wheel', container._lunoWheelHandler);
      }
      container._lunoWheelHandler = (event) => {
        const hover = this._detectHoverEdge(event.clientX) || this._hoverTarget;
        if (!hover) return;
        event.preventDefault();
        event.stopPropagation();

        const rawDelta = Math.abs(event.deltaY) >= Math.abs(event.deltaX) ? event.deltaY : event.deltaX;
        if (rawDelta === 0) return;

        const stepSec = event.shiftKey
          ? (1 / 30)
          : ((event.ctrlKey || event.metaKey) ? 1.0 : 0.25);
        const dir = rawDelta < 0 ? 1 : -1;
        const delta = dir * stepSec;

        const res = this.app?.segments?.nudgeEdge?.(hover.segId, hover.edge, delta, { seek: true });
        if (res && res.segment) {
          this._hoverTarget = { segId: res.segment.id, edge: hover.edge };
          const modeTag = event.shiftKey ? '1 frame' : ((event.ctrlKey || event.metaKey) ? '1.0s' : '0.25s');
          this.app?.showInfo?.(
            `${res.segment.name || 'Loop'} ${hover.edge}: ${res.time.toFixed(2)}s (${modeTag})`,
            1000
          );
        }
      };
      container.addEventListener('wheel', container._lunoWheelHandler, { passive: false });
    }
  _timeFromEvent(event) {
    const video = this.app.video.currentVideo;
    if (!video || !this.element) return 0;
    const dur = Number.isFinite(video.duration) && video.duration > 0 ? video.duration : 1;
    const containerRect = this.element.getBoundingClientRect();
    const clickX = event.clientX - containerRect.left - this.padding;
    const ratio = clickX / Math.max(1, this.timelineWidth);
    return Math.max(0, Math.min(dur, ratio * dur));
  }

  handleInteraction(event, opts = {}) {
      const video = this.app.video.currentVideo;
      if (!video || !this.element) return;

      const isDrag = Boolean(opts.isDrag);
      const hit = this._findSegmentAtClientX(event.clientX);
      const clickTime = hit ? hit.clickTime : this._timeFromEvent(event);

      if (hit && hit.seg) {
        const seg = hit.seg;
        if (!isDrag && this.app?.script?.isRunning && !this.app.script.isPaused) {
          this.app.script.pause();
        }
        const targetTime = isDrag ? clickTime : seg.times[0];
        this.app.segments.selectSegment(seg.id, { seek: true, seekTime: targetTime, play: false });
        this.updateIndicatorPosition();
        this._showSegmentPopover(seg, { pin: true });
        return;
      }

      this._hidePopover(true);
      if (!this.app.video.isLoopPaused && !this.app?.script?.isRunning) {
        this.app.video.isLoopPaused = true;
        this.update();
      }

      video.currentTime = clickTime;
      this.updateIndicatorPosition();
    }

  _handleEdgeDrag(event) {
      if (!this._edgeDrag) return;
      if (!this._edgeDrag.moved) {
        if (Math.abs(event.clientX - (this._edgeDrag.startX ?? event.clientX)) < 4) return;
        this._edgeDrag.moved = true;
      }
      const { segId, edge } = this._edgeDrag;
      const seg = this.app?.segments?.getById(segId);
      if (!seg) return;
      const t = this._timeFromEvent(event);
      if (edge === 'start') {
        const clamped = Math.min(t, seg.times[1] - 0.12);
        const updated = this.app.segments.updateSegment(segId, { start: clamped });
        if (updated) this._edgeDrag.segId = updated.id;
        if (this.app.video.currentVideo) this.app.video.currentVideo.currentTime = clamped;
      } else {
        const clamped = Math.max(t, seg.times[0] + 0.12);
        const updated = this.app.segments.updateSegment(segId, { end: clamped });
        if (updated) this._edgeDrag.segId = updated.id;
        if (this.app.video.currentVideo) this.app.video.currentVideo.currentTime = clamped;
      }
    }
  updateIndicatorPosition() {
    if (
      this.isShown &&
      this.app.video.currentVideo &&
      this.element &&
      this.currentTimeIndicator
    ) {
      const video = this.app.video.currentVideo;
      const dur = Number.isFinite(video.duration) && video.duration > 0 ? video.duration : 1;
      const pos = this._xForTime(video.currentTime, dur);
      this.currentTimeIndicator.setAttribute('x', pos - 2.5);
    }
  }

  toggleShow() {
    if (this.isShown) this.hide();
    else this.show(true);
  }

  setupEventListeners() {
      this.boundMouseMove = (event) => {
        if (this._edgeDrag) {
          this._handleEdgeDrag(event);
          return;
        }
        if (this.isDragging) {
          if (!this._dragMoved && Math.abs(event.clientX - (this._dragStartX ?? event.clientX)) < 4) {
            return;
          }
          this._dragMoved = true;
          const now = Date.now();
          if (now - this.lastDragTime >= 24) {
            this.handleInteraction(event, { isDrag: true });
            this.lastDragTime = now;
          }
        }
      };
      this.boundMouseUp = () => {
        if (this._edgeDrag) {
          const drag = this._edgeDrag;
          this._edgeDrag = null;
          if (!drag.moved) {
            const seg = this.app?.segments?.getById(drag.segId);
            if (seg) {
              if (this.app?.script?.isRunning && !this.app.script.isPaused) {
                this.app.script.pause();
              }
              this.app.segments.selectSegment(seg.id, { seek: true, play: false });
              this.updateIndicatorPosition();
              this._showSegmentPopover(seg, { pin: true, highlight: true });
            }
          }
        }
        if (this.isDragging) {
          this.isDragging = false;
          this._dragMoved = false;
        }
      };
      this._onDocClickForPopover = (event) => {
        if (!this._popoverEl) return;
        if (this._popoverEl.contains(event.target)) return;
        if (this.element && this.element.contains(event.target)) return;
        // Keep the popover alive when interacting with synced cards or timeline transport
        if (event.target?.closest?.('.lp-sidebar, .lp-timeline-card')) return;
        this._hidePopover(true);
      };
      this._onDocKeyForPopover = (event) => {
        if (event.key === 'Escape' && this._popoverEl) {
          this._hidePopover(true);
        }
      };
      document.addEventListener('mousemove', this.boundMouseMove);
      document.addEventListener('mouseup', this.boundMouseUp);
      document.addEventListener('mousedown', this._onDocClickForPopover, true);
      document.addEventListener('keydown', this._onDocKeyForPopover, true);
    }
  destroy() {
    this.hide();
    if (this._resizeObs) {
      this._resizeObs.disconnect();
      this._resizeObs = null;
    }
    if (this.boundMouseMove) {
      document.removeEventListener('mousemove', this.boundMouseMove);
      document.removeEventListener('mouseup', this.boundMouseUp);
      this.boundMouseMove = null;
      this.boundMouseUp = null;
    }
    if (this._onDocClickForPopover) {
      document.removeEventListener('mousedown', this._onDocClickForPopover, true);
      this._onDocClickForPopover = null;
    }
    if (this._onDocKeyForPopover) {
      document.removeEventListener('keydown', this._onDocKeyForPopover, true);
      this._onDocKeyForPopover = null;
    }
  }

  createTimelineDOM(video) {
    this.element = this.createTimeline(
      video,
      this.app.segments.segments,
      [this.padding, this.barHeight, 5],
      [
        this.app.video.isLoopPaused
          ? 'rgba(100, 116, 139, 0.55)'
          : 'rgba(0, 242, 254, 0.45)',
        'rgba(255, 255, 255, 0.2)',
      ]
    );
    const parent = this.embeddedContainer || document.body;
    if (this.embeddedContainer) this.embeddedContainer.innerHTML = '';
    parent.appendChild(this.element);
  }

  hideElement() {
    if (this.element) {
      this.element.remove();
      this.element = null;
    }
  }

  checkLayoutShift(video) {
    if (!this.element || this.embeddedContainer) return;
    const domVideo = video._realElement || video;
    const rect = domVideo.getBoundingClientRect();

    if (!this._lastRect) {
      this._lastRect = rect;
      return;
    }

    const deltaW = Math.abs(rect.width - this._lastRect.width);
    const deltaH = Math.abs(rect.height - this._lastRect.height);
    const deltaX = Math.abs(rect.left - this._lastRect.left);
    const deltaY = Math.abs(rect.top - this._lastRect.top);

    if (deltaW > 5 || deltaH > 5 || deltaX > 5 || deltaY > 5) {
      this._lastRect = rect;
      this.reposition();
    }
  }

  reposition() {
    if (!this.isShown || !this.app.video.currentVideo) return;
    this.hideElement();
    this.createTimelineDOM(this.app.video.currentVideo);
    this.update();
  }

  _refreshPopoverLiveFields(seg) {
      if (!this._popoverEl || !seg) return;
      const nameIn = this._popoverEl.querySelector('.lp-seg-popover-name');
      if (nameIn && document.activeElement !== nameIn && nameIn.value !== (seg.name || 'Loop')) {
        nameIn.value = seg.name || 'Loop';
      }
      const tEl = this._popoverEl.querySelector('.lp-seg-popover-time');
      if (tEl) tEl.textContent = `${this._fmt(seg.start)}–${this._fmt(seg.end)} (${seg.duration.toFixed(2)}s)`;
      const rEl = this._popoverEl.querySelector('.lp-seg-popover-rep');
      if (rEl) rEl.textContent = `${seg.repeatCount}×`;

      const syncEl = this._popoverEl.querySelector('.lp-seg-popover-sync');
      if (syncEl) {
        const script = this.app?.script;
        const vid = this.app?.video?.currentVideo;
        const activeInfo = script?.isRunning ? script.getActiveStepInfo?.() : null;
        const isScriptActive = Boolean(activeInfo?.segment && activeInfo.segment.id === seg.id);
        const stepIndices = this._getScriptStepIndicesForSegment(seg);
        const inPlayhead = Boolean(vid && seg.contains(vid.currentTime || 0));

        syncEl.className = 'lp-seg-popover-sync';
        if (isScriptActive) {
          syncEl.classList.add('live-script');
          const stateIcon = script.isPaused ? '⏸' : '▶';
          syncEl.textContent = `${stateIcon} Script Step #${activeInfo.stepIndex + 1}/${activeInfo.totalSteps} · Rep ${activeInfo.repeatIndex + 1}/${activeInfo.totalRepeats}`;
        } else if (inPlayhead) {
          syncEl.classList.add('live-video');
          const stepTag = stepIndices.length ? ` · Script ${stepIndices.map(i => '#' + (i + 1)).join(', ')}` : '';
          const playState = vid && !vid.paused ? '● Playing on Video Timeline' : '● Playhead Here';
          syncEl.textContent = `${playState}${stepTag}`;
        } else if (stepIndices.length) {
          syncEl.classList.add('in-script');
          syncEl.textContent = `📜 In Script: ${stepIndices.map(i => 'Step #' + (i + 1)).join(', ')}`;
        } else {
          syncEl.textContent = 'Timeline segment (not in Script yet)';
        }
      }
    }
  _findSegmentAtClientX(clientX) {
      if (!this.element || !this.app?.video?.currentVideo) return null;
      const video = this.app.video.currentVideo;
      const dur = Number.isFinite(video.duration) && video.duration > 0 ? video.duration : 1;
      const rect = this.element.getBoundingClientRect();
      const x = clientX - rect.left;
      const clickTime = Math.max(0, Math.min(dur, ((x - this.padding) / Math.max(1, this.timelineWidth)) * dur));
      const segments = this.app?.segments?.segments || [];

      const exactIdx = segments.findIndex((s) => s.contains(clickTime));
      if (exactIdx !== -1) {
        return { seg: segments[exactIdx], idx: exactIdx, exact: true, clickTime };
      }

      let best = null;
      let bestDist = Infinity;
      for (let i = 0; i < segments.length; i++) {
        const seg = segments[i];
        const sx = this._xForTime(seg.times[0], dur);
        const ex = this._xForTime(seg.times[1], dur);
        const visW = Math.max(8, ex - sx);
        const visEnd = sx + visW;
        if (x >= sx - 3 && x <= visEnd + 3) {
          const center = sx + visW * 0.5;
          const dist = Math.abs(x - center);
          if (dist < bestDist) {
            bestDist = dist;
            best = { seg, idx: i, exact: false, clickTime };
          }
        }
      }
      return best;
    }

  _isEditingInsidePopover() {
      if (!this._popoverEl || typeof document === 'undefined') return false;
      const ae = document.activeElement;
      if (!ae || !this._popoverEl.contains(ae)) return false;
      const tag = (ae.tagName || '').toUpperCase();
      return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT';
    }

  _getScriptStepIndicesForSegment(seg) {
      const steps = this.app?.script?.steps || [];
      if (!seg || !steps.length) return [];
      const out = [];
      steps.forEach((step, idx) => {
        if (step.type !== 'segment') return;
        const resolved = this.app.script.resolveStepSegment(step);
        if (resolved && resolved.id === seg.id) out.push(idx);
      });
      return out;
    }

  _pulsePopover() {
      if (!this._popoverEl) return;
      this._popoverEl.classList.remove('highlight-pulse');
      void this._popoverEl.offsetWidth;
      this._popoverEl.classList.add('highlight-pulse');
    }

  syncPopoverToSegment(seg, { openIfHidden = false, pin = false, highlight = false } = {}) {
      if (!seg || !this.element) return false;
      if (this._isEditingInsidePopover()) return false;
      if (!this._popoverEl && !openIfHidden) return false;

      const alreadySame = Boolean(this._popoverEl && this._popoverSegId === seg.id);
      if (alreadySame) {
        if (pin) this._popoverPinned = true;
        this._refreshPopoverLiveFields(seg);
        this._positionPopoverForSegment(seg);
        if (highlight) this._pulsePopover();
        return true;
      }

      this._showSegmentPopover(seg, { pin: pin || this._popoverPinned, highlight });
      return true;
    }

  updatePopoverProgress(segId, ratio = 0, mode = 'video') {
      if (!this._popoverEl) return;
      const fill = this._popoverEl.querySelector('.lp-seg-popover-prog-fill');
      if (!fill) return;
      if (!segId || this._popoverSegId !== segId) {
        fill.style.width = '0%';
        fill.classList.remove('script-mode');
        return;
      }
      const pct = Math.max(0, Math.min(100, Number(ratio) * 100));
      fill.style.width = `${pct.toFixed(1)}%`;
      fill.classList.toggle('script-mode', mode === 'script');
    }
}

globalThis.TimelineUI = TimelineUI;
if (typeof module !== 'undefined' && module.exports) module.exports = TimelineUI;
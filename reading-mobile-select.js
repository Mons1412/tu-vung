/**
 * VocaMini Reading mobile v4.4: tap word for dictionary, swipe over words for
 * phrase translation. No toggle or long press. A phrase is committed ONLY on
 * touchend/pointerup; tap is left to the existing r-word click handler.
 *
 * Vertical-first gestures are left to browser scrolling. Multi-line selection
 * starts by moving sideways through at least one adjacent word.
 */
(function (root) {
  'use strict';

  const MOBILE_QUERY = '(pointer: coarse)';
  const START_PX = 7;
  const SCROLL_PX = 12;

  function orderedIndices(a, b, length) {
    if (!Number.isInteger(a) || !Number.isInteger(b) || a < 0 || b < 0 || a >= length || b >= length) return null;
    return [Math.min(a, b), Math.max(a, b)];
  }

  function isReadingWord(node, content) {
    return Boolean(node && content && content.contains(node) && node.classList?.contains('r-word'));
  }

  function readWordAtPoint(doc, content, words, x, y, fallback) {
    if (!Number.isFinite(x) || !Number.isFinite(y)) return fallback || null;
    const node = doc.elementFromPoint?.(x, y)?.closest?.('.r-word');
    if (isReadingWord(node, content)) return node;
    // White space and punctuation can be part of a swipe. Keep hit testing
    // close to text to avoid selecting an unrelated word when moving outside.
    let best = null;
    let bestDistance = Infinity;
    for (const word of words) {
      const r = word.getBoundingClientRect?.();
      if (!r) continue;
      const dx = Math.max(r.left - x, 0, x - r.right);
      const dy = Math.max(r.top - y, 0, y - r.bottom);
      const distance = dx * dx + dy * dy;
      if (distance < bestDistance) { bestDistance = distance; best = word; }
    }
    return bestDistance <= (28 * 28) ? best : (fallback || null);
  }

  function findTouch(list, id) {
    if (!list) return null;
    for (let i = 0; i < list.length; i++) {
      const t = list[i] || list.item?.(i);
      if (t && t.identifier === id) return t;
    }
    return null;
  }

  function shouldScroll(dx, dy) {
    return Math.abs(dy) >= SCROLL_PX && Math.abs(dy) > Math.abs(dx) * 1.3;
  }

  function init() {
    const content = document.getElementById('reading-content-area');
    if (!content || content.dataset.vocaminiSwipeReady === '1') return;
    content.dataset.vocaminiSwipeReady = '1';

    let gesture = null;
    let suppressClickUntil = 0;
    let suppressWord = null;

    const touchDevice = () => Boolean('ontouchstart' in root || root.matchMedia?.(MOBILE_QUERY)?.matches);

    function unpaint(state) {
      if (!state || state.prevLo === null) return;
      for (let i = state.prevLo; i <= state.prevHi; i++) state.words[i]?.classList.remove('reading-mobile-select-preview');
      state.prevLo = null;
      state.prevHi = null;
    }

    function paint(state, word) {
      const idx = state.words.indexOf(word);
      const bounds = orderedIndices(state.startIndex, idx, state.words.length);
      if (!bounds) return;
      const [lo, hi] = bounds;
      if (state.prevLo === lo && state.prevHi === hi) return;
      unpaint(state);
      for (let i = lo; i <= hi; i++) state.words[i].classList.add('reading-mobile-select-preview');
      state.prevLo = lo;
      state.prevHi = hi;
      state.endIndex = idx;
    }

    function cleanup() {
      if (!gesture) return;
      const state = gesture;
      gesture = null;
      content.classList.remove('reading-mobile-dragging');
      unpaint(state);
      if (state.source === 'pointer') {
        try { content.releasePointerCapture?.(state.id); } catch (_) {}
      }
    }

    function begin(source, id, x, y, target) {
      if (gesture || !touchDevice()) return false;
      const word = target?.closest?.('.r-word');
      if (!isReadingWord(word, content)) return false;
      const words = Array.from(content.querySelectorAll('.r-word'));
      const index = words.indexOf(word);
      if (index < 0) return false;
      gesture = { source, id, x, y, words, startIndex:index,
        endIndex:index, selecting:false, prevLo:null, prevHi:null };
      // A prior phrase selection must not swallow the next single-word click
      // in reading-selection.js's capture listener.
      root.getSelection?.()?.removeAllRanges?.();
      return true;
    }

    function move(x, y, event) {
      const state = gesture;
      if (!state) return;
      const dx = x - state.x, dy = y - state.y;
      // Normal vertical swipes must scroll the article. Once a horizontal
      // word-to-word swipe is recognized, dragging can continue across lines.
      if (!state.selecting && shouldScroll(dx,dy)) { cleanup(); return; }
      const word = readWordAtPoint(document, content, state.words, x, y, null);
      const index = word ? state.words.indexOf(word) : -1;
      if (!state.selecting) {
        if (index < 0 || index === state.startIndex || Math.hypot(dx,dy) < START_PX) return;
        state.selecting = true;
        content.classList.add('reading-mobile-dragging');
        // Remove stale text selection from any previous phrase; do not send a
        // translation until the gesture finishes.
        root.getSelection?.()?.removeAllRanges?.();
      }
      if (event?.cancelable !== false) event?.preventDefault?.();
      paint(state, word || state.words[state.endIndex]);
    }

    function finish(x, y) {
      const state = gesture;
      if (!state) return;
      if (!state.selecting) { cleanup(); return; } // Natural tap -> native word click.
      // Keep the final word when release occurs on punctuation or whitespace.
      const finalWord = readWordAtPoint(document, content, state.words, x, y, null);
      if (finalWord) paint(state, finalWord);
      const bounds = orderedIndices(state.startIndex, state.endIndex, state.words.length);
      const word = state.words[state.startIndex];
      cleanup(); // user-select:text must be restored before constructing Range.
      if (!bounds || bounds[0] === bounds[1]) return;
      try {
        const selection = root.getSelection?.();
        if (!selection) return;
        const range = document.createRange();
        range.setStartBefore(state.words[bounds[0]]);
        range.setEndAfter(state.words[bounds[1]]);
        selection.removeAllRanges();
        selection.addRange(range);
        suppressWord = word;
        suppressClickUntil = Date.now() + 450;
        // The existing Reading module handles selectionchange and translation.
        document.dispatchEvent(new Event('selectionchange'));
      } catch (error) {
        console.warn('VocaMini mobile selection failed:', error);
      }
    }

    function reset() { cleanup(); }
    function onTouchStart(event) {
      if (event.touches?.length !== 1) return;
      const t = event.changedTouches?.[0] || event.changedTouches?.item?.(0);
      if (t) begin('touch', t.identifier, t.clientX, t.clientY, event.target);
      // Do not preventDefault: native click is required for single-word lookup.
    }
    function onTouchMove(event) {
      if (!gesture || gesture.source !== 'touch') return;
      if (event.touches?.length > 1) { reset(); return; }
      const t = findTouch(event.changedTouches, gesture.id) || findTouch(event.touches, gesture.id);
      if (t) move(t.clientX, t.clientY, event);
    }
    function onTouchEnd(event) {
      if (!gesture || gesture.source !== 'touch') return;
      const t = findTouch(event.changedTouches, gesture.id);
      if (!t) return;
      if (gesture.selecting && event.cancelable !== false) event.preventDefault();
      finish(t.clientX, t.clientY);
    }
    function onTouchCancel(event) {
      if (gesture?.source !== 'touch') return;
      if (event && !findTouch(event.changedTouches,gesture.id)) return;
      reset();
    }
    content.addEventListener('touchstart', onTouchStart, { capture:true, passive:false });
    content.addEventListener('touchmove', onTouchMove, { passive:false });
    content.addEventListener('touchend', onTouchEnd, { passive:false });
    content.addEventListener('touchcancel', onTouchCancel, { passive:false });
    document.addEventListener('touchend', onTouchEnd, { passive:false });
    document.addEventListener('touchcancel', onTouchCancel, { passive:false });

    // Pointer fallback for browsers without Touch Events and for a pen.
    function onPointerDown(event) {
      // Touch Events always own finger gestures. In Chromium the PointerDown
      // happens before TouchStart, even when 'ontouchstart' is not exposed as
      // an own property; starting a pointer gesture here can steal the touch.
      if (event.isPrimary === false || event.pointerType !== 'pen') return;
      begin('pointer', event.pointerId, event.clientX, event.clientY, event.target);
    }
    function onPointerMove(event) {
      if (gesture?.source !== 'pointer' || gesture.id !== event.pointerId) return;
      move(event.clientX, event.clientY, event);
    }
    function onPointerUp(event) {
      if (gesture?.source !== 'pointer' || gesture.id !== event.pointerId) return;
      finish(event.clientX,event.clientY);
    }
    function onPointerCancel(event) {
      if (gesture?.source === 'pointer' && gesture.id === event.pointerId) reset();
    }
    content.addEventListener('pointerdown', onPointerDown, { passive:false });
    content.addEventListener('pointermove', onPointerMove, { passive:false });
    content.addEventListener('pointerup', onPointerUp);
    content.addEventListener('pointercancel', onPointerCancel);
    document.addEventListener('pointerup', onPointerUp);
    document.addEventListener('pointercancel', onPointerCancel);

    // In case the browser emits a compatibility click after a drag, suppress
    // only that click. Normal taps do not enter this path.
    (content.parentElement || content).addEventListener('click', event => {
      if (Date.now() > suppressClickUntil || !suppressWord) return;
      const targetWord = event.target?.closest?.('.r-word');
      if (targetWord !== suppressWord) return;
      suppressClickUntil = 0;
      suppressWord = null;
      event.preventDefault();
      event.stopImmediatePropagation?.();
      event.stopPropagation();
    }, true);

    document.getElementById('btn-reading-back')?.addEventListener('click', reset);
    document.getElementById('btn-reading-new-session')?.addEventListener('click', reset);
    if (typeof MutationObserver !== 'undefined') {
      new MutationObserver(() => {
        if (gesture && !content.contains(gesture.words[gesture.startIndex])) reset();
      }).observe(content,{childList:true});
    }
  }

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = {orderedIndices, isReadingWord, readWordAtPoint, findTouch, shouldScroll};
  }
  if (typeof document !== 'undefined') {
    if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded',init);
    else init();
  }
})(typeof window !== 'undefined' ? window : globalThis);

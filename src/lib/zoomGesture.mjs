// Shared, dependency-free maths for the two product-photo zoom stages: the
// in-place gallery pinch and the full-screen lightbox. Keeping it pure makes the
// gesture testable in plain Node and guarantees both stages feel identical.

export const MIN_ZOOM = 1;
export const MAX_ZOOM = 3;

/** Clamp any proposed scale into the readable range. */
export const clampZoom = (value) =>
  Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, Number.isFinite(value) ? value : MIN_ZOOM));

/** Straight-line distance between two touch/pointer points. */
export const pointDistance = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);

/** Midpoint between two touch/pointer points — the pinch anchor. */
export const pointMidpoint = (a, b) => ({ x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 });

/**
 * Keep a zoomed photo from being dragged completely out of its frame. The
 * allowed travel comes from the real rendered photo against the stage, so at 1x
 * the photo is locked centred and at 3x every edge can be inspected. Callers
 * that do not know the photo size yet get the old stage-sized behaviour.
 */
export const clampPan = (pan, scale, width, height, imageWidth = width, imageHeight = height) => {
  const safeScale = clampZoom(scale);
  const stageWidth = Math.max(0, Number.isFinite(width) ? width : 0);
  const stageHeight = Math.max(0, Number.isFinite(height) ? height : 0);
  const contentWidth = Number.isFinite(imageWidth) ? imageWidth : stageWidth;
  const contentHeight = Number.isFinite(imageHeight) ? imageHeight : stageHeight;
  const maxX = Math.max(0, (contentWidth * safeScale - stageWidth) / 2);
  const maxY = Math.max(0, (contentHeight * safeScale - stageHeight) / 2);
  return {
    x: Math.max(-maxX, Math.min(maxX, Number.isFinite(pan.x) ? pan.x : 0)),
    y: Math.max(-maxY, Math.min(maxY, Number.isFinite(pan.y) ? pan.y : 0)),
  };
};

/** Snap tiny residual zoom back to 1x so a pinch cannot leave a 1.03x blur. */
export const settleZoom = (view) =>
  view.scale <= 1.05 ? { scale: MIN_ZOOM, x: 0, y: 0 } : view;

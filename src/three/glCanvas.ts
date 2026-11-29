// One WebGL canvas behind the 2D overlay, shared by every 3D runtime (D&D and the live genres).
let glCanvas: HTMLCanvasElement | null = null;

export function showGlCanvas(): HTMLCanvasElement | null {
  if (typeof document === 'undefined') return null;
  if (!glCanvas) {
    glCanvas = document.createElement('canvas');
    glCanvas.id = 'gl';
    document.getElementById('screen')?.prepend(glCanvas);
  }
  glCanvas.style.display = 'block';
  return glCanvas;
}

export function hideGlCanvas(): void {
  if (glCanvas) glCanvas.style.display = 'none';
}

export function glSize(): { w: number; h: number } {
  const r = glCanvas?.parentElement?.getBoundingClientRect();
  return { w: r?.width || 450, h: r?.height || 800 };
}

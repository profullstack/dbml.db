export function bindSpacePan(
  canvas: HTMLElement,
  move?: (dx: number, dy: number) => void,
): { reset: () => void; dispose: () => void };

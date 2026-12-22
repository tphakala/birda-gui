import { describe, expect, it } from 'vitest';
import { coverageColorMatrix, mapColors } from './mapStyle';

const rgb = (hex: string): number[] => [1, 3, 5].map((at) => parseInt(hex.slice(at, at + 2), 16));

describe('coverageColorMatrix', () => {
  it.each([false, true])('draws the published colors in the map colors (dark: %s)', (dark) => {
    const colors = mapColors(dark);
    const values = coverageColorMatrix(colors).split(' ').map(Number);
    // What feColorMatrix computes for an opaque pixel.
    const draw = (hex: string): number[] => {
      const [r, g, b] = rgb(hex).map((c) => c / 255);
      return [0, 5, 10].map((row) => {
        const [fromR, fromG, fromB, fromA, offset] = values.slice(row, row + 5);
        return Math.round(255 * (fromR * r + fromG * g + fromB * b + fromA + offset));
      });
    };
    expect(values).toHaveLength(20);
    expect(draw('#e9f0f4')).toEqual(rgb(colors.water));
    expect(draw('#dfe3e8')).toEqual(rgb(colors.land));
    expect(draw('#2f9e6b')).toEqual(rgb(colors.covered));
    expect(draw('#bfe3d0')).toEqual(rgb(colors.zone));
  });
});

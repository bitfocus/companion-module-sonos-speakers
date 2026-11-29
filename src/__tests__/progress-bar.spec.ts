import { describe, expect, it } from 'vitest'
import { barLayout, drawProgressBar, rgbFromNumber, type BarColors } from '../progress-bar.js'

const COLORS: BarColors = {
	fill: { r: 0, g: 200, b: 0 },
	track: { r: 60, g: 60, b: 60 },
	background: { r: 0, g: 0, b: 0 },
}

const pixel = (data: Uint8Array, width: number, x: number, y: number): number[] =>
	Array.from(data.subarray((y * width + x) * 4, (y * width + x) * 4 + 4))

const FILL = [0, 200, 0, 255]
const TRACK = [60, 60, 60, 255]
const BACKGROUND = [0, 0, 0, 255]

describe('drawProgressBar', () => {
	const W = 72
	const H = 58
	const layout = barLayout(W, H)
	const middle = layout.y + Math.floor(layout.height / 2)

	/** How many pixels of the middle row of the bar are filled */
	const filled = (data: Uint8Array): number =>
		Array.from({ length: layout.width }, (_, i) => pixel(data, W, layout.x + i, middle)).filter(
			(p) => p.join() === FILL.join(),
		).length

	it('makes RGBA pixels for a picture of the size asked for', () => {
		expect(drawProgressBar(W, H, 0.5, COLORS)).toHaveLength(W * H * 4)
	})

	it('has a bar which fits inside the button, with room above it for text', () => {
		expect(layout.x).toBeGreaterThan(0)
		expect(layout.x + layout.width).toBeLessThan(W)
		expect(layout.y + layout.height).toBeLessThan(H)
		expect(layout.y).toBeGreaterThan(H / 2)
	})

	it('is background everywhere outside the bar', () => {
		const data = drawProgressBar(W, H, 0.5, COLORS)
		expect(pixel(data, W, 0, 0)).toEqual(BACKGROUND)
		expect(pixel(data, W, W - 1, H - 1)).toEqual(BACKGROUND)
		expect(pixel(data, W, layout.x, layout.y - 1)).toEqual(BACKGROUND)
	})

	it('fills the left part of the bar, and leaves the rest as the track', () => {
		const data = drawProgressBar(W, H, 0.5, COLORS)
		expect(pixel(data, W, layout.x, middle)).toEqual(FILL)
		expect(pixel(data, W, layout.x + layout.width - 1, middle)).toEqual(TRACK)
	})

	it.each([0, 0.25, 0.5, 0.75, 1])('fills %s of the bar', (fraction) => {
		expect(filled(drawProgressBar(W, H, fraction, COLORS))).toBe(Math.round(layout.width * fraction))
	})

	it('is all track when there is no progress, and all fill when it is complete', () => {
		expect(filled(drawProgressBar(W, H, 0, COLORS))).toBe(0)
		expect(filled(drawProgressBar(W, H, 1, COLORS))).toBe(layout.width)
	})

	it.each([
		[-0.5, 0],
		[1.5, 1],
		[Number.NaN, 0],
		[Number.POSITIVE_INFINITY, 1],
	])('keeps a progress of %s within the bar', (fraction, expected) => {
		expect(filled(drawProgressBar(W, H, fraction, COLORS))).toBe(Math.round(layout.width * expected))
	})

	it('fills every row of the bar', () => {
		const data = drawProgressBar(W, H, 1, COLORS)
		for (let y = layout.y; y < layout.y + layout.height; y++) expect(pixel(data, W, layout.x, y)).toEqual(FILL)
	})

	it('works at other button sizes', () => {
		const small = barLayout(36, 36)
		const data = drawProgressBar(36, 36, 1, COLORS)
		expect(data).toHaveLength(36 * 36 * 4)
		expect(pixel(data, 36, small.x, small.y)).toEqual(FILL)
	})
})

describe('rgbFromNumber', () => {
	it('splits a Companion colour into red, green and blue', () => {
		expect(rgbFromNumber((255 << 16) | (128 << 8) | 7)).toEqual({ r: 255, g: 128, b: 7 })
		expect(rgbFromNumber(0)).toEqual({ r: 0, g: 0, b: 0 })
	})
})

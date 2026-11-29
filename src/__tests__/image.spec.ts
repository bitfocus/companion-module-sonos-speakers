import jpeg from 'jpeg-js'
import pngjs from 'pngjs'
import { describe, expect, it } from 'vitest'
import {
	MAX_IMAGE_SIDE,
	decodeImage,
	dimPixels,
	encodePng,
	scaleToCover,
	shrinkToFit,
	type RawImage,
} from '../image.js'

/** An image made of the given pixels, left to right then top to bottom */
function image(width: number, height: number, pixels: [number, number, number, number][]): RawImage {
	return { width, height, data: Uint8Array.from(pixels.flat()) }
}

const pixelAt = (data: Uint8Array, index: number): number[] => Array.from(data.slice(index * 4, index * 4 + 4))

const RED: [number, number, number, number] = [255, 0, 0, 255]
const BLUE: [number, number, number, number] = [0, 0, 255, 255]
const BLACK: [number, number, number, number] = [0, 0, 0, 255]
const WHITE: [number, number, number, number] = [255, 255, 255, 255]

describe('scaleToCover', () => {
	it('makes a buffer of the size asked for, four bytes per pixel', () => {
		const out = scaleToCover(image(1, 1, [RED]), 72, 58)
		expect(out).toHaveLength(72 * 58 * 4)
	})

	it('fills a larger image with the colour of a single pixel', () => {
		const out = scaleToCover(image(1, 1, [RED]), 3, 3)
		for (let i = 0; i < 9; i++) expect(pixelAt(out, i)).toEqual(RED)
	})

	it('averages the pixels it shrinks together', () => {
		const out = scaleToCover(image(2, 2, [BLACK, WHITE, WHITE, BLACK]), 1, 1)
		const [r, g, b, a] = pixelAt(out, 0)
		expect([r, g, b]).toEqual([128, 128, 128])
		expect(a).toBe(255)
	})

	it('crops the sides of a wide image, keeping the middle, instead of squashing it', () => {
		// Four columns: red, red, blue, blue. Fitting a 2x2 square keeps the middle two.
		const wide = image(4, 2, [RED, RED, BLUE, BLUE, RED, RED, BLUE, BLUE])
		const out = scaleToCover(wide, 2, 2)
		expect(pixelAt(out, 0)).toEqual(RED)
		expect(pixelAt(out, 1)).toEqual(BLUE)
	})

	it('crops the top and bottom of a tall image, keeping the middle', () => {
		const tall = image(2, 4, [RED, RED, RED, RED, BLUE, BLUE, BLUE, BLUE])
		const out = scaleToCover(tall, 2, 2)
		expect(pixelAt(out, 0)).toEqual(RED)
		expect(pixelAt(out, 2)).toEqual(BLUE)
	})

	it('keeps the picture the right way up and the right way round', () => {
		const out = scaleToCover(image(2, 2, [RED, BLUE, WHITE, BLACK]), 2, 2)
		expect([0, 1, 2, 3].map((i) => pixelAt(out, i))).toEqual([RED, BLUE, WHITE, BLACK])
	})

	it('copes with a button which is a single pixel wide', () => {
		expect(scaleToCover(image(4, 4, Array(16).fill(RED)), 1, 4)).toHaveLength(16)
	})
})

describe('decodeImage', () => {
	const png = (width: number, height: number, pixels: [number, number, number, number][]): Buffer => {
		const file = new pngjs.PNG({ width, height })
		file.data = Buffer.from(pixels.flat())
		return pngjs.PNG.sync.write(file)
	}

	it('reads a PNG', () => {
		const decoded = decodeImage(png(2, 1, [RED, BLUE]))
		expect(decoded?.width).toBe(2)
		expect(decoded?.height).toBe(1)
		expect(Array.from(decoded?.data ?? [])).toEqual([...RED, ...BLUE])
	})

	it('reads a JPEG', () => {
		const solid = Buffer.alloc(8 * 8 * 4)
		for (let i = 0; i < 64; i++) solid.set([200, 40, 40, 255], i * 4)
		const file = jpeg.encode({ data: solid, width: 8, height: 8 }, 100).data

		const decoded = decodeImage(file)
		expect(decoded).toMatchObject({ width: 8, height: 8 })
		const [r, g, b, a] = pixelAt(decoded?.data ?? new Uint8Array(4), 0)
		// JPEG is lossy, so the colour is only close
		expect(Math.abs(r - 200)).toBeLessThan(8)
		expect(Math.abs(g - 40)).toBeLessThan(8)
		expect(Math.abs(b - 40)).toBeLessThan(8)
		expect(a).toBe(255)
	})

	it.each([
		['an empty file', Buffer.alloc(0)],
		['text', Buffer.from('<html>not an image</html>')],
		['a GIF, which is not supported', Buffer.from('GIF89a\u0001\u0000\u0001\u0000')],
	])('ignores %s', (_name, file) => {
		expect(decodeImage(file)).toBeUndefined()
	})

	it('ignores a damaged image instead of throwing', () => {
		const damaged = png(4, 4, Array(16).fill(RED)).subarray(0, 40)
		expect(decodeImage(damaged)).toBeUndefined()
	})

	it('refuses a PNG which claims to be enormous, without trying to read it', () => {
		const huge = Buffer.from(png(1, 1, [RED]))
		huge.writeUInt32BE(MAX_IMAGE_SIDE + 1, 16)
		huge.writeUInt32BE(MAX_IMAGE_SIDE + 1, 20)
		expect(decodeImage(huge)).toBeUndefined()
	})
})

describe('shrinkToFit', () => {
	const solid = (width: number, height: number): RawImage => ({
		width,
		height,
		data: Uint8Array.from(Array.from({ length: width * height }, () => RED).flat()),
	})

	it('makes the longest side the size given, keeping the shape of the picture', () => {
		const small = shrinkToFit(solid(400, 200), 100)
		expect(small).toMatchObject({ width: 100, height: 50 })
		expect(small.data).toHaveLength(100 * 50 * 4)
	})

	it('shrinks a tall picture by its height', () => {
		expect(shrinkToFit(solid(200, 400), 100)).toMatchObject({ width: 50, height: 100 })
	})

	it('keeps the colours', () => {
		const small = shrinkToFit(solid(64, 64), 8)
		expect(pixelAt(small.data, 0)).toEqual(RED)
		expect(pixelAt(small.data, 63)).toEqual(RED)
	})

	it('returns a picture which is already small enough as it is', () => {
		const picture = solid(40, 30)
		expect(shrinkToFit(picture, 100)).toBe(picture)
	})

	it('never makes a side less than one pixel', () => {
		expect(shrinkToFit(solid(1000, 2), 10)).toMatchObject({ width: 10, height: 1 })
	})
})

describe('dimPixels', () => {
	it('darkens the colours and keeps the transparency', () => {
		const dimmed = dimPixels(Buffer.from([200, 100, 50, 255, 0, 80, 255, 128]), 0.5)
		expect(Array.from(dimmed)).toEqual([100, 50, 25, 255, 0, 40, 128, 128])
	})

	it('leaves the original pixels as they were', () => {
		const original = Buffer.from([200, 100, 50, 255])
		dimPixels(original, 0.5)
		expect(Array.from(original)).toEqual([200, 100, 50, 255])
	})

	it('goes to black at 0 and changes nothing at 1', () => {
		expect(Array.from(dimPixels(Buffer.from([9, 8, 7, 255]), 0))).toEqual([0, 0, 0, 255])
		expect(Array.from(dimPixels(Buffer.from([9, 8, 7, 255]), 1))).toEqual([9, 8, 7, 255])
	})
})

describe('encodePng', () => {
	it('makes a PNG which reads back as the same picture', () => {
		const pixels = Buffer.from([...RED, ...BLUE, ...WHITE, ...BLACK])
		const decoded = decodeImage(encodePng(pixels, 2, 2))

		expect(decoded).toMatchObject({ width: 2, height: 2 })
		expect(Array.from(decoded?.data ?? [])).toEqual(Array.from(pixels))
	})

	it('does not change the pixels it is given', () => {
		const pixels = Buffer.from([...RED])
		encodePng(pixels, 1, 1)
		expect(Array.from(pixels)).toEqual([...RED])
	})
})

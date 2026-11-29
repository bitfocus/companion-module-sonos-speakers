import jpeg from 'jpeg-js'
import pngjs from 'pngjs'

/** The longest side of an image which is read. Album art is small, so anything bigger is not worth the memory. */
export const MAX_IMAGE_SIDE = 2048
/** The longest side of an image which is kept. Buttons are far smaller, so this leaves room for the biggest. */
export const MAX_CACHED_SIDE = 512
/** The most pixels of a JPEG which are read, in megapixels */
const MAX_JPEG_MEGAPIXELS = 25
const MAX_JPEG_MEMORY_MB = 256

/** An image as RGBA pixels, left to right then top to bottom */
export interface RawImage {
	width: number
	height: number
	data: Uint8Array
}

const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47]
const JPEG_SIGNATURE = [0xff, 0xd8, 0xff]
/** Where the width and height are stored in a PNG file: the first chunk, after the 8 byte signature and 8 byte chunk header */
const PNG_WIDTH_OFFSET = 16
const PNG_HEIGHT_OFFSET = 20

const startsWith = (file: Uint8Array, signature: number[]): boolean => signature.every((byte, i) => file[i] === byte)

function decodePng(file: Buffer): RawImage | undefined {
	if (file.length < PNG_HEIGHT_OFFSET + 4) return undefined
	// The size is checked before decoding, so a small file claiming to be huge cannot use up the memory
	const width = file.readUInt32BE(PNG_WIDTH_OFFSET)
	const height = file.readUInt32BE(PNG_HEIGHT_OFFSET)
	if (width > MAX_IMAGE_SIDE || height > MAX_IMAGE_SIDE) return undefined

	const { data } = pngjs.PNG.sync.read(file)
	return { width, height, data }
}

function decodeJpeg(file: Buffer): RawImage | undefined {
	const { width, height, data } = jpeg.decode(file, {
		useTArray: true,
		formatAsRGBA: true,
		maxResolutionInMP: MAX_JPEG_MEGAPIXELS,
		maxMemoryUsageInMB: MAX_JPEG_MEMORY_MB,
	})
	if (width > MAX_IMAGE_SIDE || height > MAX_IMAGE_SIDE) return undefined
	return { width, height, data }
}

/**
 * Read a PNG or JPEG file. Returns undefined, rather than throwing, for anything else
 * and for images which are damaged or too big, as the art is only a nicety.
 */
export function decodeImage(file: Buffer): RawImage | undefined {
	try {
		if (startsWith(file, PNG_SIGNATURE)) return decodePng(file)
		if (startsWith(file, JPEG_SIGNATURE)) return decodeJpeg(file)
	} catch {
		// A damaged file just has no usable picture
	}
	return undefined
}

/**
 * Scale an image to fill `width` x `height` completely, cutting off whatever sticks out at the sides or the
 * top and bottom of the middle, so the picture is never squashed. Returns RGBA pixels.
 * Shrinking averages the pixels which are merged, which keeps small covers readable.
 */
export function scaleToCover(source: RawImage, width: number, height: number): Buffer {
	const scale = Math.max(width / source.width, height / source.height)
	// The part of the source which ends up on the button
	const regionWidth = width / scale
	const regionHeight = height / scale
	const left = (source.width - regionWidth) / 2
	const top = (source.height - regionHeight) / 2

	const out = Buffer.alloc(width * height * 4)
	for (let y = 0; y < height; y++) {
		const rowStart = Math.min(source.height - 1, Math.max(0, Math.floor(top + (y * regionHeight) / height)))
		const rowEnd = Math.min(source.height, Math.max(rowStart + 1, Math.ceil(top + ((y + 1) * regionHeight) / height)))

		for (let x = 0; x < width; x++) {
			const columnStart = Math.min(source.width - 1, Math.max(0, Math.floor(left + (x * regionWidth) / width)))
			const columnEnd = Math.min(
				source.width,
				Math.max(columnStart + 1, Math.ceil(left + ((x + 1) * regionWidth) / width)),
			)

			let red = 0
			let green = 0
			let blue = 0
			let alpha = 0
			for (let sy = rowStart; sy < rowEnd; sy++) {
				for (let sx = columnStart; sx < columnEnd; sx++) {
					const at = (sy * source.width + sx) * 4
					red += source.data[at]
					green += source.data[at + 1]
					blue += source.data[at + 2]
					alpha += source.data[at + 3]
				}
			}
			const count = (rowEnd - rowStart) * (columnEnd - columnStart)
			out.set(
				[Math.round(red / count), Math.round(green / count), Math.round(blue / count), Math.round(alpha / count)],
				(y * width + x) * 4,
			)
		}
	}
	return out
}

/**
 * Shrink an image, keeping its shape, so that its longest side is no more than `maxSide`.
 * Returns the image itself when it is small enough already.
 */
export function shrinkToFit(source: RawImage, maxSide: number): RawImage {
	const longest = Math.max(source.width, source.height)
	if (longest <= maxSide) return source

	const scale = maxSide / longest
	const width = Math.max(1, Math.round(source.width * scale))
	const height = Math.max(1, Math.round(source.height * scale))
	return { width, height, data: scaleToCover(source, width, height) }
}

/** A darker copy of RGBA pixels, `brightness` being 1 for as they were and 0 for black. The transparency is kept. */
export function dimPixels(pixels: Uint8Array, brightness: number): Buffer {
	const dimmed = Buffer.from(pixels)
	for (let i = 0; i < dimmed.length; i += 4) {
		dimmed[i] = Math.round(dimmed[i] * brightness)
		dimmed[i + 1] = Math.round(dimmed[i + 1] * brightness)
		dimmed[i + 2] = Math.round(dimmed[i + 2] * brightness)
	}
	return dimmed
}

/** RGBA pixels as a PNG file */
export function encodePng(pixels: Uint8Array, width: number, height: number): Buffer {
	const file = new pngjs.PNG({ width, height })
	file.data = Buffer.from(pixels)
	return pngjs.PNG.sync.write(file)
}

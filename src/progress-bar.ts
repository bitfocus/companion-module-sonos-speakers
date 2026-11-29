import { combineRgb } from '@companion-module/base'

/** The colour of the filled part of the bar, and of the part which is still to come, unless others are chosen */
export const PROGRESS_FILL = combineRgb(0, 200, 0)
export const PROGRESS_TRACK = combineRgb(60, 60, 60)

export interface Rgb {
	r: number
	g: number
	b: number
}

export interface BarColors {
	/** The part of the bar for the track which has been played */
	fill: Rgb
	/** The part of the bar for the track which is still to come */
	track: Rgb
	background: Rgb
}

/** Split a Companion colour, which is one number, into red, green and blue */
export function rgbFromNumber(color: number): Rgb {
	return { r: (color >> 16) & 255, g: (color >> 8) & 255, b: color & 255 }
}

export interface BarLayout {
	x: number
	y: number
	width: number
	height: number
}

/** Where the bar goes on a button: along the bottom, which leaves the rest of the button for text */
export function barLayout(width: number, height: number): BarLayout {
	const margin = Math.max(2, Math.round(width * 0.06))
	const barHeight = Math.max(4, Math.round(height * 0.2))
	return { x: margin, y: height - margin - barHeight, width: width - 2 * margin, height: barHeight }
}

/** Draw a progress bar, `fraction` of which is filled, on a button of the given size. Returns RGBA pixels. */
export function drawProgressBar(width: number, height: number, fraction: number, colors: BarColors): Buffer {
	const bar = barLayout(width, height)
	// A progress which is not a number, or is outside the bar, is shown as the nearest end of it
	const progress = Number.isNaN(fraction) ? 0 : Math.min(1, Math.max(0, fraction))
	const filledWidth = Math.round(bar.width * progress)

	const pixels = Buffer.alloc(width * height * 4)
	for (let y = 0; y < height; y++) {
		for (let x = 0; x < width; x++) {
			const inBar = x >= bar.x && x < bar.x + bar.width && y >= bar.y && y < bar.y + bar.height
			const color = !inBar ? colors.background : x < bar.x + filledWidth ? colors.fill : colors.track
			pixels.set([color.r, color.g, color.b, 255], (y * width + x) * 4)
		}
	}
	return pixels
}

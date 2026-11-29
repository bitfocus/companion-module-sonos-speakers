import { downloadImage, isAllowedArtAddress } from './art-download.js'
import {
	MAX_CACHED_SIDE,
	decodeImage,
	dimPixels,
	encodePng,
	scaleToCover,
	shrinkToFit,
	type RawImage,
} from './image.js'

/** How bright a cover is when it is dimmed: 1 is as it was, 0 is black */
export const DIMMED_BRIGHTNESS = 0.4
const DEFAULT_MAX_IMAGES = 16
const DEFAULT_MAX_CONCURRENT = 2
const DEFAULT_RETRY_AFTER_MS = 30_000
/** How many failed addresses are remembered */
const MAX_FAILURES = 64

export type DownloadImage = (url: string) => Promise<Buffer>

interface CachedArt {
	image: RawImage
	/** The cover as a PNG for each button size and brightness which asked for it, as base64 */
	png: Map<string, string>
}

export interface AlbumArtOptions {
	/** How many covers are kept, the oldest are dropped first */
	maxImages?: number
	/** How many covers are downloaded and decoded at the same time */
	maxConcurrent?: number
	/** How long to wait before trying an address which failed again */
	retryAfterMs?: number
	/** The addresses of the speakers, which covers may be fetched from even though they are on the local network */
	trustedHosts?: () => readonly string[]
	/** Called with the reason when a cover cannot be shown */
	log?: (message: string) => void
}

/**
 * Finds the album art of the track which is playing and prepares it for a button.
 * Covers are kept for a while, so a track which is shown on several buttons is only downloaded once.
 */
export class AlbumArtService {
	private readonly covers = new Map<string, CachedArt>()
	private readonly loading = new Map<string, Promise<CachedArt | undefined>>()
	private readonly failedAt = new Map<string, number>()
	private readonly waiting: (() => void)[] = []
	private running = 0
	private readonly download: DownloadImage
	private readonly maxImages: number
	private readonly maxConcurrent: number
	private readonly retryAfterMs: number
	private readonly trustedHosts: () => readonly string[]
	private readonly log: (message: string) => void

	public constructor(download?: DownloadImage, options: AlbumArtOptions = {}) {
		this.maxImages = options.maxImages ?? DEFAULT_MAX_IMAGES
		this.maxConcurrent = options.maxConcurrent ?? DEFAULT_MAX_CONCURRENT
		this.retryAfterMs = options.retryAfterMs ?? DEFAULT_RETRY_AFTER_MS
		this.trustedHosts = options.trustedHosts ?? ((): string[] => [])
		this.log = options.log ?? ((): void => {})
		this.download =
			download ?? (async (url): Promise<Buffer> => downloadImage(url, { trustedHosts: this.trustedHosts }))
	}

	/**
	 * The cover at `url` as a PNG for the picture of a button of `width` x `height`, as base64, optionally dimmed.
	 * Companion draws that picture behind the text of the button. Undefined when there is no cover to show.
	 */
	public async getPng(
		url: string | undefined,
		width: number,
		height: number,
		dimmed: boolean,
	): Promise<string | undefined> {
		const cover = await this.find(url)
		if (!cover) return undefined

		const key = `${width}x${height}:${dimmed ? 'dimmed' : 'bright'}`
		let png = cover.png.get(key)
		if (png === undefined) {
			const pixels = scaleToCover(cover.image, width, height)
			png = encodePng(dimmed ? dimPixels(pixels, DIMMED_BRIGHTNESS) : pixels, width, height).toString('base64')
			cover.png.set(key, png)
		}
		return png
	}

	/** The size a cover is kept at, once it has been loaded */
	public cachedSize(url: string): { width: number; height: number } | undefined {
		const image = this.covers.get(url.trim())?.image
		return image && { width: image.width, height: image.height }
	}

	/** The cover at an address, loading it if it is not known yet. Undefined for an address which is not allowed. */
	private async find(url: string | undefined): Promise<CachedArt | undefined> {
		const address = url?.trim()
		if (!address || !isAllowedArtAddress(address, this.trustedHosts())) return undefined
		return this.load(address)
	}

	private async load(address: string): Promise<CachedArt | undefined> {
		const known = this.covers.get(address)
		if (known) {
			// Move it to the end, so the covers which are in use are the last to be dropped
			this.covers.delete(address)
			this.covers.set(address, known)
			return known
		}

		const failedAt = this.failedAt.get(address)
		if (failedAt !== undefined && Date.now() - failedAt < this.retryAfterMs) return undefined

		let pending = this.loading.get(address)
		if (!pending) {
			pending = this.fetch(address).finally(() => this.loading.delete(address))
			this.loading.set(address, pending)
		}
		return pending
	}

	private async fetch(address: string): Promise<CachedArt | undefined> {
		await this.takePlace()
		try {
			const decoded = decodeImage(await this.download(address))
			if (!decoded) throw new Error('not a PNG or JPEG image which can be read')

			// Only the small version is kept, as a button is never as big as a cover
			const cover: CachedArt = { image: shrinkToFit(decoded, MAX_CACHED_SIDE), png: new Map() }
			this.covers.set(address, cover)
			this.failedAt.delete(address)
			this.dropOldCovers()
			return cover
		} catch (e) {
			this.log(`Could not load album art: ${e instanceof Error ? e.message : String(e)}`)
			this.failedAt.set(address, Date.now())
			this.dropOldFailures()
			return undefined
		} finally {
			this.giveUpPlace()
		}
	}

	/** Wait until fewer than the allowed number of covers are being loaded */
	private async takePlace(): Promise<void> {
		if (this.running < this.maxConcurrent) {
			this.running++
			return
		}
		await new Promise<void>((resolve) => this.waiting.push(resolve))
	}

	private giveUpPlace(): void {
		const next = this.waiting.shift()
		// The place goes straight to whoever has waited longest, so the count of those running stays the same
		if (next) next()
		else this.running--
	}

	private dropOldCovers(): void {
		while (this.covers.size > this.maxImages) {
			const oldest = this.covers.keys().next()
			if (oldest.done) return
			this.covers.delete(oldest.value)
		}
	}

	private dropOldFailures(): void {
		while (this.failedAt.size > MAX_FAILURES) {
			const oldest = this.failedAt.keys().next()
			if (oldest.done) return
			this.failedAt.delete(oldest.value)
		}
	}
}

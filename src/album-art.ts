import { decodeImage, scaleToCover, type RawImage } from './image.js'

/** The largest album art which is downloaded */
export const MAX_ART_BYTES = 5 * 1024 * 1024
const DOWNLOAD_TIMEOUT_MS = 5000
const DEFAULT_MAX_IMAGES = 16
const DEFAULT_RETRY_AFTER_MS = 30_000
/** How many failed addresses are remembered */
const MAX_FAILURES = 64

export type DownloadImage = (url: string) => Promise<Buffer>

/** Download an image, giving up if it takes too long or is too big */
export async function downloadImage(url: string): Promise<Buffer> {
	const response = await fetch(url, { signal: AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS) })
	if (!response.ok) throw new Error(`Album art request failed with status ${response.status}`)

	// Check what the speaker says first, so a huge file is not read at all
	if (Number(response.headers.get('content-length')) > MAX_ART_BYTES) {
		throw new Error('Album art is too large')
	}
	const body = Buffer.from(await response.arrayBuffer())
	if (body.length > MAX_ART_BYTES) throw new Error('Album art is too large')
	return body
}

function isWebAddress(address: string): boolean {
	try {
		const { protocol } = new URL(address)
		return protocol === 'http:' || protocol === 'https:'
	} catch {
		return false
	}
}

interface CachedArt {
	image: RawImage
	/** The cover scaled for each button size which asked for it, as base64 RGBA pixels */
	scaled: Map<string, string>
}

export interface AlbumArtOptions {
	/** How many covers are kept, the oldest are dropped first */
	maxImages?: number
	/** How long to wait before trying an address which failed again */
	retryAfterMs?: number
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
	private readonly maxImages: number
	private readonly retryAfterMs: number
	private readonly log: (message: string) => void

	public constructor(
		private readonly download: DownloadImage = downloadImage,
		options: AlbumArtOptions = {},
	) {
		this.maxImages = options.maxImages ?? DEFAULT_MAX_IMAGES
		this.retryAfterMs = options.retryAfterMs ?? DEFAULT_RETRY_AFTER_MS
		this.log = options.log ?? ((): void => {})
	}

	/**
	 * The cover at `url`, scaled to fill a button of `width` x `height`, as base64 RGBA pixels.
	 * Undefined when there is no cover or it cannot be shown, which is not an error as the art is only a nicety.
	 */
	public async get(url: string | undefined, width: number, height: number): Promise<string | undefined> {
		const address = url?.trim()
		if (!address || !isWebAddress(address)) return undefined

		const cover = await this.load(address)
		if (!cover) return undefined

		const size = `${width}x${height}`
		let pixels = cover.scaled.get(size)
		if (pixels === undefined) {
			pixels = scaleToCover(cover.image, width, height).toString('base64')
			cover.scaled.set(size, pixels)
		}
		return pixels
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
		try {
			const image = decodeImage(await this.download(address))
			if (!image) throw new Error('not a PNG or JPEG image which can be read')

			const cover: CachedArt = { image, scaled: new Map() }
			this.covers.set(address, cover)
			this.failedAt.delete(address)
			this.dropOldCovers()
			return cover
		} catch (e) {
			this.log(`Could not load album art: ${e instanceof Error ? e.message : String(e)}`)
			this.failedAt.set(address, Date.now())
			this.dropOldFailures()
			return undefined
		}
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

import { MAX_CACHED_SIDE, decodeImage, scaleToCover, shrinkToFit, type RawImage } from './image.js'

/** The largest album art which is downloaded */
export const MAX_ART_BYTES = 5 * 1024 * 1024
/** How many times a download may be sent on to another address */
export const MAX_REDIRECTS = 3
const DOWNLOAD_TIMEOUT_MS = 5000
const DEFAULT_MAX_IMAGES = 16
const DEFAULT_MAX_CONCURRENT = 2
const DEFAULT_RETRY_AFTER_MS = 30_000
/** How many failed addresses are remembered */
const MAX_FAILURES = 64

export type DownloadImage = (url: string) => Promise<Buffer>

const IPV4 = /^\d{1,3}(\.\d{1,3}){3}$/

function isPrivateIPv4(host: string): boolean {
	const [a, b] = host.split('.').map(Number)
	return (
		a === 0 ||
		a === 10 ||
		a === 127 ||
		(a === 100 && b >= 64 && b <= 127) ||
		(a === 169 && b === 254) ||
		(a === 172 && b >= 16 && b <= 31) ||
		(a === 192 && b === 168) ||
		a >= 224
	)
}

/**
 * Whether album art may be fetched from an address.
 *
 * Covers come from the details of the track, which a streaming service decides, so an address could point
 * anywhere. Web addresses of the speakers and of public hosts are fine, but not this computer or other
 * machines on the local network. Addresses are normalised by the URL parser, so `127.1` is seen as 127.0.0.1.
 * Host names are not looked up, so a name which a hostile service points at a private address is not caught.
 */
export function isAllowedArtAddress(address: string, trustedHosts: readonly string[] = []): boolean {
	let url: URL
	try {
		url = new URL(address)
	} catch {
		return false
	}
	if (url.protocol !== 'http:' && url.protocol !== 'https:') return false

	const host = url.hostname.toLowerCase()
	if (trustedHosts.some((trusted) => trusted.toLowerCase() === host)) return true
	if (host === 'localhost' || host.endsWith('.localhost')) return false
	// IPv6 addresses are written in brackets, and are not worth working out the private ranges of
	if (host.startsWith('[')) return false
	if (IPV4.test(host)) return !isPrivateIPv4(host)
	return true
}

/** Read a response, giving up as soon as it is more than the largest album art, instead of reading all of it */
async function readLimited(response: Response): Promise<Buffer> {
	if (Number(response.headers.get('content-length')) > MAX_ART_BYTES) {
		await response.body?.cancel()
		throw new Error('Album art is too large')
	}

	const reader = response.body?.getReader()
	if (!reader) return Buffer.alloc(0)

	const chunks: Uint8Array[] = []
	let total = 0
	for (;;) {
		const { done, value } = await reader.read()
		if (done) return Buffer.concat(chunks)

		total += value.length
		if (total > MAX_ART_BYTES) {
			await reader.cancel()
			throw new Error('Album art is too large')
		}
		chunks.push(value)
	}
}

/**
 * Download an image, giving up if it takes too long or is too big.
 * Redirects are followed one at a time, so every address is checked with `isAllowed` before it is fetched.
 */
export async function downloadImage(
	url: string,
	isAllowed: (address: string) => boolean = () => true,
): Promise<Buffer> {
	const signal = AbortSignal.timeout(DOWNLOAD_TIMEOUT_MS)
	let address = url

	for (let redirects = 0; redirects <= MAX_REDIRECTS; redirects++) {
		if (!isAllowed(address)) throw new Error('Album art address is not allowed')

		const response = await fetch(address, { redirect: 'manual', signal })
		if (response.status >= 300 && response.status < 400) {
			await response.body?.cancel()
			const location = response.headers.get('location')
			if (!location) throw new Error('Album art redirect has no address')
			address = new URL(location, address).toString()
			continue
		}

		if (!response.ok) throw new Error(`Album art request failed with status ${response.status}`)
		return readLimited(response)
	}
	throw new Error('Album art has too many redirects')
}

interface CachedArt {
	image: RawImage
	/** The cover scaled for each button size which asked for it, as base64 RGBA pixels */
	scaled: Map<string, string>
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
			download ??
			(async (url): Promise<Buffer> => downloadImage(url, (next) => isAllowedArtAddress(next, this.trustedHosts())))
	}

	/**
	 * The cover at `url`, scaled to fill a button of `width` x `height`, as base64 RGBA pixels.
	 * Undefined when there is no cover or it cannot be shown, which is not an error as the art is only a nicety.
	 */
	public async get(url: string | undefined, width: number, height: number): Promise<string | undefined> {
		const address = url?.trim()
		if (!address || !isAllowedArtAddress(address, this.trustedHosts())) return undefined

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

	/** The size a cover is kept at, once it has been loaded */
	public cachedSize(url: string): { width: number; height: number } | undefined {
		const image = this.covers.get(url.trim())?.image
		return image && { width: image.width, height: image.height }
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
			const cover: CachedArt = { image: shrinkToFit(decoded, MAX_CACHED_SIDE), scaled: new Map() }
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

import pngjs from 'pngjs'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AlbumArtService, DIMMED_BRIGHTNESS, type AlbumArtOptions, type DownloadImage } from '../album-art.js'
import { MAX_CACHED_SIDE, decodeImage } from '../image.js'

/** A small PNG of one colour, standing in for a downloaded cover */
function cover(red = 255, side = 4): Buffer {
	const file = new pngjs.PNG({ width: side, height: side })
	for (let i = 0; i < side * side; i++) file.data.set([red, 0, 0, 255], i * 4)
	return pngjs.PNG.sync.write(file)
}

const SPEAKER = '192.168.1.20'
const URL_A = `http://${SPEAKER}:1400/getaa?u=a`
const URL_B = `http://${SPEAKER}:1400/getaa?u=b`

/** The service as it is used, with the speaker at 192.168.1.20 trusted */
const service = (download: DownloadImage, options: AlbumArtOptions = {}): AlbumArtService =>
	new AlbumArtService(download, { trustedHosts: () => [SPEAKER], ...options })

describe('AlbumArtService', () => {
	beforeEach(() => {
		vi.useFakeTimers()
		vi.setSystemTime(1_000_000)
	})
	afterEach(() => {
		vi.useRealTimers()
	})

	it('downloads a cover once, and reuses it for other button sizes', async () => {
		const download = vi.fn().mockResolvedValue(cover())
		const art = service(download)

		await art.getPng(URL_A, 72, 58, false)
		await art.getPng(URL_A, 72, 58, false)
		const larger = decodeImage(Buffer.from((await art.getPng(URL_A, 144, 116, false)) ?? '', 'base64'))

		expect(download).toHaveBeenCalledOnce()
		expect(larger).toMatchObject({ width: 144, height: 116 })
	})

	it('shares one download between buttons which ask at the same time', async () => {
		let finish: (file: Buffer) => void = () => {}
		const download = vi.fn().mockReturnValue(new Promise<Buffer>((resolve) => (finish = resolve)))
		const art = service(download)

		const first = art.getPng(URL_A, 72, 58, false)
		const second = art.getPng(URL_A, 72, 58, false)
		finish(cover())

		expect(await first).toBe(await second)
		expect(download).toHaveBeenCalledOnce()
	})

	it.each([undefined, '', '   '])('has no art when there is no address (%j)', async (url) => {
		const download = vi.fn()
		expect(await service(download).getPng(url, 72, 58, false)).toBeUndefined()
		expect(download).not.toHaveBeenCalled()
	})

	it.each(['file:///etc/passwd', 'ftp://example.com/a.jpg', 'javascript:alert(1)', 'not a url'])(
		'only fetches web addresses, not %j',
		async (url) => {
			const download = vi.fn()
			expect(await service(download).getPng(url, 72, 58, false)).toBeUndefined()
			expect(download).not.toHaveBeenCalled()
		},
	)

	describe('where covers may come from', () => {
		it.each([
			'http://127.0.0.1:8080/art',
			'http://localhost/art',
			'http://169.254.169.254/latest/meta-data/',
			'http://10.0.0.5/art',
			'http://192.168.1.99/art',
			'http://[::1]/art',
		])('does not fetch %s, which is not a speaker', async (url) => {
			const download = vi.fn().mockResolvedValue(cover())
			expect(await service(download).getPng(url, 72, 58, false)).toBeUndefined()
			expect(download).not.toHaveBeenCalled()
		})

		it('fetches covers from a speaker, even though it has a private address', async () => {
			const download = vi.fn().mockResolvedValue(cover())
			expect(await service(download).getPng(URL_A, 72, 58, false)).toBeDefined()
		})

		it('fetches covers from public hosts, such as those of radio stations', async () => {
			const download = vi.fn().mockResolvedValue(cover())
			expect(await service(download).getPng('https://cdn.example.com/station.jpg', 72, 58, false)).toBeDefined()
		})

		it('asks for the speakers again every time, as they can change', async () => {
			let speakers: string[] = []
			const download = vi.fn().mockResolvedValue(cover())
			const art = new AlbumArtService(download, { trustedHosts: () => speakers })

			expect(await art.getPng(URL_A, 72, 58, false)).toBeUndefined()
			speakers = [SPEAKER]
			expect(await art.getPng(URL_A, 72, 58, false)).toBeDefined()
		})
	})

	it('has no art, rather than failing, when the download fails', async () => {
		const art = service(async () => {
			throw new Error('connection refused')
		})
		expect(await art.getPng(URL_A, 72, 58, false)).toBeUndefined()
	})

	it('has no art when the download is not an image it can read', async () => {
		const art = service(async () => Buffer.from('<html>not found</html>'))
		expect(await art.getPng(URL_A, 72, 58, false)).toBeUndefined()
	})

	it('does not hammer a speaker after a failure, but tries again later', async () => {
		const download = vi.fn().mockRejectedValueOnce(new Error('busy')).mockResolvedValue(cover())
		const art = service(download, { retryAfterMs: 30_000 })

		expect(await art.getPng(URL_A, 72, 58, false)).toBeUndefined()
		vi.setSystemTime(1_000_000 + 5_000)
		expect(await art.getPng(URL_A, 72, 58, false)).toBeUndefined()
		expect(download).toHaveBeenCalledOnce()

		vi.setSystemTime(1_000_000 + 31_000)
		expect(await art.getPng(URL_A, 72, 58, false)).toBeDefined()
		expect(download).toHaveBeenCalledTimes(2)
	})

	it('keeps only the most recent covers, so memory does not grow with every track', async () => {
		const download = vi.fn().mockImplementation(async () => cover())
		const art = service(download, { maxImages: 2 })

		await art.getPng(URL_A, 72, 58, false)
		await art.getPng(URL_B, 72, 58, false)
		await art.getPng(`http://${SPEAKER}:1400/getaa?u=c`, 72, 58, false)
		expect(download).toHaveBeenCalledTimes(3)

		await art.getPng(URL_A, 72, 58, false)
		expect(download).toHaveBeenCalledTimes(4)
	})

	it('treats a new cover as a new picture', async () => {
		const art = service(async (url) => cover(url === URL_A ? 10 : 250))
		const first = decodeImage(Buffer.from((await art.getPng(URL_A, 4, 4, false)) ?? '', 'base64'))
		const second = decodeImage(Buffer.from((await art.getPng(URL_B, 4, 4, false)) ?? '', 'base64'))
		expect(first?.data[0]).toBe(10)
		expect(second?.data[0]).toBe(250)
	})

	it('keeps a large cover at a small size, so a few big images cannot use up the memory', async () => {
		const art = service(async () => cover(90, MAX_CACHED_SIDE * 2))
		await art.getPng(URL_A, 72, 58, false)

		const size = art.cachedSize(URL_A)
		expect(size).toBeDefined()
		expect(Math.max(size?.width ?? 0, size?.height ?? 0)).toBe(MAX_CACHED_SIDE)
	})

	it('does not enlarge a cover which is already small', async () => {
		const art = service(async () => cover(90, 40))
		await art.getPng(URL_A, 72, 58, false)
		expect(art.cachedSize(URL_A)).toEqual({ width: 40, height: 40 })
	})

	describe('as a PNG for the picture of a button', () => {
		const picture = async (art: AlbumArtService, dimmed: boolean): Promise<ReturnType<typeof decodeImage>> =>
			decodeImage(Buffer.from((await art.getPng(URL_A, 72, 58, dimmed)) ?? '', 'base64'))

		it('is the cover at the size of the button', async () => {
			const art = service(async () => cover(200))
			const decoded = await picture(art, false)

			expect(decoded).toMatchObject({ width: 72, height: 58 })
			expect(Array.from(decoded?.data.subarray(0, 4) ?? [])).toEqual([200, 0, 0, 255])
		})

		it('is darker when it is dimmed, and still fully opaque', async () => {
			const art = service(async () => cover(200))
			const decoded = await picture(art, true)

			expect(Array.from(decoded?.data.subarray(0, 4) ?? [])).toEqual([Math.round(200 * DIMMED_BRIGHTNESS), 0, 0, 255])
		})

		it('keeps both versions, so the cover is only downloaded once', async () => {
			const download = vi.fn().mockResolvedValue(cover(200))
			const art = service(download)

			const normal = await art.getPng(URL_A, 72, 58, false)
			const dimmed = await art.getPng(URL_A, 72, 58, true)
			expect(await art.getPng(URL_A, 72, 58, false)).toBe(normal)
			expect(await art.getPng(URL_A, 72, 58, true)).toBe(dimmed)

			expect(normal).not.toBe(dimmed)
			expect(download).toHaveBeenCalledOnce()
		})

		it('has no picture when there is no cover to show', async () => {
			const art = service(async () => {
				throw new Error('offline')
			})
			expect(await art.getPng(URL_A, 72, 58, false)).toBeUndefined()
			expect(await art.getPng(undefined, 72, 58, true)).toBeUndefined()
		})
	})

	describe('how many covers are loaded at once', () => {
		it('lets the next one wait for a free place', async () => {
			const finishers: ((file: Buffer) => void)[] = []
			const download = vi.fn().mockImplementation(async () => new Promise<Buffer>((resolve) => finishers.push(resolve)))
			const art = service(download, { maxConcurrent: 1 })

			const first = art.getPng(URL_A, 72, 58, false)
			const second = art.getPng(URL_B, 72, 58, false)
			await vi.advanceTimersByTimeAsync(0)
			expect(download).toHaveBeenCalledTimes(1)

			finishers[0](cover())
			await first
			await vi.advanceTimersByTimeAsync(0)
			expect(download).toHaveBeenCalledTimes(2)

			finishers[1](cover())
			expect(await second).toBeDefined()
		})

		it('frees the place again when a download fails', async () => {
			const download = vi.fn().mockRejectedValueOnce(new Error('boom')).mockResolvedValue(cover())
			const art = service(download, { maxConcurrent: 1 })

			expect(await art.getPng(URL_A, 72, 58, false)).toBeUndefined()
			expect(await art.getPng(URL_B, 72, 58, false)).toBeDefined()
		})
	})
})

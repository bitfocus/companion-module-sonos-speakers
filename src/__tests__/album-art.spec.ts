import pngjs from 'pngjs'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { AlbumArtService, MAX_ART_BYTES, downloadImage } from '../album-art.js'

/** A small PNG of one colour, standing in for a downloaded cover */
function cover(red = 255): Buffer {
	const file = new pngjs.PNG({ width: 4, height: 4 })
	for (let i = 0; i < 16; i++) file.data.set([red, 0, 0, 255], i * 4)
	return pngjs.PNG.sync.write(file)
}

const decodeBase64 = (value: string | undefined): Buffer => Buffer.from(value ?? '', 'base64')

describe('AlbumArtService', () => {
	const URL_A = 'http://192.168.1.20:1400/getaa?u=a'
	const URL_B = 'http://192.168.1.20:1400/getaa?u=b'

	beforeEach(() => {
		vi.useFakeTimers()
		vi.setSystemTime(1_000_000)
	})
	afterEach(() => {
		vi.useRealTimers()
	})

	it('returns the cover scaled to the button as base64 pixels', async () => {
		const art = new AlbumArtService(async () => cover(200))
		const pixels = decodeBase64(await art.get(URL_A, 72, 58))

		expect(pixels).toHaveLength(72 * 58 * 4)
		expect(Array.from(pixels.subarray(0, 4))).toEqual([200, 0, 0, 255])
	})

	it('downloads a cover once, and reuses it for other button sizes', async () => {
		const download = vi.fn().mockResolvedValue(cover())
		const art = new AlbumArtService(download)

		await art.get(URL_A, 72, 58)
		await art.get(URL_A, 72, 58)
		const larger = decodeBase64(await art.get(URL_A, 144, 116))

		expect(download).toHaveBeenCalledOnce()
		expect(larger).toHaveLength(144 * 116 * 4)
	})

	it('shares one download between buttons which ask at the same time', async () => {
		let finish: (file: Buffer) => void = () => {}
		const download = vi.fn().mockReturnValue(new Promise<Buffer>((resolve) => (finish = resolve)))
		const art = new AlbumArtService(download)

		const first = art.get(URL_A, 72, 58)
		const second = art.get(URL_A, 72, 58)
		finish(cover())

		expect(await first).toBe(await second)
		expect(download).toHaveBeenCalledOnce()
	})

	it.each([undefined, '', '   '])('has no art when there is no address (%j)', async (url) => {
		const download = vi.fn()
		expect(await new AlbumArtService(download).get(url, 72, 58)).toBeUndefined()
		expect(download).not.toHaveBeenCalled()
	})

	it.each(['file:///etc/passwd', 'ftp://example.com/a.jpg', 'javascript:alert(1)', 'not a url'])(
		'only fetches web addresses, not %j',
		async (url) => {
			const download = vi.fn()
			expect(await new AlbumArtService(download).get(url, 72, 58)).toBeUndefined()
			expect(download).not.toHaveBeenCalled()
		},
	)

	it('has no art, rather than failing, when the download fails', async () => {
		const art = new AlbumArtService(async () => {
			throw new Error('connection refused')
		})
		expect(await art.get(URL_A, 72, 58)).toBeUndefined()
	})

	it('has no art when the download is not an image it can read', async () => {
		const art = new AlbumArtService(async () => Buffer.from('<html>not found</html>'))
		expect(await art.get(URL_A, 72, 58)).toBeUndefined()
	})

	it('does not hammer a speaker after a failure, but tries again later', async () => {
		const download = vi.fn().mockRejectedValueOnce(new Error('busy')).mockResolvedValue(cover())
		const art = new AlbumArtService(download, { retryAfterMs: 30_000 })

		expect(await art.get(URL_A, 72, 58)).toBeUndefined()
		vi.setSystemTime(1_000_000 + 5_000)
		expect(await art.get(URL_A, 72, 58)).toBeUndefined()
		expect(download).toHaveBeenCalledOnce()

		vi.setSystemTime(1_000_000 + 31_000)
		expect(await art.get(URL_A, 72, 58)).toBeDefined()
		expect(download).toHaveBeenCalledTimes(2)
	})

	it('keeps only the most recent covers, so memory does not grow with every track', async () => {
		const download = vi.fn().mockImplementation(async () => cover())
		const art = new AlbumArtService(download, { maxImages: 2 })

		await art.get(URL_A, 72, 58)
		await art.get(URL_B, 72, 58)
		await art.get('http://192.168.1.20:1400/getaa?u=c', 72, 58)
		expect(download).toHaveBeenCalledTimes(3)

		await art.get(URL_A, 72, 58)
		expect(download).toHaveBeenCalledTimes(4)
	})

	it('treats a new cover as a new picture', async () => {
		const art = new AlbumArtService(async (url) => cover(url === URL_A ? 10 : 250))
		const first = decodeBase64(await art.get(URL_A, 4, 4))
		const second = decodeBase64(await art.get(URL_B, 4, 4))
		expect(first[0]).toBe(10)
		expect(second[0]).toBe(250)
	})
})

describe('downloadImage', () => {
	afterEach(() => {
		vi.unstubAllGlobals()
	})

	const respond = (body: Buffer, init: { status?: number; headers?: Record<string, string> } = {}): void => {
		vi.stubGlobal(
			'fetch',
			vi
				.fn()
				.mockResolvedValue(new Response(new Uint8Array(body), { status: init.status ?? 200, headers: init.headers })),
		)
	}

	it('returns the bytes of the image', async () => {
		respond(Buffer.from('abc'))
		expect((await downloadImage('http://speaker/art')).toString()).toBe('abc')
	})

	it('fails for an error response', async () => {
		respond(Buffer.from('nope'), { status: 404 })
		await expect(downloadImage('http://speaker/art')).rejects.toThrow('404')
	})

	it('refuses an image which says it is too big, without reading it', async () => {
		respond(Buffer.from('x'), { headers: { 'content-length': String(MAX_ART_BYTES + 1) } })
		await expect(downloadImage('http://speaker/art')).rejects.toThrow('too large')
	})

	it('refuses an image which turns out to be too big whatever it said', async () => {
		respond(Buffer.alloc(MAX_ART_BYTES + 1))
		await expect(downloadImage('http://speaker/art')).rejects.toThrow('too large')
	})

	it('gives up on a speaker which does not answer', async () => {
		vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new DOMException('timed out', 'TimeoutError')))
		await expect(downloadImage('http://speaker/art')).rejects.toThrow('timed out')
	})
})

import pngjs from 'pngjs'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
	AlbumArtService,
	MAX_ART_BYTES,
	MAX_REDIRECTS,
	downloadImage,
	isAllowedArtAddress,
	type AlbumArtOptions,
	type DownloadImage,
} from '../album-art.js'
import { MAX_CACHED_SIDE } from '../image.js'

/** A small PNG of one colour, standing in for a downloaded cover */
function cover(red = 255, side = 4): Buffer {
	const file = new pngjs.PNG({ width: side, height: side })
	for (let i = 0; i < side * side; i++) file.data.set([red, 0, 0, 255], i * 4)
	return pngjs.PNG.sync.write(file)
}

const decodeBase64 = (value: string | undefined): Buffer => Buffer.from(value ?? '', 'base64')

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

	it('returns the cover scaled to the button as base64 pixels', async () => {
		const art = service(async () => cover(200))
		const pixels = decodeBase64(await art.get(URL_A, 72, 58))

		expect(pixels).toHaveLength(72 * 58 * 4)
		expect(Array.from(pixels.subarray(0, 4))).toEqual([200, 0, 0, 255])
	})

	it('downloads a cover once, and reuses it for other button sizes', async () => {
		const download = vi.fn().mockResolvedValue(cover())
		const art = service(download)

		await art.get(URL_A, 72, 58)
		await art.get(URL_A, 72, 58)
		const larger = decodeBase64(await art.get(URL_A, 144, 116))

		expect(download).toHaveBeenCalledOnce()
		expect(larger).toHaveLength(144 * 116 * 4)
	})

	it('shares one download between buttons which ask at the same time', async () => {
		let finish: (file: Buffer) => void = () => {}
		const download = vi.fn().mockReturnValue(new Promise<Buffer>((resolve) => (finish = resolve)))
		const art = service(download)

		const first = art.get(URL_A, 72, 58)
		const second = art.get(URL_A, 72, 58)
		finish(cover())

		expect(await first).toBe(await second)
		expect(download).toHaveBeenCalledOnce()
	})

	it.each([undefined, '', '   '])('has no art when there is no address (%j)', async (url) => {
		const download = vi.fn()
		expect(await service(download).get(url, 72, 58)).toBeUndefined()
		expect(download).not.toHaveBeenCalled()
	})

	it.each(['file:///etc/passwd', 'ftp://example.com/a.jpg', 'javascript:alert(1)', 'not a url'])(
		'only fetches web addresses, not %j',
		async (url) => {
			const download = vi.fn()
			expect(await service(download).get(url, 72, 58)).toBeUndefined()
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
			expect(await service(download).get(url, 72, 58)).toBeUndefined()
			expect(download).not.toHaveBeenCalled()
		})

		it('fetches covers from a speaker, even though it has a private address', async () => {
			const download = vi.fn().mockResolvedValue(cover())
			expect(await service(download).get(URL_A, 72, 58)).toBeDefined()
		})

		it('fetches covers from public hosts, such as those of radio stations', async () => {
			const download = vi.fn().mockResolvedValue(cover())
			expect(await service(download).get('https://cdn.example.com/station.jpg', 72, 58)).toBeDefined()
		})

		it('asks for the speakers again every time, as they can change', async () => {
			let speakers: string[] = []
			const download = vi.fn().mockResolvedValue(cover())
			const art = new AlbumArtService(download, { trustedHosts: () => speakers })

			expect(await art.get(URL_A, 72, 58)).toBeUndefined()
			speakers = [SPEAKER]
			expect(await art.get(URL_A, 72, 58)).toBeDefined()
		})
	})

	it('has no art, rather than failing, when the download fails', async () => {
		const art = service(async () => {
			throw new Error('connection refused')
		})
		expect(await art.get(URL_A, 72, 58)).toBeUndefined()
	})

	it('has no art when the download is not an image it can read', async () => {
		const art = service(async () => Buffer.from('<html>not found</html>'))
		expect(await art.get(URL_A, 72, 58)).toBeUndefined()
	})

	it('does not hammer a speaker after a failure, but tries again later', async () => {
		const download = vi.fn().mockRejectedValueOnce(new Error('busy')).mockResolvedValue(cover())
		const art = service(download, { retryAfterMs: 30_000 })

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
		const art = service(download, { maxImages: 2 })

		await art.get(URL_A, 72, 58)
		await art.get(URL_B, 72, 58)
		await art.get(`http://${SPEAKER}:1400/getaa?u=c`, 72, 58)
		expect(download).toHaveBeenCalledTimes(3)

		await art.get(URL_A, 72, 58)
		expect(download).toHaveBeenCalledTimes(4)
	})

	it('treats a new cover as a new picture', async () => {
		const art = service(async (url) => cover(url === URL_A ? 10 : 250))
		const first = decodeBase64(await art.get(URL_A, 4, 4))
		const second = decodeBase64(await art.get(URL_B, 4, 4))
		expect(first[0]).toBe(10)
		expect(second[0]).toBe(250)
	})

	it('keeps a large cover at a small size, so a few big images cannot use up the memory', async () => {
		const art = service(async () => cover(90, MAX_CACHED_SIDE * 2))
		await art.get(URL_A, 72, 58)

		const size = art.cachedSize(URL_A)
		expect(size).toBeDefined()
		expect(Math.max(size?.width ?? 0, size?.height ?? 0)).toBe(MAX_CACHED_SIDE)
	})

	it('does not enlarge a cover which is already small', async () => {
		const art = service(async () => cover(90, 40))
		await art.get(URL_A, 72, 58)
		expect(art.cachedSize(URL_A)).toEqual({ width: 40, height: 40 })
	})

	describe('how many covers are loaded at once', () => {
		it('lets the next one wait for a free place', async () => {
			const finishers: ((file: Buffer) => void)[] = []
			const download = vi.fn().mockImplementation(async () => new Promise<Buffer>((resolve) => finishers.push(resolve)))
			const art = service(download, { maxConcurrent: 1 })

			const first = art.get(URL_A, 72, 58)
			const second = art.get(URL_B, 72, 58)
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

			expect(await art.get(URL_A, 72, 58)).toBeUndefined()
			expect(await art.get(URL_B, 72, 58)).toBeDefined()
		})
	})
})

describe('isAllowedArtAddress', () => {
	it.each([
		'https://cdn.example.com/a.jpg',
		'http://i.scdn.co/image/abc',
		'http://172.32.0.1/a.jpg',
		'http://8.8.8.8/a.jpg',
	])('allows the public address %s', (address) => {
		expect(isAllowedArtAddress(address)).toBe(true)
	})

	it.each([
		'http://127.0.0.1/a',
		'http://127.1.2.3/a',
		'http://0.0.0.0/a',
		'http://localhost/a',
		'http://art.localhost/a',
		'http://10.1.2.3/a',
		'http://172.16.0.1/a',
		'http://172.31.255.255/a',
		'http://192.168.1.50/a',
		'http://169.254.169.254/a',
		'http://100.64.0.1/a',
		'http://224.0.0.1/a',
		'http://[::1]/a',
		'http://[fe80::1]/a',
		'http://[fd00::1]/a',
		// Other ways to write the same address are normalised before they are checked
		'http://2130706433/a',
		'http://127.1/a',
	])('refuses %s', (address) => {
		expect(isAllowedArtAddress(address)).toBe(false)
	})

	it('refuses anything which is not a web address', () => {
		expect(isAllowedArtAddress('file:///etc/passwd')).toBe(false)
		expect(isAllowedArtAddress('gopher://example.com')).toBe(false)
		expect(isAllowedArtAddress('nonsense')).toBe(false)
	})

	it('allows the speakers, however private their addresses are', () => {
		expect(isAllowedArtAddress('http://192.168.1.20:1400/getaa', ['192.168.1.20'])).toBe(true)
		expect(isAllowedArtAddress('http://192.168.1.21:1400/getaa', ['192.168.1.20'])).toBe(false)
	})
})

describe('downloadImage', () => {
	afterEach(() => {
		vi.unstubAllGlobals()
	})

	const reply = (body: Buffer | string, init: { status?: number; headers?: Record<string, string> } = {}): Response =>
		new Response(new Uint8Array(Buffer.from(body)), { status: init.status ?? 200, headers: init.headers })

	const respondWith = (...responses: Response[]): ReturnType<typeof vi.fn> => {
		const fetch = vi.fn()
		for (const response of responses) fetch.mockResolvedValueOnce(response)
		vi.stubGlobal('fetch', fetch)
		return fetch
	}

	it('returns the bytes of the image', async () => {
		respondWith(reply('abc'))
		expect((await downloadImage('http://speaker/art')).toString()).toBe('abc')
	})

	it('fails for an error response', async () => {
		respondWith(reply('nope', { status: 404 }))
		await expect(downloadImage('http://speaker/art')).rejects.toThrow('404')
	})

	it('refuses an image which says it is too big, without reading it', async () => {
		respondWith(reply('x', { headers: { 'content-length': String(MAX_ART_BYTES + 1) } }))
		await expect(downloadImage('http://speaker/art')).rejects.toThrow('too large')
	})

	it('refuses an image which turns out to be too big whatever it said', async () => {
		respondWith(reply(Buffer.alloc(MAX_ART_BYTES + 1)))
		await expect(downloadImage('http://speaker/art')).rejects.toThrow('too large')
	})

	it('stops reading as soon as the image is too big, instead of taking all of it', async () => {
		let chunksSent = 0
		let cancelled = false
		const endless = new ReadableStream<Uint8Array>({
			pull(controller) {
				chunksSent++
				controller.enqueue(new Uint8Array(1024 * 1024))
			},
			cancel() {
				cancelled = true
			},
		})
		respondWith(new Response(endless))

		await expect(downloadImage('http://speaker/art')).rejects.toThrow('too large')
		expect(cancelled).toBe(true)
		// 5 MB is allowed, so a handful of 1 MB chunks is all that should ever have been asked for
		expect(chunksSent).toBeLessThanOrEqual(Math.ceil(MAX_ART_BYTES / (1024 * 1024)) + 3)
	})

	it('gives up on a speaker which does not answer', async () => {
		vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new DOMException('timed out', 'TimeoutError')))
		await expect(downloadImage('http://speaker/art')).rejects.toThrow('timed out')
	})

	describe('redirects', () => {
		const redirect = (location: string): Response => reply('', { status: 302, headers: { location } })

		it('are never followed by the request itself, so each one can be checked first', async () => {
			const fetch = respondWith(reply('abc'))
			await downloadImage('http://speaker/art')
			expect(fetch).toHaveBeenCalledWith('http://speaker/art', expect.objectContaining({ redirect: 'manual' }))
		})

		it('are followed, including addresses relative to the current one', async () => {
			const fetch = respondWith(redirect('/other/art.jpg'), reply('abc'))
			expect((await downloadImage('http://cdn.example.com/art')).toString()).toBe('abc')
			expect(fetch).toHaveBeenLastCalledWith('http://cdn.example.com/other/art.jpg', expect.anything())
		})

		it('are refused when they lead somewhere which is not allowed', async () => {
			const fetch = respondWith(redirect('http://169.254.169.254/latest/meta-data/'), reply('secret'))
			const allowed = (address: string): boolean => isAllowedArtAddress(address)

			await expect(downloadImage('http://cdn.example.com/art', allowed)).rejects.toThrow('not allowed')
			expect(fetch).toHaveBeenCalledTimes(1)
		})

		it('stop at a limit, so a loop cannot keep going', async () => {
			const fetch = vi.fn().mockImplementation(async () => redirect('http://cdn.example.com/again'))
			vi.stubGlobal('fetch', fetch)

			await expect(downloadImage('http://cdn.example.com/art')).rejects.toThrow('too many redirects')
			expect(fetch).toHaveBeenCalledTimes(MAX_REDIRECTS + 1)
		})

		it('need an address to go to', async () => {
			respondWith(reply('', { status: 302 }))
			await expect(downloadImage('http://cdn.example.com/art')).rejects.toThrow('redirect')
		})
	})

	it('checks the first address too', async () => {
		const fetch = respondWith(reply('abc'))
		await expect(downloadImage('http://127.0.0.1/art', () => false)).rejects.toThrow('not allowed')
		expect(fetch).not.toHaveBeenCalled()
	})
})

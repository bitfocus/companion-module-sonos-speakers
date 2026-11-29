import { createServer, type IncomingMessage, type Server, type ServerResponse } from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
	MAX_ART_BYTES,
	MAX_REDIRECTS,
	checkedLookup,
	downloadImage,
	isAllowedArtAddress,
	isPublicAddress,
	type Resolve,
} from '../art-download.js'

describe('isPublicAddress', () => {
	it.each(['8.8.8.8', '1.1.1.1', '172.32.0.1', '203.0.113.9', '2606:4700::1111', '2a00:1450:4009::200e'])(
		'accepts %s',
		(ip) => {
			expect(isPublicAddress(ip)).toBe(true)
		},
	)

	it.each([
		'0.0.0.0',
		'10.1.2.3',
		'100.64.0.1',
		'127.0.0.1',
		'169.254.169.254',
		'172.16.0.1',
		'172.31.255.255',
		'192.168.0.1',
		'224.0.0.1',
		'255.255.255.255',
		'::',
		'::1',
		'fe80::1',
		'fc00::1',
		'fd12:3456::1',
		'ff02::1',
		// An IPv4 address inside an IPv6 one is judged as the IPv4 address
		'::ffff:127.0.0.1',
		'::ffff:7f00:1',
		'::ffff:10.0.0.1',
		// Ranges which stand for other addresses, or are for documentation
		'2002:7f00:1::',
		'2001:db8::1',
		'64:ff9b::7f00:1',
	])('refuses %s', (ip) => {
		expect(isPublicAddress(ip)).toBe(false)
	})

	it('accepts an IPv4 address inside an IPv6 one when the IPv4 address is public', () => {
		expect(isPublicAddress('::ffff:8.8.8.8')).toBe(true)
	})

	it.each(['', 'not an address', '999.1.1.1'])('refuses %j, which is not an address', (ip) => {
		expect(isPublicAddress(ip)).toBe(false)
	})
})

describe('isAllowedArtAddress', () => {
	it.each([
		'https://cdn.example.com/a.jpg',
		'http://i.scdn.co/image/abc',
		'http://172.32.0.1/a.jpg',
		'http://8.8.8.8/a.jpg',
		'http://[2606:4700::1111]/a.jpg',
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
		'http://[::ffff:127.0.0.1]/a',
		// Other ways to write the same address are normalised before they are checked
		'http://2130706433/a',
		'http://127.1/a',
		'http://0x7f.0.0.1/a',
		// A name with a dot on the end is still the same name
		'http://localhost./a',
		'http://localhost../a',
		'http://art.localhost./a',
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

describe('checkedLookup', () => {
	const resolvesTo =
		(...addresses: string[]): Resolve =>
		async () =>
			addresses.map((address) => ({ address, family: address.includes(':') ? 6 : 4 }))

	/** Run the lookup the way a connection does, and report what it answered */
	const lookUp = async (
		resolve: Resolve,
		hostname = 'art.example.com',
		trusted: string[] = [],
		all = false,
	): Promise<{ error: Error | null; result: unknown }> =>
		new Promise((done) => {
			const lookup = checkedLookup(() => trusted, resolve)
			lookup(hostname, { all }, (error: Error | null, address: unknown, family?: number) =>
				done({ error, result: all ? address : { address, family } }),
			)
		})

	it('lets a connection go ahead when the name is on a public address', async () => {
		const { error, result } = await lookUp(resolvesTo('8.8.8.8'))
		expect(error).toBeNull()
		expect(result).toEqual({ address: '8.8.8.8', family: 4 })
	})

	it('gives every address when it is asked for all of them', async () => {
		const { result } = await lookUp(resolvesTo('8.8.8.8', '2606:4700::1111'), 'art.example.com', [], true)
		expect(result).toEqual([
			{ address: '8.8.8.8', family: 4 },
			{ address: '2606:4700::1111', family: 6 },
		])
	})

	it.each(['127.0.0.1', '10.0.0.5', '169.254.169.254', '::1'])('refuses a name which is on %s', async (address) => {
		const { error } = await lookUp(resolvesTo(address))
		expect(error?.message).toContain('not allowed')
	})

	it('refuses a name which has even one private address, whatever the others are', async () => {
		const { error } = await lookUp(resolvesTo('8.8.8.8', '10.0.0.5'))
		expect(error?.message).toContain('not allowed')
	})

	it('lets a trusted name be on a private address', async () => {
		const { error, result } = await lookUp(resolvesTo('192.168.1.20'), 'sonos.local', ['sonos.local'])
		expect(error).toBeNull()
		expect(result).toEqual({ address: '192.168.1.20', family: 4 })
	})

	it('fails when the name cannot be found', async () => {
		const { error } = await lookUp(async () => {
			throw new Error('ENOTFOUND')
		})
		expect(error?.message).toBe('ENOTFOUND')
	})

	it('fails when the name has no addresses', async () => {
		const { error } = await lookUp(resolvesTo())
		expect(error?.message).toContain('did not resolve')
	})
})

describe('downloadImage', () => {
	let server: Server
	let base: string
	let requests: string[]
	let handler: (request: IncomingMessage, response: ServerResponse) => void
	const trusted = (): string[] => ['127.0.0.1']

	beforeEach(async () => {
		requests = []
		handler = (_request, response) => response.end('abc')
		server = createServer((request, response) => {
			requests.push(request.url ?? '')
			handler(request, response)
		})
		await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
		base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
	})

	afterEach(async () => {
		server.closeAllConnections()
		await new Promise<void>((resolve) => server.close(() => resolve()))
	})

	it('returns the bytes of the image', async () => {
		expect((await downloadImage(`${base}/art`, { trustedHosts: trusted })).toString()).toBe('abc')
	})

	it('fails for an error response', async () => {
		handler = (_request, response) => response.writeHead(404).end('nope')
		await expect(downloadImage(`${base}/art`, { trustedHosts: trusted })).rejects.toThrow('404')
	})

	it('refuses an image which says it is too big, without reading it', async () => {
		handler = (_request, response) => {
			response.writeHead(200, { 'content-length': String(MAX_ART_BYTES + 1) })
			response.write('x')
		}
		await expect(downloadImage(`${base}/art`, { trustedHosts: trusted })).rejects.toThrow('too large')
	})

	it('stops reading as soon as the image is too big, even when it never said how big it is', async () => {
		let sent = 0
		let socketClosed: () => void = () => {}
		const closed = new Promise<void>((resolve) => (socketClosed = resolve))
		handler = (_request, response) => {
			response.on('close', socketClosed)
			const chunk = Buffer.alloc(1024 * 1024)
			const send = (): void => {
				if (response.destroyed) return
				sent += chunk.length
				if (response.write(chunk)) setImmediate(send)
				else response.once('drain', send)
			}
			send()
		}

		await expect(downloadImage(`${base}/art`, { trustedHosts: trusted })).rejects.toThrow('too large')
		await closed
		// The speaker could only send what the network buffers hold, not the endless rest
		expect(sent).toBeLessThan(MAX_ART_BYTES + 32 * 1024 * 1024)
	})

	it('gives up on a speaker which does not answer', async () => {
		handler = () => {}
		await expect(downloadImage(`${base}/art`, { trustedHosts: trusted, timeoutMs: 150 })).rejects.toThrow()
	})

	it('gives up on a speaker which stops answering part way through', async () => {
		handler = (_request, response) => {
			response.write('start')
		}
		await expect(downloadImage(`${base}/art`, { trustedHosts: trusted, timeoutMs: 150 })).rejects.toThrow()
	})

	it('does not connect at all to an address which is not allowed', async () => {
		await expect(downloadImage(`${base}/art`)).rejects.toThrow('not allowed')
		expect(requests).toEqual([])
	})

	describe('redirects', () => {
		it('are followed, including addresses relative to the current one', async () => {
			handler = (request, response) => {
				if (request.url === '/start') response.writeHead(302, { location: '/final/art.jpg' }).end()
				else response.end('abc')
			}
			expect((await downloadImage(`${base}/start`, { trustedHosts: trusted })).toString()).toBe('abc')
			expect(requests).toEqual(['/start', '/final/art.jpg'])
		})

		it('are refused when they lead somewhere which is not allowed, without going there', async () => {
			handler = (_request, response) => response.writeHead(302, { location: 'http://169.254.169.254/latest/' }).end()
			await expect(downloadImage(`${base}/start`, { trustedHosts: trusted })).rejects.toThrow('not allowed')
			expect(requests).toHaveLength(1)
		})

		it('are refused when they lead to another name for this computer', async () => {
			handler = (_request, response) => response.writeHead(302, { location: 'http://localhost.:1/x' }).end()
			await expect(downloadImage(`${base}/start`, { trustedHosts: trusted })).rejects.toThrow('not allowed')
		})

		it('stop at a limit, so a loop cannot keep going', async () => {
			handler = (_request, response) => response.writeHead(302, { location: '/again' }).end()
			await expect(downloadImage(`${base}/start`, { trustedHosts: trusted })).rejects.toThrow('too many redirects')
			expect(requests).toHaveLength(MAX_REDIRECTS + 1)
		})

		it('need an address to go to', async () => {
			handler = (_request, response) => response.writeHead(302).end()
			await expect(downloadImage(`${base}/start`, { trustedHosts: trusted })).rejects.toThrow('redirect')
		})
	})

	describe('names which are looked up', () => {
		it('are refused when they turn out to be on a private address, without connecting', async () => {
			const resolve: Resolve = vi.fn().mockResolvedValue([{ address: '127.0.0.1', family: 4 }])
			const port = (server.address() as AddressInfo).port

			await expect(downloadImage(`http://art.example.com:${port}/art`, { resolve })).rejects.toThrow('not allowed')
			expect(requests).toEqual([])
		})

		it('are connected to at the address which was checked, for a trusted name', async () => {
			const resolve: Resolve = vi.fn().mockResolvedValue([{ address: '127.0.0.1', family: 4 }])
			const port = (server.address() as AddressInfo).port

			const art = await downloadImage(`http://art.example.com:${port}/art`, {
				resolve,
				trustedHosts: () => ['art.example.com'],
			})
			expect(art.toString()).toBe('abc')
			expect(requests).toEqual(['/art'])
		})

		it('are looked up again for every redirect, so a name cannot change where it points part way', async () => {
			const resolve = vi
				.fn<Resolve>()
				.mockResolvedValueOnce([{ address: '127.0.0.1', family: 4 }])
				.mockResolvedValueOnce([{ address: '10.0.0.5', family: 4 }])
			const port = (server.address() as AddressInfo).port
			handler = (_request, response) =>
				response.writeHead(302, { location: `http://second.example.com:${port}/x` }).end()

			await expect(
				downloadImage(`http://first.example.com:${port}/start`, { resolve, trustedHosts: () => ['first.example.com'] }),
			).rejects.toThrow('not allowed')
			expect(requests).toEqual(['/start'])
		})
	})
})

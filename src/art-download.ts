import { promises as dns, type LookupAddress } from 'node:dns'
import http, { type IncomingMessage } from 'node:http'
import https from 'node:https'
import { isIP, type LookupFunction } from 'node:net'

/** The largest album art which is downloaded */
export const MAX_ART_BYTES = 5 * 1024 * 1024
/** How many times a download may be sent on to another address */
export const MAX_REDIRECTS = 3
const DEFAULT_TIMEOUT_MS = 5000

/** Finds the addresses of a host name */
export type Resolve = (hostname: string) => Promise<LookupAddress[]>

const defaultResolve: Resolve = async (hostname) => dns.lookup(hostname, { all: true })

function isPrivateIPv4(address: string): boolean {
	const [a, b] = address.split('.').map(Number)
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

/** The IPv4 address inside an address like ::ffff:7f00:1, written either way */
function embeddedIPv4(address: string): string | undefined {
	const match = /^::ffff:(?:(\d+\.\d+\.\d+\.\d+)|([0-9a-f]{1,4}):([0-9a-f]{1,4}))$/.exec(address)
	if (!match) return undefined
	if (match[1]) return match[1]

	const high = parseInt(match[2], 16)
	const low = parseInt(match[3], 16)
	return `${high >> 8}.${high & 255}.${low >> 8}.${low & 255}`
}

/** Whether an IP address is on the public internet, rather than this computer or a local network */
export function isPublicAddress(ip: string): boolean {
	const address = ip.toLowerCase()
	switch (isIP(address)) {
		case 4:
			return !isPrivateIPv4(address)
		case 6: {
			const embedded = embeddedIPv4(address)
			if (embedded) return !isPrivateIPv4(embedded)
			// Only the addresses meant for the internet (2000::/3) are accepted, which leaves out everything else.
			// The documentation range and 6to4, which stands for an IPv4 address, are not accepted either.
			return /^[23]/.test(address) && !address.startsWith('2001:db8:') && !address.startsWith('2002:')
		}
		default:
			return false
	}
}

/** A host name is written the same with or without the dot which can end it */
const withoutTrailingDots = (host: string): string => host.toLowerCase().replace(/\.+$/, '')

const isTrusted = (host: string, trustedHosts: readonly string[]): boolean =>
	trustedHosts.some((trusted) => withoutTrailingDots(trusted) === host)

/**
 * Whether album art may be fetched from an address.
 *
 * Covers come from the details of the track, which a streaming service decides, so an address could point
 * anywhere. Web addresses of the speakers and of public hosts are fine, but not this computer or other
 * machines on the local network. Addresses are normalised by the URL parser, so `127.1` is seen as 127.0.0.1.
 * Host names are checked again when they are looked up, see `checkedLookup`.
 */
export function isAllowedArtAddress(address: string, trustedHosts: readonly string[] = []): boolean {
	let url: URL
	try {
		url = new URL(address)
	} catch {
		return false
	}
	if (url.protocol !== 'http:' && url.protocol !== 'https:') return false

	const host = withoutTrailingDots(url.hostname)
	if (!host) return false
	if (isTrusted(host, trustedHosts)) return true
	if (host === 'localhost' || host.endsWith('.localhost')) return false
	if (host.startsWith('[')) return isPublicAddress(host.slice(1, -1))
	if (isIP(host) === 4) return isPublicAddress(host)
	return true
}

/**
 * A lookup for connections which only lets them go to public addresses, other than for trusted hosts.
 * The addresses are checked as the connection is made, and the connection uses those same addresses,
 * so a name cannot be changed to point somewhere else between being checked and being connected to.
 */
export function checkedLookup(
	trustedHosts: () => readonly string[],
	resolve: Resolve = defaultResolve,
): LookupFunction {
	return (hostname, options, callback) => {
		resolve(hostname)
			.then((addresses) => {
				if (addresses.length === 0) throw new Error(`${hostname} did not resolve to an address`)
				// One address which is not allowed is enough to refuse the name, as the connection could pick it
				if (
					!isTrusted(withoutTrailingDots(hostname), trustedHosts()) &&
					!addresses.every((a) => isPublicAddress(a.address))
				) {
					throw new Error(`Album art address is not allowed (${hostname} is not on a public address)`)
				}
				if (options.all) callback(null, addresses)
				else callback(null, addresses[0].address, addresses[0].family)
			})
			.catch((e: unknown) => callback(e instanceof Error ? e : new Error(String(e)), '', 0))
	}
}

/** Read a response, giving up as soon as it is more than the largest album art, instead of reading all of it */
async function readLimited(response: IncomingMessage): Promise<Buffer> {
	if (Number(response.headers['content-length']) > MAX_ART_BYTES) {
		response.destroy()
		throw new Error('Album art is too large')
	}

	const chunks: Buffer[] = []
	let total = 0
	for await (const chunk of response as AsyncIterable<Buffer>) {
		total += chunk.length
		if (total > MAX_ART_BYTES) {
			response.destroy()
			throw new Error('Album art is too large')
		}
		chunks.push(chunk)
	}
	return Buffer.concat(chunks)
}

async function request(address: string, lookup: LookupFunction, signal: AbortSignal): Promise<IncomingMessage> {
	return new Promise((resolve, reject) => {
		const client = address.startsWith('https:') ? https : http
		// A connection of its own, as there are only a few downloads and they should not keep sockets open
		client.get(address, { lookup, signal, agent: false }, resolve).on('error', reject)
	})
}

export interface DownloadOptions {
	/** The addresses of the speakers, which covers may be fetched from even though they are on the local network */
	trustedHosts?: () => readonly string[]
	/** How host names are looked up. Only changed by tests. */
	resolve?: Resolve
	/** How long the whole download may take */
	timeoutMs?: number
}

/**
 * Download an image, giving up if it takes too long or is too big.
 * Redirects are followed one at a time, so every address is checked before it is connected to.
 */
export async function downloadImage(url: string, options: DownloadOptions = {}): Promise<Buffer> {
	const trustedHosts = options.trustedHosts ?? ((): string[] => [])
	const lookup = checkedLookup(trustedHosts, options.resolve)
	const signal = AbortSignal.timeout(options.timeoutMs ?? DEFAULT_TIMEOUT_MS)
	let address = url

	for (let redirects = 0; redirects <= MAX_REDIRECTS; redirects++) {
		if (!isAllowedArtAddress(address, trustedHosts())) throw new Error('Album art address is not allowed')

		const response = await request(address, lookup, signal)
		const status = response.statusCode ?? 0
		if (status >= 300 && status < 400) {
			response.resume()
			const location = response.headers.location
			if (!location) throw new Error('Album art redirect has no address')
			address = new URL(location, address).toString()
			continue
		}

		if (status < 200 || status >= 300) {
			response.resume()
			throw new Error(`Album art request failed with status ${status}`)
		}
		return readLimited(response)
	}
	throw new Error('Album art has too many redirects')
}
